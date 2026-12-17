// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import type { NdscSnapshotCatalogEntry } from '@open-design/contracts';
import { afterEach, expect, it, vi } from 'vitest';
import { RecentProjectsStrip, type ProjectCollectionScope } from '../../src/components/RecentProjectsStrip';
import { NdscWorkspaceContext } from '../../src/components/ndsc-workspaces/useNdscWorkspace';
import { NdscTeamProjectsContext, useNdscTeamProjects } from '../../src/components/ndsc-workspaces/useNdscTeamProjects';
import type { Project } from '../../src/types';

const workspaceId = '36cad3e9-440f-47af-bc57-14c866ee73a4';
const localId = '36cad3e9-440f-47af-bc57-14c866ee73a5';
const endpoint = `/api/account/workspaces/${workspaceId}/team-projects`;
const project: Project & { ndscCatalogWorkspaceId: string } = {
  id: localId, name: 'Local draft', skillId: null, designSystemId: null, createdAt: 1, updatedAt: 2,
  ndscCatalogWorkspaceId: workspaceId,
};
const local = [project];
const remote: NdscSnapshotCatalogEntry = {
  teamProjectId: '36cad3e9-440f-47af-bc57-14c866ee73a6', versionId: '36cad3e9-440f-47af-bc57-14c866ee73a7',
  generation: 1, publishedAt: 4, publisherId: 'colleague', publisherName: 'Colleague',
  project: { name: 'Team prototype', kind: 'prototype', createdAt: 1, updatedAt: 3, entryFile: null, coverFile: null },
};
const actorId = 'author';

function Collection({ collection }: { collection: ProjectCollectionScope }) {
  const catalog = useNdscTeamProjects(workspaceId, actorId, local);
  return <NdscWorkspaceContext.Provider value={{ actorId, loading: false, switching: false, error: null, managementUrl: undefined,
    items: [], selection: { kind: 'ndsc', workspaceId }, select: async () => false, refresh: async () => {} }}>
    <NdscTeamProjectsContext.Provider value={catalog}>
      <RecentProjectsStrip projects={catalog.projects} collection={collection} space="drafts" onOpen={() => {}}
        onRename={async () => {}} onDelete={async () => true} />
    </NdscTeamProjectsContext.Provider>
  </NdscWorkspaceContext.Provider>;
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); localStorage.clear(); });

it('shows only confirmed team cards and always asks before sharing a local draft', async () => {
  localStorage.setItem('od.projects.moveConfirmSkip', '1');
  let rejectMove = true;
  const entries = [remote];
  const request = vi.fn(async (path: string, init?: RequestInit) => {
    if (path === endpoint && init?.method === 'POST') {
      if (rejectMove) return Response.json({ error: { code: 'UPSTREAM_UNAVAILABLE' } }, { status: 503 });
      entries.push({ ...remote, teamProjectId: '36cad3e9-440f-47af-bc57-14c866ee73a8', sourceProjectId: localId,
        project: { ...remote.project, name: project.name }, publisherId: actorId });
      return Response.json({ receipt: {} });
    }
    if (path === endpoint) return Response.json({ schema: 1, projects: entries });
    if (path === endpoint + '/source/' + localId) return Response.json({ publication: { state: 'synced' } });
    return Response.json({ files: [] });
  });
  vi.stubGlobal('fetch', request);
  const view = render(<Collection collection="teamProjects" />);
  await screen.findByText('Team prototype');
  expect(screen.queryByText('Local draft')).toBeNull();
  expect(request.mock.calls.some(([path]) => path.includes(remote.teamProjectId + '/files'))).toBe(false);

  view.rerender(<Collection collection="personalProjects" />);
  expect(screen.queryByText('Team prototype')).toBeNull();
  const openMove = async () => {
    fireEvent.click(screen.getByRole('button', { name: 'More actions' }));
    fireEvent.click(screen.getByRole('menuitem', { name: /Move to team space/i }));
    await screen.findByText(/all chats and recorded activity/);
  };
  await openMove();
  expect(request.mock.calls.filter(([path, init]) => path === endpoint && init?.method === 'POST')).toHaveLength(0);
  fireEvent.click(screen.getByText('Confirm move'));
  await screen.findByRole('alert');
  expect(screen.getByText('Local draft')).toBeTruthy();

  rejectMove = false;
  const localCard = screen.getByText('Local draft').closest('[data-project-id]') as HTMLElement;
  fireEvent.click(within(localCard).getByRole('menuitem', { name: /Move to team space/i }));
  fireEvent.click(screen.getByText('Confirm move'));
  await waitFor(() => expect(screen.queryByText('Local draft')).toBeNull());
  expect(request).toHaveBeenCalledWith(endpoint, expect.objectContaining({
    method: 'POST', body: JSON.stringify({ sourceProjectId: localId, confirm: true }),
  }));
  view.rerender(<Collection collection="teamProjects" />);
  expect(screen.getAllByText('Local draft')).toHaveLength(1);
  const own = screen.getByText('Local draft').closest('[data-project-id]') as HTMLElement;
  fireEvent.click(within(own).getByRole('button', { name: 'More actions' }));
  expect(screen.getByRole('menuitem', { name: 'Sync now' })).toBeTruthy();
  await screen.findByText('Synced', { exact: true });
  const colleague = screen.getByText('Team prototype').closest('[data-project-id]') as HTMLElement;
  fireEvent.click(within(colleague).getByRole('button', { name: 'More actions' }));
  expect(screen.queryByRole('menuitem', { name: 'Sync now' })).toBeNull();
});
