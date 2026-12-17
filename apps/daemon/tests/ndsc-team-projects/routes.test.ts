import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import express from 'express';
import { expect, it, vi } from 'vitest';
import { createNdscProjectAuthority } from '../../src/integrations/ndsc-workspaces/project-authority.js';
import type { NdscWorkspaceService } from '../../src/integrations/ndsc-workspaces/selection.js';
import type { SnapshotRemoteDetail } from '../../src/integrations/ndsc-team-projects/mirror-client.js';
import type { createNdscSnapshotPublisher } from '../../src/integrations/ndsc-team-projects/publisher.js';
import { registerNdscSnapshotRoutes } from '../../src/integrations/ndsc-team-projects/routes.js';

it('routes each operation within a verified NDSC workspace without exposing credentials', async () => {
  const workspaceId = randomUUID();
  const sourceProjectId = randomUUID();
  const teamProjectId = randomUUID();
  const versionId = randomUUID();
  const session = { actorId: 'owner', origin: 'https://ndsc.example.test', token: 'private-app-credential' };
  let activeSession = session;
  const verification = vi.fn(async (id: string) => ({ session: activeSession, workspace: { id, name: 'Team', role: 'member' } }));
  const authority = createNdscProjectAuthority({ session: () => activeSession, verify: verification } as unknown as NdscWorkspaceService,
    () => true, (id) => id === sourceProjectId ? { origin: session.origin, creatorId: 'owner', workspaceId } : null);
  const receipt = { teamProjectId, versionId, generation: 1, publishedAt: 5 };
  const publisher = {
    move: vi.fn(async () => receipt), syncNow: vi.fn(async () => receipt),
    status: vi.fn((): ReturnType<ReturnType<typeof createNdscSnapshotPublisher>['status']> => null),
    restore: vi.fn(async () => receipt), detach: vi.fn(), forget: vi.fn(),
  };
  const remote = {
    list: vi.fn(async () => []),
    detail: vi.fn(async (): Promise<SnapshotRemoteDetail> => ({ ...receipt, state: 'shared', publisherId: 'owner', sourceProjectId })),
    unshare: vi.fn(async () => ({ teamProjectId, generation: 2, versionId })),
    tombstone: vi.fn(async () => ({ generation: 3 })),
  };
  const mirrorId = 'ndsc-mirror-' + randomUUID();
  const mirrors = { open: vi.fn(async () => ({ id: mirrorId, snapshot: { ...receipt, publisherId: 'owner', workspaceId, readOnly: true as const } })) };
  const app = express();
  app.use(express.json());
  registerNdscSnapshotRoutes(app, { authority, session: () => activeSession, publisher, mirrors, remote });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing address');
    const base = `http://127.0.0.1:${address.port}/api/account/workspaces/${workspaceId}/team-projects`;
    const send = (path: string, method = 'GET', body?: object, headers: Record<string, string> = {}) =>
      fetch(base + path, { method, headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}) });
    expect((await send('', 'POST', { sourceProjectId })).status).toBe(400);
    expect((await send('', 'POST', { sourceProjectId, confirm: true }, { 'x-od-workspace-id': 'velaroot' })).status).toBe(403);
    expect(publisher.move).not.toHaveBeenCalled();
    expect((await send('', 'POST', { sourceProjectId, confirm: true })).status).toBe(200);
    expect(publisher.move).toHaveBeenCalledWith(sourceProjectId);
    const listed = await (await send('')).text();
    expect(listed).not.toContain(session.token);
    expect(remote.list).toHaveBeenCalledWith(activeSession, workspaceId);
    remote.list.mockImplementationOnce(async () => { activeSession = { ...session, token: 'reauthorized' }; return []; });
    expect((await send('')).status).toBe(401);
    activeSession = session;
    expect(await (await send(`/${teamProjectId}/open`, 'POST')).json())
      .toMatchObject({ id: sourceProjectId, snapshot: { readOnly: false } });
    activeSession = { ...session, actorId: 'viewer' };
    expect((await send('', 'POST', { sourceProjectId, confirm: true })).status).toBe(403);
    expect((await send(`/${teamProjectId}/sync`, 'POST')).status).toBe(403);
    expect(await (await send(`/${teamProjectId}/open`, 'POST')).json())
      .toMatchObject({ id: mirrorId, snapshot: { readOnly: true } });
    expect(mirrors.open).toHaveBeenCalledWith(workspaceId, teamProjectId);
    activeSession = session;
    expect((await send(`/${teamProjectId}/sync`, 'POST')).status).toBe(200);
    expect(publisher.syncNow).toHaveBeenCalledWith(sourceProjectId, receipt);
    expect((await send(`/${teamProjectId}/unshare`, 'POST')).status).toBe(200);
    expect(publisher.detach).toHaveBeenCalledWith(sourceProjectId, { teamProjectId, generation: 2, versionId });
    const unshared = { teamProjectId, generation: 2, versionId: null };
    publisher.status.mockReturnValueOnce({ state: 'unshared', head: null, detached: unshared, dirty: false, errorCode: null, retryAt: null });
    remote.detail.mockResolvedValueOnce({ ...unshared, publisherId: 'owner', sourceProjectId, state: 'unshared' });
    expect((await send('', 'POST', { sourceProjectId, confirm: true })).status).toBe(200);
    expect(publisher.restore).toHaveBeenCalledWith(sourceProjectId, unshared);
    expect((await send(`/${teamProjectId}`, 'DELETE')).status).toBe(200);
    expect(publisher.forget).toHaveBeenCalledWith(sourceProjectId);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
