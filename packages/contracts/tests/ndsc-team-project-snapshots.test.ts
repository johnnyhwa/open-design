import { describe, expect, it } from "vitest";
import {
  canonicalNdscSnapshotManifest, readNdscSnapshotIntent, readNdscSnapshotManifest, readNdscSnapshotReceipt,
  readNdscSnapshotTimeline, NDSC_SNAPSHOT_MAX_BLOB_BYTES,
} from "../src/index.js";

const operationId = "10000000-0000-4000-8000-000000000001";
const projectId = "10000000-0000-4000-8000-000000000002";
const asset = { path: "index.html", sha256: "a".repeat(64), bytes: 10 };
const image = { path: "media/cover.png", sha256: "b".repeat(64), bytes: 20 };
const manifest = {
  schema: 1,
  project: { name: "项目", kind: "prototype", entryFile: "index.html", coverFile: "media/cover.png", createdAt: 100, updatedAt: 200 },
  files: [asset, image],
  timeline: { sha256: "c".repeat(64), bytes: 50 },
};
const intent = { operationId, sourceProjectId: projectId, mode: "move", expectedGeneration: 0, expectedVersionId: null, manifest };
const event = { kind: "artifact", at: 125, label: "Preview", text: "", file: { path: asset.path, sha256: asset.sha256 } };
const message = {
  id: operationId, role: "assistant", content: "All results", agentName: "Codex", createdAt: 100,
  startedAt: 100, endedAt: 150, outcome: "failed", events: [event], attachments: [{ path: image.path, sha256: image.sha256 }],
};
const timeline = (record: object = message) => ({ schema: 1, conversations: [{ id: projectId, title: "Draft", messages: [record] }] });

describe("NDSC team snapshot contracts", () => {
  it("returns a canonical manifest independent of input order", () => {
    expect(readNdscSnapshotIntent(intent)).not.toBeNull();
    const forward = readNdscSnapshotManifest(manifest)!;
    const reverse = readNdscSnapshotManifest({ ...manifest, files: [image, asset] })!;
    expect(canonicalNdscSnapshotManifest(forward)).toBe(canonicalNdscSnapshotManifest(reverse));
    expect(readNdscSnapshotReceipt({ teamProjectId: projectId, versionId: operationId, generation: 1, publishedAt: 200 })).not.toBeNull();
  });

  it.each(["../draft.html", ".env", "MEDIA/second.png", "media", "index.html/other"])("rejects unsafe or conflicting path %s", (path) => {
    expect(readNdscSnapshotManifest({ ...manifest, files: [...manifest.files, { ...image, path }] })).toBeNull();
  });

  it("rejects NFC aliases, hidden values, missing paths, digest size conflicts and invalid bounds", () => {
    expect(readNdscSnapshotManifest({ ...manifest, files: [...manifest.files, { ...image, path: "é/a" }, { ...image, path: "e\u0301/b" }] })).toBeNull();
    expect(readNdscSnapshotManifest({ ...manifest, project: { ...manifest.project, token: "secret" } })).toBeNull();
    expect(readNdscSnapshotManifest({ ...manifest, project: { ...manifest.project, coverFile: "missing.png" } })).toBeNull();
    for (const bytes of [-1, NDSC_SNAPSHOT_MAX_BLOB_BYTES + 1, image.bytes]) {
      expect(readNdscSnapshotManifest({ ...manifest, files: [...manifest.files, { ...asset, path: "other.html", bytes }] })).toBeNull();
    }
    expect(readNdscSnapshotIntent({ ...intent, operationId: "bad" })).toBeNull();
    expect(readNdscSnapshotIntent({ ...intent, mode: "publish" })).toBeNull();
    expect(readNdscSnapshotIntent({ ...intent, mode: "sync" })).toBeNull();
  });

  it("accepts only display history whose attachments and events belong to this manifest", () => {
    const parsed = readNdscSnapshotManifest(manifest)!;
    expect(readNdscSnapshotTimeline(timeline(), parsed)).toEqual(timeline());
    expect(readNdscSnapshotTimeline(timeline({ ...message, runId: "private" }), parsed)).toBeNull();
    expect(readNdscSnapshotTimeline(timeline({ ...message, events: [{ ...event, kind: "execute" }] }), parsed)).toBeNull();
    expect(readNdscSnapshotTimeline(timeline({ ...message, events: [{ ...event, file: { ...event.file, versionId: operationId } }] }), parsed)).toBeNull();
    expect(readNdscSnapshotTimeline(timeline({ ...message, attachments: [{ path: image.path, sha256: asset.sha256 }] }), parsed)).toBeNull();
  });
});
