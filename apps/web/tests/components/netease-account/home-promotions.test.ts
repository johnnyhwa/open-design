import type { NeteaseAccountStatus } from '@open-design/contracts';
import { describe, expect, it } from 'vitest';
import { hidesNdscHomePromotions } from '../../../src/components/netease-account/home-promotions';

describe('NDSC Home promotions', () => {
  it.each<NeteaseAccountStatus>([
    { state: 'signed-out' },
    { state: 'pending', verificationUrl: 'https://example.test', userCode: 'test', expiresAt: 60_000 },
    { state: 'signed-in', profile: { id: 'test', displayName: 'Test', avatarUrl: null, expiresAt: 60_000 } },
    { state: 'error', reason: 'unavailable' },
  ])('hides promotions for configured OpenID ($state)', (status) => {
    expect(hidesNdscHomePromotions({ status, requestFailed: false })).toBe(true);
  });

  it('waits for the initial status before permitting upstream promotions', () => {
    expect(hidesNdscHomePromotions({ status: null, requestFailed: false })).toBe(true);
    expect(hidesNdscHomePromotions({ status: { state: 'disabled' }, requestFailed: false })).toBe(false);
    expect(hidesNdscHomePromotions({ status: null, requestFailed: true })).toBe(false);
  });
});
