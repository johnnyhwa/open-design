import { NDSC_WORKSPACE_HEADER } from '@open-design/contracts';
import { expect, it, vi } from 'vitest';
import { publishProjectFilePublic } from '../../src/providers/registry';
import { readNdscProjectVisibility } from '../../src/components/ndsc-workspaces/share-transport';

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

it.each([
  [{ visibility: 'team' }, false],
  [{ visibility: 'team', editable: 'true' }, false],
  [{ visibility: 'team', editable: false }, false],
  [{ visibility: 'team', editable: true }, true],
])('only exposes editing from a verified boolean server permission (%j)', async (payload, editable) => {
  const transport = vi.fn(async () => Response.json(payload));
  vi.stubGlobal('fetch', transport);
  try {
    await expect(readNdscProjectVisibility('project', 'internal')).resolves.toEqual({ visibility: 'team', editable });
    expect(transport).toHaveBeenCalledWith('/api/projects/project/ndsc-share-visibility',
      expect.objectContaining({ headers: { [NDSC_WORKSPACE_HEADER]: 'internal' } }));
  } finally { vi.unstubAllGlobals(); }
});
