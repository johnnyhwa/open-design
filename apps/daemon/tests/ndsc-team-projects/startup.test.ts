import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { startDaemonRuntime } from '../../src/daemon-startup.js';
import { closeDatabase, insertProject, openDatabase } from '../../src/db.js';
import { createSnapshotOutbox } from '../../src/integrations/ndsc-team-projects/outbox.js';
import { bindNdscProject } from '../../src/integrations/ndsc-workspaces/project-bindings.js';

it('starts the daemon with an existing NDSC team project in the publication outbox', async () => {
  const dataDir = process.env.OD_DATA_DIR;
  if (!dataDir) throw new Error('The isolated daemon test data directory is required');
  const projectId = randomUUID();
  const now = Date.now();
  const scope = { origin: 'https://ndsc.example.test', workspaceId: randomUUID(), creatorId: 'author' };
  const head = { teamProjectId: randomUUID(), versionId: randomUUID(), generation: 1, publishedAt: now };
  const database = openDatabase(process.cwd(), { dataDir });
  try {
    insertProject(database, { id: projectId, name: 'Published draft', createdAt: now, updatedAt: now });
    bindNdscProject(database, projectId, scope);
    createSnapshotOutbox(database).put({
      projectId, scope, head, pending: null, lastDigest: 'a'.repeat(64), change: 0,
      dirty: false, blocked: false, running: [], reviewPeers: [], attempts: 0,
      retryAt: null, state: 'synced', errorCode: null,
    });
  } finally {
    closeDatabase();
  }

  vi.stubEnv('OD_NDSC_AUTH_ORIGIN', scope.origin);
  try {
    const daemon = await startDaemonRuntime({ port: 0 });
    try {
      const health = await fetch(new URL('/api/health', daemon.url));
      expect(health.ok).toBe(true);
      expect(await health.json()).toMatchObject({ ok: true });
      const outbox = createSnapshotOutbox(openDatabase(process.cwd(), { dataDir }));
      expect(outbox.get(projectId)).toMatchObject({ head, state: 'waiting', dirty: true });
    } finally {
      await daemon.stop();
    }
  } finally {
    vi.unstubAllEnvs();
  }
}, 60_000);
