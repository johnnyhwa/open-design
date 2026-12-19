import { isAbsolute, relative, resolve, sep } from "node:path";

export type NativeFile = { path: string; size: number; sha256: string };
export type NativeReceipt = {
  schemaVersion: 1;
  target: string;
  version: string;
  builtAt: string;
  gitCommit: string;
  upstreamVersion: string;
  signing?: "mac-adhoc";
  files: { installer: NativeFile; payload: NativeFile };
};

function record(value: unknown): Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

function nativeFile(value: unknown): NativeFile {
  const { path, size, sha256 } = record(value);
  if (typeof path !== "string" || !path || path.includes("\0") || /[:]/.test(path) || isAbsolute(path) ||
      path.split(/[\\/]/).some((part) => !part || part === "." || part === "..") ||
      typeof size !== "number" || !Number.isSafeInteger(size) || size < 1 ||
      typeof sha256 !== "string" || !/^[a-f0-9]{64}$/.test(sha256)) {
    throw new Error("Invalid EasyDesign native artifact receipt");
  }
  return { path, size, sha256 };
}

export function parseReceipt(value: unknown): NativeReceipt {
  const { schemaVersion, target, version, builtAt, gitCommit, upstreamVersion, signing, files } = record(value);
  if (schemaVersion !== 1 || typeof target !== "string" || !["mac-arm64", "mac-x64", "win-x64"].includes(target) ||
      typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version) ||
      typeof builtAt !== "string" || !Number.isFinite(Date.parse(builtAt)) || new Date(builtAt).toISOString() !== builtAt ||
      typeof gitCommit !== "string" || !/^[a-f0-9]{40}$/.test(gitCommit) ||
      typeof upstreamVersion !== "string" || !upstreamVersion ||
      (signing !== undefined && (signing !== "mac-adhoc" || !target.startsWith("mac-")))) {
    throw new Error("Invalid EasyDesign native build receipt");
  }
  return { schemaVersion, target, version, builtAt, gitCommit, upstreamVersion, ...(signing ? { signing } : {}), files: {
    installer: nativeFile(record(files).installer), payload: nativeFile(record(files).payload),
  } };
}

export function receiptRelativePath(root: string, path: string) {
  return relative(root, path).split(sep).join("/");
}

export function receiptPath(root: string, file: NativeFile) {
  return resolve(root, file.path);
}
