import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { beforeEach, expect, it, vi } from "vitest";

import type { ToolPackConfig } from "@/config/index.js";
import { readLocalReleaseProfile, resolveProfile } from "@/easy-design/profile.js";
import { describeFile } from "@/easy-design/archive.js";
import { buildNdsc, bundleNdsc, releaseNdsc } from "@/easy-design/release.js";
import { requireReleaseSigning } from "@/easy-design/signing-preflight.js";
import { verifyNativeRelease } from "@/easy-design/verify.js";
import { packMac } from "@/mac/build.js";
import { packWin } from "@/win/build.js";

vi.mock("@/easy-design/profile.js", async (original) => ({
  ...await original<typeof import("@/easy-design/profile.js")>(), readLocalReleaseProfile: vi.fn(),
}));
vi.mock("@/easy-design/signing-preflight.js", () => ({ requireReleaseSigning: vi.fn() }));
vi.mock("@/easy-design/verify.js", () => ({ verifyNativeRelease: vi.fn() }));
vi.mock("@/mac/build.js", () => ({ packMac: vi.fn() }));
vi.mock("@/win/build.js", () => ({ packWin: vi.fn() }));

async function fakeNativeArtifact(config: ToolPackConfig, filename: string, content: string) {
  const file = join(config.roots.output.namespaceRoot, "builder", filename);
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, content);
  return file;
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(readLocalReleaseProfile).mockImplementation(async (os, arch) => ({
    ...resolveProfile(os, arch, "1.2.3", "https://ndsc.example.test", os === "mac" ? "darwin" : "win32", arch),
    release: { product: "EasyDesign", releaseNotesUrl: "https://docs.popo.netease.com/example" },
  }));
  vi.mocked(verifyNativeRelease).mockResolvedValue({ schema: 1 });
  vi.mocked(packMac).mockImplementation(async (config) => ({
    dmgPath: await fakeNativeArtifact(config, "Open Design.dmg", "installer"),
    payloadPath: await fakeNativeArtifact(config, "Open Design-payload.zip", "launcher"),
  }) as Awaited<ReturnType<typeof packMac>>);
  vi.mocked(packWin).mockImplementation(async (config) => ({
    installerPath: await fakeNativeArtifact(config, "Open Design-setup.exe", "installer"),
    payloadPath: await fakeNativeArtifact(config, "Open Design-payload.7z", "launcher"),
  }) as Awaited<ReturnType<typeof packWin>>);
});

it.each([
  { os: "mac", arch: "arm64", macAdhoc: true, suffix: "-adhoc", installer: "EasyDesign-1.2.3-arm64.dmg", payload: "payload.zip" },
  { os: "win", arch: "x64", macAdhoc: false, suffix: "", installer: "EasyDesign-1.2.3-setup.exe", payload: "payload.7z" },
] as const)("creates the NDSC upload ZIP in one $os build", async ({ os, arch, macAdhoc, suffix, installer, payload }) => {
  const dir = await mkdtemp(join(tmpdir(), "easy-release-"));
  try {
    const result = await releaseNdsc(os, { arch, dir, macAdhoc });
    const expectedFiles = [`EasyDesign-1.2.3-${os}-${arch}${suffix}.zip`];
    if (os === "win") {
      const installerPath = join(dirname(result.archive.path), installer);
      expect(result.installer).toEqual({ ...result.manifest.artifacts.installer, path: installerPath });
      expect(await describeFile(installerPath)).toEqual(result.manifest.artifacts.installer);
      expect(packWin).toHaveBeenCalledWith(expect.objectContaining({ signed: true, to: "nsis" }));
      expectedFiles.push(installer);
    } else {
      expect(result.installer).toBeUndefined();
    }
    expect(await readdir(dirname(result.archive.path))).toEqual(expectedFiles.sort());
    expect(result.manifest.artifacts).toMatchObject({ installer: { name: installer }, payload: { name: payload } });
    expect(verifyNativeRelease).toHaveBeenCalledOnce();
    expect(requireReleaseSigning).toHaveBeenCalledTimes(macAdhoc ? 0 : 1);
    if (!macAdhoc) expect(requireReleaseSigning).toHaveBeenCalledWith("win");
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});

it("preserves an existing ZIP and removes only the newly staged EXE on a Windows output collision", async () => {
  const dir = await mkdtemp(join(tmpdir(), "easy-release-collision-"));
  const options = { arch: "x64", dir };
  try {
    const build = await buildNdsc("win", options);
    const output = dirname(dirname(build.receipt));
    const existing = join(output, "EasyDesign-1.2.3-win-x64.zip");
    await writeFile(existing, "previous release");
    await expect(bundleNdsc("win", options, build.receipt)).rejects.toMatchObject({ code: "EEXIST" });
    expect(await readFile(existing, "utf8")).toBe("previous release");
    expect(await readdir(output)).not.toContain("EasyDesign-1.2.3-setup.exe");
    expect(await readFile(build.installer, "utf8")).toBe("installer");
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});

it("keeps branded native artifacts and can bundle their receipt separately", async () => {
  const dir = await mkdtemp(join(tmpdir(), "easy-native-"));
  const options = { arch: "arm64", dir, macAdhoc: true };
  try {
    const build = await buildNdsc("mac", options);
    const receipt = JSON.parse(await readFile(build.receipt, "utf8"));
    expect(receipt.files).toMatchObject({
      installer: { path: "EasyDesign-1.2.3-mac-arm64.dmg" },
      payload: { path: "EasyDesign-1.2.3-mac-arm64-payload.zip" },
    });
    expect(await readFile(build.installer, "utf8")).toBe("installer");
    expect(await readFile(build.payload, "utf8")).toBe("launcher");
    expect((await bundleNdsc("mac", options, build.receipt)).archive.name).toBe("EasyDesign-1.2.3-mac-arm64-adhoc.zip");
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});

it("retains the native receipt instead of publishing when verification fails", async () => {
  const dir = await mkdtemp(join(tmpdir(), "easy-release-failure-"));
  try {
    const failure = new Error("NDSC configuration mismatch");
    vi.mocked(verifyNativeRelease).mockRejectedValueOnce(failure);
    await expect(releaseNdsc("win", { arch: "x64", dir })).rejects.toMatchObject({
      cause: failure, message: expect.stringMatching(/configuration mismatch[\s\S]+--receipt .+native-build\.json/),
    });
    const output = join(dir, "out", "win", "namespaces", "ndsc-local", "release");
    const entries = await readdir(output);
    expect(entries).toEqual([expect.stringMatching(/^native-/)]);
    expect(await readdir(join(output, entries[0]!))).toContain("native-build.json");
  } finally {
    await rm(dir, { force: true, recursive: true });
  }
});
