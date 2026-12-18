import { fetchProjectPreviewBaseHref } from '../../providers/registry';
import { buildSrcdoc } from '../../runtime/srcdoc';
import { useNdscProjectScope } from './useNdscWorkspace';

export function useNdscDesignThumbnailScope(enabled: boolean): string | null {
  const scope = useNdscProjectScope();
  return enabled && scope ? JSON.stringify([scope.actorId, scope.workspaceId]) : null;
}

export async function buildNdscDesignFileThumbnail(
  projectId: string,
  fileName: string,
  source: Promise<string | null>,
): Promise<string | null> {
  const [html, scope] = await Promise.all([source, fetchProjectPreviewBaseHref(projectId, fileName)]);
  if (html === null || !scope) return null;
  return buildSrcdoc(html, { baseHref: scope.href, motionPreview: true });
}
