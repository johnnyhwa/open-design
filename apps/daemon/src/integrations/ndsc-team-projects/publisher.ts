import { createHash, randomUUID } from 'node:crypto';
import { lstat, readdir, rm } from 'node:fs/promises';
import { dirname } from 'node:path';
import type Database from 'better-sqlite3';
import {
  canonicalNdscSnapshotManifest, isNdscSnapshotId, type NdscSnapshotLocalSyncOptions, type NdscSnapshotManifest, type NdscSnapshotReceipt, type NdscSnapshotUnshared,
} from '@open-design/contracts';
import type { NdscWorkspaceSession } from '../ndsc-workspaces/credential-client.js';
import type { NdscProjectBinding } from '../ndsc-workspaces/project-bindings.js';
import { ndscSnapshotStage } from './capture.js';
import { createNdscSnapshotClient, NdscTeamSnapshotError, type NdscSnapshotUploadClient } from './client.js';
import { createNdscMirrorClient } from './mirror-client.js';
import { createSnapshotOutbox, type SnapshotOutboxRow } from './outbox.js';

type Options = {
  database: Database.Database;
  dataRoot: string;
  binding: (projectId: string) => NdscProjectBinding | null;
  session: () => NdscWorkspaceSession | null;
  hasActiveRun: (projectId: string) => boolean;
  capture: (projectId: string, operationId: string, isStable: () => boolean) => Promise<NdscSnapshotManifest>;
  subscribe: (projectId: string, onChange: () => void) => { unsubscribe: () => unknown };
  client?: NdscSnapshotUploadClient;
  now?: () => number;
  retryDelays?: readonly number[];
  tombstone?: (session: NdscWorkspaceSession, workspaceId: string, teamProjectId: string) => Promise<unknown>;
};

function sameScope(left: NdscProjectBinding | null, right: NdscProjectBinding) {
  return left?.origin === right.origin && left.workspaceId === right.workspaceId && left.creatorId === right.creatorId;
}

const shapeDigest = (manifest: NdscSnapshotManifest) => createHash('sha256').update(canonicalNdscSnapshotManifest(manifest)).digest('hex');
const refused = () => new NdscTeamSnapshotError(403, 'SNAPSHOT_SCOPE_CHANGED');
const busy = () => new NdscTeamSnapshotError(409, 'SNAPSHOT_RUN_ACTIVE');
const debounceMs = 750;
const wakeIntervalMs = 15_000;

export function createNdscSnapshotPublisher(options: Options) {
  const outbox = createSnapshotOutbox(options.database);
  const client = options.client ?? createNdscSnapshotClient();
  const tombstone = options.tombstone ?? createNdscMirrorClient().tombstone;
  const now = options.now ?? Date.now;
  const retryDelays = options.retryDelays ?? [1_000, 4_000, 15_000, 60_000];
  const inFlight = new Map<string, Promise<NdscSnapshotReceipt | null>>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const watchers = new Map<string, { unsubscribe: () => unknown }>();
  const deleting = new Set<string>();
  const updatingLocal = new Set<string>();
  const shutdown = new AbortController();
  let ticker: ReturnType<typeof setInterval> | undefined;
  let closed = false;

  function authorized(projectId: string, scope: NdscProjectBinding, credential?: NdscWorkspaceSession) {
    const active = options.session();
    if (closed || !active || !sameScope(options.binding(projectId), scope) ||
        active.origin !== scope.origin || active.actorId !== scope.creatorId ||
        (credential && active.token !== credential.token)) throw refused();
    return active;
  }
  function isBusy(row: SnapshotOutboxRow) {
    return updatingLocal.has(row.projectId) || row.running.length > 0 || options.hasActiveRun(row.projectId);
  }
  function watch(row: SnapshotOutboxRow) {
    if (row.state === 'unshared' || watchers.has(row.projectId)) return;
    try { watchers.set(row.projectId, options.subscribe(row.projectId, () => changed(row.projectId))); } catch {}
  }
  function schedule(projectId: string, delay: number) {
    if (closed) return;
    const timer = timers.get(projectId);
    if (timer) clearTimeout(timer);
    timers.set(projectId, setTimeout(() => {
      timers.delete(projectId);
      void flush(projectId).catch(() => {});
    }, delay).unref());
  }
  function clearSchedule(projectId: string) {
    const timer = timers.get(projectId);
    if (timer) clearTimeout(timer);
    timers.delete(projectId);
  }
  function reviewState(row: SnapshotOutboxRow) {
    if (row.state === 'authorization-required' || row.state === 'failed') return row.state;
    return row.blocked ? 'needs-review' as const : row.pending ? row.state : 'waiting' as const;
  }
  function changed(projectId: string) {
    if (closed) return;
    const row = outbox.get(projectId);
    if (!row || row.state === 'unshared' || deleting.has(projectId)) return;
    const permitted = !row.blocked && row.state !== 'authorization-required' && row.state !== 'failed';
    const retryAt = permitted && row.state !== 'retrying' ? now() + debounceMs : row.retryAt;
    outbox.put({ ...row, dirty: true, change: row.change + 1, state: reviewState(row), retryAt });
    if (permitted && !isBusy(row) && retryAt !== null) schedule(projectId, Math.max(0, retryAt - now()));
  }

  function runStarted(projectId: string, runId: string) {
    if (closed) return;
    const row = outbox.get(projectId);
    if (!row || row.state === 'unshared' || row.running.includes(runId)) return;
    outbox.put({ ...row, running: [...row.running, runId], dirty: true, change: row.change + 1 });
    clearSchedule(projectId);
  }
  function runSettled(projectId: string, runId: string, outcome: 'succeeded' | 'failed' | 'canceled') {
    if (closed) return;
    const row = outbox.get(projectId);
    if (!row || row.state === 'unshared') return;
    const running = row.running.filter((candidate) => candidate !== runId);
    const blocked = outcome !== 'succeeded' || (row.blocked && (row.reviewPeers?.includes(runId) || running.length > 0));
    const reviewPeers = outcome !== 'succeeded' ? running : blocked ? row.reviewPeers : [];
    const next = { ...row, running, blocked: Boolean(blocked), reviewPeers, change: row.change + 1, dirty: true };
    const permitted = next.state !== 'authorization-required' && next.state !== 'failed';
    outbox.put({ ...next, state: reviewState(next), retryAt: permitted && !blocked ? now() : next.retryAt });
    if (permitted && !blocked && running.length === 0) schedule(projectId, 0);
  }

  function failed(projectId: string, error: unknown) {
    const row = outbox.get(projectId);
    if (!row || closed || row.state === 'unshared') return;
    const code = typeof (error as { code?: unknown })?.code === 'string'
      ? (error as { code: string }).code : 'SNAPSHOT_STAGE_UNAVAILABLE';
    const status = error instanceof NdscTeamSnapshotError ? error.status : 0;
    if (status === 410 && code === 'SNAPSHOT_UPLOAD_EXPIRED' && row.pending) {
      void discard(row.pending.operationId);
      outbox.put({ ...row, pending: null, dirty: true, errorCode: code,
        state: row.blocked ? 'needs-review' : 'waiting', retryAt: row.blocked ? null : now() + debounceMs });
      if (!row.blocked) schedule(projectId, debounceMs);
      return;
    }
    const attempts = row.attempts + 1;
    const delay = (status === 0 || status === 408 || status === 429 || status >= 500) ? retryDelays[attempts - 1] : undefined;
    const retryAt = delay === undefined ? null : now() + delay;
    const state = status === 401 || status === 403 ? 'authorization-required' : delay === undefined ? 'failed' : 'retrying';
    outbox.put({ ...row, dirty: row.dirty || row.pending === null, attempts, retryAt, state, errorCode: code });
    if (delay !== undefined) schedule(projectId, delay);
  }

  async function publish(projectId: string, row: SnapshotOutboxRow): Promise<NdscSnapshotReceipt | null> {
    const credentials = authorized(projectId, row.scope);
    let intent = row.pending;
    if (!intent) {
      const operationId = randomUUID();
      const stable = () => {
        const current = outbox.get(projectId);
        return !!current && current.change === row.change && !current.blocked && !isBusy(current) && !closed;
      };
      try {
        const manifest = await options.capture(projectId, operationId, stable);
        authorized(projectId, row.scope, credentials);
        if (!stable()) throw Object.assign(new Error('SNAPSHOT_SOURCE_CHANGED'), { code: 'SNAPSHOT_SOURCE_CHANGED' });
        const current = outbox.get(projectId)!;
        if (current.head && current.lastDigest === shapeDigest(manifest)) {
          outbox.put({ ...current, dirty: false, attempts: 0, retryAt: null, state: 'synced', errorCode: null });
          await discard(operationId);
          return current.head;
        }
        intent = { sourceProjectId: projectId, operationId, mode: row.detached ? 'restore' : row.head ? 'sync' : 'move',
          expectedGeneration: row.detached?.generation ?? row.head?.generation ?? 0,
          expectedVersionId: row.detached?.versionId ?? row.head?.versionId ?? null, manifest };
        outbox.put({ ...current, pending: intent, dirty: false, state: 'uploading' });
      } catch (error) {
        await discard(operationId);
        throw error;
      }
    }
    function queuedCredential() {
      if (outbox.get(projectId)?.pending?.operationId !== intent?.operationId) throw refused();
      return authorized(projectId, row.scope, credentials);
    }
    const started = await client.begin(queuedCredential(), row.scope.workspaceId, intent, shutdown.signal);
    const knownTeamProjectId = row.detached?.teamProjectId ?? row.head?.teamProjectId;
    if (knownTeamProjectId && started.teamProjectId !== knownTeamProjectId) throw refused();
    let receipt = started.receipt;
    if (!receipt) {
      for (const descriptor of started.missing) {
        await client.upload(queuedCredential(), row.scope.workspaceId, intent.operationId,
          descriptor, ndscSnapshotStage(options.dataRoot, intent.operationId, descriptor.sha256), shutdown.signal);
      }
      receipt = await client.commit(queuedCredential(), row.scope.workspaceId, intent.operationId, shutdown.signal);
    }
    queuedCredential();
    const expectedGeneration = intent.mode === 'sync' ? intent.expectedGeneration : intent.expectedGeneration + 1;
    if (receipt.teamProjectId !== started.teamProjectId || receipt.generation !== expectedGeneration) {
      throw new NdscTeamSnapshotError(502, 'SNAPSHOT_INVALID_RESPONSE');
    }
    const current = outbox.get(projectId);
    if (!current || current.pending?.operationId !== intent.operationId) throw refused();
    outbox.put({ ...current, pending: null, head: receipt, detached: null, lastDigest: shapeDigest(intent.manifest), attempts: 0,
      retryAt: current.dirty && !current.blocked ? now() : null,
      state: current.blocked ? 'needs-review' : current.dirty ? 'waiting' : 'synced', errorCode: null });
    await discard(intent.operationId);
    return receipt;
  }

  async function discard(operationId: string) {
    await rm(ndscSnapshotStage(options.dataRoot, operationId), { recursive: true, force: true }).catch(() => {});
  }
  function flush(projectId: string): Promise<NdscSnapshotReceipt | null> {
    const active = inFlight.get(projectId);
    if (active) return active;
    const row = outbox.get(projectId);
    if (closed || !row || deleting.has(projectId) || (!row.pending && (!row.dirty || row.blocked)) || isBusy(row) ||
        row.state === 'authorization-required' || row.state === 'failed' || row.state === 'unshared' ||
        (row.state === 'retrying' && row.retryAt !== null && row.retryAt > now())) return Promise.resolve(row?.head ?? null);
    clearSchedule(projectId);
    const work = publish(projectId, row).catch((error: unknown) => {
      failed(projectId, error);
      throw error;
    }).finally(() => {
      inFlight.delete(projectId);
      if (closed) return;
      const current = outbox.get(projectId);
      if (current && current.dirty && !current.blocked && !isBusy(current) && current.state === 'waiting') schedule(projectId, debounceMs);
    });
    inFlight.set(projectId, work);
    return work;
  }

  function status(projectId: string) {
    const row = outbox.get(projectId);
    if (!row || !sameScope(options.binding(projectId), row.scope)) return null;
    return { state: row.state, errorCode: row.errorCode, head: row.head, detached: row.detached ?? null,
      dirty: row.dirty, retryAt: row.retryAt };
  }
  function fresh(projectId: string, scope: NdscProjectBinding): SnapshotOutboxRow {
    return { projectId, scope, pending: null, head: null, detached: null, lastDigest: null, change: 0,
      dirty: true, blocked: false, running: [], reviewPeers: [], attempts: 0, retryAt: now(), state: 'waiting', errorCode: null };
  }
  function syncNow(projectId: string, confirmed?: NdscSnapshotReceipt) {
    const scope = options.binding(projectId);
    if (!scope) return Promise.reject(refused());
    const existing = outbox.get(projectId);
    if (existing && !sameScope(existing.scope, scope)) return Promise.reject(refused());
    let row = existing ?? (confirmed ? fresh(projectId, scope) : null);
    if (!row) return Promise.reject(new NdscTeamSnapshotError(404, 'SNAPSHOT_NOT_REGISTERED'));
    authorized(projectId, row.scope);
    if (isBusy(row)) return Promise.reject(busy());
    const working = inFlight.get(projectId);
    if (working) return working;
    if (confirmed && !row.pending && (row.head?.versionId !== confirmed.versionId || row.head?.generation !== confirmed.generation)) {
      if (row.head && row.head.teamProjectId !== confirmed.teamProjectId) return Promise.reject(refused());
      if (row.head) return Promise.reject(new NdscTeamSnapshotError(409, 'SNAPSHOT_CHANGED'));
      row = { ...row, head: confirmed, detached: null, lastDigest: null, state: 'waiting' };
    }
    if (row.state === 'unshared') return Promise.reject(new NdscTeamSnapshotError(409, 'SNAPSHOT_RESTORE_REQUIRED'));
    const next = outbox.put({ ...row, dirty: row.dirty || row.pending === null, blocked: false, reviewPeers: [], attempts: 0,
      retryAt: now(), state: 'waiting', errorCode: null });
    watch(next);
    return flush(projectId);
  }
  async function move(projectId: string) {
    if (!isNdscSnapshotId(projectId)) throw refused();
    const scope = options.binding(projectId);
    if (!scope) throw refused();
    authorized(projectId, scope);
    const existing = outbox.get(projectId);
    if (existing && !sameScope(existing.scope, scope)) throw refused();
    if (existing) return existing.head ?? syncNow(projectId);
    if (options.hasActiveRun(projectId) || inFlight.has(projectId)) throw busy();
    const row = outbox.put(fresh(projectId, scope));
    watch(row);
    return flush(projectId);
  }
  function retireWork(projectId: string, row: SnapshotOutboxRow | null) {
    clearSchedule(projectId);
    const watcher = watchers.get(projectId);
    if (watcher) void Promise.resolve().then(watcher.unsubscribe).catch(() => {});
    watchers.delete(projectId);
    if (row?.pending) {
      const operationId = row.pending.operationId;
      void (inFlight.get(projectId) ?? Promise.resolve()).catch(() => {}).then(() => discard(operationId));
    }
  }
  function detach(projectId: string, head: NdscSnapshotUnshared) {
    const scope = options.binding(projectId);
    if (!scope) return;
    const row = outbox.get(projectId);
    if (row && !sameScope(row.scope, scope)) return;
    if (row?.head && row.head.teamProjectId !== head.teamProjectId) throw refused();
    retireWork(projectId, row);
    outbox.put({ ...fresh(projectId, scope), change: (row?.change ?? 0) + 1, dirty: false,
      detached: head, state: 'unshared', retryAt: null });
  }
  function adopt(projectId: string, head: NdscSnapshotReceipt) {
    const scope = options.binding(projectId);
    if (!scope || outbox.get(projectId)) throw refused();
    authorized(projectId, scope);
    outbox.put({ ...fresh(projectId, scope), head, dirty: false, retryAt: null, state: 'synced' });
    queueMicrotask(() => {
      const row = outbox.get(projectId);
      if (!closed && row?.head?.versionId === head.versionId && sameScope(options.binding(projectId), scope)) watch(row);
    });
  }
  function beginLocalUpdate(projectId: string, head: NdscSnapshotReceipt, { backupLocal = false }: NdscSnapshotLocalSyncOptions = {}) {
    const baseline = outbox.get(projectId);
    if (!baseline?.head || baseline.head.teamProjectId !== head.teamProjectId) {
      throw new NdscTeamSnapshotError(409, 'SNAPSHOT_LOCAL_BASELINE_MISSING');
    }
    if (deleting.has(projectId) || inFlight.has(projectId) || isBusy(baseline)) throw busy();
    if (!backupLocal && (baseline.dirty || baseline.pending || baseline.state !== 'synced')) {
      throw new NdscTeamSnapshotError(409, 'SNAPSHOT_LOCAL_CHANGES');
    }
    const credential = authorized(projectId, baseline.scope);
    updatingLocal.add(projectId);
    return {
      commit() {
        authorized(projectId, baseline.scope, credential);
        const row = outbox.get(projectId);
        if (!row || row.change !== baseline.change || row.running.length || options.hasActiveRun(projectId) ||
            row.head?.versionId !== baseline.head?.versionId) throw busy();
        outbox.put({ ...row, head, pending: null, blocked: false, reviewPeers: [], attempts: 0, lastDigest: null,
          dirty: false, state: 'synced', retryAt: null, errorCode: null });
      },
      release() {
        updatingLocal.delete(projectId);
        const row = outbox.get(projectId);
        if (row?.head?.teamProjectId === head.teamProjectId && row.head.versionId === head.versionId &&
            row.head.generation === head.generation) {
          clearSchedule(projectId);
          if (baseline.pending) void discard(baseline.pending.operationId);
        }
      },
    };
  }
  async function restore(projectId: string, head: NdscSnapshotUnshared) {
    const scope = options.binding(projectId);
    if (!scope) throw refused();
    authorized(projectId, scope);
    const row = outbox.get(projectId);
    if (row && !sameScope(row.scope, scope)) throw refused();
    if ((row && isBusy(row)) || options.hasActiveRun(projectId) || inFlight.has(projectId)) throw busy();
    const previous = row?.detached;
    if (row?.pending?.mode === 'restore' && previous?.teamProjectId === head.teamProjectId &&
        previous.generation === head.generation && previous.versionId === head.versionId) return syncNow(projectId);
    retireWork(projectId, row);
    const next = outbox.put({ ...fresh(projectId, scope), detached: head });
    watch(next);
    return flush(projectId);
  }
  function forget(projectId: string) {
    const row = outbox.get(projectId);
    if (row) retireWork(projectId, row);
    outbox.remove(projectId);
  }
  async function beforeSourceDelete(projectId: string) {
    const row = outbox.get(projectId);
    if (!row) return;
    if (inFlight.has(projectId) || deleting.has(projectId)) throw busy();
    if (row.state === 'unshared') { forget(projectId); return; }
    if (!row.head && !row.detached && !row.pending) { forget(projectId); return; }
    const credential = authorized(projectId, row.scope);
    deleting.add(projectId);
    clearSchedule(projectId);
    try {
      let teamProjectId = row.head?.teamProjectId ?? row.detached?.teamProjectId;
      if (!teamProjectId && row.pending) {
        const staged = await client.begin(authorized(projectId, row.scope, credential), row.scope.workspaceId, row.pending, shutdown.signal);
        teamProjectId = staged.teamProjectId;
      }
      if (!teamProjectId) throw refused();
      await tombstone(authorized(projectId, row.scope, credential), row.scope.workspaceId, teamProjectId);
      authorized(projectId, row.scope, credential);
      forget(projectId);
    } finally { deleting.delete(projectId); }
  }
  function wake() {
    const current = new Set<string>();
    for (const row of outbox.list()) {
      if (!sameScope(options.binding(row.projectId), row.scope)) continue;
      current.add(row.projectId);
      watch(row);
      if (options.session() && row.retryAt !== null && row.retryAt <= now()) void flush(row.projectId).catch(() => {});
    }
    for (const [projectId, watcher] of watchers) {
      if (current.has(projectId)) continue;
      void Promise.resolve().then(watcher.unsubscribe).catch(() => {});
      watchers.delete(projectId);
      clearSchedule(projectId);
    }
  }
  async function cleanStaging() {
    const active = new Set(outbox.list().flatMap(({ pending }) => pending ? [pending.operationId] : []));
    const root = dirname(ndscSnapshotStage(options.dataRoot, randomUUID()));
    for (const item of await readdir(root, { withFileTypes: true }).catch(() => [])) {
      if (closed || !item.isDirectory() || !isNdscSnapshotId(item.name) || active.has(item.name)) continue;
      const metadata = await lstat(ndscSnapshotStage(options.dataRoot, item.name)).catch(() => null);
      if (metadata && metadata.mtimeMs < now() - 24 * 60 * 60 * 1000) await discard(item.name);
    }
  }
  function start() {
    if (closed || ticker) return;
    for (const row of outbox.list()) {
      if (row.running.length) {
        outbox.put({ ...row, running: [], reviewPeers: [], dirty: true, blocked: true, state: reviewState({ ...row, blocked: true }),
          retryAt: row.pending ? now() : null });
      } else if (row.head && !row.blocked && row.state !== 'failed' && row.state !== 'authorization-required') {
        outbox.put({ ...row, dirty: true, retryAt: now(), state: 'waiting' });
      }
    }
    void cleanStaging().catch(() => {});
    wake();
    ticker = setInterval(wake, wakeIntervalMs).unref();
  }
  function close() {
    closed = true;
    shutdown.abort();
    clearInterval(ticker);
    for (const timer of timers.values()) clearTimeout(timer);
    timers.clear();
    for (const watcher of watchers.values()) void Promise.resolve().then(watcher.unsubscribe).catch(() => {});
    watchers.clear();
  }
  return { start, close, move, syncNow, status, restore, adopt, detach, forget, beforeSourceDelete, changed, runStarted, runSettled, flush,
    beginLocalUpdate, isUpdatingLocal: (id: string) => updatingLocal.has(id) };
}
