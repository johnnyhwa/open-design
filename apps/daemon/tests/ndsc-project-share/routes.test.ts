import { once } from 'node:events';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { expect, it, vi } from 'vitest';
import { registerNdscShareRoutes } from '../../src/integrations/ndsc-project-share/routes.js';

it('does not fall back to Vela when an internal project fails authorization', async () => {
  const projectId = randomUUID();
  const app = express();
  const fallback = vi.fn((_request, response) => response.json({ fallback: true }));
  const authority = {
    binding: (id: string) => id === projectId ? { workspaceId: randomUUID(), creatorId: 'owner', origin: 'https://mf.bdms.netease.com' } : null,
    check: async () => false,
  } as unknown as Parameters<typeof registerNdscShareRoutes>[1];
  registerNdscShareRoutes(app, authority, {} as Parameters<typeof registerNdscShareRoutes>[2]);
  app.use(fallback);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing daemon address');
    const base = `http://127.0.0.1:${address.port}/api/projects`;
    const refused = await fetch(`${base}/${projectId}/files/draft.html/publish-public`, { method: 'POST' });
    expect(refused.status).toBe(403);
    expect(fallback).not.toHaveBeenCalled();
    expect(await (await fetch(`${base}/${randomUUID()}/files/draft.html/publish-public`)).json()).toEqual({ fallback: true });
  } finally { server.close(); }
});
