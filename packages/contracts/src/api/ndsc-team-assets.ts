export const NDSC_TEAM_ASSET_LIMITS = { archiveBytes: 64 * 1024 ** 2, expandedBytes: 256 * 1024 ** 2, files: 4096 } as const;
export const NDSC_TEAM_ASSET_KINDS = ['skill', 'plugin', 'design_system'] as const;
export type NdscAssetKind = typeof NDSC_TEAM_ASSET_KINDS[number];
export interface NdscAssetRef {
  workspaceId: string;
  kind: NdscAssetKind;
  assetId: string;
}
export interface NdscTeamAsset extends NdscAssetRef {
  title: string;
  publisherId: string;
  publisherName: string;
  publishedAt: number;
  updatedAt: number;
  revision: number;
  sha256: string;
  bytes: number;
  canSync: boolean;
  canDelete: boolean;
  sourceKey?: string;
}
export interface NdscAssetList {
  schema: 1;
  items: NdscTeamAsset[];
  nextCursor: string | null;
}

export function isNdscAssetId(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

export function isNdscAssetKind(value: unknown): value is NdscAssetKind {
  return NDSC_TEAM_ASSET_KINDS.some((kind) => kind === value);
}

export function isNdscAssetDigest(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);
}

function record(input: unknown): Record<string, unknown> | null {
  return input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : null;
}

export function readNdscAssetRef(input: unknown): NdscAssetRef | null {
  const value = record(input);
  if (!value || !isNdscAssetId(value.workspaceId) || !isNdscAssetId(value.assetId) || !isNdscAssetKind(value.kind)) return null;
  return { workspaceId: value.workspaceId, assetId: value.assetId, kind: value.kind };
}

export function readNdscTeamAsset(input: unknown): NdscTeamAsset | null {
  const value = record(input);
  const ref = readNdscAssetRef(value);
  if (!value || !ref || typeof value.title !== 'string' || !value.title || typeof value.publisherId !== 'string' ||
      typeof value.publisherName !== 'string' || typeof value.canSync !== 'boolean' || typeof value.canDelete !== 'boolean' ||
      typeof value.revision !== 'number' || !Number.isSafeInteger(value.revision) || value.revision < 1 ||
      typeof value.publishedAt !== 'number' || !Number.isSafeInteger(value.publishedAt) ||
      typeof value.updatedAt !== 'number' || !Number.isSafeInteger(value.updatedAt) ||
      !isNdscAssetDigest(value.sha256) || typeof value.bytes !== 'number' || !Number.isSafeInteger(value.bytes) ||
      value.bytes < 1 || value.bytes > NDSC_TEAM_ASSET_LIMITS.archiveBytes ||
      (value.sourceKey !== undefined && !isNdscAssetId(value.sourceKey))) return null;
  return { ...ref, title: value.title, publisherId: value.publisherId, publisherName: value.publisherName,
    publishedAt: value.publishedAt, updatedAt: value.updatedAt, revision: value.revision,
    canSync: value.canSync, canDelete: value.canDelete, sha256: value.sha256, bytes: value.bytes,
    ...(value.sourceKey ? { sourceKey: value.sourceKey } : {}) };
}

export function readNdscAssetList(input: unknown): NdscAssetList | null {
  const value = record(input);
  if (!value || value.schema !== 1 || !Array.isArray(value.items) ||
      (value.nextCursor !== null && typeof value.nextCursor !== 'string')) return null;
  const items = value.items.map(readNdscTeamAsset);
  if (items.some((item) => item === null)) return null;
  return { schema: 1, items: items as NdscTeamAsset[], nextCursor: value.nextCursor };
}
