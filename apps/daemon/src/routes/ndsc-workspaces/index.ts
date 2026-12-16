import type { Express, Request, RequestHandler, Response } from 'express';
import { isNdscWorkspaceId, type NdscWorkspaceSelection } from '@open-design/contracts';
import { sendApiError } from '../../http/api-errors.js';
import { validateLocalDaemonRequest } from '../../http/local-daemon-request.js';
import { NdscWorkspaceError } from '../../integrations/ndsc-workspaces/credential-client.js';
import { ndscBrowserCookie } from '../../integrations/ndsc-workspaces/project-authority.js';
import type { NdscWorkspaceService } from '../../integrations/ndsc-workspaces/selection.js';
import { allowedBrowserPorts } from '../../origin-validation.js';

export function isLocalNdscRequest(request: Request, port: number) {
  const local = validateLocalDaemonRequest(request);
  const site = request.get('Sec-Fetch-Site');
  return local.ok && (!site || site === 'same-origin' || site === 'none') &&
    (!local.origin || allowedBrowserPorts(port).includes(Number(new URL(local.origin).port)));
}

export function sendNdscWorkspaceError(response: Response, error: unknown) {
  const failure = error instanceof NdscWorkspaceError ? error : null;
  const status = failure?.status ?? 500;
  const code = status === 401 ? 'UNAUTHORIZED' : status === 403 ? 'FORBIDDEN' : status === 409 ? 'CONFLICT' : 'INTERNAL_ERROR';
  return sendApiError(response, status, code, failure?.message ?? 'Could not update the internal workspace.');
}

function parseSelection(value: unknown): NdscWorkspaceSelection | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const data = value as Record<string, unknown>;
  if (data.kind === 'local' && Object.keys(data).length === 1) return { kind: 'local' };
  if (data.kind === 'ndsc' && Object.keys(data).length === 2 && isNdscWorkspaceId(data.workspaceId)) {
    return { kind: 'ndsc', workspaceId: data.workspaceId };
  }
  return null;
}

export function registerNdscWorkspaceRoutes(app: Express, options: { service: NdscWorkspaceService; getPort(): number }) {
  const guard: RequestHandler = (request, response, next) => {
    response.setHeader('Cache-Control', 'no-store');
    if (!isLocalNdscRequest(request, options.getPort())) {
      return sendApiError(response, 403, 'FORBIDDEN', 'Only the local Open Design app can access internal workspaces.');
    }
    next();
  };
  const handle = (operation: (request: Request, response: Response) => Promise<unknown>): RequestHandler =>
    async (request, response) => {
      try {
        await operation(request, response);
      } catch (error) {
        sendNdscWorkspaceError(response, error);
      }
    };
  const replySelection = (response: Response, selection: NdscWorkspaceSelection) => {
    const proof = options.service.browserProof(selection);
    const settings = { path: '/api', httpOnly: true, sameSite: 'strict' } as const;
    if (proof) response.cookie(ndscBrowserCookie, proof, settings);
    else response.clearCookie(ndscBrowserCookie, settings);
    return response.json(selection);
  };

  app.get('/api/account/workspaces', guard, handle(async (_request, response) => {
    response.json(await options.service.list());
  }));
  app.get('/api/account/workspaces/current', guard, handle(async (_request, response) => {
    replySelection(response, await options.service.current());
  }));
  app.put('/api/account/workspaces/current', guard, handle(async (request, response) => {
    const selection = request.is('application/json') ? parseSelection(request.body) : null;
    if (!selection) return sendApiError(response, 400, 'BAD_REQUEST', 'A valid workspace selection is required.');
    return replySelection(response, await options.service.select(selection));
  }));
}
