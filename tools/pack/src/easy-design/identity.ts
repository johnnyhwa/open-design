export type InternalRelease = {
  product: "EasyDesign";
  releaseNotesUrl: string;
  authOrigin?: string;
  windowsInstallerOnly?: true;
};

export const EASY_DESIGN_NAMESPACE = "ndsc-local";

export function internalDisplayName(namespace: string, release?: InternalRelease): string | undefined {
  return namespace === EASY_DESIGN_NAMESPACE ? release?.product : undefined;
}
