import { expect, test } from '@/playwright/suite';
import { dismissPrivacyDialog } from '@/playwright/amr';
import { routeAgents, routeSignedOutVelaStatus } from '@/playwright/mock-factory';

test('finishes EasyDesign local setup without OpenID or Cloud authorization', async ({ page }) => {
  let config: Record<string, unknown> = {};
  let directoryReads = 0;
  let connectionTests = 0;
  let accountLoginStarts = 0;
  let finishConnectionTest!: () => void;
  const connectionResult = new Promise<void>((resolve) => { finishConnectionTest = resolve; });
  await page.addInitScript(() => {
    localStorage.setItem('open-design:locale', 'zh-CN');
    localStorage.setItem('open-design:locale-source', 'manual');
  });
  await routeSignedOutVelaStatus(page);
  await routeAgents(page, [{ id: 'claude', name: 'Claude Code', bin: 'claude', available: true }]);
  await page.route('**/api/version', (route) => route.fulfill({ json: { version: {
    version: '1.0.1', channel: 'stable', packaged: true, platform: 'win32', arch: 'x64',
    easyDesign: { product: 'EasyDesign', releaseNotesUrl: 'https://docs.example.test/release' },
  } } }));
  await page.route('**/api/account/*', (route) => {
    if (new URL(route.request().url()).pathname === '/api/account/login') accountLoginStarts += 1;
    return route.fulfill({ json: { state: 'signed-out' } });
  });
  await page.route('**/api/workspace/directory', (route) => {
    directoryReads += 1;
    return route.fulfill({ status: 401, json: { error: { code: 'AMR_AUTH_REQUIRED' } } });
  });
  await page.route('**/api/app-config', (route) => {
    if (route.request().method() === 'PUT') config = { ...config, ...route.request().postDataJSON() };
    return route.fulfill({ json: { config } });
  });
  await page.route('**/api/test/connection', async (route) => {
    connectionTests += 1;
    await connectionResult;
    await route.fulfill({ json: {
      ok: true, kind: 'success', model: 'default', agentName: 'Claude Code', latencyMs: 3,
    } });
  });

  try {
    await page.goto('/', { waitUntil: 'domcontentloaded' });
    await expect(page).toHaveURL((url) => url.pathname === '/onboarding');
    await dismissPrivacyDialog(page);
    await expect.poll(() => directoryReads).toBeGreaterThan(0);
    await page.getByRole('button', { name: '本地 AI', exact: true }).click();
    await expect(page.getByRole('heading', { name: '本地 Agent' })).toBeVisible();
    await expect.poll(() => connectionTests).toBe(1);
    await page.getByRole('button', { name: '继续', exact: true }).click();
    await expect(page.getByRole('button', { name: '正在测试连接…' }).last())
      .toHaveAttribute('aria-busy', 'true');
    expect(config.onboardingCompleted).not.toBe(true);
    finishConnectionTest();
    await expect.poll(() => config).toMatchObject({ onboardingCompleted: true, agentId: 'claude' });
    await expect(page.getByRole('heading', { name: '你想创作什么？' })).toBeVisible();
    await expect(page).toHaveURL((url) => url.pathname === '/');
    await page.reload({ waitUntil: 'domcontentloaded' });
    await expect(page.getByRole('heading', { name: '你想创作什么？' })).toBeVisible();
    expect(connectionTests).toBe(1);
    expect(accountLoginStarts).toBe(0);
  } finally {
    finishConnectionTest();
  }
});
