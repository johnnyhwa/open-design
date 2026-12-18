import { readFileSync } from "node:fs";
import { basename, join } from "node:path";

import { describe, expect, it } from "vitest";

import { resolveToolPackConfig } from "@/config/index.js";
import { resolveMacInstallIdentity } from "@/mac/identity.js";
import { macAppExecutablePath, resolveMacPaths } from "@/mac/paths.js";
import { resourcesRoot } from "@/resources/index.js";

describe("EasyDesign macOS packaging", () => {
  it("uses the same branded bundle for build, install, and launch", () => {
    const config = resolveToolPackConfig("mac", { namespace: "ndsc-local" });
    const identity = resolveMacInstallIdentity(config);
    const paths = resolveMacPaths(config);

    expect(identity).toMatchObject({
      appId: "io.open-design.easydesign",
      installerTitle: "EasyDesign",
      productName: "EasyDesign",
    });
    expect(basename(paths.appPath)).toBe("EasyDesign.app");
    expect(basename(paths.installedAppPath)).toBe("EasyDesign.app");
    expect(basename(macAppExecutablePath(paths.appPath, identity.executableName))).toBe("EasyDesign");
    expect(readFileSync(join(resourcesRoot, identity.iconResource ?? "")).subarray(0, 4).toString()).toBe("icns");
  });

  it.each([
    ["default", undefined, "Open Design"],
    ["another-local", undefined, "Open Design"],
    ["release-beta", undefined, "Open Design Beta"],
    ["release-prerelease", undefined, "Open Design Prerelease"],
    ["release-preview", undefined, "Open Design Preview"],
    ["ndsc-local", "1.2.3-beta.1", "Open Design Beta"],
  ])("preserves upstream branding for %s (%s)", (namespace, appVersion, productName) => {
    const identity = resolveMacInstallIdentity({ namespace, appVersion });

    expect(identity.productName).toBe(productName);
    expect(identity.iconResource).toBeUndefined();
  });
});
