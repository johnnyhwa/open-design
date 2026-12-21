import { parseArgs } from "node:util";

export function releaseArguments(args: string[], bundle = false) {
  const { values } = parseArgs({
    args,
    options: {
      target: { type: "string" },
      dir: { type: "string" },
      receipt: { type: "string" },
      notarize: { type: "boolean" },
      "mac-adhoc": { type: "boolean" },
      "native-only": { type: "boolean" },
    },
  });
  const { target, dir, receipt, notarize } = values;
  const macAdhoc = values["mac-adhoc"] === true;
  const selected = target === "mac-arm64" ? { os: "mac" as const, arch: "arm64" }
    : target === "mac-x64" ? { os: "mac" as const, arch: "x64" }
    : target === "win-x64" ? { os: "win" as const, arch: "x64" } : null;
  if (!selected) throw new Error("--target must be mac-arm64, mac-x64 or win-x64");
  if (bundle && typeof receipt !== "string") throw new Error("--receipt must point to native-build.json from the build script");
  if (!bundle && receipt !== undefined) throw new Error("--receipt only applies to bundle-release");
  if (bundle && notarize !== undefined) throw new Error("--notarize only applies to build");
  if (bundle && values["native-only"]) throw new Error("--native-only only applies to build");
  if (selected.os === "win" && notarize) throw new Error("--notarize only applies to macOS");
  return {
    os: selected.os, options: { arch: selected.arch, dir, notarize: notarize === true, macAdhoc },
    receipt, nativeOnly: values["native-only"] === true,
  };
}
