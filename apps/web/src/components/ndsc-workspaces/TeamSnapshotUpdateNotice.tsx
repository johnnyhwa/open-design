import { useContext } from 'react';
import { Button } from '@open-design/components';
import { useI18n } from '../../i18n';
import { navigate, parseRoute } from '../../router';
import { invalidateProjectCoverSnapshots } from '../../lib/project-cover-cache';
import { StaleTeamProjectNotice } from './StaleTeamProjectNotice';
import { teamProjectCopy } from './team-project-copy';
import type { useNdscTeamProjectView } from './useNdscTeamProjectView';
import { NdscTeamProjectsContext } from './useNdscTeamProjects';
import styles from './TeamSnapshotUpdateNotice.module.css';

export function TeamSnapshotUpdateNotice({ view }: { view: ReturnType<typeof useNdscTeamProjectView> }) {
  const { locale } = useI18n();
  const copy = teamProjectCopy(locale);
  const snapshot = view.value?.snapshot;
  const team = useContext(NdscTeamProjectsContext);
  const stale = team && snapshot && Array.from(team.cards.values()).find((card) =>
    card.entry.teamProjectId === snapshot.teamProjectId && card.isPublisher && card.localOwner && card.entry.localCopyStale);
  const sourceId = stale && stale.entry.sourceProjectId;
  if (sourceId && snapshot && team) return <StaleTeamProjectNotice key={sourceId} workspaceId={snapshot.workspaceId}
    teamProjectId={snapshot.teamProjectId} sourceProjectId={sourceId} onSynced={async ({ id, snapshot: receipt }) => {
      invalidateProjectCoverSnapshots(id);
      team.markLocalSynced(receipt);
      const route = parseRoute(window.location.pathname);
      if (route.kind === 'project' && route.projectId === snapshot.id) {
        navigate({ kind: 'project', projectId: id, fileName: route.fileName }, { replace: true });
      }
    }} />;
  if (!snapshot || !snapshot.latestVersionId || snapshot.latestVersionId === snapshot.versionId) return null;
  return <div role="status" className={styles.notice}>
    <span>{view.updateFailed ? copy.updateFailed : copy.update}</span>
    <Button disabled={view.refreshing} onClick={() => { void view.refresh(); }}>
      {view.refreshing ? copy.refreshing : copy.refresh}
    </Button>
  </div>;
}
