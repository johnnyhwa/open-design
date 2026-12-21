import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";

import { resolveToolPackConfig, type ToolPackCliOptions } from "../config/index.js";
import { packMac } from "../mac/build.js";
import { packWin } from "../win/build.js";
import { describeFile, stageReleaseZip, type ReleaseFiles } from "./archive.js";
import { readLocalReleaseProfile, type resolveProfile } from "./profile.js";
import { parseReceipt, receiptPath, receiptRelativePath, type NativeReceipt } from "./receipt.js";
import { requireReleaseSigning } from "./signing-preflight.js";
import { verifyNativeRelease } from "./verify.js";

export function selectFiles(os: "mac" | "win", result: { dmgPath?: string | null; installerPath?: string | null; payloadPath?: string | null }): ReleaseFiles {
  const installer = os === "mac" ? result.dmgPath : result.installerPath;
  if (!installer || !result.payloadPath) throw new Error("EasyDesign requires the original installer and payload from the same build");
  return { installer, payload: result.payloadPath };
}

export type ReleaseOptions = ToolPackCliOptions & { arch?: string; macAdhoc?: boolean };

export function internalBuildOptions(os: "mac" | "win", profile: ReturnType<typeof resolveProfile>, options: ReleaseOptions) {
  const to = os === "mac" ? "dmg" : "nsis";
  if (options.namespace != null && options.namespace !== profile.namespace) throw new Error("Conflicting EasyDesign namespace");
  if (options.appVersion != null && options.appVersion !== profile.version) throw new Error("Conflicting EasyDesign app version");
  if (options.to != null && options.to !== to) throw new Error("Conflicting EasyDesign build target");
  if (options.signed === false) throw new Error("EasyDesign release builds must be signed");
  if (options.macAdhoc && (os !== "mac" || options.notarize || options.signed === true)) {
    throw new Error("--mac-adhoc is macOS-only and cannot be combined with --signed or --notarize");
  }
  return { ...options, namespace: profile.namespace, appVersion: profile.version, signed: !options.macAdhoc, portable: true, to };
}

async function releaseContext(os: "mac" | "win", options: ReleaseOptions) {
  if (!options.arch) throw new Error("release-ndsc requires --arch arm64 or x64");
  const profile = await readLocalReleaseProfile(os, options.arch);
  const resolved = resolveToolPackConfig(os, internalBuildOptions(os, profile, options));
  if (resolved.amrEndpointBinding || resolved.namespace !== profile.namespace) {
    throw new Error("Incompatible runtime binding or namespace for an EasyDesign release");
  }
  return { profile, resolved };
}

async function buildNative(os: "mac" | "win", options: ReleaseOptions, root: string, context: Awaited<ReturnType<typeof releaseContext>>) {
  const { profile, resolved } = context;
  if (!options.macAdhoc) await requireReleaseSigning(os);
  if (options.macAdhoc && resolved.webOutputMode !== "standalone") {
    throw new Error("EasyDesign ad-hoc signing requires the standalone web build");
  }
  await mkdir(root, { recursive: true });
  const buildRoot = await mkdtemp(join(root, "native-"));
  try {
    const config = {
      ...resolveToolPackConfig(os, internalBuildOptions(os, profile, {
        ...options, dir: buildRoot, cacheDir: resolved.roots.cacheRoot,
      })),
      easyDesign: profile.release,
      updateMetadataUrl: profile.metadataUrl,
    };
    const { stdout } = await promisify(execFile)("git", ["rev-parse", "HEAD"], { cwd: config.workspaceRoot });
    const upstream = JSON.parse(await readFile(join(config.workspaceRoot, "package.json"), "utf8")) as { version: string };
    const result = os === "mac" ? await packMac(config) : await packWin(config);
    const native = selectFiles(os, result);
    const basename = `EasyDesign-${profile.version}-${profile.target}`;
    const files = {
      installer: join(buildRoot, basename + (os === "mac" ? ".dmg" : "-setup.exe")),
      payload: join(buildRoot, basename + (os === "mac" ? "-payload.zip" : "-payload.7z")),
    };
    await rename(native.installer, files.installer);
    await rename(native.payload, files.payload);
    const entry = async (path: string) => {
      const { size, sha256 } = await describeFile(path);
      return { path: receiptRelativePath(buildRoot, path), size, sha256 };
    };
    const receipt: NativeReceipt = {
      schemaVersion: 1, version: profile.version, target: profile.target, builtAt: new Date().toISOString(),
      gitCommit: stdout.trim(), upstreamVersion: upstream.version,
      ...(options.macAdhoc ? { signing: "mac-adhoc" as const } : {}),
      files: { installer: await entry(files.installer), payload: await entry(files.payload) },
    };
    const receiptFile = join(buildRoot, "native-build.json");
    await writeFile(receiptFile, JSON.stringify(receipt, null, 2) + "\n", { flag: "wx" });
    return { receipt: receiptFile, installer: files.installer, payload: files.payload };
  } catch (error) {
    await rm(buildRoot, { force: true, recursive: true });
    throw error;
  }
}

export async function buildNdsc(os: "mac" | "win", options: ReleaseOptions) {
  const context = await releaseContext(os, options);
  return buildNative(os, options, join(context.resolved.roots.output.namespaceRoot, "release"), context);
}

export async function bundleNdsc(os: "mac" | "win", options: ReleaseOptions, receiptFile: string) {
  return bundleNative(await releaseContext(os, options), options, receiptFile);
}

async function bundleNative({ profile, resolved }: Awaited<ReturnType<typeof releaseContext>>, options: ReleaseOptions, receiptFile: string) {
  const receipt = parseReceipt(JSON.parse(await readFile(receiptFile, "utf8")));
  if (receipt.target !== profile.target || receipt.version !== profile.version) {
    throw new Error("EasyDesign native build receipt does not match the release version and target");
  }
  if ((receipt.signing === "mac-adhoc") !== (options.macAdhoc === true)) {
    throw new Error("EasyDesign build receipt and bundle signing mode differ; use --mac-adhoc on both steps for internal macOS packages");
  }
  const root = await realpath(dirname(resolve(receiptFile)));
  const resolveArtifact = async (role: keyof ReleaseFiles) => {
    const entry = receipt.files[role];
    const path = receiptPath(root, entry);
    if (await realpath(path) !== path) throw new Error("EasyDesign native artifact cannot be a symlink");
    const { size, sha256 } = await describeFile(path);
    if (size !== entry.size || sha256 !== entry.sha256) throw new Error("EasyDesign native artifact changed since build: " + role);
    return path;
  };
  const files = { installer: await resolveArtifact("installer"), payload: await resolveArtifact("payload") };
  const launcher = await verifyNativeRelease(files, profile, resolved);
  const { version, platform, arch, namespace, target } = profile;
  const output = join(resolved.roots.output.namespaceRoot, "release");
  await mkdir(output, { recursive: true });
  const filename = "EasyDesign-" + version + "-" + target + (options.macAdhoc ? "-adhoc.zip" : ".zip");
  return stageReleaseZip(output, join(output, filename), files, {
    schemaVersion: 1, product: "EasyDesign", channel: "stable", version, platform, arch, namespace,
    builtAt: receipt.builtAt, gitCommit: receipt.gitCommit, upstreamVersion: receipt.upstreamVersion, launcher,
  }, receipt.files);
}

export async function releaseNdsc(os: "mac" | "win", options: ReleaseOptions) {
  const context = await releaseContext(os, options);
  const build = await buildNative(os, options, join(context.resolved.roots.output.namespaceRoot, "release"), context);
  let release;
  try {
    release = await bundleNative(context, options, build.receipt);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(`${message}\nOriginal installer and payload retained; retry bundling with --receipt "${build.receipt}".`, { cause: error });
  }
  await rm(dirname(build.receipt), { force: true, recursive: true });
  return release;
}
