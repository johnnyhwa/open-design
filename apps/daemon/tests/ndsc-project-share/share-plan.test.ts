import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { buildSharePlan } from '../../src/routes/collab-sync.js';

const inlineSvg = "data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg'%3E%3Crect filter='url(%23grain)'/%3E%3C/svg%3E";

it('keeps quoted CSS data URLs with nested SVG parentheses out of the missing file list', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ndsc-share-css-'));
  try {
    await writeFile(join(directory, 'index.html'), `<link rel="stylesheet" href="style.css">
      <style>.grain { background: url("${inlineSvg}"); }</style>`);
    await writeFile(join(directory, 'style.css'), `.grain { background: url("${inlineSvg}"); }`);
    const result = await buildSharePlan(directory, 'index.html', null);
    expect(result.summary.exclusions).toEqual([]);
    expect(result.summary.fileCount).toBe(2);
    expect(String(result.files.find((file) => file.file === 'index.html')?.data)).toContain(inlineSvg);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

it('still reports the complete path of a missing local asset with parentheses', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'ndsc-share-css-missing-'));
  try {
    await writeFile(join(directory, 'index.html'), "<style>.logo { background: url('logo(2).svg'); }</style>");
    const result = await buildSharePlan(directory, 'index.html', null);
    expect(result.summary.exclusions).toEqual([{ path: 'logo(2).svg', reason: 'missing' }]);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
