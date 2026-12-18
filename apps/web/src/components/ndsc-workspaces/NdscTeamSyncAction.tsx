import { useState } from 'react';
import { useI18n } from '../../i18n';
import { Icon } from '../Icon';
import { teamProjectCopy } from './team-project-copy';
import { NdscTeamProjectRequestError, syncNdscTeamProject } from './team-project-transport';

export function NdscTeamSyncAction({ workspaceId, teamProjectId, onSynced }: {
  workspaceId: string; teamProjectId: string; onSynced: () => void;
}) {
  const { locale } = useI18n();
  const copy = teamProjectCopy(locale);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function sync() {
    if (busy) return;
    setBusy(true);
    setError(null);
    try { await syncNdscTeamProject(workspaceId, teamProjectId); onSynced(); }
    catch (failure) {
      setError(failure instanceof NdscTeamProjectRequestError &&
        (failure.reason === 'SNAPSHOT_CHANGED' || failure.reason === 'SNAPSHOT_CONFLICT')
        ? copy.syncConflict : copy.syncFailed);
    }
    finally { setBusy(false); }
  }
  return <>
    <button type="button" role="menuitem" disabled={busy} aria-busy={busy}
      onClick={() => { void sync(); }}>
      <Icon name="refresh" size={14} /><span>{copy.sync}</span>
    </button>
    {error ? <div className="recent-projects__card-menu-error" role="alert">{error}</div> : null}
  </>;
}
