import { afterEach, expect, it, vi } from 'vitest';
import {
  listNdscProjects, ndscCatalogProjectWorkspaceId, readNdscWorkspaceDirectory, updateNdscWorkspaceSelection,
} from '../../src/components/ndsc-workspaces/project-transport';

const workspaceId = '36cad3e9-440f-47af-bc57-14c866ee73a4';

afterEach(() => vi.unstubAllGlobals());

it('rejects a legacy response that contains an account profile rather than a directory', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ state: 'signed-in' })));
  await expect(readNdscWorkspaceDirectory()).rejects.toMatchObject({ status: 503 });
});

it.each([
  ['https://ndsc.example.test/opendesign', 'https://ndsc.example.test/opendesign'],
  ['http://localhost:8002/opendesign', 'http://localhost:8002/opendesign'],
  ['https://ndsc.example.test/another-page', undefined],
  [undefined, undefined],
])('only exposes a valid workspace management page: %s', async (managementUrl, expected) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ items: [], managementUrl })));
  await expect(readNdscWorkspaceDirectory()).resolves.toEqual({ items: [], managementUrl: expected });
});

it('uses the chosen workspace for the mutation and reads only its project directory', async () => {
  const selection = { kind: 'ndsc', workspaceId } as const;
  const request = vi.fn().mockResolvedValueOnce(Response.json(selection))
    .mockResolvedValueOnce(Response.json({ projects: [{ id: 'managed-project' }] }));
  vi.stubGlobal('fetch', request);
  await expect(updateNdscWorkspaceSelection(selection)).resolves.toEqual(selection);
  expect(request.mock.calls[0]).toEqual(['/api/account/workspaces/current', expect.objectContaining({
    method: 'PUT', body: JSON.stringify(selection), cache: 'no-store',
  })]);
  const projects = await listNdscProjects(workspaceId);
  expect(projects).toEqual([{ id: 'managed-project', ndscCatalogWorkspaceId: workspaceId }]);
  expect(ndscCatalogProjectWorkspaceId(projects[0]!)).toBe(workspaceId);
  expect(request.mock.calls[1]?.[0]).toBe('/api/account/workspaces/' + workspaceId + '/projects');
});
