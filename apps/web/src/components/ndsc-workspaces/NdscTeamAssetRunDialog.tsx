import { useEffect, useState, type FormEvent } from 'react';
import { Button, Dialog } from '@open-design/components';
import { NDSC_WORKSPACE_HEADER, type NdscTeamAsset, type RunContextSelection } from '@open-design/contracts';
import { listNdscProjects } from './project-transport';

export function NdscTeamAssetRunDialog({ asset, onClose }: { asset: NdscTeamAsset; onClose(): void }) {
  const [projects, setProjects] = useState<Array<{ id: string; name: string }>>();
  const [projectId, setProjectId] = useState('');
  const [message, setMessage] = useState('');
  const [inputs, setInputs] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    void listNdscProjects(asset.workspaceId).then((items) => {
      if (active) setProjects(items);
    }).catch(() => { if (active) setError('无法加载工作空间的项目。'); });
    return () => { active = false; };
  }, [asset.workspaceId]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy || !projectId || !message.trim()) return;
    let pluginInputs: unknown;
    try {
      pluginInputs = inputs.trim() ? JSON.parse(inputs) : undefined;
      if (pluginInputs !== undefined && (!pluginInputs || typeof pluginInputs !== 'object' || Array.isArray(pluginInputs))) throw new Error();
    } catch { setError('套件参数必须是 JSON 对象。'); return; }
    setBusy(true);
    setError('');
    try {
      const context: RunContextSelection = {
        ndscTeamAssets: [{ workspaceId: asset.workspaceId, assetId: asset.assetId, kind: asset.kind }],
      };
      const response = await fetch('/api/runs', {
        method: 'POST', headers: { 'Content-Type': 'application/json', [NDSC_WORKSPACE_HEADER]: asset.workspaceId },
        body: JSON.stringify({ projectId, message, sessionMode: 'design', context, ...(pluginInputs && { pluginInputs }) }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: { message?: string } } | null;
        setError(body?.error?.message ?? '无法使用此团队资产。');
        return;
      }
      window.location.assign('/projects/' + encodeURIComponent(projectId));
    } catch { setError('无法启动任务，请检查连接。'); }
    finally { setBusy(false); }
  }

  return <Dialog ariaLabel={`使用 ${asset.title}`} onClose={busy ? undefined : onClose}>
    <header className="plugin-details-modal__head">
      <h2 className="plugin-details-modal__title">{asset.title}</h2>
    </header>
    <form className="plugin-details-modal__body" onSubmit={(event) => { void submit(event); }}>
      <p><label>项目<br />
        <select required value={projectId} disabled={busy || !projects?.length} onChange={(event) => setProjectId(event.target.value)}>
          <option value="">{projects ? projects.length ? '选择工作空间项目' : '此工作空间暂无本地项目' : '正在加载项目'}</option>
          {projects?.map((project) => <option value={project.id} key={project.id}>{project.name}</option>)}
        </select>
      </label></p>
      <p><label>任务要求<br /><textarea required rows={4} value={message} disabled={busy}
        onChange={(event) => setMessage(event.target.value)} /></label></p>
      {asset.kind === 'plugin' && <p><label>套件参数（JSON，可选）<br /><textarea rows={2} value={inputs} disabled={busy}
        onChange={(event) => setInputs(event.target.value)} /></label></p>}
      {error && <p role="alert">{error}</p>}
      <Button type="submit" variant="primary" disabled={busy || !projectId || !message.trim()}>{busy ? '启动中…' : '启动任务'}</Button>
    </form>
  </Dialog>;
}
