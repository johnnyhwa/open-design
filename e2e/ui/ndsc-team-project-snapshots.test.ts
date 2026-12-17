import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { NDSC_WORKSPACE_HEADER } from '@open-design/contracts';
import { clusterTest as test, expect } from '@/playwright/suite';
import { applyStandardMocks, routeSignedOutVelaStatus } from '@/playwright/mock-factory';
import { startNdscSnapshotPlatform, startSnapshotDevice } from '@/playwright/ndsc-team-project-fixture';
import { e2eWorkspaceRoot } from '@/tools-dev/runtime';

const webRoot = process.env.OD_E2E_NDSC_WEB_ROOT;
type TeamProject = { teamProjectId: string; versionId: string; generation: number; sourceProjectId?: string };

function call(base: string, path: string, workspaceId?: string, method = 'GET', body?: object) {
  return fetch(new URL(path, base), { method, signal: AbortSignal.timeout(30_000), headers: {
    ...(workspaceId ? { [NDSC_WORKSPACE_HEADER]: workspaceId } : {}),
    ...(body ? { 'Content-Type': 'application/json' } : {}),
  }, ...(body ? { body: JSON.stringify(body) } : {}) });
}
async function json<Result>(response: Promise<Response>, operation: string): Promise<Result> {
  const { value, body } = await response.then(async (value) => ({ value, body: await value.text() })).catch((error: unknown) => {
    throw new Error(operation + ': request failed', { cause: error });
  });
  expect(value.ok, operation + ': ' + body.slice(0, 600)).toBe(true);
  return (body ? JSON.parse(body) : undefined) as Result;
}
const projectPath = (id: string) => '/api/projects/' + id;
const team = (workspaceId: string) => '/api/account/workspaces/' + workspaceId + '/team-projects';

test('two isolated devices publish, pin and review the same NDSC snapshot', async ({ page }, testInfo) => {
  test.skip(!webRoot, 'Set OD_E2E_NDSC_WEB_ROOT to a local ndsc-cli/web checkout with dependencies.');
  test.setTimeout(300_000);
  const fixtureRoot = join(e2eWorkspaceRoot(), '.tmp', 'e2e');
  await mkdir(fixtureRoot, { recursive: true });
  const root = await mkdtemp(join(fixtureRoot, 'ndsc-snapshot-acceptance-'));
  let platform: Awaited<ReturnType<typeof startNdscSnapshotPlatform>> | undefined;
  let writer: Awaited<ReturnType<typeof startSnapshotDevice>> | undefined;
  let reviewer: Awaited<ReturnType<typeof startSnapshotDevice>> | undefined;
  let writerStopped = false;
  let passed = false;
  try {
    platform = await startNdscSnapshotPlatform(root, webRoot!);
    const { origin, seed } = platform;
    writer = await startSnapshotDevice(root, 'author', origin, seed.author);
    reviewer = await startSnapshotDevice(root, 'reviewer', origin, seed.viewer);
    const writerBase = writer.url.daemon();
    const reviewerBase = reviewer.url.daemon();
    const { workspaceId, otherWorkspaceId, legacyProjectId } = seed;
    const author = (path: string, method = 'GET', body?: object) => call(writerBase, path, workspaceId, method, body);
    const viewer = (path: string, method = 'GET', body?: object) => call(reviewerBase, path, workspaceId, method, body);
    const catalog = async () => (await json<{ projects: TeamProject[] }>(viewer(team(workspaceId)), 'viewer team catalog')).projects;
    for (const base of [writerBase, reviewerBase]) {
      await json(call(base, '/api/account/workspaces/current', undefined, 'PUT', { kind: 'ndsc', workspaceId }), 'select fixture workspace');
    }

    const sourceId = randomUUID();
    const conversationId = randomUUID();
    const source = projectPath(sourceId);
    const title = 'Two-device index';
    await json(author('/api/projects', 'POST', { id: sourceId, conversationId, name: title,
      metadata: { kind: 'prototype', entryFile: 'index.html' } }), 'create author project');
    await json(author(source + '/files', 'POST', { name: 'index.html', content: '<h1>Snapshot A</h1>' }), 'write first HTML');
    const messageId = randomUUID();
    await json(author(`${source}/conversations/${conversationId}/messages/${messageId}`, 'PUT', {
      id: messageId, role: 'assistant', content: 'Recorded across devices', agentName: 'Test Agent', runStatus: 'failed',
      createdAt: Date.now(), endedAt: Date.now(), events: [{ kind: 'thinking', text: 'Recorded execution step' }],
    }), 'seed real local conversation');

    const legacy = projectPath(legacyProjectId);
    await json(author('/api/projects', 'POST', { id: legacyProjectId, name: 'Legacy draft' }), 'seed ordinary project with old visibility');
    await json(author(legacy + '/files', 'POST', { name: 'index.html', content: '<h1>Legacy artifact</h1>' }), 'write legacy artifact');
    expect(await catalog()).toEqual([]);
    const legacyShare = await json<{ url: string }>(author(legacy + '/files/index.html/publish-public', 'POST'), 'publish only the legacy file');
    expect((await fetch(legacyShare.url, { redirect: 'manual', signal: AbortSignal.timeout(25_000) })).status).toBe(200);
    expect((await author(legacy + '/ndsc-share-visibility', 'PUT', { visibility: 'team' })).status).toBe(409);
    expect(await catalog()).toEqual([]);

    expect((await author(team(workspaceId), 'POST', { sourceProjectId: sourceId })).status).toBe(400);
    const { receipt: first } = await json<{ receipt: TeamProject }>(
      author(team(workspaceId), 'POST', { sourceProjectId: sourceId, confirm: true }), 'publish first full snapshot',
    );
    const teamPath = team(workspaceId) + '/' + first.teamProjectId;
    const viewerCatalog = await catalog();
    expect(viewerCatalog).toEqual([expect.objectContaining({ teamProjectId: first.teamProjectId, versionId: first.versionId })]);
    expect(viewerCatalog[0]).not.toHaveProperty('sourceProjectId');
    expect(await json<{ projects: unknown[] }>(call(reviewerBase, team(otherWorkspaceId), otherWorkspaceId), 'empty other workspace'))
      .toMatchObject({ projects: [] });
    expect((await call(reviewerBase, team(otherWorkspaceId) + '/' + first.teamProjectId + '/open', otherWorkspaceId, 'POST')).status).toBe(404);
    expect(await json(author(teamPath + '/open', 'POST'), 'owner opens local project'))
      .toMatchObject({ id: sourceId, snapshot: { readOnly: false } });

    await applyStandardMocks(page);
    await routeSignedOutVelaStatus(page);
    await page.addInitScript(() => {
      localStorage.setItem('open-design:locale', 'en');
      localStorage.setItem('open-design:locale-source', 'manual');
    });
    await page.goto(reviewer.url.web('/drafts'), { waitUntil: 'domcontentloaded' });
    await page.getByRole('radio', { name: 'Team projects' }).click({ timeout: 25_000 });
    await page.getByText(title, { exact: true }).click();
    await expect(page).toHaveURL(/\/projects\/ndsc-mirror-/);
    await expect(page.getByText('Recorded across devices', { exact: true })).toBeVisible();
    await expect(page.getByText(/shared project.*Test Author|Test Author.*shared project/i).first()).toBeVisible();
    const mirrorId = new URL(page.url()).pathname.split('/')[2]!;
    const mirror = projectPath(mirrorId);
    const original = await viewer(mirror + '/raw/index.html');
    expect(await original.text()).toContain('Snapshot A');
    expect((await viewer(mirror + '/files', 'POST', { name: 'untrusted.html', content: '<h1>Write</h1>' })).status).toBe(403);

    await json(author(source + '/files', 'POST', { name: 'index.html', content: '<h1>Snapshot B</h1>' }), 'save new HTML without a manual sync');
    await expect.poll(async () => (await catalog())[0]?.versionId, { timeout: 20_000 }).not.toBe(first.versionId);
    const second = (await catalog())[0]!;
    expect(await (await viewer(mirror + '/raw/index.html')).text()).toContain('Snapshot A');
    await page.bringToFront();
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await page.getByRole('button', { name: 'Refresh version' }).click();
    await expect.poll(async () => {
      const state = await viewer(mirror + '/snapshot-state');
      if (state.status === 409) { await state.body?.cancel(); return null; }
      return (await json<{ versionId: string }>(Promise.resolve(state), 'current mirror')).versionId;
    }).toBe(second.versionId);

    await json(author(teamPath + '/unshare', 'POST'), 'unshare team snapshot');
    expect(await catalog()).toEqual([]);
    expect((await viewer(mirror + '/files')).status).toBe(404);
    expect((await fetch(legacyShare.url, { redirect: 'manual', signal: AbortSignal.timeout(25_000) })).status).toBe(200);
    const { receipt: restored } = await json<{ receipt: TeamProject }>(
      author(team(workspaceId), 'POST', { sourceProjectId: sourceId, confirm: true }), 'restore team snapshot',
    );
    expect(restored).toMatchObject({ teamProjectId: first.teamProjectId, generation: first.generation + 2 });

    await writer.stopWeb();
    writerStopped = true;
    await expect(fetch(new URL('/api/health', writerBase), { signal: AbortSignal.timeout(5_000) })).rejects.toThrow();
    expect(await json(viewer(teamPath + '/open', 'POST'), 'viewer opens while author daemon is stopped'))
      .toMatchObject({ id: mirrorId, snapshot: { versionId: restored.versionId, readOnly: true } });
    expect(await (await viewer(mirror + '/raw/index.html')).text()).toContain('Snapshot B');
    const comments = `${mirror}/conversations/${conversationId}/comments`;
    expect(await json(viewer(comments, 'POST', { note: 'Review while the author is offline',
      target: { filePath: 'index.html', selector: 'h1' } }), 'viewer comments while author is offline'))
      .toMatchObject({ comment: { note: 'Review while the author is offline', authorDisplayName: 'Test Reviewer' } });
    const { url: preview } = await json<{ url: string }>(viewer(mirror + '/preview-url?file=index.html'), 'mint reviewed preview');
    expect((await fetch(new URL(preview, reviewerBase), { headers: { origin: 'null' } })).status).toBe(200);
    const memberRoute = `${origin}/api/opendesign/workspaces/${workspaceId}/members/${seed.viewer.id}`;
    await json(fetch(memberRoute, { method: 'DELETE', headers: { origin, cookie: seed.author.cookie } }), 'remove viewer membership');
    expect((await viewer(mirror + '/files')).status).toBe(404);
    expect((await fetch(new URL(preview, reviewerBase), { headers: { origin: 'null' } })).ok).toBe(false);
    await json(fetch(`${origin}/api/opendesign/workspaces/${workspaceId}`, {
      method: 'DELETE', headers: { origin, cookie: seed.author.cookie },
    }), 'archive fixture workspace');
    expect((await fetch(legacyShare.url, { redirect: 'manual', signal: AbortSignal.timeout(25_000) })).status).toBe(404);
    passed = true;
  } finally {
    await Promise.allSettled([reviewer?.stopWeb(), writerStopped ? undefined : writer?.stopWeb(), platform?.stop()]);
    if (passed) await rm(root, { recursive: true, force: true });
    else {
      if (platform) await writeFile(join(root, 'ndsc-next.log'), platform.logs());
      await testInfo.attach('isolated-fixture-root', { body: root, contentType: 'text/plain' });
    }
  }
});
