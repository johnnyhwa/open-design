import { parseArgs } from "node:util";

export function releaseArguments(args: string[], bundle = false, platform = process.platform, arch = process.arch) {
  const { values } = parseArgs({
    args,
    options: {
      target: { type: "string" },
      dir: { type: "string" },
      receipt: { type: "string" },
      notarize: { type: "boolean" },
      "mac-adhoc": { type: "boolean" },
      "native-only": { type: "boolean" },
      "check-signing": { type: "boolean" },
      "installer-only": { type: "boolean" },
    },
  });
  const { target = platform === "win32" ? `win-${arch}` : platform === "darwin" ? `mac-${arch}` : undefined,
    dir, receipt, notarize } = values;
  const macAdhoc = values["mac-adhoc"] === true;
  const checkSigning = values["check-signing"] === true;
  const installerOnly = values["installer-only"] === true;
  const nativeOnly = values["native-only"] === true;
  const selected = target === "mac-arm64" ? { os: "mac" as const, arch: "arm64" }
    : target === "mac-x64" ? { os: "mac" as const, arch: "x64" }
    : target === "win-x64" ? { os: "win" as const, arch: "x64" } : null;
  if (!selected) throw new Error("--target must be mac-arm64, mac-x64 or win-x64");
  if (bundle && typeof receipt !== "string") throw new Error("--receipt must point to native-build.json from the build script");
  if (!bundle && receipt !== undefined) throw new Error("--receipt only applies to bundle-release");
  if (bundle && notarize !== undefined) throw new Error("--notarize only applies to build");
  if (bundle && (nativeOnly || checkSigning || installerOnly)) {
    throw new Error("--native-only, --check-signing and --installer-only only apply to build");
  }
  if (Number(nativeOnly) + Number(checkSigning) + Number(installerOnly) > 1) {
    throw new Error("--native-only, --check-signing and --installer-only are mutually exclusive");
  }
  if ((checkSigning || installerOnly) && (selected.os !== "win" || macAdhoc)) {
    throw new Error("--check-signing and --installer-only are Windows-only");
  }
  if (selected.os === "win" && notarize) throw new Error("--notarize only applies to macOS");
  return {
    os: selected.os, options: { arch: selected.arch, dir, notarize: notarize === true, macAdhoc },
    receipt, nativeOnly, checkSigning, installerOnly,
  };
}
