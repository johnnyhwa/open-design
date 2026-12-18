import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import Database from 'better-sqlite3';
import type { NdscSnapshotIntent, NdscSnapshotManifest, NdscSnapshotReceipt } from '@open-design/contracts';
import { expect, it, vi } from 'vitest';
import { NdscTeamSnapshotError } from '../../src/integrations/ndsc-team-projects/client.js';
import { createNdscSnapshotPublisher } from '../../src/integrations/ndsc-team-projects/publisher.js';
import { createNdscSnapshotVersionGuard } from '../../src/integrations/ndsc-team-projects/version-guard.js';

const workspaceId = randomUUID();
const scope = { origin: 'https://ndsc.example.test', creatorId: 'author', workspaceId };
const session = { origin: scope.origin, actorId: scope.creatorId, token: 'credential' };
const projectId = randomUUID();
const teamProjectId = randomUUID();

function deferred<Value>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>((complete) => { resolve = complete; });
  return { promise, resolve };
}

function manifest(name: string): NdscSnapshotManifest {
  return { schema: 1, project: { name, kind: 'prototype', entryFile: 'index.html', coverFile: null, createdAt: 1, updatedAt: 2 },
    files: [{ path: 'index.html', sha256: 'a'.repeat(64), bytes: 10 }], timeline: { sha256: 'b'.repeat(64), bytes: 20 } };
}

async function fixture() {
  const dataRoot = await mkdtemp(join(tmpdir(), 'ndsc-publisher-'));
  const database = new Database(':memory:');
  database.exec('CREATE TABLE projects(id TEXT PRIMARY KEY)');
  database.prepare('INSERT INTO projects VALUES (?)').run(projectId);
  const capture = vi.fn(async () => manifest('First'));
  const subscribe = vi.fn(() => ({ unsubscribe: vi.fn() }));
  const begin = vi.fn(async (_session: typeof session, _workspaceId: string, intent: NdscSnapshotIntent) =>
    ({ teamProjectId, missing: [intent.manifest.timeline], receipt: null as null | { teamProjectId: string; versionId: string; generation: number; publishedAt: number } }));
  const upload = vi.fn(async () => {});
  const tombstone = vi.fn(async () => {});
  const commit = vi.fn(async (): Promise<NdscSnapshotReceipt> => ({ teamProjectId, versionId: randomUUID(), generation: 1, publishedAt: 5 }));
  const options = { database, dataRoot, binding: () => scope, session: () => session,
    hasActiveRun: () => false, capture, subscribe, client: { begin, upload, commit }, tombstone, retryDelays: [5] };
  const create = () => createNdscSnapshotPublisher(options);
  return { begin, upload, commit, create, capture, subscribe, tombstone, dispose: async () => {
    database.close(); await rm(dataRoot, { recursive: true, force: true });
  } };
}

it('stages once, sends only missing blocks, and holds failed runs until explicit sync or a later successful run', async () => {
  const context = await fixture();
  const publisher = context.create();
  try {
    await publisher.move(projectId);
    expect(context.capture).toHaveBeenCalledTimes(1);
    expect(context.upload).toHaveBeenCalledTimes(1);
    publisher.runStarted(projectId, 'failed-run');
    publisher.changed(projectId);
    await publisher.flush(projectId);
    expect(context.begin).toHaveBeenCalledTimes(1);
    publisher.runSettled(projectId, 'failed-run', 'failed');
    publisher.changed(projectId);
    await publisher.flush(projectId);
    expect(context.capture).toHaveBeenCalledTimes(1);
    expect(publisher.status(projectId)?.state).toBe('needs-review');

    publisher.runStarted(projectId, 'next-run');
    context.capture.mockResolvedValueOnce(manifest('Later'));
    publisher.runSettled(projectId, 'next-run', 'succeeded');
    await publisher.flush(projectId);
    expect(context.commit).toHaveBeenCalledTimes(2);
    expect(context.begin.mock.calls.at(-1)?.[2].mode).toBe('sync');
    context.capture.mockResolvedValueOnce(manifest('Later'));
    await publisher.syncNow(projectId);
    expect(context.commit).toHaveBeenCalledTimes(2);
  } finally { publisher.close(); await context.dispose(); }
});

it('does not clear local publication state until the remote team snapshot has been deleted', async () => {
  const context = await fixture();
  const publisher = context.create();
  try {
    await publisher.move(projectId);
    context.tombstone.mockRejectedValueOnce(new NdscTeamSnapshotError(503, 'SNAPSHOT_SERVICE_UNAVAILABLE'));
    await expect(publisher.beforeSourceDelete(projectId)).rejects.toMatchObject({ status: 503 });
    expect(publisher.status(projectId)?.state).toBe('synced');
    await publisher.beforeSourceDelete(projectId);
    expect(context.tombstone).toHaveBeenLastCalledWith(session, workspaceId, teamProjectId);
    expect(publisher.status(projectId)).toBeNull();
  } finally { publisher.close(); await context.dispose(); }
});

it('keeps the downloaded version as the baseline and never rebases onto a newer team snapshot', async () => {
  const context = await fixture();
  const publisher = context.create();
  const baseline = { teamProjectId, versionId: randomUUID(), generation: 1, publishedAt: 5 };
  try {
    publisher.adopt(projectId, baseline);
    expect(publisher.status(projectId)).toMatchObject({ state: 'synced', head: baseline });
    await expect(publisher.syncNow(projectId, { ...baseline, versionId: randomUUID() }))
      .rejects.toMatchObject({ status: 409, code: 'SNAPSHOT_CHANGED' });
    expect(context.begin).not.toHaveBeenCalled();
    await publisher.syncNow(projectId, baseline);
    expect(context.begin.mock.calls[0]?.[2]).toMatchObject({ mode: 'sync', expectedVersionId: baseline.versionId });
  } finally { publisher.close(); await context.dispose(); }
});

it('locks outdated writes and only replaces a clean local version', async () => {
  const context = await fixture();
  const publisher = context.create();
  const baseline = { teamProjectId, versionId: randomUUID(), generation: 1, publishedAt: 5 };
  const latest = { ...baseline, versionId: randomUUID() };
  const guard = createNdscSnapshotVersionGuard({ publisher, session: () => session,
    remote: { detail: async () => ({ ...latest, state: 'shared', publisherId: scope.creatorId }) } });
  try {
    publisher.adopt(projectId, baseline);
    await expect(guard(projectId, workspaceId)).rejects.toMatchObject({ code: 'SNAPSHOT_CHANGED' });
    const update = publisher.beginLocalUpdate(projectId, latest);
    await expect(guard(projectId, workspaceId)).rejects.toMatchObject({ code: 'SNAPSHOT_CHANGED' });
    update.commit();
    update.release();
    await expect(guard(projectId, workspaceId)).resolves.toBeUndefined();
    publisher.changed(projectId);
    expect(() => publisher.beginLocalUpdate(projectId, { ...latest, versionId: randomUUID() }))
      .toThrow(expect.objectContaining({ code: 'SNAPSHOT_LOCAL_CHANGES' }));
    expect(publisher.status(projectId)?.head).toEqual(latest);
    const newer = { ...latest, versionId: randomUUID() };
    publisher.runStarted(projectId, 'active');
    expect(() => publisher.beginLocalUpdate(projectId, newer, { backupLocal: true }))
      .toThrow(expect.objectContaining({ code: 'SNAPSHOT_RUN_ACTIVE' }));
    publisher.runSettled(projectId, 'active', 'failed');
    const confirmed = publisher.beginLocalUpdate(projectId, newer, { backupLocal: true });
    confirmed.commit();
    confirmed.release();
    expect(publisher.status(projectId)).toMatchObject({ head: newer, dirty: false, state: 'synced' });
  } finally { publisher.close(); await context.dispose(); }
});

it('does not delete a team publication when deleting a copy that was moved to Personal', async () => {
  const context = await fixture();
  const publisher = context.create();
  const baseline = { teamProjectId, versionId: randomUUID(), generation: 1, publishedAt: 5 };
  try {
    publisher.adopt(projectId, baseline);
    publisher.detach(projectId, { teamProjectId, versionId: baseline.versionId, generation: 2 });
    await publisher.beforeSourceDelete(projectId);
    expect(publisher.status(projectId)).toBeNull();
    expect(context.tombstone).not.toHaveBeenCalled();
  } finally { publisher.close(); await context.dispose(); }
});

it('recovers the same pending intent after a lost commit response and never sends a later auth-refused update', async () => {
  const context = await fixture();
  let publisher = context.create();
  try {
    context.commit.mockRejectedValueOnce(new NdscTeamSnapshotError(503, 'UNAVAILABLE'));
    await expect(publisher.move(projectId)).rejects.toMatchObject({ code: 'UNAVAILABLE' });
    const operationId = context.begin.mock.calls[0]![2].operationId;
    publisher.close();
    publisher = context.create();
    const receipt = { teamProjectId, versionId: randomUUID(), generation: 1, publishedAt: 5 };
    context.begin.mockResolvedValueOnce({ teamProjectId, missing: [], receipt });
    await publisher.syncNow(projectId);
    expect(context.begin.mock.calls.at(-1)?.[2].operationId).toBe(operationId);
    expect(context.capture).toHaveBeenCalledTimes(1);
    expect(publisher.status(projectId)?.head).toEqual(receipt);

    context.capture.mockResolvedValueOnce(manifest('Auth lost'));
    context.begin.mockRejectedValueOnce(new NdscTeamSnapshotError(403, 'FORBIDDEN'));
    await expect(publisher.syncNow(projectId)).rejects.toMatchObject({ status: 403 });
    publisher.changed(projectId);
    await publisher.flush(projectId);
    expect(context.commit).toHaveBeenCalledTimes(1);
    expect(publisher.status(projectId)?.state).toBe('authorization-required');
  } finally { publisher.close(); await context.dispose(); }
});

it('keeps a failed concurrent run blocked when its already-running peer succeeds', async () => {
  const context = await fixture();
  const publisher = context.create();
  try {
    await publisher.move(projectId);
    publisher.runStarted(projectId, 'first');
    publisher.runStarted(projectId, 'peer');
    publisher.runSettled(projectId, 'first', 'failed');
    publisher.runSettled(projectId, 'peer', 'succeeded');
    await publisher.flush(projectId);
    expect(context.capture).toHaveBeenCalledTimes(1);
    expect(publisher.status(projectId)?.state).toBe('needs-review');
    publisher.runStarted(projectId, 'later');
    context.capture.mockResolvedValueOnce(manifest('Reviewed'));
    publisher.runSettled(projectId, 'later', 'succeeded');
    await publisher.flush(projectId);
    expect(context.commit).toHaveBeenCalledTimes(2);
  } finally { publisher.close(); await context.dispose(); }
});

it('uploads a frozen version once and queues edits made while its commit is in flight', async () => {
  const context = await fixture();
  const publisher = context.create();
  try {
    const started = deferred<void>();
    const committing = deferred<NdscSnapshotReceipt>();
    context.commit.mockImplementationOnce(() => { started.resolve(); return committing.promise; });
    const first = publisher.move(projectId);
    await started.promise;
    publisher.changed(projectId);
    committing.resolve({ teamProjectId, versionId: randomUUID(), generation: 1, publishedAt: 1 });
    await first;
    expect(publisher.status(projectId)?.dirty).toBe(true);
    context.capture.mockResolvedValueOnce(manifest('Latest'));
    await publisher.flush(projectId);
    expect(context.begin.mock.calls.map(([, , intent]) => intent.manifest.project.name)).toEqual(['First', 'Latest']);
    expect(publisher.status(projectId)?.state).toBe('synced');
  } finally { publisher.close(); await context.dispose(); }
});

it('starts a new publication at a successful run boundary without a manual sync', async () => {
  const context = await fixture();
  const publisher = context.create();
  try {
    await publisher.move(projectId);
    publisher.runStarted(projectId, 'automatic');
    context.capture.mockResolvedValueOnce(manifest('Automatically captured'));
    publisher.runSettled(projectId, 'automatic', 'succeeded');
    await vi.waitFor(() => expect(publisher.status(projectId)?.state).toBe('synced'));
    expect(context.begin.mock.calls.map(([, , intent]) => intent.manifest.project.name)).toEqual(['First', 'Automatically captured']);
  } finally { publisher.close(); await context.dispose(); }
});

it('does not resurrect a locally detached project from an in-flight publish receipt', async () => {
  const context = await fixture();
  const publisher = context.create();
  try {
    const head = (await publisher.move(projectId))!;
    context.capture.mockResolvedValueOnce(manifest('Editing'));
    const began = deferred<void>();
    const committing = deferred<NdscSnapshotReceipt>();
    context.commit.mockImplementationOnce(() => { began.resolve(); return committing.promise; });
    const sync = publisher.syncNow(projectId);
    await began.promise;
    const detached = { teamProjectId, generation: 2, versionId: head.versionId };
    publisher.detach(projectId, detached);
    committing.resolve({ ...head, versionId: randomUUID() });
    await expect(sync).rejects.toMatchObject({ status: 403 });
    publisher.changed(projectId);
    await publisher.flush(projectId);
    expect(publisher.status(projectId)).toMatchObject({ state: 'unshared', head: null, detached });
    context.commit.mockResolvedValueOnce({ ...head, generation: 3, versionId: randomUUID() });
    await publisher.restore(projectId, detached);
    expect(context.begin.mock.calls.at(-1)?.[2]).toMatchObject({ mode: 'restore',
      expectedGeneration: detached.generation, expectedVersionId: detached.versionId });
    expect(publisher.status(projectId)).toMatchObject({ state: 'synced', head: { generation: 3 }, detached: null });
  } finally { publisher.close(); await context.dispose(); }
});
