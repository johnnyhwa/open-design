import { expect, it } from "vitest";

import { releaseArguments } from "@/easy-design/release-args.js";

it.each([
  ["win32", "x64", "win"],
  ["darwin", "arm64", "mac"],
  ["darwin", "x64", "mac"],
] as const)("infers the signed build target on %s/%s", (platform, arch, os) => {
  expect(releaseArguments([], false, platform, arch)).toMatchObject({
    os, options: { arch, macAdhoc: false }, checkSigning: false, installerOnly: false, nativeOnly: false,
  });
});

it("retains explicit targets and permits receipt recovery without a platform-specific command", () => {
  expect(releaseArguments(["--target", "win-x64", "--receipt", "native-build.json"], true, "win32", "x64"))
    .toMatchObject({ os: "win", options: { arch: "x64" }, receipt: "native-build.json" });
});

it("keeps unsigned installer-only and signing preflight as separate explicit Windows modes", () => {
  expect(releaseArguments(["--check-signing"], false, "win32", "x64")).toMatchObject({ checkSigning: true, installerOnly: false });
  expect(releaseArguments(["--installer-only"], false, "win32", "x64")).toMatchObject({ installerOnly: true, checkSigning: false });
  expect(() => releaseArguments(["--installer-only", "--native-only"], false, "win32", "x64")).toThrow(/mutually exclusive/);
  expect(() => releaseArguments(["--installer-only"], false, "darwin", "arm64")).toThrow(/Windows-only/);
  expect(() => releaseArguments(["--check-signing", "--mac-adhoc"], false, "win32", "x64")).toThrow();
  expect(() => releaseArguments([], false, "linux", "x64")).toThrow(/--target/);
});
