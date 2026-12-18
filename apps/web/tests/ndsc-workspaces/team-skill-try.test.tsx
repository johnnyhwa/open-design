// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useState } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import { NDSC_WORKSPACE_HEADER, type NdscTeamAsset } from '@open-design/contracts';
import { HomeView } from '../../src/components/HomeView';
import { ExtensionsMarketplace } from '../../src/components/PluginsView';
import type { PluginLoopSubmit } from '../../src/components/PluginLoopHome';
import type { NdscTeamSkillHandoff } from '../../src/components/ndsc-workspaces/useNdscTeamSkill';
import { NdscWorkspaceContext } from '../../src/components/ndsc-workspaces/useNdscWorkspace';
import { I18nProvider } from '../../src/i18n';
import { streamViaDaemon } from '../../src/providers/daemon';
import { setHomeHeroPrompt } from '../helpers/home-hero-lexical';

const workspaceId = 'f25d05e1-76a7-4a85-9c35-dddb408de476';
const anotherWorkspaceId = '6d6e8c37-5907-4fd5-b327-93696c0dd29a';
const skillRef = { workspaceId, assetId: '7bac4dd2-1b7a-4be3-b044-24d887795afa', kind: 'skill' } as const;
const teamSkill: NdscTeamAsset = {
  ...skillRef, title: 'Workspace review', publisherId: 'publisher', publisherName: 'Publisher',
  publishedAt: 1, updatedAt: 1, revision: 1, sha256: 'a'.repeat(64), bytes: 42, canSync: false, canDelete: false,
};

vi.mock('../../src/components/home-hero/PlaceholderCarousel', () => ({ PlaceholderCarousel: () => null }));

function renderFlow(onSubmit: (payload: PluginLoopSubmit) => Promise<boolean>) {
  function Flow({ selectedWorkspaceId }: { selectedWorkspaceId: string }) {
    const [handoff, setHandoff] = useState<NdscTeamSkillHandoff | null>(null);
    return (
      <I18nProvider initial="zh-CN">
        <NdscWorkspaceContext.Provider value={{
          actorId: 'member', items: [], selection: { kind: 'ndsc', workspaceId: selectedWorkspaceId },
          loading: false, switching: false, error: null, managementUrl: undefined,
          refresh: async () => {}, select: async () => true,
        }}>
          {handoff ? (
            <HomeView projects={[]} promptHandoff={handoff} onSubmit={onSubmit} onOpenProject={() => {}} />
          ) : (
            <ExtensionsMarketplace onTryNdscSkill={(asset) => setHandoff({ id: 1, source: 'ndsc-team-skill', asset })} />
          )}
        </NdscWorkspaceContext.Provider>
      </I18nProvider>
    );
  }
  const view = render(<Flow selectedWorkspaceId={workspaceId} />);
  return (selectedWorkspaceId: string) => view.rerender(<Flow selectedWorkspaceId={selectedWorkspaceId} />);
}

function stubFetch() {
  const fetchMock = vi.fn<typeof fetch>(async (input) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname === '/api/runs') return new Response(null, { status: 400 });
    if (url.pathname.endsWith('/bindings')) return Response.json({ items: [] });
    if (url.pathname.endsWith('/team-assets')) {
      return Response.json({ schema: 1, items: url.searchParams.get('kind') === 'skill' ? [teamSkill] : [], nextCursor: null });
    }
    return Response.json({ plugins: [], skills: [], marketplaces: [] });
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

async function tryTeamSkill() {
  fireEvent.click(screen.getByRole('button', { name: '技能' }));
  fireEvent.click(screen.getByRole('button', { name: '团队' }));
  fireEvent.click(await screen.findByRole('button', { name: '试试看' }));
  const chip = within(await screen.findByTestId('home-hero-active-skill'));
  expect(chip.getByText(`技能：${teamSkill.title}`)).toBeTruthy();
  expect(chip.getAllByRole('button')).toEqual([chip.getByRole('button', { name: '清除当前技能' })]);
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  window.localStorage.clear();
  window.sessionStorage.clear();
});

it('stages the team skill on Home and sends its reference with the workspace header only on submit', async () => {
  const fetchMock = stubFetch();
  const onSubmit = vi.fn(async (payload: PluginLoopSubmit) => {
    await streamViaDaemon({
      agentId: 'codex', projectId: 'created-project', conversationId: 'conversation',
      signal: new AbortController().signal,
      handlers: { onDelta: vi.fn(), onDone: vi.fn(), onError: vi.fn(), onAgentEvent: vi.fn() },
      history: [{ id: 'user', role: 'user', content: payload.prompt }],
      context: payload.initialRunContext ?? undefined,
    });
    return true;
  });
  renderFlow(onSubmit);
  await tryTeamSkill();
  expect(screen.queryByRole('dialog')).toBeNull();
  expect(onSubmit).not.toHaveBeenCalled();
  expect(fetchMock.mock.calls.some(([input]) => input === '/api/runs')).toBe(false);

  setHomeHeroPrompt('Review this design');
  fireEvent.click(screen.getByTestId('home-hero-submit'));
  await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/runs', expect.anything()));
  expect(onSubmit).toHaveBeenCalledWith(expect.objectContaining({ skillId: null, initialRunContext: { ndscTeamAssets: [skillRef] } }));
  const runRequest = fetchMock.mock.calls.find(([input]) => input === '/api/runs')?.[1];
  expect(new Headers(runRequest?.headers).get(NDSC_WORKSPACE_HEADER)).toBe(workspaceId);
  expect(JSON.parse(String(runRequest?.body)).context).toEqual({ ndscTeamAssets: [skillRef] });
});

it('drops the team skill when the user switches workspaces and does not restore it on return', async () => {
  stubFetch();
  const onSubmit = vi.fn<(payload: PluginLoopSubmit) => Promise<boolean>>().mockResolvedValue(true);
  const switchWorkspace = renderFlow(onSubmit);
  await tryTeamSkill();
  switchWorkspace(anotherWorkspaceId);
  expect(screen.queryByTestId('home-hero-active-skill')).toBeNull();
  switchWorkspace(workspaceId);
  expect(screen.queryByTestId('home-hero-active-skill')).toBeNull();

  setHomeHeroPrompt('Review without a team skill');
  fireEvent.click(screen.getByTestId('home-hero-submit'));
  await waitFor(() => expect(onSubmit).toHaveBeenCalled());
  expect(onSubmit.mock.calls[0]?.[0]).not.toHaveProperty('initialRunContext');
});

it('allows removing the selected team skill before submitting', async () => {
  stubFetch();
  const onSubmit = vi.fn<(payload: PluginLoopSubmit) => Promise<boolean>>().mockResolvedValue(true);
  renderFlow(onSubmit);
  await tryTeamSkill();
  fireEvent.click(screen.getByRole('button', { name: '清除当前技能' }));
  expect(screen.queryByTestId('home-hero-active-skill')).toBeNull();

  setHomeHeroPrompt('Review without a team skill');
  fireEvent.click(screen.getByTestId('home-hero-submit'));
  await waitFor(() => expect(onSubmit).toHaveBeenCalled());
  expect(onSubmit.mock.calls[0]?.[0]).not.toHaveProperty('initialRunContext');
});
