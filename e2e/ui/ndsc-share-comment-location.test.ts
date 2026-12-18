import { randomUUID } from 'node:crypto';
import type { PreviewComment } from '@open-design/contracts';
import { AMR_PERSONAL_WORKSPACE_CONTEXT, mockAmrPersonalWorkspace } from '@/playwright/amr';
import { expect, test } from '@/playwright/suite';
import { T } from '@/timeouts';

for (const transport of ['url-load', 'srcdoc'] as const) {
  test(`[P1] synced NDSC share comment locates its element in the ${transport} preview`, async ({ page }) => {
    await mockAmrPersonalWorkspace(page);
    const projectId = randomUUID();
    const created = await page.request.post('/api/projects', { data: {
      id: projectId, name: 'NDSC share comment location', skillId: null, designSystemId: null,
      metadata: { kind: 'prototype', nameSource: 'user' },
    } });
    expect(created.ok(), await created.text()).toBeTruthy();
    const { conversationId } = await created.json();
    const filePath = 'index.html';
    const inlineAsset = transport === 'srcdoc' ? '<img src="/marker.svg" hidden>' : '';
    if (inlineAsset) {
      const marker = await page.request.post(`/api/projects/${projectId}/files`, { data: {
        name: 'marker.svg', content: '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
      } });
      expect(marker.ok(), await marker.text()).toBeTruthy();
    }
    const source = `<!doctype html><html><body>${inlineAsset}<main id="screen"><h2>Another heading</h2><div style="height:1600px"></div><h2 data-od-id="local-heading">Share comment target</h2></main></body></html>`;
    const added = await page.request.post(`/api/projects/${projectId}/files`, { data: { name: filePath, content: source,
      artifactManifest: { version: 1, kind: 'html', title: 'NDSC share comment location', entry: filePath, renderer: 'html', exports: ['html'] },
    } });
    expect(added.ok(), await added.text()).toBeTruthy();
    const commentId = randomUUID();
    const comment: PreviewComment = {
      id: commentId, projectId, conversationId, filePath, elementId: `ndsc-${commentId}`,
      selector: '#screen > h2:nth-of-type(2)', label: 'Comment', text: '', htmlHint: '',
      position: { x: 0, y: 0, width: 0, height: 0 },
      note: 'Review from the share link', authorKind: 'user', authorAppUserId: 'share-visitor',
      status: 'open', createdAt: Date.now(), updatedAt: Date.now(),
    };
    await page.route(`**/api/projects/${projectId}/workspace-scope`, route => route.fulfill({ json: { scope: {
      kind: 'personal', projectId, workspaceId: AMR_PERSONAL_WORKSPACE_CONTEXT.workspaceId,
      visibility: 'personal', context: AMR_PERSONAL_WORKSPACE_CONTEXT,
    } } }));
    await page.route(`**/api/projects/${projectId}/conversations/*/comments`, route => route.fulfill({ json: { comments: [comment] } }));

    await page.goto(`/projects/${projectId}/files/${filePath}`);
    const preview = page.getByTestId('artifact-preview-frame');
    await expect(preview).toHaveAttribute('data-od-render-mode', transport, { timeout: T.long });
    const heading = page.frameLocator('[data-testid="artifact-preview-frame"]').locator(comment.selector);
    await expect(heading).not.toBeInViewport();
    await page.getByTestId('comment-panel-toggle').click();
    await page.getByTestId('comment-side-item').filter({ hasText: comment.note }).click();
    await expect(preview).toHaveAttribute('data-od-render-mode', transport);
    await expect(heading).toBeInViewport();
    await expect(page.getByTestId(`comment-saved-marker-${comment.elementId}`)).toBeVisible();
    await expect(page.getByTestId('comment-active-pin')).toBeVisible();
  });
}
