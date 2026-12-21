import { randomUUID } from 'node:crypto';
import { constants, lstatSync, renameSync } from 'node:fs';
import { chmod, copyFile, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type Database from 'better-sqlite3';
import type { NdscSnapshotDownload, NdscSnapshotLocalSyncOptions, NdscSnapshotReceipt } from '@open-design/contracts';
import { getProject, insertConversation, insertProject, listConversations, updateConversation, updateProject, upsertMessage } from '../../db.js';
import { bindNdscProject, type NdscProjectBinding } from '../ndsc-workspaces/project-bindings.js';
import { NdscTeamSnapshotError } from './client.js';
import { mirrorMessage } from './mirror-transcript.js';
import type { createNdscSnapshotMirrors } from './mirror.js';
import { isSnapshotCoverFile } from './project-cover.js';

const conflict = () => new NdscTeamSnapshotError(409, 'SNAPSHOT_DOWNLOAD_CONFLICT');
const changed = () => new NdscTeamSnapshotError(409, 'SNAPSHOT_CHANGED');

export function createNdscSnapshotDownload({ db, projectsRoot, mirrors, adopt, replacement }: {
  db: Database.Database;
  projectsRoot: string;
  mirrors: Pick<ReturnType<typeof createNdscSnapshotMirrors>, 'open' | 'view'>;
  adopt(projectId: string, snapshot: NdscSnapshotReceipt): void;
  replacement?: { backupRoot: string; begin(projectId: string, snapshot: NdscSnapshotReceipt, options?: NdscSnapshotLocalSyncOptions): { commit(): void; release(): void } };
}) {
  const busy = new Set<string>();
  const conversationOwner = db.prepare<[string], { projectId: string }>('SELECT project_id AS projectId FROM conversations WHERE id = ?');
  const messageOwner = db.prepare<[string], { conversationId: string }>('SELECT conversation_id AS conversationId FROM messages WHERE id = ?');

  return async (sourceId: string, binding: NdscProjectBinding, snapshot: NdscSnapshotReceipt,
    verifyHead: () => Promise<void>, options?: NdscSnapshotLocalSyncOptions): Promise<NdscSnapshotDownload> => {
    const existing = getProject(db, sourceId);
    if (Boolean(existing) !== Boolean(replacement) || existing?.metadata?.baseDir || busy.has(sourceId)) throw conflict();
    const update = replacement?.begin(sourceId, snapshot, options);
    busy.add(sourceId);
    let stage: string | undefined;
    let installed = false;
    let committed = false;
    let backup: string | undefined;
    let movedOriginal = false;
    const target = join(projectsRoot, sourceId);
    try {
      const { id } = await mirrors.open(binding.workspaceId, snapshot.teamProjectId);
      const { entry, root, timeline } = await mirrors.view(id, binding.workspaceId);
      if (entry.publisherId !== binding.creatorId || entry.versionId !== snapshot.versionId ||
          entry.generation !== snapshot.generation) throw changed();
      await mkdir(projectsRoot, { recursive: true });
      stage = await mkdtemp(join(projectsRoot, '.ndsc-download-'));
      const cover = entry.manifest.project.coverFile;
      const generatedCover = entry.manifest.files.find((file) => file.path === cover && isSnapshotCoverFile(file));
      for (const { path } of entry.manifest.files) {
        if (path === generatedCover?.path) continue;
        const destination = join(stage, path);
        await mkdir(dirname(destination), { recursive: true });
        await copyFile(join(root, path), destination, constants.COPYFILE_EXCL);
        await chmod(destination, 0o600);
      }
      if (replacement) {
        await mkdir(replacement.backupRoot, { recursive: true });
        backup = join(await mkdtemp(join(replacement.backupRoot, `${sourceId}-`)), 'files');
        await writeFile(join(dirname(backup), 'project.json'), JSON.stringify({ project: existing, conversations: listConversations(db, sourceId) }),
          { flag: 'wx', mode: 0o600 });
      }
      await verifyHead();
      if (Boolean(getProject(db, sourceId)) !== Boolean(existing) || (!existing && lstatSync(target, { throwIfNoEntry: false }))) throw conflict();
      db.transaction((stagingDirectory: string) => {
        const { name, kind, entryFile, coverFile, createdAt, updatedAt } = entry.manifest.project;
        const metadata = { ...existing?.metadata, kind: kind ?? undefined, entryFile: entryFile ?? undefined,
          coverFile: generatedCover ? undefined : coverFile ?? undefined };
        if (existing) updateProject(db, sourceId, { name, updatedAt, metadata });
        else {
          insertProject(db, { id: sourceId, name, createdAt, updatedAt, metadata });
          bindNdscProject(db, sourceId, binding);
        }
        for (const conversation of timeline.conversations) {
          const owner = conversationOwner.get(conversation.id);
          if (owner && (!existing || owner.projectId !== sourceId)) throw conflict();
          if (owner) updateConversation(db, conversation.id, { title: conversation.title, updatedAt });
          else insertConversation(db, { id: conversation.id, projectId: sourceId, title: conversation.title, createdAt, updatedAt });
          for (const message of conversation.messages) {
            const owner = messageOwner.get(message.id);
            if (owner && (!existing || owner.conversationId !== conversation.id)) throw conflict();
            if (owner) continue;
            upsertMessage(db, conversation.id, mirrorMessage({ ...entry, id: sourceId }, message));
          }
        }
        if (!existing && !timeline.conversations.length) insertConversation(db, { id: randomUUID(), projectId: sourceId, createdAt, updatedAt });
        if (update) update.commit();
        else adopt(sourceId, snapshot);
        if (backup) {
          renameSync(target, backup);
          movedOriginal = true;
        }
        renameSync(stagingDirectory, target);
        installed = true;
      })(stage);
      committed = true;
      return { id: sourceId, snapshot };
    } finally {
      try {
        if (installed && !committed) await rm(target, { recursive: true, force: true });
        if (backup && !committed) {
          if (movedOriginal) renameSync(backup, target);
          await rm(dirname(backup), { recursive: true, force: true });
        }
        if (stage) await rm(stage, { recursive: true, force: true });
      } finally {
        update?.release();
        busy.delete(sourceId);
      }
    }
  };
}
