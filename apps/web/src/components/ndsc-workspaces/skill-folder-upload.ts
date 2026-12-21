import { SKILL_FOLDER_UPLOAD } from '@open-design/contracts';

export function skillFolderUploadForm(files: readonly File[]): FormData | null {
  const root = files[0]?.webkitRelativePath?.split('/')[0];
  const paths = files.map((file) => {
    if (!root) return file.webkitRelativePath ? null : file.name;
    const prefix = root + '/';
    return file.webkitRelativePath?.startsWith(prefix)
      ? file.webkitRelativePath.slice(prefix.length)
      : null;
  });
  if (!paths.includes('SKILL.md') || paths.some((path) => !path)) return null;

  const form = new FormData();
  for (const [index, file] of files.entries()) {
    form.append(SKILL_FOLDER_UPLOAD.paths, paths[index]!);
    form.append(SKILL_FOLDER_UPLOAD.files, file, file.name);
  }
  return form;
}
