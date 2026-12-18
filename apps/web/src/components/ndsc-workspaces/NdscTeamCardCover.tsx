import { useEffect, useState } from 'react';
import type { NdscSnapshotCover } from '@open-design/contracts';
import { THUMBNAIL_OVERSCAN_MARGIN, useThumbnailLoadSlot } from '../../lib/thumbnail-load-gate';
import { useInView } from '../plugins-home/useInView';
import { readNdscTeamProjectCover } from './team-project-transport';

export function NdscTeamCardCover({ workspaceId, teamProjectId, versionId, initial }: {
  workspaceId: string; teamProjectId: string; versionId: string; initial: string;
}) {
  const { ref, inView } = useInView<HTMLSpanElement>({ rootMargin: THUMBNAIL_OVERSCAN_MARGIN });
  const [cover, setCover] = useState<NdscSnapshotCover | null>(null);
  const [failed, setFailed] = useState(false);
  const { canLoad, settle } = useThumbnailLoadSlot(inView && !failed);
  function fail() {
    setFailed(true);
    settle();
  }
  useEffect(() => {
    if (!canLoad) return;
    const controller = new AbortController();
    setCover(null);
    void readNdscTeamProjectCover(workspaceId, teamProjectId, versionId, controller.signal).then((result) => {
      if (controller.signal.aborted) return;
      if (result) setCover(result);
      else { setFailed(true); settle(); }
    }).catch(() => {
      if (!controller.signal.aborted) { setFailed(true); settle(); }
    });
    return () => controller.abort();
  }, [canLoad, settle, teamProjectId, versionId, workspaceId]);

  if (!canLoad || !cover || failed) return <span ref={ref} className="recent-projects__card-glyph">{initial}</span>;
  if (cover.kind === 'html') {
    return <iframe className="recent-projects__thumb-iframe" src={cover.url} title="" tabIndex={-1}
      referrerPolicy="no-referrer" sandbox="" onLoad={settle} onError={fail} />;
  }
  if (cover.kind === 'image') {
    return <img className="recent-projects__thumb-media" src={cover.url} alt="" onLoad={settle} onError={fail} />;
  }
  return <video className="recent-projects__thumb-media" src={cover.url} muted playsInline preload="metadata"
    onLoadedMetadata={settle} onError={fail} />;
}
