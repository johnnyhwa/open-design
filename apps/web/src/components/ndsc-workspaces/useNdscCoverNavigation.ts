import { useNdscProjectScope } from './useNdscWorkspace';

export function useNdscCoverNavigation(src: string): string {
  const scope = useNdscProjectScope();
  if (!scope || !/^\/api\/projects\/[^/?#]+\/raw\/[^?#]+/u.test(src)) return src;
  const url = new URL(src, 'http://open-design.local');
  if (url.searchParams.has('workspaceId') || url.searchParams.has('workspaceMemberId') ||
      url.searchParams.has('odPreviewBridge')) return src;
  url.searchParams.append('odPreviewBridge', 'cover');
  return url.pathname + url.search + url.hash;
}
