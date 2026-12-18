import {
  isNdscSnapshotId, NDSC_SNAPSHOT_COVER_ORIGIN_HEADER, NDSC_WORKSPACE_HEADER, readNdscSnapshotProject,
  type NdscSnapshotCatalogEntry, type NdscSnapshotCover, type NdscSnapshotDownload, type NdscSnapshotLocalSyncOptions,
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
      ...(row.localCopyStale === true ? { localCopyStale: true } : {}),
      ...(typeof row.publisherName === 'string' ? { publisherName: row.publisherName } : {}) };
  });
}
export async function readNdscTeamProjectCover(workspaceId: string, teamProjectId: string, versionId: string,
  signal: AbortSignal): Promise<NdscSnapshotCover | null> {
  const payload = await request(route(workspaceId, teamProjectId) + '/cover?versionId=' + encodeURIComponent(versionId),
    workspaceId, { signal, headers: { [NDSC_SNAPSHOT_COVER_ORIGIN_HEADER]: window.location.origin } }) as
    { cover?: Partial<NdscSnapshotCover> | null } | null;
  if (payload?.cover === null) return null;
  const { kind, url } = payload?.cover ?? {};
  const prefix = `/api/projects/ndsc-cover-${teamProjectId}/preview/`;
  if ((kind !== 'html' && kind !== 'image' && kind !== 'video') || typeof url !== 'string' ||
      !url.startsWith(prefix) || !/^[A-Za-z0-9_-]{32}\/[^?#\\\s]+$/u.test(url.slice(prefix.length))) {
    throw new NdscTeamProjectRequestError(502);
  }
  return { kind, url };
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
export async function downloadNdscTeamProject(workspaceId: string, teamProjectId: string, sourceProjectId: string) {
  return installNdscTeamProject('download', workspaceId, teamProjectId, sourceProjectId);
}
export async function syncNdscTeamProjectToLocal(workspaceId: string, teamProjectId: string, sourceProjectId: string,
  options?: NdscSnapshotLocalSyncOptions) {
  return installNdscTeamProject('sync-local', workspaceId, teamProjectId, sourceProjectId, options);
}
async function installNdscTeamProject(action: 'download' | 'sync-local', workspaceId: string, teamProjectId: string, sourceProjectId: string,
  options?: NdscSnapshotLocalSyncOptions) {
  const payload = await request(route(workspaceId, teamProjectId) + '/' + action, workspaceId, { method: 'POST',
    ...(options ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(options) } : {}),
  }) as
    Partial<NdscSnapshotDownload> | null;
  if (payload?.id !== sourceProjectId || payload.snapshot?.teamProjectId !== teamProjectId ||
      !isNdscSnapshotId(payload.snapshot.versionId)) throw new NdscTeamProjectRequestError(502);
  return payload as NdscSnapshotDownload;
}
export async function readNdscTeamPublishStatus(workspaceId: string, sourceProjectId: string, signal?: AbortSignal) {
  const payload = await request(collection(workspaceId) + '/source/' + encodeURIComponent(sourceProjectId), workspaceId,
    signal ? { signal } : {}) as { publication?: { state?: unknown; errorCode?: unknown; head?: { publishedAt?: unknown } } | null } | null;
  const publication = payload?.publication;
  if (!publication || typeof publication.state !== 'string') return null;
  return { state: publication.state,
    errorCode: typeof publication.errorCode === 'string' ? publication.errorCode : null,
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
