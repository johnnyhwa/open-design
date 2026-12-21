import { readFile, rm } from 'node:fs/promises';
import { extname } from 'node:path';
import { DESKTOP_ARTIFACT_CAPTURE_MODES } from '@open-design/sidecar-proto';
import type { NdscSnapshotFile, NdscSnapshotProject } from '@open-design/contracts';
import { bundleStandaloneHtml, MAX_STANDALONE_ENTRY_BYTES } from '../../artifacts/standalone-html.js';
import { CHAT_ARTIFACT_COVER_BUDGET_MS, type ChatArtifactCoverRenderer } from '../../chat-artifacts/cover.js';
import { mimeFor } from '../../projects.js';
import { snapshotHistoryPath } from './mirror-transcript.js';

export const NDSC_COVER_MAX_BYTES = 16 * 1024 ** 2;

export function snapshotCoverPath(sha256: string): string {
  return `${snapshotHistoryPath}project-cover-${sha256}.jpg`;
}

export function isSnapshotCoverFile({ path, sha256 }: NdscSnapshotFile): boolean {
  return path === snapshotCoverPath(sha256);
}

export function pickSnapshotCover(files: readonly NdscSnapshotFile[],
  project: Pick<NdscSnapshotProject, 'entryFile'> & { coverFile?: string | null },
  mime: (path: string) => string): NdscSnapshotFile | undefined {
  const media = (file: NdscSnapshotFile) => mime(file.path).split('/')[0];
  const candidates = files.filter((file) => media(file) === 'image' || media(file) === 'video' || mime(file.path).startsWith('text/html'));
  for (const path of [project.coverFile, project.entryFile, 'index.html']) {
    const file = candidates.find((candidate) => candidate.path === path);
    if (file) return file;
  }
  return candidates.find((file) => mime(file.path).startsWith('text/html')) ??
    candidates.find((file) => media(file) === 'image') ?? candidates.find((file) => media(file) === 'video');
}

export async function renderNdscProjectCover(
  renderer: ChatArtifactCoverRenderer,
  entry: NdscSnapshotFile,
  staged: ReadonlyMap<string, NdscSnapshotFile>,
  readBlock: (file: NdscSnapshotFile) => Promise<Buffer>,
): Promise<Buffer | null> {
  if (!/^\.html?$/iu.test(extname(entry.path)) || entry.bytes > MAX_STANDALONE_ENTRY_BYTES) return null;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const { html } = await bundleStandaloneHtml({
      entryPath: entry.path,
      html: (await readBlock(entry)).toString('utf8'),
      async readAsset(path) {
        const file = staged.get(path);
        return file && !path.startsWith(snapshotHistoryPath)
          ? { mime: mimeFor(path), size: file.bytes, read: () => readBlock(file) } : null;
      },
    });
    const image = renderer({
      captureMode: DESKTOP_ARTIFACT_CAPTURE_MODES.FIRST_VIEWPORT_THUMBNAIL,
      format: 'image', imageFormat: 'jpeg', title: 'Project cover', deck: false, html,
    }).then(async (result) => {
      if (!result.ok || !result.path) return null;
      try {
        return result.mime === 'image/jpeg' && result.bytes && result.bytes <= NDSC_COVER_MAX_BYTES
          ? await readFile(result.path) : null;
      } finally {
        await rm(result.path, { force: true });
      }
    });
    return await Promise.race([image, new Promise<null>((resolve) => {
      timeout = setTimeout(() => resolve(null), CHAT_ARTIFACT_COVER_BUDGET_MS);
      timeout.unref();
    })]);
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}
