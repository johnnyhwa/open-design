import type { NeteaseAccountStatus } from "@open-design/contracts";

export function createNeteaseUpdateCheckPolicy(
  discoverDaemonBaseUrl: () => Promise<string>,
  { env = process.env, request = fetch }: { env?: NodeJS.ProcessEnv; request?: typeof fetch } = {},
): (() => Promise<boolean>) | undefined {
  if (!env.OD_NDSC_AUTH_ORIGIN?.trim()) return undefined;

  return async () => {
    try {
      const baseUrl = await discoverDaemonBaseUrl();
      const response = await request(new URL("/api/account/status", baseUrl), {
        redirect: "error",
        signal: AbortSignal.timeout(2000),
      });
      if (!response.ok) return false;
      const status = await response.json() as NeteaseAccountStatus | null;
      switch (status?.state) {
        case "disabled":
        case "signed-out":
        case "pending":
        case "error":
          return true;
        default:
          return false;
      }
    } catch {
      return false;
    }
  };
}
