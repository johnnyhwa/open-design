type Profile = {
  easyDesign?: { product: "EasyDesign" };
  updateMetadataUrl: string | null;
};

export function packagedUpdate(outer: Profile, active: Profile): { metadataUrl: string | null } | undefined {
  if (!outer.easyDesign && !active.easyDesign) return undefined;
  return {
    metadataUrl: outer.easyDesign && active.easyDesign && outer.updateMetadataUrl === active.updateMetadataUrl
      ? outer.updateMetadataUrl : null,
  };
}
