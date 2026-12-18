import type { NeteaseAccountControlState } from './useNeteaseAccount';

export function hidesNdscHomePromotions({
  status,
  requestFailed,
}: Pick<NeteaseAccountControlState, 'status' | 'requestFailed'>): boolean {
  return status == null ? !requestFailed : status.state !== 'disabled';
}
