import type { Express, Request, Response, NextFunction } from 'express';
import { isNdscSharePath, NDSC_WORKSPACE_HEADER, NDSC_SHARE_MAX_BYTES, NDSC_SHARE_MAX_ASSETS } from '@open-design/contracts';
import { NdscWorkspaceError } from '../ndsc-workspaces/credential-client.js';
import type { NdscProjectAuthority } from '../ndsc-workspaces/project-authority.js';
import { NdscShareError } from './client.js';
import type { createNdscPublication } from './publication.js';

type Publication = ReturnType<typeof createNdscPublication>;
const fileRoute = /^\/api\/projects\/([^/]+)\/files\/(.+)\/publish-public$/u;
const planRoute = /^\/api\/projects\/([^/]+)\/files\/(.+)\/share-plan$/u;

export function registerNdscShareRoutes(app: Express, authority: NdscProjectAuthority, publication: Publication): void {
  function handler(action: (request: Request, response: Response, projectId: string, sourcePath: string) => unknown | Promise<unknown>) {
    return async (request: Request, response: Response, next: NextFunction) => {
      const params = request.params as unknown as { id?: string; 0?: string; 1?: string };
      const projectId = params.id ?? params[0] ?? '';
      if (!authority.binding(projectId) && request.get(NDSC_WORKSPACE_HEADER) === undefined) { next(); return; }
      response.setHeader('Cache-Control', 'no-store');
      try {
        if (!await authority.check(request, projectId)) {
          throw new NdscShareError(403, 'WORKSPACE_PROJECT_PUBLISH_DENIED', 'Project workspace access is unavailable.');
        }
        const sourcePath = params[1] ?? '';
        if (params.id === undefined && !isNdscSharePath(sourcePath)) {
          throw new NdscShareError(400, 'invalid_file_path', 'Invalid share path.');
        }
        await action(request, response, projectId, sourcePath);
      } catch (error) {
        const code = error instanceof NdscShareError ? error.code
          : error instanceof NdscWorkspaceError ? error.status === 401 ? 'NDSC_SHARE_AUTHORIZE' : 'WORKSPACE_PROJECT_PUBLISH_DENIED'
          : (error as NodeJS.ErrnoException)?.code === 'ENOENT' ? 'FILE_NOT_FOUND' : 'SHARE_STATE_UNAVAILABLE';
        const status = error instanceof NdscShareError || error instanceof NdscWorkspaceError ? error.status
          : code === 'FILE_NOT_FOUND' ? 404 : 503;
        if (!response.headersSent) response.status(status).json({ error: code });
      }
    };
  }
  app.post(planRoute, handler(async (_request, response, projectId, sourcePath) => {
    const { summary } = await publication.plan({ projectId, sourcePath });
    response.json({ ...summary, exceedsSizeLimit: summary.totalBytes > NDSC_SHARE_MAX_BYTES || summary.fileCount > NDSC_SHARE_MAX_ASSETS });
  }));
  app.post(fileRoute, handler(async (request, response, projectId, sourcePath) => {
    if (request.body?.mode !== undefined && request.body.mode !== 'resume') {
      throw new NdscShareError(400, 'INVALID_SHARE_PUBLISH_REQUEST', 'Invalid publish mode.');
    }
    const result = await publication.publish({ projectId, sourcePath }, request.body?.mode === 'resume');
    if (result.status !== 'active') throw new NdscShareError(409, 'SHARE_CHANGED', 'The share is not active.');
    response.json({ status: 'published', url: result.url, receipt: { slug: result.shareId, versionId: result.revisionId } });
  }));
  app.delete(fileRoute, handler(async (request, response, projectId, sourcePath) => {
    const slug = typeof request.body?.slug === 'string' ? request.body.slug : undefined;
    const result = await publication.stop({ projectId, sourcePath }, slug);
    response.json({ ok: true, slug: result.status === 'none' ? slug ?? '' : result.shareId, fileName: sourcePath });
  }));
  app.get(fileRoute, handler(async (request, response, projectId, sourcePath) => {
    const source = { projectId, sourcePath };
    const state = request.query.localOnly === 'true'
      ? publication.read(source)?.state ?? { status: 'none' as const }
      : await publication.status(source);
    const freshness = state.status === 'active' ? 'current' : 'unknown';
    const row = state.status === 'active' ? { slug: state.shareId, url: state.url, fileName: sourcePath } : null;
    response.json({ publication: row, status: state.status, freshness });
  }));
  app.get('/api/projects/:id/share-state', handler(async (_request, response, projectId) => {
    const publications = publication.rows(projectId).flatMap(({ sourcePath, state }) => state.status === 'none'
      ? [] : [{ sourceFilePath: sourcePath, slug: state.shareId, status: state.status }]);
    response.json({ projectId, bindingExists: publications.length > 0, hasEverShared: publications.length > 0, publications });
  }));
  app.get('/api/projects/:id/ndsc-share-visibility', handler(async (_request, response, projectId) => {
    response.json(await publication.visibility(projectId));
  }));
  app.put('/api/projects/:id/ndsc-share-visibility', handler(async (request, response, projectId) => {
    const visibility: unknown = request.body?.visibility;
    if (visibility !== 'personal' && visibility !== 'team') {
      throw new NdscShareError(400, 'INVALID_SHARE_VISIBILITY', 'Invalid workspace visibility.');
    }
    response.json(await publication.visibility(projectId, visibility));
  }));
}
