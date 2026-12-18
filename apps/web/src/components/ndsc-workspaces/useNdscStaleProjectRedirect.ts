import { useEffect, useState } from 'react';
import { openNdscTeamProject } from './team-project-transport';

export function useNdscStaleProjectRedirect(workspaceId: string | null, teamProjectId: string | undefined,
  sourceProjectId: string | undefined, onOpen: (id: string) => void) {
  const [revision, setRevision] = useState(0);
  const [failed, setFailed] = useState<string | null>(null);
  const key = workspaceId && teamProjectId && sourceProjectId ? JSON.stringify([workspaceId, teamProjectId, sourceProjectId, revision]) : null;
  useEffect(() => {
    if (!key || !workspaceId || !teamProjectId) return;
    let current = true;
    void openNdscTeamProject(workspaceId, teamProjectId).then((id) => {
      if (!current) return;
      if (id === sourceProjectId) setFailed(key);
      else onOpen(id);
    }).catch(() => { if (current) setFailed(key); });
    return () => { current = false; };
  }, [key, onOpen, sourceProjectId, teamProjectId, workspaceId]);
  return { failed: Boolean(key && failed === key), retry: () => setRevision((value) => value + 1) };
}
