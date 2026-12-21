import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { NdscTeamAsset } from '@open-design/contracts';
import { packNdscTeamAsset } from '../../src/integrations/ndsc-team-assets/archive.js';
import { createNdscTeamAssetResolver } from '../../src/integrations/ndsc-team-assets/resolve.js';

it.each([
  { name: 'accepts matching content without an ETag', etag: null, digest: true, corrupt: false, status: null },
  { name: 'rejects a different explicit revision', etag: '"2"', digest: true, corrupt: false, status: 409 },
  { name: 'rejects a missing digest header without an ETag', etag: null, digest: false, corrupt: false, status: 409 },
  { name: 'rejects altered content without an ETag', etag: null, digest: true, corrupt: true, status: 422 },
])('$name', async ({ etag, digest, corrupt, status }) => {
  const root = await mkdtemp(join(tmpdir(), 'od-team-assets-integrity-'));
  try {
    const source = join(root, 'skill');
    await mkdir(source);
    await writeFile(join(source, 'SKILL.md'), '---\nname: example\ndescription: Example skill\n---\nExample body\n');
    const archive = await packNdscTeamAsset(join(root, 'packs'), source, 'skill');
    const bytes = await readFile(archive.filename);
    const workspaceId = randomUUID();
    const projectId = randomUUID();
    const assetId = randomUUID();
    const session = { origin: 'https://ndsc.example.test', actorId: 'publisher', token: 'test-token' };
    const asset: NdscTeamAsset = {
      kind: 'skill', workspaceId, assetId, title: 'Example skill', publisherId: session.actorId, publisherName: 'Publisher',
      revision: 1, bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'),
      canSync: true, canDelete: true, publishedAt: 1, updatedAt: 1,
    };
    const headers = new Headers();
    if (etag !== null) headers.set('etag', etag);
    if (digest) headers.set('x-asset-sha256', asset.sha256);
    const content = corrupt ? new Uint8Array(bytes.length) : Uint8Array.from(bytes);
    const resolve = createNdscTeamAssetResolver({
      dataRoot: root,
      workspaces: { verify: async () => ({ session, workspace: { id: workspaceId, name: 'Team', role: 'member' } }),
        session: () => session },
      binding: () => ({ origin: session.origin, workspaceId, creatorId: session.actorId }),
      assets: { detail: async () => asset, remote: async () => new Response(content, { headers }) },
    });
    const result = resolve([{ assetId, workspaceId, kind: 'skill' }], projectId, workspaceId);
    if (status === null) {
      await expect(result).resolves.toMatchObject({ skills: [{ body: expect.stringContaining('Example body') }] });
    } else {
      await expect(result).rejects.toMatchObject({ status });
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
