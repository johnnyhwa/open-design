export function resolveEasyDesignDesktopBrand(platform: NodeJS.Platform, namespace: string, appName: string) {
  if (platform !== "darwin" || namespace !== "ndsc-local" || appName !== "EasyDesign") return undefined;
  return { windowTitle: appName, useBundleIcon: true };
}
