// @vitest-environment jsdom
import type { ComponentProps } from 'react';
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ShareTab } from '../../src/components/share/ShareTab';
import { NdscTeamProjectsContext } from '../../src/components/ndsc-workspaces/useNdscTeamProjects';
import { I18nProvider } from '../../src/i18n';

function props(): ComponentProps<typeof ShareTab> {
  return {
    projectId: 'project', filePath: 'draft.html', menuOrigin: 'artifact-card', workspaceContext: null,
    t: (key) => key, shareAccess: 'private', shareAccessMenuOpen: false, shareAccessBusy: false,
    viewerOnly: false, setShareAccessMenuOpen: vi.fn(), setWorkspaceShareAccess: vi.fn(),
    canPublishPublic: true, filePublished: false, publishedFileUrl: 'https://ndsc.example.test/opendesign/share/current',
    copyPublishedFileLink: vi.fn(async () => {}), publishLinkFeedback: null, publishingPublicFile: false,
    publishProgress: null, unpublishCurrentFilePublic: vi.fn(async () => {}), viewerOnlyDisabledTitle: 'read only',
    publishCurrentFilePublic: vi.fn(async () => {}), publishFailureKey: null, streaming: false,
    sharePageUrl: '', canCopyShareLink: false, shareUnavailableHint: '', copyShareLink: vi.fn(async () => true),
    copyShareLinkLabel: '', canOpenSharePage: false, shareLinkStatusHint: '',
  };
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it.each([false, true])('discloses access before publishing and while copying (%s published)', (filePublished) => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({})));
  render(<I18nProvider initial="zh-CN"><ShareTab {...props()} ndscShare filePublished={filePublished} /></I18nProvider>);
  expect(screen.getByText(/持有链接的人无需登录即可查看稿件和评论/)).toBeTruthy();
  expect(screen.getByText(/发表评论需要登录 OpenID/)).toBeTruthy();
  expect(screen.queryByText('fileViewer.linkAccessDescription')).toBeNull();
  expect(screen.getByRole(filePublished ? 'button' : 'menuitem', {
    name: filePublished ? 'fileViewer.copyShareLink' : 'fileViewer.generateAndCopyLink',
  })).toBeTruthy();
});

it('keeps the Cloud share description and actions', () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({})));
  render(<I18nProvider initial="zh-CN"><ShareTab {...props()} /></I18nProvider>);
  expect(screen.getByText('fileViewer.linkAccessDescription')).toBeTruthy();
  expect(screen.queryByText(/持有链接的人无需登录/)).toBeNull();
  expect(screen.getByRole('menuitem', { name: 'fileViewer.generateAndCopyLink' })).toBeTruthy();
});

it.each([
  [false, undefined, false],
  [false, false, false],
  [false, true, true],
  [true, true, false],
])('gates legacy visibility on explicit NDSC permission (snapshot=%s, editable=%s)', (enabled, editable, visible) => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({})));
  render(<I18nProvider initial="zh-CN"><NdscTeamProjectsContext.Provider value={{
    workspaceId: '36cad3e9-440f-47af-bc57-14c866ee73a4', scope: 'test-scope',
    state: enabled ? 'ready' : 'unsupported', enabled, cards: new Map(), localProjects: [], projects: [], refresh: () => {}, markLocalSynced: () => {},
  }}>
    <ShareTab {...props()} ndscShare {...(editable === undefined ? {} : { ndscLegacyVisibilityEditable: editable })} />
  </NdscTeamProjectsContext.Provider></I18nProvider>);
  expect(Boolean(screen.queryByText('fileViewer.workspaceVisibilityTitle'))).toBe(visible);
  expect(screen.getByRole('switch', { name: 'fileViewer.linkAccessTitle' })).toBeTruthy();
});
