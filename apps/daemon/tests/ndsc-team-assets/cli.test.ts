import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { NDSC_WORKSPACE_HEADER } from '@open-design/contracts';
import { runNdscTeamAssetCli } from '../../src/integrations/ndsc-team-assets/cli.js';

it('uses the scoped daemon run endpoint and reads the prompt file', async () => {
  const workspaceId = randomUUID();
  const assetId = randomUUID();
  const request = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ runId: 'created' }, { status: 202 }));
  const write = vi.fn();
  const prompt = vi.fn().mockResolvedValue('Review the hierarchy.');
  const result = await runNdscTeamAssetCli(['use', '--workspace', workspaceId, '--asset', assetId, '--kind', 'skill',
    '--project', 'demo', '--prompt-file', '-', '--json'], { daemonBaseUrl: async () => 'http://localhost:3000', request, write, prompt });
  expect(result).toBe(0);
  expect(prompt).toHaveBeenCalledWith('-');
  const [url, init] = request.mock.calls[0]!;
  expect(url).toBe('http://localhost:3000/api/runs');
  expect(new Headers(init?.headers).get(NDSC_WORKSPACE_HEADER)).toBe(workspaceId);
  expect(JSON.parse(String(init?.body))).toMatchObject({ projectId: 'demo', message: 'Review the hierarchy.',
    context: { ndscTeamAssets: [{ workspaceId, assetId, kind: 'skill' }] } });
  expect(write).toHaveBeenCalledWith('{"runId":"created"}\n');
});
