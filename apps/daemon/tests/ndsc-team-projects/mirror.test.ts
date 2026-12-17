import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, stat, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import Database from 'better-sqlite3';
import type { NdscSnapshotManifest } from '@open-design/contracts';
import { expect, it, vi } from 'vitest';
import { createNdscSnapshotMirrors } from '../../src/integrations/ndsc-team-projects/mirror.js';
import { NdscTeamSnapshotError } from '../../src/integrations/ndsc-team-projects/client.js';

const workspaceId = randomUUID();
const teamProjectId = randomUUID();
const session = { origin: 'https://ndsc.example.test', actorId: 'viewer', token: 'startup-token' };
const timelineBytes = Buffer.from(JSON.stringify({ schema: 1, conversations: [] }));
const describeBlock = (bytes: Buffer) => ({ sha256: createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length });

function snapshot(name: string) {
  const bytes = Buffer.from('<h1>' + name + '</h1>');
  const manifest: NdscSnapshotManifest = { schema: 1,
    project: { name, kind: 'prototype', entryFile: 'index.html', coverFile: null, createdAt: 1, updatedAt: 2 },
    files: [{ path: 'index.html', ...describeBlock(bytes) }], timeline: describeBlock(timelineBytes) };
  return { teamProjectId, versionId: randomUUID(), manifest, publishedAt: 10, bytes };
}

it('publishes a new local pointer only after all files and timeline verify', async () => {
  const dataRoot = await mkdtemp(join(tmpdir(), 'ndsc-mirror-'));
  const database = new Database(':memory:');
  let current = snapshot('First');
  let fail = false;
  let actor = session;
  const detail = vi.fn(async () => ({ teamProjectId, versionId: current.versionId, publisherId: 'author', state: 'shared' as const, generation: 1 }));
  const version = vi.fn(async () => current);
  const verifyVersion = vi.fn(async () => {});
  const blob = vi.fn(async (_session, _workspaceId, _teamProjectId, _versionId, sha256: string) =>
    new Response(Uint8Array.from(sha256 === current.manifest.timeline.sha256 ? timelineBytes : fail ? Buffer.from('corrupt') : current.bytes)));
  const mirrors = createNdscSnapshotMirrors({ database, dataRoot, session: () => actor,
    client: { detail, version, verifyVersion, blob }, localProjectExists: () => false });
  try {
    const first = await mirrors.open(workspaceId, teamProjectId);
    expect(first.id).not.toBe(teamProjectId);
    expect(first.snapshot.versionId).toBe(current.versionId);
    const view = await mirrors.view(first.id, workspaceId);
    expect(view.timeline.conversations).toEqual([]);
    expect(await stat(join(view.root, 'index.html'))).toBeDefined();
    current = snapshot('Second');
    fail = true;
    await expect(mirrors.open(workspaceId, teamProjectId)).rejects.toMatchObject({ code: 'SNAPSHOT_BLOB_MISMATCH' });
    expect((await mirrors.view(first.id, workspaceId)).entry.versionId).toBe(first.snapshot.versionId);
    expect(verifyVersion).toHaveBeenCalled();
    fail = false;
    const second = await mirrors.open(workspaceId, teamProjectId);
    expect(second.id).toBe(first.id);
    expect(second.snapshot.versionId).toBe(current.versionId);
    actor = { ...session, actorId: 'other' };
    await expect(mirrors.view(first.id, workspaceId)).rejects.toMatchObject({ status: 403 });
    actor = session;
    detail.mockRejectedValueOnce(new NdscTeamSnapshotError(404, 'SNAPSHOT_NOT_FOUND'));
    await expect(mirrors.view(first.id, workspaceId)).rejects.toMatchObject({ status: 404 });
    expect(mirrors.lookup(first.id)?.revoked).toBe(true);
  } finally { database.close(); await rm(dataRoot, { recursive: true, force: true }); }
});
