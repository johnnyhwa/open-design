import { useId, useRef, useState } from 'react';
import type { NeteaseAccountProfile } from '@open-design/contracts';
import { useDismissOnOutsideInteraction } from '../../hooks/useDismissOnOutsideInteraction';
import { Icon } from '../Icon';
import { SignOutConfirmDialog } from '../SignOutConfirmDialog';
import { WorkspaceSwitcher } from '../ndsc-workspaces/WorkspaceSwitcher';
import styles from './AccountControl.module.css';

type Props = {
  profile: NeteaseAccountProfile;
  accountLabel: string;
  logoutLabel: string;
  busy: boolean;
  error: string | null;
  onLogout: () => void;
};

export function AccountRailMenu({ profile, accountLabel, logoutLabel, busy, error, onLogout }: Props) {
  const [open, setOpen] = useState(false);
  const [confirmSignOut, setConfirmSignOut] = useState(false);
  const [failedAvatar, setFailedAvatar] = useState<string | null>(null);
  const containerRef = useRef<HTMLElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const panelId = useId();
  useDismissOnOutsideInteraction(open, containerRef, () => setOpen(false));

  const { displayName, avatarUrl } = profile;
  const initial = Array.from(displayName.trim())[0]?.toUpperCase();
  const avatar = (className: string) => (
    <span className={className} aria-hidden="true">
      {avatarUrl && avatarUrl !== failedAvatar
        ? <img className={styles.railAvatarImage} src={avatarUrl} alt="" referrerPolicy="no-referrer" onError={() => setFailedAvatar(avatarUrl)} />
        : initial}
    </span>
  );

  return (
    <>
    <section
      ref={containerRef}
      className={`entry-nav-rail__account ${styles.railAccount}${open ? ' is-menu-open' : ''}`}
      aria-label={accountLabel}
      aria-busy={busy || undefined}
      onKeyDown={(event) => {
        if (event.key !== 'Escape' || !open) return;
        event.stopPropagation();
        setOpen(false);
        triggerRef.current?.focus();
      }}
    >
      {error ? <p className={styles.railStatus} role="alert">{error}</p> : null}
      <button
        ref={triggerRef}
        type="button"
        className="entry-nav-rail__account-trigger"
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((current) => !current)}
      >
        {avatar('entry-nav-rail__account-avatar')}
        <span className="entry-nav-rail__account-name" title={displayName}>{displayName}</span>
      </button>
      {open ? (
        <div id={panelId} className="entry-nav-rail__account-menu" role="group" aria-label={accountLabel}>
          <div className="entry-nav-rail__account-head">
            {avatar('entry-nav-rail__account-head-avatar')}
            <span className="entry-nav-rail__account-head-name" title={displayName}>{displayName}</span>
          </div>
          <button type="button" className="entry-nav-rail__menu-item" disabled={busy} onClick={() => {
            setOpen(false);
            setConfirmSignOut(true);
          }}>
            <Icon name="log-out" size={15} />{logoutLabel}
          </button>
        </div>
      ) : null}
      {confirmSignOut ? (
        <SignOutConfirmDialog
          onCancel={() => {
            setConfirmSignOut(false);
            triggerRef.current?.focus();
          }}
          onConfirm={() => {
            setConfirmSignOut(false);
            onLogout();
          }}
        />
      ) : null}
    </section>
    <WorkspaceSwitcher key={profile.id} railAnchor={containerRef} />
    </>
  );
}
