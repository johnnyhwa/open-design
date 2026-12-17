// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useProjectCollab } from '../../src/collab/useProjectCollab';
import { TeamSnapshotUpdateNotice } from '../../src/components/ndsc-workspaces/TeamSnapshotUpdateNotice';
import { useNdscTeamProjectView } from '../../src/components/ndsc-workspaces/useNdscTeamProjectView';

const workspaceId = '36cad3e9-440f-47af-bc57-14c866ee73a4';
const projectId = 'ndsc-mirror-36cad3e9-440f-47af-bc57-14c866ee73a5';
const teamProjectId = '36cad3e9-440f-47af-bc57-14c866ee73a6';
const first = '36cad3e9-440f-47af-bc57-14c866ee73a7';
const second = '36cad3e9-440f-47af-bc57-14c866ee73a8';

function Viewer() {
  const view = useNdscTeamProjectView(projectId, workspaceId, 'viewer');
  const collab = useProjectCollab(null, { workspaceContext: null, ndscSnapshot: view.value?.snapshot ?? null });
  return <>
    <div data-testid="state">{view.state}</div>
    {view.value ? <div>
      <div data-testid="version">{view.value.snapshot.versionId}</div>
      <div data-testid="readonly">{String(collab.viewerOnly)}</div>
      <TeamSnapshotUpdateNotice view={view} />
    </div> : null}
  </>;
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

it('does not switch the workbench until refresh and removes the view on revocation', async () => {
  let versionId = first;
  let denied = false;
  const request = vi.fn(async (path: string, init?: RequestInit) => {
    if (path.endsWith('/open') && init?.method === 'POST') {
      versionId = second;
      return Response.json({ id: projectId, snapshot: { workspaceId, teamProjectId, readOnly: true } });
    }
    if (denied) return Response.json({}, { status: 403 });
    return Response.json({ project: { id: projectId, name: 'Mirror' }, ndscSnapshot: { id: projectId,
      workspaceId, teamProjectId, versionId, latestVersionId: second, publisherName: 'Author', readOnly: true } });
  });
  vi.stubGlobal('fetch', request);
  render(<Viewer />);
  await screen.findByText('A new team project version is available');
  expect(screen.getByTestId('version').textContent).toBe(first);
  expect(screen.getByTestId('readonly').textContent).toBe('true');
  expect(request.mock.calls.some(([path]) => path.endsWith('/open'))).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Refresh version' }));
  await waitFor(() => expect(screen.getByTestId('version').textContent).toBe(second));
  denied = true;
  act(() => window.dispatchEvent(new Event('focus')));
  await waitFor(() => expect(screen.getByTestId('state').textContent).toBe('denied'));
  expect(screen.queryByTestId('version')).toBeNull();
});
