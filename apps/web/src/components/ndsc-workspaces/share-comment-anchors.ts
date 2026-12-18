import { isNdscShareCommentAnchor } from '@open-design/contracts';
import type { CommentAnchorResolution, PreviewCommentSnapshot } from '../../comments/anchor';
import type { PreviewComment } from '../../types';

export { isNdscShareCommentAnchor };

export function ndscShareAnchorsForFile(comments: PreviewComment[], filePath: string) {
  const anchors = comments.filter(comment => comment.filePath === filePath && isNdscShareCommentAnchor(comment))
    .map(({ elementId, selector }) => ({ elementId, selector }));
  return anchors.length ? anchors : undefined;
}

export function resolveNdscShareCommentAnchor(
  comment: PreviewComment,
  liveTargets: Map<string, PreviewCommentSnapshot>,
): CommentAnchorResolution {
  const target = liveTargets.get(comment.elementId);
  return target?.filePath === comment.filePath && target.selector === comment.selector
    ? { state: 'anchored', snapshot: target }
    : { state: 'lost', snapshot: null };
}
