import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createNdscWorkspaceSelection } from '../../src/integrations/ndsc-workspaces/selection.js';
import { NDSC_DEFAULT_WORKSPACE_ID } from '@open-design/contracts';

const origin = 'https://ndsc.example.test';
const workspace = { id: 'e47db019-5575-4ec5-967d-0ad53e55ab51', name: 'Design', role: 'admin' };
const defaultWorkspace = { id: NDSC_DEFAULT_WORKSPACE_ID, name: 'EasyData Design', role: 'member' };
const selection = { kind: 'ndsc', workspaceId: workspace.id } as const;
const defaultSelection = { kind: 'ndsc', workspaceId: defaultWorkspace.id } as const;
const signedIn = { origin, actorId: 'member-a', token: 'A'.repeat(43) };
let dataDir: string;
beforeEach(() => { dataDir = mkdtempSync(join(tmpdir(), 'od-ndsc-workspace-')); });
afterEach(() => rmSync(dataDir, { recursive: true, force: true }));

it('restores only a validated selection for the same account', async () => {
  let session = signedIn;
  const request = vi.fn<typeof fetch>().mockImplementation(async (url) => {
    if (String(url).endsWith(NDSC_DEFAULT_WORKSPACE_ID)) return Response.json(defaultWorkspace);
    return String(url).endsWith(workspace.id) ? Response.json(workspace) : Response.json({ items: [workspace], nextCursor: null });
  });
  const options = { dataDir, session: () => session, request };
  const service = createNdscWorkspaceSelection(options);
  expect(await service.current()).toEqual(defaultSelection);
  expect(request).toHaveBeenCalledOnce();
  expect(await service.list()).toEqual({ items: [workspace], managementUrl: origin + '/opendesign' });
  expect(await service.select(selection)).toEqual(selection);
  expect(await createNdscWorkspaceSelection(options).current()).toEqual(selection);
  session = { ...session, actorId: 'member-b', token: 'B'.repeat(43) };
  expect(await service.current()).toEqual(defaultSelection);
});

it('migrates a stored local selection to EasyData Design and refuses a new local selection', async () => {
  writeFileSync(join(dataDir, 'ndsc-workspace-selections.json'),
    JSON.stringify({ [JSON.stringify([origin, signedIn.actorId])]: 'local' }));
  const request = vi.fn<typeof fetch>().mockImplementation(async () => Response.json(defaultWorkspace));
  const options = { dataDir, session: () => signedIn, request };
  const service = createNdscWorkspaceSelection(options);
  const initial = await service.current();
  expect(initial).toEqual(defaultSelection);
  expect(service.browserScope(service.browserProof(initial) ?? undefined)).toBe(defaultWorkspace.id);
  await expect(service.select({ kind: 'local' })).rejects.toMatchObject({ status: 409 });
  expect(await createNdscWorkspaceSelection(options).current()).toEqual(defaultSelection);
});

it('keeps preferences on network failure and verifies the default after membership is revoked', async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(workspace))
    .mockRejectedValueOnce(new Error('network unavailable'))
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockImplementation(async () => Response.json(defaultWorkspace));
  const service = createNdscWorkspaceSelection({ dataDir, session: () => signedIn, request });
  await service.select(selection);
  await expect(service.current()).rejects.toMatchObject({ status: 503 });
  expect(await service.current()).toEqual(defaultSelection);
  expect(request.mock.calls.map(([url]) => new URL(String(url)).pathname.split('/').at(-1)))
    .toEqual([workspace.id, workspace.id, workspace.id, defaultWorkspace.id]);
});

it('reports an unavailable default rather than silently selecting local', async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 404 }));
  const service = createNdscWorkspaceSelection({ dataDir, session: () => signedIn, request });
  await expect(service.current()).rejects.toMatchObject({ status: 403 });
});

it('does not commit a delayed selection after logout or another selection', async () => {
  let session: typeof signedIn | null = signedIn;
  let finish!: (value: Response) => void;
  const request = vi.fn<typeof fetch>().mockImplementation((url) => String(url).endsWith(NDSC_DEFAULT_WORKSPACE_ID)
    ? Promise.resolve(Response.json(defaultWorkspace))
    : new Promise((resolve) => { finish = resolve; }));
  const service = createNdscWorkspaceSelection({ dataDir, session: () => session, request });
  const pending = service.select(selection);
  session = null;
  expect(await service.current()).toEqual({ kind: 'local' });
  await service.select({ kind: 'local' });
  finish(Response.json(workspace));
  await expect(pending).rejects.toMatchObject({ status: 401 });
  session = signedIn;
  expect(await service.current()).toEqual(defaultSelection);
});
