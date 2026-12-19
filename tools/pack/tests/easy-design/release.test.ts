import { expect, it } from "vitest";

import { internalBuildOptions, selectFiles } from "@/easy-design/release.js";
import { resolveProfile } from "@/easy-design/profile.js";
import { parseReceipt } from "@/easy-design/receipt.js";
import { macSigningIdentity } from "@/easy-design/verify.js";

it("rejects receipts that can reach outside the native build directory", () => {
  const file = { path: "out/payload.zip", size: 10, sha256: "0".repeat(64) };
  const receipt = {
    schemaVersion: 1, target: "mac-arm64", version: "1.0.0", builtAt: "2026-12-18T00:00:00.000Z",
    gitCommit: "a".repeat(40), upstreamVersion: "0.27.4",
    files: { installer: { ...file, path: "out/installer.dmg" }, payload: file },
  };
  expect(parseReceipt(receipt)).toEqual(receipt);
  expect(parseReceipt({ ...receipt, signing: "mac-adhoc" }).signing).toBe("mac-adhoc");
  expect(() => parseReceipt({ ...receipt, signing: "mac-adhoc", target: "win-x64" })).toThrow();
  for (const path of ["../payload.zip", "out\\..\\payload.zip", "/payload.zip", "C:\\payload.zip", "C:payload.zip"]) {
    expect(() => parseReceipt({ ...receipt, files: { ...receipt.files, payload: { ...file, path } } })).toThrow();
  }
});

it("never substitutes a portable zip for the launcher payload", () => {
  const result = { installerPath: "setup.exe", portableZipPath: "portable.zip", payloadPath: null };
  expect(() => selectFiles("win", result)).toThrow(/original installer and payload/i);
  expect(selectFiles("win", { ...result, payloadPath: "original.7z" })).toEqual({
    installer: "setup.exe", payload: "original.7z",
  });
});

it("clearly separates the internal dedicated build from normal build options", () => {
  const profile = resolveProfile("win", "x64", "1.0.0", "https://ndsc.example.test", "win32", "x64");
  expect(internalBuildOptions("win", profile, { cacheDir: "sandbox" })).toMatchObject({
    namespace: "ndsc-local", appVersion: "1.0.0", to: "nsis", signed: true, portable: true, cacheDir: "sandbox",
  });
  expect(() => internalBuildOptions("win", profile, { namespace: "default" })).toThrow(/namespace/i);
  expect(() => internalBuildOptions("win", profile, { signed: false })).toThrow(/signed/i);
  expect(() => internalBuildOptions("win", profile, { macAdhoc: true })).toThrow(/macOS-only/i);
});

it("uses ad-hoc signing only when explicitly selected", () => {
  const profile = resolveProfile("mac", "arm64", "1.0.0", "https://ndsc.example.test", "darwin", "arm64");
  expect(internalBuildOptions("mac", profile, {}).signed).toBe(true);
  expect(internalBuildOptions("mac", profile, { macAdhoc: true }).signed).toBe(false);
  expect(() => internalBuildOptions("mac", profile, { macAdhoc: true, notarize: true })).toThrow();
  expect(macSigningIdentity("Signature=adhoc\nTeamIdentifier=not set\n", false)).toBe("adhoc");
  expect(() => macSigningIdentity("Signature=adhoc\nTeamIdentifier=not set\n", true)).toThrow(/Developer ID/);
  expect(() => macSigningIdentity("TeamIdentifier=not set\n", false)).toThrow(/ad-hoc/);
});
