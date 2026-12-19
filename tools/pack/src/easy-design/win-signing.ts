import type { ToolPackConfig } from "../config/index.js";
import { signAndVerifyWinFile } from "../win/sign.js";
import { EASY_DESIGN_NAMESPACE } from "./identity.js";

export function resolveEasyDesignPayloadSigner(config: Pick<ToolPackConfig, "easyDesign" | "namespace" | "signed">) {
  if (config.easyDesign?.product !== "EasyDesign") return undefined;
  if (config.namespace !== EASY_DESIGN_NAMESPACE || !config.signed) {
    throw new Error("EasyDesign Windows payloads require an internal namespace and signing");
  }
  return signAndVerifyWinFile;
}
