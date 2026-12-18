import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import express from 'express';
import { expect, it, vi } from 'vitest';
import { NDSC_WORKSPACE_HEADER, type NdscTeamAsset } from '@open-design/contracts';
import { createNdscTeamAssets } from '../../src/integrations/ndsc-team-assets/routes.js';
import { ndscPersonalAssetSource } from '../../src/integrations/ndsc-team-assets/sources.js';
import { closeDatabase, ensureWorkspaceResource, getWorkspaceResourceByResourceId, openDatabase } from '../../src/db.js';
import { findSkillById, listSkills } from '../../src/skills.js';

it('forwards only a confirmed personal source to NDSC and requires the same binding to update it', async () => {
  const root = await mkdtemp(join(tmpdir(), 'od-team-asset-routes-'));
  const workspaceId = randomUUID();
  const assetId = randomUUID();
  const session = { actorId: 'actor', token: 'device-token', origin: 'https://ndsc.example.test' };
  const workspace = { id: workspaceId, name: 'Alpha', role: 'member' as const };
  const skillsRoot = join(root, 'skills');
  const source = join(skillsRoot, 'personal');
  const database = openDatabase(root, { dataDir: root });
  const sourceWorkspace = 'personal-workspace';
  const sourceMember = 'personal-member';
  let currentMember = 'other-member';
  ensureWorkspaceResource(database, 'skill', sourceWorkspace, 'personal', {
    visibility: 'personal', resourceState: 'active', createdByWorkspaceMemberId: sourceMember,
  });
  let asset: NdscTeamAsset | undefined;
  const remote = vi.fn<typeof fetch>(async (url, init) => {
    expect(new URL(String(url)).origin).toBe(session.origin);
    const headers = new Headers(init?.headers);
    expect(headers.get('Authorization')).toBe('Bearer device-token');
    const pathname = new URL(String(url)).pathname;
    if (pathname.endsWith('/capabilities')) return Response.json({ schema: 1 });
    if (init?.method === 'DELETE') { asset = undefined; return new Response(null, { status: 204 }); }
    if (init?.method === 'POST' || init?.method === 'PUT') {
      const body = init.body as Blob;
      const checksum = createHash('sha256').update(Buffer.from(await body.arrayBuffer())).digest('hex');
      expect(headers.get('X-Asset-SHA256')).toBe(checksum);
      if (asset) expect(headers.get('If-Match')).toBe('"1"');
      asset = { kind: 'skill', workspaceId, assetId, title: 'Review', publisherId: 'actor', publisherName: 'Actor',
        revision: asset ? 2 : 1, bytes: body.size, sha256: checksum, publishedAt: 1, updatedAt: 2,
        sourceKey: asset?.sourceKey ?? headers.get('X-Asset-Source-Key')!, canDelete: true, canSync: true };
      return Response.json(asset, { status: init.method === 'POST' ? 201 : 200 });
    }
    if (pathname.endsWith('/' + assetId)) return Response.json(asset);
    return Response.json({ schema: 1, items: asset ? [asset] : [], nextCursor: null });
  });
  const app = express();
  app.use(express.json());
  createNdscTeamAssets({ dataRoot: join(root, 'data'), isLocal: () => true, fetch: remote,
    source: ndscPersonalAssetSource({
      roots: { skill: skillsRoot, plugin: root, design_system: root },
      binding: (kind, id) => getWorkspaceResourceByResourceId(database, kind, id),
      readMemberships: async () => [{
        workspaceId: sourceWorkspace, workspaceMemberId: currentMember, memberStatus: 'active', lifecycleState: 'active',
      }],
      async lookup(_kind, id, scope) {
        const skill = findSkillById(await listSkills(skillsRoot, { db: database, ...scope ?? { workspaceId: null } }), id);
        return skill ? { path: skill.dir, allowed: skill.source === 'user' && !skill.teamSynced } : null;
      },
    }),
    workspaces: { verify: async () => ({ session, workspace }), session: () => session },
  }).register(app);
  await mkdir(source, { recursive: true });
  await writeFile(join(source, 'SKILL.md'), '---\nname: personal\ndescription: Review a design.\n---\nCheck spacing.\n');
  const server = app.listen(0, '127.0.0.1');
  try {
    await once(server, 'listening');
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing test server');
    const base = `http://127.0.0.1:${address.port}/api/account/workspaces/${workspaceId}/team-assets`;
    function send(path: string, method: string, body?: object, headers: Record<string, string> = {}) {
      return fetch(base + path, { method, headers: { [NDSC_WORKSPACE_HEADER]: workspaceId,
        ...headers, ...(body ? { 'Content-Type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) });
    }
    expect((await send('/capabilities', 'GET', undefined, { [NDSC_WORKSPACE_HEADER]: randomUUID() })).status).toBe(403);
    expect(remote).not.toHaveBeenCalled();
    const requestId = randomUUID();
    expect((await send('', 'POST', { kind: 'skill', localId: 'bundled', confirm: true, requestId })).status).toBe(403);
    expect((await send('', 'POST', { kind: 'skill', localId: 'personal', confirm: true, requestId })).status).toBe(403);
    expect(remote.mock.calls.some(([, init]) => init?.method === 'POST')).toBe(false);
    currentMember = sourceMember;
    const published = await send('', 'POST', { kind: 'skill', localId: 'personal', confirm: true, requestId });
    expect(published.status).toBe(201);
    expect(await published.json()).not.toHaveProperty('sourceKey');
    expect(await (await send('/bindings?kind=skill', 'GET')).json()).toMatchObject({ items: [{ localId: 'personal', assetId, revision: 1 }] });
    const updated = await send('/' + assetId, 'PUT', { kind: 'skill', localId: 'personal', expectedRevision: 1 });
    expect(updated.status).toBe(200);
    expect(await updated.json()).toMatchObject({ assetId, revision: 2 });
    expect((await send('/' + assetId, 'DELETE', undefined, { 'If-Match': '"2"' })).status).toBe(204);
    expect(await (await send('/bindings?kind=skill', 'GET')).json()).toEqual({ items: [] });
  } finally {
    await new Promise<void>((done) => server.close(() => done()));
    closeDatabase();
    await rm(root, { recursive: true, force: true });
  }
});
