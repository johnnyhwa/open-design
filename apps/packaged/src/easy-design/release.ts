export type InternalRelease = { product: "EasyDesign"; releaseNotesUrl: string; authOrigin?: string };

export function readInternalRelease(value: unknown, namespace: string): InternalRelease | undefined {
  if (value === undefined) return undefined;
  const fields = value as Partial<InternalRelease> | null;
  if (namespace !== "ndsc-local" || fields?.product !== "EasyDesign" ||
      typeof fields.releaseNotesUrl !== "string" || !URL.canParse(fields.releaseNotesUrl)) {
    throw new Error("Invalid packaged EasyDesign release identity");
  }
  const url = new URL(fields.releaseNotesUrl);
  if (url.origin !== "https://docs.popo.netease.com" || url.username || url.password) {
    throw new Error("Invalid packaged EasyDesign release notes URL");
  }
  const authOrigin = fields.authOrigin;
  if (authOrigin !== undefined) {
    const authUrl = typeof authOrigin === "string" && URL.canParse(authOrigin) ? new URL(authOrigin) : undefined;
    if (authUrl?.protocol !== "https:" || authUrl.origin !== authOrigin) {
      throw new Error("Invalid packaged EasyDesign account origin");
    }
  }
  return { product: "EasyDesign", releaseNotesUrl: url.href, ...(authOrigin ? { authOrigin } : {}) };
}

export function internalDaemonEnvironment(release: InternalRelease | undefined): NodeJS.ProcessEnv {
  return release ? {
    OD_EASY_DESIGN_NOTES_URL: release.releaseNotesUrl,
    OD_WHATS_NEW_URL: "data:application/json,%7B%7D",
    ...(release.authOrigin ? { OD_NDSC_AUTH_ORIGIN: release.authOrigin } : {}),
  } : {};
}
