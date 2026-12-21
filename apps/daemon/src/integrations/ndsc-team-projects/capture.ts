import { createHash, randomUUID } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { lstat, mkdir, open, readFile, readdir, realpath, rename, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import {
  isNdscSnapshotDigest, isNdscSnapshotId, isNdscSnapshotPath, NDSC_SNAPSHOT_MAX_BLOB_BYTES, NDSC_SNAPSHOT_MAX_BYTES,
  NDSC_SNAPSHOT_MAX_FILES, NDSC_SNAPSHOT_MAX_TIMELINE_BYTES, readNdscSnapshotManifest, readNdscSnapshotTimeline,
  type ChatArtifactRef, type NdscSnapshotBlob, type NdscSnapshotFile, type NdscSnapshotManifest, type NdscSnapshotProject,
} from '@open-design/contracts';
import { isExcludedProjectContentEntry } from '../../collab/vela-cli-resource-adapter.js';
import type { ChatArtifactCoverRenderer } from '../../chat-artifacts/cover.js';
import { redactPromptText } from '../../prompt-telemetry.js';
import { mimeFor } from '../../projects.js';
import { snapshotHistoryPath } from './mirror-transcript.js';
import { NDSC_COVER_MAX_BYTES, pickSnapshotCover, renderNdscProjectCover, snapshotCoverPath } from './project-cover.js';
import { projectSnapshotTimeline, type SnapshotHistory, type SnapshotHistoryLookups } from './timeline.js';

type Candidate = { path: string; stat: BigIntStats };
export type FrozenSnapshotPreview = NdscSnapshotBlob & { extension: string; body: () => AsyncIterable<Uint8Array> };

export function ndscSnapshotStage(dataRoot: string, operationId: string, sha256?: string): string {
  if (!isNdscSnapshotId(operationId) || (sha256 !== undefined && !isNdscSnapshotDigest(sha256))) {
    throw new Error('INVALID_NDSC_SNAPSHOT_STAGE');
  }
  const stage = join(dataRoot, 'ndsc-team-snapshots', 'staging', operationId);
  return sha256 === undefined ? stage : join(stage, sha256);
}

function fault(code: string) { return Object.assign(new Error(code), { code }); }

function signature(stat: BigIntStats) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join(':');
}

async function inventory(root: string) {
  const candidates: Candidate[] = [];
  let bytes = 0;
  async function scan(prefix: string) {
    for (const entry of await readdir(join(root, prefix), { withFileTypes: true })) {
      if (entry.isSymbolicLink() || entry.name.startsWith('.') ||
          isExcludedProjectContentEntry(entry.name.toLowerCase(), entry.isDirectory())) continue;
      const path = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (!isNdscSnapshotPath(path)) throw fault('SNAPSHOT_INVALID_PATH');
      if (entry.isDirectory()) { await scan(path); continue; }
      if (!entry.isFile()) continue;
      const stat = await lstat(join(root, path), { bigint: true });
      if (!stat.isFile()) throw fault('SNAPSHOT_SOURCE_CHANGED');
      bytes += Number(stat.size);
      if (stat.size > BigInt(NDSC_SNAPSHOT_MAX_BLOB_BYTES) || bytes > NDSC_SNAPSHOT_MAX_BYTES ||
          candidates.length >= NDSC_SNAPSHOT_MAX_FILES) throw fault('SNAPSHOT_TOO_LARGE');
      candidates.push({ path, stat });
    }
  }
  await scan('');
  return candidates.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
}

async function* stableSource(root: string, candidate: Candidate) {
  const source = join(root, candidate.path);
  if (await realpath(source) !== source) throw fault('SNAPSHOT_SOURCE_CHANGED');
  const handle = await open(source, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const match = (stat: BigIntStats) => stat.isFile() && signature(stat) === signature(candidate.stat);
    if (!match(await handle.stat({ bigint: true }))) throw fault('SNAPSHOT_SOURCE_CHANGED');
    const buffer = Buffer.allocUnsafe(128 * 1024);
    let read = 0;
    while (read < Number(candidate.stat.size)) {
      const { bytesRead } = await handle.read(buffer, 0, Math.min(buffer.length, Number(candidate.stat.size) - read), read);
      if (bytesRead === 0) throw fault('SNAPSHOT_SOURCE_CHANGED');
      read += bytesRead;
      yield buffer.subarray(0, bytesRead);
    }
    if (!match(await handle.stat({ bigint: true }))) throw fault('SNAPSHOT_SOURCE_CHANGED');
  } finally { await handle.close(); }
}

export async function captureNdscTeamSnapshot(options: {
  dataRoot: string; sourceRoot: string; operationId: string;
  project: Omit<NdscSnapshotProject, 'coverFile'> & { id: string; coverFile?: string | null };
  readHistory: () => SnapshotHistory | Promise<SnapshotHistory>;
  isStable?: () => boolean;
  terminal?: SnapshotHistoryLookups['terminal'];
  artifactPath?: SnapshotHistoryLookups['artifactPath'];
  frozenPreview?: (ref: ChatArtifactRef) => FrozenSnapshotPreview | null;
  coverRenderer?: ChatArtifactCoverRenderer | null;
}): Promise<NdscSnapshotManifest> {
  const { dataRoot, operationId, project } = options;
  const stage = ndscSnapshotStage(dataRoot, operationId);
  if ((await lstat(options.sourceRoot)).isSymbolicLink()) throw fault('SNAPSHOT_INVALID_ROOT');
  const root = await realpath(options.sourceRoot);
  const before = await inventory(root);
  const history = await options.readHistory();
  const historyStamp = JSON.stringify(history);
  await mkdir(dirname(stage), { recursive: true, mode: 0o700 });
  await mkdir(stage, { mode: 0o700 });
  try {
    let total = 0;
    async function stageBlock(body: AsyncIterable<Uint8Array>, expectedBytes: number, max: number) {
      const temporary = join(stage, 'pending-' + randomUUID());
      const handle = await open(temporary, 'wx', 0o600);
      const hash = createHash('sha256');
      let bytes = 0;
      try {
        for await (const chunk of body) {
          bytes += chunk.byteLength;
          if (bytes > expectedBytes || bytes > max) throw fault('SNAPSHOT_SOURCE_CHANGED');
          hash.update(chunk);
          await handle.writeFile(chunk);
        }
        if (bytes !== expectedBytes) throw fault('SNAPSHOT_SOURCE_CHANGED');
        total += bytes;
        if (total > NDSC_SNAPSHOT_MAX_BYTES) throw fault('SNAPSHOT_TOO_LARGE');
        await handle.sync();
      } finally { await handle.close(); }
      const sha256 = hash.digest('hex');
      await rename(temporary, ndscSnapshotStage(dataRoot, operationId, sha256));
      return { sha256, bytes };
    }
    const files = new Map<string, NdscSnapshotFile>();
    for (const candidate of before) {
      files.set(candidate.path, { path: candidate.path,
        ...await stageBlock(stableSource(root, candidate), Number(candidate.stat.size), NDSC_SNAPSHOT_MAX_BLOB_BYTES) });
    }
    const frozen = new Map<string, NdscSnapshotFile>();
    for (const conversation of history) {
      for (const message of conversation.messages) {
        for (const ref of message.artifactRefs ?? []) {
          if (frozen.has(ref.id)) continue;
          const preview = options.frozenPreview?.(ref);
          if (!preview || preview.bytes > NDSC_SNAPSHOT_MAX_BLOB_BYTES ||
              !isNdscSnapshotDigest(preview.sha256) || !/^[a-z0-9]{1,8}$/u.test(preview.extension)) continue;
          const path = `ndsc-snapshot-history/${preview.sha256}.${preview.extension}`;
          const existing = files.get(path);
          if (existing && existing.sha256 !== preview.sha256) throw fault('SNAPSHOT_INVALID_PATH');
          if (existing) { frozen.set(ref.id, existing); continue; }
          if (files.size >= NDSC_SNAPSHOT_MAX_FILES) throw fault('SNAPSHOT_TOO_LARGE');
          const block = await stageBlock(preview.body(), preview.bytes, NDSC_SNAPSHOT_MAX_BLOB_BYTES);
          if (block.sha256 !== preview.sha256) throw fault('SNAPSHOT_SOURCE_CHANGED');
          const file = { path, ...block };
          files.set(path, file);
          frozen.set(ref.id, file);
        }
      }
    }
    const fileRef = (file: NdscSnapshotFile | undefined) => file && ({ path: file.path, sha256: file.sha256 });
    const timeline = projectSnapshotTimeline(project.id, history, {
      file: (path) => fileRef(files.get(path)),
      artifact: (ref) => fileRef(frozen.get(ref.id)),
      ...(options.artifactPath ? { artifactPath: options.artifactPath } : {}),
      ...(options.terminal ? { terminal: options.terminal } : {}),
    });
    const encoded = Buffer.from(JSON.stringify(timeline));
    if (encoded.byteLength > NDSC_SNAPSHOT_MAX_TIMELINE_BYTES) throw fault('SNAPSHOT_TOO_LARGE');
    const timelineBlock = await stageBlock((async function* () { yield encoded; })(), encoded.byteLength, NDSC_SNAPSHOT_MAX_TIMELINE_BYTES);
    let coverFile = project.coverFile && files.has(project.coverFile) ? project.coverFile : null;
    if (options.coverRenderer && files.size < NDSC_SNAPSHOT_MAX_FILES) {
      const candidates = [...files.values()].filter(({ path, bytes }) =>
        !path.startsWith(snapshotHistoryPath) && bytes > 0 && bytes <= NDSC_COVER_MAX_BYTES);
      const entry = pickSnapshotCover(candidates, project, mimeFor);
      if (entry) {
        const image = await renderNdscProjectCover(options.coverRenderer, entry, files,
          (file) => readFile(ndscSnapshotStage(dataRoot, operationId, file.sha256)));
        if (image?.byteLength && image.byteLength <= NDSC_COVER_MAX_BYTES && total + image.byteLength <= NDSC_SNAPSHOT_MAX_BYTES) {
          const block = await stageBlock((async function* () { yield image; })(), image.byteLength, NDSC_COVER_MAX_BYTES);
          coverFile = snapshotCoverPath(block.sha256);
          files.set(coverFile, { path: coverFile, ...block });
        }
      }
    }
    const afterHistory = await options.readHistory();
    const after = await inventory(root);
    if (JSON.stringify(afterHistory) !== historyStamp || before.length !== after.length ||
        before.some((candidate, index) => candidate.path !== after[index]?.path || signature(candidate.stat) !== signature(after[index]!.stat))
        || options.isStable?.() === false) throw fault('SNAPSHOT_SOURCE_CHANGED');
    const { name, kind, entryFile, createdAt, updatedAt } = project;
    const manifest = readNdscSnapshotManifest({ schema: 1,
      project: { name: redactPromptText(name), kind, entryFile: entryFile && files.has(entryFile) ? entryFile : null,
        coverFile, createdAt, updatedAt },
      files: [...files.values()], timeline: timelineBlock,
    });
    if (!manifest || !readNdscSnapshotTimeline(timeline, manifest)) throw fault('SNAPSHOT_INVALID_MANIFEST');
    for (const directory of [stage, dirname(stage), dirname(dirname(stage)), dataRoot]) {
      const handle = await open(directory, 'r');
      try { await handle.sync(); } finally { await handle.close(); }
    }
    return manifest;
  } catch (error) {
    await rm(stage, { recursive: true, force: true });
    throw error;
  }
}
