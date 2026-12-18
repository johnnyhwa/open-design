import { createHash, randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import {
  isNdscSharePath, NDSC_SHARE_MAX_ASSETS, NDSC_SHARE_MAX_BYTES,
  type NdscSharePublishIntent, type NdscShareSource, type NdscShareState, type SharePlanSummary,
} from '@open-design/contracts';
import { fingerprintSharePayload } from '../../collab/share-content-fingerprint.js';
import type { NdscWorkspaceSession } from '../ndsc-workspaces/credential-client.js';
import type { NdscProjectBinding } from '../ndsc-workspaces/project-bindings.js';
import { createNdscShareClient, NdscShareError, type NdscSharePayload } from './client.js';

type PlannedFile = { file: string; data: string | Uint8Array };
type Plan = { files: readonly PlannedFile[]; entryPath: string; summary: SharePlanSummary };
type Pending = { intent: NdscSharePublishIntent; fingerprint: string | null };
export type NdscLocalShare = NdscShareSource & {
  state: NdscShareState; fingerprint: string | null; pending: Pending | null;
};
type Options = {
  database: Database.Database;
  binding(projectId: string): NdscProjectBinding | null;
  session(): NdscWorkspaceSession | null;
  plan(projectId: string, filePath: string): Promise<Plan>;
  subscribe(projectId: string, onChange: () => void): { unsubscribe(): unknown };
  onPublished?(row: NdscLocalShare): void;
};
const retryInterval = 30_000;

export function packNdscShare(entryPath: string, plan: readonly PlannedFile[]): NdscSharePayload {
  const files = plan.map(({ data }) => Buffer.from(data));
  const paths = plan.map(({ file }) => file);
  if (!paths.includes(entryPath) || !/\.html?$/iu.test(entryPath) ||
      paths.some(path => !isNdscSharePath(path) || (path !== entryPath && /\.(?:html?|xhtml)$/iu.test(path))) ||
      new Set(paths.map(path => path.normalize('NFC').toLowerCase())).size !== paths.length) {
    throw new NdscShareError(422, 'SHARE_PREVIEW_UNSUPPORTED', 'The share must contain one selected HTML draft and its rendering resources.');
  }
  if (files.length > NDSC_SHARE_MAX_ASSETS || files.reduce((total, file) => total + file.byteLength, 0) > NDSC_SHARE_MAX_BYTES) {
    throw new NdscShareError(413, 'SHARE_TOO_LARGE', 'The draft resources exceed the NDSC share limits.');
  }
  const fingerprint = fingerprintSharePayload(plan);
  if (!fingerprint) throw new NdscShareError(400, 'INVALID_SHARE_CONTENT', 'The draft resources are invalid.');
  return { files, manifest: {
    entryPath, fingerprint, assets: paths.map((path, index) => {
      const file = files[index]!;
      return { path, bytes: file.byteLength, sha256: createHash('sha256').update(file).digest('hex') };
    }),
  } };
}

export function createNdscPublication(options: Options, client = createNdscShareClient()) {
  const db = options.database;
  db.exec(`CREATE TABLE IF NOT EXISTS ndsc_local_shares (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    source_path TEXT NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(project_id, source_path))`);
  const select = db.prepare<[string, string], { payload: string }>('SELECT payload FROM ndsc_local_shares WHERE project_id=? AND source_path=?');
  const projectRows = db.prepare<[string], { payload: string }>('SELECT payload FROM ndsc_local_shares WHERE project_id=?');
  const allRows = db.prepare<[], { payload: string }>('SELECT payload FROM ndsc_local_shares');
  const projectName = db.prepare<[string], { name: string }>('SELECT name FROM projects WHERE id=?');
  const put = db.prepare(`INSERT INTO ndsc_local_shares VALUES (?, ?, ?)
    ON CONFLICT(project_id, source_path) DO UPDATE SET payload=excluded.payload`);
  const watchers = new Map<string, { unsubscribe(): unknown }>();
  const timers = new Map<string, ReturnType<typeof setTimeout>>();
  const pendingProjects = new Set<string>();
  const lanes = new Map<string, Promise<unknown>>();
  let closed = false;
  const readRows = (rows: { payload: string }[]) => rows.map(({ payload }) => JSON.parse(payload) as NdscLocalShare);
  function read(source: NdscShareSource) {
    const row = select.get(source.projectId, source.sourcePath);
    return row ? JSON.parse(row.payload) as NdscLocalShare : null;
  }
  function rows(projectId: string) { return readRows(projectRows.all(projectId)); }
  function remember(row: NdscLocalShare) { put.run(row.projectId, row.sourcePath, JSON.stringify(row)); }
  function sessionFor(projectId: string) {
    const binding = options.binding(projectId);
    const session = options.session();
    if (!session) throw new NdscShareError(401, 'NDSC_SHARE_AUTHORIZE', 'Authorize Open Design with OpenID.');
    if (!binding || session.actorId !== binding.creatorId || session.origin !== binding.origin) {
      throw new NdscShareError(403, 'WORKSPACE_PROJECT_PUBLISH_DENIED', 'Project workspace access is unavailable.');
    }
    return { binding, session };
  }
  function serial<Result>(projectId: string, task: () => Promise<Result>): Promise<Result> {
    const previous = lanes.get(projectId) ?? Promise.resolve();
    const next = previous.catch(() => undefined).then(task);
    lanes.set(projectId, next);
    void next.finally(() => { if (lanes.get(projectId) === next) lanes.delete(projectId); }).catch(() => undefined);
    return next;
  }
  async function readRemote(source: NdscShareSource) {
    const { binding, session } = sessionFor(source.projectId);
    const state = await client.read(session, binding.workspaceId, source);
    const local = read(source);
    if (state.status !== 'none' || local) {
      remember({ ...source, state, pending: local?.pending ?? null,
        fingerprint: state.status === 'active' && local?.state.status === 'active'
          && state.revisionId === local.state.revisionId ? local.fingerprint : null,
      });
    }
    reconcile();
    return state;
  }
  async function plan(source: NdscShareSource) { return options.plan(source.projectId, source.sourcePath); }
  async function payload(source: NdscShareSource) {
    const result = await plan(source);
    if (result.summary.blockers?.length || result.summary.exclusions.length) {
      throw new NdscShareError(422, 'SHARE_PREVIEW_UNSUPPORTED', 'The share has missing, invalid, or conflicting resources.');
    }
    const upload = packNdscShare(result.entryPath, result.files);
    const name = projectName.get(source.projectId)?.name.trim().slice(0, 256).replace(/[\uD800-\uDFFF]/gu, '\uFFFD').trimEnd();
    if (name) upload.manifest.projectName = name;
    return upload;
  }
  async function publishUnlocked(source: NdscShareSource, resume: boolean, automatic: boolean) {
    const { binding, session } = sessionFor(source.projectId);
    const known = read(source);
    const state = automatic ? known?.state ?? { status: 'none' as const } : await readRemote(source);
    if (automatic && state.status !== 'active') return state;
    if (state.status === 'stopped' && !resume || resume && state.status !== 'stopped') {
      throw new NdscShareError(409, 'SHARE_CHANGED', 'The share changed. Refresh its status and retry.');
    }
    let upload = state.status === 'stopped' && Date.now() < state.retainedUntil ? null : await payload(source);
    function uploadFingerprint() {
      if (!upload) return null;
      const { fingerprint, projectName } = upload.manifest;
      return projectName === undefined ? fingerprint : createHash('sha256').update(JSON.stringify([fingerprint, projectName])).digest('hex');
    }
    const local = read(source);
    if (state.status === 'active' && uploadFingerprint() === local?.fingerprint && !local?.pending) return state;
    const mode = state.status === 'active' ? 'update' : state.status === 'stopped' ? 'resume' : 'enable';
    const currentGeneration = state.status === 'none' ? 0 : state.generation;
    const expectedRevisionId = state.status === 'active' ? state.revisionId : null;
    function chooseIntent(fingerprint: string | null): NdscSharePublishIntent {
      const old = local?.pending;
      if (old?.fingerprint === fingerprint && old.intent.mode === mode &&
          old.intent.expectedGeneration === currentGeneration && old.intent.expectedRevisionId === expectedRevisionId) return old.intent;
      return { ...source, operationId: randomUUID(), mode, expectedGeneration: currentGeneration, expectedRevisionId };
    }
    async function send() {
      const fingerprint = uploadFingerprint();
      const intent = chooseIntent(fingerprint);
      remember({ ...source, state, fingerprint: local?.fingerprint ?? null,
        pending: { intent, fingerprint } });
      return client.publish(session, binding.workspaceId, intent, upload);
    }
    let current: NdscShareState;
    try { current = await send(); }
    catch (error) {
      if (mode === 'resume' && upload === null && error instanceof NdscShareError && error.code === 'SHARE_UPLOAD_REQUIRED') {
        upload = await payload(source);
        current = await send();
      } else {
        if (error instanceof NdscShareError && error.status === 409) await readRemote(source);
        throw error;
      }
    }
    const row = { ...source, state: current, fingerprint: uploadFingerprint(), pending: null };
    remember(row);
    options.onPublished?.(row);
    reconcile();
    if (!upload) schedule(source.projectId);
    return current;
  }
  function schedule(projectId: string) {
    if (closed) return;
    const existing = timers.get(projectId);
    if (existing) clearTimeout(existing);
    timers.set(projectId, setTimeout(() => {
      timers.delete(projectId);
      if (pendingProjects.has(projectId)) {
        schedule(projectId);
        return;
      }
      pendingProjects.add(projectId);
      void serial(projectId, async () => {
        try {
          for (const row of rows(projectId)) {
            if (row.state.status !== 'active') continue;
            try { await publishUnlocked({ projectId, sourcePath: row.sourcePath }, false, true); } catch {}
          }
        } finally { pendingProjects.delete(projectId); }
      });
    }, 850).unref());
  }
  function reconcile() {
    if (closed) return;
    const active = new Set(readRows(allRows.all()).filter(row => row.state.status === 'active').map(row => row.projectId));
    for (const [projectId, subscription] of watchers) {
      if (active.has(projectId)) continue;
      Promise.resolve(subscription.unsubscribe()).catch(() => undefined);
      watchers.delete(projectId);
    }
    for (const projectId of active) {
      if (watchers.has(projectId)) continue;
      try { watchers.set(projectId, options.subscribe(projectId, () => schedule(projectId))); } catch {}
      schedule(projectId);
    }
  }
  async function stopUnlocked(source: NdscShareSource, slug?: string) {
    const state = await readRemote(source);
    if (state.status === 'stopped' || (state.status === 'none' && !read(source)?.pending)) return state;
    if (slug && (state.status !== 'active' || state.shareId !== slug)) throw new NdscShareError(409, 'SHARE_CHANGED', 'The share has changed.');
    const { binding, session } = sessionFor(source.projectId);
    const stopped = await client.stop(session, binding.workspaceId, {
      ...source, operationId: randomUUID(), expectedGeneration: state.status === 'none' ? 0 : state.generation,
    });
    remember({ ...source, state: stopped, pending: null, fingerprint: null });
    reconcile();
    return stopped;
  }
  const timer = setInterval(() => {
    reconcile();
    for (const projectId of watchers.keys()) schedule(projectId);
  }, retryInterval).unref();
  reconcile();

  return {
    read, rows, plan, sessionFor,
    visibility(projectId: string, visibility?: 'personal' | 'team') {
      const { binding, session } = sessionFor(projectId);
      return client.visibility(session, binding.workspaceId, projectId, visibility);
    },
    status: (source: NdscShareSource) => serial(source.projectId, () => readRemote(source)),
    publish: (source: NdscShareSource, resume: boolean) => serial(source.projectId, () => publishUnlocked(source, resume, false)),
    stop: (source: NdscShareSource, slug?: string) => serial(source.projectId, () => stopUnlocked(source, slug)),
    stopProject(projectId: string) {
      return serial(projectId, async () => {
        for (const row of rows(projectId)) {
          if (row.state.status === 'active' || row.pending) await stopUnlocked({ projectId, sourcePath: row.sourcePath });
        }
      });
    },
    close() {
      closed = true;
      clearInterval(timer);
      for (const timeout of timers.values()) clearTimeout(timeout);
      for (const subscription of watchers.values()) Promise.resolve(subscription.unsubscribe()).catch(() => undefined);
      timers.clear();
      watchers.clear();
    },
  };
}
