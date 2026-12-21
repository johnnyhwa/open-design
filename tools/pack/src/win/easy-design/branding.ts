import { join } from "node:path";

import { internalDisplayName, type InternalRelease } from "../../easy-design/identity.js";
import { resourcesRoot } from "../../resources/index.js";

export function resolveEasyDesignWinIcon(namespace: string, release?: InternalRelease): string | undefined {
  return internalDisplayName(namespace, release) ? join(resourcesRoot, "easy-design", "icon.ico") : undefined;
}
