import { createContext, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { NdscSnapshotCatalogEntry, NdscSnapshotReceipt, ProjectKind } from '@open-design/contracts';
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
  const markLocalSynced = useCallback((snapshot: NdscSnapshotReceipt) => {
    setCatalog((previous) => previous?.scope === scope && previous.state === 'ready' ? {
      ...previous, entries: previous.entries.map((entry) => entry.teamProjectId === snapshot.teamProjectId &&
        entry.versionId === snapshot.versionId && entry.generation === snapshot.generation
        ? { ...entry, localCopyStale: false } : entry),
    } : previous);
    refresh();
  }, [scope, refresh]);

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
    const cards = new Map<string, { entry: NdscSnapshotCatalogEntry; isPublisher: boolean; localOwner: boolean }>();
    const merged = new Map<string, Project>(localProjects.map((project) => [project.id, project]));
    if (state === 'ready') {
      for (const entry of catalog!.entries) {
        const isPublisher = entry.publisherId === actorId;
        const sourceId = isPublisher && entry.sourceProjectId && merged.has(entry.sourceProjectId)
          ? entry.sourceProjectId : null;
        const cardId = sourceId ?? ndscTeamProjectCardId(entry.teamProjectId);
        cards.set(cardId, { entry, isPublisher, localOwner: sourceId !== null });
        if (sourceId && !entry.localCopyStale) continue;
        const { name, createdAt, updatedAt, kind } = entry.project;
        const local = sourceId ? merged.get(sourceId) : undefined;
        merged.set(cardId, { skillId: null, designSystemId: null, workspaceId: null, ...local, id: cardId, name, createdAt, updatedAt,
          ...(kind && kinds.has(kind) ? { metadata: { kind: kind as ProjectKind } } : {}),
        });
      }
    }
    return { workspaceId, scope, state, enabled: Boolean(scope && catalog?.scope === scope && catalog.enabled),
      cards, localProjects, projects: [...merged.values()], refresh, markLocalSynced };
  }, [actorId, catalog, markLocalSynced, projects, refresh, scope, workspaceId]);
}

export const NdscTeamProjectsContext = createContext<ReturnType<typeof useNdscTeamProjects> | null>(null);
