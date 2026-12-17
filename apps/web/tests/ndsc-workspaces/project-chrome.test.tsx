// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import type { WorkspaceCollabContext } from '@open-design/contracts';
import { afterEach, expect, it, vi } from 'vitest';
import { WorkspaceTopRightAccountCluster } from '../../src/components/EntryNavRail';

const cloudContext = {
  workspaceId: 'cloud-space', workspaceType: 'personal', workspaceMemberId: 'cloud-member',
  role: 'owner', memberStatus: 'active', lifecycleState: 'active', planId: 'free', permissions: {},
} as WorkspaceCollabContext;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('keeps the application updater without GitHub or Cloud billing in internal project chrome', () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({})));
  const updaterSlot = <button type="button">Install app update</button>;
  const view = render(<WorkspaceTopRightAccountCluster workspaceContextOverride={cloudContext} updaterSlot={updaterSlot} />);
  expect(screen.getByTestId('entry-top-right-github')).toBeTruthy();
  expect(screen.getByTestId('entry-top-right-credits')).toBeTruthy();

  view.rerender(<WorkspaceTopRightAccountCluster workspaceContextOverride={cloudContext}
    updaterSlot={updaterSlot} hideCloudActions />);
  expect(screen.queryByTestId('entry-top-right-github')).toBeNull();
  expect(screen.queryByTestId('entry-top-right-credits')).toBeNull();
  expect(screen.getByRole('button', { name: 'Install app update' })).toBeTruthy();
});
