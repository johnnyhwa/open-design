import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { create as tar } from 'tar';
import { NDSC_TEAM_ASSET_LIMITS as limits, type NdscAssetKind } from '@open-design/contracts';
import { NdscTeamAssetError } from './errors.js';
import { resolvePluginFolder } from '../../plugins/registry.js';

const excluded = new Set(['node_modules', 'revisions', 'credentials', 'secrets', 'auth.json', 'credentials.json', 'secrets.json']);
const required = { skill: ['SKILL.md'], plugin: ['open-design.json'], design_system: ['manifest.json', 'DESIGN.md', 'tokens.css'] };
const invalid = (message: string) => new NdscTeamAssetError(422, message);
const tooLarge = () => new NdscTeamAssetError(413, 'Team asset exceeds the upload limits.');

export async function packNdscTeamAsset(temporaryRoot: string, source: string, kind: NdscAssetKind) {
  let expanded = 0;
  const files: string[] = [];
  async function walk(relative: string) {
    for (const child of await readdir(join(source, relative), { withFileTypes: true })) {
      const name = child.name;
      if ((name.startsWith('.') && !(kind === 'plugin' && !relative && name === '.claude-plugin')) ||
          excluded.has(name.toLowerCase()) || (kind === 'design_system' && name === 'metadata.json')) continue;
      if (/[\\:\x00-\x1f\x7f]/u.test(name) || /[. ]$/u.test(name)) throw invalid('The team asset contains an unsupported filename.');
      const filename = relative ? relative + '/' + name : name;
      const info = await lstat(join(source, filename));
      if (info.isDirectory()) await walk(filename);
      else if (info.isFile() && info.nlink === 1) {
        expanded += info.size;
        if (files.length >= limits.files || expanded > limits.expandedBytes) throw tooLarge();
        files.push(filename);
      } else {
        throw invalid('The team asset contains an unsupported file or link.');
      }
    }
  }
  await walk('');
  const legacyDesign = kind === 'design_system' &&
    (!files.includes('manifest.json') || !files.includes('tokens.css'));
  const requiredFiles = legacyDesign
    ? ['DESIGN.md', files.includes('tokens.css') ? 'tokens.css' : 'colors_and_type.css']
    : required[kind];
  if (requiredFiles.some((filename) => !files.includes(filename))) throw invalid('The team asset is missing a required package file.');
  if (kind === 'plugin') {
    const manifest = await readFile(join(source, 'open-design.json'), 'utf8').then((value) => JSON.parse(value)).catch(() => null);
    if (!manifest || typeof manifest.specVersion !== 'string' || typeof manifest.name !== 'string' || typeof manifest.version !== 'string') {
      throw invalid('The expert suite is missing valid manifest metadata.');
    }
    if (['skill', 'scenario'].includes(manifest.od?.kind) && !files.includes('SKILL.md')) throw invalid('The expert suite is missing SKILL.md.');
    const parsed = await resolvePluginFolder({ folder: source, folderId: basename(source), sourceKind: 'local', trust: 'restricted' });
    if (!parsed.ok) throw invalid('The expert suite could not be loaded as a restricted package.');
    const context = parsed.record.manifest.od?.context;
    const validPaths = new Set(files);
    for (const raw of context?.assets ?? []) {
      const file = raw.replace(/^\.\//u, '');
      if (!validPaths.has(file) && !files.some((entry) => entry.startsWith(file + '/'))) {
        throw invalid('The expert suite references files outside its package.');
      }
    }
  }
  await mkdir(temporaryRoot, { recursive: true, mode: 0o700 });
  const directory = await mkdtemp(join(temporaryRoot, 'upload-'));
  const filename = join(directory, 'content.tar.gz');
  const dispose = () => rm(directory, { recursive: true, force: true });
  try {
    let packageRoot = source;
    if (legacyDesign) {
      packageRoot = join(directory, 'package');
      for (const file of files) {
        const target = join(packageRoot, file);
        await mkdir(dirname(target), { recursive: true });
        await copyFile(join(source, file), target);
      }
      if (!files.includes('tokens.css')) {
        await copyFile(join(packageRoot, 'colors_and_type.css'), join(packageRoot, 'tokens.css'));
        files.push('tokens.css');
      }
      if (!files.includes('manifest.json')) {
        const id = basename(source);
        const content = await readFile(join(packageRoot, 'DESIGN.md'), 'utf8');
        const name = /^#\s+(.+)$/mu.exec(content)?.[1]?.trim() || id;
        const manifest = { schemaVersion: 'od-design-system-project/v1', id, name,
          category: 'Custom', files: { design: 'DESIGN.md', tokens: 'tokens.css' } };
        await writeFile(join(packageRoot, 'manifest.json'), JSON.stringify(manifest));
        files.push('manifest.json');
      }
    }
    await tar({ gzip: true, file: filename, cwd: packageRoot, portable: true, noMtime: true, strict: true }, files.sort());
    const bytes = (await stat(filename)).size;
    if (!bytes || bytes > limits.archiveBytes) throw tooLarge();
    const hash = createHash('sha256');
    for await (const chunk of createReadStream(filename)) hash.update(chunk);
    return { filename, bytes, sha256: hash.digest('hex'), dispose };
  } catch (error) { await dispose(); throw error; }
}
