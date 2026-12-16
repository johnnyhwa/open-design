import type { Express, Request, RequestHandler } from 'express';
import type { NeteaseAccountStatus } from '@open-design/contracts';
import { sendApiError } from '../../http/api-errors.js';
import { validateLocalDaemonRequest } from '../../http/local-daemon-request.js';
import { createNeteaseAccountService } from '../../integrations/netease-account/service.js';
import { allowedBrowserPorts } from '../../origin-validation.js';

export function registerNeteaseAccountRoutes(
  app: Express,
  options: Parameters<typeof createNeteaseAccountService>[0] & { getPort(): number },
) {
  const service = createNeteaseAccountService(options);
  const guard: RequestHandler = (req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    const request = validateLocalDaemonRequest(req);
    const fetchSite = req.get('Sec-Fetch-Site');
    if (!request.ok || (fetchSite && fetchSite !== 'same-origin' && fetchSite !== 'none') ||
        (request.origin && !allowedBrowserPorts(options.getPort()).includes(Number(new URL(request.origin).port)))) {
      return sendApiError(res, 403, 'FORBIDDEN', 'Only the local Open Design app can access this account.');
    }
    if (req.method === 'POST' && (!req.is('application/json') || !isEmptyObject(req.body))) {
      return sendApiError(res, 400, 'BAD_REQUEST', 'An empty JSON object is required.');
    }
    next();
  };
  const reply = (operation: () => NeteaseAccountStatus | Promise<NeteaseAccountStatus>): RequestHandler =>
    async (_req, res) => {
      try {
        res.json(await operation());
      } catch {
        sendApiError(res, 500, 'INTERNAL_ERROR', 'Could not update the local account session.');
      }
    };

  app.get('/api/account/status', guard, reply(service.status));
  app.post('/api/account/login', guard, reply(service.start));
  app.post('/api/account/cancel', guard, reply(service.cancel));
  app.post('/api/account/logout', guard, reply(service.logout));
  return service;
}

function isEmptyObject(value: Request['body']): boolean {
  return typeof value === 'object' && value !== null && !Array.isArray(value) && Object.keys(value).length === 0;
}
