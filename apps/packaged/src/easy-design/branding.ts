import type { InternalRelease } from "./release.js";

export function resolveEasyDesignDesktopBrand(platform: NodeJS.Platform, namespace: string, appName: string, release?: InternalRelease) {
  if (platform === "win32" && namespace === "ndsc-local" && release) {
    return { windowTitle: release.product, useBundleIcon: false };
  }
  if (platform !== "darwin" || namespace !== "ndsc-local" || appName !== "EasyDesign") return undefined;
  return { windowTitle: appName, useBundleIcon: true };
}
