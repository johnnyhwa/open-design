import { inspectInternalFeed, internalTarget, isInternalArtifactPath } from "./feed.js";

const metadataLimit = 64 * 1024;

function invalidSource() {
  return new Error("Invalid EasyDesign update source");
}

async function readBody(response: Response): Promise<Record<string, unknown>> {
  const reader = response.body?.getReader();
  if (!reader) return {};
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > metadataLimit) {
        await reader.cancel();
        return {};
      }
      chunks.push(value);
    }
    try {
      const body: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      return typeof body === "object" && body !== null && !Array.isArray(body) ? body as Record<string, unknown> : {};
    } catch {
      return {};
    }
  } finally {
    reader.releaseLock();
  }
}

export function internalSource(source: string | null, platform: string, arch: string, request: typeof fetch = globalThis.fetch) {
  const target = internalTarget(platform, arch);
  const prefix = "/releases/open-design/" + target + "/";
  const base = source && URL.canParse(source) ? new URL(source) : null;
  const enabled = target != null && base != null && base.protocol === "https:" &&
    base.hostname !== "open-design.ai" && !base.hostname.endsWith(".open-design.ai") &&
    source === base.origin + prefix + "latest/metadata.json";
  const env: NodeJS.ProcessEnv = {
    OD_UPDATE_ENABLED: enabled ? "1" : "0",
    OD_UPDATE_METADATA_URL: enabled ? source : "",
    OD_UPDATE_CHANNEL: "stable",
    OD_UPDATE_AUTO_CHECK: enabled ? "1" : "0",
    OD_UPDATE_AUTO_DOWNLOAD: "1",
    OD_UPDATE_AUTO_OPEN: "0",
    OD_UPDATE_CHECK_INITIAL_DELAY_MS: "5000",
    OD_UPDATE_CHECK_INTERVAL_MS: "1800000",
  };
  const guarded: typeof fetch = async (input, init) => {
    if (!enabled || !target || !base) throw invalidSource();
    const scoped = new Request(input, { ...init, credentials: "omit", redirect: "error" });
    const url = new URL(scoped.url);
    const headers = new Headers(scoped.headers);
    headers.delete("cookie");
    headers.delete("authorization");
    const allowed = url.href === source || isInternalArtifactPath(url.pathname.slice(prefix.length), target);
    if (url.origin !== base.origin || url.search || url.hash || !url.pathname.startsWith(prefix) ||
        !allowed || !["GET", "HEAD"].includes(scoped.method)) throw invalidSource();
    const response = await request(new Request(scoped, { headers }));
    if (response.redirected || (response.status >= 300 && response.status < 400)) {
      await response.body?.cancel();
      throw new Error("Unexpected EasyDesign update redirect");
    }
    return response;
  };
  return {
    env,
    fetch: guarded,
    readMetadata: async () => {
      if (!enabled || !source) throw invalidSource();
      const response = await guarded(source, { signal: AbortSignal.timeout(15_000) });
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error("Internal update metadata request returned HTTP " + response.status);
      }
      return readBody(response);
    },
    inspectFeed: enabled && source && target ? inspectInternalFeed(source, target) : undefined,
  };
}
