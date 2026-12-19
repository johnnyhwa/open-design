const exactVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const sha256 = /^[a-f0-9]{64}$/;

const definitions = {
  "mac-arm64": { key: "mac", arch: "arm64", payload: "payload.zip", installer: "dmg", suffix: "-arm64.dmg" },
  "mac-x64": { key: "macIntel", arch: "x64", payload: "payload.zip", installer: "dmg", suffix: "-x64.dmg" },
  "win-x64": { key: "win", arch: "x64", payload: "payload.7z", installer: "installer", suffix: "-setup.exe" },
} as const;

export type Target = keyof typeof definitions;

export function internalTarget(platform: string, arch: string): Target | undefined {
  if (platform === "darwin" && arch === "arm64") return "mac-arm64";
  if (platform === "darwin" && arch === "x64") return "mac-x64";
  if (platform === "win32" && arch === "x64") return "win-x64";
}

function isVersion(value: unknown): value is string {
  return typeof value === "string" && exactVersion.test(value) &&
    value.split(".").every((part) => Number.isSafeInteger(Number(part)));
}

function record(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function installerName(target: Target, version: string) {
  return "EasyDesign-" + version + definitions[target].suffix;
}

export function isInternalArtifactPath(relativePath: string, target: Target): boolean {
  const [version, name, ...rest] = relativePath.split("/");
  return rest.length === 0 && isVersion(version) &&
    (name === definitions[target].payload || name === installerName(target, version));
}

export function inspectInternalFeed(source: string, target: Target) {
  const shape = definitions[target];
  return (body: Record<string, unknown>): "paused" | "valid" | "invalid" => {
    if (body.channel !== "stable") return "invalid";
    if (body.distribution === "paused" && body.product === "EasyDesign" && Object.keys(body).length === 3) return "paused";
    const version = body.releaseVersion;
    const schema = record(body.launcher).schema;
    const platforms = record(body.platforms);
    if (!isVersion(version) || typeof schema !== "number" || !Number.isSafeInteger(schema) || schema < 1 ||
        body.control != null || body.distribution != null || body.stableVersion != null ||
        Object.keys(platforms).length !== 1) return "invalid";
    const platform = record(platforms[shape.key]);
    if (platform.enabled !== true || platform.arch !== shape.arch) return "invalid";
    const artifacts = record(platform.artifacts);
    if (Object.keys(artifacts).length !== 2) return "invalid";
    for (const [role, name] of [["payload", shape.payload], [shape.installer, installerName(target, version)]]) {
      const item = record(artifacts[role]);
      if (item.name !== name || item.url !== new URL("../" + version + "/" + name, source).href ||
          typeof item.sha256 !== "string" || !sha256.test(item.sha256) ||
          typeof item.size !== "number" || !Number.isSafeInteger(item.size) || item.size < 1 ||
          Object.keys(item).length !== 4) return "invalid";
    }
    return "valid";
  };
}
