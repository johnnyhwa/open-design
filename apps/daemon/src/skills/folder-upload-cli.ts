import { openAsBlob } from 'node:fs';
import { readdir, realpath, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { SKILL_FOLDER_UPLOAD as upload } from '@open-design/contracts';

export async function buildSkillFolderUpload(directory: string): Promise<FormData> {
  const root = await realpath(directory);
  const form = new FormData();
  let bytes = 0;
  let fileCount = 0;
  let hasManifest = false;

  async function walk(relative: string) {
    for (const entry of await readdir(join(root, relative), { withFileTypes: true })) {
      const path = relative ? relative + '/' + entry.name : entry.name;
      if (Buffer.byteLength(path) > upload.maxPathBytes) throw new Error('Skill folder path is too long');
      const absolute = join(root, path);
      const info = await lstat(absolute);
      if (info.isDirectory()) {
        await walk(path);
      } else if (info.isFile()) {
        bytes += info.size;
        if (++fileCount > upload.maxFiles || bytes > upload.maxBytes) {
          throw new Error('Skill folder exceeds the upload limits');
        }
        hasManifest ||= path === 'SKILL.md';
        form.append(upload.paths, path);
        form.append(upload.files, await openAsBlob(absolute), entry.name);
      } else {
        throw new Error('Skill folder contains an unsupported entry: ' + path);
      }
    }
  }
  await walk('');
  if (!hasManifest) throw new Error('Skill folder must contain SKILL.md at its root');
  return form;
}
