import type { Request, Response } from 'express';
import { isNdscWorkspaceId, NDSC_WORKSPACE_HEADER } from '@open-design/contracts';
import { isLoopbackHostname, isLoopbackPeerAddress, normalizeLocalAuthority } from '../../http/local-daemon-request.js';
import { NdscWorkspaceError } from './credential-client.js';
import type { NdscProjectBinding } from './project-bindings.js';
import type { NdscWorkspaceService } from './selection.js';

export const ndscBrowserCookie = 'od_ndsc_workspace';

export function createNdscProjectAuthority(
  service: NdscWorkspaceService,
  isLocal: (request: Request) => boolean,
  binding: (projectId: string) => NdscProjectBinding | null,
) {
  const previews = new Map<string, { projectId: string; workspaceId: string; token: string; actorId: string; origin: string }>();
  const tools = new Map<string, { projectId: string; token: string }>();
  let checkVersion: ((projectId: string, workspaceId: string) => Promise<void>) | undefined;
  function checkScope(request: Request, workspaceId: string) {
    const mixed = request.get('x-od-workspace-id') ||
      Object.keys(request.headers ?? {}).some((header) => header.startsWith('x-od-workspace-'));
    if (!isLocal(request) || mixed || !isNdscWorkspaceId(workspaceId)) {
      throw new NdscWorkspaceError(403, 'A valid internal workspace scope is required.');
    }
  }

  function browserScope(request: Request) {
    const cookie = request.get('cookie')?.split(';').map((part) => part.trim())
      .filter((part) => part.startsWith(ndscBrowserCookie + '='));
    return service.browserScope(cookie?.length === 1 ? cookie[0]?.slice(ndscBrowserCookie.length + 1) : undefined);
  }

  async function verify(request: Request, workspaceId: string): Promise<NdscProjectBinding> {
    checkScope(request, workspaceId);
    const { session } = await service.verify(workspaceId);
    return { origin: session.origin, workspaceId, creatorId: session.actorId };
  }

  async function check(request: Request, projectId: string, mode?: 'read' | 'write') {
    const owner = binding(projectId);
    const explicit = request.get(NDSC_WORKSPACE_HEADER);
    if (!owner && explicit === undefined) return false;
    const scope = explicit ?? browserScope(request);
    if (!owner || scope !== owner.workspaceId) throw new NdscWorkspaceError(403, 'Project workspace access is unavailable.');
    checkScope(request, scope);
    const session = service.session();
    if (!session) throw new NdscWorkspaceError(401, 'Authorize OpenDesign again.');
    if (session.origin !== owner.origin || session.actorId !== owner.creatorId) {
      throw new NdscWorkspaceError(403, 'Project workspace access is unavailable.');
    }
    const confirmed = await verify(request, scope);
    if (confirmed.origin !== owner.origin || confirmed.creatorId !== owner.creatorId) {
      throw new NdscWorkspaceError(403, 'Project workspace access is unavailable.');
    }
    if (mode === 'write' || (mode === undefined && request.method && !['GET', 'HEAD', 'OPTIONS'].includes(request.method))) {
      await checkVersion?.(projectId, scope);
    }
    return true;
  }

  return {
    binding,
    setVersionGuard(guard: typeof checkVersion) { checkVersion = guard; },
    check,
    verify,
    browserScope,
    forCreate(request: Request) {
      const workspaceId = request.get(NDSC_WORKSPACE_HEADER);
      return workspaceId === undefined ? null : verify(request, workspaceId);
    },
    pinPreview(projectId: string, scope: string) {
      const owner = binding(projectId);
      const session = service.session();
      if (!owner || !session || owner.origin !== session.origin || owner.creatorId !== session.actorId) return;
      if (previews.size >= 2048 && !previews.has(scope)) {
        const oldest = previews.keys().next().value;
        if (oldest) previews.delete(oldest);
      }
      previews.set(scope, { projectId, workspaceId: owner.workspaceId, ...session });
    },
    async checkPreview(request: Request, projectId: string, scope: string) {
      const owner = binding(projectId);
      if (!owner) return false;
      const proof = previews.get(scope);
      const session = service.session();
      const host = normalizeLocalAuthority(request.get('host'));
      if (!proof || proof.projectId !== projectId || proof.workspaceId !== owner.workspaceId ||
          !session || proof.token !== session.token || proof.actorId !== owner.creatorId ||
          proof.origin !== owner.origin || !host || !isLoopbackHostname(host.hostname) ||
          !isLoopbackPeerAddress(request.socket?.remoteAddress)) {
        throw new NdscWorkspaceError(403, 'Project preview access is unavailable.');
      }
      const { session: verified } = await service.verify(owner.workspaceId);
      if (verified.token !== proof.token || verified.actorId !== proof.actorId || verified.origin !== proof.origin) {
        throw new NdscWorkspaceError(403, 'Project preview access is unavailable.');
      }
      return true;
    },
    pinTool(runId: string, projectId: string) {
      const owner = binding(projectId);
      const session = service.session();
      if (owner && session?.origin === owner.origin && session.actorId === owner.creatorId) {
        tools.set(runId, { projectId, token: session.token });
      }
    },
    unpinTool(runId: string) {
      tools.delete(runId);
    },
    async checkTool(runId: string, projectId: string) {
      const owner = binding(projectId);
      const pin = tools.get(runId);
      const session = service.session();
      if (!owner || !pin || pin.projectId !== projectId || !session || pin.token !== session.token ||
          session.origin !== owner.origin || session.actorId !== owner.creatorId) {
        throw new NdscWorkspaceError(403, 'The tool run does not own this internal project.');
      }
      const { session: verified } = await service.verify(owner.workspaceId);
      if (verified.token !== pin.token || tools.get(runId) !== pin) {
        throw new NdscWorkspaceError(403, 'The tool run does not own this internal project.');
      }
      await checkVersion?.(projectId, owner.workspaceId);
    },
    watch(request: Request, response: Response, projectId: string) {
      if (!binding(projectId)) return;
      const issued = service.session();
      let checking = false;
      const timer = setInterval(() => {
        if (!issued || service.session()?.token !== issued.token) {
          response.end();
          return;
        }
        if (checking) return;
        checking = true;
        void check(request, projectId).then((allowed) => {
          if (!allowed) response.end();
        }).catch(() => response.end()).finally(() => { checking = false; });
      }, 30_000);
      timer.unref();
      const stop = () => clearInterval(timer);
      response.once('close', stop);
      response.once('finish', stop);
    },
  };
}

export type NdscProjectAuthority = ReturnType<typeof createNdscProjectAuthority>;
