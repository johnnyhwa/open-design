import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { runNdscWorkspaceCli } from '../../src/integrations/ndsc-workspaces/workspace-cli.js';

const workspaceId = randomUUID();
const sourceProjectId = randomUUID();
const teamProjectId = randomUUID();

it('uses the same loopback HTTP paths and requires explicit move confirmation', async () => {
  const request = vi.fn(async (_url: string | URL, _init?: RequestInit) => Response.json({ project: { teamProjectId } }));
  const write = vi.fn();
  const dependencies = { daemonBaseUrl: async () => 'http://127.0.0.1:63800', request: request as unknown as typeof fetch, write };
  const call = (...args: string[]) => runNdscWorkspaceCli(['team-project', ...args, '--ndsc-workspace', workspaceId, '--json'], dependencies);
  expect(await call('move', sourceProjectId)).toBe(2);
  expect(await call('list', '--workspace', 'vela')).toBe(2);
  expect(request).not.toHaveBeenCalled();
  expect(await call('move', sourceProjectId, '--confirm')).toBe(0);
  const base = `http://127.0.0.1:63800/api/account/workspaces/${workspaceId}/team-projects`;
  expect(request).toHaveBeenLastCalledWith(base, expect.objectContaining({
    method: 'POST', body: JSON.stringify({ sourceProjectId, confirm: true }),
  }));
  expect(await call('open', teamProjectId)).toBe(0);
  expect(request).toHaveBeenLastCalledWith(base + '/' + teamProjectId + '/open', expect.objectContaining({ method: 'POST' }));
  expect(await call('download', teamProjectId)).toBe(0);
  expect(request).toHaveBeenLastCalledWith(base + '/' + teamProjectId + '/download', expect.objectContaining({ method: 'POST' }));
  expect(await call('status', sourceProjectId, '--source')).toBe(0);
  expect(request).toHaveBeenLastCalledWith(base + '/source/' + sourceProjectId, expect.objectContaining({ method: 'GET' }));
  expect(request.mock.calls.every(([, init]) => !new Headers(init?.headers).has('authorization'))).toBe(true);
  expect(JSON.parse(write.mock.calls.at(-1)![0])).toEqual({ project: { teamProjectId } });
});

it('keeps structured authorization and retry details in JSON output', async () => {
  const request = vi.fn(async () => Response.json({ error: { code: 'UPSTREAM_UNAVAILABLE', message: 'Unavailable',
    retryable: true, details: { reason: 'SNAPSHOT_SERVICE_UNAVAILABLE' } } }, { status: 503 }));
  const write = vi.fn();
  expect(await runNdscWorkspaceCli(['team-project', 'list', '--ndsc-workspace', workspaceId, '--json'],
    { daemonBaseUrl: async () => 'http://127.0.0.1:63800', request, write })).toBe(1);
  expect(JSON.parse(write.mock.calls.at(-1)![0])).toMatchObject({ error: {
    status: 503, code: 'UPSTREAM_UNAVAILABLE', retryable: true, details: { reason: 'SNAPSHOT_SERVICE_UNAVAILABLE' },
  } });
});
