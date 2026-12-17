import { createHash, randomUUID } from 'node:crypto';
import { link, lstat, mkdir, mkdtemp, open, readFile, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type Database from 'better-sqlite3';
import {
  isNdscSnapshotId, ndscSnapshotBlobs, readNdscSnapshotManifest, readNdscSnapshotTimeline,
  type NdscSnapshotBlob, type NdscSnapshotManifest,
} from '@open-design/contracts';
import type { NdscWorkspaceSession } from '../ndsc-workspaces/credential-client.js';
import { NdscTeamSnapshotError } from './client.js';
import { createNdscMirrorClient, type SnapshotMirrorClient, type SnapshotRemoteDetail } from './mirror-client.js';

const prefix = 'ndsc-mirror-';
const denied = () => new NdscTeamSnapshotError(403, 'SNAPSHOT_ACCESS_DENIED');
const missing = () => new NdscTeamSnapshotError(404, 'SNAPSHOT_NOT_FOUND');
const mismatch = () => new NdscTeamSnapshotError(502, 'SNAPSHOT_BLOB_MISMATCH');
const changed = () => new NdscTeamSnapshotError(409, 'SNAPSHOT_CHANGED');
type Scope = { origin: string; workspaceId: string; actorId: string; teamProjectId: string };
export type NdscMirrorEntry = Scope & {
  id: string; publisherId: string; publisherName?: string; versionId: string; directoryId: string; generation: number;
  manifest: NdscSnapshotManifest; publishedAt: number; revoked: boolean;
};

export function isNdscMirrorId(value: unknown): value is string {
  return typeof value === 'string' && value.startsWith(prefix) && isNdscSnapshotId(value.slice(prefix.length));
}

async function syncDirectory(directory: string) {
  const handle = await open(directory, 'r');
  try { await handle.sync(); } finally { await handle.close(); }
}

async function stageBlock(response: Response, descriptor: NdscSnapshotBlob, path: string) {
  if (!response.body && descriptor.bytes !== 0) throw mismatch();
  const handle = await open(path, 'wx', 0o600);
  const reader = response.body?.getReader();
  const hash = createHash('sha256');
  let size = 0;
  try {
    while (reader) {
      const piece = await reader.read();
      if (piece.done) break;
      size += piece.value.byteLength;
      if (size > descriptor.bytes) throw mismatch();
      hash.update(piece.value);
      await handle.writeFile(piece.value);
    }
    if (size !== descriptor.bytes || hash.digest('hex') !== descriptor.sha256) throw mismatch();
    await handle.chmod(0o400);
    await handle.sync();
  } finally {
    try { await handle.close(); } finally {
      await reader?.cancel().catch(() => {});
      reader?.releaseLock();
    }
  }
}

export function createNdscSnapshotMirrors(options: {
  database: Database.Database; dataRoot: string;
  session: () => NdscWorkspaceSession | null; localProjectExists: (id: string) => boolean; client?: SnapshotMirrorClient;
}) {
  const { database, dataRoot } = options;
  const client = options.client ?? createNdscMirrorClient();
  const root = join(dataRoot, 'ndsc-team-snapshots', 'mirrors');
  const lanes = new Map<string, Promise<NdscMirrorEntry>>();
  database.exec(`CREATE TABLE IF NOT EXISTS ndsc_team_snapshot_mirrors (
    mirror_id TEXT PRIMARY KEY, scope_key TEXT UNIQUE NOT NULL, payload TEXT NOT NULL
  )`);
  const byId = database.prepare<[string], { payload: string }>('SELECT payload FROM ndsc_team_snapshot_mirrors WHERE mirror_id=?');
  const byScope = database.prepare<[string], { payload: string }>('SELECT payload FROM ndsc_team_snapshot_mirrors WHERE scope_key=?');
  const write = database.prepare(`INSERT INTO ndsc_team_snapshot_mirrors(mirror_id,scope_key,payload) VALUES (?,?,?)
    ON CONFLICT(scope_key) DO UPDATE SET payload=excluded.payload`);
  const key = (scope: Scope) => JSON.stringify([scope.origin, scope.workspaceId, scope.actorId, scope.teamProjectId]);
  const store = (entry: NdscMirrorEntry) => write.run(entry.id, key(entry), JSON.stringify(entry));
  const decode = (row: { payload: string } | undefined) => row ? JSON.parse(row.payload) as NdscMirrorEntry : null;
  const lookup = (id: string) => isNdscMirrorId(id) ? decode(byId.get(id)) : null;
  function directory(entry: NdscMirrorEntry) {
    if (!isNdscMirrorId(entry.id) || !isNdscSnapshotId(entry.directoryId)) throw missing();
    return join(root, entry.id, entry.directoryId);
  }
  function sessionFor(scope: Scope, original?: NdscWorkspaceSession) {
    const session = options.session();
    if (!session) throw new NdscTeamSnapshotError(401, 'SNAPSHOT_AUTHORIZATION_REQUIRED');
    if (session.origin !== scope.origin || session.actorId !== scope.actorId ||
        (original && session.token !== original.token)) throw denied();
    return session;
  }
  function revoke(entry: NdscMirrorEntry) {
    const current = lookup(entry.id);
    if (current?.directoryId === entry.directoryId && !current.revoked) store({ ...current, revoked: true });
  }
  function revokeFor(error: unknown, entry: NdscMirrorEntry) {
    if (error instanceof NdscTeamSnapshotError && [401, 403, 404].includes(error.status)) revoke(entry);
  }
  function requireShared(detail: SnapshotRemoteDetail, expected?: { generation: number; publisherId: string }): asserts detail is SnapshotRemoteDetail & { versionId: string } {
    if (detail.state !== 'shared' || !detail.versionId || (expected &&
        (detail.generation !== expected.generation || detail.publisherId !== expected.publisherId))) throw missing();
  }

  async function materialize(scope: Scope, initialSession: NdscWorkspaceSession) {
    const previous = decode(byScope.get(key(scope)));
    let head: SnapshotRemoteDetail;
    try {
      head = await client.detail(sessionFor(scope, initialSession), scope.workspaceId, scope.teamProjectId);
      requireShared(head);
    } catch (error) {
      if (previous) revokeFor(error, previous);
      throw error;
    }
    sessionFor(scope, initialSession);
    if (previous && !previous.revoked && previous.versionId === head.versionId && previous.generation === head.generation &&
        previous.publisherId === head.publisherId && (await lstat(directory(previous)).catch(() => null))?.isDirectory()) return previous;
    const snapshot = await client.version(sessionFor(scope, initialSession), scope.workspaceId, scope.teamProjectId, head.versionId);
    const manifest = readNdscSnapshotManifest(snapshot.manifest);
    if (!manifest || snapshot.teamProjectId !== scope.teamProjectId || snapshot.versionId !== head.versionId) throw changed();
    let id = previous?.id ?? prefix + randomUUID();
    if (previous && options.localProjectExists(id)) throw changed();
    while (options.localProjectExists(id) || (!previous && lookup(id))) id = prefix + randomUUID();
    const entry: NdscMirrorEntry = { ...scope, id, directoryId: randomUUID(), versionId: snapshot.versionId, generation: head.generation,
      publisherId: head.publisherId, manifest, publishedAt: snapshot.publishedAt, revoked: false,
      ...(head.publisherName ? { publisherName: head.publisherName } : {}) };
    await mkdir(root, { recursive: true, mode: 0o700 });
    const temporary = await mkdtemp(join(root, 'incoming-'));
    const published = directory(entry);
    let installed = false;
    let committed = false;
    try {
      const blocks = join(temporary, 'blocks');
      const tree = join(temporary, 'version');
      const files = join(tree, 'files');
      await mkdir(blocks);
      await mkdir(files, { recursive: true });
      for (const descriptor of ndscSnapshotBlobs(manifest)) {
        const response = await client.blob(sessionFor(scope, initialSession), scope.workspaceId, scope.teamProjectId,
          snapshot.versionId, descriptor.sha256);
        await stageBlock(response, descriptor, join(blocks, descriptor.sha256));
      }
      const encoded = await readFile(join(blocks, manifest.timeline.sha256));
      let history: unknown;
      try { history = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(encoded)); } catch {}
      if (!readNdscSnapshotTimeline(history, manifest)) throw mismatch();
      await link(join(blocks, manifest.timeline.sha256), join(tree, 'timeline.json'));
      const directories = new Set([files, tree]);
      for (const descriptor of manifest.files) {
        const path = join(files, descriptor.path);
        const parent = dirname(path);
        if (!directories.has(parent)) await mkdir(parent, { recursive: true });
        for (let cursor = parent; cursor !== tree && !directories.has(cursor); cursor = dirname(cursor)) directories.add(cursor);
        await link(join(blocks, descriptor.sha256), path);
      }
      for (const folder of [...directories].sort((left, right) => right.length - left.length)) await syncDirectory(folder);
      const finalHead = await client.detail(sessionFor(scope, initialSession), scope.workspaceId, scope.teamProjectId);
      requireShared(finalHead, head);
      if (finalHead.versionId !== entry.versionId) {
        await client.verifyVersion(sessionFor(scope, initialSession), scope.workspaceId, scope.teamProjectId, entry.versionId);
      }
      sessionFor(scope, initialSession);
      await mkdir(dirname(published), { recursive: true, mode: 0o700 });
      await rename(tree, published);
      installed = true;
      await syncDirectory(dirname(published));
      await syncDirectory(root);
      await syncDirectory(dirname(root));
      sessionFor(scope, initialSession);
      if (options.localProjectExists(id)) throw changed();
      store(entry);
      committed = true;
      return entry;
    } catch (error) {
      if (previous && error instanceof NdscTeamSnapshotError && [401, 403].includes(error.status)) revokeFor(error, previous);
      throw error;
    } finally {
      if (installed && !committed) await rm(published, { recursive: true, force: true }).catch(() => {});
      await rm(temporary, { recursive: true, force: true }).catch(() => {});
    }
  }

  async function openMirror(workspaceId: string, teamProjectId: string) {
    if (!isNdscSnapshotId(workspaceId) || !isNdscSnapshotId(teamProjectId)) throw missing();
    const session = options.session();
    if (!session) throw new NdscTeamSnapshotError(401, 'SNAPSHOT_AUTHORIZATION_REQUIRED');
    const scope = { origin: session.origin, actorId: session.actorId, workspaceId, teamProjectId };
    const scopeKey = key(scope);
    let work = lanes.get(scopeKey);
    if (!work) {
      work = materialize(scope, session).finally(() => { lanes.delete(scopeKey); });
      lanes.set(scopeKey, work);
    }
    const entry = await work;
    sessionFor(entry, session);
    return { id: entry.id, snapshot: { workspaceId, teamProjectId, versionId: entry.versionId, generation: entry.generation,
      publisherId: entry.publisherId, readOnly: true as const } };
  }
  async function authorize(id: string, workspaceId: string) {
    const entry = lookup(id);
    if (!entry || entry.revoked || options.localProjectExists(id)) throw missing();
    if (entry.workspaceId !== workspaceId) throw denied();
    const issued = sessionFor(entry);
    let verifiedVersionId: string | null = null;
    try {
      const current = await client.detail(issued, workspaceId, entry.teamProjectId);
      requireShared(current, entry);
      verifiedVersionId = current.versionId;
      if (entry.versionId !== current.versionId) await client.verifyVersion(issued, workspaceId, entry.teamProjectId, entry.versionId);
    } catch (error) {
      revokeFor(error, entry);
      throw error;
    }
    sessionFor(entry, issued);
    if (lookup(id)?.directoryId !== entry.directoryId || lookup(id)?.revoked) throw changed();
    return { entry, root: join(directory(entry), 'files'), session: issued, latestVersionId: verifiedVersionId };
  }
  async function view(id: string, workspaceId: string) {
    const authorized = await authorize(id, workspaceId);
    const content = await readFile(join(directory(authorized.entry), 'timeline.json')).catch(() => { throw missing(); });
    const expected = authorized.entry.manifest.timeline;
    if (content.byteLength !== expected.bytes || createHash('sha256').update(content).digest('hex') !== expected.sha256) throw mismatch();
    let payload: unknown;
    try { payload = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(content)); } catch {}
    const timeline = readNdscSnapshotTimeline(payload, authorized.entry.manifest);
    if (!timeline) throw mismatch();
    sessionFor(authorized.entry, authorized.session);
    return { ...authorized, timeline };
  }
  return { open: openMirror, lookup, authorize, view, sessionFor };
}
