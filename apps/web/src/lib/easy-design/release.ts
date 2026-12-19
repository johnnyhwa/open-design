import type { AppVersionInfo } from '@open-design/contracts';

export function releaseUrl(info: AppVersionInfo | null | undefined, upstream: string): string | null {
  return info === null ? null : info?.easyDesign?.releaseNotesUrl ?? upstream;
}
