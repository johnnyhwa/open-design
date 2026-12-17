// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { NDSC_WORKSPACE_HEADER } from '@open-design/contracts';
import { afterEach, expect, it, vi } from 'vitest';
import { NdscWorkspaceContext } from '../../src/components/ndsc-workspaces/useNdscWorkspace';
import { RecentProjectsStrip } from '../../src/components/RecentProjectsStrip';
import type { Project } from '../../src/types';

const workspaceId = '36cad3e9-440f-47af-bc57-14c866ee73a4';
const project: Project = { id: 'internal-draft', name: 'Internal draft', skillId: null, designSystemId: null, createdAt: 1, updatedAt: 2 };
const endpoint = '/api/projects/internal-draft/ndsc-share-visibility';
const cloudMove = vi.hoisted(() => vi.fn());

vi.mock('../../src/state/projects', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  moveWorkspaceProject: cloudMove,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('sets NDSC visibility from the card and reloads its team classification without a cloud move', async () => {
  let visibility = 'personal';
  const request = vi.fn(async (path: string, init?: RequestInit) => {
    if (path !== endpoint) return Response.json({ files: [] });
    if (init?.method === 'PUT') visibility = JSON.parse(String(init.body)).visibility;
    return Response.json({ visibility });
  });
  vi.stubGlobal('fetch', request);
  function Collection({ team = false }: { team?: boolean }) {
    return <NdscWorkspaceContext.Provider value={{
      actorId: 'member', loading: false, switching: false, error: null, managementUrl: undefined,
      items: [], selection: { kind: 'ndsc', workspaceId }, select: async () => false, refresh: async () => {},
    }}>
      <RecentProjectsStrip projects={[project]} onOpen={() => {}} space="drafts" collaborationEnabled={false}
        collection={team ? 'teamProjects' : 'recent'} />
    </NdscWorkspaceContext.Provider>;
  }
  const view = render(<Collection />);
  await waitFor(() => expect(request).toHaveBeenCalledWith(endpoint, expect.objectContaining({
    headers: { [NDSC_WORKSPACE_HEADER]: workspaceId },
  })));
  fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
  fireEvent.click(screen.getByRole('menuitem', { name: /Move to team space/i }));
  fireEvent.click(screen.getByText('Confirm move'));
  await waitFor(() => expect(request).toHaveBeenCalledWith(endpoint, expect.objectContaining({
    method: 'PUT', headers: expect.objectContaining({ [NDSC_WORKSPACE_HEADER]: workspaceId }),
    body: JSON.stringify({ visibility: 'team' }),
  })));
  view.rerender(<Collection team />);
  await screen.findByText(project.name);
  view.unmount();
  render(<Collection team />);
  await screen.findByText(project.name);
  expect(cloudMove).not.toHaveBeenCalled();
});
