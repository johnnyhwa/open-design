import { expect, it } from "vitest";

import { resolveAppVersionInfo } from "../../src/app-version.js";

const notes = "https://docs.popo.netease.com/team/pc/sample/pageDetail/0123456789abcdef0123456789abcdef";

it("presents the running internal release version without inventing a package version", () => {
  const env = { OD_APP_VERSION: "1.0.1", OD_EASY_DESIGN_NOTES_URL: notes };
  expect(resolveAppVersionInfo({ env, platform: "darwin", resourcesPath: "/Unused/Example/Contents/Resources" }))
    .toMatchObject({ version: "1.0.1", channel: "stable", easyDesign: { product: "EasyDesign", releaseNotesUrl: notes } });
  expect(resolveAppVersionInfo({ env, platform: "darwin", resourcesPath: "", execPath: "/usr/bin/node" }).easyDesign)
    .toBeUndefined();
  expect(resolveAppVersionInfo({ env: { ...env, OD_EASY_DESIGN_NOTES_URL: "https://elsewhere.example/" },
    resourcesPath: "/Unused/Example/Contents/Resources" }).easyDesign).toBeUndefined();
  expect(resolveAppVersionInfo({ env: { ...env, OD_RESOURCE_ROOT: "unused" },
    platform: "win32", resourcesPath: "", execPath: "C:\\Unused\\Open Design.exe" }))
    .toMatchObject({ version: "1.0.1", channel: "stable", packaged: true, easyDesign: { product: "EasyDesign", releaseNotesUrl: notes } });
});
