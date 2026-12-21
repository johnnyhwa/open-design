import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseEnv } from "node:util";

import { WORKSPACE_ROOT } from "../config/index.js";
import { EASY_DESIGN_NAMESPACE, type InternalRelease } from "./identity.js";

export function resolveProfile(os: "mac" | "win", arch: string, version: string, origin: string,
  host: NodeJS.Platform = process.platform, machine: string = process.arch) {
  const platform = os === "mac" ? "darwin" : "win32";
  if (platform !== host || arch !== machine || !(arch === "x64" || (os === "mac" && arch === "arm64"))) {
    throw new Error("EasyDesign release target must match a supported build host and process architecture");
  }
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(version) ||
      !version.split(".").every((part) => Number.isSafeInteger(Number(part)))) {
    throw new Error("EasyDesign release version must be an exact three-part version");
  }
  const base = URL.canParse(origin) ? new URL(origin) : undefined;
  if (base?.protocol !== "https:" || base.origin !== origin ||
      base.hostname === "open-design.ai" || base.hostname.endsWith(".open-design.ai")) {
    throw new Error("NDSC_RELEASE_ORIGIN must be the exact internal HTTPS origin");
  }
  const target = os === "mac" ? arch === "arm64" ? "mac-arm64" : "mac-x64" : "win-x64";
  return {
    target, platform, arch, version, namespace: EASY_DESIGN_NAMESPACE,
    metadataUrl: base.origin + "/releases/open-design/" + target + "/latest/metadata.json",
  };
}

export async function readReleaseProfile(os: "mac" | "win", arch: string, env: NodeJS.ProcessEnv = process.env,
  host: NodeJS.Platform = process.platform, machine: string = process.arch) {
  const raw = JSON.parse(await readFile(join(WORKSPACE_ROOT, "tools/pack/easy-design/release.json"), "utf8")) as Record<string, unknown>;
  const url = typeof raw.releaseNotesUrl === "string" && URL.canParse(raw.releaseNotesUrl) ? new URL(raw.releaseNotesUrl) : undefined;
  if (raw.productName !== "EasyDesign" || raw.channel !== "stable" || typeof raw.version !== "string" ||
      raw.updateOrigin !== "NDSC_RELEASE_ORIGIN" || url?.origin !== "https://docs.popo.netease.com" ||
      url.username || url.password || !/^\/team\/pc\/[a-z0-9]+\/pageDetail\/[a-f0-9]{32}$/i.test(url.pathname)) {
    throw new Error("Invalid EasyDesign release profile");
  }
  const settings = resolveReleaseSettings(env);
  const release: InternalRelease = {
    product: "EasyDesign", releaseNotesUrl: url.href,
    ...(settings.authOrigin ? { authOrigin: settings.authOrigin } : {}),
  };
  return { ...resolveProfile(os, arch, raw.version, settings.updateOrigin, host, machine), release };
}

export function resolveReleaseSettings(env: NodeJS.ProcessEnv, local: NodeJS.ProcessEnv = {}) {
  const origin = env.OD_NDSC_AUTH_ORIGIN?.trim() || local.OD_NDSC_AUTH_ORIGIN?.trim();
  let authOrigin: string | undefined;
  if (origin) {
    const url = URL.canParse(origin) ? new URL(origin) : undefined;
    if (url?.protocol !== "https:" || (origin !== url.origin && origin !== url.origin + "/")) {
      throw new Error("OD_NDSC_AUTH_ORIGIN must be the exact NDSC HTTPS origin");
    }
    authOrigin = url.origin;
  }
  return {
    authOrigin,
    updateOrigin: env.NDSC_RELEASE_ORIGIN?.trim() || local.NDSC_RELEASE_ORIGIN?.trim() || authOrigin || "",
  };
}

export async function readLocalReleaseSettings(env: NodeJS.ProcessEnv, file = join(WORKSPACE_ROOT, ".env.local")) {
  const body = await readFile(file, "utf8").catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return "";
    throw error;
  });
  return resolveReleaseSettings(env, parseEnv(body.replace(/^\uFEFF/, "")));
}

export async function readLocalReleaseProfile(os: "mac" | "win", arch: string, env: NodeJS.ProcessEnv = process.env) {
  const { authOrigin, updateOrigin } = await readLocalReleaseSettings(env);
  return readReleaseProfile(os, arch, { OD_NDSC_AUTH_ORIGIN: authOrigin, NDSC_RELEASE_ORIGIN: updateOrigin });
}
