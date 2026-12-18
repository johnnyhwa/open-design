import type { Express, Request, Response } from 'express';
import { isNdscSnapshotId, NDSC_WORKSPACE_HEADER, type NdscSnapshotLocalSyncOptions, type NdscSnapshotReceipt } from '@open-design/contracts';
import { sendApiError } from '../../http/api-errors.js';
import { validateLocalDaemonRequest } from '../../http/local-daemon-request.js';
import { sendNdscWorkspaceError } from '../../routes/ndsc-workspaces/index.js';
import { NdscWorkspaceError, type NdscWorkspaceSession } from '../ndsc-workspaces/credential-client.js';
import type { NdscProjectAuthority } from '../ndsc-workspaces/project-authority.js';
import { NdscTeamSnapshotError } from './client.js';
import { createNdscCoverRoutes } from './cover.js';
import type { createNdscSnapshotDownload } from './download.js';
import { createNdscMirrorClient, type SnapshotRemoteDetail } from './mirror-client.js';
import type { createNdscSnapshotMirrors } from './mirror.js';
import type { createNdscSnapshotPublisher } from './publisher.js';

type Remote = Pick<ReturnType<typeof createNdscMirrorClient>, 'list' | 'detail' | 'unshare' | 'tombstone' | 'version' | 'blob'>;
type Scope = { workspaceId: string; session: NdscWorkspaceSession };
type Options = {
  authority: Pick<NdscProjectAuthority, 'verify' | 'binding'>;
  session: () => NdscWorkspaceSession | null;
  publisher: Pick<ReturnType<typeof createNdscSnapshotPublisher>, 'move' | 'syncNow' | 'status' | 'restore' | 'detach' | 'forget'>;
  mirrors: Pick<ReturnType<typeof createNdscSnapshotMirrors>, 'open'>;
  download: ReturnType<typeof createNdscSnapshotDownload>;
  syncLocal?: ReturnType<typeof createNdscSnapshotDownload>;
  remote?: Remote;
  isLocal?: (request: Request) => boolean;
};
const base = '/api/account/workspaces/:id/team-projects';
const denied = () => new NdscTeamSnapshotError(403, 'SNAPSHOT_ACCESS_DENIED');
const malformed = (code = 'SNAPSHOT_INVALID_ID') => new NdscTeamSnapshotError(400, code);
const missing = () => new NdscTeamSnapshotError(404, 'SNAPSHOT_NOT_FOUND');
const unavailable = () => new NdscTeamSnapshotError(503, 'SNAPSHOT_SERVICE_UNAVAILABLE');

function id(value: unknown) {
  if (!isNdscSnapshotId(value)) throw malformed();
  return value;
}
function receipt(head: SnapshotRemoteDetail): NdscSnapshotReceipt {
  if (head.state !== 'shared' || !head.versionId) throw missing();
  return { teamProjectId: head.teamProjectId, versionId: head.versionId, generation: head.generation, publishedAt: head.publishedAt ?? 0 };
}

function replyError(response: Response, error: unknown) {
  if (error instanceof NdscWorkspaceError) { sendNdscWorkspaceError(response, error); return; }
  const failure = error instanceof NdscTeamSnapshotError ? error : unavailable();
  const details = { reason: failure.code };
  switch (failure.status) {
    case 400: case 413: case 422:
      sendApiError(response, failure.status, 'BAD_REQUEST',
        failure.code === 'SNAPSHOT_CONFIRMATION_REQUIRED'
          ? 'Confirm that the project files and conversation history will be shared.'
          : 'The team snapshot request was not accepted.', { details }); return;
    case 401:
      sendApiError(response, 401, 'UNAUTHORIZED', 'Authorize Open Design again.', { details }); return;
    case 403:
      sendApiError(response, 403, 'FORBIDDEN', 'Team snapshot access is unavailable.', { details }); return;
    case 404:
      sendApiError(response, 404, 'NOT_FOUND', 'The team project or snapshot service is unavailable.', { details }); return;
    case 409: case 410:
      sendApiError(response, failure.status, 'CONFLICT', 'The snapshot is busy or has changed. Refresh and retry.', { details }); return;
    default:
      sendApiError(response, 503, 'UPSTREAM_UNAVAILABLE', 'The team snapshot service is temporarily unavailable.',
        { details, retryable: true });
  }
}

export function registerNdscSnapshotRoutes(app: Express, options: Options) {
  const remote = options.remote ?? createNdscMirrorClient();
  const local = options.isLocal ?? ((request) => validateLocalDaemonRequest(request).ok);
  function current(scope: Scope) {
    const active = options.session();
    if (!active || active.token !== scope.session.token || active.origin !== scope.session.origin ||
        active.actorId !== scope.session.actorId) throw new NdscTeamSnapshotError(401, 'SNAPSHOT_AUTHORIZATION_CHANGED');
  }
  async function verify(request: Request): Promise<Scope> {
    const workspaceId = id(request.params.id);
    const explicit = request.get(NDSC_WORKSPACE_HEADER);
    if (!local(request) || (explicit !== undefined && explicit !== workspaceId) ||
        request.query.workspaceId !== undefined || request.query.workspaceMemberId !== undefined ||
        Object.keys(request.headers).some((key) => key.startsWith('x-od-workspace-'))) throw denied();
    const asserted = await options.authority.verify(request, workspaceId);
    const session = options.session();
    if (!session || session.actorId !== asserted.creatorId || session.origin !== asserted.origin) {
      throw new NdscTeamSnapshotError(401, 'SNAPSHOT_AUTHORIZATION_CHANGED');
    }
    return { workspaceId, session };
  }
  function sourceBelongs(scope: Scope, projectId: string) {
    const binding = options.authority.binding(projectId);
    return binding?.workspaceId === scope.workspaceId && binding.origin === scope.session.origin &&
      binding.creatorId === scope.session.actorId;
  }
  function requireSource(scope: Scope, projectId: string) {
    if (!sourceBelongs(scope, projectId)) throw denied();
    return projectId;
  }
  function staleLocalCopy(sourceId: string, head: NdscSnapshotReceipt) {
    const baseline = options.publisher.status(sourceId)?.head;
    return baseline?.teamProjectId !== head.teamProjectId || baseline.versionId !== head.versionId ||
      baseline.generation !== head.generation;
  }
  function route(action: (request: Request, scope: Scope) => unknown) {
    return async (request: Request, response: Response) => {
      response.setHeader('Cache-Control', 'private, no-store');
      try {
        const scope = await verify(request);
        const value = await action(request, scope);
        current(scope);
        response.json(value);
      } catch (error) { replyError(response, error); }
    };
  }

  const covers = createNdscCoverRoutes(remote, current, replyError);
  covers.register(app);
  app.get(base + '/:teamProjectId/cover', route((request, scope) =>
    covers.describe(request, scope, id(request.params.teamProjectId), id(request.query.versionId))));

  app.get(base, route(async (_request, scope) => ({ schema: 1,
    projects: (await remote.list(scope.session, scope.workspaceId)).map((entry) =>
      entry.publisherId === scope.session.actorId && entry.sourceProjectId && sourceBelongs(scope, entry.sourceProjectId)
        ? { ...entry, localCopyStale: staleLocalCopy(entry.sourceProjectId, entry) } : entry),
  })));
  app.get(base + '/source/:sourceProjectId', route((request, scope) => {
    const sourceProjectId = requireSource(scope, id(request.params.sourceProjectId));
    return { sourceProjectId, publication: options.publisher.status(sourceProjectId) };
  }));
  app.post(base, route(async (request, scope) => {
    if (request.body?.confirm !== true || Object.keys(request.body).length !== 2) throw malformed('SNAPSHOT_CONFIRMATION_REQUIRED');
    const sourceProjectId = requireSource(scope, id(request.body.sourceProjectId));
    const existing = options.publisher.status(sourceProjectId);
    const known = existing?.detached ?? existing?.head;
    if (known) {
      const head = await remote.detail(scope.session, scope.workspaceId, known.teamProjectId);
      current(scope);
      if (head.publisherId !== scope.session.actorId || head.sourceProjectId !== sourceProjectId) throw denied();
      if (head.state === 'unshared') {
        return { receipt: await options.publisher.restore(sourceProjectId,
          { teamProjectId: head.teamProjectId, generation: head.generation, versionId: head.versionId }) };
      }
      if (!existing?.detached || existing.state === 'unshared') return { receipt: receipt(head) };
    }
    return { receipt: await options.publisher.move(sourceProjectId) };
  }));
  app.get(base + '/:teamProjectId', route(async (request, scope) => {
    const head = await remote.detail(scope.session, scope.workspaceId, id(request.params.teamProjectId));
    const publication = head.sourceProjectId && sourceBelongs(scope, head.sourceProjectId)
      ? options.publisher.status(head.sourceProjectId) : null;
    return { ...head, publication };
  }));
  app.post(base + '/:teamProjectId/open', route(async (request, scope) => {
    const teamProjectId = id(request.params.teamProjectId);
    const head = await remote.detail(scope.session, scope.workspaceId, teamProjectId);
    current(scope);
    if (head.state !== 'shared') throw missing();
    if (head.publisherId === scope.session.actorId && head.sourceProjectId && sourceBelongs(scope, head.sourceProjectId) &&
        !staleLocalCopy(head.sourceProjectId, receipt(head))) {
      return { id: head.sourceProjectId, snapshot: { ...receipt(head), workspaceId: scope.workspaceId,
        publisherId: head.publisherId, publisherName: head.publisherName, readOnly: false } };
    }
    const opened = await options.mirrors.open(scope.workspaceId, teamProjectId);
    return { ...opened, snapshot: { ...opened.snapshot, publisherName: head.publisherName } };
  }));
  async function installLocal(request: Request, scope: Scope, install: Options['download'], syncOptions?: NdscSnapshotLocalSyncOptions) {
    const teamProjectId = id(request.params.teamProjectId);
    const head = await remote.detail(scope.session, scope.workspaceId, teamProjectId);
    current(scope);
    if (head.publisherId !== scope.session.actorId || !isNdscSnapshotId(head.sourceProjectId)) throw denied();
    const sourceId = head.sourceProjectId;
    const snapshot = receipt(head);
    if (syncOptions) {
      requireSource(scope, sourceId);
      if (!staleLocalCopy(sourceId, snapshot)) return { id: sourceId, snapshot };
    }
    return install(sourceId, { origin: scope.session.origin, workspaceId: scope.workspaceId, creatorId: scope.session.actorId },
      snapshot, async () => {
        const latest = await remote.detail(scope.session, scope.workspaceId, teamProjectId);
        current(scope);
        if (latest.state !== 'shared' || latest.publisherId !== scope.session.actorId || latest.sourceProjectId !== sourceId ||
            latest.versionId !== snapshot.versionId || latest.generation !== snapshot.generation) {
          throw new NdscTeamSnapshotError(409, 'SNAPSHOT_CHANGED');
        }
      }, syncOptions);
  }
  app.post(base + '/:teamProjectId/download', route((request, scope) => installLocal(request, scope, options.download)));
  const syncLocal = options.syncLocal;
  if (syncLocal) app.post(base + '/:teamProjectId/sync-local', route((request, scope) => {
    const body = request.body as NdscSnapshotLocalSyncOptions | undefined;
    if (body !== undefined && (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((key) => key !== 'backupLocal') ||
        (body.backupLocal !== undefined && typeof body.backupLocal !== 'boolean'))) throw malformed('SNAPSHOT_INVALID_SYNC_OPTIONS');
    return installLocal(request, scope, syncLocal, body ?? {});
  }));
  app.post(base + '/:teamProjectId/sync', route(async (request, scope) => {
    const head = await remote.detail(scope.session, scope.workspaceId, id(request.params.teamProjectId));
    current(scope);
    if (head.publisherId !== scope.session.actorId || !head.sourceProjectId) throw denied();
    return { receipt: await options.publisher.syncNow(requireSource(scope, head.sourceProjectId), receipt(head)) };
  }));
  app.post(base + '/:teamProjectId/unshare', route(async (request, scope) => {
    const teamProjectId = id(request.params.teamProjectId);
    const head = await remote.detail(scope.session, scope.workspaceId, teamProjectId);
    current(scope);
    if (head.publisherId !== scope.session.actorId) throw denied();
    const result = head.state === 'unshared' ? { teamProjectId, generation: head.generation, versionId: head.versionId }
      : await remote.unshare(scope.session, scope.workspaceId, teamProjectId, head.generation);
    current(scope);
    if (head.sourceProjectId && sourceBelongs(scope, head.sourceProjectId)) options.publisher.detach(head.sourceProjectId, result);
    return result;
  }));
  app.delete(base + '/:teamProjectId', route(async (request, scope) => {
    const teamProjectId = id(request.params.teamProjectId);
    const head = await remote.detail(scope.session, scope.workspaceId, teamProjectId).catch((error) => {
      if (error instanceof NdscTeamSnapshotError && error.status === 404) return null;
      throw error;
    });
    current(scope);
    const result = await remote.tombstone(scope.session, scope.workspaceId, teamProjectId);
    current(scope);
    if (head?.sourceProjectId && sourceBelongs(scope, head.sourceProjectId)) options.publisher.forget(head.sourceProjectId);
    return result;
  }));
}
