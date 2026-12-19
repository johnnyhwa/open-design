export function internalVersionFields(packaged: boolean, value: string | undefined) {
  if (!packaged || !value || !URL.canParse(value)) return {};
  const url = new URL(value);
  if (url.origin !== "https://docs.popo.netease.com" || url.username || url.password) return {};
  return { easyDesign: { product: "EasyDesign" as const, releaseNotesUrl: url.href } };
}
