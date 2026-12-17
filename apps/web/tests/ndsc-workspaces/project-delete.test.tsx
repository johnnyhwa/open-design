// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NDSC_WORKSPACE_HEADER } from '@open-design/contracts';
import { afterEach, expect, it, vi } from 'vitest';
import { NdscWorkspaceContext } from '../../src/components/ndsc-workspaces/useNdscWorkspace';
import { RecentProjectsStrip } from '../../src/components/RecentProjectsStrip';
import { deleteProject } from '../../src/state/projects';
import type { Project } from '../../src/types';

const workspaceId = '36cad3e9-440f-47af-bc57-14c866ee73a4';
const projects: Project[] = ['internal-draft', 'second-draft'].map((id) => ({
  id, name: id, skillId: null, designSystemId: null, createdAt: 1, updatedAt: 2,
}));
const headers = { [NDSC_WORKSPACE_HEADER]: workspaceId };

vi.mock('../../src/collab/useWorkspaceContext', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  useWorkspaceContext: () => ({ context: null, loading: false }),
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function renderCollection(onDelete = (id: string) => deleteProject(id, null, undefined, workspaceId)) {
  return render(<NdscWorkspaceContext.Provider value={{
    actorId: 'member', loading: false, switching: false, error: null, managementUrl: undefined,
    items: [], selection: { kind: 'ndsc', workspaceId }, select: async () => false, refresh: async () => {},
  }}>
    <RecentProjectsStrip heading="Projects" projects={projects} space="drafts" onOpen={() => {}} onDelete={onDelete}
      canManageProjectCollection />
  </NdscWorkspaceContext.Provider>);
}

function mockTransport({ refuseHistory = false } = {}) {
  const request = vi.fn(async (input: string, init?: RequestInit) => {
    const id = input.split('/')[3];
    if (input.endsWith('/share-state')) {
      if (refuseHistory) return new Response(null, { status: 403 });
      return Response.json({ projectId: id, bindingExists: true, hasEverShared: true,
        publications: [{ sourceFilePath: 'index.html', slug: id, status: 'active' }] });
    }
    if (init?.method === 'DELETE') return Response.json({ ok: true });
    return Response.json({ visibility: 'personal', files: [] });
  });
  vi.stubGlobal('fetch', request);
  return request;
}

function requestSingleDelete(container: HTMLElement) {
  const card = container.querySelector('.recent-projects__card[data-project-id="internal-draft"]') as HTMLElement;
  fireEvent.click(within(card).getByRole('button', { name: 'More actions' }));
  fireEvent.click(within(card).getByRole('menuitem', { name: 'Delete' }));
}

it('uses the internal scope for both the active-share warning and the confirmed deletion', async () => {
  const request = mockTransport();
  requestSingleDelete(renderCollection().container);
  const accept = screen.getByTestId('project-delete-confirm-accept');
  await screen.findByText(/1 pages being shared/);
  expect(request).toHaveBeenCalledWith('/api/projects/internal-draft/share-state', expect.objectContaining({ headers }));
  fireEvent.click(accept);
  await waitFor(() => expect(request).toHaveBeenCalledWith('/api/projects/internal-draft', { method: 'DELETE', headers }));
  await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
});

it('keeps confirmation disabled if the internal share check fails', async () => {
  const request = mockTransport({ refuseHistory: true });
  requestSingleDelete(renderCollection().container);
  await within(screen.getByRole('alertdialog')).findByRole('alert');
  const accept = screen.getByTestId('project-delete-confirm-accept');
  expect(accept).toBeDisabled();
  fireEvent.click(accept);
  expect(request.mock.calls.some(([, init]) => init?.method === 'DELETE')).toBe(false);
});

it('reads the same internal share scope before a bulk deletion', async () => {
  const request = mockTransport();
  const { container } = renderCollection();
  fireEvent.click(screen.getByRole('button', { name: 'Multi-select' }));
  for (const project of projects) {
    fireEvent.click(container.querySelector(`.recent-projects__select-check[aria-label="${project.name}"]`)!);
  }
  fireEvent.click(screen.getByRole('button', { name: 'Delete selected' }));
  await screen.findByText(/2 pages being shared/);
  for (const project of projects) {
    expect(request).toHaveBeenCalledWith(`/api/projects/${project.id}/share-state`, expect.objectContaining({ headers }));
  }
  fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete selected' }));
  await waitFor(() => {
    for (const project of projects) {
      expect(request).toHaveBeenCalledWith(`/api/projects/${project.id}`, { method: 'DELETE', headers });
    }
  });
});
