import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { NdscAssetKind, NdscTeamAsset } from '@open-design/contracts';
import { packNdscTeamAsset } from '../../src/integrations/ndsc-team-assets/archive.js';
import { NdscTeamAssetError } from '../../src/integrations/ndsc-team-assets/errors.js';
import { createNdscTeamAssetResolver } from '../../src/integrations/ndsc-team-assets/resolve.js';

it('materializes all three types without installation, pins versions and fails closed when access is revoked', async () => {
  const root = await mkdtemp(join(tmpdir(), 'od-team-assets-test-'));
  try {
    const workspaceId = randomUUID();
    const projectId = randomUUID();
    const session = { actorId: 'publisher', token: 'dev-token', origin: 'https://ndsc.example.test' };
    const workspace = { id: workspaceId, name: 'Team', role: 'member' as const };
    const archives = new Map<string, { asset: NdscTeamAsset; bytes: Buffer }>();
    let allowed = true;
    async function publish(kind: NdscAssetKind, files: Record<string, string>, assetId = randomUUID(), revision = 1) {
      const source = join(root, randomUUID());
      await mkdir(source);
      await Promise.all(Object.entries(files).map(([name, value]) => writeFile(join(source, name), value)));
      const staged = await packNdscTeamAsset(join(root, 'packs'), source, kind);
      const bytes = await readFile(staged.filename);
      await staged.dispose();
      const asset: NdscTeamAsset = { kind, workspaceId, assetId, title: kind, publisherId: 'publisher', publisherName: 'Publisher',
        revision, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
        canSync: true, canDelete: true, publishedAt: 1, updatedAt: revision };
      archives.set(assetId, { asset, bytes });
      return { kind, workspaceId, assetId };
    }
    const skill = await publish('skill', { 'SKILL.md': '---\nname: audit\ndescription: Audit\n---\nFirst version\n' });
    const design = await publish('design_system', { 'DESIGN.md': '# Brand', 'colors_and_type.css': ':root { --accent: red; }' });
    const plugin = await publish('plugin', { 'open-design.json': JSON.stringify({ specVersion: '1.0.0', name: 'audit-suite',
      version: '1.0.0', title: 'Audit suite', description: 'Review a design.', od: { kind: 'skill', mode: 'utility' } }),
    'SKILL.md': '---\nname: audit-suite\ndescription: Audit suite\n---\nReview the design.\n' });
    const remote = vi.fn(async (_session, _workspaceId, target = '') => {
      const item = archives.get(target.split('/')[1]!)!;
      return new Response(Uint8Array.from(item.bytes), { headers: {
        ETag: '"' + item.asset.revision + '"', 'X-Asset-SHA256': item.asset.sha256,
      } });
    });
    const resolve = createNdscTeamAssetResolver({
      dataRoot: root, workspaces: { verify: async () => ({ session, workspace }), session: () => session },
      binding: (id) => id === projectId ? { origin: session.origin, workspaceId, creatorId: session.actorId } : null,
      assets: { detail: async (_session, _workspaceId, assetId) => {
        if (!allowed) throw new NdscTeamAssetError(403, 'Access revoked');
        return archives.get(assetId)!.asset;
      }, remote },
    });
    const first = await resolve([skill, design, plugin], projectId, workspaceId);
    expect(first.skills[0]?.body).toContain('First version');
    expect(first.designSystem).toMatchObject({ body: '# Brand', tokens: ':root { --accent: red; }' });
    expect(first.plugin).toMatchObject({ trust: 'restricted', capabilitiesGranted: ['prompt:inject'] });
    const newSkill = await publish('skill', { 'SKILL.md': '---\nname: audit\ndescription: Audit\n---\nSecond version\n' }, skill.assetId, 2);
    expect((await resolve([newSkill], projectId, workspaceId)).skills[0]?.body).toContain('Second version');
    expect(first.skills[0]?.body).toContain('First version');
    await resolve([newSkill], projectId, workspaceId);
    expect(remote).toHaveBeenCalledTimes(4);
    allowed = false;
    await expect(resolve([newSkill], projectId, workspaceId)).rejects.toMatchObject({ status: 403 });
    expect(remote).toHaveBeenCalledTimes(4);
  } finally { await rm(root, { recursive: true, force: true }); }
});
