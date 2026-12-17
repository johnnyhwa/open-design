import { Button } from '@open-design/components';
import { useI18n } from '../../i18n';
import { teamProjectCopy } from './team-project-copy';
import type { useNdscTeamProjectView } from './useNdscTeamProjectView';
import styles from './TeamSnapshotUpdateNotice.module.css';

export function TeamSnapshotUpdateNotice({ view }: { view: ReturnType<typeof useNdscTeamProjectView> }) {
  const { locale } = useI18n();
  const copy = teamProjectCopy(locale);
  const snapshot = view.value?.snapshot;
  if (!snapshot || !snapshot.latestVersionId || snapshot.latestVersionId === snapshot.versionId) return null;
  return <div role="status" className={styles.notice}>
    <span>{view.updateFailed ? copy.updateFailed : copy.update}</span>
    <Button disabled={view.refreshing} onClick={() => { void view.refresh(); }}>
      {view.refreshing ? copy.refreshing : copy.refresh}
    </Button>
  </div>;
}
