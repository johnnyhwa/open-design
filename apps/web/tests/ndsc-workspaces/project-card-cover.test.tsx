// @vitest-environment jsdom
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { listNdscProjects } from '../../src/components/ndsc-workspaces/project-transport';
import { NdscWorkspaceContext } from '../../src/components/ndsc-workspaces/useNdscWorkspace';
import { RecentProjectsStrip } from '../../src/components/RecentProjectsStrip';
import { ProjectHoverPreviewCard } from '../../src/components/entry-nav-rail/ProjectHoverPreview';
import { HtmlProjectCoverFrame } from '../../src/components/project-cover';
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
    expect(internalFrame?.getAttribute('src')).toBe('/api/projects/cover-internal/raw/index.html?v=200&odPreviewBridge=cover&odMotionThumbnail=1');
    expect(internalFrame?.getAttribute('sandbox')).toBe('allow-scripts');
    expect(cloudFrame?.getAttribute('src')).toContain('workspaceId=cloud-space&workspaceMemberId=cloud-member');
    expect(cloudFrame?.getAttribute('src')).not.toContain('odPreviewBridge');
  });
  expect(requests).toEqual(expect.arrayContaining([
    { path: '/api/projects/cover-internal/files', cloudHeader: null, cloudQuery: null },
    { path: '/api/projects/cover-internal/raw/index.html', cloudHeader: null, cloudQuery: null },
    { path: '/api/projects/cover-cloud/files', cloudHeader: 'cloud-space', cloudQuery: null },
  ]));
});

it('uses scoped navigation for hover and artifact HTML without changing local covers', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 200 })));
  const project: Project = {
    id: 'cover-attachments', name: 'Nested prototype', skillId: null, designSystemId: null,
    createdAt: 1, updatedAt: 2,
  };
  const src = '/api/projects/cover-attachments/raw/ndsc-prototype/prototype.html?v=1';
  const workspace = {
    actorId: 'internal-member', loading: false, switching: false, error: null, managementUrl: undefined,
    items: [], selection: { kind: 'ndsc' as const, workspaceId }, select: async () => false, refresh: async () => {},
  };
  const renderCovers = (internal: boolean) => (
    <NdscWorkspaceContext.Provider value={internal ? workspace : null}>
      <ProjectHoverPreviewCard project={project} style={{}}
        cover={{ coverSrc: src, showsImage: false, showsVideo: false, showsHtml: true, isDeck: false }} />
      <HtmlProjectCoverFrame src={src} initial="N" iframeClassName="artifact-cover-fixture"
        glyphClassName="artifact-cover-glyph" diagnostic="fixture" ungated />
    </NdscWorkspaceContext.Provider>
  );
  const { container, rerender } = render(renderCovers(true));
  await waitFor(() => {
    const hover = container.querySelector('.entry-nav-rail__recent-preview-frame');
    const artifact = container.querySelector('.artifact-cover-fixture');
    expect(hover?.getAttribute('src')).toBe(src + '&odPreviewBridge=cover&odMotionThumbnail=1');
    expect(artifact?.getAttribute('src')).toBe(src + '&odPreviewBridge=cover');
    expect(artifact?.getAttribute('sandbox')).toBe('allow-scripts');
  });
  rerender(renderCovers(false));
  await waitFor(() => {
    expect(container.querySelector('.entry-nav-rail__recent-preview-frame')?.getAttribute('src'))
      .toBe(src + '&odMotionThumbnail=1');
    expect(container.querySelector('.artifact-cover-fixture')?.getAttribute('src')).toBe(src);
  });
});
