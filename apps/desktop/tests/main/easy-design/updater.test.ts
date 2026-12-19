import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { SIDECAR_SOURCES } from "@open-design/sidecar-proto";
import { LAUNCHER_SCHEMA_VERSION } from "@open-design/launcher-proto";
import { describe, expect, it, vi } from "vitest";

import { inspectInternalFeed, type Target } from "../../../src/main/easy-design/feed.js";
import { internalSource } from "../../../src/main/easy-design/source.js";
import { createDesktopUpdater, createDesktopUpdaterScheduler } from "../../../src/main/updater.js";

const origin = "https://ndsc.example.test";
const paused = { product: "EasyDesign", channel: "stable", distribution: "paused" };
const digest = createHash("sha256").update("hello").digest("hex");

function metadata(target: Target, releaseOrigin = origin) {
  const platform = target === "win-x64" ? "win" : target === "mac-x64" ? "macIntel" : "mac";
  const arch = target === "mac-arm64" ? "arm64" : "x64";
  const make = (name: string) => ({
    url: releaseOrigin + "/releases/open-design/" + target + "/1.0.1/" + name, name, sha256: digest, size: 5,
  });
  return { channel: "stable", releaseVersion: "1.0.1", launcher: { schema: 1 }, platforms: {
    [platform]: { enabled: true, arch, artifacts: {
      payload: make(platform === "win" ? "payload.7z" : "payload.zip"),
      [platform === "win" ? "installer" : "dmg"]: make(platform === "win" ? "EasyDesign-1.0.1-setup.exe" : "EasyDesign-1.0.1-" + arch + ".dmg"),
    } },
  } };
}

function metadataUrl(target: Target) {
  return origin + "/releases/open-design/" + target + "/latest/metadata.json";
}

function makeUpdater(root: string, request: typeof fetch, target: Target = "mac-arm64") {
  const platform = target === "win-x64" ? "win32" : "darwin";
  const arch = target === "mac-arm64" ? "arm64" : "x64";
  const policy = internalSource(metadataUrl(target), platform, arch, request);
  const openPath = vi.fn(async () => "");
  const updater = createDesktopUpdater({ currentVersion: "1.0.0", downloadRoot: root, env: policy.env, arch, platform,
    namespace: "ndsc-local", source: SIDECAR_SOURCES.PACKAGED },
  { ...policy, openPath, logger: { error: vi.fn(), warn: vi.fn() } });
  return { updater, openPath };
}

describe("EasyDesign release feed", () => {
  it.each(["mac-arm64","mac-x64","win-x64"] as const)("accepts a single target from NDSC for %s", (target) => {
    const inspect = inspectInternalFeed(metadataUrl(target), target);
    const body = metadata(target);
    expect(inspect(body)).toBe("valid");
    expect(inspect({ ...body, launcher: { schema: 999 } })).toBe("valid");
    expect(inspect({ ...body, stableVersion: "9.0.0" })).toBe("invalid");
    expect(inspect({ ...body, control: { launcher: { version: { url: "https://outside.example/" } } } })).toBe("invalid");
    expect(inspect({ ...body, platforms: {} })).toBe("invalid");
    expect(inspect({ ...body, releaseVersion: "01.0.1" })).toBe("invalid");
    expect(inspect(paused)).toBe("paused");
    expect(inspect({ channel: "stable", distribution: "paused" })).toBe("invalid");
  });

  it("recognizes pause, malformed data, and network failure without downloading a stale candidate", async () => {
    const root = await mkdtemp(join(tmpdir(), "easy-updater-"));
    const request = vi.fn<typeof fetch>();
    try {
      const { updater } = makeUpdater(root, request);
      request.mockResolvedValueOnce(Response.json(metadata("mac-arm64")));
      expect(await updater.checkForUpdates({ autoDownload: false })).toMatchObject({ state: "available", availableVersion: "1.0.1" });
      request.mockResolvedValueOnce(Response.json(paused));
      expect(await updater.checkForUpdates()).toMatchObject({ state: "not-available", metadata: paused });
      request.mockResolvedValueOnce(new Response("invalid json"));
      expect(await updater.downloadUpdate()).toMatchObject({ state: "error", error: { code: "metadata-invalid" } });
      request.mockRejectedValueOnce(new Error("offline"));
      expect(await updater.checkForUpdates()).toMatchObject({ state: "error", error: { code: "metadata-unreachable" } });
      expect(request.mock.calls.map(([input]) => (input as Request).url)).toEqual(Array(4).fill(metadataUrl("mac-arm64")));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it.each(["mac-arm64","mac-x64","win-x64"] as const)("downloads verified bytes for %s without opening the installer", async (target) => {
    const root = await mkdtemp(join(tmpdir(), "easy-updater-"));
    try {
      const request = vi.fn<typeof fetch>().mockImplementation(async (input) => (input as Request).url === metadataUrl(target)
        ? Response.json(metadata(target)) : new Response("hello", { headers: { "content-length": "5" } }));
      const { updater, openPath } = makeUpdater(root, request, target);
      const ready = await updater.checkForUpdates({ trigger: "silent" });
      expect(ready).toMatchObject({ state: "downloaded", availableVersion: "1.0.1", checksum: { value: digest } });
      expect(openPath).not.toHaveBeenCalled();
      request.mockResolvedValueOnce(Response.json(paused));
      expect(await updater.checkForUpdates()).toMatchObject({ state: "downloaded", downloadPath: ready.downloadPath });
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("never makes corrupted bytes installable", async () => {
    const root = await mkdtemp(join(tmpdir(), "easy-updater-"));
    try {
      const request = vi.fn<typeof fetch>().mockImplementation(async (input) => (input as Request).url === metadataUrl("mac-arm64")
        ? Response.json(metadata("mac-arm64")) : new Response("world", { headers: { "content-length": "5" } }));
      const { updater, openPath } = makeUpdater(root, request);
      const result = await updater.checkForUpdates();
      expect(result.state).toBe("error");
      expect(result.downloadPath).toBeUndefined();
      expect(openPath).not.toHaveBeenCalled();
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("ignores an older cached installer sourced from the official updater", async () => {
    const root = await mkdtemp(join(tmpdir(), "easy-updater-"));
    const publicOrigin = "https://releases.open-design.ai";
    try {
      const standard = createDesktopUpdater({
        currentVersion: "1.0.0", downloadRoot: root, namespace: "ndsc-local", arch: "arm64", platform: "darwin",
        env: { OD_UPDATE_METADATA_URL: publicOrigin + "/stable/latest/metadata.json" }, source: SIDECAR_SOURCES.PACKAGED,
      }, { fetch: vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(metadata("mac-arm64", publicOrigin)))
        .mockImplementation(async () => new Response("hello", { headers: { "content-length": "5" } })) });
      expect(await standard.checkForUpdates()).toMatchObject({ state: "downloaded", availableVersion: "1.0.1" });
      const request = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(paused));
      const { updater } = makeUpdater(root, request);
      expect(await updater.status()).toMatchObject({ state: "idle" });
      const result = await updater.checkForUpdates();
      expect(result.state).toBe("not-available");
      expect(result.downloadPath).toBeUndefined();
      expect(request).toHaveBeenCalledTimes(1);
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it.each([false, true])("uses the original launcher selection with incompatible schema=%s", async (incompatible) => {
    const root = await mkdtemp(join(tmpdir(), "easy-updater-"));
    const launcherRuntimePath = join(root, "launcher", "runtime.json");
    const launcherLaunchPath = join(root, "installed", "Open Design.exe");
    const body = { ...metadata("win-x64"), launcher: { schema: LAUNCHER_SCHEMA_VERSION + Number(incompatible) } };
    const request = vi.fn<typeof fetch>().mockImplementation(async (input) => (input as Request).url === metadataUrl("win-x64")
      ? Response.json(body) : new Response("hello", { headers: { "content-length": "5" } }));
    const policy = internalSource(metadataUrl("win-x64"), "win32", "x64", request);
    try {
      await mkdir(join(root, "launcher"));
      await mkdir(join(root, "installed"));
      await writeFile(launcherLaunchPath, "");
      await writeFile(launcherRuntimePath, JSON.stringify({
        channel: "stable", namespace: "ndsc-local", schemaVersion: LAUNCHER_SCHEMA_VERSION,
        active: { generation: 0, version: "1.0.0" }, lastSuccessful: { generation: 0, version: "1.0.0" },
      }));
      const updater = createDesktopUpdater({ currentVersion: "1.0.0", env: policy.env, platform: "win32", arch: "x64",
        downloadRoot: join(root, "updates"), launcherRoot: root, launcherRuntimePath, launcherLaunchPath,
        namespace: "ndsc-local", source: SIDECAR_SOURCES.PACKAGED }, {
        ...policy, logger: { error: vi.fn(), warn: vi.fn() },
        extractLauncherPayloadArchive: async ({ destinationRoot }) => {
          await mkdir(join(destinationRoot, "payload", "resources", "open-design"), { recursive: true });
          await writeFile(join(destinationRoot, "payload", "Open Design.exe"), "");
          await writeFile(join(destinationRoot, "payload", "resources", "open-design-config.json"), "{}");
          await writeFile(join(destinationRoot, "manifest.json"), JSON.stringify({
            channel: "stable", entry: { cwd: "payload", executable: "payload/Open Design.exe" }, namespace: "ndsc-local",
            payloadRoot: "payload", platform: "win32", schemaVersion: LAUNCHER_SCHEMA_VERSION, version: "1.0.1",
          }));
        },
      });
      const snapshot = await updater.checkForUpdates({ trigger: "silent" });
      expect(snapshot).toMatchObject({ state: "downloaded", artifact: { type: incompatible ? "installer" : "payload" } });
      if (incompatible) expect(snapshot.reinstall?.reason).toBe("launcher-schema");
      expect(await readFile(snapshot.downloadPath!, "utf8")).toBe("hello");
      expect(JSON.parse(await readFile(launcherRuntimePath, "utf8")).active.version).toBe("1.0.0");
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it("uses 5 seconds and 30 minutes without performing an implicit install", async () => {
    const root = await mkdtemp(join(tmpdir(), "easy-updater-"));
    vi.useFakeTimers();
    try {
      const { updater } = makeUpdater(root, vi.fn<typeof fetch>());
      const checkForUpdates = vi.fn(async () => updater.snapshot());
      const installUpdate = vi.fn();
      const scheduler = createDesktopUpdaterScheduler({ ...updater, checkForUpdates, installUpdate }, {
        initialDelayMs: updater.config.checkInitialDelayMs, intervalMs: updater.config.checkIntervalMs,
        backoffInitialMs: updater.config.checkBackoffInitialMs, backoffMaxMs: updater.config.checkBackoffMaxMs,
      });
      try {
        scheduler.start();
        await vi.advanceTimersByTimeAsync(4999);
        expect(checkForUpdates).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);
        expect(checkForUpdates).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1800000);
        expect(checkForUpdates).toHaveBeenCalledTimes(2);
        expect(installUpdate).not.toHaveBeenCalled();
      } finally { scheduler.stop(); }
    } finally {
      vi.useRealTimers();
      await rm(root, { recursive: true, force: true });
    }
  });
});
