import type { NdscWorkspaceSession } from '../ndsc-workspaces/credential-client.js';
import { NdscWorkspaceError } from '../ndsc-workspaces/credential-client.js';
import { NdscTeamSnapshotError } from './client.js';
import { createNdscMirrorClient } from './mirror-client.js';
import type { createNdscSnapshotPublisher } from './publisher.js';

export function createNdscSnapshotVersionGuard({ publisher, session, remote = createNdscMirrorClient() }: {
  publisher: Pick<ReturnType<typeof createNdscSnapshotPublisher>, 'status' | 'isUpdatingLocal'>;
  session(): NdscWorkspaceSession | null;
  remote?: Pick<ReturnType<typeof createNdscMirrorClient>, 'detail'>;
}) {
  const stale = () => new NdscTeamSnapshotError(409, 'SNAPSHOT_CHANGED');
  return async (projectId: string, workspaceId: string) => {
    if (publisher.isUpdatingLocal(projectId)) throw stale();
    const baseline = publisher.status(projectId)?.head;
    if (!baseline) return;
    const credential = session();
    if (!credential) throw new NdscTeamSnapshotError(401, 'SNAPSHOT_AUTHORIZATION_CHANGED');
    const head = await remote.detail(credential, workspaceId, baseline.teamProjectId).catch((error: unknown) => {
      if (error instanceof NdscTeamSnapshotError && error.status === 404) return null;
      throw error;
    });
    const active = session();
    if (!active || active.token !== credential.token || active.origin !== credential.origin || active.actorId !== credential.actorId) {
      throw new NdscTeamSnapshotError(401, 'SNAPSHOT_AUTHORIZATION_CHANGED');
    }
    if (publisher.isUpdatingLocal(projectId)) throw stale();
    const local = publisher.status(projectId)?.head;
    if (head?.state === 'shared' && (head.versionId !== local?.versionId || head.generation !== local.generation)) throw stale();
  };
}

export function ndscProjectVersionGuard(options: Parameters<typeof createNdscSnapshotVersionGuard>[0]) {
  const check = createNdscSnapshotVersionGuard(options);
  return async (projectId: string, workspaceId: string) => {
    try { await check(projectId, workspaceId); }
    catch (error) {
      if (error instanceof NdscTeamSnapshotError && error.status === 409) {
        throw new NdscWorkspaceError(409, 'The local project is outdated or syncing. Sync the team version to this device before editing.');
      }
      if (error instanceof NdscTeamSnapshotError && error.status === 401) throw new NdscWorkspaceError(401, 'Authorize OpenDesign again.');
      throw new NdscWorkspaceError(503, 'Could not check the latest team project version.');
    }
  };
}
