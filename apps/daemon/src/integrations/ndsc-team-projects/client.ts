import { createReadStream } from 'node:fs';
import {
  isNdscSnapshotDigest, isNdscSnapshotId, ndscSnapshotBlobs, readNdscSnapshotReceipt,
  type NdscSnapshotBlob, type NdscSnapshotIntent, type NdscSnapshotReceipt,
} from '@open-design/contracts';
import type { NdscWorkspaceSession } from '../ndsc-workspaces/credential-client.js';

export class NdscTeamSnapshotError extends Error {
  constructor(readonly status: number, readonly code: string) { super(code); }
}

type Started = { teamProjectId: string; missing: NdscSnapshotBlob[]; receipt: NdscSnapshotReceipt | null };
export type NdscSnapshotUploadClient = ReturnType<typeof createNdscSnapshotClient>;
const badResponse = () => new NdscTeamSnapshotError(502, 'SNAPSHOT_INVALID_RESPONSE');

export function createNdscSnapshotClient(fetcher = fetch) {
  async function request(session: NdscWorkspaceSession, workspaceId: string, path: string, init: RequestInit, signal?: AbortSignal) {
    if (!isNdscSnapshotId(workspaceId)) throw new NdscTeamSnapshotError(403, 'SNAPSHOT_SCOPE_CHANGED');
    const base = `/api/app-authorization/open-design/workspaces/${workspaceId}/team-projects`;
    const headers = new Headers(init.headers);
    headers.set('Authorization', 'Bearer ' + session.token);
    headers.set('Cache-Control', 'no-store');
    let response: Response;
    try {
      const timeout = AbortSignal.timeout(init.method === 'PUT' ? 300_000 : 30_000);
      response = await fetcher(new URL(base + path, session.origin), { ...init, headers, redirect: 'error',
        signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
    } catch {
      throw new NdscTeamSnapshotError(503, 'SNAPSHOT_SERVICE_UNAVAILABLE');
    }
    if (!response.ok) {
      const payload = await response.json().catch(() => null) as { error?: { code?: unknown } } | null;
      const code = payload?.error?.code;
      throw new NdscTeamSnapshotError(response.status, typeof code === 'string' && /^[A-Z0-9_]{1,64}$/u.test(code)
        ? code : 'SNAPSHOT_REQUEST_REJECTED');
    }
    return response;
  }

  return {
    async begin(session: NdscWorkspaceSession, workspaceId: string, intent: NdscSnapshotIntent, signal?: AbortSignal): Promise<Started> {
      const response = await request(session, workspaceId, '/uploads', { method: 'POST',
        headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(intent) }, signal);
      const result = await response.json().catch(() => null) as {
        teamProjectId?: unknown; missing?: unknown; receipt?: unknown;
      } | null;
      if (!isNdscSnapshotId(result?.teamProjectId) || !Array.isArray(result.missing)) throw badResponse();
      const allowed = new Map(ndscSnapshotBlobs(intent.manifest).map(({ sha256, bytes }) => [sha256, bytes]));
      const missing: NdscSnapshotBlob[] = [];
      for (const descriptor of result.missing) {
        if (typeof descriptor?.sha256 !== 'string' || !allowed.has(descriptor.sha256)
            || descriptor.bytes !== allowed.get(descriptor.sha256)) throw badResponse();
        allowed.delete(descriptor.sha256);
        missing.push({ sha256: descriptor.sha256, bytes: descriptor.bytes });
      }
      const receipt = result.receipt === null ? null : readNdscSnapshotReceipt(result.receipt);
      if (result.receipt !== null && (!receipt || receipt.teamProjectId !== result.teamProjectId || missing.length > 0)) throw badResponse();
      return { teamProjectId: result.teamProjectId, missing, receipt };
    },
    async upload(session: NdscWorkspaceSession, workspaceId: string, operationId: string,
      descriptor: NdscSnapshotBlob, file: string, signal?: AbortSignal) {
      if (!isNdscSnapshotId(operationId) || !isNdscSnapshotDigest(descriptor.sha256)) throw badResponse();
      const stream = createReadStream(file);
      try {
        const init = { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream', 'Content-Length': String(descriptor.bytes) },
          body: stream, duplex: 'half' } as const;
        const response = await request(session, workspaceId, `/uploads/${operationId}/blobs/${descriptor.sha256}`, init, signal);
        await response.body?.cancel();
      } finally { stream.destroy(); }
    },
    async commit(session: NdscWorkspaceSession, workspaceId: string, operationId: string, signal?: AbortSignal) {
      if (!isNdscSnapshotId(operationId)) throw badResponse();
      const response = await request(session, workspaceId, `/uploads/${operationId}/commit`, { method: 'POST' }, signal);
      const receipt = readNdscSnapshotReceipt(await response.json().catch(() => null));
      if (!receipt) throw badResponse();
      return receipt;
    },
  };
}
