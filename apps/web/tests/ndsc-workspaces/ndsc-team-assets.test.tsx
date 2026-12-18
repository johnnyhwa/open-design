// @vitest-environment jsdom

import { act, renderHook, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { expect, it, vi } from 'vitest';
import { NDSC_WORKSPACE_HEADER } from '@open-design/contracts';
import { NdscWorkspaceContext } from '../../src/components/ndsc-workspaces/useNdscWorkspace';
import { useNdscTeamAssets } from '../../src/components/ndsc-workspaces/useNdscTeamAssets';

it('publishes, updates and unshares within the confirmed workspace and drops old state when switching', async () => {
  const teamA = 'f25d05e1-76a7-4a85-9c35-dddb408de476';
  const teamB = '6d6e8c37-5907-4fd5-b327-93696c0dd29a';
  const assetId = '7bac4dd2-1b7a-4be3-b044-24d887795afa';
  let selection = teamA;
  let revision: number | undefined;
  const writes: Array<{ path: string; init: RequestInit }> = [];
  const originalFetch = globalThis.fetch;
  const confirmation = vi.spyOn(window, 'confirm').mockReturnValue(true);
  globalThis.fetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input), 'http://localhost');
    if (init?.method && init.method !== 'GET') {
      writes.push({ path: url.pathname, init });
      revision = init.method === 'DELETE' ? undefined : (revision ?? 0) + 1;
      return new Response(null, { status: 204 });
    }
    if (url.pathname.endsWith('/capabilities')) return Response.json({ schema: 1 });
    if (url.pathname.endsWith('/bindings')) return Response.json({ items: url.pathname.includes(teamA) && revision
      ? [{ localId: 'my-skill', assetId, revision }] : [] });
    return Response.json({ schema: 1, items: [], nextCursor: null });
  });
  const wrapper = ({ children }: { children: ReactNode }) => <NdscWorkspaceContext.Provider value={{
    actorId: 'publisher', items: [{ id: teamA, name: 'Alpha', role: 'member' }, { id: teamB, name: 'Beta', role: 'member' }],
    selection: { kind: 'ndsc', workspaceId: selection }, loading: false, switching: false, error: null, managementUrl: undefined,
    refresh: async () => {}, select: async () => true,
  }}>{children}</NdscWorkspaceContext.Provider>;
  const { result, rerender, unmount } = renderHook(() => useNdscTeamAssets('skill', true), { wrapper });
  try {
    await waitFor(() => expect(result.current.available).toBe(true));
    await act(async () => { await result.current.mutate('share', 'my-skill', 'My skill'); });
    expect(result.current.bindings.get('my-skill')?.revision).toBe(1);
    await act(async () => { await result.current.mutate('share', 'my-skill', 'My skill'); });
    expect(result.current.bindings.get('my-skill')?.revision).toBe(2);
    await act(async () => { await result.current.mutate('unshare', 'my-skill', 'My skill'); });
    expect(result.current.bindings.size).toBe(0);
    expect(writes.map(({ init }) => init.method)).toEqual(['POST', 'PUT', 'DELETE']);
    expect(writes.every(({ init }) => new Headers(init.headers).get(NDSC_WORKSPACE_HEADER) === teamA)).toBe(true);
    expect(writes[1]?.path.endsWith(assetId)).toBe(true);
    expect(new Headers(writes[2]?.init.headers).get('If-Match')).toBe('"2"');
    expect(confirmation).toHaveBeenCalledWith(expect.stringContaining('Alpha'));
    selection = teamB;
    rerender();
    expect(result.current.available).toBe(false);
    await waitFor(() => expect(result.current.available).toBe(true));
    expect(result.current.bindings.size).toBe(0);
  } finally {
    unmount();
    globalThis.fetch = originalFetch;
    confirmation.mockRestore();
  }
});
