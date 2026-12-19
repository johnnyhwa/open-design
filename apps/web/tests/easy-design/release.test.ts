import { expect, it } from 'vitest';

import { releaseUrl } from '../../src/lib/easy-design/release';

it('waits for identity and opens the product-specific history', () => {
  const version = { version: '1.0.0', channel: 'stable', platform: 'darwin', arch: 'arm64', packaged: true };
  const official = 'https://github.com/nexu-io/open-design/releases';
  const internal = 'https://docs.popo.netease.com/team/pc/sample/pageDetail/0123456789abcdef0123456789abcdef';
  expect(releaseUrl(null, official)).toBeNull();
  expect(releaseUrl(version, official)).toBe(official);
  expect(releaseUrl({ ...version, easyDesign: { product: 'EasyDesign', releaseNotesUrl: internal } }, official)).toBe(internal);
});
