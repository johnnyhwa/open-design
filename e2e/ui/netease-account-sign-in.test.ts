import { expect, test } from '@/playwright/suite';
import { dismissPrivacyDialog, mockAmrPersonalWorkspace } from '@/playwright/amr';
import { applyStandardMocks, routeAgents, routeSignedOutVelaStatus } from '@/playwright/mock-factory';
import { ensureRailOpen } from '@/playwright/rail';
import type { NeteaseAccountStatus } from '@open-design/contracts';

const localAgent = {
  id: 'codex', name: 'Codex', bin: 'codex', available: true,
};

test('first launch guides OpenID sign-in and local agent setup before Home', async ({ page }) => {
  let config: Record<string, unknown> = {};
  await page.route('**/api/app-config', async (route) => {
    if (route.request().method() === 'PUT') {
      config = { ...config, ...route.request().postDataJSON() };
    }
    await route.fulfill({ json: { config } });
  });
  await routeSignedOutVelaStatus(page);
  await routeAgents(page, [localAgent]);
  await page.route('**/api/test/connection', (route) => route.fulfill({ json: {
    ok: true, kind: 'success', model: 'default', agentName: 'Codex', latencyMs: 3,
  } }));
  await page.addInitScript(() => {
    localStorage.setItem('open-design:locale', 'zh-CN');
    localStorage.setItem('open-design:locale-source', 'manual');
    window.open = () => null;
  });

  const verificationUrl = 'https://ndsc.example.test/app-authorization/open-design?code=ABCDEFGH';
  await page.context().route((url) => url.href === verificationUrl, (route) =>
    route.fulfill({ contentType: 'text/html', body: '<title>OpenID authorization</title>' }));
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

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await expect(page).toHaveURL((url) => url.pathname === '/onboarding');
  await dismissPrivacyDialog(page);
  const account = page.getByRole('region', { name: 'OpenID', exact: true });
  const launch = account.getByRole('button', { name: 'OpenID登录' });
  const signingIn = account.getByRole('button', { name: '登录中…', exact: true });
  const reopen = account.getByRole('link', { name: '打开授权页', exact: true });
  const cancel = account.getByRole('button', { name: '取消登录', exact: true });
  const expectPendingSignIn = async () => {
    await expect(signingIn).toBeDisabled();
    await expect(signingIn).toHaveAttribute('aria-busy', 'true');
    await expect(reopen).toHaveAttribute('href', verificationUrl);
    await expect(cancel).toBeEnabled();
    await expect(account.getByText('ABCDEFGH', { exact: true })).toHaveCount(0);
    const [buttonBox, reopenBox, cancelBox] = await Promise.all([
      signingIn.boundingBox(), reopen.boundingBox(), cancel.boundingBox(),
    ]);
    expect(buttonBox && reopenBox && cancelBox).toBeTruthy();
    const actionsLeft = Math.min(reopenBox!.x, cancelBox!.x);
    const actionsRight = Math.max(reopenBox!.x + reopenBox!.width, cancelBox!.x + cancelBox!.width);
    expect(Math.min(reopenBox!.y, cancelBox!.y)).toBeGreaterThan(buttonBox!.y + buttonBox!.height);
    expect(Math.abs((actionsLeft + actionsRight) / 2 - (buttonBox!.x + buttonBox!.width / 2))).toBeLessThan(2);
    const textCenterY = (element: HTMLElement | SVGElement) => {
      const range = element.ownerDocument.createRange();
      range.selectNodeContents(element);
      const textBox = range.getBoundingClientRect();
      return textBox.y + textBox.height / 2;
    };
    const [reopenTextY, cancelTextY] = await Promise.all([
      reopen.evaluate(textCenterY), cancel.evaluate(textCenterY),
    ]);
    expect(Math.abs(reopenTextY - cancelTextY)).toBeLessThan(1);
  };
  await expect(launch).toBeVisible();
  await expect(page.getByRole('button', { name: '使用 Open Design 云服务' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '登录 / 注册', exact: true })).toHaveCount(0);
  await launch.click();
  await expectPendingSignIn();
  const approvalOpened = page.waitForEvent('popup');
  await reopen.click();
  const approvalPage = await approvalOpened;
  await expect(approvalPage).toHaveURL(verificationUrl);
  await approvalPage.close();
  await cancel.click();
  await expect(launch).toBeEnabled();
  await expect(reopen).toHaveCount(0);
  await expect(cancel).toHaveCount(0);
  await launch.click();
  await expectPendingSignIn();

  state = { state: 'signed-in', profile: {
    id: 'netease:test', displayName: '张三', avatarUrl: null, expiresAt: Date.now() + 60_000,
  } };
  const signedInContinue = account.getByRole('button', { name: '继续（已登录）', exact: true });
  const signedInLogout = account.getByRole('button', { name: '退出 OpenID', exact: true });
  await expect(signedInContinue).toBeEnabled();
  await expect(signedInContinue).toHaveCSS('background-color', 'rgb(32, 32, 32)');
  await expect(signedInLogout).toBeVisible();
  await expect(account.getByText('张三', { exact: true })).toHaveCount(0);
  const [regionBox, continueBox, logoutBox] = await Promise.all([
    account.boundingBox(), signedInContinue.boundingBox(), signedInLogout.boundingBox(),
  ]);
  expect(regionBox && continueBox && logoutBox).toBeTruthy();
  expect(Math.abs(continueBox!.width - regionBox!.width)).toBeLessThan(1);
  expect(logoutBox!.y).toBeGreaterThan(continueBox!.y + continueBox!.height);
  expect(Math.abs(logoutBox!.x + logoutBox!.width / 2 - (continueBox!.x + continueBox!.width / 2))).toBeLessThan(1);
  await expect(page).toHaveURL((url) => url.pathname === '/onboarding');
  expect(config.onboardingCompleted).not.toBe(true);
  await signedInContinue.click();
  await expect(page.getByRole('heading', { name: '本地 Agent' })).toBeVisible();
  expect(config.onboardingCompleted).not.toBe(true);
  await page.getByRole('button', { name: '继续', exact: true }).click();
  await expect(page).toHaveURL((url) => url.pathname === '/');
  await expect.poll(() => config).toMatchObject({ onboardingCompleted: true, agentId: 'codex' });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await ensureRailOpen(page);
  await expect(page).toHaveURL((url) => url.pathname === '/');
  const profile = account.getByRole('button', { name: '张三' });
  const logout = account.getByRole('button', { name: '退出 OpenID' });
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
  await expect(page.getByTestId('entry-cloud-signin-tip')).toHaveCount(0);
  await expect(launch).toHaveCSS('background-color', 'rgb(53, 53, 53)');
  await expect(launch).toHaveCSS('color', 'rgb(0, 255, 8)');
  await launch.click();
  await expectPendingSignIn();
  await expect(signingIn).toHaveCSS('background-color', 'rgb(53, 53, 53)');
  await expect(signingIn).toHaveCSS('color', 'rgb(0, 255, 8)');
  await expect(signingIn).toHaveCSS('opacity', '1');
  await cancel.click();
  await expect(launch).toBeEnabled();
});

test('EasyDesign model settings count only local CLI agents and keep API providers available', async ({ page }) => {
  await applyStandardMocks(page);
  await page.addInitScript(() => {
    localStorage.setItem('open-design:locale', 'zh-CN');
    localStorage.setItem('open-design:locale-source', 'manual');
  });
  await routeAgents(page, [localAgent, {
    id: 'amr', name: 'OpenDesign', bin: 'vela', available: true,
  }]);
  await page.route('**/api/account/status', (route) => route.fulfill({ json: { state: 'disabled' } }));
  await page.route('**/api/version', (route) => route.fulfill({ json: { version: {
    version: '0.1.0', channel: 'stable', packaged: true, platform: 'darwin', arch: 'arm64',
    easyDesign: { product: 'EasyDesign', releaseNotesUrl: 'https://docs.example.test/release' },
  } } }));

  await page.goto('/settings', { waitUntil: 'domcontentloaded' });
  await page.getByTestId('settings-nav-execution').click();
  await expect(page.getByTestId('settings-agent-card-codex')).toBeVisible();
  await expect(page.getByText('你的 CLI（1）', { exact: true })).toBeVisible();
  await expect(page.getByTestId('settings-agent-card-amr')).toHaveCount(0);
  await page.getByRole('button', { name: /重新扫描/ }).click();
  await expect(page.getByText('扫描完成，1 个可用。')).toBeVisible();
  await page.getByRole('tab', { name: /API 提供商/ }).click();
  await expect(page.getByRole('tab', { name: 'OpenAI', exact: true })).toBeVisible();
});

test('disabling OpenID leaves the upstream Cloud sign-in available', async ({ page }) => {
  await applyStandardMocks(page);
  await routeSignedOutVelaStatus(page);
  await page.route('**/api/account/status', (route) => route.fulfill({ json: { state: 'disabled' } }));
  await page.goto('/onboarding', { waitUntil: 'domcontentloaded' });
  await dismissPrivacyDialog(page);
  await expect(page.getByRole('button', { name: /Sign up \/ Log in|登录 \/ 注册/i })).toBeVisible();
  await expect(page.getByRole('button', { name: /Sign in with OpenID|OpenID登录/i })).toHaveCount(0);
});

test('OpenID hides Cloud account chrome across entry pages without signing out of Cloud', async ({ page }) => {
  await applyStandardMocks(page);
  await mockAmrPersonalWorkspace(page);
  await page.addInitScript(() => {
    localStorage.setItem('open-design:locale', 'zh-CN');
    localStorage.setItem('open-design:locale-source', 'manual');
  });
  await page.route('**/api/integrations/vela/status*', (route) => route.fulfill({ json: {
    loggedIn: true, profile: 'test', user: { id: 'cloud-test', name: 'Cloud Member' },
  } }));
  await page.route('**/api/integrations/vela/referral-summary', (route) => route.fulfill({ json: {
    serverTime: new Date().toISOString(), campaignStatus: 'active', canShare: false, shareBlockReason: 'free',
    inviteUrl: null, inviterIssuedCount: 0, inviterRewardLimit: 5, inviteeIssuedCount: 0, availableCardCount: 0, invitee: null,
  } }));
  let status: NeteaseAccountStatus = { state: 'disabled' };
  await page.route('**/api/account/status', (route) => route.fulfill({ json: status }));

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await ensureRailOpen(page);
  const workspace = page.locator('[data-testid="workspace-switcher"]:not([data-workspace-source="ndsc"])');
  const internalWorkspace = page.locator('[data-testid="workspace-switcher"][data-workspace-source="ndsc"]');
  const cloudAccount = page.getByTestId('entry-nav-account');
  const credits = page.getByTestId('entry-top-right-credits');
  const socialLinks = page.getByTestId('entry-nav-rail-social');
  const referral = page.getByTestId('referral-entry');
  const invite = page.getByTestId('workspace-chrome-account-actions').getByRole('button', { name: '邀请', exact: true });
  const inviteBanner = page.getByText('免费邀请同事，一起看设计、聊想法', { exact: true });
  const cloudControls = [workspace, cloudAccount, credits, referral, invite, inviteBanner];
  const destinations = [
    ['drafts', '/drafts'],
    ['design-systems', '/design-systems'],
    ['plugins', '/plugins'],
    ['community', '/community'],
  ] as const;
  for (const control of cloudControls) await expect(control).toBeVisible();
  await expect(socialLinks).toBeVisible();

  status = { state: 'signed-out' };
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const openIdLogin = page.getByRole('button', { name: 'OpenID登录' });
  await expect(openIdLogin).toBeVisible();
  await expect(socialLinks).toHaveCount(0);
  for (const control of cloudControls) await expect(control).toHaveCount(0);

  for (const [destination, path] of destinations) {
    await page.getByTestId(`entry-nav-${destination}`).click();
    await expect(page).toHaveURL((url) => url.pathname === path);
    await expect(openIdLogin).toBeVisible();
    for (const control of cloudControls) await expect(control).toHaveCount(0);
  }
  await page.goto('/all-projects', { waitUntil: 'domcontentloaded' });
  await ensureRailOpen(page);
  await expect(openIdLogin).toBeVisible();
  for (const control of cloudControls) await expect(control).toHaveCount(0);
  await page.getByTestId('entry-nav-home').click();
  await expect(page).toHaveURL((url) => url.pathname === '/');

  status = { state: 'signed-in', profile: {
    id: 'netease:test', displayName: 'OpenID Member', avatarUrl: null, expiresAt: Date.now() + 60_000,
  } };
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  const openIdAccount = page.getByRole('button', { name: 'OpenID Member' });
  await expect(openIdAccount).toBeVisible();
  await expect(openIdLogin).toHaveCount(0);
  await expect(internalWorkspace).toBeVisible();
  await expect(socialLinks).toHaveCount(0);
  for (const control of cloudControls) await expect(control).toHaveCount(0);

  for (const [destination, path] of destinations) {
    await page.getByTestId(`entry-nav-${destination}`).click();
    await expect(page).toHaveURL((url) => url.pathname === path);
    await expect(openIdAccount).toBeVisible();
    await expect(internalWorkspace).toBeVisible();
    await expect(socialLinks).toHaveCount(0);
    for (const control of cloudControls) await expect(control).toHaveCount(0);
  }
  await page.getByTestId('entry-nav-home').click();
  await expect(openIdAccount).toBeVisible();
  await expect(cloudAccount).toHaveCount(0);
});

test('OpenID alone switches internal workspaces in the original rail position', async ({ page }) => {
  await applyStandardMocks(page);
  await routeSignedOutVelaStatus(page);
  await page.addInitScript(() => {
    localStorage.setItem('open-design:locale', 'zh-CN');
    localStorage.setItem('open-design:locale-source', 'manual');
  });
  const workspaceId = '36cad3e9-440f-47af-bc57-14c866ee73a4';
  const managementUrl = 'https://ndsc.example.test/opendesign';
  let selection: { kind: 'local' } | { kind: 'ndsc'; workspaceId: string } = { kind: 'local' };
  await page.route('**/api/account/status', (route) => route.fulfill({ json: {
    state: 'signed-in',
    profile: { id: 'netease:test', displayName: 'OpenID Member', avatarUrl: null, expiresAt: Date.now() + 60_000 },
  } }));
  await page.route('**/api/account/workspaces', (route) => route.fulfill({ json: {
    items: [{ id: workspaceId, name: '前端开发', role: 'member' }],
    managementUrl,
  } }));
  await page.route('**/api/account/workspaces/current', (route) => {
    if (route.request().method() === 'PUT') selection = route.request().postDataJSON();
    return route.fulfill({ json: selection });
  });
  await page.route(`**/api/account/workspaces/${workspaceId}/projects`, (route) =>
    route.fulfill({ json: { projects: [] } }));

  await page.goto('/drafts', { waitUntil: 'domcontentloaded' });
  await ensureRailOpen(page);
  const railGroup = page.locator('.entry-nav-rail__group');
  const trigger = railGroup.locator(':scope > :first-child').getByTestId('workspace-switcher');
  await expect(trigger).toHaveText(/本地项目/);
  await expect(page.getByTestId('workspace-chrome-account-actions').getByRole('button', { name: /工作空间：/ })).toHaveCount(0);
  await trigger.click();
  const menu = railGroup.getByRole('menu', { name: '工作空间' });
  await expect(menu.getByRole('menuitem', { name: '本地项目' })).toHaveAttribute('aria-current', 'true');
  const projectsRequested = page.waitForRequest(`**/api/account/workspaces/${workspaceId}/projects`);
  await menu.getByRole('menuitem', { name: '前端开发' }).click();
  await projectsRequested;
  await expect(trigger).toHaveText(/前端开发/);
  await expect(menu).toHaveCount(0);
  await trigger.click();
  const current = menu.getByRole('menuitem', { name: '前端开发' });
  await expect(current).toHaveAttribute('aria-current', 'true');
  await current.focus();
  await page.keyboard.press('Escape');
  await expect(menu).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await page.context().route(managementUrl, (route) => route.fulfill({ body: 'NDSC workspace settings' }));
  await trigger.click();
  const create = menu.getByRole('menuitem', { name: '新建工作空间' });
  await expect(create).toHaveAttribute('href', managementUrl);
  const [ndscPage] = await Promise.all([page.waitForEvent('popup'), create.click()]);
  await expect(ndscPage).toHaveURL(managementUrl);
  await ndscPage.close();
  await expect(trigger).toHaveText(/前端开发/);
});

test('OpenID hides the Home invite tip and social links before sign-in and Cloud promotions after sign-in', async ({ page }) => {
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
  await ensureRailOpen(page);
  await expect(page.getByRole('button', { name: 'OpenID登录' })).toBeVisible();
  await expect(homeInvite).toHaveCount(0);
  await expect(page.getByTestId('entry-nav-rail-social')).toHaveCount(0);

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

test('a saved Cloud model does not send an approved OpenID account away from entry pages', async ({ page }) => {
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
  await expect(page.getByRole('button', { name: /Sign in with OpenID|OpenID登录/i })).toHaveCount(0);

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
