import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { resolveToolPackConfig } from "@/config/index.js";
import type { InternalRelease } from "@/easy-design/identity.js";
import { packWin } from "@/win/build.js";
import type { WinBuiltAppManifest } from "@/win/types.js";

const steps = vi.hoisted(() => ({
  materialize: vi.fn<(paths: { unpackedRoot: string; unpackedExePath: string }) => Promise<WinBuiltAppManifest>>(),
  sign: vi.fn<(path: string) => Promise<void>>(),
  archive: vi.fn<(config: unknown, paths: unknown, builtApp: WinBuiltAppManifest, cache: unknown,
    options: { seedFromInstallerPayload: boolean }) => Promise<[]>>(),
}));

vi.mock("@/win/app.js", () => ({
  ensureWinWorkspaceBuild: async () => "workspace",
  collectWorkspaceTarballs: async () => ({ key: "tarballs", tarballs: [] }),
  createWinPackagedAppCacheKey: async () => "app",
  prepareWinPackagedApp: async () => ({ appRoot: "unused" }),
}));
vi.mock("@/win/resources.js", () => ({
  copyWinIcon: async () => {},
  prepareResourceTree: async () => ({}),
}));
vi.mock("@/win/builder.js", () => ({
  runElectronBuilder: async () => [],
  materializeCachedUnpackedForInstaller: steps.materialize,
}));
vi.mock("@/win/manifest.js", () => ({
  readBuiltAppManifest: async (paths: { unpackedRoot: string }) => ({ unpackedRoot: paths.unpackedRoot }),
  readPackagedVersion: async () => "1.0.0",
}));
vi.mock("@/win/payload.js", () => ({ buildWinLauncherPayloadArchive: steps.archive }));
vi.mock("@/win/sign.js", () => ({ signAndVerifyWinFile: steps.sign }));

const release: InternalRelease = { product: "EasyDesign", releaseNotesUrl: "https://docs.popo.netease.com/example" };

describe("EasyDesign Windows payload signing", () => {
  let root: string;

  beforeEach(async () => {
    vi.resetAllMocks();
    root = await mkdtemp(join(tmpdir(), "easy-win-sign-"));
    steps.materialize.mockImplementation(async (paths) => {
      await mkdir(dirname(paths.unpackedExePath), { recursive: true });
      await writeFile(paths.unpackedExePath, "final-version");
      return {
        appBuilderOutputRoot: dirname(paths.unpackedRoot), cacheEntryPath: null, configPath: "",
        executablePath: paths.unpackedExePath, source: "namespace", unpackedRoot: paths.unpackedRoot,
        version: 1, webStandaloneHookAuditPath: null,
      };
    });
    steps.sign.mockImplementation(async (path) => {
      expect(await readFile(path, "utf8")).toBe("final-version");
      await writeFile(path, "signed-final-version");
    });
    steps.archive.mockResolvedValue([]);
  });

  afterEach(async () => {
    await rm(root, { force: true, recursive: true });
  });

  function config(easyDesign?: InternalRelease) {
    return { ...resolveToolPackConfig("win", {
      appVersion: "1.0.0", namespace: easyDesign ? "ndsc-local" : "default", signed: true, to: "nsis",
      dir: root, cacheDir: join(root, "cache"),
    }), easyDesign };
  }

  it("archives the verified executable after the last version rewrite", async () => {
    steps.archive.mockImplementation(async (_config, _paths, builtApp, _cache, options) => {
      expect(await readFile(builtApp.executablePath, "utf8")).toBe("signed-final-version");
      expect(builtApp.cacheEntryPath).toBeNull();
      expect(options.seedFromInstallerPayload).toBe(true);
      return [];
    });

    const result = await packWin(config(release));

    expect(steps.sign).toHaveBeenCalledTimes(1);
    expect(steps.archive).toHaveBeenCalledTimes(1);
    expect(result.timings.map(({ phase }) => phase)).toEqual(expect.arrayContaining(["payload-sign-executable"]));
  });

  it("keeps the official build unchanged", async () => {
    await packWin(config());
    expect(steps.sign).not.toHaveBeenCalled();
    expect(steps.archive).toHaveBeenCalledTimes(1);
  });

  it("stops before archiving when signing or verification fails", async () => {
    steps.sign.mockRejectedValueOnce(new Error("signature verification failed"));
    await expect(packWin(config(release))).rejects.toThrow("signature verification failed");
    expect(steps.archive).not.toHaveBeenCalled();
  });

  it("rejects an unsigned internal build without preparing a payload", async () => {
    await expect(packWin({ ...config(release), signed: false })).rejects.toThrow(/require.*signing/);
    expect(steps.materialize).not.toHaveBeenCalled();
    expect(steps.archive).not.toHaveBeenCalled();
  });

  it("builds only the NSIS artifact for the explicit unsigned installer profile", async () => {
    const result = await packWin({
      ...config(release), signed: false, portable: true, easyDesign: { ...release, windowsInstallerOnly: true },
    });
    expect(result.timings.map(({ phase }) => phase)).toContain("electron-builder");
    expect(result.timings.map(({ phase }) => phase)).not.toContain("latest-yml");
    expect(result.payloadPath).toBeNull();
    expect(steps.materialize).not.toHaveBeenCalled();
    expect(steps.sign).not.toHaveBeenCalled();
    expect(steps.archive).not.toHaveBeenCalled();
  });
});
