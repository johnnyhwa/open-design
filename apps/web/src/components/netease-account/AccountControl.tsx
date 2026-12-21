import { useState } from 'react';
import { useI18n } from '../../i18n';
import { Icon } from '../Icon';
import { AccountRailMenu } from './AccountRailMenu';
import { neteaseAccountCopy } from './copy';
import type { NeteaseAccountControlState } from './useNeteaseAccount';
import styles from './AccountControl.module.css';

export function AccountControl({ account, surface }: { account: NeteaseAccountControlState; surface: 'rail' | 'onboarding' }) {
  const { locale, t } = useI18n();
  const copy = neteaseAccountCopy(locale);
  const { status, busy, requestFailed } = account;
  const [failedAvatar, setFailedAvatar] = useState<string | null>(null);
  if (status?.state === 'disabled') return null;

  const error = requestFailed ? copy.unavailable : status?.state === 'error' ? copy[status.reason] : null;
  const profile = status?.state === 'signed-in' ? status.profile : null;
  if (profile && surface === 'rail') {
    return (
      <AccountRailMenu
        key={profile.id}
        profile={profile}
        accountLabel={copy.account}
        logoutLabel={copy.logout}
        busy={busy}
        error={error}
        onLogout={() => void account.act('logout')}
      />
    );
  }
  const avatar = profile?.avatarUrl !== failedAvatar ? profile?.avatarUrl : null;
  const buttonClass = surface === 'onboarding' ? 'onboarding-cloud__primary' : styles.button;
  const signingIn = busy || status?.state === 'pending';
  return (
    <section className={styles.control} aria-label={copy.account} aria-busy={busy || undefined}>
      {error ? <p className={styles.status} role="alert">{error}</p> : null}
      {!status && (requestFailed
        ? <button className={styles.button} type="button" onClick={() => void account.refresh()}>{copy.retry}</button>
        : <p className={styles.status} role="status">{copy.checking}</p>)}
      {profile ? <>
        <div className={styles.identity} role="status">
          {avatar
            ? <img className={styles.avatar} src={avatar} alt="" referrerPolicy="no-referrer" onError={() => setFailedAvatar(avatar)} />
            : <span aria-hidden="true" className={styles.avatar}>{Array.from(profile.displayName.trim())[0]}</span>}
          <span className={styles.name} title={profile.displayName}>{profile.displayName}</span>
        </div>
        <button className={styles.button} type="button" disabled={busy} onClick={() => void account.act('logout')}>{copy.logout}</button>
      </> : null}
      {status && !profile ? (
        <div className={surface === 'rail' ? `${styles.signIn} ${styles.railSignIn}` : styles.signIn}>
          <button
            className={`${buttonClass} ${styles.loginButton}`}
            type="button"
            disabled={signingIn}
            aria-busy={signingIn || undefined}
            onClick={() => void account.act('login')}
          >
            {signingIn ? <Icon name="spinner" size={15} /> : null}
            <span>{signingIn ? t('settings.amrSigningIn') : copy.login}</span>
          </button>
          {status.state === 'pending' ? (
            <div className={styles.pendingActions}>
              <a className={styles.pendingAction} href={status.verificationUrl} target="_blank" rel="noopener noreferrer">{copy.reopen}</a>
              <button className={styles.pendingAction} type="button" disabled={busy} onClick={() => void account.act('cancel')}>
                {t('settings.amrCancelSignIn')}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
