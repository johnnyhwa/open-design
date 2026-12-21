import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { captureNdscTeamSnapshot, ndscSnapshotStage } from '../../src/integrations/ndsc-team-projects/capture.js';

async function fixture() {
  const directory = await mkdtemp(join(tmpdir(), 'ndsc-snapshot-'));
  const sourceRoot = join(directory, 'source');
  const dataRoot = join(directory, 'data');
  await mkdir(join(sourceRoot, 'assets'), { recursive: true });
  await mkdir(join(sourceRoot, 'node_modules'));
  await writeFile(join(sourceRoot, 'index.html'), '<html>Draft</html>');
  await writeFile(join(sourceRoot, 'assets', 'style.css'), 'body { color: red; }');
  await writeFile(join(sourceRoot, '.env'), 'API_KEY=private');
  await writeFile(join(sourceRoot, 'node_modules', 'local.js'), 'skip');
  await symlink(join(sourceRoot, '.env'), join(sourceRoot, 'linked.txt'));
  const project = { id: randomUUID(), name: 'Draft', kind: 'prototype', entryFile: 'index.html', createdAt: 1, updatedAt: 2 };
  return { directory, sourceRoot, dataRoot, project };
}

it('captures only eligible blocks and sanitized, render-only history', async () => {
  const context = await fixture();
  try {
    const operationId = randomUUID();
    const preview = Buffer.from('frozen raster');
    const previewDigest = createHash('sha256').update(preview).digest('hex');
    const messages = [{
      id: randomUUID(), role: 'assistant' as const, content: 'Draft delivered', runStatus: 'failed' as const,
      runId: 'private-run-handle', createdAt: 8, startedAt: 8, endedAt: 10,
      attachments: [{ path: 'assets/style.css', name: 'style.css', kind: 'file' as const }],
      artifactRefs: [{ id: 'private-ref', label: 'index.html', kind: 'html' as const,
        displayPolicy: 'latest_with_static_preview' as const, snapshotState: 'ready' as const }],
      events: [
        { kind: 'tool_use' as const, id: 'private-tool-handle', name: 'read', input: { path: 'index.html', accessToken: 'hidden value' } },
        { kind: 'raw' as const, line: 'hidden diagnostics' },
        { kind: 'tool_result' as const, toolUseId: 'private-tool-handle', content: 'Visible output', isError: false },
      ],
    }];
    const manifest = await captureNdscTeamSnapshot({ ...context, operationId,
      readHistory: () => [{ id: randomUUIDForHistory, title: 'Original chat', messages }],
      frozenPreview: () => ({ sha256: previewDigest, bytes: preview.length, extension: 'png',
        body: async function* () { yield preview; } }),
    });
    expect(manifest.files.map(({ path }) => path)).toEqual(['assets/style.css', 'index.html', `ndsc-snapshot-history/${previewDigest}.png`]);
    const timeline = await readFile(ndscSnapshotStage(context.dataRoot, operationId, manifest.timeline.sha256), 'utf8');
    expect(timeline).toContain('Visible output');
    expect(timeline).toContain('"outcome":"failed"');
    expect(timeline).toContain('assets/style.css');
    expect(timeline).toContain(`"preview":{"path":"ndsc-snapshot-history/${previewDigest}.png"`);
    expect(timeline).not.toMatch(/private-run|private-tool|private-ref|hidden value|hidden diagnostics/);
    const index = manifest.files.find(({ path }) => path === 'index.html')!;
    await writeFile(join(context.sourceRoot, 'index.html'), '<html>New edit</html>');
    expect(await readFile(ndscSnapshotStage(context.dataRoot, operationId, index.sha256), 'utf8')).toBe('<html>Draft</html>');
  } finally { await rm(context.directory, { recursive: true, force: true }); }
});

const randomUUIDForHistory = randomUUID();

it('publishes a static cover rendered from the staged HTML and its dependencies', async () => {
  const context = await fixture();
  try {
    const operationId = randomUUID();
    const html = '<main id="app"></main><script src="./assets/app.js"></script>';
    await writeFile(join(context.sourceRoot, 'index.html'), html);
    await writeFile(join(context.sourceRoot, 'assets/app.js'), 'document.querySelector("#app").textContent = "Rendered";');
    const imagePath = join(context.directory, 'rendered.jpg');
    const image = Buffer.from([0xff, 0xd8, 0xff, 0xd9]);
    await writeFile(imagePath, image);
    const coverRenderer = vi.fn(async () => ({ ok: true as const, path: imagePath, bytes: image.length, mime: 'image/jpeg' as const }));
    const manifest = await captureNdscTeamSnapshot({ ...context, operationId, project: { ...context.project, entryFile: null },
      readHistory: () => [], coverRenderer });
    expect(coverRenderer).toHaveBeenCalledWith(expect.objectContaining({
      captureMode: 'first_viewport_thumbnail', format: 'image', imageFormat: 'jpeg', html: expect.stringContaining('"Rendered"'),
    }));
    const cover = manifest.files.find(({ path }) => path === manifest.project.coverFile);
    expect(cover).toMatchObject({ path: expect.stringMatching(/^ndsc-snapshot-history\/project-cover-[a-f0-9]{64}\.jpg$/u), bytes: image.length });
    expect(await readFile(ndscSnapshotStage(context.dataRoot, operationId, cover!.sha256))).toEqual(image);
    await expect(readFile(imagePath)).rejects.toMatchObject({ code: 'ENOENT' });
    expect(await readFile(join(context.sourceRoot, 'index.html'), 'utf8')).toBe(html);
  } finally { await rm(context.directory, { recursive: true, force: true }); }
});

it('still publishes the snapshot when desktop cover rendering fails', async () => {
  const context = await fixture();
  try {
    const manifest = await captureNdscTeamSnapshot({ ...context, operationId: randomUUID(), readHistory: () => [],
      coverRenderer: async () => { throw new Error('Desktop renderer unavailable'); } });
    expect(manifest.project.coverFile).toBeNull();
    expect(manifest.files.map(({ path }) => path)).toEqual(['assets/style.css', 'index.html']);
  } finally { await rm(context.directory, { recursive: true, force: true }); }
});

it('rejects a source edit that arrives before the staged manifest is confirmed', async () => {
  const context = await fixture();
  try {
    const operationId = randomUUID();
    let reads = 0;
    await expect(captureNdscTeamSnapshot({
      ...context, operationId, readHistory: async () => {
        if (++reads === 2) await writeFile(join(context.sourceRoot, 'index.html'), 'concurrent edit');
        return [];
      },
    })).rejects.toMatchObject({ code: 'SNAPSHOT_SOURCE_CHANGED' });
    await expect(readFile(ndscSnapshotStage(context.dataRoot, operationId, 'a'.repeat(64))))
      .rejects.toMatchObject({ code: 'ENOENT' });
  } finally { await rm(context.directory, { recursive: true, force: true }); }
});
