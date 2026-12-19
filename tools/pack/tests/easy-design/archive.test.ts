import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import { describeFile, stageReleaseZip } from "../../src/easy-design/archive.js";
import { checkManifest, checkPackagedRelease } from "../../src/easy-design/verify.js";
import { resolveProfile } from "../../src/easy-design/profile.js";

const fixture = JSON.parse(await readFile(new URL("./fixtures/v1.json", import.meta.url), "utf8"));

it("retains byte-exact artifacts and the cross-repository manifest", async () => {
  const root = await mkdtemp(join(tmpdir(), "ndsc-release-"));
  try {
    const installer = join(root, "local.dmg");
    const payload = join(root, "local.zip");
    await writeFile(installer, "abc");
    await writeFile(payload, "hello");
    const output = join(root, "EasyDesign.zip");
    const meta = { ...fixture };
    delete meta.artifacts;
    const result = await stageReleaseZip(root, output, { installer, payload }, meta);
    expect(result.manifest).toEqual(fixture);
    expect(await describeFile(output)).toMatchObject({ name: "EasyDesign.zip", size: expect.any(Number) });
    await expect(stageReleaseZip(root, output, { installer, payload }, meta)).rejects.toMatchObject({ code: "EEXIST" });
    expect(await describeFile(output)).toMatchObject({ sha256: result.archive.sha256 });
    expect(await readFile(installer, "utf8")).toBe("abc");
    expect(await readFile(payload, "utf8")).toBe("hello");
    await expect(stageReleaseZip(root, join(root, "mismatch.zip"), { installer, payload }, meta, {
      installer: fixture.artifacts.installer, payload: { ...fixture.artifacts.payload, size: 6 },
    })).rejects.toThrow(/changed before release packaging/i);
    expect(await describeFile(payload)).toMatchObject({ size: 5, sha256: fixture.artifacts.payload.sha256 });
    await writeFile(payload, "");
    await expect(describeFile(payload)).rejects.toThrow(/empty/i);
  } finally {
    await rm(root, { force: true, recursive: true });
  }
});

it("rejects mismatched manifest identity and packaged configuration", () => {
  const profile = resolveProfile("mac", "arm64", "1.0.1", "https://ndsc.example.test", "darwin", "arm64");
  const release = { product: "EasyDesign", releaseNotesUrl: "https://docs.popo.netease.com/example" } as const;
  const inner = { schemaVersion: 1, namespace: "ndsc-local", version: "1.0.1", platform: "darwin", channel: "stable" };
  checkManifest(inner, profile);
  expect(() => checkManifest({ ...inner, namespace: "default" }, profile)).toThrow(/identity/i);
  const config = { appVersion: profile.version, namespace: profile.namespace, easyDesign: release, updateMetadataUrl: profile.metadataUrl };
  checkPackagedRelease(config, { ...profile, release });
  expect(() => checkPackagedRelease({ ...config, updateMetadataUrl: "https://ndsc-stale.example.test" },
    { ...profile, release })).toThrow(/configuration/i);
});
