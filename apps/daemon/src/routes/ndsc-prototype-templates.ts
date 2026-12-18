import type { Express, Request, Response } from 'express';
import { isNdscPrototypeTemplateId, NDSC_PROTOTYPE_TEMPLATES_API } from '@open-design/contracts';
import { sendApiError } from '../http/api-errors.js';
import { requireLocalDaemonRequest } from '../http/local-daemon-request.js';
import { NdscPrototypeTemplateError, type NdscPrototypeTemplateClient } from '../integrations/ndsc-prototype-templates/client.js';

function listQuery(req: Request): URLSearchParams | null {
  const params = new URL(req.originalUrl, 'http://localhost').searchParams;
  const tags = params.getAll('tagIds').map((tag) => tag.trim());
  if (tags.length > 50 || tags.some((tag) => !tag || tag.length > 128)) return null;
  const query = new URLSearchParams();
  for (const [key, value] of params) {
    if (key === 'tagIds') continue;
    if (query.has(key)) return null;
    switch (key) {
      case 'q': if (value.length > 200) return null; break;
      case 'sort': if (value !== 'latest' && value !== 'downloads') return null; break;
      case 'cursor': if (!value || value.length > 1024) return null; break;
      case 'limit': if (!/^(?:[1-9]\d?|100)$/.test(value)) return null; break;
      default: return null;
    }
    query.set(key, value);
  }
  for (const tag of [...new Set(tags)].sort()) query.append('tagIds', tag);
  return query;
}

export function registerNdscPrototypeTemplateRoutes(app: Express, { client }: { client: NdscPrototypeTemplateClient | null }): void {
  function read(handler: (req: Request, res: Response, client: NdscPrototypeTemplateClient) => Promise<unknown>) {
    return async (req: Request, res: Response) => {
      res.setHeader('Cache-Control', 'no-store');
      if (!client) return sendApiError(res, 503, 'UPSTREAM_UNAVAILABLE', 'The NDSC template service is not configured.');
      try {
        await handler(req, res, client);
      } catch (error) {
        if (error instanceof NdscPrototypeTemplateError) {
          const code = error.status === 404 ? 'NOT_FOUND' : error.status === 422 ? 'VALIDATION_FAILED' : 'UPSTREAM_UNAVAILABLE';
          return sendApiError(res, error.status, code, error.message);
        }
        return sendApiError(res, 502, 'UPSTREAM_UNAVAILABLE', 'The NDSC template service is unavailable.');
      }
    };
  }

  app.get(NDSC_PROTOTYPE_TEMPLATES_API, requireLocalDaemonRequest, read(async (req, res, source) => {
    const query = listQuery(req);
    if (!query) return sendApiError(res, 400, 'BAD_REQUEST', 'Invalid prototype template filters.');
    res.json(await source.list(query));
  }));
  app.get(NDSC_PROTOTYPE_TEMPLATES_API + '/tags', requireLocalDaemonRequest, read(async (_req, res, source) => {
    res.json(await source.tags());
  }));
  app.get(NDSC_PROTOTYPE_TEMPLATES_API + '/:id/prompt', requireLocalDaemonRequest, read(async (req, res, source) => {
    if (!isNdscPrototypeTemplateId(req.params.id)) return sendApiError(res, 400, 'BAD_REQUEST', 'Invalid prototype template ID.');
    res.json(await source.prompt(req.params.id));
  }));
  app.get(NDSC_PROTOTYPE_TEMPLATES_API + '/:id/cover', requireLocalDaemonRequest, read(async (req, res, source) => {
    if (!isNdscPrototypeTemplateId(req.params.id)) return sendApiError(res, 400, 'BAD_REQUEST', 'Invalid prototype template ID.');
    const image = await source.cover(req.params.id);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.type('image/png').send(image);
  }));
}
