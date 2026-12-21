import type Database from 'better-sqlite3';
import type { ChatMessage } from '@open-design/contracts';
import { getProject, listConversations, listMessages } from '../../db.js';
import { ensureProject } from '../../projects.js';
import type { ChatArtifactBlobStore } from '../../chat-artifacts/blob-store.js';
import type { ChatArtifactCoverRenderer } from '../../chat-artifacts/cover.js';
import { getChatArtifactBlob, getChatArtifactSnapshot, getWorkspaceArtifact } from '../../chat-artifacts/store.js';
import { captureNdscTeamSnapshot } from './capture.js';
import type { SnapshotHistoryLookups } from './timeline.js';

const rasterExtensions = new Map([
  ['image/png', 'png'], ['image/jpeg', 'jpg'], ['image/webp', 'webp'], ['image/gif', 'gif'], ['image/avif', 'avif'],
]);

export function createDaemonSnapshotCapture(options: {
  db: Database.Database;
  projectsRoot: string;
  dataRoot: string;
  blobs: ChatArtifactBlobStore;
  terminal: NonNullable<SnapshotHistoryLookups['terminal']>;
  coverRenderer?: ChatArtifactCoverRenderer | null;
}) {
  const { db, dataRoot, projectsRoot } = options;
  function projectProjection(projectId: string) {
    const row = getProject(db, projectId);
    if (!row || row.metadata?.baseDir) return null;
    return { id: projectId, name: row.name, kind: typeof row.metadata?.kind === 'string' ? row.metadata.kind : null,
      entryFile: typeof row.metadata?.entryFile === 'string' ? row.metadata.entryFile : null,
      coverFile: typeof row.metadata?.coverFile === 'string' ? row.metadata.coverFile : null,
      createdAt: row.createdAt, updatedAt: row.updatedAt };
  }
  return async (projectId: string, operationId: string, isStable: () => boolean) => {
    const project = projectProjection(projectId);
    if (!project) throw Object.assign(new Error('SNAPSHOT_INVALID_ROOT'), { code: 'SNAPSHOT_INVALID_ROOT' });
    const sourceRoot = await ensureProject(projectsRoot, projectId);
    return captureNdscTeamSnapshot({
      dataRoot, sourceRoot, operationId, project, terminal: options.terminal, coverRenderer: options.coverRenderer ?? null,
      isStable: () => isStable() && JSON.stringify(projectProjection(projectId)) === JSON.stringify(project),
      readHistory: () => db.transaction(() => listConversations(db, projectId).map((conversation) => ({
        id: String(conversation.id), title: String(conversation.title ?? ''),
        messages: listMessages(db, String(conversation.id)) as unknown as ChatMessage[],
      })))(),
      artifactPath(ref) {
        const file = ref.workspaceArtifactId ? getWorkspaceArtifact(db, ref.workspaceArtifactId) : null;
        return file?.projectId === projectId ? file.currentPath ?? undefined : undefined;
      },
      frozenPreview(ref) {
        const snapshot = ref.snapshotId ? getChatArtifactSnapshot(db, ref.snapshotId) : null;
        if (!snapshot || snapshot.projectId !== projectId || snapshot.captureState !== 'ready') return null;
        const digest = snapshot.thumbnailDigest ?? (ref.kind === 'image' ? snapshot.contentDigest : null);
        const blob = digest ? getChatArtifactBlob(db, digest) : null;
        if (!blob) return null;
        const extension = rasterExtensions.get(blob.mime ?? (snapshot.thumbnailDigest ? 'image/png' : ''));
        return extension ? { sha256: blob.digest, bytes: blob.byteSize, extension,
          body: () => options.blobs.createBlobReadStream(blob.storageKey) } : null;
      },
    });
  };
}
