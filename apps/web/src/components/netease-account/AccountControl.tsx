import { useI18n } from '../../i18n';
import { Icon } from '../Icon';
import { AccountRailMenu } from './AccountRailMenu';
import { neteaseAccountCopy } from './copy';
import type { NeteaseAccountControlState } from './useNeteaseAccount';
import styles from './AccountControl.module.css';

type Props = { account: NeteaseAccountControlState } & (
  | { surface: 'rail' }
  | { surface: 'onboarding'; onContinue: () => void }
);

export function AccountControl(props: Props) {
  const { account, surface } = props;
  const { locale, t } = useI18n();
  const copy = neteaseAccountCopy(locale);
  const { status, busy, requestFailed } = account;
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
  const buttonClass = surface === 'onboarding' ? 'onboarding-cloud__primary' : styles.button;
  const signingIn = busy || status?.state === 'pending';
  return (
    <section className={styles.control} aria-label={copy.account} aria-busy={busy || undefined}>
      {error ? <p className={styles.status} role="alert">{error}</p> : null}
      {!status && (requestFailed
        ? <button className={styles.button} type="button" onClick={() => void account.refresh()}>{copy.retry}</button>
        : <p className={styles.status} role="status">{copy.checking}</p>)}
      {profile && props.surface === 'onboarding' ? (
        <div className={styles.signIn}>
          <button className={`${buttonClass} ${styles.loginButton}`} type="button" disabled={busy} onClick={props.onContinue}>
            <Icon name="log-in" size={17} />
            <span>{t('settings.onboardingCloudContinue')}</span>
          </button>
          <div className={styles.secondaryActions}>
            <button className={styles.secondaryAction} type="button" disabled={busy} onClick={() => void account.act('logout')}>
              {copy.logout}
            </button>
          </div>
        </div>
      ) : null}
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
            <div className={styles.secondaryActions}>
              <a className={styles.secondaryAction} href={status.verificationUrl} target="_blank" rel="noopener noreferrer">{copy.reopen}</a>
              <button className={styles.secondaryAction} type="button" disabled={busy} onClick={() => void account.act('cancel')}>
                {t('settings.amrCancelSignIn')}
              </button>
            </div>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
