export function resolveEasyDesignDaemonEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const origin = env.OD_NDSC_AUTH_ORIGIN?.trim();
  return origin ? { OD_NDSC_AUTH_ORIGIN: origin } : {};
}
