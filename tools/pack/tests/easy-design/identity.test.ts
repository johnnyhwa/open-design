import { expect, it } from "vitest";

import { resolveMacInstallIdentity } from "@/mac/identity.js";
import { resolveWinInstallIdentity } from "@/win/identity.js";

it("keeps the current macOS internal application identity", () => {
  expect(resolveMacInstallIdentity({ namespace: "ndsc-local", appVersion: "1.0.0" }))
    .toMatchObject({ appId: "io.open-design.easydesign", publicAppBundleName: "EasyDesign.app" });
});

it("brands only a marked internal Windows package without changing the executable or uninstall key", () => {
  const config = { namespace: "ndsc-local", appVersion: "1.0.0" };
  const legacy = resolveWinInstallIdentity(config);
  const branded = resolveWinInstallIdentity({ ...config, easyDesign: {
    product: "EasyDesign", releaseNotesUrl: "https://docs.popo.netease.com/team/pc/sample/pageDetail/0123456789abcdef0123456789abcdef",
  } });
  expect(branded).toMatchObject({ displayName: "EasyDesign", exeName: "Open Design.exe", shortcutName: "EasyDesign.lnk" });
  expect(branded.registryKey).toBe(legacy.registryKey);
  expect(legacy.displayName).not.toBe(branded.displayName);
  expect(branded.registryKey).not.toBe(resolveWinInstallIdentity({ ...config, namespace: "default" }).registryKey);
});

it("keeps the existing internal registration while naming the installer-only executable EasyDesign.exe", () => {
  const config = { namespace: "ndsc-local", appVersion: "1.0.0", easyDesign: {
    product: "EasyDesign", releaseNotesUrl: "https://docs.popo.netease.com/example",
  } } as const;
  const signed = resolveWinInstallIdentity(config);
  expect(resolveWinInstallIdentity({ ...config, easyDesign: { ...config.easyDesign, windowsInstallerOnly: true } }))
    .toEqual({ ...signed, exeName: "EasyDesign.exe" });
  expect(resolveWinInstallIdentity({ ...config, namespace: "default", easyDesign: { ...config.easyDesign, windowsInstallerOnly: true } }).exeName)
    .toBe("Open Design.exe");
});
