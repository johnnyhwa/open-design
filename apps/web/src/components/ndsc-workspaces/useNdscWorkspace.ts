import { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import type { NdscWorkspace, NdscWorkspaceSelection } from '@open-design/contracts';
import {
  NdscWorkspaceRequestError, readNdscWorkspaceDirectory, readNdscWorkspaceSelection, updateNdscWorkspaceSelection,
} from './project-transport';

type WorkspaceError = 'reauthorize' | 'removed' | 'unavailable' | null;
const local = { kind: 'local' } as const;

function issue(error: unknown): WorkspaceError {
  return error instanceof NdscWorkspaceRequestError && error.status === 401 ? 'reauthorize'
    : error instanceof NdscWorkspaceRequestError && error.status === 403 ? 'removed' : 'unavailable';
}

export function useNdscWorkspace(actorId: string | null) {
  const [state, setState] = useState<{
    actorId: string | null; items: NdscWorkspace[]; selection: NdscWorkspaceSelection; managementUrl?: string;
    loading: boolean; switching: boolean; error: WorkspaceError;
  }>({ actorId: null, items: [], selection: local, loading: false, switching: false, error: null });
  const operation = useRef<AbortController | null>(null);
  const selectedActor = state.actorId === actorId;
  const selection = selectedActor ? state.selection : local;

  const refresh = useCallback(async () => {
    if (!actorId || operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    try {
      const directory = await readNdscWorkspaceDirectory(controller.signal);
      const selection = await readNdscWorkspaceSelection(controller.signal);
      if (controller.signal.aborted) return;
      setState({ actorId, ...directory, selection, loading: false, switching: false, error: null });
    } catch (error) {
      if (controller.signal.aborted) return;
      setState({
        actorId, items: [],
        selection: local, loading: false, switching: false, error: issue(error),
      });
    } finally {
      if (operation.current === controller) operation.current = null;
    }
  }, [actorId]);

  useEffect(() => {
    if (!actorId) {
      setState({ actorId: null, items: [], selection: local, loading: false, switching: false, error: null });
      return;
    }
    setState({ actorId, items: [], selection: local, loading: true, switching: false, error: null });
    void refresh();
    const retry = () => { if (document.visibilityState === 'visible') void refresh(); };
    const interval = window.setInterval(retry, 15_000);
    window.addEventListener('focus', retry);
    document.addEventListener('visibilitychange', retry);
    return () => {
      operation.current?.abort();
      operation.current = null;
      window.clearInterval(interval);
      window.removeEventListener('focus', retry);
      document.removeEventListener('visibilitychange', retry);
    };
  }, [actorId, refresh]);

  const select = useCallback(async (target: NdscWorkspaceSelection) => {
    if (!actorId) return false;
    operation.current?.abort();
    const controller = new AbortController();
    operation.current = controller;
    setState((current) => ({ ...current, switching: true, error: null }));
    try {
      const selection = await updateNdscWorkspaceSelection(target, controller.signal);
      if (!controller.signal.aborted) {
        setState((current) => ({ ...current, actorId, selection, loading: false, switching: false }));
        return true;
      }
    } catch (error) {
      if (!controller.signal.aborted) {
        setState((current) => ({ ...current, selection: local, switching: false, error: issue(error) }));
      }
    } finally {
      if (operation.current === controller) operation.current = null;
    }
    return false;
  }, [actorId]);

  return {
    selection,
    actorId,
    loading: Boolean(actorId) && (!selectedActor || state.loading),
    switching: selectedActor && state.switching,
    items: selectedActor ? state.items : [],
    managementUrl: selectedActor ? state.managementUrl : undefined,
    error: selectedActor ? state.error : null,
    refresh,
    select,
  };
}

export const NdscWorkspaceContext = createContext<ReturnType<typeof useNdscWorkspace> | null>(null);

export function useNdscProjectScope() {
  const workspace = useContext(NdscWorkspaceContext);
  if (!workspace?.actorId || workspace.selection.kind !== 'ndsc') return null;
  return { workspaceId: workspace.selection.workspaceId, actorId: workspace.actorId };
}
