export const NDSC_SHARE_MAX_BYTES = 32 * 1024 * 1024;
export const NDSC_SHARE_MAX_ASSETS = 256;

export type NdscShareSource = { projectId: string; sourcePath: string };
export type NdscShareManifest = {
  entryPath: string;
  projectName?: string;
  assets: { path: string; bytes: number; sha256: string }[];
  fingerprint: string;
};
export type NdscShareStopIntent = NdscShareSource & { operationId: string; expectedGeneration: number };
export type NdscSharePublishIntent = NdscShareStopIntent & {
  mode: 'enable' | 'update' | 'resume';
  expectedRevisionId: string | null;
};
export type NdscShareState =
  | { status: 'none' }
  | { status: 'active'; shareId: string; generation: number; revisionId: string; url: string }
  | { status: 'stopped'; shareId: string; generation: number; stoppedAt: number; retainedUntil: number };

export function isNdscSharePath(path: string): boolean {
  return path.length > 0 && path.length <= 1024 && path.split('/').every((part) =>
    part.length > 0 && !part.startsWith('.') && !/[\\:\x00-\x1f\x7f]/u.test(part));
}

function isUuid(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/iu.test(value);
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function readNdscShareState(input: unknown, origin: string): NdscShareState | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const { status, shareId, generation, revisionId, url, stoppedAt, retainedUntil } = input as Record<string, unknown>;
  if (status === 'none') return { status };
  if (!isUuid(shareId) || !isCount(generation)) return null;
  if (status === 'active' && isUuid(revisionId) && url === origin + '/opendesign/share/' + shareId) {
    return { status, shareId, generation, revisionId, url };
  }
  if (status === 'stopped' && isCount(stoppedAt) && isCount(retainedUntil) && retainedUntil >= stoppedAt) {
    return { status, shareId, generation, stoppedAt, retainedUntil };
  }
  return null;
}
