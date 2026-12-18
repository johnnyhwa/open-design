export function resolveEasyDesignMacBrand(namespace: string) {
  if (namespace !== "ndsc-local") return undefined;
  return {
    appId: "io.open-design.easydesign",
    productName: "EasyDesign",
    iconResource: "easy-design/icon.icns",
  };
}
