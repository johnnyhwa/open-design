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

test('isolated devices publish, download, sync and review the same NDSC project', async ({ page }, testInfo) => {
  test.skip(!webRoot, 'Set OD_E2E_NDSC_WEB_ROOT to a local ndsc-cli/web checkout with dependencies.');
  test.setTimeout(420_000);
  const fixtureRoot = join(e2eWorkspaceRoot(), '.tmp', 'e2e');
  await mkdir(fixtureRoot, { recursive: true });
  const root = await mkdtemp(join(fixtureRoot, 'ndsc-snapshot-acceptance-'));
  let platform: Awaited<ReturnType<typeof startNdscSnapshotPlatform>> | undefined;
  let writer: Awaited<ReturnType<typeof startSnapshotDevice>> | undefined;
  let reviewer: Awaited<ReturnType<typeof startSnapshotDevice>> | undefined;
  let secondAuthor: Awaited<ReturnType<typeof startSnapshotDevice>> | undefined;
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
      metadata: { kind: 'prototype' } }), 'create author project without cover metadata');
    await json(author(source + '/files', 'POST', { name: 'cover.css', content: 'h1 { color: rgb(12, 34, 56); }' }), 'write relative stylesheet');
    await json(author(source + '/files', 'POST', { name: 'index.html',
      content: '<link rel="stylesheet" href="cover.css"><h1>Snapshot A</h1><script>document.body.append("script ran")</script>' }), 'write first HTML');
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
    const opens: string[] = [];
    page.on('request', (request) => {
      if (new URL(request.url()).pathname === teamPath + '/open') opens.push(request.url());
    });
    await page.getByRole('radio', { name: 'Team projects' }).click({ timeout: 25_000 });
    const card = page.getByRole('listitem').filter({ hasText: title });
    await expect(card.getByTestId('ndsc-team-sync-status')).toContainText('Published');
    await card.getByRole('button', { name: 'More actions' }).click();
    await expect(card.getByRole('menuitem', { name: 'Download to this device' })).toHaveCount(0);
    await expect(card.getByRole('menuitem', { name: 'Rename' })).toBeDisabled();
    await page.keyboard.press('Escape');
    const frame = card.frameLocator('iframe.recent-projects__thumb-iframe');
    await expect(frame.getByText('Snapshot A', { exact: true })).toHaveCSS('color', 'rgb(12, 34, 56)');
    await expect(frame.getByText('script ran', { exact: true })).toHaveCount(0);
    expect(opens).toHaveLength(0);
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

    expect((await viewer(teamPath + '/download', 'POST')).status).toBe(403);
    secondAuthor = await startSnapshotDevice(root, 'second-author', origin, seed.author);
    const secondAuthorBase = secondAuthor.url.daemon();
    const otherDevice = (path: string, method = 'GET', body?: object) => call(secondAuthorBase, path, workspaceId, method, body);
    await json(call(secondAuthorBase, '/api/account/workspaces/current', undefined, 'PUT', { kind: 'ndsc', workspaceId }), 'select workspace on second author device');
    const authorPage = await page.context().newPage();
    await applyStandardMocks(authorPage);
    await routeSignedOutVelaStatus(authorPage);
    await authorPage.addInitScript(() => {
      localStorage.setItem('open-design:locale', 'en');
      localStorage.setItem('open-design:locale-source', 'manual');
    });
    await authorPage.goto(secondAuthor.url.web('/drafts'), { waitUntil: 'domcontentloaded' });
    const authorCard = authorPage.getByRole('listitem').filter({ hasText: title });
    await expect(authorCard.getByTestId('ndsc-team-sync-status')).toHaveCount(0);
    await authorPage.getByRole('radio', { name: 'Team projects' }).click();
    await authorCard.getByRole('button', { name: 'More actions' }).click();
    await expect(authorCard.getByRole('menuitem', { name: 'Rename' })).toBeDisabled();
    const [downloaded] = await Promise.all([
      authorPage.waitForResponse((response) => new URL(response.url()).pathname === teamPath + '/download', { timeout: 60_000 }),
      authorCard.getByRole('menuitem', { name: 'Download to this device' }).click(),
    ]);
    expect(await downloaded.json()).toMatchObject({ id: sourceId, snapshot: { versionId: second.versionId } });
    await expect(authorCard).toHaveAttribute('data-project-id', sourceId);
    await expect(authorCard.getByTestId('ndsc-team-sync-status')).toContainText('Synced');
    await authorCard.getByRole('button', { name: 'More actions' }).click();
    await expect(authorCard.getByRole('menuitem', { name: 'Rename' })).toBeEnabled();
    await expect(authorCard.getByRole('menuitem', { name: 'Delete' })).toBeEnabled();
    await expect(authorCard.getByRole('menu').getByTestId('ndsc-team-sync-status')).toHaveCount(0);
    await expect(authorCard.getByRole('menuitem', { name: 'Sync now' })).toBeEnabled();
    expect(await (await otherDevice(source + '/raw/index.html')).text()).toContain('Snapshot B');
    const messages = await json<unknown>(otherDevice(`${source}/conversations/${conversationId}/messages`), 'downloaded conversation');
    expect(JSON.stringify(messages)).toContain('Recorded across devices');
    await json(otherDevice(source + '/files', 'POST', { name: 'index.html', content: '<h1>Snapshot C</h1>' }), 'edit on second author device');
    await authorCard.getByRole('menuitem', { name: 'Sync now' }).click();
    await expect.poll(async () => (await catalog())[0]?.versionId, { timeout: 60_000 }).not.toBe(second.versionId);
    expect((await author(teamPath + '/sync', 'POST')).status).toBe(409);
    expect(await (await author(source + '/raw/index.html')).text()).toContain('Snapshot B');
    expect(await (await otherDevice(source + '/raw/index.html')).text()).toContain('Snapshot C');

    const latest = (await catalog())[0]!;
    expect((await author(source + '/files', 'POST', { name: 'stale.html', content: 'must not write' })).status).toBe(409);
    const oldDevicePage = await page.context().newPage();
    await applyStandardMocks(oldDevicePage);
    await routeSignedOutVelaStatus(oldDevicePage);
    await oldDevicePage.addInitScript(() => {
      localStorage.setItem('open-design:locale', 'en');
      localStorage.setItem('open-design:locale-source', 'manual');
    });
    await oldDevicePage.goto(writer.url.web('/drafts'), { waitUntil: 'domcontentloaded' });
    const oldCard = oldDevicePage.getByRole('listitem').filter({ hasText: title });
    await expect(oldCard.getByTestId('ndsc-team-sync-status')).toContainText('Local version is outdated', { timeout: 60_000 });
    await expect(oldCard.frameLocator('iframe.recent-projects__thumb-iframe').getByText('Snapshot C')).toBeVisible({ timeout: 30_000 });
    await oldCard.getByRole('button', { name: title }).click();
    await expect(oldDevicePage).toHaveURL(/\/projects\/ndsc-mirror-/, { timeout: 60_000 });
    await expect(oldDevicePage.getByText('Viewing the team version read-only.', { exact: false })).toBeVisible({ timeout: 30_000 });
    const [pulled] = await Promise.all([
      oldDevicePage.waitForResponse((response) => new URL(response.url()).pathname === teamPath + '/sync-local', { timeout: 60_000 }),
      oldDevicePage.getByRole('button', { name: 'Sync to this device' }).click(),
    ]);
    expect(await pulled.json()).toMatchObject({ id: sourceId, snapshot: { versionId: latest.versionId } });
    await expect(oldDevicePage).toHaveURL(new RegExp(`/projects/${sourceId}`));
    expect(await (await author(source + '/raw/index.html')).text()).toContain('Snapshot C');
    expect((await author(source + '/files', 'POST', { name: 'index.html', content: '<h1>Snapshot C</h1>' })).ok).toBe(true);
    await oldDevicePage.close();

    await authorCard.getByRole('menuitem', { name: 'Stop sharing with team' }).click();
    await authorPage.getByRole('alertdialog').getByRole('button', { name: 'Stop sharing with team' }).click();
    await expect(authorCard).toHaveCount(0);
    await authorPage.getByRole('radio', { name: 'Personal projects' }).click();
    await expect(authorCard).toHaveAttribute('data-project-id', sourceId);
    await authorPage.close();
    expect(await catalog()).toEqual([]);
    expect((await viewer(mirror + '/files')).status).toBe(404);
    expect((await fetch(legacyShare.url, { redirect: 'manual', signal: AbortSignal.timeout(25_000) })).status).toBe(200);
    const { receipt: restored } = await json<{ receipt: TeamProject }>(
      author(team(workspaceId), 'POST', { sourceProjectId: sourceId, confirm: true }), 'restore team snapshot',
    );
    expect(restored).toMatchObject({ teamProjectId: first.teamProjectId, generation: first.generation + 2 });
    await json(otherDevice(source, 'DELETE'), 'delete detached local copy on second author device');
    expect((await otherDevice(source + '/raw/index.html')).status).toBe(404);
    expect((await catalog())[0]?.versionId).toBe(restored.versionId);

    await writer.stopWeb();
    writerStopped = true;
    await expect(fetch(new URL('/api/health', writerBase), { signal: AbortSignal.timeout(5_000) })).rejects.toThrow();
    expect(await json(viewer(teamPath + '/open', 'POST'), 'viewer opens while author daemon is stopped'))
      .toMatchObject({ id: mirrorId, snapshot: { versionId: restored.versionId, readOnly: true } });
    expect(await (await viewer(mirror + '/raw/index.html')).text()).toContain('Snapshot C');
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
    await Promise.allSettled([reviewer?.stopWeb(), secondAuthor?.stopWeb(), writerStopped ? undefined : writer?.stopWeb(), platform?.stop()]);
    if (passed) await rm(root, { recursive: true, force: true });
    else {
      if (platform) await writeFile(join(root, 'ndsc-next.log'), platform.logs());
      await testInfo.attach('isolated-fixture-root', { body: root, contentType: 'text/plain' });
    }
  }
});
