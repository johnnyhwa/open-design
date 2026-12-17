import { lstat, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import type { Express, Request, Response } from 'express';
import { isNdscSnapshotPath, type ProjectKind } from '@open-design/contracts';
import { sendApiError } from '../../http/api-errors.js';
import { mimeFor } from '../../projects.js';
import { NdscTeamSnapshotError } from './client.js';
import type { createNdscMirrorAuthority } from './mirror-authority.js';
import type { createMirrorComments } from './mirror-comments.js';
import { mirrorFile, mirrorFileDto, mirrorMessage, snapshotHistoryPath } from './mirror-transcript.js';
import { isNdscMirrorId } from './mirror.js';

const sandbox = 'allow-scripts allow-forms';
const csp = `sandbox ${sandbox}; default-src 'self' data: blob:; img-src 'self' data: blob:; media-src 'self' data: blob:; font-src 'self' data:; frame-src 'none'; style-src 'self' 'unsafe-inline'; script-src 'self' 'unsafe-inline' 'unsafe-eval'; connect-src 'none'; form-action 'none'; base-uri 'none'; object-src 'none'`;
const projectKinds: ReadonlySet<string> = new Set<ProjectKind>(['prototype', 'deck', 'template', 'other', 'brand', 'image', 'video', 'audio']);
const denied = () => new NdscTeamSnapshotError(403, 'SNAPSHOT_READ_ONLY');
const missing = () => new NdscTeamSnapshotError(404, 'SNAPSHOT_NOT_FOUND');
type View = Awaited<ReturnType<ReturnType<typeof createNdscMirrorAuthority>['read']>>;

function isRead(request: Request) { return request.method === 'GET' || request.method === 'HEAD'; }
function segments(path: string) {
  return path.replace(/^\//u, '').split('/').filter(Boolean).map((part) => decodeURIComponent(part));
}
function projectDto(view: View) {
  const { entry } = view;
  const { kind, entryFile, coverFile, name, createdAt, updatedAt } = entry.manifest.project;
  const metadata = {
    ...(kind && projectKinds.has(kind) ? { kind: kind as ProjectKind } : {}),
    ...(entryFile ? { entryFile } : {}),
  };
  return { id: entry.id, name, createdAt, updatedAt, skillId: null, designSystemId: null, workspaceId: null, metadata,
    ...(coverFile ? { coverFile } : {}) };
}
function snapshotDto(view: View) {
  const { id, workspaceId, teamProjectId, versionId, generation, publisherId, publishedAt } = view.entry;
  return { id, workspaceId, teamProjectId, versionId, generation, publisherId, publishedAt,
    latestVersionId: view.latestVersionId, publisherName: view.entry.publisherName, readOnly: true };
}
async function sendFile(response: Response, view: View, path: string) {
  if (!isNdscSnapshotPath(path) || !mirrorFile(view.entry, path)) throw missing();
  const file = join(view.root, path);
  const [stat, actual, root] = await Promise.all([
    lstat(file).catch(() => null), realpath(file).catch(() => null), realpath(view.root).catch(() => null),
  ]);
  if (!stat?.isFile() || !root || actual !== join(root, path)) throw missing();
  response.setHeader('Content-Security-Policy', csp);
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Referrer-Policy', 'no-referrer');
  response.type(mimeFor(path));
  response.sendFile(path, { root: view.root, cacheControl: false, lastModified: false, dotfiles: 'deny' }, (error) => {
    if (error && !response.headersSent) sendApiError(response, 404, 'FILE_NOT_FOUND', 'Snapshot file not found.');
    else if (error) response.destroy();
  });
}

function sendFailure(response: Response, error: unknown) {
  if (response.headersSent) { response.end(); return; }
  if (error instanceof URIError) {
    sendApiError(response, 400, 'BAD_REQUEST', 'Invalid snapshot path.');
    return;
  }
  const status = error instanceof NdscTeamSnapshotError ? error.status : 500;
  if (status === 401) sendApiError(response, 401, 'UNAUTHORIZED', 'Authorize Open Design again.');
  else if (status === 403) sendApiError(response, 403, 'WORKSPACE_PROJECT_PERMISSION_DENIED', 'The snapshot is read-only or access is unavailable.');
  else if (status === 404) sendApiError(response, 404, 'PROJECT_NOT_FOUND', 'Snapshot not found.');
  else if (status === 409) sendApiError(response, 409, 'CONFLICT', 'The snapshot or comment changed. Refresh and retry.');
  else if (status === 400 || status === 422) sendApiError(response, status, 'BAD_REQUEST', 'Invalid snapshot request.');
  else sendApiError(response, 503, 'UPSTREAM_UNAVAILABLE', 'The team snapshot is temporarily unavailable.');
}

export function registerNdscMirrorRoutes(app: Express, authority: ReturnType<typeof createNdscMirrorAuthority>,
  comments: ReturnType<typeof createMirrorComments>) {
  app.post(['/api/projects', '/api/runs', '/api/chat'], (request, response, next) => {
    if (isNdscMirrorId(request.body?.projectId) ||
        ((request.path === '/api/projects' || request.path === '/api/projects/') && isNdscMirrorId(request.body?.id))) {
      sendFailure(response, denied());
      return;
    }
    next();
  });
  app.use('/api/projects/:id', (request, response, next) => {
    const id = request.params.id;
    if (!isNdscMirrorId(id)) return next();
    response.setHeader('Cache-Control', 'private, no-store');
    void handle(request, response, id).catch((error: unknown) => sendFailure(response, error));
  });

  async function handle(request: Request, response: Response, id: string) {
    const parts = segments(request.path);
    const [first, second, third, fourth] = parts;
    const read = isRead(request);
    if (first === 'preview' && second) {
      if (request.method === 'POST' && third === 'renew' && parts.length === 3) {
        response.json(await authority.renew(request, id, second));
        return;
      }
      if (!read || parts.length < 3) throw denied();
      const view = await authority.preview(request, id, second);
      if (request.get('origin') === 'null') response.setHeader('Access-Control-Allow-Origin', '*');
      await sendFile(response, view, parts.slice(2).join('/'));
      return;
    }
    if (first === 'conversations' && (!second || third === 'messages' || third === 'comments')) {
      const history = await authority.history(request, id);
      const conversations = history.timeline.conversations.length > 0 ? history.timeline.conversations
        : [{ id: history.entry.teamProjectId, title: '', messages: [] }];
      if (!second && read) {
        response.json({ conversations: conversations.map(({ id: conversationId, title, messages }) => ({
          id: conversationId, projectId: id, title, createdAt: messages[0]?.createdAt ?? history.entry.publishedAt,
          updatedAt: messages.at(-1)?.endedAt ?? messages.at(-1)?.createdAt ?? history.entry.publishedAt,
        })) });
        return;
      }
      const conversation = conversations.find((item) => item.id === second);
      if (!conversation) throw missing();
      if (third === 'messages' && read && parts.length === 3) {
        response.json({ messages: conversation.messages.map((message) => mirrorMessage(history.entry, message)) });
        return;
      }
      if (third === 'comments') {
        if ((read && parts.length === 3) || (request.method === 'POST' && fourth === 'pull' && parts.length === 4)) {
          response.json({ comments: await comments.read(history, second!), ...(fourth === 'pull' ? { pulled: true } : {}) });
          return;
        }
        if (request.method === 'POST' && parts.length === 3) {
          response.json({ comment: await comments.upsert(history, second!, request.body ?? {}) });
          return;
        }
        if (request.method === 'DELETE' && fourth && parts.length === 4) {
          await comments.remove(history, fourth);
          response.json({ ok: true });
          return;
        }
      }
      throw denied();
    }
    if (!read) throw denied();

    const view = await authority.read(request, id);
    if (!first) {
      if (request.query.ensureDir !== undefined) throw denied();
      response.json({ project: projectDto(view), ndscSnapshot: snapshotDto(view) });
    } else if (parts.length === 1 && first === 'workspace-scope') {
      response.json({ scope: { kind: 'unbound', projectId: id, workspaceId: null, context: null },
        ndscSnapshot: snapshotDto(view) });
    } else if (parts.length === 1 && first === 'snapshot-state') {
      response.json(snapshotDto(view));
    } else if (parts.length === 1 && first === 'tabs') {
      response.json({ tabs: [], active: null, hasSavedState: false });
    } else if (parts.length === 1 && first === 'files') {
      response.json({ files: view.entry.manifest.files.filter(({ path }) => !path.startsWith(snapshotHistoryPath))
        .map((file) => mirrorFileDto(view.entry, file)) });
    } else if (parts.length === 1 && first === 'folders') {
      const folders = new Set<string>();
      for (const { path } of view.entry.manifest.files) {
        if (path.startsWith(snapshotHistoryPath)) continue;
        const parts = path.split('/');
        for (let index = 1; index < parts.length; index++) folders.add(parts.slice(0, index).join('/'));
      }
      response.json({ folders: [...folders].map((path) => ({ path, name: path, type: 'dir',
        size: 0, mtime: view.entry.manifest.project.updatedAt })) });
    } else if (parts.length === 1 && first === 'preview-url') {
      const file = typeof request.query.file === 'string' ? request.query.file : view.entry.manifest.project.entryFile;
      if (!isNdscSnapshotPath(file) || !mirrorFile(view.entry, file)) throw missing();
      const { token, expiresAt } = authority.mint(view);
      response.json({ url: `/api/projects/${id}/preview/${token}/${file.split('/').map(encodeURIComponent).join('/')}`,
        file, csp, iframeSandbox: sandbox, opaqueOrigin: true, expiresAt });
    } else if ((first === 'raw' || first === 'files') && parts.length >= 2) {
      await sendFile(response, view, parts.slice(1).join('/'));
    } else if (parts.length === 1 && first === 'events' && request.method === 'GET') {
      response.setHeader('Content-Type', 'text/event-stream');
      response.write(': snapshot\n\n');
      let checking = false;
      const timer = setInterval(() => {
        if (checking) return;
        checking = true;
        void authority.read(request, id).then((current) => {
          if (current.entry.directoryId !== view.entry.directoryId) response.end();
          else response.write(': snapshot\n\n');
        }).catch(() => response.end()).finally(() => { checking = false; });
      }, 10_000).unref();
      response.once('close', () => clearInterval(timer));
    } else {
      throw denied();
    }
  }
}
