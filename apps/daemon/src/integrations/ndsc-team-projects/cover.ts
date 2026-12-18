import { createHash, randomBytes } from 'node:crypto';
import { extname } from 'node:path';
import type { Express, Request, Response } from 'express';
import { isNdscSnapshotPath, NDSC_SNAPSHOT_COVER_ORIGIN_HEADER,
  type NdscSnapshotCover, type NdscSnapshotFile, type NdscSnapshotManifest } from '@open-design/contracts';
import { isLoopbackHostname, isLoopbackPeerAddress, localOriginFromHeader, normalizeLocalAuthority } from '../../http/local-daemon-request.js';
import { mimeFor, parseByteRange } from '../../projects.js';
import type { NdscWorkspaceSession } from '../ndsc-workspaces/credential-client.js';
import { NdscTeamSnapshotError } from './client.js';
import type { SnapshotMirrorClient } from './mirror-client.js';
import { snapshotHistoryPath } from './mirror-transcript.js';

type Scope = { workspaceId: string; session: NdscWorkspaceSession };
type CoverClient = Pick<SnapshotMirrorClient, 'detail' | 'version' | 'blob'>;
type Pin = Scope & {
  teamProjectId: string; versionId: string; expiresAt: number; browserOrigin: string;
  files: Map<string, NdscSnapshotFile>;
};
const denied = () => new NdscTeamSnapshotError(403, 'SNAPSHOT_ACCESS_DENIED');
const missing = () => new NdscTeamSnapshotError(404, 'SNAPSHOT_NOT_FOUND');
const mismatch = () => new NdscTeamSnapshotError(502, 'SNAPSHOT_BLOB_MISMATCH');
const limit = 16 * 1024 ** 2;
const lifetime = 2 * 60 * 1000;
const maxPins = 128;
const desktopCoverOrigin = 'od://app';

function mediaType(path: string): string {
  const ext = extname(path).toLowerCase();
  if (ext === '.woff2' || ext === '.woff' || ext === '.ttf' || ext === '.otf') return 'font/' + ext.slice(1);
  return mimeFor(path);
}

function kind(path: string): NdscSnapshotCover['kind'] | null {
  const type = mediaType(path);
  if (type.startsWith('text/html')) return 'html';
  if (type.startsWith('image/')) return 'image';
  if (type.startsWith('video/')) return 'video';
  return null;
}

function selectCover(manifest: NdscSnapshotManifest) {
  const available = manifest.files.filter(({ path, bytes, sha256 }) =>
    bytes > 0 && bytes <= limit && !path.startsWith(snapshotHistoryPath) && sha256 !== manifest.timeline.sha256);
  const candidates = available.filter(({ path }) => kind(path));
  for (const path of [manifest.project.coverFile, manifest.project.entryFile, 'index.html']) {
    const file = candidates.find((item) => item.path === path);
    if (file) return { file, available };
  }
  for (const type of ['html', 'image', 'video'] as const) {
    const file = candidates.find((item) => kind(item.path) === type);
    if (file) return { file, available };
  }
  return null;
}

async function verifiedBytes(response: globalThis.Response, file: NdscSnapshotFile) {
  const reader = response.body?.getReader();
  const buffer = Buffer.alloc(file.bytes);
  let offset = 0;
  try {
    while (reader) {
      const { done, value } = await reader.read();
      if (done) break;
      if (offset + value.byteLength > buffer.length) throw mismatch();
      buffer.set(value, offset);
      offset += value.byteLength;
    }
    if (offset !== buffer.length || createHash('sha256').update(buffer).digest('hex') !== file.sha256) throw mismatch();
    return buffer;
  } finally {
    await reader?.cancel().catch(() => {});
    reader?.releaseLock();
  }
}

export function createNdscCoverRoutes(client: CoverClient, current: (scope: Scope) => void,
  replyError: (response: Response, error: unknown) => void) {
  const pins = new Map<string, Pin>();

  async function requireHead(scope: Scope, teamProjectId: string, versionId: string) {
    const head = await client.detail(scope.session, scope.workspaceId, teamProjectId);
    current(scope);
    if (head.state !== 'shared' || head.versionId !== versionId) throw missing();
  }

  async function describe(request: Request, scope: Scope, teamProjectId: string, versionId: string):
    Promise<{ cover: NdscSnapshotCover | null }> {
    const declaredOrigin = request.get(NDSC_SNAPSHOT_COVER_ORIGIN_HEADER);
    const browserOrigin = declaredOrigin === desktopCoverOrigin ? desktopCoverOrigin
      : localOriginFromHeader(declaredOrigin ?? `${request.protocol}://${request.get('host')}`);
    const from = request.get('origin');
    if (!browserOrigin || (from !== undefined && from !== browserOrigin) || request.get('sec-fetch-site') === 'cross-site') throw denied();
    await requireHead(scope, teamProjectId, versionId);
    const { manifest } = await client.version(scope.session, scope.workspaceId, teamProjectId, versionId);
    current(scope);
    const selection = selectCover(manifest);
    if (!selection) return { cover: null };
    const { file, available } = selection;
    const type = kind(file.path)!;
    const files = new Map([[file.path, file]]);
    if (type === 'html') {
      for (const item of available) {
        const mime = mediaType(item.path);
        if (/^(?:image\/|video\/|font\/|text\/css\b)/u.test(mime)) files.set(item.path, item);
      }
    }
    const now = Date.now();
    for (const [key, entry] of pins) if (entry.expiresAt <= now) pins.delete(key);
    if (pins.size >= maxPins) {
      const oldest = pins.keys().next().value;
      if (oldest) pins.delete(oldest);
    }
    const token = randomBytes(24).toString('base64url');
    pins.set(token, { ...scope, teamProjectId, versionId, expiresAt: now + lifetime, files, browserOrigin });
    const base = `/api/projects/ndsc-cover-${teamProjectId}/preview/${token}/`;
    return { cover: { kind: type, url: base + file.path.split('/').map(encodeURIComponent).join('/') } };
  }

  async function serve(request: Request, response: Response) {
    const host = normalizeLocalAuthority(request.get('host'));
    const from = request.get('origin');
    const { project, token, path } = request.params;
    const pin = typeof token === 'string' ? pins.get(token) : undefined;
    if (!host || !isLoopbackHostname(host.hostname) || !isLoopbackPeerAddress(request.socket.remoteAddress) ||
        !pin || pin.expiresAt <= Date.now() || project !== `ndsc-cover-${pin.teamProjectId}` ||
        (from !== undefined && from !== 'null' && from !== pin.browserOrigin)) throw denied();
    current(pin);
    const name = Array.isArray(path) ? path.join('/') : path;
    const file = isNdscSnapshotPath(name) ? pin.files.get(name) : undefined;
    if (!file) throw missing();
    await requireHead(pin, pin.teamProjectId, pin.versionId);
    const source = pin.browserOrigin + `/api/projects/${project}/preview/${token}/`;
    response.setHeader('Content-Security-Policy',
      `sandbox; default-src 'none'; style-src 'unsafe-inline' ${source}; img-src data: ${source}; font-src data: ${source}; media-src ${source}; base-uri 'none'; form-action 'none'; frame-ancestors 'self'`);
    if (from === 'null') response.setHeader('Access-Control-Allow-Origin', 'null');
    response.type(mediaType(file.path));
    if (request.method === 'HEAD') {
      response.setHeader('Content-Length', file.bytes);
      response.end();
      return;
    }
    const range = kind(file.path) === 'video' ? parseByteRange(request.get('range'), file.bytes) : null;
    if (range === 'unsatisfiable') {
      response.setHeader('Content-Range', `bytes */${file.bytes}`);
      response.status(416).end();
      return;
    }
    const bytes = await verifiedBytes(await client.blob(pin.session, pin.workspaceId, pin.teamProjectId, pin.versionId, file.sha256), file);
    current(pin);
    if (typeof token !== 'string' || pins.get(token) !== pin || pin.expiresAt <= Date.now()) throw denied();
    if (range) {
      response.setHeader('Accept-Ranges', 'bytes');
      response.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${file.bytes}`);
      response.status(206).send(bytes.subarray(range.start, range.end + 1));
    } else {
      response.send(bytes);
    }
  }

  function register(app: Express) {
    app.get('/api/projects/:project/preview/:token/*path', (request, response, next) => {
      if (typeof request.params.project !== 'string' || !request.params.project.startsWith('ndsc-cover-')) return next();
      response.setHeader('Cache-Control', 'private, no-store');
      response.setHeader('X-Content-Type-Options', 'nosniff');
      response.setHeader('Referrer-Policy', 'no-referrer');
      void serve(request, response).catch((error: unknown) => replyError(response, error));
    });
  }
  return { describe, register };
}
