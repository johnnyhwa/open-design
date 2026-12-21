import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { resolveProfile, readLocalReleaseSettings, readReleaseProfile, resolveReleaseSettings } from "@/easy-design/profile.js";

const origin = "https://ndsc.example.test";

describe("EasyDesign release profile", () => {
  it("uses only the local NDSC origins and allows an explicit update origin", () => {
    const local = { OD_NDSC_AUTH_ORIGIN: origin + "/", UNRELATED_SECRET: "never-shipped" };
    expect(resolveReleaseSettings({}, local)).toEqual({ authOrigin: origin, updateOrigin: origin });
    expect(resolveReleaseSettings({ NDSC_RELEASE_ORIGIN: "https://updates.example.test" }, local))
      .toEqual({ authOrigin: origin, updateOrigin: "https://updates.example.test" });
    expect(() => resolveReleaseSettings({}, { OD_NDSC_AUTH_ORIGIN: "https://user:secret@ndsc.example.test" })).toThrow();
  });

  it("loads Windows UTF-8 BOM and CRLF dotenv files without inheriting unrelated keys", async () => {
    const root = await mkdtemp(join(tmpdir(), "easy-win-env-"));
    try {
      const path = join(root, ".env.local");
      const updates = "https://updates.example.test";
      await writeFile(path, `\uFEFFOD_NDSC_AUTH_ORIGIN="${origin}/"\r\nNDSC_RELEASE_ORIGIN=${updates}\r\nUNRELATED_SECRET=never-shipped\r\n`);
      await expect(readLocalReleaseSettings({ OD_NDSC_AUTH_ORIGIN: "  ", NDSC_RELEASE_ORIGIN: "" }, path))
        .resolves.toEqual({ authOrigin: origin, updateOrigin: updates });
      await expect(readLocalReleaseSettings({ OD_NDSC_AUTH_ORIGIN: updates }, path))
        .resolves.toEqual({ authOrigin: updates, updateOrigin: updates });
    } finally {
      await rm(root, { force: true, recursive: true });
    }
  });
  it.each([
    ["mac", "darwin", "arm64", "mac-arm64"],
    ["mac", "darwin", "x64", "mac-x64"],
    ["win", "win32", "x64", "win-x64"],
  ] as const)("binds %s %s %s to its feed", (os, host, arch, target) => {
    expect(resolveProfile(os, arch, "1.0.0", origin, host, arch)).toMatchObject({
      target, platform: host, arch, version: "1.0.0", namespace: "ndsc-local",
      metadataUrl: origin + "/releases/open-design/" + target + "/latest/metadata.json",
    });
  });

  it("does not label a different host architecture as the requested target", () => {
    expect(() => resolveProfile("mac", "x64", "1.0.0", origin, "darwin", "arm64")).toThrow(/target/i);
    expect(() => resolveProfile("win", "arm64", "1.0.0", origin, "win32", "arm64")).toThrow(/target/i);
  });

  it.each(["1.00.0", "v1.0.0", "1.0.0-beta.1", "9007199254740993.0.1"])("rejects %s", (version) => {
    expect(() => resolveProfile("mac", "arm64", version, origin, "darwin", "arm64")).toThrow(/version/i);
  });

  it.each(["", "http://ndsc.example.test", "https://user@ndsc.example.test", "https://ndsc.example.test/releases",
    "https://releases.open-design.ai", "https://open-design.ai"])("rejects source %s", (source) => {
    expect(() => resolveProfile("mac", "arm64", "1.0.0", source, "darwin", "arm64")).toThrow(/origin/i);
  });

  it("reads the committed 1.0.1 profile with an operator-supplied origin", async () => {
    const result = await readReleaseProfile("mac", "arm64", { NDSC_RELEASE_ORIGIN: origin }, "darwin", "arm64");
    expect(result).toMatchObject({ version: "1.0.1", release: { product: "EasyDesign",
      releaseNotesUrl: "https://docs.popo.netease.com/team/pc/g3q6dky4/pageDetail/64c4f03b3537471cb3966b0f4ec0fb82?popo_locale=zh&xyz=1797583839723" } });
  });
});
