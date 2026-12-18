import { isAbsolute, relative, resolve, sep } from 'node:path';
import { realpath } from 'node:fs/promises';
import type { NdscAssetKind } from '@open-design/contracts';

type Candidate = { path: string; allowed: boolean } | null;
type SourceScope = { workspaceId: string; workspaceMemberId: string };
type Binding = {
  workspaceId?: unknown;
  createdByWorkspaceMemberId?: unknown;
  visibility?: unknown;
  resourceState?: unknown;
};
type Membership = SourceScope & { memberStatus: string; lifecycleState: string };

export function ndscPersonalAssetSource(options: {
  roots: Record<NdscAssetKind, string>;
  lookup(kind: NdscAssetKind, id: string, scope: SourceScope | null): Promise<Candidate>;
  binding(kind: NdscAssetKind, id: string): Binding | undefined;
  readMemberships(): Promise<readonly Membership[]>;
}) {
  return async (kind: NdscAssetKind, id: string) => {
    const binding = options.binding(kind, id);
    let scope: SourceScope | null = null;
    if (binding) {
      const { workspaceId, createdByWorkspaceMemberId, visibility, resourceState } = binding;
      if (kind !== 'skill' || visibility !== 'personal' || resourceState !== 'active'
          || typeof workspaceId !== 'string' || !workspaceId
          || typeof createdByWorkspaceMemberId !== 'string' || !createdByWorkspaceMemberId) return null;
      const memberships = await options.readMemberships();
      if (!memberships.some((membership) =>
        membership.workspaceId === workspaceId
        && membership.workspaceMemberId === createdByWorkspaceMemberId
        && membership.memberStatus === 'active'
        && membership.lifecycleState !== 'deleted'
        && membership.lifecycleState !== 'deleting',
      )) return null;
      scope = { workspaceId, workspaceMemberId: createdByWorkspaceMemberId };
    }
    const candidate = await options.lookup(kind, id, scope);
    if (!candidate?.allowed) return null;
    try {
      const [root, canonical] = await Promise.all([realpath(options.roots[kind]), realpath(candidate.path)]);
      const subpath = relative(root, canonical);
      if (!subpath || subpath === '..' || subpath.startsWith('..' + sep) || isAbsolute(subpath) ||
          canonical !== resolve(root, relative(options.roots[kind], candidate.path))) return null;
      return canonical;
    } catch { return null; }
  };
}
