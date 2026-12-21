import { isNdscWorkspaceId, type NdscWorkspaceDirectory, type NdscWorkspaceSelection } from '@open-design/contracts';
import type { Project } from '../../types';

const base = '/api/account/workspaces';

export function ndscCatalogProjectWorkspaceId(project: Project): string | null {
  return 'ndscCatalogWorkspaceId' in project && isNdscWorkspaceId(project.ndscCatalogWorkspaceId)
    ? project.ndscCatalogWorkspaceId : null;
}

export function withNdscCatalogWorkspace(
  project: Project,
  workspaceId: string | null,
): Project & { ndscCatalogWorkspaceId?: string } {
  return workspaceId ? { ...project, ndscCatalogWorkspaceId: workspaceId } : project;
}

export class NdscWorkspaceRequestError extends Error {
  constructor(readonly status: number) {
    super('Internal workspace request failed');
  }
}

async function request<Result>(path: string, options?: RequestInit): Promise<Result> {
  const response = await fetch(path, { ...options, cache: 'no-store' });
  if (!response.ok) throw new NdscWorkspaceRequestError(response.status);
  return response.json() as Promise<Result>;
}

export async function readNdscWorkspaceDirectory(signal?: AbortSignal) {
  const directory = await request<NdscWorkspaceDirectory>(base, { signal });
  if (!Array.isArray(directory?.items) || directory.items.some((item) =>
    !isNdscWorkspaceId(item?.id) || typeof item.name !== 'string' || (item.role !== 'admin' && item.role !== 'member'))) {
    throw new NdscWorkspaceRequestError(503);
  }
  const url = typeof directory.managementUrl === 'string' ? URL.parse(directory.managementUrl) : null;
  const managementUrl = url?.pathname === '/opendesign' && !url.username && !url.password && !url.search && !url.hash
    && (url.protocol === 'https:' || url.origin === 'http://localhost:8002') ? url.href : undefined;
  return { items: directory.items, managementUrl };
}

function validateSelection(selection: NdscWorkspaceSelection) {
  if (selection?.kind !== 'local' && (selection?.kind !== 'ndsc' || !isNdscWorkspaceId(selection.workspaceId))) {
    throw new NdscWorkspaceRequestError(503);
  }
  return selection;
}

export async function readNdscWorkspaceSelection(signal?: AbortSignal) {
  return validateSelection(await request<NdscWorkspaceSelection>(base + '/current', { signal }));
}

export async function updateNdscWorkspaceSelection(selection: NdscWorkspaceSelection, signal?: AbortSignal) {
  return validateSelection(await request<NdscWorkspaceSelection>(base + '/current', {
    method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(selection), signal,
  }));
}

export async function listNdscProjects(workspaceId: string) {
  const response = await request<{ projects: Project[] }>(base + '/' + encodeURIComponent(workspaceId) + '/projects');
  return response.projects.map((project) => withNdscCatalogWorkspace(project, workspaceId));
}
