// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NDSC_WORKSPACE_HEADER } from '@open-design/contracts';
import { afterEach, expect, it, vi } from 'vitest';
import { App } from '../../src/App';
import { navigate } from '../../src/router';
import { DEFAULT_CONFIG, saveConfig } from '../../src/state/config';
import type { Project } from '../../src/types';

const workspaceId = '36cad3e9-440f-47af-bc57-14c866ee73a4';
const accountPath = '/api/account/workspaces';
const project: Project = {
  id: '36cad3e9-440f-47af-bc57-14c866ee73a5', name: 'New internal project',
  skillId: null, designSystemId: null, createdAt: 1, updatedAt: 2,
};

vi.mock('../../src/components/ProjectView', () => ({
  ProjectView: ({ project: current, onProjectChange }: {
    project: Project; onProjectChange: (updated: Project) => void;
  }) => <button onClick={() => onProjectChange({ ...project, name: 'Running project' })}>
    {current.name} in detail
  </button>,
}));

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

it('keeps a newly created project in All projects and reopens it without waiting for a detail read', async () => {
  window.history.replaceState(null, '', '/drafts');
  localStorage.setItem('od.entry.railOpen', 'true');
  saveConfig({ ...DEFAULT_CONFIG, onboardingCompleted: true });
  let workspaceListReads = 0;
  const detailRead = vi.fn(() => new Promise<Response>(() => {}));
  const request = vi.fn(async (input: RequestInfo | URL, options?: RequestInit) => {
    const path = new URL(String(input), window.location.origin).pathname;
    if (path === '/api/account/status') {
      return Response.json({ state: 'signed-in', profile: {
        id: 'member', displayName: 'Internal user', expiresAt: Date.now() + 60_000,
      } });
    }
    if (path === accountPath) return Response.json({ items: [{ id: workspaceId, name: 'Internal', role: 'member' }] });
    if (path === accountPath + '/current') return Response.json({ kind: 'ndsc', workspaceId });
    if (path === `${accountPath}/${workspaceId}/team-projects`) return Response.json({ schema: 1, projects: [] });
    if (path === `${accountPath}/${workspaceId}/projects`) {
      workspaceListReads += 1;
      return Response.json({ projects: [] });
    }
    if (path === '/api/projects' && options?.method === 'POST') {
      return Response.json({ project, conversationId: 'seed-conversation' });
    }
    if (path === `/api/projects/${project.id}`) return detailRead();
    if (path === '/api/workspace/directory') return new Response(null, { status: 404 });
    return Response.json({ projects: [], agents: [], files: [] });
  });
  vi.stubGlobal('fetch', request);

  render(<App />);
  await waitFor(() => expect(workspaceListReads).toBeGreaterThan(0));
  const create = await screen.findByRole('button', { name: 'New project' });
  fireEvent.click(create);
  await screen.findByRole('button', { name: 'New internal project in detail' });
  expect(request).toHaveBeenCalledWith('/api/projects', expect.objectContaining({
    method: 'POST', headers: expect.objectContaining({ [NDSC_WORKSPACE_HEADER]: workspaceId }),
  }));
  fireEvent.click(screen.getByRole('button', { name: 'New internal project in detail' }));
  await screen.findByRole('button', { name: 'Running project in detail' });

  act(() => navigate({ kind: 'home', view: 'drafts' }));
  const railItem = await screen.findByTestId('entry-nav-recent-item');
  expect(within(railItem).getByText('Running project')).toBeTruthy();
  expect(document.querySelector(`.recent-projects__card[data-project-id="${project.id}"]`)).not.toBeNull();
  detailRead.mockClear();
  fireEvent.click(railItem);
  await screen.findByRole('button', { name: 'Running project in detail' });
  expect(detailRead).not.toHaveBeenCalled();
});
