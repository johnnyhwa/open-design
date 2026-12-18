import { createHash } from 'node:crypto';
import { openAsBlob } from 'node:fs';
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { Express, Request, Response } from 'express';
import {
  isNdscAssetId, isNdscAssetKind, NDSC_WORKSPACE_HEADER, readNdscAssetList, readNdscTeamAsset, type NdscAssetKind,
} from '@open-design/contracts';
import { sendNdscWorkspaceError } from '../../routes/ndsc-workspaces/index.js';
import { NdscWorkspaceError, type NdscWorkspaceSession } from '../ndsc-workspaces/credential-client.js';
import type { NdscWorkspaceService } from '../ndsc-workspaces/selection.js';
import { packNdscTeamAsset } from './archive.js';
import { NdscTeamAssetError } from './errors.js';

const invalid = () => new NdscTeamAssetError(400, 'Invalid team asset request.');
const unavailable = () => new NdscWorkspaceError(503, 'The NDSC team asset service is unavailable.');

type Options = {
  dataRoot: string;
  workspaces: Pick<NdscWorkspaceService, 'verify' | 'session'>;
  isLocal(request: Request): boolean;
  source(kind: NdscAssetKind, localId: string): Promise<string | null>;
  prepareSource?(kind: NdscAssetKind, localId: string): Promise<unknown>;
  fetch?: typeof fetch;
};

export function createNdscTeamAssets(options: Options) {
  const request = options.fetch ?? fetch;
  const root = join(options.dataRoot, 'ndsc-team-assets');

  async function remote(session: NdscWorkspaceSession, workspaceId: string, endpoint = '', init: RequestInit = {}) {
    const url = new URL('/api/app-authorization/open-design/workspaces/' + workspaceId + '/team-assets' + endpoint, session.origin);
    const headers = new Headers(init.headers);
    headers.set('Authorization', 'Bearer ' + session.token);
    const response = await request(url, { ...init, headers, redirect: 'error', signal: AbortSignal.timeout(120_000) }).catch(() => { throw unavailable(); });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      throw new NdscTeamAssetError(response.status, 'NDSC rejected the team asset operation.');
    }
    return response;
  }
  async function detail(session: NdscWorkspaceSession, workspaceId: string, assetId: string) {
    const response = await remote(session, workspaceId, '/' + assetId);
    const asset = readNdscTeamAsset(await response.json().catch(() => null));
    if (!asset || asset.workspaceId !== workspaceId || asset.assetId !== assetId) throw unavailable();
    return asset;
  }
  async function getList(session: NdscWorkspaceSession, workspaceId: string, query: URLSearchParams) {
    const response = await remote(session, workspaceId, '?' + query);
    const catalog = readNdscAssetList(await response.json().catch(() => null));
    if (!catalog || catalog.items.some((asset) => asset.workspaceId !== workspaceId)) throw unavailable();
    return catalog;
  }
  function directory(session: NdscWorkspaceSession) {
    const scope = createHash('sha256').update(JSON.stringify([session.origin, session.actorId])).digest('hex');
    return join(root, 'sources', scope);
  }
  async function sourceBinding(session: NdscWorkspaceSession, kind: NdscAssetKind, localId: string) {
    const source = await options.source(kind, localId);
    if (!source) throw new NdscWorkspaceError(403, 'Only a local personal asset can be published.');
    const info = await lstat(source);
    if (!info.isDirectory()) throw new NdscWorkspaceError(403, 'The local personal asset is unavailable.');
    const raw = createHash('sha256').update(JSON.stringify([session.origin, session.actorId, kind, source, info.ino, info.birthtimeMs])).digest('hex');
    const sourceKey = raw.slice(0, 8) + '-' + raw.slice(8, 12) + '-4' + raw.slice(13, 16) + '-a' + raw.slice(17, 20) + '-' + raw.slice(20, 32);
    return { source, sourceKey };
  }
  async function armSource(session: NdscWorkspaceSession, kind: NdscAssetKind, localId: string, sourceKey: string) {
    const folder = directory(session);
    await mkdir(folder, { recursive: true, mode: 0o700 });
    await writeFile(join(folder, sourceKey + '.json'), JSON.stringify({ kind, localId }), { mode: 0o600 });
  }
  async function bindings(session: NdscWorkspaceSession, workspaceId: string, kind: NdscAssetKind) {
    const rows = [];
    const query = new URLSearchParams({ kind, mine: '1' });
    do {
      const catalog = await getList(session, workspaceId, query);
      for (const asset of catalog.items) {
        if (!asset.sourceKey || asset.publisherId !== session.actorId || asset.kind !== kind) continue;
        try {
          const file = join(directory(session), asset.sourceKey + '.json');
          const binding = JSON.parse(await readFile(file, 'utf8')) as { kind: unknown; localId: unknown };
          if (binding.kind !== kind || typeof binding.localId !== 'string') continue;
          const current = await sourceBinding(session, kind, binding.localId);
          if (current.sourceKey === asset.sourceKey) rows.push({ localId: binding.localId, assetId: asset.assetId, revision: asset.revision });
        } catch { continue; }
      }
      if (!catalog.nextCursor) break;
      if (catalog.nextCursor === query.get('cursor')) throw unavailable();
      query.set('cursor', catalog.nextCursor);
    } while (true);
    return rows;
  }

  function register(app: Express) {
    const base = '/api/account/workspaces/:workspaceId/team-assets';
    function scoped(action: (req: Request, res: Response, session: NdscWorkspaceSession, workspaceId: string) => Promise<unknown>) {
      return async (req: Request, res: Response) => {
        try {
          const workspaceId = req.params.workspaceId;
          if (!options.isLocal(req) || !isNdscAssetId(workspaceId) || req.get(NDSC_WORKSPACE_HEADER) !== workspaceId ||
              Object.keys(req.headers).some((header) => header.startsWith('x-od-workspace-'))) {
            throw new NdscWorkspaceError(403, 'An explicit NDSC workspace is required.');
          }
          const { session } = await options.workspaces.verify(workspaceId);
          res.set('Cache-Control', 'private, no-store');
          await action(req, res, session, workspaceId);
        } catch (error) {
          if (error instanceof NdscTeamAssetError) {
            res.status(error.status).json({ error: { code: 'NDSC_TEAM_ASSET_REQUEST_FAILED', message: error.message } });
          } else sendNdscWorkspaceError(res, error);
        }
      };
    }
    const assetId = (req: Request) => {
      if (!isNdscAssetId(req.params.assetId)) throw invalid();
      return req.params.assetId;
    };
    app.get(base + '/capabilities', scoped(async (_req, res, session, workspaceId) => {
      const response = await remote(session, workspaceId, '/capabilities');
      const body = await response.json().catch(() => null) as { schema?: number } | null;
      if (body?.schema !== 1) throw unavailable();
      res.json({ schema: 1 });
    }));
    app.get(base + '/bindings', scoped(async (req, res, session, workspaceId) => {
      const kind = req.query.kind;
      if (!isNdscAssetKind(kind)) throw invalid();
      res.json({ items: await bindings(session, workspaceId, kind) });
    }));
    app.get(base, scoped(async (req, res, session, workspaceId) => {
      const query = new URLSearchParams();
      if (req.query.kind !== undefined) {
        if (!isNdscAssetKind(req.query.kind)) throw invalid();
        query.set('kind', req.query.kind);
      }
      if (req.query.cursor !== undefined) {
        if (typeof req.query.cursor !== 'string' || req.query.cursor.length > 80) throw invalid();
        query.set('cursor', req.query.cursor);
      }
      const catalog = await getList(session, workspaceId, query);
      res.json({ ...catalog, items: catalog.items.map(({ sourceKey: _sourceKey, ...item }) => item) });
    }));
    app.get(base + '/:assetId', scoped(async (req, res, session, workspaceId) => {
      const { sourceKey: _sourceKey, ...item } = await detail(session, workspaceId, assetId(req));
      res.json(item);
    }));
    function save(update: boolean) {
      return scoped(async (req, res, session, workspaceId) => {
        const { kind, localId, requestId, confirm, expectedRevision } = req.body ?? {};
        if (!isNdscAssetKind(kind) || typeof localId !== 'string' || !localId || localId.length > 250 ||
            (!update && (confirm !== true || !isNdscAssetId(requestId))) ||
            (update && (!Number.isSafeInteger(expectedRevision) || expectedRevision < 1))) throw invalid();
        const support = await remote(session, workspaceId, '/capabilities');
        const capability = await support.json().catch(() => null) as { schema?: number } | null;
        if (capability?.schema !== 1) throw unavailable();
        const { source, sourceKey } = await sourceBinding(session, kind, localId);
        const remoteId = update ? assetId(req) : null;
        if (remoteId) {
          const current = await detail(session, workspaceId, remoteId);
          if (!current.canSync || current.sourceKey !== sourceKey || current.kind !== kind) {
            throw new NdscWorkspaceError(403, 'The personal asset does not own this team publication.');
          }
          if (current.revision !== expectedRevision) throw new NdscWorkspaceError(409, 'This team asset changed. Reload first.');
        }
        await options.prepareSource?.(kind, localId);
        const archive = await packNdscTeamAsset(join(root, 'uploads'), source, kind);
        try {
          const active = options.workspaces.session();
          if (active?.token !== session.token || active.origin !== session.origin) throw new NdscWorkspaceError(401, 'Authorize OpenDesign again.');
          await armSource(session, kind, localId, sourceKey);
          const result = await remote(session, workspaceId, remoteId ? '/' + remoteId : '', {
            method: update ? 'PUT' : 'POST', body: await openAsBlob(archive.filename),
            headers: {
              'Content-Type': 'application/gzip', 'X-Asset-SHA256': archive.sha256,
              ...(update ? { 'If-Match': `"${expectedRevision}"` } : {
                'Idempotency-Key': requestId, 'X-Asset-Kind': kind, 'X-Asset-Source-Key': sourceKey,
              }),
            },
          });
          const asset = readNdscTeamAsset(await result.json().catch(() => null));
          if (!asset || asset.workspaceId !== workspaceId || asset.kind !== kind) throw unavailable();
          const { sourceKey: _sourceKey, ...item } = asset;
          res.status(result.status).json(item);
        } finally { await archive.dispose(); }
      });
    }
    app.post(base, save(false));
    app.put(base + '/:assetId', save(true));
    app.delete(base + '/:assetId', scoped(async (req, res, session, workspaceId) => {
      const revision = req.get('If-Match');
      if (!revision || !/^"[1-9]\d*"$/u.test(revision)) throw invalid();
      await remote(session, workspaceId, '/' + assetId(req), { method: 'DELETE', headers: { 'If-Match': revision } });
      res.status(204).end();
    }));
  }
  return { register, remote, detail };
}
