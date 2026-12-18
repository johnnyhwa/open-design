import { expect, test } from '@/playwright/suite';
import { applyStandardMocks } from '@/playwright/mock-factory';
import { ensureRailOpen } from '@/playwright/rail';
import { AMR_PERSONAL_WORKSPACE_ITEM, mockAmrPersonalWorkspace } from '@/playwright/amr';

const id = '11111111-1111-4111-8111-111111111111';
const endpoint = '/api/ndsc/prototype-templates';
const prompt = 'Build a sales dashboard.\nKeep the date filter.';
const template = {
  id, name: 'Sales dashboard', tags: [{ id: 'dashboard', name: 'Dashboard' }],
  detailUrl: 'https://ndsc.example.test/templates/' + id, coverUrl: null, hasOriginalPrompt: true,
};

test('[P2] prototype templates protect a home draft and prefill without starting a run', async ({ page }) => {
  await applyStandardMocks(page);
  const startRequests: string[] = [];
  page.on('request', (request) => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'POST' && (path === '/api/projects' || path === '/api/runs')) startRequests.push(path);
  });
  await page.route('**' + endpoint + '**', async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === endpoint + '/tags') return route.fulfill({ json: { items: template.tags } });
    if (path === endpoint + '/' + id + '/prompt') return route.fulfill({ json: { originalPrompt: prompt } });
    return route.fulfill({ json: { items: [template], totalCount: 1, nextCursor: null } });
  });

  await page.goto('/');
  await ensureRailOpen(page);
  const directory = page.getByTestId('entry-nav-prototype-templates');
  const input = page.getByTestId('home-hero-input');
  await expect(page.getByTestId('entry-nav-drafts').locator('xpath=following-sibling::*[1]'))
    .toHaveAttribute('data-testid', 'entry-nav-prototype-templates');
  await input.fill('Keep my home draft');
  await page.getByTestId('home-hero-file-input').setInputFiles({
    name: 'reference.txt',
    mimeType: 'text/plain',
    buffer: Buffer.from('Keep this attachment.', 'utf8'),
  });
  const attachments = page.getByTestId('home-hero-staged-files');
  await expect(attachments).toContainText('reference.txt');
  await directory.click();
  await expect(page).toHaveURL(/\/prototype-templates$/);
  const detail = page.getByRole('link', { name: template.name });
  await expect(detail).toHaveAttribute('href', template.detailUrl);
  await expect(detail).toHaveAttribute('target', '_blank');
  const reference = page.getByTestId('prototype-template-reference');
  await reference.click();
  const confirmation = page.getByRole('dialog', { name: /replace your home draft|替换首页草稿/i });
  await expect(confirmation).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(confirmation).toBeHidden();
  await expect(page).toHaveURL(/\/prototype-templates$/);
  await page.getByTestId('entry-nav-home').click();
  await expect(input).toHaveText('Keep my home draft');

  await directory.click();
  await reference.click();
  await confirmation.getByRole('button', { name: /replace draft|替换草稿/i }).click();
  await expect(page).toHaveURL(/\/$/);
  await expect.poll(() => input.innerText()).toBe(prompt);
  await expect(input).toBeFocused();
  await expect(attachments).toContainText('reference.txt');
  await input.fill('An edited draft');
  await directory.click();
  await page.getByTestId('entry-nav-home').click();
  await expect(input).toHaveText('An edited draft');
  await input.fill('');
  await directory.click();
  await reference.click();
  await expect(page).toHaveURL(/\/$/);
  await expect(confirmation).toBeHidden();
  await expect.poll(() => input.innerText()).toBe(prompt);
  expect(startRequests).toEqual([]);
});

test('[P2] the prototype template entry is still present when the catalog is unavailable', async ({ page }) => {
  await applyStandardMocks(page);
  await page.route('**' + endpoint + '**', (route) => route.fulfill({ status: 503, json: { error: 'fixture unavailable' } }));
  await page.goto('/');
  await ensureRailOpen(page);
  const directory = page.getByTestId('entry-nav-prototype-templates');
  await directory.click();
  await expect(directory).toHaveAttribute('aria-current', 'page');
  await expect(page.getByText(/could not load templates|模板加载失败/i)).toBeVisible();
});

test('[P2] the prototype template entry stays beneath projects in a workspace', async ({ page }) => {
  await applyStandardMocks(page);
  await mockAmrPersonalWorkspace(page, 'unused-prototype-template-project');
  await page.route('**' + endpoint + '**', (route) => route.fulfill({ status: 503, json: { error: 'fixture unavailable' } }));
  await page.goto('/');
  await ensureRailOpen(page);
  await expect(page.getByTestId('workspace-switcher')).toContainText(AMR_PERSONAL_WORKSPACE_ITEM.workspaceName);
  await expect(page.getByTestId('entry-nav-drafts').locator('xpath=following-sibling::*[1]'))
    .toHaveAttribute('data-testid', 'entry-nav-prototype-templates');
  await page.getByTestId('entry-nav-prototype-templates').click();
  await expect(page.getByTestId('entry-nav-prototype-templates')).toHaveAttribute('aria-current', 'page');
});

test('[P2] template controls stay on one line and extra categories are searchable', async ({ page }) => {
  await applyStandardMocks(page);
  const categories = ['Dashboards', 'Forms', 'Lists', 'Workspaces', 'Monitoring', 'Reporting']
    .map((name) => ({ id: name.toLowerCase(), name }));
  await page.route('**' + endpoint + '**', (route) => route.fulfill({
    json: new URL(route.request().url()).pathname.endsWith('/tags')
      ? { items: categories } : { items: [template], totalCount: 1, nextCursor: null },
  }));
  await page.goto('/prototype-templates');
  const search = page.getByRole('searchbox', { name: /search templates|搜索模板/i });
  const sort = page.getByRole('combobox', { name: /sort|排序/i });
  await expect(search).toBeVisible();
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 800 });
    await expect.poll(async () => {
      const [searchBox, sortBox] = await Promise.all([search.boundingBox(), sort.boundingBox()]);
      return !!searchBox && !!sortBox && searchBox.x + searchBox.width <= sortBox.x
        && Math.abs(searchBox.y - sortBox.y) <= 2;
    }).toBe(true);
  }
  const more = page.getByRole('button', { name: /more categories|更多分类/i });
  await expect(page.getByRole('button', { name: /filter: monitoring|筛选: monitoring/i })).toHaveCount(0);
  await more.click();
  const dialog = page.getByRole('dialog', { name: /more categories|更多分类/i });
  await dialog.getByRole('searchbox').fill('monitor');
  await expect(dialog.getByRole('checkbox')).toHaveCount(1);
  const checkbox = dialog.getByRole('checkbox', { name: 'Monitoring' });
  await expect.poll(() => checkbox.evaluate((input) => {
    const name = input.closest('label')?.querySelector('span');
    if (!name) return false;
    const box = input.getBoundingClientRect();
    const text = name.getBoundingClientRect();
    return box.right <= text.left
      && Math.abs((box.top + box.height / 2) - (text.top + text.height / 2)) <= 2;
  })).toBe(true);
  await dialog.getByText('Monitoring', { exact: true }).click();
  await expect(checkbox).toBeChecked();
  await dialog.getByRole('button', { name: /apply filters|应用筛选/i }).click();
  await expect(dialog).toBeHidden();
  await expect(more).toContainText('1');
});
