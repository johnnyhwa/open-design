import { expect, test } from '@/playwright/suite';
import { dismissPrivacyDialog } from '@/playwright/amr';
import { applyStandardMocks, routeSignedOutVelaStatus } from '@/playwright/mock-factory';
import { ensureRailOpen } from '@/playwright/rail';
import type { NeteaseAccountStatus } from '@open-design/contracts';

test('NetEase is the primary sign-in and enters Home after approval', async ({ page }) => {
  await applyStandardMocks(page);
  await page.addInitScript(() => {
    localStorage.setItem('open-design:locale', 'zh-CN');
    localStorage.setItem('open-design:locale-source', 'manual');
    window.open = () => null;
  });

  const verificationUrl = 'https://ndsc.example.test/app-authorization/open-design?code=ABCDEFGH';
  let state: NeteaseAccountStatus = { state: 'signed-out' };
  await page.route('**/api/account/*', async (route) => {
    switch (new URL(route.request().url()).pathname) {
      case '/api/account/login':
        state = { state: 'pending', verificationUrl, userCode: 'ABCDEFGH', expiresAt: Date.now() + 60_000 };
        break;
      case '/api/account/logout':
      case '/api/account/cancel':
        state = { state: 'signed-out' };
        break;
    }
    await route.fulfill({ json: state });
  });

  await page.goto('/onboarding', { waitUntil: 'domcontentloaded' });
  await dismissPrivacyDialog(page);
  const account = page.getByRole('region', { name: '网易账号' });
  const launch = account.getByRole('button', { name: '网易账号登录' });
  await expect(launch).toBeVisible();
  await expect(page.getByRole('button', { name: '使用 Open Design 云服务' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '登录 / 注册', exact: true })).toHaveCount(0);
  await launch.click();
  await expect(account.getByText('ABCDEFGH')).toBeVisible();
  await expect(account.getByRole('link', { name: '打开授权页' })).toHaveAttribute('href', verificationUrl);
  await account.getByRole('button', { name: '取消', exact: true }).click();
  await launch.click();
  await expect(account.getByText('ABCDEFGH')).toBeVisible();

  state = { state: 'signed-in', profile: {
    id: 'netease:test', displayName: '张三', avatarUrl: null, expiresAt: Date.now() + 60_000,
  } };
  await expect(page).toHaveURL((url) => url.pathname === '/');
  await ensureRailOpen(page);
  const profile = account.getByRole('button', { name: '张三' });
  const logout = account.getByRole('button', { name: '退出网易账号' });
  await expect(profile).toBeVisible();
  await expect(account.getByText('张', { exact: true })).toBeVisible();
  await expect(logout).toBeHidden();
  await profile.click();
  await expect(profile).toHaveAttribute('aria-expanded', 'true');
  await page.keyboard.press('Escape');
  await expect(logout).toBeHidden();
  await profile.click();
  await logout.click();
  const confirm = page.getByRole('alertdialog', { name: '退出登录' });
  await expect(confirm).toBeVisible();
  await confirm.getByRole('button', { name: '退出登录', exact: true }).click();
  await expect(launch).toBeVisible();
});

test('disabling NetEase leaves the upstream Cloud sign-in available', async ({ page }) => {
  await applyStandardMocks(page);
  await routeSignedOutVelaStatus(page);
  await page.route('**/api/account/status', (route) => route.fulfill({ json: { state: 'disabled' } }));
  await page.goto('/onboarding', { waitUntil: 'domcontentloaded' });
  await dismissPrivacyDialog(page);
  await expect(page.getByRole('button', { name: /Sign up \/ Log in|登录 \/ 注册/i })).toBeVisible();
  await expect(page.getByRole('button', { name: /Sign in with NetEase|网易账号登录/i })).toHaveCount(0);
});

test('signing into NetEase hides Cloud promotions in Models and Providers and Home', async ({ page }) => {
  await applyStandardMocks(page);
  await routeSignedOutVelaStatus(page);
  await page.addInitScript(() => {
    localStorage.setItem('open-design:locale', 'zh-CN');
    localStorage.setItem('open-design:locale-source', 'manual');
  });

  let status: NeteaseAccountStatus = { state: 'signed-out' };
  await page.route('**/api/account/status', (route) => route.fulfill({ json: status }));
  const homeInvite = page.getByText('免费邀请同事，一起看设计、聊想法', { exact: true });
  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect(homeInvite).toBeVisible();

  await page.goto('/settings', { waitUntil: 'domcontentloaded' });
  await page.getByTestId('settings-nav-execution').click();
  const promo = page.getByText('免费邀请同事', { exact: true });
  const localCli = page.getByRole('tab', { name: /本机 CLI/ });
  await expect(promo).toBeVisible();

  status = { state: 'signed-in', profile: {
    id: 'netease:test', displayName: 'NetEase Member', avatarUrl: null, expiresAt: Date.now() + 60_000,
  } };
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await expect(promo).toHaveCount(0);
  await expect(localCli).toBeVisible();
  const apiProvider = page.getByRole('tab', { name: 'API 提供商' });
  await apiProvider.click();
  await expect(apiProvider).toHaveAttribute('aria-selected', 'true');

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await ensureRailOpen(page);
  await expect(page.getByRole('button', { name: 'NetEase Member' })).toBeVisible();
  await expect(homeInvite).toHaveCount(0);
  await expect(page.getByRole('button', { name: '邀请', exact: true })).toHaveCount(0);
});

test('a saved Cloud model does not send an approved NetEase account away from entry pages', async ({ page }) => {
  await applyStandardMocks(page);
  await routeSignedOutVelaStatus(page);
  await page.route('**/api/app-config', async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    await route.fulfill({ json: { config: {
      agentId: 'amr', onboardingCompleted: true, privacyDecisionAt: 1,
    } } });
  });
  await page.route('**/api/account/status', (route) => route.fulfill({ json: {
    state: 'signed-in',
    profile: { id: 'netease:test', displayName: 'NetEase Member', avatarUrl: null, expiresAt: Date.now() + 60_000 },
  } }));

  await page.goto('/onboarding', { waitUntil: 'domcontentloaded' });
  await expect(page).toHaveURL((url) => url.pathname === '/');
  await ensureRailOpen(page);
  await expect(page.getByRole('button', { name: 'NetEase Member' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Sign in with NetEase|网易账号登录/i })).toHaveCount(0);

  for (const [menu, path] of [
    ['drafts', '/drafts'],
    ['design-systems', '/design-systems'],
    ['plugins', '/plugins'],
  ]) {
    await page.getByTestId(`entry-nav-${menu}`).click();
    await expect(page).toHaveURL((url) => url.pathname === path);
    await expect(page.getByRole('button', { name: 'NetEase Member' })).toBeVisible();
  }
  await page.reload({ waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('button', { name: 'NetEase Member' })).toBeVisible();
  await expect(page).toHaveURL((url) => url.pathname === '/plugins');
});
