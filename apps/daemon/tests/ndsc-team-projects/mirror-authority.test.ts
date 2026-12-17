import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { NDSC_WORKSPACE_HEADER, type ChatMessage, type NdscSnapshotTimeline,
  type ProjectFilesResponse, type ProjectPreviewUrlResponse } from '@open-design/contracts';
import { expect, it, vi } from 'vitest';
import { NdscTeamSnapshotError } from '../../src/integrations/ndsc-team-projects/client.js';
import { createNdscMirrorAuthority } from '../../src/integrations/ndsc-team-projects/mirror-authority.js';
import { createMirrorComments } from '../../src/integrations/ndsc-team-projects/mirror-comments.js';
import { registerNdscMirrorRoutes } from '../../src/integrations/ndsc-team-projects/mirror-routes.js';
import type { NdscMirrorEntry } from '../../src/integrations/ndsc-team-projects/mirror.js';

it('serves pinned preview, history and comments without handing mirror IDs to project writes or export', async () => {
  const scratch = await mkdtemp(join(tmpdir(), 'ndsc-mirror-routes-'));
  const root = join(scratch, '.private-daemon', 'mirror');
  await mkdir(root, { recursive: true });
  const body = '<h1>Snapshot</h1>';
  await writeFile(join(root, 'index.html'), body);
  await writeFile(join(root, 'omitted.txt'), 'not in the manifest');
  const workspaceId = randomUUID();
  const projectId = 'ndsc-mirror-' + randomUUID();
  const conversationId = randomUUID();
  const messageId = randomUUID();
  const session = { origin: 'https://ndsc.example.test', actorId: 'reviewer', token: 'private-token' };
  const clock = { now: 10 };
  let active = true;
  let entry: NdscMirrorEntry = {
    id: projectId, origin: session.origin, actorId: session.actorId, workspaceId, teamProjectId: randomUUID(),
    versionId: randomUUID(), generation: 1, publisherId: 'author', publishedAt: 1, directoryId: randomUUID(), revoked: false,
    manifest: { schema: 1, project: { name: 'Snapshot', kind: 'prototype', entryFile: 'index.html', coverFile: null, createdAt: 1, updatedAt: 1 },
      files: [{ path: 'index.html', sha256: createHash('sha256').update(body).digest('hex'), bytes: Buffer.byteLength(body) }],
      timeline: { sha256: 'b'.repeat(64), bytes: 70 } },
  };
  const timeline: NdscSnapshotTimeline = { schema: 1, conversations: [{ id: conversationId, title: 'Run', messages: [{
    id: messageId, role: 'assistant', agentName: 'Codex', content: 'Result', createdAt: 1,
    startedAt: 1, endedAt: 3, outcome: 'succeeded', attachments: [],
    events: [{ kind: 'tool-call', at: 2, label: 'Read', text: 'Processed source', file: null }],
  }] }] };
  async function authorize(id: string, scope: string) {
    if (!active || id !== projectId || scope !== workspaceId) throw new NdscTeamSnapshotError(404, 'SNAPSHOT_NOT_FOUND');
    return { entry, root, session, latestVersionId: entry.versionId };
  }
  const authority = createNdscMirrorAuthority({
    authorize, view: async (id, scope) => ({ ...await authorize(id, scope), timeline }), sessionFor: () => session,
  }, { isLocal: (request) => request.get('origin') === undefined || request.get('origin') === 'http://localhost',
    browserScope: () => null, now: () => clock.now });
  const comments = { read: vi.fn(async () => []), upsert: vi.fn(async () => { throw new Error('unexpected'); }), remove: vi.fn(async () => {}) };
  const app = express();
  app.use(express.json());
  registerNdscMirrorRoutes(app, authority, comments);
  const fallback = vi.fn((_req, response) => response.sendStatus(204));
  app.use(fallback);
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing address');
    const origin = `http://127.0.0.1:${address.port}`;
    const base = `/api/projects/${projectId}`;
    const scope = { [NDSC_WORKSPACE_HEADER]: workspaceId };
    const call = (path: string, init?: RequestInit) => fetch(origin + base + path, init ?? { headers: scope });
    expect((await call('', {})).status).toBe(403);
    expect((await call('', { headers: { ...scope, 'x-od-workspace-id': 'cloud' } })).status).toBe(403);
    const detail = await (await call('')).json();
    expect(detail).toMatchObject({ project: { id: projectId }, ndscSnapshot: { readOnly: true } });
    expect(JSON.stringify(detail)).not.toContain(root);
    expect(JSON.stringify(detail)).not.toContain(session.token);
    expect((await call('?ensureDir=1')).status).toBe(403);
    const { files } = await (await call('/files')).json() as ProjectFilesResponse;
    expect(files).toEqual([expect.objectContaining({ path: 'index.html' })]);
    expect((await call('/raw/omitted.txt')).status).toBe(404);
    const result = await (await call(`/conversations/${conversationId}/messages`)).json() as { messages: ChatMessage[] };
    expect(result).toMatchObject({ messages: [{
      id: messageId, content: 'Result', runStatus: 'succeeded', events: [
        { kind: 'thinking', text: 'Read\nProcessed source' }, { kind: 'text', text: 'Result' },
      ],
    }] });
    expect(result.messages[0]).not.toHaveProperty('runId');
    expect((await call(`/conversations/${conversationId}/comments`)).status).toBe(200);
    const chat = timeline.conversations.pop()!;
    expect(await (await call('/conversations')).json()).toMatchObject({ conversations: [{ id: entry.teamProjectId }] });
    expect((await call(`/conversations/${entry.teamProjectId}/comments`)).status).toBe(200);
    timeline.conversations.push(chat);
    for (const [method, path] of [
      ['POST', '/files'], ['DELETE', '/raw/index.html'], ['GET', '/export'], ['POST', '/submissions'],
      ['POST', `/conversations/${conversationId}/messages`], ['GET', '/terminals'],
    ]) {
      expect((await call(path!, { method: method!, headers: scope })).status).toBe(403);
    }
    for (const route of ['/api/runs', '/api/chat', '/api/projects']) {
      const response = await fetch(origin + route, { method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(route === '/api/projects' ? { id: projectId } : { projectId }) });
      expect(response.status).toBe(403);
    }
    const firstPreview = await (await call('/preview-url?file=index.html')).json() as ProjectPreviewUrlResponse;
    expect(firstPreview.opaqueOrigin).toBe(true);
    const readPreview = () => fetch(origin + firstPreview.url, { headers: { Origin: 'null' } });
    const asset = await readPreview();
    expect(asset.status).toBe(200);
    expect(await asset.text()).toBe(body);
    expect(asset.headers.get('Content-Security-Policy')).toContain('sandbox');
    entry = { ...entry, directoryId: randomUUID(), versionId: randomUUID() };
    expect((await readPreview()).status).toBe(403);
    const nextPreview = await (await call('/preview-url')).json() as ProjectPreviewUrlResponse;
    clock.now = nextPreview.expiresAt;
    expect((await fetch(origin + nextPreview.url, { headers: { Origin: 'null' } })).status).toBe(403);
    const activePreview = await (await call('/preview-url')).json() as ProjectPreviewUrlResponse;
    active = false;
    expect((await fetch(origin + activePreview.url, { headers: { Origin: 'null' } })).status).toBe(404);
    expect((await call('/files')).status).toBe(404);
    expect(fallback).not.toHaveBeenCalled();
    expect((await fetch(origin + '/api/projects/local-project')).status).toBe(204);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(scratch, { recursive: true, force: true });
  }
});

it('adapts only permitted comment mutations and never forwards caller-supplied author identity', async () => {
  const workspaceId = randomUUID();
  const teamProjectId = randomUUID();
  const versionId = randomUUID();
  const session = { origin: 'https://ndsc.example.test', actorId: 'member', token: 'fixture' };
  const entry: NdscMirrorEntry = { id: 'ndsc-mirror-' + randomUUID(), origin: session.origin, actorId: session.actorId,
    workspaceId, teamProjectId, versionId, directoryId: randomUUID(), generation: 1, publisherId: 'author', publishedAt: 1,
    revoked: false, manifest: { schema: 1, project: { name: 'draft', kind: null, entryFile: null, coverFile: null, createdAt: 1, updatedAt: 1 },
      files: [], timeline: { sha256: 'b'.repeat(64), bytes: 1 } } };
  let comment: { commentId: string; authorId: string; authorName: string; body: string; anchor: null;
    version: number; createdAt: number; updatedAt: number; anchorResolved: boolean; deleted: boolean; canEdit: boolean; canDelete: boolean } | undefined;
  const mutations: object[] = [];
  const client = { commentRequest: vi.fn(async (_session, _workspaceId, _teamProjectId, _versionId, mutation?: object) => {
    if (mutation) {
      mutations.push(mutation);
      const value = mutation as { commentId: string; body: string };
      comment = { commentId: value.commentId, authorId: 'member', authorName: 'Viewer', body: value.body,
        anchor: null, version: 1, createdAt: 1, updatedAt: 1, anchorResolved: false, deleted: false, canEdit: true, canDelete: true };
    }
    return Response.json({ items: comment ? [comment] : [] });
  }) };
  const comments = createMirrorComments(client);
  const view = { entry, root: '', session, latestVersionId: versionId };
  const supplied = { note: 'feedback', authorMemberId: 'author', target: null };
  const saved = await comments.upsert(view, 'conversation', supplied);
  expect(saved).toMatchObject({ note: 'feedback', authorMemberId: 'member', authorDisplayName: 'Viewer' });
  expect(mutations[0]).toMatchObject({ operation: 'upsert', body: 'feedback' });
  expect(mutations[0]).not.toHaveProperty('authorMemberId');
  expect(client.commentRequest).toHaveBeenCalledWith(session, workspaceId, teamProjectId, versionId, expect.anything());
  await expect(comments.upsert(view, 'conversation', { ...supplied, attachments: [{}] })).rejects.toMatchObject({ status: 400 });
});
