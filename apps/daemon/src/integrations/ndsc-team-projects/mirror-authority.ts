import { randomBytes } from 'node:crypto';
import type { Request } from 'express';
import { NDSC_WORKSPACE_HEADER } from '@open-design/contracts';
import { isLoopbackHostname, isLoopbackPeerAddress, normalizeLocalAuthority } from '../../http/local-daemon-request.js';
import { NdscTeamSnapshotError } from './client.js';
import type { createNdscSnapshotMirrors } from './mirror.js';

const ttl = 5 * 60 * 1000;
const denied = () => new NdscTeamSnapshotError(403, 'SNAPSHOT_ACCESS_DENIED');
type Mirrors = Pick<ReturnType<typeof createNdscSnapshotMirrors>, 'authorize' | 'view' | 'sessionFor'>;
type Authorized = Awaited<ReturnType<Mirrors['authorize']>>;
type Pin = { id: string; workspaceId: string; directoryId: string; token: string; expiresAt: number };

export function createNdscMirrorAuthority(mirrors: Mirrors, options: {
  isLocal: (request: Request) => boolean;
  browserScope: (request: Request) => string | null;
  now?: () => number;
}) {
  const pins = new Map<string, Pin>();
  const now = options.now ?? Date.now;
  function rejectMixed(request: Request) {
    if (Object.keys(request.headers ?? {}).some((key) => key.startsWith('x-od-workspace-')) ||
        request.query?.workspaceId !== undefined || request.query?.workspaceMemberId !== undefined) throw denied();
  }
  function workspace(request: Request) {
    rejectMixed(request);
    if (!options.isLocal(request)) throw denied();
    const scope = request.get(NDSC_WORKSPACE_HEADER) ?? options.browserScope(request);
    if (!scope) throw denied();
    return scope;
  }
  function mint(authorized: Authorized) {
    if (pins.size >= 2048) {
      const oldest = pins.keys().next().value;
      if (oldest) pins.delete(oldest);
    }
    const token = randomBytes(24).toString('base64url');
    const expiresAt = now() + ttl;
    const { id, workspaceId, directoryId } = authorized.entry;
    pins.set(token, { id, workspaceId, directoryId, token: authorized.session.token, expiresAt });
    return { token, expiresAt };
  }
  async function preview(request: Request, id: string, token: string) {
    rejectMixed(request);
    const host = normalizeLocalAuthority(request.get('host'));
    if (!host || !isLoopbackHostname(host.hostname) || !isLoopbackPeerAddress(request.socket?.remoteAddress)) throw denied();
    const pin = pins.get(token);
    if (!pin || pin.id !== id || pin.expiresAt <= now()) {
      if (pin && pin.expiresAt <= now()) pins.delete(token);
      throw denied();
    }
    const authorized = await mirrors.authorize(id, pin.workspaceId).catch((error) => {
      if (error instanceof NdscTeamSnapshotError && [401, 403, 404].includes(error.status)) pins.delete(token);
      throw error;
    });
    if (authorized.entry.directoryId !== pin.directoryId || authorized.session.token !== pin.token || pins.get(token) !== pin) {
      pins.delete(token);
      throw denied();
    }
    return authorized;
  }
  async function renew(request: Request, id: string, token: string) {
    if (request.get('x-od-preview-scope-renewal') !== '1') throw denied();
    const scope = workspace(request);
    const authorized = await preview(request, id, token);
    if (authorized.entry.workspaceId !== scope) throw denied();
    const pin = pins.get(token);
    if (!pin) throw denied();
    pin.expiresAt = now() + ttl;
    return { expiresAt: pin.expiresAt };
  }
  return {
    read: (request: Request, id: string) => mirrors.authorize(id, workspace(request)),
    history: (request: Request, id: string) => mirrors.view(id, workspace(request)),
    preview, mint, renew,
  };
}
