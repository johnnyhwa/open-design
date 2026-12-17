// @vitest-environment jsdom
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { listNdscProjects } from '../../src/components/ndsc-workspaces/project-transport';
import { NdscWorkspaceContext } from '../../src/components/ndsc-workspaces/useNdscWorkspace';
import { RecentProjectsStrip } from '../../src/components/RecentProjectsStrip';
import type { Project } from '../../src/types';

const workspaceId = '36cad3e9-440f-47af-bc57-14c866ee73a4';
const cloudWorkspace = vi.hoisted(() => ({
  workspaceId: 'cloud-space', workspaceType: 'team', workspaceMemberId: 'cloud-member',
  role: 'member', memberStatus: 'active', lifecycleState: 'active', permissions: {},
}));

vi.mock('../../src/collab/useWorkspaceContext', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useWorkspaceContext: () => ({ context: cloudWorkspace, loading: false }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('loads internal covers without Cloud identity while preserving Cloud cover scope', async () => {
  const internal: Project = {
    id: 'cover-internal', name: 'Internal cover', skillId: null, designSystemId: null,
    createdAt: 1, updatedAt: 2, workspaceId: null,
  };
  const cloud: Project = { ...internal, id: 'cover-cloud', name: 'Cloud cover', workspaceId: cloudWorkspace.workspaceId };
  const requests: Array<{ path: string; cloudHeader: string | null; cloudQuery: string | null }> = [];
  vi.stubGlobal('fetch', vi.fn(async (input: string, init?: RequestInit) => {
    const url = new URL(input, 'http://localhost');
    const path = url.pathname;
    if (path === `/api/account/workspaces/${workspaceId}/projects`) return Response.json({ projects: [internal] });
    if (path.endsWith('/ndsc-share-visibility')) return Response.json({ visibility: 'personal' });
    if (!path.startsWith('/api/projects/cover-')) return Response.json({});
    const cloudHeader = new Headers(init?.headers).get('x-od-workspace-id');
    const cloudQuery = url.searchParams.get('workspaceId');
    requests.push({ path, cloudHeader, cloudQuery });
    if (path.includes(internal.id) && (cloudHeader || cloudQuery)) return new Response(null, { status: 403 });
    if (path.endsWith('/files')) return Response.json({
      files: [{ name: 'index.html', kind: 'html', mtime: 200, size: 1, mime: 'text/html' }],
    });
    return new Response(null, { status: 200 });
  }));
  const internalProjects = await listNdscProjects(workspaceId);
  const { container } = render(
    <NdscWorkspaceContext.Provider value={{
      actorId: 'internal-member', loading: false, switching: false, error: null, managementUrl: undefined,
      items: [], selection: { kind: 'ndsc', workspaceId }, select: async () => false, refresh: async () => {},
    }}>
      <RecentProjectsStrip projects={[...internalProjects, cloud]} onOpen={() => {}} />
    </NdscWorkspaceContext.Provider>,
  );

  await waitFor(() => {
    const internalFrame = container.querySelector(`[data-project-id="${internal.id}"] iframe`);
    const cloudFrame = container.querySelector(`[data-project-id="${cloud.id}"] iframe`);
    expect(internalFrame?.getAttribute('src')).toBe('/api/projects/cover-internal/raw/index.html?v=200&odMotionThumbnail=1');
    expect(cloudFrame?.getAttribute('src')).toContain('workspaceId=cloud-space&workspaceMemberId=cloud-member');
  });
  expect(requests).toEqual(expect.arrayContaining([
    { path: '/api/projects/cover-internal/files', cloudHeader: null, cloudQuery: null },
    { path: '/api/projects/cover-internal/raw/index.html', cloudHeader: null, cloudQuery: null },
    { path: '/api/projects/cover-cloud/files', cloudHeader: 'cloud-space', cloudQuery: null },
  ]));
});
