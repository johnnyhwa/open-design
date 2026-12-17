import { useCallback, useEffect, useRef, useState } from 'react';
import { NdscTeamProjectRequestError, openNdscTeamProject, readNdscTeamMirror, type NdscTeamMirror } from './team-project-transport';
import type { Project } from '../../types';

type View = { project: Project; snapshot: NdscTeamMirror };
type State =
  | { scope: string; state: 'ready'; value: View }
  | { scope: string; state: 'denied' | 'unavailable' };
export function useNdscTeamProjectView(projectId: string | null, workspaceId: string | null, actorId: string | null) {
  const scope = projectId && workspaceId && actorId ? JSON.stringify([workspaceId, actorId, projectId]) : '';
  const scopeRef = useRef(scope);
  const generation = useRef(0);
  const refreshingScope = useRef('');
  if (scopeRef.current !== scope) {
    scopeRef.current = scope;
    generation.current += 1;
    refreshingScope.current = '';
  }
  const [stored, setStored] = useState<State>();
  const [progress, setProgress] = useState<{ scope: string; state: 'refreshing' | 'failed' }>();
  const [revision, setRevision] = useState(0);
  const value = scope && stored?.scope === scope && stored.state === 'ready' ? stored.value : null;
  const retry = useCallback(() => setRevision((current) => current + 1), []);
  const reject = (error: unknown) => error instanceof NdscTeamProjectRequestError && [401, 403, 404].includes(error.status);

  useEffect(() => {
    if (!scope || !projectId || !workspaceId) return;
    const controller = new AbortController();
    let pending = false;
    async function load(id: string, ndscId: string) {
      if (pending || controller.signal.aborted || refreshingScope.current === scope) return;
      pending = true;
      const requestGeneration = generation.current;
      const current = () => scopeRef.current === scope && !controller.signal.aborted && requestGeneration === generation.current;
      try {
        const value = await readNdscTeamMirror(id, ndscId, controller.signal);
        if (current()) setStored((previous) => previous?.scope === scope && previous.state === 'ready' &&
          previous.value.snapshot.versionId === value.snapshot.versionId &&
          previous.value.snapshot.latestVersionId === value.snapshot.latestVersionId &&
          previous.value.snapshot.publisherName === value.snapshot.publisherName
          ? previous : { scope, state: 'ready', value });
      } catch (error) {
        if (current()) {
          if (reject(error)) setStored({ scope, state: 'denied' });
          else setStored((previous) => previous?.scope === scope && previous.state === 'ready' ? previous : { scope, state: 'unavailable' });
        }
      } finally { pending = false; }
    }
    const check = () => { void load(projectId, workspaceId); };
    check();
    const timer = window.setInterval(check, 10_000);
    window.addEventListener('focus', check);
    return () => { controller.abort(); window.clearInterval(timer); window.removeEventListener('focus', check); };
  }, [scope, projectId, workspaceId, revision]);

  const refresh = useCallback(async () => {
    if (!scope || !value || !workspaceId || !projectId || refreshingScope.current === scope) return;
    const issued = ++generation.current;
    refreshingScope.current = scope;
    const current = () => scopeRef.current === scope && generation.current === issued;
    setProgress({ scope, state: 'refreshing' });
    try {
      const opened = await openNdscTeamProject(workspaceId, value.snapshot.teamProjectId);
      if (!current()) return;
      if (opened !== projectId) throw new NdscTeamProjectRequestError(409);
      const result = await readNdscTeamMirror(projectId, workspaceId);
      if (current()) {
        setStored({ scope, state: 'ready', value: result });
        setProgress(undefined);
      }
    } catch (error) {
      if (current()) {
        if (reject(error)) setStored({ scope, state: 'denied' });
        setProgress({ scope, state: 'failed' });
      }
    } finally {
      if (current()) refreshingScope.current = '';
    }
  }, [scope, value, workspaceId, projectId]);
  return { value, refresh, retry, state: scope && stored?.scope === scope ? stored.state : 'loading' as const,
    refreshing: progress?.scope === scope && progress.state === 'refreshing',
    updateFailed: progress?.scope === scope && progress.state === 'failed' };
}
