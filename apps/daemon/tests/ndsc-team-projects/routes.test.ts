import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { NDSC_SNAPSHOT_COVER_ORIGIN_HEADER } from '@open-design/contracts';
import express from 'express';
import { expect, it, vi } from 'vitest';
import { createNdscProjectAuthority } from '../../src/integrations/ndsc-workspaces/project-authority.js';
import type { NdscWorkspaceService } from '../../src/integrations/ndsc-workspaces/selection.js';
import type { SnapshotRemoteDetail } from '../../src/integrations/ndsc-team-projects/mirror-client.js';
import type { createNdscSnapshotPublisher } from '../../src/integrations/ndsc-team-projects/publisher.js';
import { registerNdscSnapshotRoutes } from '../../src/integrations/ndsc-team-projects/routes.js';

it('routes each operation within a verified NDSC workspace without exposing credentials', async () => {
  const workspaceId = randomUUID();
  const sourceProjectId = randomUUID();
  const teamProjectId = randomUUID();
  const versionId = randomUUID();
  const session = { actorId: 'owner', origin: 'https://ndsc.example.test', token: 'private-app-credential' };
  let activeSession = session;
  const verification = vi.fn(async (id: string) => ({ session: activeSession, workspace: { id, name: 'Team', role: 'member' } }));
  const authority = createNdscProjectAuthority({ session: () => activeSession, verify: verification } as unknown as NdscWorkspaceService,
    () => true, (id) => id === sourceProjectId ? { origin: session.origin, creatorId: 'owner', workspaceId } : null);
  const receipt = { teamProjectId, versionId, generation: 1, publishedAt: 5 };
  const publisher = {
    move: vi.fn(async () => receipt), syncNow: vi.fn(async () => receipt),
    status: vi.fn((): ReturnType<ReturnType<typeof createNdscSnapshotPublisher>['status']> => null),
    restore: vi.fn(async () => receipt), detach: vi.fn(), forget: vi.fn(),
  };
  const remote = {
    list: vi.fn(async () => []),
    detail: vi.fn(async (): Promise<SnapshotRemoteDetail> => ({ ...receipt, state: 'shared', publisherId: 'owner', sourceProjectId })),
    unshare: vi.fn(async () => ({ teamProjectId, generation: 2, versionId })),
    tombstone: vi.fn(async () => ({ generation: 3 })),
    version: vi.fn(),
    blob: vi.fn(),
  };
  const mirrorId = 'ndsc-mirror-' + randomUUID();
  const mirrors = { open: vi.fn(async () => ({ id: mirrorId, snapshot: { ...receipt, publisherId: 'owner', workspaceId, readOnly: true as const } })) };
  const download = vi.fn(async () => ({ id: sourceProjectId, snapshot: receipt }));
  const syncLocal = vi.fn(async () => ({ id: sourceProjectId, snapshot: receipt }));
  const app = express();
  app.use(express.json());
  registerNdscSnapshotRoutes(app, { authority, session: () => activeSession, publisher, mirrors, download, syncLocal, remote });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing address');
    const base = `http://127.0.0.1:${address.port}/api/account/workspaces/${workspaceId}/team-projects`;
    const send = (path: string, method = 'GET', body?: object, headers: Record<string, string> = {}) =>
      fetch(base + path, { method, headers: { ...headers, ...(body ? { 'content-type': 'application/json' } : {}) },
        ...(body ? { body: JSON.stringify(body) } : {}) });
    expect((await send('', 'POST', { sourceProjectId })).status).toBe(400);
    expect((await send('', 'POST', { sourceProjectId, confirm: true }, { 'x-od-workspace-id': 'velaroot' })).status).toBe(403);
    expect(publisher.move).not.toHaveBeenCalled();
    expect((await send('', 'POST', { sourceProjectId, confirm: true })).status).toBe(200);
    expect(publisher.move).toHaveBeenCalledWith(sourceProjectId);
    const listed = await (await send('')).text();
    expect(listed).not.toContain(session.token);
    expect(remote.list).toHaveBeenCalledWith(activeSession, workspaceId);
    remote.list.mockImplementationOnce(async () => { activeSession = { ...session, token: 'reauthorized' }; return []; });
    expect((await send('')).status).toBe(401);
    activeSession = session;
    publisher.status.mockReturnValueOnce({ state: 'synced', errorCode: null, head: receipt, detached: null, dirty: false, retryAt: null });
    expect(await (await send(`/${teamProjectId}/open`, 'POST')).json())
      .toMatchObject({ id: sourceProjectId, snapshot: { readOnly: false } });
    expect(await (await send(`/${teamProjectId}/open`, 'POST')).json())
      .toMatchObject({ id: mirrorId, snapshot: { readOnly: true } });
    mirrors.open.mockClear();
    expect(await (await send(`/${teamProjectId}/sync-local`, 'POST')).json()).toEqual({ id: sourceProjectId, snapshot: receipt });
    expect(syncLocal).toHaveBeenCalledTimes(1);
    expect((await send(`/${teamProjectId}/sync-local`, 'POST', { backupLocal: 'yes' })).status).toBe(400);
    expect((await send(`/${teamProjectId}/sync-local`, 'POST', { backupLocal: true })).status).toBe(200);
    expect(syncLocal).toHaveBeenLastCalledWith(sourceProjectId, { origin: session.origin, workspaceId, creatorId: 'owner' },
      receipt, expect.any(Function), { backupLocal: true });
    expect(await (await send(`/${teamProjectId}/download`, 'POST')).json())
      .toEqual({ id: sourceProjectId, snapshot: receipt });
    expect(download).toHaveBeenCalledWith(sourceProjectId, { origin: session.origin, workspaceId, creatorId: 'owner' }, receipt, expect.any(Function), undefined);
    activeSession = { ...session, actorId: 'viewer' };
    expect((await send('', 'POST', { sourceProjectId, confirm: true })).status).toBe(403);
    expect((await send(`/${teamProjectId}/sync`, 'POST')).status).toBe(403);
    expect((await send(`/${teamProjectId}/download`, 'POST')).status).toBe(403);
    expect((await send(`/${teamProjectId}/sync-local`, 'POST')).status).toBe(403);
    expect(download).toHaveBeenCalledTimes(1);

    const html = '<link rel="stylesheet" href="assets/base.css"><h1>Published cover</h1>';
    const css = 'h1 { color: red }';
    const describeFile = (path: string, bytes: string) =>
      ({ path, sha256: createHash('sha256').update(bytes).digest('hex'), bytes: Buffer.byteLength(bytes) });
    const index = describeFile('index.html', html);
    const stylesheet = describeFile('assets/base.css', css);
    const snapshot = { teamProjectId, versionId, publishedAt: 5, manifest: { schema: 1,
      project: { name: 'Existing project', kind: 'other', createdAt: 1, updatedAt: 2, entryFile: null, coverFile: null },
      files: [describeFile('ndsc-snapshot-history/attachment.html', 'not a cover'), index, stylesheet],
      timeline: describeFile('timeline', 'conversation data'),
    } };
    remote.version.mockResolvedValue(snapshot);
    remote.blob.mockImplementation(async (_session, _workspace, _project, _version, digest) =>
      new Response(digest === index.sha256 ? html : css));
    const descriptor = `/${teamProjectId}/cover?versionId=${versionId}`;
    const mint = async (headers?: Record<string, string>) => {
      const response = await send(descriptor, 'GET', undefined, headers);
      expect(response.status).toBe(200);
      const data = await response.json() as { cover: { kind: string; url: string } };
      expect(data.cover.kind).toBe('html');
      expect(data.cover.url).toMatch(/\/preview\/[^/]+\/index\.html$/u);
      return new URL(data.cover.url, base);
    };
    const coverUrl = await mint();
    expect(mirrors.open).not.toHaveBeenCalled();
    expect(remote.blob).not.toHaveBeenCalled();
    const cover = await fetch(coverUrl);
    expect(await cover.text()).toBe(html);
    expect(cover.headers.get('Content-Security-Policy')).toContain("sandbox; default-src 'none'");
    expect(cover.headers.get('Content-Security-Policy')).toContain(new URL('.', coverUrl).href);
    const asset = await fetch(new URL('assets/base.css', coverUrl), { headers: { origin: 'null' } });
    expect(asset.headers.get('Access-Control-Allow-Origin')).toBe('null');
    expect(await asset.text()).toBe(css);
    expect((await fetch(new URL('ndsc-snapshot-history/attachment.html', coverUrl))).status).toBe(404);
    expect((await fetch(coverUrl, { headers: { origin: 'https://untrusted.example' } })).status).toBe(403);
    const proxyOrigin = 'http://127.0.0.1:1234';
    const proxied = await mint({ [NDSC_SNAPSHOT_COVER_ORIGIN_HEADER]: proxyOrigin });
    const proxiedDocument = await fetch(proxied);
    expect(proxiedDocument.headers.get('Content-Security-Policy')).toContain(proxyOrigin + new URL('.', proxied).pathname);
    expect((await fetch(proxied, { headers: { origin: 'http://127.0.0.1:5678' } })).status).toBe(403);
    const desktopOrigin = 'od://app';
    const desktopHeaders = { [NDSC_SNAPSHOT_COVER_ORIGIN_HEADER]: desktopOrigin };
    const desktopCover = await mint({ ...desktopHeaders, 'sec-fetch-site': 'none' });
    const desktopDocument = await fetch(desktopCover);
    expect(await desktopDocument.text()).toBe(html);
    expect(desktopDocument.headers.get('Content-Security-Policy')).toContain(desktopOrigin + new URL('.', desktopCover).pathname);
    const desktopAsset = await fetch(new URL('assets/base.css', desktopCover), { headers: { origin: 'null' } });
    expect(await desktopAsset.text()).toBe(css);
    expect((await send(descriptor, 'GET', undefined, { ...desktopHeaders, 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await send(descriptor, 'GET', undefined, { ...desktopHeaders, origin: proxyOrigin })).status).toBe(403);
    for (const origin of ['od://other', 'od://app:1234', 'od://app/path', 'null']) {
      expect((await send(descriptor, 'GET', undefined, { [NDSC_SNAPSHOT_COVER_ORIGIN_HEADER]: origin })).status).toBe(403);
    }
    expect((await send(descriptor, 'GET', undefined, { [NDSC_SNAPSHOT_COVER_ORIGIN_HEADER]: 'https://untrusted.example' })).status).toBe(403);
    expect((await send(descriptor, 'GET', undefined, { 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    remote.version.mockResolvedValueOnce({ ...snapshot, manifest: { ...snapshot.manifest,
      project: { ...snapshot.manifest.project, coverFile: 'cover.png', entryFile: index.path },
      files: [...snapshot.manifest.files, describeFile('cover.png', 'image data')],
    } });
    const explicit = await (await send(descriptor)).json() as { cover: { kind: string; url: string } };
    expect(explicit.cover.kind).toBe('image');
    expect((await fetch(new URL('index.html', new URL(explicit.cover.url, base)))).status).toBe(404);
    const raster = 'rendered cover bytes';
    const { bytes, sha256 } = describeFile('generated.jpg', raster);
    const generated = `ndsc-snapshot-history/project-cover-${sha256}.jpg`;
    remote.version.mockResolvedValueOnce({ ...snapshot, manifest: { ...snapshot.manifest,
      project: { ...snapshot.manifest.project, coverFile: generated },
      files: [...snapshot.manifest.files, { bytes, sha256, path: generated }],
    } });
    const rendered = await (await send(descriptor)).json() as { cover: { kind: string; url: string } };
    expect(rendered.cover.kind).toBe('image');
    const renderedUrl = new URL(rendered.cover.url, base);
    expect(renderedUrl.pathname).toContain(generated);
    remote.blob.mockResolvedValueOnce(new Response(raster));
    const renderedResponse = await fetch(renderedUrl);
    expect(renderedResponse.headers.get('Content-Type')).toMatch(/^image\/jpeg/u);
    expect(await renderedResponse.text()).toBe(raster);
    expect(mirrors.open).not.toHaveBeenCalled();
    remote.blob.mockResolvedValueOnce(new Response('wrong bytes'));
    expect((await fetch(coverUrl)).status).toBe(503);
    remote.detail.mockResolvedValueOnce({ ...receipt, versionId: randomUUID(), publisherId: 'owner', state: 'shared' });
    expect((await fetch(coverUrl)).status).toBe(404);
    remote.detail.mockResolvedValueOnce({ ...receipt, versionId: null, publisherId: 'owner', state: 'unshared' });
    expect((await fetch(coverUrl)).status).toBe(404);
    activeSession = { ...session, actorId: 'viewer', token: 'new-session' };
    expect((await fetch(coverUrl)).status).toBe(401);
    activeSession = { ...session, actorId: 'viewer' };
    expect(await (await send(`/${teamProjectId}/open`, 'POST')).json())
      .toMatchObject({ id: mirrorId, snapshot: { readOnly: true } });
    expect(mirrors.open).toHaveBeenCalledWith(workspaceId, teamProjectId);
    activeSession = session;
    expect((await send(`/${teamProjectId}/sync`, 'POST')).status).toBe(200);
    expect(publisher.syncNow).toHaveBeenCalledWith(sourceProjectId, receipt);
    expect((await send(`/${teamProjectId}/unshare`, 'POST')).status).toBe(200);
    expect(publisher.detach).toHaveBeenCalledWith(sourceProjectId, { teamProjectId, generation: 2, versionId });
    const unshared = { teamProjectId, generation: 2, versionId: null };
    publisher.status.mockReturnValueOnce({ state: 'unshared', head: null, detached: unshared, dirty: false, errorCode: null, retryAt: null });
    remote.detail.mockResolvedValueOnce({ ...unshared, publisherId: 'owner', sourceProjectId, state: 'unshared' });
    expect((await send('', 'POST', { sourceProjectId, confirm: true })).status).toBe(200);
    expect(publisher.restore).toHaveBeenCalledWith(sourceProjectId, unshared);
    expect((await send(`/${teamProjectId}`, 'DELETE')).status).toBe(200);
    expect(publisher.forget).toHaveBeenCalledWith(sourceProjectId);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
