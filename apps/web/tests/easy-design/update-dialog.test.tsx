// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { installMockOpenDesignHost } from '@open-design/host/testing';
import type { OpenDesignHostUpdaterOpenDialogListener } from '@open-design/host';
import { expect, it, vi } from 'vitest';

import { UpdateDialog } from '../../src/components/UpdateDialog';
import { I18nProvider } from '../../src/i18n';

it('opens the configured POPO history from the native update dialog', async () => {
  const history = 'https://docs.popo.netease.com/team/pc/g3q6dky4/pageDetail/64c4f03b3537471cb3966b0f4ec0fb82?popo_locale=zh&xyz=1797583839723';
  const openExternal = vi.fn(async () => ({ ok: true as const }));
  let listener: OpenDesignHostUpdaterOpenDialogListener | undefined;
  const status = {
    arch: 'arm64', channel: 'stable', currentVersion: '1.0.0', enabled: true, mode: 'package-launcher',
    platform: 'darwin', state: 'not-available', supported: true,
    capabilities: { canApplyInPlace: false, canDownload: true, canOpenInstaller: false, requiresManualInstall: false },
  } as const;
  const restore = installMockOpenDesignHost({ host: {
    shell: { openExternal },
    updater: {
      status: async () => status,
      check: async () => status,
      subscribeOpenDialog: (next) => { listener = next; return () => {}; },
    },
  } });
  try {
    render(<I18nProvider initial="en"><UpdateDialog appVersionInfo={{
      version: '1.0.0', packaged: true, platform: 'darwin', arch: 'arm64', channel: 'stable',
      easyDesign: { product: 'EasyDesign', releaseNotesUrl: history },
    }} /></I18nProvider>);
    await act(async () => { listener?.({ source: 'mac-app-menu' }); });
    const link = await screen.findByRole('button', { name: 'Explore new features' });
    fireEvent.click(link);
    await waitFor(() => expect(openExternal).toHaveBeenCalledWith(history));
  } finally {
    cleanup();
    restore();
  }
});
