import { lstat, mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Request, Response } from 'express';
import multer from 'multer';
import { SKILL_FOLDER_UPLOAD as upload } from '@open-design/contracts';
import { findSkillById, listSkills } from '../skills.js';
import {
  readSkillIdentity,
  type SkillRemoteInstallOptions,
  type SkillRemoteInstallResult,
} from '../services/skill-installation.js';

const transferred = new WeakMap<Request, number>();
const readParts = multer({
  storage: {
    _handleFile(request, file, done) {
      const chunks: Buffer[] = [];
      let size = 0;
      file.stream.on('data', (chunk: Buffer) => {
        const total = (transferred.get(request) ?? 0) + chunk.length;
        transferred.set(request, total);
        if (total > upload.maxBytes) {
          chunks.length = 0;
          return;
        }
        chunks.push(chunk);
        size += chunk.length;
      });
      file.stream.once('end', () => {
        if ((transferred.get(request) ?? 0) > upload.maxBytes) {
          done(new multer.MulterError('LIMIT_FILE_SIZE', upload.files));
        } else {
          done(null, { buffer: Buffer.concat(chunks, size), size });
        }
      });
    },
    _removeFile(_request, file, done) {
      file.buffer = Buffer.alloc(0);
      done(null);
    },
  },
  limits: {
    files: upload.maxFiles,
    fields: upload.maxFiles,
    parts: upload.maxFiles * 2 + 1,
    fileSize: upload.maxBytes + 1,
    fieldSize: upload.maxPathBytes + 1,
  },
}).array(upload.files, upload.maxFiles);

function uploadPaths(rawPaths: unknown, fileCount: number): string[] | null {
  const paths: unknown[] = Array.isArray(rawPaths) ? rawPaths : [rawPaths];
  if (!fileCount || paths.length !== fileCount) return null;
  const entries = new Map<string, { path: string; file: boolean }>();
  for (const path of paths) {
    if (typeof path !== 'string' || !path || Buffer.byteLength(path) > upload.maxPathBytes) return null;
    const parts = path.split('/');
    let prefix = '';
    for (const [index, part] of parts.entries()) {
      if (!part || part === '.' || part === '..' ||
          /[\\:<>*?"|\x00-\x1f\x7f]/u.test(part) || /[. ]$/u.test(part) ||
          /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part)) return null;
      prefix = prefix ? prefix + '/' + part : part;
      const key = prefix.normalize('NFC').toLowerCase();
      const file = index === parts.length - 1;
      const existing = entries.get(key);
      if (existing && (existing.path !== prefix || existing.file || file)) return null;
      entries.set(key, { path: prefix, file });
    }
  }
  return paths as string[];
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false;
    throw error;
  }
}

export async function installUploadedSkillFolder(
  request: Request,
  response: Response,
  userSkillsRoot: string,
  allowInstallIdentity: SkillRemoteInstallOptions['allowInstallIdentity'],
): Promise<SkillRemoteInstallResult> {
  const readError = await new Promise<unknown>((resolve) => readParts(request, response, resolve));
  if (readError) {
    const detail = readError instanceof multer.MulterError ? readError.message : 'Invalid multipart upload';
    return { ok: false, code: 'BAD_REQUEST', error: `Skill folder upload failed: ${detail}` };
  }
  const files = Array.isArray(request.files) ? request.files : [];
  const paths = uploadPaths(request.body?.[upload.paths], files.length);
  if (!paths || Object.keys(request.body ?? {}).some((field) => field !== upload.paths)) {
    return { ok: false, code: 'BAD_REQUEST', error: 'Skill folder contains missing, duplicate, or invalid file paths' };
  }
  if (!paths.includes('SKILL.md')) {
    return { ok: false, code: 'INVALID_MANIFEST', error: 'Skill folder must contain SKILL.md at its root' };
  }

  await mkdir(userSkillsRoot, { recursive: true });
  const staging = await mkdtemp(join(dirname(userSkillsRoot), '.od-skill-folder-'));
  try {
    for (const [index, path] of paths.entries()) {
      const target = join(staging, path);
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, files[index]!.buffer, { flag: 'wx' });
    }
    const identity = await readSkillIdentity(staging);
    if ('ok' in identity) return identity;
    const { id, slug } = identity;
    const destination = join(userSkillsRoot, slug);
    const conflict = { ok: false, code: 'CONFLICT', error: `A skill named "${id}" is already installed` } as const;
    if (allowInstallIdentity && !await allowInstallIdentity(identity)) {
      return { ...conflict, error: `A skill named "${id}" belongs to another workspace member` };
    }
    if (findSkillById(await listSkills(userSkillsRoot), id) || await pathExists(destination)) return conflict;
    try {
      await rename(staging, destination);
    } catch (error) {
      if (await pathExists(destination)) return conflict;
      throw error;
    }
    return { ok: true, id, dir: destination };
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
}
