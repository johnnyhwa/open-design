import { once } from 'node:events';
import express from 'express';
import { expect, it, vi } from 'vitest';
import { createNdscPrototypeTemplateClient } from '../../src/integrations/ndsc-prototype-templates/client.js';
import { registerNdscPrototypeTemplateRoutes } from '../../src/routes/ndsc-prototype-templates.js';

const endpoint = '/api/ndsc/prototype-templates';
const id = '11111111-1111-4111-8111-111111111111';

async function withRoutes(request: typeof fetch | null, verify: (base: string) => Promise<void>) {
  const app = express();
  registerNdscPrototypeTemplateRoutes(app, {
    client: request ? createNdscPrototypeTemplateClient('https://ndsc.example.test', request) : null,
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test port');
    await verify('http://127.0.0.1:' + address.port + endpoint);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

it('forwards only supported public filters and reads current prompt by UUID', async () => {
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ data: [], nextCursor: null, totalCount: 0 }))
    .mockResolvedValueOnce(Response.json({ data: { id, originalPrompt: '原始提示词' } }));
  await withRoutes(request, async (base) => {
    const result = await fetch(base + '?tagIds=b&tagIds=a&tagIds=a&sort=downloads&cursor=next&q=dashboard',
      { headers: { Authorization: 'Bearer local', Cookie: 'local=private' } });
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ items: [], nextCursor: null, totalCount: 0 });
    const [url, init] = request.mock.calls[0]!;
    expect(new URL(String(url)).searchParams.getAll('tagIds')).toEqual(['a', 'b']);
    expect(new Headers(init?.headers).has('cookie')).toBe(false);
    expect(new Headers(init?.headers).has('authorization')).toBe(false);
    for (const query of ['?mine=true', '?q=a&q=b', '?limit=0', '?url=https://example.test']) {
      expect((await fetch(base + query)).status).toBe(400);
    }
    expect((await fetch(base + '/not-a-uuid/prompt')).status).toBe(400);
    expect(await (await fetch(base + '/' + id + '/prompt')).json()).toEqual({ originalPrompt: '原始提示词' });
    expect(request).toHaveBeenCalledTimes(2);
  });
});

it('distinguishes an unconfigured source from an empty catalog', async () => {
  await withRoutes(null, async (base) => {
    expect((await fetch(base)).status).toBe(503);
  });
});
