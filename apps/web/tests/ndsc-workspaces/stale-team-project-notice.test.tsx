// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { StaleTeamProjectNotice } from '../../src/components/ndsc-workspaces/StaleTeamProjectNotice';
import { I18nProvider } from '../../src/i18n';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each([
  ['SNAPSHOT_LOCAL_CHANGES', 'Back up and sync', true],
  ['SNAPSHOT_RUN_ACTIVE', 'Retry sync', false],
] as const)('offers a working second click after %s', async (reason, nextLabel, backupLocal) => {
  const projectId = 'fa208250-605f-41d2-90ca-338bf51cb8aa';
  const teamProjectId = '59f2cf0c-4895-4d9f-aa89-cb6f894eda74';
  const workspaceId = '12f267ad-33e1-42d0-ac29-07753739959a';
  const result = { id: projectId, snapshot: { teamProjectId, versionId: '77dc3003-45f6-4ba5-9618-859aaf238846', generation: 1, publishedAt: 1 } };
  const request = vi.fn(async (_url: string, _init: RequestInit) => Response.json(result));
  request.mockResolvedValueOnce(Response.json({ error: { details: { reason } } }, { status: 409 }));
  const onSynced = vi.fn(async () => {});
  vi.stubGlobal('fetch', request);
  render(<I18nProvider initial="en"><StaleTeamProjectNotice workspaceId={workspaceId} teamProjectId={teamProjectId}
    sourceProjectId={projectId} onSynced={onSynced} /></I18nProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'Sync to this device' }));
  const retry = await screen.findByRole('button', { name: nextLabel });
  expect(onSynced).not.toHaveBeenCalled();
  fireEvent.click(retry);
  await waitFor(() => expect(onSynced).toHaveBeenCalledWith(result));
  expect(request.mock.calls.map(([, init]) => init.body)).toEqual([
    JSON.stringify({ backupLocal: false }), JSON.stringify({ backupLocal }),
  ]);
});
