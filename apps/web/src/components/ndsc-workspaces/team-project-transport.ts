import {
  isNdscSnapshotId, NDSC_WORKSPACE_HEADER, readNdscSnapshotProject,
  type NdscSnapshotCatalogEntry,
} from '@open-design/contracts';
import type { Project } from '../../types';

export type NdscTeamMirror = {
  id: string; workspaceId: string; teamProjectId: string; versionId: string; latestVersionId: string | null;
  generation: number; publisherId: string; publisherName?: string; readOnly: true;
};

export class NdscTeamProjectRequestError extends Error {
  constructor(readonly status: number, readonly reason?: string) {
    super(reason || 'Team snapshot request failed');
  }
}
export function isNdscTeamMirrorId(id: unknown): id is string {
  return typeof id === 'string' && id.startsWith('ndsc-mirror-') && isNdscSnapshotId(id.slice('ndsc-mirror-'.length));
}
export function ndscTeamProjectCardId(teamProjectId: string) { return 'ndsc-team-' + teamProjectId; }
export function isNdscTeamProjectCardId(value: string) {
  return value.startsWith('ndsc-team-') && isNdscSnapshotId(value.slice('ndsc-team-'.length));
}

async function request(path: string, workspaceId: string, options?: RequestInit): Promise<unknown> {
  const response = await fetch(path, { ...options, cache: 'no-store',
    headers: { ...options?.headers, [NDSC_WORKSPACE_HEADER]: workspaceId } });
  if (!response.ok) {
    const value = await response.json().catch(() => null) as { error?: { details?: { reason?: unknown }; code?: unknown } } | null;
    const reason = value?.error?.details?.reason ?? value?.error?.code;
    throw new NdscTeamProjectRequestError(response.status, typeof reason === 'string' ? reason : undefined);
  }
  return response.json();
}
const collection = (workspaceId: string) => `/api/account/workspaces/${encodeURIComponent(workspaceId)}/team-projects`;
const route = (workspaceId: string, teamProjectId: string) => collection(workspaceId) + '/' + encodeURIComponent(teamProjectId);

export async function listNdscTeamProjects(workspaceId: string, signal?: AbortSignal): Promise<NdscSnapshotCatalogEntry[]> {
  const body = await request(collection(workspaceId), workspaceId, signal ? { signal } : {}) as
    { schema?: unknown; projects?: unknown } | null;
  if (body?.schema !== 1 || !Array.isArray(body.projects)) throw new NdscTeamProjectRequestError(502);
  return body.projects.map((row) => {
    const project = readNdscSnapshotProject(row?.project);
    if (!project || !isNdscSnapshotId(row.teamProjectId) || !isNdscSnapshotId(row.versionId) ||
        typeof row.publisherId !== 'string' || !Number.isSafeInteger(row.generation) || !Number.isSafeInteger(row.publishedAt)) {
      throw new NdscTeamProjectRequestError(502);
    }
    return { teamProjectId: row.teamProjectId, versionId: row.versionId, publisherId: row.publisherId,
      generation: row.generation, publishedAt: row.publishedAt, project,
      ...(isNdscSnapshotId(row.sourceProjectId) ? { sourceProjectId: row.sourceProjectId } : {}),
      ...(typeof row.publisherName === 'string' ? { publisherName: row.publisherName } : {}) };
  });
}
export function publishNdscTeamProject(workspaceId: string, sourceProjectId: string) {
  return request(collection(workspaceId), workspaceId, { method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sourceProjectId, confirm: true }) });
}
export function unshareNdscTeamProject(workspaceId: string, teamProjectId: string) {
  return request(route(workspaceId, teamProjectId) + '/unshare', workspaceId, { method: 'POST' });
}
export function syncNdscTeamProject(workspaceId: string, teamProjectId: string) {
  return request(route(workspaceId, teamProjectId) + '/sync', workspaceId, { method: 'POST' });
}
export async function readNdscTeamPublishStatus(workspaceId: string, sourceProjectId: string, signal?: AbortSignal) {
  const payload = await request(collection(workspaceId) + '/source/' + encodeURIComponent(sourceProjectId), workspaceId,
    signal ? { signal } : {}) as { publication?: { state?: unknown; head?: { publishedAt?: unknown } } | null } | null;
  const publication = payload?.publication;
  if (!publication || typeof publication.state !== 'string') return null;
  return { state: publication.state,
    publishedAt: typeof publication.head?.publishedAt === 'number' ? publication.head.publishedAt : null };
}
export async function openNdscTeamProject(workspaceId: string, teamProjectId: string) {
  const response = await request(route(workspaceId, teamProjectId) + '/open', workspaceId, { method: 'POST' }) as
    { id?: unknown; snapshot?: { workspaceId?: unknown; teamProjectId?: unknown; readOnly?: unknown } } | null;
  const snapshot = response?.snapshot;
  const id = response?.id;
  if (snapshot?.workspaceId !== workspaceId || snapshot.teamProjectId !== teamProjectId ||
      !(snapshot.readOnly === true ? isNdscTeamMirrorId(id) : snapshot.readOnly === false && isNdscSnapshotId(id)) ||
      typeof id !== 'string') throw new NdscTeamProjectRequestError(502);
  return id;
}
export async function readNdscTeamMirror(projectId: string, workspaceId: string, signal?: AbortSignal) {
  const response = await request('/api/projects/' + encodeURIComponent(projectId), workspaceId, signal ? { signal } : {}) as
    { project?: Project; ndscSnapshot?: NdscTeamMirror } | null;
  const snapshot = response?.ndscSnapshot;
  if (response?.project?.id !== projectId || snapshot?.id !== projectId || snapshot.workspaceId !== workspaceId ||
      snapshot.readOnly !== true || !isNdscSnapshotId(snapshot.versionId) || !isNdscSnapshotId(snapshot.teamProjectId)) {
    throw new NdscTeamProjectRequestError(502);
  }
  return { project: response.project, snapshot };
}
