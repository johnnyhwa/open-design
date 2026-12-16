import express from 'express';
import { expect, it } from 'vitest';
import type { AddressInfo } from 'node:net';
import { registerNeteaseAccountRoutes } from '../../src/routes/netease-account/index.js';

it('serves disabled status locally but blocks other browser origins', async () => {
  const app = express();
  app.use(express.json());
  let port = 0;
  registerNeteaseAccountRoutes(app, { origin: undefined, dataDir: '', development: false, getPort: () => port });
  const server = app.listen(0, '127.0.0.1');
  try {
    await new Promise<void>((resolve, reject) => server.once('listening', resolve).once('error', reject));
    port = (server.address() as AddressInfo).port;
    const base = 'http://127.0.0.1:' + port;
    const local = await fetch(base + '/api/account/status');
    expect(await local.json()).toEqual({ state: 'disabled' });
    expect(local.headers.get('cache-control')).toBe('no-store');
    for (const origin of ['https://outside.test', 'http://localhost:1']) {
      expect((await fetch(base + '/api/account/status', { headers: { origin } })).status).toBe(403);
    }
    expect((await fetch(base + '/api/account/status', { headers: { origin: base, 'sec-fetch-site': 'cross-site' } })).status).toBe(403);
    const post = (body: string) => fetch(base + '/api/account/login', {
      method: 'POST', headers: { 'content-type': 'application/json', origin: base, 'sec-fetch-site': 'same-origin' }, body,
    });
    expect((await post('{"unexpected":true}')).status).toBe(400);
    expect(await (await post('{}')).json()).toEqual({ state: 'disabled' });
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
