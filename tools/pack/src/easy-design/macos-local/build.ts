import { execFile, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { constants, createReadStream } from "node:fs";
import { access, mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, relative, resolve } from "node:path";
import { promisify } from "node:util";

import { readLocalReleaseSettings } from "../profile.js";

const capture = promisify(execFile);
const targetScript = "easy-design/build-macos-target.ts";

async function run(command: string, args: string[], cwd: string, env = process.env) {
  await new Promise<void>((complete, fail) => {
    const child = spawn(command, args, { cwd, env, stdio: "inherit" });
    child.once("error", fail);
    child.once("exit", (code, signal) => {
      if (code === 0) complete();
      else fail(new Error(`${command} ${args.slice(0, 3).join(" ")} failed (${signal ?? code})`));
    });
  });
}

export function snapshotFiles(listed: string, deleted: string, excluded: string) {
  const missing = new Set(deleted.split("\0"));
  return [...new Set(listed.split("\0"))]
    .filter((file) => file && !missing.has(file) && file !== excluded && !file.startsWith(`${excluded}/`));
}

async function makeSourceSnapshot(root: string, work: string) {
  const snapshot = join(work, "source");
  const options = { cwd: root, maxBuffer: 16 * 1024 * 1024 };
  const { stdout: commit } = await capture("git", ["rev-parse", "HEAD"], options);
  const { stdout: listed } = await capture("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], options);
  const { stdout: deleted } = await capture("git", ["ls-files", "-z", "--deleted"], options);
  const inventory = join(work, "source-files");
  const archive = join(work, "source.tar");
  const files = snapshotFiles(listed, deleted, relative(root, dirname(work)));
  await writeFile(inventory, files.join("\0") + "\0");
  await run("git", ["clone", "--quiet", "--shared", "--no-checkout", root, snapshot], root);
  await run("git", ["update-ref", "--no-deref", "HEAD", commit.trim()], snapshot);
  await run("git", ["read-tree", "HEAD"], snapshot);
  await run("/usr/bin/tar", ["-cf", archive, "--no-recursion", "--null", "-T", inventory], root);
  await run("/usr/bin/tar", ["-xf", archive], snapshot);
  await rm(archive);
  return snapshot;
}

async function prepareIntelNode(work: string) {
  const stem = `node-${process.version}-darwin-x64`;
  const file = `${stem}.tar.gz`;
  const origin = `https://nodejs.org/dist/${process.version}`;
  const archive = join(work, file);
  const sums = join(work, "SHASUMS256.txt");
  await run("curl", ["-fsSL", "--retry", "2", "-o", archive, `${origin}/${file}`], work);
  await run("curl", ["-fsSL", "--retry", "2", "-o", sums, `${origin}/SHASUMS256.txt`], work);
  const expected = (await readFile(sums, "utf8")).split("\n")
    .map((line) => line.trim().split(/\s+/))
    .find(([, filename]) => filename === file)?.[0];
  const digest = createHash("sha256");
  for await (const chunk of createReadStream(archive)) digest.update(chunk);
  if (!expected || digest.digest("hex") !== expected) throw new Error(`Node checksum mismatch: ${file}`);
  await run("/usr/bin/tar", ["-xzf", archive, "-C", work], work);
  await rm(archive);
  const bin = join(work, stem, "bin");
  const { stdout } = await capture(join(bin, "node"), ["-p", "process.arch"]);
  if (stdout.trim() !== "x64") throw new Error("The isolated Node runtime must report x64");
  return bin;
}

async function nativeDmgBuilder(root: string) {
  if (process.env.CUSTOM_DMGBUILD_PATH) return resolve(root, process.env.CUSTOM_DMGBUILD_PATH);
  const cache = resolve(root, process.env.ELECTRON_BUILDER_CACHE || join(homedir(), "Library", "Caches", "electron-builder"));
  const candidates: { executable: string; mtime: number }[] = [];
  for (const release of await readdir(cache).catch(() => [])) {
    if (!release.startsWith("dmg-builder@")) continue;
    for (const folder of await readdir(join(cache, release)).catch(() => [])) {
      if (!folder.startsWith("dmgbuild-bundle-arm64-")) continue;
      const executable = join(cache, release, folder, "dmgbuild");
      try {
        await access(executable, constants.X_OK);
        candidates.push({ executable, mtime: (await stat(executable)).mtimeMs });
      } catch {
        continue;
      }
    }
  }
  const newest = candidates.sort((first, second) => second.mtime - first.mtime)[0];
  if (!newest) throw new Error("ARM64 dmgbuild was not found after the ARM build; set CUSTOM_DMGBUILD_PATH to the native dmgbuild executable");
  return newest.executable;
}

export async function buildLocalMacPackages(root = process.cwd()) {
  if (process.platform !== "darwin" || process.arch !== "arm64" || !process.version.startsWith("v24.")) {
    throw new Error("Run pnpm build:mac on Apple Silicon with native ARM64 Node 24");
  }
  try {
    await capture("/usr/bin/arch", ["-x86_64", "/usr/bin/true"]);
  } catch {
    throw new Error("Install Rosetta first: softwareupdate --install-rosetta");
  }

  const { authOrigin, updateOrigin } = await readLocalReleaseSettings(process.env, join(root, ".env.local"));
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    OD_NDSC_AUTH_ORIGIN: authOrigin,
    NDSC_RELEASE_ORIGIN: updateOrigin,
  };
  const tmp = join(root, ".tmp");
  await mkdir(tmp, { recursive: true });
  const output = await mkdtemp(join(tmp, "easydesign-mac-"));
  const work = join(output, "work");
  await mkdir(work);
  console.log(`EasyDesign macOS output: ${output}`);

  try {
    const snapshot = await makeSourceSnapshot(root, work);
    const intelBin = await prepareIntelNode(work);
    const intelEnv = { ...env, PATH: `${intelBin}:${env.PATH ?? ""}` };
    const intelCorepack = join(intelBin, "corepack");
    await run(intelCorepack, ["enable", "--install-directory", intelBin], snapshot, intelEnv);
    await run(intelCorepack, ["pnpm", "install", "--frozen-lockfile", "--reporter=append-only"], snapshot, intelEnv);

    console.log("Building mac-arm64...");
    await run("corepack", ["pnpm", "exec", "tsx", targetScript, output, join(work, "arm64")], join(root, "tools", "pack"), env);
    console.log("Building mac-x64...");
    await run(intelCorepack, ["pnpm", "exec", "tsx", targetScript, output, join(work, "x64")], join(snapshot, "tools", "pack"), {
      ...intelEnv,
      CUSTOM_DMGBUILD_PATH: await nativeDmgBuilder(root),
      OD_TOOLS_PACK_HYPERFRAMES_SMOKE_TIMEOUT_MS: "120000",
    });
    await rm(work, { recursive: true, force: true });
    console.log(`macOS packages ready: ${output}`);
  } catch (error) {
    throw new Error(`macOS packaging failed: ${error instanceof Error ? error.message : String(error)}\nOutputs and build files retained at ${output}`, { cause: error });
  }
}
