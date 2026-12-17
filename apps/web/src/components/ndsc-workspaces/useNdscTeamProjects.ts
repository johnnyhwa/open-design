import { createContext, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { NdscSnapshotCatalogEntry, ProjectKind } from '@open-design/contracts';
import type { Project } from '../../types';
import { ndscCatalogProjectWorkspaceId } from './project-transport';
import { listNdscTeamProjects, NdscTeamProjectRequestError, ndscTeamProjectCardId } from './team-project-transport';

export type NdscTeamProjectsState = 'loading' | 'ready' | 'unsupported' | 'unavailable';
const kinds: ReadonlySet<string> = new Set<ProjectKind>(['prototype', 'deck', 'template', 'other', 'brand', 'image', 'video', 'audio']);

export function useNdscTeamProjects(workspaceId: string | null, actorId: string | null, projects: readonly Project[]) {
  const scope = workspaceId && actorId ? JSON.stringify([workspaceId, actorId]) : '';
  const [revision, setRevision] = useState(0);
  const [catalog, setCatalog] = useState<{ scope: string; state: NdscTeamProjectsState; enabled: boolean; entries: NdscSnapshotCatalogEntry[] }>();
  const currentScope = useRef(scope);
  currentScope.current = scope;
  const refresh = useCallback(() => setRevision((current) => current + 1), []);

  useEffect(() => {
    if (!scope || !workspaceId) return;
    const controller = new AbortController();
    void listNdscTeamProjects(workspaceId, controller.signal).then((entries) => {
      if (!controller.signal.aborted && currentScope.current === scope) setCatalog({ scope, state: 'ready', enabled: true, entries });
    }).catch((error: unknown) => {
      if (!controller.signal.aborted && currentScope.current === scope) {
        const unsupported = error instanceof NdscTeamProjectRequestError && error.status === 404;
        setCatalog((previous) => ({ scope, state: unsupported ? 'unsupported' : 'unavailable',
          enabled: !unsupported && previous?.scope === scope && previous.enabled, entries: [] }));
      }
    });
    return () => controller.abort();
  }, [workspaceId, scope, revision]);
  useEffect(() => {
    if (!scope) return;
    const focus = () => { if (document.visibilityState === 'visible') refresh(); };
    const timer = window.setInterval(focus, 15_000);
    window.addEventListener('focus', focus);
    return () => { window.clearInterval(timer); window.removeEventListener('focus', focus); };
  }, [scope, refresh]);

  return useMemo(() => {
    const state = scope && catalog?.scope === scope ? catalog.state : 'loading';
    const localProjects = workspaceId ? projects.filter((project) => ndscCatalogProjectWorkspaceId(project) === workspaceId) : [];
    const cards = new Map<string, { entry: NdscSnapshotCatalogEntry; localOwner: boolean }>();
    const merged = new Map<string, Project>(localProjects.map((project) => [project.id, project]));
    if (state === 'ready') {
      for (const entry of catalog!.entries) {
        const sourceId = entry.publisherId === actorId && entry.sourceProjectId && merged.has(entry.sourceProjectId)
          ? entry.sourceProjectId : null;
        const cardId = sourceId ?? ndscTeamProjectCardId(entry.teamProjectId);
        cards.set(cardId, { entry, localOwner: sourceId !== null });
        if (sourceId) continue;
        const { name, createdAt, updatedAt, kind } = entry.project;
        merged.set(cardId, { id: cardId, name, createdAt, updatedAt, skillId: null, designSystemId: null, workspaceId: null,
          ...(kind && kinds.has(kind) ? { metadata: { kind: kind as ProjectKind } } : {}),
        });
      }
    }
    return { workspaceId, scope, state, enabled: Boolean(scope && catalog?.scope === scope && catalog.enabled),
      cards, projects: [...merged.values()], refresh };
  }, [actorId, catalog, projects, refresh, scope, workspaceId]);
}

export const NdscTeamProjectsContext = createContext<ReturnType<typeof useNdscTeamProjects> | null>(null);
