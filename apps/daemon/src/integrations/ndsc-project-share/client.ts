import { readNdscShareState, type NdscShareManifest, type NdscSharePublishIntent, type NdscShareSource, type NdscShareStopIntent } from '@open-design/contracts';
import type { NdscWorkspaceSession } from '../ndsc-workspaces/credential-client.js';

export class NdscShareError extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

export type NdscSharePayload = { manifest: NdscShareManifest; files: Buffer[] };

export function createNdscShareClient(fetcher = fetch) {
  function endpoint(session: NdscWorkspaceSession, workspaceId: string): URL {
    return new URL('/api/app-authorization/open-design/workspaces/' + encodeURIComponent(workspaceId) + '/shares', session.origin);
  }
  async function request(session: NdscWorkspaceSession, url: URL, init: RequestInit = {}) {
    let response: Response;
    try {
      response = await fetcher(url, { ...init, redirect: 'error',
        signal: init.signal ?? AbortSignal.timeout(45_000),
        headers: { ...init.headers, authorization: 'Bearer ' + session.token, 'cache-control': 'no-store' },
      });
    } catch { throw new NdscShareError(503, 'SHARE_STATE_UNAVAILABLE', 'The NDSC share service is unavailable.'); }
    if (!response.ok) {
      const payload = await response.json().catch(() => null) as { error?: { code?: unknown } } | null;
      const code = typeof payload?.error?.code === 'string' && /^[A-Z0-9_]{1,60}$/u.test(payload.error.code)
        ? payload.error.code : 'SHARE_STATE_UNAVAILABLE';
      throw new NdscShareError(response.status, code, 'The NDSC share request was not accepted.');
    }
    return response;
  }
  async function getState(session: NdscWorkspaceSession, url: URL, init?: RequestInit) {
    const response = await request(session, url, init);
    const state = readNdscShareState(await response.json().catch(() => null), session.origin);
    if (!state) throw new NdscShareError(502, 'SHARE_STATE_UNAVAILABLE', 'The NDSC share service returned an invalid state.');
    return state;
  }
  return {
    async visibility(session: NdscWorkspaceSession, workspaceId: string, projectId: string, visibility?: 'personal' | 'team') {
      const url = new URL('/api/app-authorization/open-design/workspaces/' + encodeURIComponent(workspaceId)
        + '/projects/' + encodeURIComponent(projectId) + '/visibility', session.origin);
      const response = await request(session, url, visibility === undefined ? undefined : {
        method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ visibility }),
      });
      const result = await response.json() as { visibility?: unknown; editable?: unknown };
      if (result.visibility !== 'personal' && result.visibility !== 'team') {
        throw new NdscShareError(502, 'SHARE_STATE_UNAVAILABLE', 'The NDSC share service returned an invalid visibility.');
      }
      return { visibility: result.visibility, editable: result.editable === true };
    },
    read(session: NdscWorkspaceSession, workspaceId: string, source: NdscShareSource) {
      const url = endpoint(session, workspaceId);
      url.search = new URLSearchParams({ projectId: source.projectId, sourcePath: source.sourcePath }).toString();
      return getState(session, url);
    },
    publish(session: NdscWorkspaceSession, workspaceId: string, intent: NdscSharePublishIntent, payload: NdscSharePayload | null) {
      const body = new FormData();
      body.set('intent', JSON.stringify(intent));
      if (payload) {
        body.set('manifest', JSON.stringify(payload.manifest));
        for (const file of payload.files) body.append('asset', new Blob([Uint8Array.from(file)]), 'asset');
      }
      return getState(session, endpoint(session, workspaceId), { method: 'POST', body });
    },
    stop(session: NdscWorkspaceSession, workspaceId: string, intent: NdscShareStopIntent) {
      return getState(session, endpoint(session, workspaceId), {
        method: 'DELETE', headers: { 'content-type': 'application/json' }, body: JSON.stringify(intent),
      });
    },
    collaboration(session: NdscWorkspaceSession, workspaceId: string, shareId: string, kind: 'comments' | 'events',
      after?: number, init?: RequestInit) {
      const url = endpoint(session, workspaceId);
      url.pathname += '/' + encodeURIComponent(shareId) + '/' + kind;
      if (after !== undefined) url.searchParams.set('after', String(after));
      return request(session, url, init);
    },
  };
}
