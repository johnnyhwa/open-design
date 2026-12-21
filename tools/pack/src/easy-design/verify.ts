import { execFile } from "node:child_process";
import { mkdir, mkdtemp, open, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { LAUNCHER_SCHEMA_VERSION } from "@open-design/launcher-proto";

import type { ToolPackConfig } from "../config/index.js";
import { resolveMacInstallIdentity } from "../mac/identity.js";
import { winResources } from "../resources/index.js";
import { validateWinLauncherPayloadArchive } from "../win/payload.js";
import { resolveSigntoolPath, resolveWinSigningConfig } from "../win/sign.js";
import type { ReleaseFiles } from "./archive.js";
import type { readReleaseProfile, resolveProfile } from "./profile.js";

const run = promisify(execFile);
type Profile = ReturnType<typeof resolveProfile>;
type BrandedProfile = Awaited<ReturnType<typeof readReleaseProfile>>;

export function checkManifest(input: Record<string, unknown>, profile: Profile) {
  if (input.schemaVersion !== LAUNCHER_SCHEMA_VERSION || input.channel !== "stable" ||
      input.namespace !== profile.namespace || input.version !== profile.version || input.platform !== profile.platform) {
    throw new Error("Native EasyDesign payload identity does not match the requested release");
  }
}

export function checkPackagedRelease(config: Record<string, unknown>, profile: BrandedProfile) {
  const release = config.easyDesign as Partial<BrandedProfile["release"]> | undefined;
  if (config.appVersion !== profile.version || config.namespace !== profile.namespace ||
      config.updateMetadataUrl !== profile.metadataUrl || release?.product !== profile.release.product ||
      release.releaseNotesUrl !== profile.release.releaseNotesUrl || release.authOrigin !== profile.release.authOrigin) {
    throw new Error("Packaged EasyDesign configuration does not match the requested release");
  }
}

export function macSigningIdentity(description: string, signed: boolean) {
  if (!signed) {
    if (/^Signature=adhoc$/m.test(description)) return "adhoc";
    throw new Error("EasyDesign internal macOS packages require a valid ad-hoc signature");
  }
  const team = /^TeamIdentifier=([A-Z0-9]+)$/m.exec(description)?.[1];
  if (team == null || !/^Authority=Developer ID Application:/m.test(description)) {
    throw new Error("EasyDesign macOS packages require a Developer ID Application signature");
  }
  return team;
}

async function checkMacBundle(bundle: string, profile: BrandedProfile, config: ToolPackConfig) {
  const identity = resolveMacInstallIdentity(config);
  await run("/usr/bin/codesign", ["--verify", "--deep", "--strict", bundle]);
  const { stderr } = await run("/usr/bin/codesign", ["-dvv", bundle]);
  const signer = macSigningIdentity(stderr, config.signed);
  const plist = join(bundle, "Contents", "Info.plist");
  const { stdout: bundleId } = await run("/usr/bin/plutil", ["-extract", "CFBundleIdentifier", "raw", "-o", "-", plist]);
  const { stdout: version } = await run("/usr/bin/plutil", ["-extract", "CFBundleShortVersionString", "raw", "-o", "-", plist]);
  const executable = join(bundle, "Contents", "MacOS", identity.executableName);
  const machine = await readMacExecutableArchitectures(executable);
  const expectedArch = profile.arch === "x64" ? "x86_64" : "arm64";
  if (bundleId.trim() !== identity.appId || version.trim() !== profile.version || machine.trim() !== expectedArch) {
    throw new Error("Unexpected EasyDesign macOS bundle identity, version, or CPU architecture");
  }
  checkPackagedRelease(JSON.parse(await readFile(join(bundle, "Contents", "Resources", "open-design-config.json"), "utf8")), profile);
  return signer;
}

async function readMacExecutableArchitectures(executable: string) {
  const lipoArgs = ["-archs", executable];
  if (process.arch === "x64") {
    const translated = await run("/usr/sbin/sysctl", ["-in", "sysctl.proc_translated"]);
    if (translated.stdout.trim() === "1") {
      return (await run("/usr/bin/arch", ["-arm64", "/usr/bin/lipo", ...lipoArgs])).stdout;
    }
  }
  return (await run("/usr/bin/lipo", lipoArgs)).stdout;
}

async function verifyMac(files: ReleaseFiles, profile: BrandedProfile, config: ToolPackConfig, root: string) {
  const identity = resolveMacInstallIdentity(config);
  const { stdout } = await run("/usr/bin/unzip", ["-p", files.payload, "manifest.json"]);
  const manifest = JSON.parse(stdout);
  checkManifest(manifest, profile);
  if (manifest.appBundleName !== identity.publicAppBundleName || manifest.host?.arch !== profile.arch ||
      manifest.entry?.executable !== "payload/" + identity.publicAppBundleName + "/Contents/MacOS/" + identity.executableName) {
    throw new Error("Unexpected EasyDesign macOS payload entry");
  }
  const directory = join(root, "extracted");
  await run("/usr/bin/ditto", ["-x", "-k", files.payload, directory]);
  const payloadSigner = await checkMacBundle(join(directory, "payload", identity.publicAppBundleName), profile, config);
  await run("/usr/bin/hdiutil", ["verify", files.installer]);
  const mount = join(root, "mounted");
  await mkdir(mount);
  await run("/usr/bin/hdiutil", ["attach", "-readonly", "-nobrowse", "-mountpoint", mount, files.installer]);
  try {
    if (await checkMacBundle(join(mount, identity.publicAppBundleName), profile, config) !== payloadSigner) {
      throw new Error("EasyDesign macOS installer and payload have different signing identities");
    }
  } finally {
    await run("/usr/bin/hdiutil", ["detach", mount]);
  }
}

async function assertX64Executable(path: string) {
  const file = await open(path, "r");
  try {
    const header = Buffer.alloc(64);
    const pe = Buffer.alloc(6);
    if ((await file.read(header, 0, header.length, 0)).bytesRead !== header.length || header.toString("ascii", 0, 2) !== "MZ" ||
        (await file.read(pe, 0, pe.length, header.readUInt32LE(60))).bytesRead !== pe.length ||
        pe.readUInt32LE(0) !== 0x4550 || pe.readUInt16LE(4) !== 0x8664) {
      throw new Error("EasyDesign Windows payload does not contain an x64 executable");
    }
  } finally {
    await file.close();
  }
}

async function verifyWin(files: ReleaseFiles, profile: BrandedProfile, config: ToolPackConfig, root: string) {
  const { manifest } = await validateWinLauncherPayloadArchive({
    expectedVersion: profile.version, namespace: profile.namespace, payloadPath: files.payload, workspaceRoot: config.workspaceRoot,
  });
  checkManifest(manifest, profile);
  await run(winResources.sevenZipExe, ["x", files.payload, "-o" + root, "payload/Open Design.exe",
    "payload/resources/open-design-config.json"], { windowsHide: true });
  const exe = join(root, "payload", "Open Design.exe");
  await assertX64Executable(exe);
  checkPackagedRelease(JSON.parse(await readFile(join(root, "payload", "resources", "open-design-config.json"), "utf8")), profile);
  const signing = resolveWinSigningConfig();
  const tool = await resolveSigntoolPath(signing.signtoolPath);
  for (const file of [exe, files.installer]) {
    await run(tool, ["verify", "/pa", "/all", file], { windowsHide: true });
    await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
      "$sig = Get-AuthenticodeSignature -LiteralPath $env:OD_EASY_VERIFY_FILE; if ($sig.Status -ne 'Valid' -or $sig.SignerCertificate.Thumbprint -ne $env:OD_EASY_VERIFY_SIGNER) { exit 1 }"],
      { windowsHide: true, env: { ...process.env, OD_EASY_VERIFY_FILE: file, OD_EASY_VERIFY_SIGNER: signing.certificateSha1 } });
  }
}

export async function verifyNativeRelease(files: ReleaseFiles, profile: BrandedProfile, config: ToolPackConfig) {
  const root = await mkdtemp(join(tmpdir(), "od-easydesign-verify-"));
  try {
    if (profile.platform === "darwin") await verifyMac(files, profile, config, root);
    else await verifyWin(files, profile, config, root);
    return { schema: LAUNCHER_SCHEMA_VERSION };
  } finally {
    await rm(root, { force: true, recursive: true });
  }
}
