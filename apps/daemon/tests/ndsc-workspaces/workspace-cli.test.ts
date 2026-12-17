import { expect, it, vi } from 'vitest';
import { runNeteaseAccountCli } from '../../src/integrations/netease-account/account-cli.js';

const id = '36cad3e9-440f-47af-bc57-14c866ee73a4';
const base = 'http://localhost:7456';

it('switches the same workspace endpoint as Web without exposing a session credential', async () => {
  const selection = { kind: 'ndsc', workspaceId: id };
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(selection));
  const write = vi.fn();
  const exitCode = await runNeteaseAccountCli(['workspace', 'use', id, '--json'], {
    daemonBaseUrl: async () => base, request, write,
  });
  expect(exitCode).toBe(0);
  expect(request).toHaveBeenCalledWith(base + '/api/account/workspaces/current',
    expect.objectContaining({ method: 'PUT', body: JSON.stringify(selection) }));
  expect(write).toHaveBeenCalledWith(JSON.stringify(selection) + '\n');
});

it('does not offer local projects as an internal workspace', async () => {
  const request = vi.fn<typeof fetch>();
  const write = vi.fn();
  expect(await runNeteaseAccountCli(['workspace', 'use', '--local', '--json'], {
    daemonBaseUrl: async () => base, request, write,
  })).toBe(2);
  expect(request).not.toHaveBeenCalled();
});
