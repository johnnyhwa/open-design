export type NdscWorkspaceRole = 'admin' | 'member';
export interface NdscWorkspace {
  id: string;
  name: string;
  role: NdscWorkspaceRole;
}

export interface NdscProjectScope {
  kind: 'ndsc';
  workspaceId: string;
}

export type NdscWorkspaceSelection = { kind: 'local' } | NdscProjectScope;

export interface NdscWorkspaceDirectory {
  items: NdscWorkspace[];
  managementUrl?: string;
}

export const NDSC_WORKSPACE_HEADER = 'X-OD-NDSC-Workspace';

export function isNdscWorkspaceId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
}
