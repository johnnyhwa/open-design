import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { lstat, mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Parser, x as extract } from 'tar';
import { NDSC_TEAM_ASSET_LIMITS as limits, readNdscAssetRef, type InstalledPluginRecord, type NdscAssetRef } from '@open-design/contracts';
import { resolvePluginFolder } from '../../plugins/registry.js';
import { NdscWorkspaceError, type NdscWorkspaceSession } from '../ndsc-workspaces/credential-client.js';
import type { NdscProjectBinding } from '../ndsc-workspaces/project-bindings.js';
import type { NdscWorkspaceService } from '../ndsc-workspaces/selection.js';
import type { createNdscTeamAssets } from './routes.js';
import { NdscTeamAssetError } from './errors.js';

const invalid = () => new NdscTeamAssetError(422, 'The shared team asset package is invalid.');
const unavailable = () => new NdscWorkspaceError(503, 'The shared team asset is temporarily unavailable.');

export interface NdscResolvedRunAssets {
  plugin?: InstalledPluginRecord;
  skills: Array<{ title: string; body: string; directory: string }>;
  designSystem?: { id: string; title: string; body: string; tokens: string };
}

export function isNdscRunPluginId(value: unknown): boolean {
  return typeof value === 'string' && /^ndsc-team-[0-9a-f-]{36}$/u.test(value);
}

async function unpack(archive: string, destination: string) {
  let files = 0;
  let expanded = 0;
  const paths = new Set<string>();
  const parser = new Parser({
    strict: true, maxMetaEntrySize: 256 * 1024,
    onReadEntry(entry) {
      const path = entry.path.replace(/^\.\//u, '').replace(/\/$/u, '');
      if (entry.type === 'Directory' && (entry.path === './' || entry.path === '.')) { entry.resume(); return; }
      const key = path.normalize('NFC').toLowerCase();
      expanded += entry.size;
      if (++files > limits.files || expanded > limits.expandedBytes || paths.has(key) ||
          !['File', 'OldFile', 'Directory'].includes(entry.type) ||
          /[\\:\x00-\x1f\x7f]/u.test(path) || path.split('/').some((segment) =>
            !segment || segment === '.' || segment === '..' || /[. ]$/u.test(segment) ||
            /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(segment))) {
        parser.abort(invalid());
        return;
      }
      paths.add(key);
      entry.resume();
    },
  });
  try {
    await pipeline(createReadStream(archive), parser);
    await extract({ cwd: destination, file: archive, strict: true, preservePaths: false, noChmod: true });
  } catch { throw invalid(); }
}

export function createNdscTeamAssetResolver(options: {
  dataRoot: string;
  workspaces: Pick<NdscWorkspaceService, 'verify' | 'session'>;
  assets: Pick<ReturnType<typeof createNdscTeamAssets>, 'remote' | 'detail'>;
  binding(projectId: string): NdscProjectBinding | null;
}) {
  async function load(session: NdscWorkspaceSession, ref: NdscAssetRef) {
    const asset = await options.assets.detail(session, ref.workspaceId, ref.assetId);
    if (asset.kind !== ref.kind) throw invalid();
    const owner = createHash('sha256').update(JSON.stringify([session.origin, session.actorId])).digest('hex');
    const parent = join(options.dataRoot, 'ndsc-team-assets', 'cache', owner, ref.workspaceId, ref.assetId);
    const path = join(parent, 'v' + asset.revision + '-' + asset.sha256);
    if ((await lstat(path).catch(() => null))?.isDirectory()) return { path, asset };
    await mkdir(parent, { recursive: true, mode: 0o700 });
    const staging = await mkdtemp(join(parent, 'stage-'));
    try {
      const response = await options.assets.remote(session, ref.workspaceId, '/' + ref.assetId + '/content');
      const etag = response.headers.get('etag');
      if ((etag !== null && etag !== '"' + asset.revision + '"') ||
          response.headers.get('x-asset-sha256') !== asset.sha256) {
        await response.body?.cancel();
        throw new NdscWorkspaceError(409, 'The team asset was updated while opening it. Try again.');
      }
      const body = response.body;
      if (!body) throw unavailable();
      const archive = join(staging, 'archive');
      const contents = join(staging, 'contents');
      const hash = createHash('sha256');
      let bytes = 0;
      async function* stream() {
        for await (const chunk of body!) {
          bytes += chunk.byteLength;
          if (bytes > asset.bytes || bytes > limits.archiveBytes) throw invalid();
          hash.update(chunk);
          yield chunk;
        }
      }
      await pipeline(stream(), createWriteStream(archive, { flags: 'wx', mode: 0o600 }));
      if (bytes !== asset.bytes || hash.digest('hex') !== asset.sha256) throw invalid();
      await mkdir(contents, { mode: 0o700 });
      await unpack(archive, contents);
      await rename(contents, path).catch(async (error: unknown) => {
        if (!(await lstat(path).catch(() => null))?.isDirectory()) throw error;
      });
      return { asset, path };
    } finally { await rm(staging, { recursive: true, force: true }); }
  }

  return async function resolve(raw: unknown, projectId: unknown, workspaceId: string | undefined): Promise<NdscResolvedRunAssets> {
    if (!Array.isArray(raw) || raw.length === 0 || raw.length > 16 || typeof projectId !== 'string') throw invalid();
    const refs = raw.map(readNdscAssetRef);
    if (!workspaceId || refs.some((ref) => !ref || ref.workspaceId !== workspaceId)) {
      throw new NdscWorkspaceError(403, 'The team asset does not belong to this workspace.');
    }
    const project = options.binding(projectId);
    const { session } = await options.workspaces.verify(workspaceId);
    if (project?.workspaceId !== workspaceId || project.origin !== session.origin || project.creatorId !== session.actorId) {
      throw new NdscWorkspaceError(403, 'Select a project in the team asset workspace.');
    }
    const assets: NdscResolvedRunAssets = { skills: [] };
    const used = new Set<string>();
    for (const ref of refs) {
      if (!ref || used.has(ref.assetId) || (ref.kind === 'plugin' && assets.plugin) ||
          (ref.kind === 'design_system' && assets.designSystem)) throw invalid();
      used.add(ref.assetId);
      const { path, asset } = await load(session, ref);
      if (ref.kind === 'plugin') {
        const result = await resolvePluginFolder({ folder: path, folderId: 'ndsc-' + ref.assetId, sourceKind: 'local',
          source: 'ndsc:' + ref.workspaceId + ':' + ref.assetId, trust: 'restricted' });
        if (!result.ok) throw invalid();
        assets.plugin = { ...result.record, id: 'ndsc-team-' + ref.assetId };
      } else if (ref.kind === 'skill') {
        const body = await readFile(join(path, 'SKILL.md'), 'utf8').catch(() => { throw invalid(); });
        assets.skills.push({ title: asset.title, body, directory: path });
      } else {
        const [body, tokens] = await Promise.all([
          readFile(join(path, 'DESIGN.md'), 'utf8'), readFile(join(path, 'tokens.css'), 'utf8'),
        ]).catch(() => { throw invalid(); });
        assets.designSystem = { id: 'ndsc:' + asset.assetId, title: asset.title, body, tokens };
      }
    }
    if (options.workspaces.session()?.token !== session.token) throw new NdscWorkspaceError(401, 'Authorize OpenDesign again.');
    return assets;
  };
}
