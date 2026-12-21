import type { RunContextSelection } from '@open-design/contracts';

export function ndscTeamAssetSendErrorToast(
  context: RunContextSelection | null | undefined,
  error: Error,
  message: string,
) {
  if (!context?.ndscTeamAssets?.length) return null;
  const apiError = error as Error & { code?: string; status?: number };
  return {
    message,
    details: typeof apiError.code === 'string' && typeof apiError.status === 'number'
      ? apiError.message.trim().slice(0, 300) || null
      : null,
    tone: 'error' as const,
    scope: 'chat-pane' as const,
    ttlMs: 0,
  };
}
