import { afterEach, expect, it, vi } from 'vitest';
import { skillFolderUploadForm } from '../../src/components/ndsc-workspaces/skill-folder-upload';
import { installSkill } from '../../src/providers/registry';

function picked(path: string, content: BlobPart) {
  const file = new File([content], path.split('/').at(-1)!);
  Object.defineProperty(file, 'webkitRelativePath', { value: path });
  return file;
}

afterEach(() => vi.unstubAllGlobals());

it('uploads the full selected folder with root-relative paths and binary bytes', async () => {
  const form = skillFolderUploadForm([
    picked('ndsc-design/assets/图.bin', Uint8Array.from([0, 128, 255])),
    picked('ndsc-design/SKILL.md', '# Workflow'),
    picked('ndsc-design/offline-sdk/dist/tool.cjs', 'fixture'),
  ]);
  expect(form).not.toBeNull();
  const fetch = vi.fn(async (path: string, init: RequestInit) => {
    expect(path).toBe('/api/skills/install');
    const request = new Request('http://localhost' + path, init);
    expect(request.headers.get('content-type')).toMatch(/^multipart\/form-data; boundary=/);
    const body = await request.formData();
    expect(body.getAll('paths')).toEqual(['assets/图.bin', 'SKILL.md', 'offline-sdk/dist/tool.cjs']);
    const files = body.getAll('files') as File[];
    expect([...new Uint8Array(await files[0]!.arrayBuffer())]).toEqual([0, 128, 255]);
    expect(await files[1]!.text()).toBe('# Workflow');
    expect(await files[2]!.text()).toBe('fixture');
    return Response.json({ skill: { id: 'ndsc-design' } });
  });
  vi.stubGlobal('fetch', fetch);
  await expect(installSkill(form!)).resolves.toEqual({ skill: { id: 'ndsc-design' } });
  expect(fetch).toHaveBeenCalledOnce();
});

it('requires SKILL.md at the selected root and refuses mixed folders', () => {
  expect(skillFolderUploadForm([picked('outer/inner/SKILL.md', '# Workflow')])).toBeNull();
  expect(skillFolderUploadForm([picked('one/SKILL.md', '# Workflow'), picked('two/asset', 'asset')])).toBeNull();
});
