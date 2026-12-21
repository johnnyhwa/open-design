import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { expect, it, vi } from "vitest";

import { readLocalReleaseProfile } from "@/easy-design/profile.js";
import { buildWindowsInstaller } from "@/easy-design/windows-installer.js";
import { packWin } from "@/win/build.js";
import { writePackagedConfig } from "@/win/manifest.js";
import { resolveWinPaths } from "@/win/paths.js";

vi.mock("@/easy-design/profile.js", () => ({ readLocalReleaseProfile: vi.fn() }));
vi.mock("@/win/build.js", () => ({ packWin: vi.fn() }));

it("ships only a versioned EXE and stamps the resolved NDSC settings into the portable NSIS build", async () => {
  const root = await mkdtemp(join(tmpdir(), "easy-exe-"));
  const metadataUrl = "https://updates.example.test/releases/open-design/win-x64/latest/metadata.json";
  const release = {
    product: "EasyDesign" as const, releaseNotesUrl: "https://docs.popo.netease.com/example",
    authOrigin: "https://ndsc.example.test",
  };
  vi.mocked(readLocalReleaseProfile).mockResolvedValue({
    version: "1.2.3", namespace: "ndsc-local", arch: "x64", target: "win-x64", platform: "win32", metadataUrl, release,
  });
  vi.mocked(packWin).mockImplementation(async (config) => {
    expect(config).toMatchObject({ signed: false, portable: true, to: "nsis" });
    const paths = resolveWinPaths(config);
    await writePackagedConfig(config, paths, "1.2.3");
    const packaged = JSON.parse(await readFile(paths.packagedConfigPath, "utf8"));
    expect(packaged).toMatchObject({
      appVersion: "1.2.3", namespace: "ndsc-local", updateMetadataUrl: metadataUrl,
      easyDesign: { ...release, windowsInstallerOnly: true },
    });
    expect(packaged).not.toHaveProperty("namespaceBaseRoot");
    await mkdir(dirname(paths.setupPath), { recursive: true });
    await writeFile(paths.setupPath, "installer");
    return { installerPath: paths.setupPath } as Awaited<ReturnType<typeof packWin>>;
  });
  try {
    const result = await buildWindowsInstaller(root);
    expect(readLocalReleaseProfile).toHaveBeenCalledWith("win", "x64");
    expect(result).toEqual({
      installer: join(root, "out", "win", "namespaces", "ndsc-local", "release", "EasyDesign-1.2.3-win-x64-setup.exe"),
      size: 9, sha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(await readFile(result.installer, "utf8")).toBe("installer");
    expect(await readdir(dirname(result.installer))).toEqual(["EasyDesign-1.2.3-win-x64-setup.exe"]);
    await expect(buildWindowsInstaller(root)).rejects.toMatchObject({ code: "EEXIST" });
    expect(await readFile(result.installer, "utf8")).toBe("installer");
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});
