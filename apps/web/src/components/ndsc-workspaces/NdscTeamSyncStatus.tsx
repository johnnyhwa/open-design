import { useEffect, useState } from 'react';
import { useI18n } from '../../i18n';
import { useInView } from '../plugins-home/useInView';
import styles from './NdscTeamSyncStatus.module.css';
import { teamProjectCopy } from './team-project-copy';
import { readNdscTeamPublishStatus } from './team-project-transport';

export function NdscTeamSyncStatus({ workspaceId, localSourceId, publishedAt, stale = false }: {
  workspaceId: string; localSourceId?: string; publishedAt: number; stale?: boolean;
}) {
  const { locale } = useI18n();
  const copy = teamProjectCopy(locale);
  const { ref, inView } = useInView<HTMLDivElement>({ once: false });
  const [status, setStatus] = useState<Awaited<ReturnType<typeof readNdscTeamPublishStatus>>>(null);
  useEffect(() => {
    if (!localSourceId || !inView) return;
    const controller = new AbortController();
    let pending = false;
    const refresh = () => {
      if (pending || document.visibilityState !== 'visible') return;
      pending = true;
      void readNdscTeamPublishStatus(workspaceId, localSourceId, controller.signal)
        .then((value) => { if (!controller.signal.aborted) setStatus(value); })
        .catch(() => undefined).finally(() => { pending = false; });
    };
    refresh();
    const timer = window.setInterval(refresh, 2_000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [inView, workspaceId, localSourceId]);

  const label = stale ? copy.stale : status?.errorCode === 'SNAPSHOT_CONFLICT' ? copy.syncConflictStatus
    : status && Object.prototype.hasOwnProperty.call(copy.status, status.state)
      ? copy.status[status.state as keyof typeof copy.status] : copy.published;
  const timestamp = new Date(status?.publishedAt ?? publishedAt);
  const published = Number.isFinite(timestamp.getTime())
    ? new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(timestamp) : null;
  const text = published ? `${label} · ${published}` : label;
  return <div ref={ref} className={styles.status} data-testid="ndsc-team-sync-status" title={text}>{text}</div>;
}
