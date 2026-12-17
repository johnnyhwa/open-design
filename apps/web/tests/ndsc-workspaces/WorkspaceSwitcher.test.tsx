// @vitest-environment jsdom
import { useRef } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { NDSC_DEFAULT_WORKSPACE_ID } from '@open-design/contracts';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkspaceSwitcher } from '../../src/components/ndsc-workspaces/WorkspaceSwitcher';
import { NdscWorkspaceContext } from '../../src/components/ndsc-workspaces/useNdscWorkspace';
import { I18nProvider } from '../../src/i18n';

afterEach(cleanup);

it('only offers real NDSC workspaces even before a legacy local selection is replaced', async () => {
  const select = vi.fn().mockResolvedValue(true);
  function Fixture() {
    const anchor = useRef<HTMLDivElement>(null);
    return <I18nProvider initial="en">
      <NdscWorkspaceContext.Provider value={{
        actorId: 'member', loading: false, switching: false, error: null, managementUrl: undefined,
        items: [{ id: NDSC_DEFAULT_WORKSPACE_ID, name: 'EasyData Design', role: 'member' }],
        selection: { kind: 'local' }, select, refresh: async () => {},
      }}>
        <div className="entry-nav-rail"><div className="entry-nav-rail__group" ref={anchor} /></div>
        <WorkspaceSwitcher railAnchor={anchor} />
      </NdscWorkspaceContext.Provider>
    </I18nProvider>;
  }
  render(<Fixture />);
  fireEvent.click(screen.getByTestId('workspace-switcher'));
  const rows = within(screen.getByTestId('workspace-switcher-list')).getAllByRole('menuitem');
  expect(rows).toHaveLength(1);
  expect(rows[0]?.textContent).toContain('EasyData Design');
  expect(screen.queryByText('Local projects')).toBeNull();
  fireEvent.click(rows[0]!);
  await waitFor(() => expect(select).toHaveBeenCalledWith({ kind: 'ndsc', workspaceId: NDSC_DEFAULT_WORKSPACE_ID }));
});
