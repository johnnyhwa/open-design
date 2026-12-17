import { NDSC_WORKSPACE_HEADER } from '@open-design/contracts';

type Visibility = 'personal' | 'team';
type VisibilityChange = { projectId: string; workspaceId: string; visibility: Visibility };
const visibilityChanged = 'od-ndsc-project-visibility-changed';

export function subscribeNdscProjectVisibility(listener: (change: VisibilityChange) => void) {
  const handle = (event: Event) => listener((event as CustomEvent<VisibilityChange>).detail);
  window.addEventListener(visibilityChanged, handle);
  return () => window.removeEventListener(visibilityChanged, handle);
}

export function ndscShareHeaders(workspaceId: string): Record<string, string> {
  return { [NDSC_WORKSPACE_HEADER]: workspaceId };
}

async function requestNdscProjectVisibility(
  projectId: string, workspaceId: string, visibility?: Visibility, signal?: AbortSignal,
): Promise<{ visibility: Visibility; editable: boolean }> {
  const headers = ndscShareHeaders(workspaceId);
  const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/ndsc-share-visibility`, {
    cache: 'no-store',
    ...(signal ? { signal } : {}),
    ...(visibility ? {
      method: 'PUT', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ visibility }),
    } : { headers }),
  });
  if (!response.ok) throw new Error('Internal project visibility is unavailable');
  const data = await response.json() as { visibility?: unknown; editable?: unknown };
  if (data.visibility !== 'personal' && data.visibility !== 'team') throw new Error('Invalid internal project visibility');
  return { visibility: data.visibility, editable: data.editable === true };
}

export function readNdscProjectVisibility(projectId: string, workspaceId: string, signal?: AbortSignal) {
  return requestNdscProjectVisibility(projectId, workspaceId, undefined, signal);
}

export async function ndscProjectVisibility(projectId: string, workspaceId: string, visibility?: Visibility, signal?: AbortSignal) {
  const data = await requestNdscProjectVisibility(projectId, workspaceId, visibility, signal);
  if (visibility && typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent<VisibilityChange>(visibilityChanged, {
      detail: { projectId, workspaceId, visibility: data.visibility },
    }));
  }
  return data.visibility;
}
