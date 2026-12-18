import { useEffect, useState } from 'react';
import type { NdscAssetRef, NdscTeamAsset } from '@open-design/contracts';
import { useNdscProjectScope } from './useNdscWorkspace';

export type NdscTeamSkillHandoff = {
  id: number;
  source: 'ndsc-team-skill';
  asset: NdscTeamAsset;
};

type TeamSkillSelection = {
  title: string;
  actorId: string;
  ref: NdscAssetRef;
};

export function useNdscTeamSkill() {
  const scope = useNdscProjectScope();
  const actorId = scope?.actorId;
  const workspaceId = scope?.workspaceId;
  const [selection, setSelection] = useState<TeamSkillSelection | null>(null);
  const current = selection?.actorId === actorId && selection?.ref.workspaceId === workspaceId
    ? selection : null;

  useEffect(() => {
    setSelection((selected) => selected?.actorId === actorId && selected?.ref.workspaceId === workspaceId
      ? selected : null);
  }, [actorId, workspaceId]);

  function select(asset: NdscTeamAsset) {
    if (!actorId || asset.workspaceId !== workspaceId || asset.kind !== 'skill') return false;
    setSelection({ title: asset.title, actorId, ref: { assetId: asset.assetId, workspaceId, kind: 'skill' } });
    return true;
  }

  return { current, select, clear: () => setSelection(null) };
}
