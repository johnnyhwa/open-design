import { link, mkdir, mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";

import { resolveToolPackConfig } from "../config/index.js";
import { packWin } from "../win/build.js";
import { describeFile } from "./archive.js";
import { readLocalReleaseProfile } from "./profile.js";

export async function buildWindowsInstaller(dir?: string) {
  const profile = await readLocalReleaseProfile("win", "x64");
  if (!profile.release.authOrigin) {
    throw new Error("Set OD_NDSC_AUTH_ORIGIN to the NDSC HTTPS origin in the workspace .env.local or environment");
  }
  const options = { dir, namespace: profile.namespace, appVersion: profile.version, portable: true, to: "nsis" };
  const config = resolveToolPackConfig("win", options);
  if (config.amrEndpointBinding) throw new Error("Incompatible runtime binding for an EasyDesign release");

  const output = join(config.roots.output.namespaceRoot, "release");
  const destination = join(output, `EasyDesign-${profile.version}-win-x64-setup.exe`);
  await mkdir(output, { recursive: true });
  const buildRoot = await mkdtemp(join(output, "win-exe-"));
  try {
    const { installerPath } = await packWin({
      ...resolveToolPackConfig("win", { ...options, dir: buildRoot, cacheDir: config.roots.cacheRoot }),
      easyDesign: { ...profile.release, windowsInstallerOnly: true },
      updateMetadataUrl: profile.metadataUrl,
    }).catch((error: unknown) => {
      if (error instanceof Error && "stdout" in error && typeof error.stdout === "string" && error.stdout.trim()) {
        const output = error.stdout.trimEnd().slice(-16_384);
        throw new Error(`${error.message.trimEnd()}\n\nBuild subprocess stdout (tail):\n${output}`, { cause: error });
      }
      throw error;
    });
    if (!installerPath) throw new Error("The EasyDesign Windows build did not produce an NSIS installer");
    const { size, sha256 } = await describeFile(installerPath);
    await link(installerPath, destination);
    return { installer: destination, size, sha256 };
  } finally {
    await rm(buildRoot, { force: true, recursive: true });
  }
}
