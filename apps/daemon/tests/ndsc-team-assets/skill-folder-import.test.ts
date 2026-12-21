import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { startServer } from '../../src/server.js';
import { packNdscTeamAsset } from '../../src/integrations/ndsc-team-assets/archive.js';
import { createNdscTeamAssetResolver } from '../../src/integrations/ndsc-team-assets/resolve.js';

type RunningServer = { url: string; shutdown(): Promise<void> };
let server: RunningServer;

beforeAll(async () => {
  server = await startServer({ port: 0, returnServer: true }) as RunningServer;
});
afterAll(async () => { await server?.shutdown(); });

function upload(files: Record<string, string | Uint8Array<ArrayBuffer>>, headers: Record<string, string> = {}) {
  const form = new FormData();
  for (const [path, content] of Object.entries(files)) {
    form.append('paths', path);
    form.append('files', new Blob([content]), path.split('/').at(-1));
  }
  return fetch(server.url + '/api/skills/install', { method: 'POST', body: form, headers });
}

function manifest(id: string) {
  return `---\nname: ${id}\ndescription: Folder import fixture\nmetadata:\n  version: '0.1'\n---\n\n# Review with the template\n`;
}

it('preserves the manifest, nested resources and binary bytes through team download', async () => {
  const id = 'folder-round-trip';
  const files = {
    'SKILL.md': manifest(id),
    'references/template.html': '<main>Template</main>',
    'assets/图标.bin': Uint8Array.from([0, 17, 128, 255]),
    'offline-sdk/dist/index.cjs': 'Fixture only; not executed.',
  };
  const response = await upload(files);
  expect(response.status, await response.clone().text()).toBe(200);
  expect(await response.json()).toMatchObject({ skill: { id } });
  const dataRoot = process.env.OD_DATA_DIR!;
  const source = join(dataRoot, 'skills', id);
  const workspaceId = randomUUID();
  const assetId = randomUUID();
  const projectId = randomUUID();
  const session = { origin: 'https://ndsc.example.test', actorId: 'actor', token: 'test-token' };
  const packed = await packNdscTeamAsset(join(dataRoot, 'test-packs'), source, 'skill');
  try {
    const bytes = await readFile(packed.filename);
    const resolve = createNdscTeamAssetResolver({
      dataRoot,
      workspaces: { verify: async () => ({ session, workspace: { id: workspaceId, name: 'Team', role: 'member' } }),
        session: () => session },
      binding: () => ({ origin: session.origin, workspaceId, creatorId: session.actorId }),
      assets: {
        detail: async () => ({
          kind: 'skill', workspaceId, assetId, title: id, publisherId: session.actorId,
          publisherName: 'Actor', revision: 1, bytes: packed.bytes, sha256: packed.sha256,
          canSync: true, canDelete: true, publishedAt: 1, updatedAt: 1,
        }),
        remote: async () => new Response(Uint8Array.from(bytes), { headers: { 'X-Asset-SHA256': packed.sha256 } }),
      },
    });
    const result = await resolve([{ kind: 'skill', workspaceId, assetId }], projectId, workspaceId);
    for (const [path, content] of Object.entries(files)) {
      expect(await readFile(join(source, path))).toEqual(Buffer.from(content));
      expect(await readFile(join(result.skills[0]!.directory, path))).toEqual(Buffer.from(content));
    }
  } finally { await packed.dispose(); }
});

it.each(['../outside', 'assets/CON.txt', 'assets/nested\\outside', 'skill.md'])(
  'rejects unsafe or conflicting path %s without installing the skill',
  async (path) => {
    const id = 'unsafe-' + randomUUID();
    const response = await upload({ 'SKILL.md': manifest(id), [path]: 'invalid' });
    expect(response.status).toBe(400);
    await expect(readFile(join(process.env.OD_DATA_DIR!, 'skills', id, 'SKILL.md')))
      .rejects.toMatchObject({ code: 'ENOENT' });
  },
);

it('does not overwrite an existing skill', async () => {
  const id = 'folder-import-conflict';
  expect((await upload({ 'SKILL.md': manifest(id), 'references/template.html': 'original' })).status).toBe(200);
  expect((await upload({ 'SKILL.md': manifest(id), 'references/template.html': 'replacement' })).status).toBe(409);
  expect(await readFile(join(process.env.OD_DATA_DIR!, 'skills', id, 'references', 'template.html'), 'utf8'))
    .toBe('original');
});

it('rejects requests with incomplete workspace authority', async () => {
  const response = await upload({ 'SKILL.md': manifest('scope-test') }, { 'X-OD-Workspace-Id': 'partial' });
  expect(response.status).toBe(400);
  await expect(readFile(join(process.env.OD_DATA_DIR!, 'skills', 'scope-test', 'SKILL.md')))
    .rejects.toMatchObject({ code: 'ENOENT' });
});
