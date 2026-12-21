import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { once } from "node:events";
import { createReadStream } from "node:fs";
import { copyFile, link, lstat, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { promisify } from "node:util";

import { winResources } from "../resources/index.js";

const run = promisify(execFile);

export type ReleaseFiles = { installer: string; payload: string };
type ManifestFields = {
  schemaVersion: 1;
  product: "EasyDesign";
  channel: "stable";
  version: string;
  platform: string;
  arch: string;
  namespace: string;
  builtAt: string;
  gitCommit: string;
  upstreamVersion: string;
  launcher: { schema: number };
};

export async function describeFile(path: string) {
  const file = await lstat(path);
  if (!file.isFile() || file.size === 0) throw new Error("Invalid or empty EasyDesign artifact: " + path);
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(path)) digest.update(chunk);
  return { name: basename(path), size: file.size, sha256: digest.digest("hex") };
}

async function assertArchivedBytes(archive: string, entry: string, expected: string) {
  const windows = process.platform === "win32";
  const child = spawn(windows ? winResources.sevenZipExe : "/usr/bin/unzip",
    windows ? ["x", "-so", archive, entry] : ["-p", archive, entry],
    { stdio: ["ignore", "pipe", "inherit"], windowsHide: true });
  const result = once(child, "close");
  const digest = createHash("sha256");
  const read = async () => {
    for await (const chunk of child.stdout) digest.update(chunk);
  };
  const [[code]] = await Promise.all([result, read()]);
  if (code !== 0 || digest.digest("hex") !== expected) {
    throw new Error("EasyDesign release archive changed the bytes of " + entry);
  }
}

export async function stageReleaseZip(root: string, output: string, files: ReleaseFiles, fields: ManifestFields,
  expected?: Record<keyof ReleaseFiles, { size: number; sha256: string }>) {
  const stage = await mkdtemp(join(root, ".easydesign-package-"));
  try {
    const mac = fields.platform === "darwin";
    const installer = "EasyDesign-" + fields.version + (mac ? "-" + fields.arch + ".dmg" : "-setup.exe");
    const payload = mac ? "payload.zip" : "payload.7z";
    const originals = await Promise.all([describeFile(files.installer), describeFile(files.payload)]);
    if (expected && (originals[0].size !== expected.installer.size || originals[0].sha256 !== expected.installer.sha256 ||
        originals[1].size !== expected.payload.size || originals[1].sha256 !== expected.payload.sha256)) {
      throw new Error("EasyDesign native artifacts changed before release packaging");
    }
    const stagedInstaller = join(stage, installer);
    await copyFile(files.installer, stagedInstaller);
    await copyFile(files.payload, join(stage, payload));
    const manifest = {
      ...fields,
      artifacts: {
        installer: { ...originals[0], name: installer },
        payload: { ...originals[1], name: payload },
      },
    };
    const manifestPath = join(stage, "manifest.json");
    await writeFile(manifestPath, JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" });
    const packagePath = join(stage, "archive.zip");
    const entries = ["manifest.json", installer, payload];
    const windows = process.platform === "win32";
    await run(windows ? winResources.sevenZipExe : "/usr/bin/zip",
      [...(windows ? ["a", "-tzip", "-mx=0", packagePath] : ["-0", "-X", packagePath]), ...entries],
      { cwd: stage, windowsHide: true });
    await assertArchivedBytes(packagePath, "manifest.json", (await describeFile(manifestPath)).sha256);
    await assertArchivedBytes(packagePath, installer, manifest.artifacts.installer.sha256);
    await assertArchivedBytes(packagePath, payload, manifest.artifacts.payload.sha256);
    const artifact = await describeFile(packagePath);
    const archive = { ...artifact, name: basename(output), path: output };
    if (fields.platform !== "win32") {
      await link(packagePath, output);
      return { manifest, archive };
    }

    const installerPath = join(root, installer);
    await link(stagedInstaller, installerPath);
    try {
      await link(packagePath, output);
    } catch (error) {
      await unlink(installerPath);
      throw error;
    }
    return { manifest, archive, installer: { ...manifest.artifacts.installer, path: installerPath } };
  } finally {
    await rm(stage, { force: true, recursive: true });
  }
}
