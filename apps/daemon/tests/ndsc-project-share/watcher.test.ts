import Database from 'better-sqlite3';
import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { createNdscShareClient } from '../../src/integrations/ndsc-project-share/client.js';
import { createNdscPublication } from '../../src/integrations/ndsc-project-share/publication.js';

it('updates a saved draft in place and stops watching on revocation', async () => {
  vi.useFakeTimers();
  const database = new Database(':memory:');
  database.exec('CREATE TABLE projects (id TEXT PRIMARY KEY)');
  const source = { projectId: randomUUID(), sourcePath: 'draft.html' };
  database.prepare('INSERT INTO projects VALUES (?)').run(source.projectId);
  const origin = 'https://mf.bdms.netease.com';
  const workspaceId = randomUUID();
  const shareId = randomUUID();
  const session = { origin, token: 'test-token', actorId: 'owner' };
  let state: Record<string, unknown> = { status: 'none' };
  let saves = 0;
  const transport = vi.fn(async (_url, init) => {
    if (init?.method === 'POST') {
      saves++;
      state = { status: 'active', shareId, revisionId: randomUUID(), generation: 0, url: origin + '/opendesign/share/' + shareId };
    } else if (init?.method === 'DELETE') {
      state = { status: 'stopped', shareId, generation: 1, stoppedAt: 1, retainedUntil: 100 };
    }
    return Response.json(state);
  });
  let onFileChange: (() => void) | undefined;
  let sourceHtml = '<h1>First version</h1>';
  const unsubscribe = vi.fn();
  const service = createNdscPublication({
    database,
    binding: () => ({ origin, workspaceId, creatorId: session.actorId }),
    session: () => session,
    plan: async () => ({ entryPath: 'index.html', files: [{ file: 'index.html', data: sourceHtml }],
      summary: { fileCount: 1, totalBytes: sourceHtml.length, exceedsSizeLimit: false, exclusions: [] } }),
    subscribe: (_projectId, onChange) => { onFileChange = onChange; return { unsubscribe }; },
  }, createNdscShareClient(transport));
  try {
    const first = await service.publish(source, false);
    await vi.advanceTimersByTimeAsync(1000);
    expect(saves).toBe(1);
    sourceHtml = '<h1>Second version</h1>';
    onFileChange?.();
    onFileChange?.();
    await vi.advanceTimersByTimeAsync(1000);
    expect(saves).toBe(2);
    expect(service.read(source)?.state).toMatchObject({ status: 'active', shareId });
    expect(service.read(source)?.state).not.toEqual(first);
    await service.stop(source, shareId);
    expect(unsubscribe).toHaveBeenCalledOnce();
    sourceHtml = '<h1>Private update</h1>';
    onFileChange?.();
    await vi.advanceTimersByTimeAsync(1000);
    expect(saves).toBe(2);
  } finally {
    service.close();
    database.close();
    vi.useRealTimers();
  }
});
