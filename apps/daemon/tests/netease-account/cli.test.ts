import { expect, it, vi } from 'vitest';
import { runNeteaseAccountCli } from '../../src/integrations/netease-account/account-cli.js';

it('uses the daemon for browser login, status and logout and emits one JSON response per command', async () => {
  const base = 'http://127.0.0.1:7456';
  const verificationUrl = 'https://ndsc.example.test/app-authorization/open-design?code=ABCDEFGH';
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ state: 'pending', verificationUrl, userCode: 'ABCDEFGH', expiresAt: 123 }))
    .mockResolvedValueOnce(Response.json({ ok: true }))
    .mockResolvedValueOnce(Response.json({ state: 'signed-in', profile: { displayName: 'Employee' } }))
    .mockResolvedValueOnce(Response.json({ state: 'signed-out' }));
  const write = vi.fn();
  for (const command of ['login', 'status', 'logout']) {
    expect(await runNeteaseAccountCli([command, '--json'], { daemonBaseUrl: async () => base, request, write })).toBe(0);
  }
  expect(request.mock.calls.map(([url]) => url)).toEqual([
    base + '/api/account/login', base + '/api/system/open-external', base + '/api/account/status', base + '/api/account/logout',
  ]);
  expect(write.mock.calls.map(([line]) => JSON.parse(line).state)).toEqual(['pending', 'signed-in', 'signed-out']);
});
