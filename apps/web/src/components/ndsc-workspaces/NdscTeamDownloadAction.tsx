import { useState } from 'react';
import { useI18n } from '../../i18n';
import { Icon } from '../Icon';
import { teamProjectCopy } from './team-project-copy';
import { downloadNdscTeamProject } from './team-project-transport';

export function NdscTeamDownloadAction({ workspaceId, teamProjectId, sourceProjectId, onDownloaded }: {
  workspaceId: string; teamProjectId: string; sourceProjectId: string; onDownloaded: () => void | Promise<void>;
}) {
  const { locale } = useI18n();
  const copy = teamProjectCopy(locale);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  async function download() {
    if (busy) return;
    setBusy(true);
    setFailed(false);
    try {
      await downloadNdscTeamProject(workspaceId, teamProjectId, sourceProjectId);
      await onDownloaded();
    } catch { setFailed(true); }
    finally { setBusy(false); }
  }
  return <>
    <button type="button" role="menuitem" disabled={busy} aria-busy={busy} onClick={() => { void download(); }}>
      <Icon name={busy ? 'spinner' : 'download'} size={14} /><span>{copy.download}</span>
    </button>
    {failed ? <div className="recent-projects__card-menu-error" role="alert">{copy.downloadFailed}</div> : null}
  </>;
}
