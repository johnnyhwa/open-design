import { expect, it } from 'vitest';

import { easyDesignUpdateCopy, isEasyDesignUpdatePaused } from '../../src/lib/easy-design/update-copy';

it('distinguishes pause from latest without overriding a verified local download', () => {
  const status = { state: 'not-available', metadata: { product: 'EasyDesign', distribution: 'paused' } };
  expect(easyDesignUpdateCopy(true, 'zh-CN', status)).toBe('当前平台暂无可用更新。');
  expect(isEasyDesignUpdatePaused(true, status)).toBe(true);
  expect(easyDesignUpdateCopy(false, 'zh-CN', status)).toBeUndefined();
  expect(easyDesignUpdateCopy(true, 'zh-CN', { ...status, state: 'downloaded' })).toBeUndefined();
  expect(easyDesignUpdateCopy(true, 'zh-CN', { state: 'error', error: { code: 'metadata-unreachable' } })).toMatch(/VPN/);
  expect(easyDesignUpdateCopy(true, 'zh-CN', { state: 'error', error: { code: 'metadata-invalid' } })).toMatch(/更新信息异常/);
});
