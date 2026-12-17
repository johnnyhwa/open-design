import { randomUUID } from 'node:crypto';
import { isNdscSnapshotId, isNdscSnapshotPath, type PreviewComment } from '@open-design/contracts';
import { NdscTeamSnapshotError } from './client.js';
import { createNdscMirrorClient } from './mirror-client.js';
import type { createNdscSnapshotMirrors } from './mirror.js';

type View = Awaited<ReturnType<ReturnType<typeof createNdscSnapshotMirrors>['authorize']>>;
type Wire = {
  commentId: string; authorId: string; authorName: string; body: string;
  anchor: { path: string; selector: string } | null; version: number; createdAt: number; updatedAt: number;
  anchorResolved: boolean; deleted: boolean; canEdit: boolean; canDelete: boolean;
};
const bad = () => new NdscTeamSnapshotError(400, 'SNAPSHOT_INVALID_COMMENT');
const missing = () => new NdscTeamSnapshotError(404, 'SNAPSHOT_COMMENT_NOT_FOUND');

export function createMirrorComments(client: Pick<ReturnType<typeof createNdscMirrorClient>, 'commentRequest'> = createNdscMirrorClient(),
  checkCurrent?: (view: View) => void) {
  async function request(view: View, mutation?: object) {
    const { workspaceId, teamProjectId, versionId } = view.entry;
    checkCurrent?.(view);
    const response = await client.commentRequest(view.session, workspaceId, teamProjectId, versionId, mutation);
    checkCurrent?.(view);
    return response;
  }
  async function list(view: View): Promise<Wire[]> {
    const data = await (await request(view)).json() as { items?: Wire[] } | null;
    if (!Array.isArray(data?.items)) throw new NdscTeamSnapshotError(502, 'SNAPSHOT_INVALID_RESPONSE');
    return data.items.filter((item) => !item.deleted && isNdscSnapshotId(item.commentId) &&
      Number.isSafeInteger(item.version) && item.version > 0);
  }
  function project(view: View, conversationId: string, item: Wire): PreviewComment {
    return { id: item.commentId, projectId: view.entry.id, conversationId,
      filePath: item.anchor?.path ?? '', selector: item.anchor?.selector ?? '', elementId: '', label: '', text: '',
      htmlHint: '', position: { x: 0, y: 0, width: 0, height: 0 }, note: item.body,
      status: 'open', createdAt: item.createdAt, updatedAt: item.updatedAt, authorMemberId: item.authorId,
      authorDisplayName: item.authorName, anchorState: item.anchorResolved ? 'anchored' : 'lost' };
  }
  return {
    async read(view: View, conversationId: string) {
      return (await list(view)).map((item) => project(view, conversationId, item));
    },
    async upsert(view: View, conversationId: string, input: { id?: unknown; note?: unknown; target?: unknown; attachments?: unknown }) {
      if (typeof input.note !== 'string' || !input.note.trim() || input.note.length > 10_000 ||
          (input.attachments !== undefined && (!Array.isArray(input.attachments) || input.attachments.length))) throw bad();
      if (input.id !== undefined && !isNdscSnapshotId(input.id)) throw bad();
      const current = input.id ? (await list(view)).find((item) => item.commentId === input.id) : undefined;
      if (input.id && !current) throw missing();
      if (current && !current.canEdit) throw new NdscTeamSnapshotError(403, 'SNAPSHOT_COMMENT_FORBIDDEN');
      const target = input.target as { filePath?: unknown; selector?: unknown } | null | undefined;
      const anchor = current ? current.anchor : target ? {
        path: target.filePath, selector: target.selector,
      } : null;
      if (anchor && (!isNdscSnapshotPath(anchor.path) || typeof anchor.selector !== 'string' ||
          !anchor.selector.trim() || anchor.selector.length > 2048)) throw bad();
      const commentId = current?.commentId ?? randomUUID();
      await request(view, { operation: 'upsert', operationId: randomUUID(), commentId,
        expectedVersion: current?.version ?? 0, body: input.note.trim(), anchor });
      const result = (await list(view)).find((item) => item.commentId === commentId);
      if (!result) throw missing();
      return project(view, conversationId, result);
    },
    async remove(view: View, commentId: string) {
      if (!isNdscSnapshotId(commentId)) throw bad();
      const current = (await list(view)).find((item) => item.commentId === commentId);
      if (!current) throw missing();
      if (!current.canDelete) throw new NdscTeamSnapshotError(403, 'SNAPSHOT_COMMENT_FORBIDDEN');
      await request(view, { operation: 'delete', operationId: randomUUID(), commentId, expectedVersion: current.version });
    },
  };
}
