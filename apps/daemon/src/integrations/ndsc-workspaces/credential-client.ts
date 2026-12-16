import { isNdscWorkspaceId, type NdscWorkspace } from '@open-design/contracts';

export interface NdscDeviceCredential {
  token: string;
  expiresAt: number;
}

export interface NdscWorkspaceSession {
  origin: string;
  actorId: string;
  token: string;
}

export class NdscWorkspaceError extends Error {
  constructor(readonly status: 401 | 403 | 409 | 503, message: string) {
    super(message);
  }
}

const base = '/api/app-authorization/open-design';

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseNdscDeviceCredential(value: unknown, now: number): NdscDeviceCredential | null {
  if (!isObject(value) || typeof value.token !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(value.token) ||
      typeof value.expiresAt !== 'number' || !Number.isSafeInteger(value.expiresAt) || value.expiresAt <= now) return null;
  return { token: value.token, expiresAt: Math.min(value.expiresAt, now + 28_800_000) };
}

function parseWorkspace(value: unknown): NdscWorkspace {
  if (!isObject(value) || !isNdscWorkspaceId(value.id) || typeof value.name !== 'string' ||
      !value.name.trim() || value.name.length > 80 || (value.role !== 'admin' && value.role !== 'member')) {
    throw new Error('Invalid NDSC workspace');
  }
  return { id: value.id, name: value.name, role: value.role };
}

async function readJson(response: Response): Promise<unknown> {
  const reader = response.body?.getReader();
  if (!reader) throw new Error('Missing NDSC workspace response');
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > 32_768) throw new Error('NDSC workspace response too large');
      chunks.push(chunk.value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } finally {
    void reader.cancel().catch(() => {});
  }
}

export function createNdscWorkspaceClient(request: typeof fetch = fetch) {
  async function call<Result>(
    session: NdscWorkspaceSession, route: string, method: 'GET' | 'DELETE', decode: (response: Response) => Promise<Result>,
  ): Promise<Result> {
    try {
      const response = await request(session.origin + base + route, {
        method, redirect: 'error', signal: AbortSignal.timeout(8_000),
        headers: { Authorization: 'Bearer ' + session.token, 'Cache-Control': 'no-store' },
      });
      if (!response.ok) {
        void response.body?.cancel().catch(() => {});
        if (response.status === 401) throw new NdscWorkspaceError(401, 'Authorize OpenDesign again.');
        if (response.status === 403 || response.status === 404) throw new NdscWorkspaceError(403, 'Workspace access is unavailable.');
        throw new Error('NDSC workspace service request failed');
      }
      return await decode(response);
    } catch (error) {
      if (error instanceof NdscWorkspaceError) throw error;
      throw new NdscWorkspaceError(503, 'Could not verify access with NDSC. Try again.');
    }
  }

  return {
    async list(session: NdscWorkspaceSession): Promise<NdscWorkspace[]> {
      const entries = new Map<string, NdscWorkspace>();
      const seen = new Set<string>();
      let cursor: string | null = null;
      for (let count = 0; count < 100; count++) {
        const route: string = '/workspaces' + (cursor ? '?' + new URLSearchParams({ cursor }) : '');
        const page = await call(session, route, 'GET', async (response) => {
          const payload = await readJson(response);
          if (!isObject(payload) || !Array.isArray(payload.items) || payload.items.length > 25 ||
              (payload.nextCursor !== null && !isNdscWorkspaceId(payload.nextCursor))) {
            throw new Error('Invalid NDSC workspace directory');
          }
          return { items: payload.items.map(parseWorkspace), nextCursor: payload.nextCursor };
        });
        for (const item of page.items) entries.set(item.id, item);
        cursor = page.nextCursor;
        if (!cursor) return Array.from(entries.values());
        if (seen.has(cursor)) break;
        seen.add(cursor);
      }
      throw new NdscWorkspaceError(503, 'Could not read the NDSC workspace directory.');
    },
    get(session: NdscWorkspaceSession, workspaceId: string) {
      if (!isNdscWorkspaceId(workspaceId)) throw new NdscWorkspaceError(403, 'Workspace access is unavailable.');
      return call(session, '/workspaces/' + workspaceId, 'GET', async (response) => {
        const workspace = parseWorkspace(await readJson(response));
        if (workspace.id !== workspaceId) throw new Error('NDSC returned a different workspace');
        return workspace;
      });
    },
    revoke(session: NdscWorkspaceSession) {
      return call(session, '/session', 'DELETE', async (response) => { void response.body?.cancel().catch(() => {}); });
    },
  };
}
