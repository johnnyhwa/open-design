import { NDSC_WORKSPACE_HEADER } from '@open-design/contracts';
import { expect, it, vi } from 'vitest';
import { publishProjectFilePublic } from '../../src/providers/registry';

it('sends publication to the existing endpoint with only the internal workspace scope', async () => {
  const transport = vi.fn(async () => Response.json({
    receipt: { slug: 'opaque-slug' }, url: 'https://mf.bdms.netease.com/opendesign/share/opaque-slug',
  }));
  vi.stubGlobal('fetch', transport);
  try {
    await expect(publishProjectFilePublic('project', 'drafts/index.html', null, undefined, undefined, 'internal'))
      .resolves.toMatchObject({ slug: 'opaque-slug' });
    expect(transport).toHaveBeenCalledWith('/api/projects/project/files/drafts%2Findex.html/publish-public', {
      method: 'POST', headers: { [NDSC_WORKSPACE_HEADER]: 'internal' },
    });
  } finally { vi.unstubAllGlobals(); }
});
