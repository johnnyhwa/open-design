import { expect, it, vi } from 'vitest';
import { runNdscPrototypeTemplateCli } from '../../src/integrations/ndsc-prototype-templates/cli.js';

const id = '11111111-1111-4111-8111-111111111111';
const daemonBaseUrl = async () => 'http://127.0.0.1:9000';

it('reads the same endpoint and preserves the prompt for pipelines', async () => {
  const originalPrompt = '画原型\n再加筛选';
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ originalPrompt }))
    .mockResolvedValueOnce(Response.json({ originalPrompt }));
  const write = vi.fn();
  expect(await runNdscPrototypeTemplateCli(['prompt', id], { request, daemonBaseUrl, write })).toBe(0);
  expect(String(request.mock.calls[0]?.[0])).toBe('http://127.0.0.1:9000/api/ndsc/prototype-templates/' + id + '/prompt');
  expect(write).toHaveBeenCalledWith(originalPrompt);
  expect(await runNdscPrototypeTemplateCli(['prompt', id, '--json'], { request, daemonBaseUrl, write })).toBe(0);
  expect(JSON.parse(write.mock.lastCall?.[0] as string)).toEqual({ originalPrompt });
});

it('puts errors on stderr and forwards repeated tags for list', async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 503 }));
  const write = vi.fn();
  const writeError = vi.fn();
  expect(await runNdscPrototypeTemplateCli(['list', '--tag', 'one', '--tag', 'two', '--sort', 'downloads', '--json'],
    { request, daemonBaseUrl, write, writeError })).toBe(1);
  expect(new URL(String(request.mock.calls[0]?.[0])).searchParams.getAll('tagIds')).toEqual(['one', 'two']);
  expect(write).not.toHaveBeenCalled();
  expect(writeError).toHaveBeenCalledOnce();
});
