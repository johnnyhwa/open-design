import type { Server } from 'node:http';
import { join } from 'node:path';
import { NDSC_DEFAULT_WORKSPACE_ID } from '@open-design/contracts';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createNeteaseSessionStore } from '../../src/integrations/netease-account/session-store.js';
import { startServer } from '../../src/server.js';
import { writeProjectFile } from '../../src/projects.js';

const origin = 'https://ndsc.example.test';
const workspaceId = '36cad3e9-440f-47af-bc57-14c866ee73a4';
const otherWorkspaceId = '36cad3e9-440f-47af-bc57-14c866ee73a5';
const workspace = { id: workspaceId, name: 'Design', role: 'admin' };
const token = 'A'.repeat(43);
const request = fetch;
let member = true;
let server: Server;
let base: string;

beforeAll(async () => {
  vi.stubEnv('OD_NDSC_AUTH_ORIGIN', origin);
  const expiresAt = Date.now() + 60_000;
  createNeteaseSessionStore(process.env.OD_DATA_DIR!, origin).write({
    id: 'member-a', displayName: 'Member A', avatarUrl: null, expiresAt,
  }, { token, expiresAt });
  vi.stubGlobal('fetch', vi.fn<typeof fetch>(async (url, options) => {
    const value = String(url);
    if (!value.startsWith(origin)) return request(url, options);
    expect(new Headers(options?.headers).get('authorization')).toBe('Bearer ' + token);
    if (value.endsWith('/' + workspaceId) && member) return Response.json(workspace);
    if (value.endsWith('/' + otherWorkspaceId) && member) return Response.json({ ...workspace, id: otherWorkspaceId });
    if (value.endsWith('/' + NDSC_DEFAULT_WORKSPACE_ID)) {
      return Response.json({ id: NDSC_DEFAULT_WORKSPACE_ID, name: 'EasyData Design', role: 'member' });
    }
    if (value.endsWith('/workspaces')) return Response.json({ items: member ? [workspace] : [], nextCursor: null });
    return new Response(null, { status: 404 });
  }));
  const started = await startServer({ port: 0, returnServer: true }) as { url: string; server: Server };
  base = started.url;
  server = started.server;
});

afterAll(async () => {
  if (server) await new Promise<void>((resolve) => server.close(() => resolve()));
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const contentType = { 'content-type': 'application/json' };
const scoped = { 'x-od-ndsc-workspace': workspaceId };
const projectId = 'ndsc-internal-fixture';

it('isolates project creation, browsing, previews, duplication and revocation', async () => {
  const selection = await request(base + '/api/account/workspaces/current', {
    method: 'PUT', headers: contentType, body: JSON.stringify({ kind: 'ndsc', workspaceId }),
  });
  expect(selection.status).toBe(200);
  const cookie = selection.headers.get('set-cookie')?.split(';')[0];
  expect(cookie).toMatch(/^od_ndsc_workspace=/);
  expect(JSON.stringify(await selection.json())).not.toContain(token);
  const create = await request(base + '/api/projects', {
    method: 'POST', headers: { ...contentType, ...scoped }, body: JSON.stringify({ id: projectId, name: 'Internal fixture' }),
  });
  expect(create.status).toBe(200);
  const projectPath = '/api/projects/' + projectId;
  expect((await request(base + projectPath)).status).toBe(403);
  expect((await request(base + projectPath + '/files', { headers: { cookie: cookie! } })).status).toBe(200);
  expect((await request(base + projectPath + '/files', { headers: { ...scoped, 'x-od-ndsc-workspace': otherWorkspaceId } })).status).toBe(403);
  await writeProjectFile(join(process.env.OD_DATA_DIR!, 'projects'), projectId, 'index.html', '<h1>Internal preview</h1>');
  const minted = await request(base + projectPath + '/preview-url?file=index.html', { headers: scoped });
  expect(minted.status).toBe(200);
  const preview = await minted.json() as { url: string };
  const document = await request(base + preview.url, { headers: { origin: 'null' } });
  expect(document.status).toBe(200);
  expect(await document.text()).toContain('Internal preview');
  const coverEntry = 'prototype/demo.html';
  const assetSource = 'document.body.textContent = "loaded";';
  await writeProjectFile(join(process.env.OD_DATA_DIR!, 'projects'), projectId, coverEntry,
    '<html><head></head><body><script src="./assets/mount.js"></script></body></html>');
  await writeProjectFile(join(process.env.OD_DATA_DIR!, 'projects'), projectId, 'prototype/assets/mount.js', assetSource);
  const coverPath = projectPath + '/raw/' + coverEntry + '?odPreviewBridge=cover&odMotionThumbnail=1';
  expect((await request(base + coverPath)).status).toBe(403);
  const cover = await request(base + coverPath, { headers: { cookie: cookie!, 'sec-fetch-site': 'same-origin' } });
  expect(cover.status).toBe(200);
  const coverBase = /<base href="([^"]+)" data-od-project-preview-base>/.exec(await cover.text())?.[1];
  expect(coverBase).toMatch(/\/preview\/[^/]+\/prototype\/$/u);
  const sandboxHeaders = { 'sec-fetch-site': 'cross-site', origin: 'null' };
  expect((await request(base + projectPath + '/raw/prototype/assets/mount.js', { headers: sandboxHeaders })).status).toBe(403);
  const coverAsset = await request(base + coverBase + 'assets/mount.js', { headers: sandboxHeaders });
  expect(coverAsset.status).toBe(200);
  expect(await coverAsset.text()).toBe(assetSource);
  const local = await (await request(base + '/api/projects')).json();
  expect(local).toEqual({ projects: expect.not.arrayContaining([expect.objectContaining({ id: projectId })]) });
  const duplicate = await request(base + projectPath + '/duplicate', {
    method: 'POST', headers: { ...contentType, ...scoped }, body: JSON.stringify({ name: 'Internal copy' }),
  });
  expect(duplicate.status).toBe(200);
  const directory = await (await request(base + '/api/account/workspaces/' + workspaceId + '/projects')).json();
  expect(directory).toEqual({ projects: expect.arrayContaining([
    expect.objectContaining({ name: 'Internal fixture' }), expect.objectContaining({ name: 'Internal copy' }),
  ]) });
  const other = await (await request(base + '/api/account/workspaces/' + otherWorkspaceId + '/projects')).json();
  expect(other).toEqual({ projects: [] });
  expect((await request(base + '/api/runs?projectId=' + projectId)).status).toBe(403);
  member = false;
  expect((await request(base + preview.url, { headers: { origin: 'null' } })).status).toBe(403);
  expect((await request(base + coverBase + 'assets/mount.js', { headers: sandboxHeaders })).status).toBe(403);
  expect((await request(base + projectPath + '/files', { headers: { cookie: cookie! } })).status).toBe(403);
  expect((await request(base + projectPath, { headers: scoped })).status).toBe(403);
  const fallback = await request(base + '/api/account/workspaces/current');
  expect(fallback.status).toBe(200);
  expect(await fallback.json()).toEqual({ kind: 'ndsc', workspaceId: NDSC_DEFAULT_WORKSPACE_ID });
  const defaultCookie = fallback.headers.get('set-cookie')?.split(';')[0];
  expect(defaultCookie).toMatch(/^od_ndsc_workspace=/);
  expect((await request(base + projectPath + '/files', { headers: { cookie: defaultCookie! } })).status).toBe(403);
  member = true;
  expect((await request(base + projectPath, { headers: scoped })).status).toBe(200);
});
