import { useCallback, useContext, useEffect, useRef, useState } from 'react';
import { NDSC_WORKSPACE_HEADER, readNdscAssetList, type NdscAssetKind, type NdscTeamAsset } from '@open-design/contracts';
import { NdscWorkspaceContext } from './useNdscWorkspace';

type Binding = { localId: string; assetId: string; revision: number };
type Catalog = { key: string; assets: NdscTeamAsset[]; bindings: Map<string, Binding>; available: boolean; error: boolean };
const noBindings = new Map<string, Binding>();
const noAssets: NdscTeamAsset[] = [];

export function ndscTeamAssetsPath(workspaceId: string, suffix = '') {
  return `/api/account/workspaces/${encodeURIComponent(workspaceId)}/team-assets${suffix}`;
}

export function useNdscTeamAssets(kind: NdscAssetKind, active: boolean) {
  const workspace = useContext(NdscWorkspaceContext);
  const workspaceId = workspace?.selection.kind === 'ndsc' ? workspace.selection.workspaceId : null;
  const workspaceName = workspace?.items.find(({ id }) => id === workspaceId)?.name ?? workspaceId ?? '';
  const key = workspaceId && workspace?.actorId ? JSON.stringify([workspace.actorId, workspaceId, kind]) : null;
  const [catalog, setCatalog] = useState<Catalog>();
  const currentKey = useRef(key);
  currentKey.current = key;
  const inquiry = useRef<AbortController | null>(null);
  const current = catalog && catalog.key === key ? catalog : undefined;

  const refresh = useCallback(async () => {
    if (!active || !key || !workspaceId) return;
    inquiry.current?.abort();
    const controller = new AbortController();
    inquiry.current = controller;
    const read = (suffix: string) => fetch(ndscTeamAssetsPath(workspaceId, suffix), {
      headers: { [NDSC_WORKSPACE_HEADER]: workspaceId }, cache: 'no-store', signal: controller.signal,
    });
    try {
      const support = await read('/capabilities');
      if (!support.ok) throw new Error('Team assets unavailable');
      const assets: NdscTeamAsset[] = [];
      const bindingResponse = await read('/bindings?' + new URLSearchParams({ kind }));
      if (!bindingResponse.ok) throw new Error('Team asset bindings unavailable');
      const payload = await bindingResponse.json() as { items?: Binding[] };
      if (!Array.isArray(payload.items)) throw new Error('Invalid binding response');
      const query = new URLSearchParams({ kind });
      do {
        const response = await read('?' + query);
        const page = response.ok ? readNdscAssetList(await response.json()) : null;
        if (!page || page.items.some((asset) => asset.workspaceId !== workspaceId || asset.kind !== kind)) throw new Error('Invalid team asset catalog');
        assets.push(...page.items);
        if (!page.nextCursor) break;
        if (page.nextCursor === query.get('cursor')) throw new Error('Invalid catalog cursor');
        query.set('cursor', page.nextCursor);
      } while (!controller.signal.aborted);
      if (!controller.signal.aborted && currentKey.current === key) {
        setCatalog({ key, assets, bindings: new Map(payload.items.map((binding) => [binding.localId, binding])), available: true, error: false });
      }
    } catch {
      if (!controller.signal.aborted && currentKey.current === key) {
        setCatalog({ key, assets: [], bindings: new Map(), available: false, error: true });
      }
    }
  }, [active, key, workspaceId, kind]);

  useEffect(() => {
    if (!active || !key) return;
    const requestRefresh = () => { if (document.visibilityState !== 'hidden') void refresh(); };
    requestRefresh();
    window.addEventListener('focus', requestRefresh);
    return () => { inquiry.current?.abort(); window.removeEventListener('focus', requestRefresh); };
  }, [active, key, refresh]);

  async function mutate(action: 'share' | 'unshare', localId: string, title: string) {
    if (!key || !workspaceId || !current?.available) throw new Error('团队资产服务不可用。');
    const binding = current.bindings.get(localId);
    if (action === 'unshare' && !binding) throw new Error('该资产已不在当前团队。');
    const label = action === 'unshare' ? '取消团队共享' : binding ? '同步更新到团队' : '转为团队共享';
    if (!window.confirm(`${label}：${title}\n目标工作空间：${workspaceName}`)) return false;
    const path = ndscTeamAssetsPath(workspaceId, binding ? '/' + encodeURIComponent(binding.assetId) : '');
    const response = await fetch(path, {
      method: action === 'unshare' ? 'DELETE' : binding ? 'PUT' : 'POST',
      headers: {
        [NDSC_WORKSPACE_HEADER]: workspaceId,
        ...(action === 'unshare' ? { 'If-Match': `"${binding?.revision}"` } : { 'Content-Type': 'application/json' }),
      },
      ...(action === 'share' && { body: JSON.stringify(binding ? { kind, localId, expectedRevision: binding.revision }
        : { kind, localId, requestId: crypto.randomUUID(), confirm: true }) }),
    });
    if (currentKey.current !== key) return false;
    await refresh();
    if (currentKey.current !== key) return false;
    if (!response.ok) {
      const text = response.status === 401 ? '请重新授权网易账号。'
        : response.status === 403 ? '没有权限操作此团队资产。'
        : response.status === 409 ? '资产版本已变化，请重新确认。'
        : response.status === 404 ? '团队资产已删除或服务不可用。'
        : response.status === 413 ? '资产包超出大小限制。'
        : response.status === 422 ? '资产包格式不符合要求。' : '团队资产操作失败。';
      throw new Error(text);
    }
    return true;
  }

  return { identity: key, selected: Boolean(key), available: current?.available === true, loading: Boolean(key && !current),
    error: current?.error === true, assets: current?.assets ?? noAssets, bindings: current?.bindings ?? noBindings, mutate };
}
