import {
  isNdscSnapshotDigest, isNdscSnapshotId, readNdscSnapshotManifest, readNdscSnapshotProject,
  type NdscSnapshotCatalogEntry, type NdscSnapshotManifest, type NdscSnapshotProject, type NdscSnapshotUnshared,
} from '@open-design/contracts';
import type { NdscWorkspaceSession } from '../ndsc-workspaces/credential-client.js';
import { NdscTeamSnapshotError } from './client.js';

export type SnapshotRemoteDetail = {
  teamProjectId: string; state: 'shared' | 'unshared'; versionId: string | null; publisherId: string; generation: number;
  sourceProjectId?: string; publisherName?: string; project?: NdscSnapshotProject | null;
  publishedAt?: number | null; retainedUntil?: number | null;
};
export type SnapshotRemoteVersion = {
  teamProjectId: string; versionId: string; publishedAt: number; manifest: NdscSnapshotManifest;
};
export type SnapshotMirrorClient = Pick<ReturnType<typeof createNdscMirrorClient>, 'detail' | 'version' | 'verifyVersion' | 'blob'>;
const bad = () => new NdscTeamSnapshotError(502, 'SNAPSHOT_INVALID_RESPONSE');

export function createNdscMirrorClient(fetcher = fetch) {
  async function request(session: NdscWorkspaceSession, workspaceId: string, teamProjectId: string | null,
    suffix: string, init: RequestInit = {}) {
    if (!isNdscSnapshotId(workspaceId) || (teamProjectId !== null && !isNdscSnapshotId(teamProjectId))) {
      throw new NdscTeamSnapshotError(400, 'SNAPSHOT_INVALID_SCOPE');
    }
    const resource = teamProjectId === null ? '' : '/' + teamProjectId;
    const url = new URL(`/api/app-authorization/open-design/workspaces/${workspaceId}/team-projects${resource}${suffix}`, session.origin);
    const headers = new Headers(init.headers);
    headers.set('Authorization', 'Bearer ' + session.token);
    headers.set('Cache-Control', 'no-store');
    let response: Response;
    try {
      response = await fetcher(url, { ...init, headers, redirect: 'error',
        signal: AbortSignal.timeout(suffix.includes('/blobs/') ? 300_000 : 30_000) });
    } catch { throw new NdscTeamSnapshotError(503, 'SNAPSHOT_SERVICE_UNAVAILABLE'); }
    if (!response.ok) {
      const payload = await response.json().catch(() => null) as { error?: { code?: unknown } } | null;
      const code = payload?.error?.code;
      throw new NdscTeamSnapshotError(response.status, typeof code === 'string' && /^[A-Z0-9_]{1,64}$/u.test(code)
        ? code : 'SNAPSHOT_REQUEST_REJECTED');
    }
    return response;
  }
  const versionPath = (versionId: string) => {
    if (!isNdscSnapshotId(versionId)) throw new NdscTeamSnapshotError(400, 'SNAPSHOT_INVALID_SCOPE');
    return '/versions/' + versionId;
  };
  return {
    async list(session: NdscWorkspaceSession, workspaceId: string): Promise<NdscSnapshotCatalogEntry[]> {
      const response = await request(session, workspaceId, null, '');
      const payload = await response.json().catch(() => null) as { schema?: unknown; projects?: unknown } | null;
      if (payload?.schema !== 1 || !Array.isArray(payload.projects)) throw bad();
      const seen = new Set<string>();
      return payload.projects.map((item) => {
        const project = readNdscSnapshotProject(item?.project);
        if (!project || !isNdscSnapshotId(item.teamProjectId) || !isNdscSnapshotId(item.versionId) ||
            seen.has(item.teamProjectId) || typeof item.publisherId !== 'string' || !item.publisherId ||
            !Number.isSafeInteger(item.generation) || item.generation < 0 ||
            !Number.isSafeInteger(item.publishedAt) || item.publishedAt < 0 ||
            (item.sourceProjectId !== undefined && (item.publisherId !== session.actorId || !isNdscSnapshotId(item.sourceProjectId)))) throw bad();
        seen.add(item.teamProjectId);
        return { teamProjectId: item.teamProjectId, versionId: item.versionId, publisherId: item.publisherId,
          ...(typeof item.publisherName === 'string' ? { publisherName: item.publisherName } : {}),
          ...(item.sourceProjectId ? { sourceProjectId: item.sourceProjectId } : {}),
          generation: item.generation, publishedAt: item.publishedAt, project };
      });
    },
    async detail(session: NdscWorkspaceSession, workspaceId: string, teamProjectId: string): Promise<SnapshotRemoteDetail> {
      const response = await request(session, workspaceId, teamProjectId, '');
      const info = await response.json().catch(() => null) as Partial<SnapshotRemoteDetail> | null;
      if (info?.teamProjectId !== teamProjectId || (info.state !== 'shared' && info.state !== 'unshared') ||
          (info.versionId !== null && !isNdscSnapshotId(info.versionId)) || (info.state === 'shared' && info.versionId === null) ||
          typeof info.publisherId !== 'string' || !info.publisherId ||
          typeof info.generation !== 'number' || !Number.isSafeInteger(info.generation) || info.generation < 0) throw bad();
      const project = info.project === null || info.project === undefined ? null : readNdscSnapshotProject(info.project);
      const publishedAt = info.publishedAt === null || info.publishedAt === undefined ? null : info.publishedAt;
      const retainedUntil = info.retainedUntil ?? null;
      if ((info.sourceProjectId !== undefined && (info.publisherId !== session.actorId || !isNdscSnapshotId(info.sourceProjectId))) ||
          (info.project != null && project === null) ||
          (publishedAt !== null && (!Number.isSafeInteger(publishedAt) || publishedAt < 0)) ||
          (retainedUntil !== null && (!Number.isSafeInteger(retainedUntil) || retainedUntil < 0))) throw bad();
      return { teamProjectId, state: info.state, versionId: info.versionId, publisherId: info.publisherId, generation: info.generation,
        project, publishedAt, retainedUntil, ...(info.sourceProjectId ? { sourceProjectId: info.sourceProjectId } : {}),
        ...(typeof info.publisherName === 'string' ? { publisherName: info.publisherName } : {}) };
    },
    async unshare(session: NdscWorkspaceSession, workspaceId: string, teamProjectId: string, expectedGeneration: number): Promise<NdscSnapshotUnshared> {
      const response = await request(session, workspaceId, teamProjectId, '', { method: 'PATCH',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'unshare', expectedGeneration }) });
      const data = await response.json().catch(() => null) as Partial<NdscSnapshotUnshared> | null;
      if (data?.generation !== expectedGeneration + 1 || (data.versionId !== null && !isNdscSnapshotId(data.versionId))) throw bad();
      return { teamProjectId, generation: data.generation, versionId: data.versionId };
    },
    async tombstone(session: NdscWorkspaceSession, workspaceId: string, teamProjectId: string) {
      const response = await request(session, workspaceId, teamProjectId, '', { method: 'DELETE' });
      const data = await response.json().catch(() => null) as { generation?: unknown } | null;
      if (typeof data?.generation !== 'number' || !Number.isSafeInteger(data.generation) || data.generation < 0) throw bad();
      return { generation: data.generation };
    },
    async version(session: NdscWorkspaceSession, workspaceId: string, teamProjectId: string, versionId: string): Promise<SnapshotRemoteVersion> {
      const response = await request(session, workspaceId, teamProjectId, versionPath(versionId));
      const info = await response.json().catch(() => null) as Partial<SnapshotRemoteVersion> | null;
      const manifest = readNdscSnapshotManifest(info?.manifest);
      if (!manifest || info?.teamProjectId !== teamProjectId || info.versionId !== versionId || typeof info.publishedAt !== 'number' ||
          !Number.isSafeInteger(info.publishedAt) || info.publishedAt < 0) throw bad();
      return { teamProjectId, versionId, publishedAt: info.publishedAt, manifest };
    },
    async verifyVersion(session: NdscWorkspaceSession, workspaceId: string, teamProjectId: string, versionId: string) {
      const response = await request(session, workspaceId, teamProjectId, versionPath(versionId), { method: 'HEAD' });
      await response.body?.cancel();
    },
    async blob(session: NdscWorkspaceSession, workspaceId: string, teamProjectId: string, versionId: string, sha256: string) {
      if (!isNdscSnapshotDigest(sha256)) throw new NdscTeamSnapshotError(400, 'SNAPSHOT_INVALID_SCOPE');
      return request(session, workspaceId, teamProjectId, `${versionPath(versionId)}/blobs/${sha256}`);
    },
    commentRequest(session: NdscWorkspaceSession, workspaceId: string, teamProjectId: string, versionId: string, body?: object) {
      if (!isNdscSnapshotId(versionId)) throw new NdscTeamSnapshotError(400, 'SNAPSHOT_INVALID_SCOPE');
      return request(session, workspaceId, teamProjectId, '/comments?versionId=' + versionId,
        body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {});
    },
  };
}
