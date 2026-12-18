import { expect, it } from 'vitest';
import { NDSC_TEAM_ASSET_LIMITS, readNdscAssetList } from '../src/api/ndsc-team-assets';

it('rejects incompatible catalog versions and malformed entries', () => {
  expect(NDSC_TEAM_ASSET_LIMITS).toEqual({ archiveBytes: 64 * 1024 ** 2, expandedBytes: 256 * 1024 ** 2, files: 4096 });
  expect(readNdscAssetList({ schema: 1, items: [], nextCursor: null })).toEqual({ schema: 1, items: [], nextCursor: null });
  expect(readNdscAssetList({ schema: 2, items: [], nextCursor: null })).toBeNull();
  expect(readNdscAssetList({ schema: 1, items: [{ assetId: '../../etc' }], nextCursor: null })).toBeNull();
});
