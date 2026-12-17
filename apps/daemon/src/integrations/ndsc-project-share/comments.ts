import { randomUUID } from 'node:crypto';
import type Database from 'better-sqlite3';
import type { CollabCloudComment, PreviewComment } from '@open-design/contracts';
import { ensureProjectCommentAnchorConversation, getProjectPreviewComment, listProjectPreviewComments, mergeSyncedPreviewComment } from '../../db.js';
import { createNdscShareClient, NdscShareError } from './client.js';
import type { createNdscPublication, NdscLocalShare } from './publication.js';

type Publication = ReturnType<typeof createNdscPublication>;
type Job = { projectId: string; sourcePath: string; operationId: string; commentId: string;
  body: string; anchor: Record<string, unknown> | null; deleted: boolean; wire: string | null };
type RemoteComment = { commentId: string; authorId: string; authorName: string; body: string;
  anchor: Record<string, unknown> | null; deleted: boolean; version: number; createdAt: number; updatedAt: number };
type LiveRow = NdscLocalShare & { state: Extract<NdscLocalShare['state'], { status: 'active' }> };

function isLive(row: NdscLocalShare): row is LiveRow { return row.state.status === 'active'; }

export function createNdscCommentSync(db: Database.Database, publication: Publication,
  onMerged: (projectId: string) => void, client = createNdscShareClient()) {
  db.exec(`CREATE TABLE IF NOT EXISTS ndsc_share_comment_jobs (
    project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
    source_path TEXT NOT NULL, operation_id TEXT PRIMARY KEY, comment_id TEXT NOT NULL,
    body TEXT NOT NULL, anchor TEXT, deleted INTEGER NOT NULL, wire TEXT);
    CREATE TABLE IF NOT EXISTS ndsc_share_comment_versions (
      share_id TEXT NOT NULL, comment_id TEXT NOT NULL, version INTEGER NOT NULL,
      PRIMARY KEY(share_id, comment_id));
    CREATE TABLE IF NOT EXISTS ndsc_share_comment_cursors (
      share_id TEXT PRIMARY KEY, cursor INTEGER NOT NULL);`);
  const add = db.prepare(`INSERT INTO ndsc_share_comment_jobs
    (project_id,source_path,operation_id,comment_id,body,anchor,deleted) VALUES(?,?,?,?,?,?,?)`);
  const list = db.prepare<[string, string], Omit<Job, 'anchor'> & { anchor: string | null }>(`
    SELECT project_id AS projectId, source_path AS sourcePath, operation_id AS operationId,
    comment_id AS commentId, body, anchor, deleted, wire FROM ndsc_share_comment_jobs
    WHERE project_id=? AND source_path=? ORDER BY rowid LIMIT 100`);
  const known = db.prepare<[string, string], { version: number }>(
    'SELECT version FROM ndsc_share_comment_versions WHERE share_id=? AND comment_id=?');
  const remember = db.prepare(`INSERT INTO ndsc_share_comment_versions VALUES(?,?,?)
    ON CONFLICT(share_id,comment_id) DO UPDATE SET version=max(version,excluded.version)`);
  const cursorRead = db.prepare<[string], { cursor: number }>('SELECT cursor FROM ndsc_share_comment_cursors WHERE share_id=?');
  const cursorWrite = db.prepare(`INSERT INTO ndsc_share_comment_cursors VALUES(?,?)
    ON CONFLICT(share_id) DO UPDATE SET cursor=excluded.cursor`);
  const remove = db.prepare('DELETE FROM ndsc_share_comment_jobs WHERE operation_id=?');
  const recordWire = db.prepare('UPDATE ndsc_share_comment_jobs SET wire=? WHERE operation_id=?');
  const hasJob = db.prepare('SELECT 1 FROM ndsc_share_comment_jobs WHERE project_id=? AND source_path=? AND comment_id=? LIMIT 1');
  const projectIds = db.prepare<[], { projectId: string }>('SELECT DISTINCT project_id AS projectId FROM ndsc_local_shares');
  const active = new Map<string, { controller: AbortController; token: string }>();
  const running = new Map<string, Promise<void>>();
  let closed = false;

  function enqueue(comment: PreviewComment, deleted: boolean, historical = false) {
    const row = publication.read({ projectId: comment.projectId, sourcePath: comment.filePath });
    if (!row || row.state.status === 'none' || (!deleted && !comment.note.trim())) return;
    const anchor = deleted ? null : JSON.stringify({
      elementId: comment.elementId, selector: comment.selector, label: comment.label,
      text: comment.text, htmlHint: comment.htmlHint, position: comment.position,
      ...(historical ? { __ndscHistorical: true } : {}),
    });
    add.run(comment.projectId, comment.filePath, randomUUID(), comment.id, deleted ? '' : comment.note, anchor, Number(deleted));
  }
  function backfill(row: NdscLocalShare) {
    if (!isLive(row)) return;
    const current = publication.sessionFor(row.projectId).session.actorId;
    db.transaction(() => {
      for (const comment of listProjectPreviewComments(db, row.projectId)) {
        if (comment.filePath !== row.sourcePath || (comment.authorMemberId && comment.authorMemberId !== current) ||
            comment.authorAppUserId ||
            known.get(row.state.shareId, comment.id) || hasJob.get(row.projectId, row.sourcePath, comment.id)) continue;
        enqueue(comment, false, !comment.authorMemberId);
      }
    })();
  }
  function remoteTarget(row: LiveRow, item: RemoteComment, isSelf: boolean): CollabCloudComment | null {
    if (!item || typeof item.commentId !== 'string' || typeof item.authorId !== 'string' ||
        typeof item.body !== 'string' || !Number.isSafeInteger(item.version)) return null;
    const anchor = item.anchor;
    const string = (field: string, fallback: string) => typeof anchor?.[field] === 'string'
      ? String(anchor[field]).slice(0, 2048) || fallback : fallback;
    const selector = string('selector', 'body');
    const box = anchor?.position as Record<string, unknown> | undefined;
    const dimension = (key: string) => typeof box?.[key] === 'number' && Number.isFinite(box[key]) ? Number(box[key]) : 0;
    return {
      id: item.commentId, projectId: row.projectId, conversationId: '', memberId: item.authorId,
      seq: item.version, filePath: row.sourcePath, note: item.body, selector,
      elementId: string('elementId', 'ndsc-' + item.commentId), label: string('label', 'Comment'),
      text: string('text', ''), htmlHint: string('htmlHint', ''),
      position: { x: dimension('x'), y: dimension('y'), width: dimension('width'), height: dimension('height') },
      authorKind: isSelf ? 'member' : 'user', ...(isSelf ? {} : { authorAppUserId: item.authorId }),
      authorDisplayName: item.authorName, status: 'open', createdAt: item.createdAt,
      updatedAt: item.updatedAt, deleted: item.deleted,
    };
  }
  async function synchronize(row: LiveRow) {
    const { session, binding } = publication.sessionFor(row.projectId);
    for (const job of list.all(row.projectId, row.sourcePath)) {
      const currentVersion = known.get(row.state.shareId, job.commentId)?.version ?? 0;
      if (job.deleted && currentVersion === 0 && !job.wire) { remove.run(job.operationId); continue; }
      const anchor: Record<string, unknown> | null = job.anchor ? JSON.parse(job.anchor) : null;
      const historical = anchor?.__ndscHistorical === true && currentVersion === 0;
      if (anchor) delete anchor.__ndscHistorical;
      const wire = job.wire ?? JSON.stringify({
        operationId: job.operationId, commentId: job.commentId, expectedVersion: currentVersion,
        ...(job.deleted ? { operation: 'delete' } : { operation: 'upsert', body: job.body,
          anchor, ...(historical ? { historical: true } : {}) }),
      });
      if (!job.wire) recordWire.run(wire, job.operationId);
      try {
        await client.collaboration(session, binding.workspaceId, row.state.shareId, 'comments', undefined,
          { method: 'POST', headers: { 'content-type': 'application/json' }, body: wire });
        db.transaction(() => {
          remember.run(row.state.shareId, job.commentId, Number(JSON.parse(wire).expectedVersion) + 1);
          remove.run(job.operationId);
        })();
      } catch (error) {
        if (error instanceof NdscShareError && [400, 409, 422].includes(error.status)) {
          remove.run(job.operationId);
          continue;
        }
        throw error;
      }
    }

    let cursor = cursorRead.get(row.state.shareId)?.cursor ?? 0;
    for (let page = 0; page < 10; page++) {
      const response = await client.collaboration(session, binding.workspaceId, row.state.shareId, 'comments', cursor);
      const batch = await response.json() as { cursor: number; more: boolean; items: RemoteComment[] };
      if (!Number.isSafeInteger(batch.cursor) || batch.cursor < cursor || !Array.isArray(batch.items)) return;
      const changed = db.transaction(() => {
        let changed = false;
        for (const item of batch.items) {
          const target = remoteTarget(row, item, session.actorId === item?.authorId);
          if (!target || hasJob.get(row.projectId, row.sourcePath, target.id)) continue;
          const previous = getProjectPreviewComment(db, row.projectId, target.id);
          if (previous && previous.filePath !== row.sourcePath) continue;
          if (previous?.sourceFileId) target.sourceFileId = previous.sourceFileId;
          remember.run(row.state.shareId, target.id, item.version);
          const anchor = ensureProjectCommentAnchorConversation(db, row.projectId);
          if (anchor && mergeSyncedPreviewComment(db, row.projectId, anchor.conversationId, target,
            { stream: 'ndsc:' + row.state.shareId }) === 'changed') changed = true;
        }
        cursorWrite.run(row.state.shareId, batch.cursor);
        return changed;
      })();
      if (changed) onMerged(row.projectId);
      cursor = batch.cursor;
      if (!batch.more) break;
    }
  }
  function pull(row: LiveRow): Promise<void> {
    const existing = running.get(row.state.shareId);
    if (existing) return existing;
    const task = synchronize(row).finally(() => running.delete(row.state.shareId));
    running.set(row.state.shareId, task);
    return task;
  }
  async function watch(row: LiveRow, signal: AbortSignal) {
    while (!signal.aborted) {
      try {
        const { session, binding } = publication.sessionFor(row.projectId);
        const response = await client.collaboration(session, binding.workspaceId, row.state.shareId, 'events',
          cursorRead.get(row.state.shareId)?.cursor ?? 0, { signal });
        const reader = response.body?.getReader();
        if (!reader) return;
        try {
          for (;;) {
            const chunk = await reader.read();
            if (chunk.done) break;
            await pull(row).catch(() => undefined);
          }
        } finally { reader.releaseLock(); }
      } catch {}
      if (!signal.aborted) await new Promise(resolve => setTimeout(resolve, 3000).unref());
    }
  }
  function projectRefs() {
    return projectIds.all().flatMap(({ projectId }) => publication.rows(projectId)).filter(isLive);
  }
  function schedule() {
    if (closed) return;
    const retained = new Set<string>();
    for (const row of projectRefs()) {
      try {
        const { session } = publication.sessionFor(row.projectId);
        retained.add(row.state.shareId);
        const previous = active.get(row.state.shareId);
        if (previous?.token !== session.token) {
          previous?.controller.abort();
          const controller = new AbortController();
          active.set(row.state.shareId, { controller, token: session.token });
          void watch(row, controller.signal);
        }
        backfill(row);
        void pull(row).catch(() => undefined);
      } catch {}
    }
    for (const [shareId, connection] of active) {
      if (!retained.has(shareId)) { connection.controller.abort(); active.delete(shareId); }
    }
  }
  const freshness = setInterval(schedule, 3000).unref();
  return {
    enqueue, backfill, schedule,
    pullProject: async (projectId: string) => {
      for (const row of publication.rows(projectId).filter(isLive)) await pull(row);
    },
    close() {
      closed = true;
      clearInterval(freshness);
      for (const connection of active.values()) connection.controller.abort();
      active.clear();
    },
  };
}
