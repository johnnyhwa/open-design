// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import type { AppVersionInfo } from '@open-design/contracts';
import type { OpenDesignHostUpdaterOpenDialogListener, OpenDesignHostUpdaterStatusSnapshot } from '@open-design/host';
import { installMockOpenDesignHost } from '@open-design/host/testing';
import { expect, it, vi } from 'vitest';

import { UpdateDialog } from '../../src/components/UpdateDialog';
import { UpdaterPopup } from '../../src/components/UpdaterPopup';
import { I18nProvider } from '../../src/i18n';

const info: AppVersionInfo = {
  version: '1.0.0', channel: 'stable', platform: 'darwin', arch: 'arm64', packaged: true,
  easyDesign: { product: 'EasyDesign', releaseNotesUrl: 'https://docs.popo.netease.com/example' },
};
const ready: OpenDesignHostUpdaterStatusSnapshot = {
  arch: 'arm64', channel: 'stable', currentVersion: '1.0.0', enabled: true, mode: 'package-launcher',
  platform: 'darwin', state: 'downloaded', supported: true, availableVersion: '1.0.1',
  downloadPath: '/unused/payload.zip',
  artifact: { type: 'payload', platformKey: 'mac', url: 'https://ndsc.example.test/payload.zip' },
  capabilities: { canApplyInPlace: true, canDownload: true, canOpenInstaller: false, requiresManualInstall: false },
};

it.each([undefined, true])('always waits for a user click (previous silent preference: %s)', async (preference) => {
  const persist = vi.fn();
  const install = vi.fn(async () => ready);
  const quit = vi.fn(async () => ({ ok: true as const }));
  const restore = installMockOpenDesignHost({ host: { updater: { status: async () => ready, install, quit } } });
  try {
    render(<I18nProvider initial="en"><UpdaterPopup requireConfirmation allowSilentUpdates={preference}
      silentUpdatePreferenceReady onAllowSilentUpdatesChange={persist} /></I18nProvider>);
    fireEvent.click(await screen.findByTestId('entry-nav-updater'));
    expect(screen.queryByTestId('updater-silent-update-checkbox')).toBeNull();
    expect(persist).not.toHaveBeenCalled();
    expect(install).not.toHaveBeenCalled();
    expect(quit).not.toHaveBeenCalled();
    fireEvent.click(screen.getByTestId('updater-install-button'));
    await waitFor(() => expect(install).toHaveBeenCalledOnce());
    expect(persist).not.toHaveBeenCalled();
  } finally { cleanup(); restore(); }
});

it('shows a paused stream and allows a manual recheck', async () => {
  const paused: OpenDesignHostUpdaterStatusSnapshot = {
    ...ready, state: 'not-available', artifact: undefined, downloadPath: undefined,
    metadata: { product: 'EasyDesign', distribution: 'paused' },
  };
  const check = vi.fn(async () => paused);
  let listener: OpenDesignHostUpdaterOpenDialogListener | undefined;
  const restore = installMockOpenDesignHost({ host: { updater: {
    status: async () => paused, check,
    subscribeOpenDialog: (next) => { listener = next; return () => {}; },
  } } });
  try {
    render(<I18nProvider initial="en"><UpdateDialog appVersionInfo={info} /></I18nProvider>);
    await act(async () => { listener?.({ source: 'mac-app-menu' }); });
    expect(await screen.findByText('No update is currently offered for this platform.')).toBeTruthy();
    expect(screen.queryByText(/already on the latest version/)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Check again' }));
    await waitFor(() => expect(check).toHaveBeenCalledTimes(2));
  } finally { cleanup(); restore(); }
});
