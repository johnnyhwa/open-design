import { easyDesignUpdateLabel } from '../../i18n/easy-design/update';

type Status = {
  state: string;
  enabled?: boolean;
  metadata?: Record<string, unknown>;
  error?: { code: string };
};

export function easyDesignUpdateCopy(internal: boolean, locale: string, status?: Status | null) {
  if (!internal || !status) return undefined;
  if (status.enabled === false) return easyDesignUpdateLabel('invalidSource', locale);
  if (status.state === 'not-available' && status.metadata?.product === 'EasyDesign' && status.metadata.distribution === 'paused') {
    return easyDesignUpdateLabel('paused', locale);
  }
  if (status.state === 'error' && status.error?.code === 'metadata-unreachable') return easyDesignUpdateLabel('offline', locale);
  if (status.state === 'error' && status.error?.code === 'metadata-invalid') return easyDesignUpdateLabel('invalidFeed', locale);
}

export function isEasyDesignUpdatePaused(internal: boolean, status?: Status | null) {
  return internal && status?.state === 'not-available' && status.metadata?.product === 'EasyDesign' && status.metadata.distribution === 'paused';
}
