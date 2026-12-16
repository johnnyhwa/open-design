import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createNdscWorkspaceSelection } from '../../src/integrations/ndsc-workspaces/selection.js';

const origin = 'https://ndsc.example.test';
const workspace = { id: 'e47db019-5575-4ec5-967d-0ad53e55ab51', name: 'Design', role: 'admin' };
const selection = { kind: 'ndsc', workspaceId: workspace.id } as const;
const signedIn = { origin, actorId: 'member-a', token: 'A'.repeat(43) };
let dataDir: string;
beforeEach(() => { dataDir = mkdtempSync(join(tmpdir(), 'od-ndsc-workspace-')); });
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

it('restores only a validated selection for the same account', async () => {
  let session = signedIn;
  const request = vi.fn<typeof fetch>().mockImplementation(async (url) => {
    return String(url).endsWith(workspace.id) ? Response.json(workspace) : Response.json({ items: [workspace], nextCursor: null });
  });
  const options = { dataDir, session: () => session, request };
  const service = createNdscWorkspaceSelection(options);
  expect(await service.current()).toEqual({ kind: 'local' });
  expect(request).not.toHaveBeenCalled();
  expect(await service.list()).toEqual({ items: [workspace], managementUrl: origin + '/opendesign' });
  expect(await service.select(selection)).toEqual(selection);
  expect(await createNdscWorkspaceSelection(options).current()).toEqual(selection);
  session = { ...session, actorId: 'member-b', token: 'B'.repeat(43) };
  expect(await service.current()).toEqual({ kind: 'local' });
});

it('keeps preferences on network failure, clears them on revoked membership, and can switch local offline', async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(workspace))
    .mockRejectedValueOnce(new Error('network unavailable'))
    .mockResolvedValueOnce(new Response(null, { status: 404 }));
  const service = createNdscWorkspaceSelection({ dataDir, session: () => signedIn, request });
  await service.select(selection);
  await expect(service.current()).rejects.toMatchObject({ status: 503 });
  await expect(service.current()).rejects.toMatchObject({ status: 403 });
  expect(await service.current()).toEqual({ kind: 'local' });
  expect(await service.select({ kind: 'local' })).toEqual({ kind: 'local' });
  expect(request).toHaveBeenCalledTimes(3);
});

it('does not commit a delayed selection after logout or another selection', async () => {
  let session: typeof signedIn | null = signedIn;
  let finish!: (value: Response) => void;
  const request = vi.fn<typeof fetch>().mockImplementation(() => new Promise((resolve) => { finish = resolve; }));
  const service = createNdscWorkspaceSelection({ dataDir, session: () => session, request });
  const pending = service.select(selection);
  session = null;
  await service.select({ kind: 'local' });
  finish(Response.json(workspace));
  await expect(pending).rejects.toMatchObject({ status: 401 });
  session = signedIn;
  expect(await service.current()).toEqual({ kind: 'local' });
});
