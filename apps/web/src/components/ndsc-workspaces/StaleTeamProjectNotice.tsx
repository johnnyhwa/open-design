import { useState } from 'react';
import { Button } from '@open-design/components';
import type { NdscSnapshotDownload } from '@open-design/contracts';
import { useI18n } from '../../i18n';
import { teamProjectCopy } from './team-project-copy';
import { NdscTeamProjectRequestError, syncNdscTeamProjectToLocal } from './team-project-transport';
import styles from './TeamSnapshotUpdateNotice.module.css';

export function StaleTeamProjectNotice({ workspaceId, teamProjectId, sourceProjectId, onSynced }: {
  workspaceId: string; teamProjectId: string; sourceProjectId: string; onSynced: (result: NdscSnapshotDownload) => Promise<void>;
}) {
  const { locale } = useI18n();
  const copy = teamProjectCopy(locale);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<'changes' | 'busy' | 'missing-baseline' | 'failed' | null>(null);
  async function sync() {
    if (busy) return;
    setBusy(true);
    const backupLocal = failure === 'changes';
    setFailure(null);
    try {
      await onSynced(await syncNdscTeamProjectToLocal(workspaceId, teamProjectId, sourceProjectId, { backupLocal }));
    } catch (error) {
      const reason = error instanceof NdscTeamProjectRequestError ? error.reason : undefined;
      if (reason === 'SNAPSHOT_LOCAL_CHANGES') setFailure('changes');
      else if (reason === 'SNAPSHOT_RUN_ACTIVE') setFailure('busy');
      else if (reason === 'SNAPSHOT_LOCAL_BASELINE_MISSING') setFailure('missing-baseline');
      else setFailure('failed');
    } finally { setBusy(false); }
  }
  const description = failure === 'changes' ? copy.localChanges : failure === 'busy' ? copy.localBusy
    : failure === 'missing-baseline' ? copy.localBaselineMissing : failure === 'failed' ? copy.syncLocalFailed : copy.staleReadOnly;
  return <div role="status" className={styles.notice}>
    <span>{description}</span>
    {failure === 'missing-baseline' ? null : <Button disabled={busy} onClick={() => { void sync(); }}>
      {busy ? copy.syncingLocal : failure === 'changes' ? copy.backupAndSync : failure ? copy.retrySync : copy.syncLocal}
    </Button>}
  </div>;
}
