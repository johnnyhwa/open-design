import { useContext, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import type { NdscWorkspaceSelection } from '@open-design/contracts';
import { isOpenDesignHostAvailable } from '@open-design/host';
import { useDismissOnOutsideInteraction } from '../../hooks/useDismissOnOutsideInteraction';
import { useI18n } from '../../i18n';
import { openExternalTarget } from '../../providers/registry';
import { Icon } from '../Icon';
import { MarqueeLabel } from '../MarqueeLabel';
import styles from '../EntryNavRail.module.css';
import { NdscWorkspaceContext } from './useNdscWorkspace';

function moveMenuFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
  const items = Array.from(event.currentTarget.querySelectorAll<HTMLElement>('[role="menuitem"]:not(:disabled)'));
  if (!items.length) return;
  const current = items.findIndex((item) => item === document.activeElement);
  const last = items.length - 1;
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? last
    : event.key === 'ArrowUp' ? (current <= 0 ? last : current - 1)
      : (current >= last ? 0 : current + 1);
  event.preventDefault();
  items[next]?.focus();
}

export function WorkspaceSwitcher({ railAnchor }: { railAnchor: RefObject<HTMLElement> }) {
  const workspace = useContext(NdscWorkspaceContext);
  const { locale, t } = useI18n();
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [open, setOpen] = useState(false);
  const hostRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const actorId = workspace?.actorId;
  useLayoutEffect(() => {
    if (!actorId) return;
    const group = railAnchor.current?.closest('.entry-nav-rail')?.querySelector('.entry-nav-rail__group');
    if (!group) return;
    const slot = document.createElement('div');
    slot.className = 'entry-nav-rail__team-wrap';
    group.prepend(slot);
    hostRef.current = slot;
    setHost(slot);
    return () => {
      hostRef.current = null;
      slot.remove();
    };
  }, [actorId, railAnchor]);
  useDismissOnOutsideInteraction(open, hostRef, () => setOpen(false));
  if (!workspace || !actorId || !host) return null;
  const labels = locale.startsWith('zh') ? {
    local: '本地项目', empty: '尚未加入工作空间', reauthorize: '请退出后重新授权。',
    removed: '已失去工作空间访问权限。', unavailable: '无法连接 NDSC。', create: '新建工作空间',
  } : {
    local: 'Local projects', empty: 'No internal workspaces', reauthorize: 'Sign out and authorize again.',
    removed: 'Workspace access was removed.', unavailable: 'Could not reach NDSC.', create: 'Create workspace',
  };
  const selection = workspace.selection;
  const activeId = selection.kind === 'ndsc' ? selection.workspaceId : null;
  const name = workspace.items.find((item) => item.id === activeId)?.name ?? labels.local;
  const rows = [{ id: null, name: labels.local }, ...workspace.items];
  const { managementUrl } = workspace;
  const canRetry = workspace.error && workspace.error !== 'reauthorize';

  function close() {
    setOpen(false);
    triggerRef.current?.focus();
  }

  async function select(target: NdscWorkspaceSelection) {
    triggerRef.current?.focus();
    if (await workspace?.select(target)) close();
  }

  return createPortal(
    <>
      <button
        ref={triggerRef}
        type="button"
        className="entry-nav-rail__team"
        aria-expanded={open}
        data-testid="workspace-switcher"
        data-workspace-source="ndsc"
        onKeyDown={(event) => { if (event.key === 'Escape' && open) close(); }}
        onClick={() => setOpen((current) => !current)}
      >
        <span className="entry-nav-rail__team-avatar" aria-hidden>{name.charAt(0).toUpperCase()}</span>
        <MarqueeLabel className="entry-nav-rail__team-name" text={name} />
        <span className="entry-nav-rail__team-chevron" aria-hidden>
          <Icon name={open ? 'chevron-down' : 'chevron-right'} size={14} />
        </span>
      </button>
      {open ? (
        <>
          <div className="entry-nav-rail__menu-backdrop" onClick={() => setOpen(false)} />
          <div
            className={`entry-nav-rail__team-menu ${styles.workspaceMenu}`}
            role="menu"
            aria-label={t('workspaceSwitcher.title')}
            onKeyDown={(event) => {
              if (event.key === 'Escape') close();
              else moveMenuFocus(event);
            }}
          >
            <div className={styles.workspaceMenuHead}>{t('workspaceSwitcher.title')}</div>
            <div className="entry-nav-rail__workspace-list" data-testid="workspace-switcher-list">
              {rows.map((row) => {
                const active = row.id === activeId;
                return (
                  <button
                    key={row.id ?? 'local'}
                    type="button"
                    className={`entry-nav-rail__menu-item${active ? ' is-current' : ''}`}
                    role="menuitem"
                    aria-current={active ? 'true' : undefined}
                    disabled={workspace.switching || (row.id !== null && workspace.loading)}
                    onClick={() => {
                      if (active && !workspace.error) close();
                      else void select(row.id === null ? { kind: 'local' } : { kind: 'ndsc', workspaceId: row.id });
                    }}
                  >
                    <span className="entry-nav-rail__team-avatar" aria-hidden>{row.name.charAt(0).toUpperCase()}</span>
                    <MarqueeLabel className="entry-nav-rail__workspace-menu-name" text={row.name} />
                    {active && <span className={styles.workspaceSelectedMark}><Icon name="check" size={14} aria-hidden /></span>}
                  </button>
                );
              })}
              {workspace.loading || workspace.error || workspace.items.length === 0 ? (
                <div className="entry-nav-rail__menu-item is-muted" role="status">
                  {workspace.loading ? t('common.loading') : workspace.error ? labels[workspace.error] : labels.empty}
                </div>
              ) : null}
            </div>
            {(managementUrl || canRetry) && (
              <div className="entry-nav-rail__workspace-actions">
                <div className="entry-nav-rail__menu-divider" />
                {managementUrl && (
                  <a className="entry-nav-rail__menu-item" role="menuitem" href={managementUrl}
                    target="_blank" rel="noopener noreferrer" onClick={(event) => {
                      if (isOpenDesignHostAvailable()) {
                        event.preventDefault();
                        void openExternalTarget(managementUrl);
                      }
                      close();
                    }}>
                    <Icon name="plus" size={15} aria-hidden /> {labels.create}
                  </a>
                )}
                {canRetry && (
                  <button type="button" className="entry-nav-rail__menu-item" role="menuitem"
                    onClick={() => { triggerRef.current?.focus(); void workspace.refresh(); }}>{t('preview.retry')}</button>
                )}
              </div>
            )}
          </div>
        </>
      ) : null}
    </>,
    host,
  );
}
