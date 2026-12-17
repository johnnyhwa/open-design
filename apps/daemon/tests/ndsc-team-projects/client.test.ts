import { createHash, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { NdscSnapshotIntent } from '@open-design/contracts';
import { expect, it } from 'vitest';
import { createNdscSnapshotClient } from '../../src/integrations/ndsc-team-projects/client.js';

const workspaceId = randomUUID();
const sourceProjectId = randomUUID();
const teamProjectId = randomUUID();
const block = Buffer.from('{"schema":1,"conversations":[]}');
const descriptor = { sha256: createHash('sha256').update(block).digest('hex'), bytes: block.length };
const intent: NdscSnapshotIntent = { operationId: randomUUID(), sourceProjectId, expectedGeneration: 0, expectedVersionId: null, mode: 'move',
  manifest: { schema: 1, files: [], timeline: descriptor, project: { name: 'Snapshot', kind: null, entryFile: null, coverFile: null, createdAt: 1, updatedAt: 1 } } };

it('streams a staged block with the exact device scope, operation ID and digest', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ndsc-snapshot-client-'));
  const file = join(directory, 'staged');
  await writeFile(file, block);
  const requests: { url: string; method: string; auth: string; body: Buffer }[] = [];
  const receipt = { teamProjectId, versionId: randomUUID(), generation: 1, publishedAt: 20 };
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      requests.push({ url: request.url ?? '', method: request.method ?? '', auth: request.headers.authorization ?? '',
        body: Buffer.concat(chunks) });
      if (request.method === 'PUT') { response.writeHead(204).end(); return; }
      response.setHeader('Content-Type', 'application/json');
      response.end(JSON.stringify(request.url?.endsWith('/commit') ? receipt : { teamProjectId, missing: [descriptor], receipt: null }));
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('missing address');
    const session = { origin: `http://127.0.0.1:${address.port}`, actorId: 'author', token: 'fixture' };
    const client = createNdscSnapshotClient();
    const started = await client.begin(session, workspaceId, intent);
    expect(started.missing).toEqual([descriptor]);
    await client.upload(session, workspaceId, intent.operationId, started.missing[0]!, file);
    expect(await client.commit(session, workspaceId, intent.operationId)).toEqual(receipt);
    const base = `/api/app-authorization/open-design/workspaces/${workspaceId}/team-projects/uploads`;
    expect(requests.map(({ method, url, auth }) => [method, url, auth])).toEqual([
      ['POST', base, 'Bearer fixture'],
      ['PUT', `${base}/${intent.operationId}/blobs/${descriptor.sha256}`, 'Bearer fixture'],
      ['POST', `${base}/${intent.operationId}/commit`, 'Bearer fixture'],
    ]);
    expect(JSON.parse(requests[0]!.body.toString())).toEqual(intent);
    expect(requests[1]!.body).toEqual(block);
  } finally {
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await rm(directory, { recursive: true, force: true });
  }
});

it('rejects a response trying to request a block outside the confirmed manifest', async () => {
  const client = createNdscSnapshotClient(async () => Response.json({
    teamProjectId, receipt: null, missing: [{ ...descriptor, sha256: 'e'.repeat(64) }],
  }));
  await expect(client.begin({ origin: 'https://ndsc.example.test', actorId: 'author', token: 'fixture' }, workspaceId, intent))
    .rejects.toMatchObject({ code: 'SNAPSHOT_INVALID_RESPONSE' });
});
