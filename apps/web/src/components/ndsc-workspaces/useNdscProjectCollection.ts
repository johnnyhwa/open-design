import { useContext, useEffect, useState } from 'react';
import { ndscProjectVisibility, subscribeNdscProjectVisibility } from './share-transport';
import { NdscWorkspaceContext } from './useNdscWorkspace';

export function useNdscProjectCollection(projects: readonly { id: string }[]) {
  const workspace = useContext(NdscWorkspaceContext);
  const workspaceId = workspace?.selection.kind === 'ndsc' ? workspace.selection.workspaceId : null;
  const scopeKey = workspaceId ? JSON.stringify([workspace?.actorId, workspaceId]) : '';
  const projectKey = workspaceId ? JSON.stringify(projects.map(({ id }) => id).sort()) : '[]';
  const [snapshot, setSnapshot] = useState<{ scopeKey: string; shared: ReadonlyMap<string, boolean> }>();

  useEffect(() => {
    if (!workspaceId) return;
    const controller = new AbortController();
    const projectIds = new Set(JSON.parse(projectKey) as string[]);
    const changed = new Set<string>();
    function update(projectId: string, shared: boolean) {
      setSnapshot(previous => {
        const values = new Map(previous?.scopeKey === scopeKey ? previous.shared : []);
        if (values.get(projectId) === shared) return previous;
        values.set(projectId, shared);
        return { scopeKey, shared: values };
      });
    }
    const unsubscribe = subscribeNdscProjectVisibility(change => {
      if (change.workspaceId !== workspaceId || !projectIds.has(change.projectId)) return;
      changed.add(change.projectId);
      update(change.projectId, change.visibility === 'team');
    });
    const pending = projectIds.values();
    async function read(idOfWorkspace: string) {
      for (const id of pending) {
        if (controller.signal.aborted) return;
        try {
          const visibility = await ndscProjectVisibility(id, idOfWorkspace, undefined, controller.signal);
          if (!controller.signal.aborted && !changed.has(id)) update(id, visibility === 'team');
        } catch {}
      }
    }
    for (let lane = 0; lane < Math.min(projectIds.size, 6); lane++) void read(workspaceId);
    return () => {
      controller.abort();
      unsubscribe();
    };
  }, [workspaceId, scopeKey, projectKey]);

  return { workspaceId, scopeKey, shared: scopeKey && snapshot?.scopeKey === scopeKey ? snapshot.shared : undefined };
}
