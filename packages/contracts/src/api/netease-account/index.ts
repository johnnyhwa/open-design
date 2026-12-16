export type NeteaseAccountProfile = {
  id: string;
  displayName: string;
  avatarUrl: string | null;
  expiresAt: number;
};

export type NeteaseAccountStatus =
  | { state: 'disabled' }
  | { state: 'signed-out' }
  | { state: 'pending'; verificationUrl: string; userCode: string; expiresAt: number }
  | { state: 'signed-in'; profile: NeteaseAccountProfile }
  | { state: 'error'; reason: 'denied' | 'expired' | 'unavailable' };
