import { useEffect, useState } from 'react';
import { useI18n } from '../../i18n';
import { Icon } from '../Icon';
import { teamProjectCopy } from './team-project-copy';
import { readNdscTeamPublishStatus, syncNdscTeamProject } from './team-project-transport';

export function NdscTeamSyncAction({ workspaceId, teamProjectId, sourceProjectId, onSynced }: {
  workspaceId: string; teamProjectId: string; sourceProjectId: string; onSynced: () => void;
}) {
  const { locale } = useI18n();
  const copy = teamProjectCopy(locale);
  const [status, setStatus] = useState<Awaited<ReturnType<typeof readNdscTeamPublishStatus>>>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let pending = false;
    const refresh = () => {
      if (pending || controller.signal.aborted) return;
      pending = true;
      void readNdscTeamPublishStatus(workspaceId, sourceProjectId, controller.signal)
        .then((value) => { if (!controller.signal.aborted) setStatus(value); })
        .catch(() => undefined).finally(() => { pending = false; });
    };
    refresh();
    const timer = window.setInterval(refresh, 2_000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [workspaceId, sourceProjectId]);
  async function sync() {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try { await syncNdscTeamProject(workspaceId, teamProjectId); onSynced(); }
    catch { setFailed(true); }
    finally { setBusy(false); }
  }
  const label = status && Object.prototype.hasOwnProperty.call(copy.status, status.state)
    ? copy.status[status.state as keyof typeof copy.status] : null;
  const published = status?.publishedAt && Number.isFinite(new Date(status.publishedAt).getTime())
    ? new Intl.DateTimeFormat(locale, { dateStyle: 'short', timeStyle: 'short' }).format(status.publishedAt) : null;
  return <>
    <button type="button" role="menuitem" disabled={busy} aria-busy={busy}
      onClick={() => { void sync(); }}>
      <Icon name="refresh" size={14} /><span>{copy.sync}</span>
    </button>
    {label ? <div role="status">{label}{published ? ` · ${published}` : ''}</div> : null}
    {failed ? <div role="alert">{copy.syncFailed}</div> : null}
  </>;
}
