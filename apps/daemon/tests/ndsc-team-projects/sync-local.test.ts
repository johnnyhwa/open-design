import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { getProject, insertProject, openDatabase } from '../../src/db.js';
import { createNdscSnapshotDownload } from '../../src/integrations/ndsc-team-projects/download.js';
import type { NdscMirrorEntry } from '../../src/integrations/ndsc-team-projects/mirror.js';
import { bindNdscProject, getNdscProjectBinding } from '../../src/integrations/ndsc-workspaces/project-bindings.js';

it('replaces the local files only after verification and retains the previous files as a backup', async () => {
  const dataDir = await mkdtemp(join(tmpdir(), 'ndsc-sync-local-'));
  const db = openDatabase(process.cwd(), { dataDir });
  const sourceId = randomUUID();
  const teamProjectId = randomUUID();
  const workspaceId = randomUUID();
  const scope = { workspaceId, origin: 'https://ndsc.example.test', creatorId: 'author' };
  const snapshot = { teamProjectId, versionId: randomUUID(), generation: 1, publishedAt: 5 };
  const mirrorId = `ndsc-mirror-${randomUUID()}`;
  const coverDigest = 'c'.repeat(64);
  const coverFile = `ndsc-snapshot-history/project-cover-${coverDigest}.jpg`;
  const entry: NdscMirrorEntry = { ...snapshot, id: mirrorId, workspaceId, origin: scope.origin, publisherId: scope.creatorId,
    actorId: scope.creatorId, revoked: false, directoryId: randomUUID(), manifest: { schema: 1,
      project: { name: 'New project', kind: 'prototype', entryFile: 'index.html', coverFile, createdAt: 1, updatedAt: 4 },
      files: [{ path: 'index.html', sha256: 'a'.repeat(64), bytes: 3 }, { path: coverFile, sha256: coverDigest, bytes: 5 }],
      timeline: { sha256: 'b'.repeat(64), bytes: 3 },
    } };
  const projectsRoot = join(dataDir, 'projects');
  const local = join(projectsRoot, sourceId);
  const mirrorRoot = join(dataDir, 'fixture-mirror');
  const backupRoot = join(dataDir, 'fixture-backups');
  const commit = vi.fn();
  const release = vi.fn();
  try {
    await mkdir(local, { recursive: true });
    await mkdir(join(mirrorRoot, 'ndsc-snapshot-history'), { recursive: true });
    await writeFile(join(local, 'index.html'), 'old');
    await writeFile(join(mirrorRoot, 'index.html'), 'new');
    await writeFile(join(mirrorRoot, coverFile), 'cover');
    insertProject(db, { id: sourceId, name: 'Old project', createdAt: 1, updatedAt: 2 });
    bindNdscProject(db, sourceId, scope);
    const install = createNdscSnapshotDownload({ db, projectsRoot, adopt: vi.fn(), replacement: { backupRoot, begin: () => ({ commit, release }) },
      mirrors: {
        open: async () => ({ id: mirrorId, snapshot: { ...snapshot, workspaceId, publisherId: scope.creatorId, readOnly: true } }),
        view: async () => ({ entry, root: mirrorRoot, session: { origin: scope.origin, actorId: scope.creatorId, token: 'fixture' },
          latestVersionId: snapshot.versionId, timeline: { schema: 1, conversations: [] } }),
      },
    });
    const verify = vi.fn(async () => {});
    verify.mockRejectedValueOnce(new Error('The team version changed'));
    await expect(install(sourceId, scope, snapshot, verify)).rejects.toThrow('The team version changed');
    expect(await readFile(join(local, 'index.html'), 'utf8')).toBe('old');
    expect(commit).not.toHaveBeenCalled();
    expect(release).toHaveBeenCalledTimes(1);
    await expect(install(sourceId, scope, snapshot, verify)).resolves.toEqual({ id: sourceId, snapshot });
    expect(await readFile(join(local, 'index.html'), 'utf8')).toBe('new');
    expect(await readdir(local)).toEqual(['index.html']);
    expect(getProject(db, sourceId)?.metadata?.coverFile).toBeUndefined();
    expect(getProject(db, sourceId)?.name).toBe('New project');
    expect(getNdscProjectBinding(db, sourceId)).toEqual(scope);
    const backups = await readdir(backupRoot);
    await expect(Promise.any(backups.map(async (backup) => readFile(join(backupRoot, backup, 'files', 'index.html'), 'utf8')))).resolves.toBe('old');
    expect(commit).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(2);
  } finally { db.close(); await rm(dataDir, { recursive: true, force: true }); }
});
