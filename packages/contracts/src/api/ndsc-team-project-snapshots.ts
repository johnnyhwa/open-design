export const NDSC_SNAPSHOT_MAX_FILES = 10_000;
export const NDSC_SNAPSHOT_MAX_BYTES = 1024 ** 3;
export const NDSC_SNAPSHOT_MAX_BLOB_BYTES = 256 * 1024 ** 2;
export const NDSC_SNAPSHOT_MAX_TIMELINE_BYTES = 32 * 1024 ** 2;
export const NDSC_SNAPSHOT_COVER_ORIGIN_HEADER = "x-od-ndsc-cover-origin";

export type NdscSnapshotBlob = { sha256: string; bytes: number };
export type NdscSnapshotFile = NdscSnapshotBlob & { path: string };
export type NdscSnapshotProject = {
  name: string; kind: string | null; entryFile: string | null; coverFile: string | null;
  createdAt: number; updatedAt: number;
};
export type NdscSnapshotManifest = {
  schema: 1; project: NdscSnapshotProject; files: NdscSnapshotFile[]; timeline: NdscSnapshotBlob;
};
export type NdscSnapshotIntent = {
  operationId: string; sourceProjectId: string; mode: "move" | "sync" | "restore";
  expectedGeneration: number; expectedVersionId: string | null; manifest: NdscSnapshotManifest;
};
export type NdscSnapshotReceipt = { teamProjectId: string; generation: number; versionId: string; publishedAt: number };
export type NdscSnapshotDownload = { id: string; snapshot: NdscSnapshotReceipt };
export type NdscSnapshotLocalSyncOptions = { backupLocal?: boolean };
export type NdscSnapshotCatalogEntry = NdscSnapshotReceipt & {
  publisherId: string; publisherName?: string; sourceProjectId?: string; project: NdscSnapshotProject;
  localCopyStale?: boolean;
};
export type NdscSnapshotUnshared = { teamProjectId: string; generation: number; versionId: string | null };
export type NdscSnapshotFileRef = Pick<NdscSnapshotFile, "path" | "sha256">;
export type NdscSnapshotCover = { kind: "html" | "image" | "video"; url: string };

const eventKinds = ["step", "tool-call", "tool-result", "output", "status", "artifact", "question", "progress"] as const;
const outcomes = ["succeeded", "failed", "canceled"] as const;
export type NdscSnapshotTimelineEvent = {
  kind: (typeof eventKinds)[number]; at: number; label: string; text: string; file: NdscSnapshotFileRef | null;
  preview?: NdscSnapshotFileRef;
};
export type NdscSnapshotMessage = {
  id: string; role: "user" | "assistant"; content: string; agentName: string | null; createdAt: number;
  startedAt: number | null; endedAt: number | null; outcome: (typeof outcomes)[number] | null;
  events: NdscSnapshotTimelineEvent[]; attachments: NdscSnapshotFileRef[];
};
export type NdscSnapshotTimeline = {
  schema: 1; conversations: { id: string; title: string; messages: NdscSnapshotMessage[] }[];
};

export function isNdscSnapshotId(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u.test(value);
}

export function isNdscSnapshotDigest(value: unknown): value is string {
  return typeof value === "string" && /^[a-f0-9]{64}$/u.test(value);
}

function exact(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return !!value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length === keys.length &&
    keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

function count(value: unknown, max = Number.MAX_SAFE_INTEGER): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 && value <= max;
}

function text(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= max;
}

function oneOf<Allowed extends string>(allowed: readonly Allowed[], value: unknown): value is Allowed {
  return typeof value === "string" && (allowed as readonly string[]).includes(value);
}

function blob(value: Record<string, unknown>, max: number): NdscSnapshotBlob | null {
  return isNdscSnapshotDigest(value.sha256) && count(value.bytes, max) ? { sha256: value.sha256, bytes: value.bytes } : null;
}

export function isNdscSnapshotPath(value: unknown): value is string {
  return text(value, 1024) && value.split("/").every((part) => part.length > 0 && part.length <= 255 &&
    !part.startsWith(".") && !/[. ]$/u.test(part) && !/[\\:<>"|?*\u0000-\u001f\u007f]/u.test(part) &&
    !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/iu.test(part));
}

export function readNdscSnapshotProject(value: unknown): NdscSnapshotProject | null {
  if (!exact(value, ["name", "kind", "entryFile", "coverFile", "createdAt", "updatedAt"])) return null;
  const { name, kind, entryFile, coverFile, createdAt, updatedAt } = value;
  return text(name, 256) && name.trim() && (kind === null || text(kind, 64)) &&
    (entryFile === null || isNdscSnapshotPath(entryFile)) && (coverFile === null || isNdscSnapshotPath(coverFile)) &&
    count(createdAt) && count(updatedAt) && updatedAt >= createdAt ? { name, kind, entryFile, coverFile, createdAt, updatedAt } : null;
}

export function readNdscSnapshotManifest(input: unknown): NdscSnapshotManifest | null {
  if (!exact(input, ["schema", "project", "files", "timeline"]) || input.schema !== 1 || !Array.isArray(input.files)
      || input.files.length > NDSC_SNAPSHOT_MAX_FILES || !exact(input.timeline, ["sha256", "bytes"])) return null;
  const project = readNdscSnapshotProject(input.project);
  const timeline = blob(input.timeline, NDSC_SNAPSHOT_MAX_TIMELINE_BYTES);
  if (!project || !timeline || timeline.bytes === 0) return null;
  const files: NdscSnapshotFile[] = [];
  const paths = new Map<string, { spelling: string; file: boolean }>();
  const sizes = new Map([[timeline.sha256, timeline.bytes]]);
  let total = timeline.bytes;
  for (const file of input.files) {
    if (!exact(file, ["sha256", "bytes", "path"]) || !isNdscSnapshotPath(file.path)) return null;
    const data = blob(file, NDSC_SNAPSHOT_MAX_BLOB_BYTES);
    if (!data) return null;
    const knownSize = sizes.get(data.sha256);
    if (knownSize !== undefined && knownSize !== data.bytes) return null;
    sizes.set(data.sha256, data.bytes);
    total += data.bytes;
    if (total > NDSC_SNAPSHOT_MAX_BYTES) return null;
    let spelling = "";
    const parts = file.path.split("/");
    for (const [index, part] of parts.entries()) {
      spelling = spelling ? spelling + "/" + part : part;
      const key = spelling.normalize("NFC").toLowerCase();
      const isFile = index === parts.length - 1;
      const previous = paths.get(key);
      if (previous && (previous.spelling !== spelling || previous.file || isFile)) return null;
      paths.set(key, { spelling, file: isFile });
    }
    files.push({ path: file.path, ...data });
  }
  const fileNames = new Set(files.map(({ path }) => path));
  if ([project.entryFile, project.coverFile].some((path) => path !== null && !fileNames.has(path))) return null;
  files.sort((left, right) => left.path < right.path ? -1 : left.path > right.path ? 1 : 0);
  return { schema: 1, project, files, timeline };
}

export function readNdscSnapshotIntent(input: unknown): NdscSnapshotIntent | null {
  if (!exact(input, ["operationId", "sourceProjectId", "mode", "expectedGeneration", "expectedVersionId", "manifest"])) return null;
  const { operationId, sourceProjectId, mode, expectedGeneration, expectedVersionId } = input;
  if (!isNdscSnapshotId(operationId) || !isNdscSnapshotId(sourceProjectId) || !oneOf(["move", "sync", "restore"], mode) ||
      !count(expectedGeneration) || (expectedVersionId !== null && !isNdscSnapshotId(expectedVersionId)) ||
      (mode === "move" && (expectedGeneration !== 0 || expectedVersionId !== null)) ||
      (mode === "sync" && expectedVersionId === null)) return null;
  const manifest = readNdscSnapshotManifest(input.manifest);
  return manifest ? { operationId, sourceProjectId, mode, expectedGeneration, expectedVersionId, manifest } : null;
}

export function canonicalNdscSnapshotManifest(manifest: NdscSnapshotManifest): string {
  const normalized = readNdscSnapshotManifest(manifest);
  if (!normalized) throw new Error("INVALID_NDSC_SNAPSHOT_MANIFEST");
  return JSON.stringify(normalized);
}

export function ndscSnapshotBlobs(manifest: NdscSnapshotManifest): NdscSnapshotBlob[] {
  const blobs = new Map<string, NdscSnapshotBlob>();
  for (const { sha256, bytes } of [manifest.timeline, ...manifest.files]) blobs.set(sha256, { sha256, bytes });
  return Array.from(blobs.values());
}

export function readNdscSnapshotReceipt(input: unknown): NdscSnapshotReceipt | null {
  if (!exact(input, ["teamProjectId", "generation", "versionId", "publishedAt"])) return null;
  const { teamProjectId, generation, versionId, publishedAt } = input;
  return isNdscSnapshotId(teamProjectId) && isNdscSnapshotId(versionId) && count(generation) && count(publishedAt)
    ? { teamProjectId, generation, versionId, publishedAt } : null;
}

export function readNdscSnapshotTimeline(input: unknown, manifest: NdscSnapshotManifest): NdscSnapshotTimeline | null {
  if (!exact(input, ["schema", "conversations"]) || input.schema !== 1 || !Array.isArray(input.conversations)) return null;
  const files = new Map(manifest.files.map((file) => [file.path, file.sha256]));
  const conversationIds = new Set<string>();
  const messageIds = new Set<string>();
  function isFileRef(ref: unknown): ref is NdscSnapshotFileRef {
    return exact(ref, ["path", "sha256"]) && typeof ref.path === "string" && isNdscSnapshotDigest(ref.sha256) &&
      files.get(ref.path) === ref.sha256;
  }
  for (const conversation of input.conversations) {
    if (!exact(conversation, ["id", "title", "messages"]) || !isNdscSnapshotId(conversation.id) ||
        conversationIds.has(conversation.id) || !text(conversation.title, 512) || !Array.isArray(conversation.messages)) return null;
    conversationIds.add(conversation.id);
    for (const message of conversation.messages) {
      if (!exact(message, ["id", "role", "content", "agentName", "createdAt", "startedAt", "endedAt", "outcome", "events", "attachments"]) ||
          !isNdscSnapshotId(message.id) || messageIds.has(message.id) || !oneOf(["user", "assistant"], message.role) ||
          !text(message.content, NDSC_SNAPSHOT_MAX_TIMELINE_BYTES) || (message.agentName !== null && !text(message.agentName, 128)) ||
          !count(message.createdAt) || (message.startedAt !== null && !count(message.startedAt)) ||
          (message.endedAt !== null && !count(message.endedAt)) ||
          (message.outcome !== null && !oneOf(outcomes, message.outcome)) ||
          !Array.isArray(message.attachments) || !message.attachments.every(isFileRef) || !Array.isArray(message.events)) return null;
      messageIds.add(message.id);
      for (const event of message.events) {
        const keys = event && typeof event === "object" && Object.prototype.hasOwnProperty.call(event, "preview")
          ? ["kind", "at", "label", "text", "file", "preview"] : ["kind", "at", "label", "text", "file"];
        if (!exact(event, keys) || !oneOf(eventKinds, event.kind) || !count(event.at) ||
            !text(event.label, 512) || !text(event.text, NDSC_SNAPSHOT_MAX_TIMELINE_BYTES) ||
            ("preview" in event && (event.kind !== "artifact" || !isFileRef(event.preview))) ||
            (event.file !== null && !isFileRef(event.file)) || (event.kind === "artifact" && event.file === null)) return null;
      }
    }
  }
  return input as NdscSnapshotTimeline;
}
