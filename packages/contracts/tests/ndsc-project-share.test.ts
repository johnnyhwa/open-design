import { describe, expect, it } from 'vitest';
import { isNdscSharePath, readNdscShareState } from '../src/api/ndsc-project-share.js';

const shareId = '128f5de5-c931-4d4a-a93e-97e875b387f0';
const revisionId = '56e7769c-9d26-4c97-9fb2-aab14653d480';
const origin = 'https://mf.bdms.netease.com';
const live = { status: 'active', shareId, revisionId, generation: 1, url: `${origin}/opendesign/share/${shareId}` };

describe('NDSC project share contract', () => {
  it('accepts a live link only on the configured service with the exact share identity', () => {
    expect(readNdscShareState(live, origin)).toEqual(live);
    expect(readNdscShareState({ ...live, url: 'https://example.com/opendesign/share/' + shareId }, origin)).toBeNull();
    expect(readNdscShareState({ ...live, url: live.url + '?extra=true' }, origin)).toBeNull();
  });

  it('rejects project paths outside the named draft and resources', () => {
    expect(isNdscSharePath('drafts/prototype.html')).toBe(true);
    for (const unsafe of ['/index.html', '../index.html', 'drafts/.env', 'drafts//index.html', 'C:\\index.html']) {
      expect(isNdscSharePath(unsafe)).toBe(false);
    }
  });
});
