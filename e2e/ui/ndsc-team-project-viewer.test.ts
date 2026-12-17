import { expect, test } from '@/playwright/suite';
import { applyStandardMocks, routeSignedOutVelaStatus } from '@/playwright/mock-factory';
import { ensureRailOpen } from '@/playwright/rail';

const workspaceId = '36cad3e9-440f-47af-bc57-14c866ee73a4';
const teamProjectId = '36cad3e9-440f-47af-bc57-14c866ee73a5';
const mirrorId = 'ndsc-mirror-36cad3e9-440f-47af-bc57-14c866ee73a6';
const conversationId = '36cad3e9-440f-47af-bc57-14c866ee73a7';
const firstVersion = '36cad3e9-440f-47af-bc57-14c866ee73a8';
const secondVersion = '36cad3e9-440f-47af-bc57-14c866ee73a9';

test('NDSC team cards open a readonly Workbench and refresh only when requested', async ({ page }) => {
  await applyStandardMocks(page);
  await routeSignedOutVelaStatus(page);
  await page.addInitScript(() => {
    localStorage.setItem('open-design:locale', 'en');
    localStorage.setItem('open-design:locale-source', 'manual');
  });
  await page.route('**/api/account/status', (route) => route.fulfill({ json: {
    state: 'signed-in', profile: { id: 'reviewer', displayName: 'Reviewer', avatarUrl: null, expiresAt: Date.now() + 15 * 60_000 },
  } }));
  await page.route('**/api/account/workspaces', (route) => route.fulfill({ json: { items: [{ id: workspaceId, name: 'NDSC Team', role: 'member' }] } }));
  await page.route('**/api/account/workspaces/current', (route) => route.fulfill({ json: { kind: 'ndsc', workspaceId } }));
  await page.route(`**/api/account/workspaces/${workspaceId}/projects`, (route) => route.fulfill({ json: { projects: [] } }));

  const project = { id: mirrorId, name: 'Published prototype', skillId: null, designSystemId: null,
    workspaceId: null, createdAt: 1, updatedAt: 2, metadata: { kind: 'prototype' } };
  const descriptor = { name: project.name, kind: 'prototype', entryFile: null, coverFile: null, createdAt: 1, updatedAt: 2 };
  await page.route(`**/api/account/workspaces/${workspaceId}/team-projects`, (route) => route.fulfill({ json: {
    schema: 1, projects: [{ teamProjectId, publisherId: 'owner', publisherName: 'Snapshot Author',
      generation: 1, versionId: firstVersion, publishedAt: 3, project: descriptor }],
  } }));
  let opens = 0;
  let denied = false;
  await page.route(`**/api/account/workspaces/${workspaceId}/team-projects/${teamProjectId}/open`, (route) => {
    opens++;
    return route.fulfill({ json: { id: mirrorId, snapshot: { workspaceId, teamProjectId, readOnly: true } } });
  });
  await page.route('**/api/projects/' + mirrorId + '**', async (route) => {
    const path = new URL(route.request().url()).pathname.slice(('/api/projects/' + mirrorId).length);
    if (denied) { await route.fulfill({ status: 403, json: {} }); return; }
    const current = opens === 1 ? firstVersion : secondVersion;
    const snapshot = { id: mirrorId, workspaceId, teamProjectId, versionId: current, latestVersionId: secondVersion,
      readOnly: true, publisherId: 'owner', publisherName: 'Snapshot Author', generation: 1 };
    if (path === '') await route.fulfill({ json: { project, ndscSnapshot: snapshot } });
    else if (path === '/files') await route.fulfill({ json: { files: [] } });
    else if (path === '/folders') await route.fulfill({ json: { folders: [] } });
    else if (path === '/tabs') await route.fulfill({ json: { tabs: [], active: null } });
    else if (path === '/workspace-scope') await route.fulfill({ json: {
      scope: { kind: 'unbound', projectId: mirrorId, workspaceId: null, context: null }, ndscSnapshot: snapshot,
    } });
    else if (path === '/conversations') await route.fulfill({ json: {
      conversations: [{ id: conversationId, projectId: mirrorId, title: 'Historical conversation', createdAt: 1, updatedAt: 2 }],
    } });
    else if (path === `/conversations/${conversationId}/messages`) await route.fulfill({ json: {
      messages: [{ id: 'history', role: 'assistant', content: opens === 1 ? 'Pinned snapshot history' : 'Updated snapshot history',
        runStatus: 'succeeded', createdAt: 2, startedAt: 1, endedAt: 2, events: [] }],
    } });
    else if (path.includes('/comments')) await route.fulfill({ json: { comments: [] } });
    else if (path === '/events') await route.fulfill({ contentType: 'text/event-stream', body: ': snapshot\n\n' });
    else await route.fulfill({ status: 403, json: {} });
  });

  await page.goto('/drafts', { waitUntil: 'domcontentloaded' });
  await ensureRailOpen(page);
  await page.getByRole('radio', { name: 'Team projects' }).click();
  await page.getByText(project.name, { exact: true }).click();
  await expect(page).toHaveURL(new RegExp('/projects/' + mirrorId));
  await expect(page.getByText('Pinned snapshot history', { exact: true })).toBeVisible();
  await expect(page.getByText(/shared project.*Snapshot Author|Snapshot Author.*shared project/i).first()).toBeVisible();
  expect(opens).toBe(1);
  await page.getByRole('button', { name: 'Refresh version' }).click();
  await expect(page.getByText('Updated snapshot history', { exact: true })).toBeVisible();
  expect(opens).toBe(2);
  denied = true;
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(page.getByText('Updated snapshot history', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Back to projects' })).toBeVisible();
});
