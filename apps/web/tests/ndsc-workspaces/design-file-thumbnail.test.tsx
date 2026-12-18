// @vitest-environment jsdom
import { cleanup, render, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { DesignFilesPanel } from '../../src/components/DesignFilesPanel';
import { NdscWorkspaceContext } from '../../src/components/ndsc-workspaces/useNdscWorkspace';

const workspaceId = '36cad3e9-440f-47af-bc57-14c866ee73a4';
const fileName = 'nested/prototype.html';
const projectId = 'internal-design';
const scopedDirectory = '/api/projects/internal-design/preview/thumbnailScope/nested/';

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

it('waits for the scoped base before drawing a nested HTML page card', async () => {
  let resolveScopedResponse!: (response: Response) => void;
  const scopedResponse = new Promise<Response>((resolve) => { resolveScopedResponse = resolve; });
  vi.stubGlobal('fetch', vi.fn((url: string) =>
    url.includes('/preview-url?') ? scopedResponse : Promise.resolve(new Response(
      '<html><head><script src="./assets/app.js"></script></head><body>Prototype</body></html>',
    )),
  ));
  const { container } = render(
    <NdscWorkspaceContext.Provider value={{
      actorId: 'member', loading: false, switching: false, error: null, managementUrl: undefined,
      items: [], selection: { kind: 'ndsc', workspaceId }, select: async () => false, refresh: async () => {},
    }}>
      <DesignFilesPanel projectId={projectId} projectKind="prototype"
        files={[{ name: fileName, mime: 'text/html', kind: 'html', mtime: 2, size: 128 }]}
        liveArtifacts={[]} onRefreshFiles={vi.fn()} onOpenFile={vi.fn()} onOpenLiveArtifact={vi.fn()}
        onRenameFile={vi.fn()} onDeleteFile={vi.fn()} onDeleteFiles={vi.fn()} onUpload={vi.fn()}
        onUploadFiles={vi.fn()} onPaste={vi.fn()} onNewSketch={vi.fn()} />
    </NdscWorkspaceContext.Provider>,
  );
  await waitFor(() => expect(fetch).toHaveBeenCalledWith(
    '/api/projects/internal-design/preview-url?file=nested%2Fprototype.html', { cache: 'no-store' },
  ));
  expect(container.querySelector('.df-card-thumb iframe')).toBeNull();
  resolveScopedResponse(Response.json({ url: scopedDirectory + 'prototype.html' }));
  await waitFor(() => {
    const iframe = container.querySelector<HTMLIFrameElement>('.df-card-thumb iframe');
    expect(iframe?.srcdoc).toContain(`<base href="${new URL(scopedDirectory, location.href)}"`);
    expect(iframe?.srcdoc).toContain('./assets/app.js');
    expect(iframe?.getAttribute('sandbox')).toBe('allow-scripts allow-downloads');
  });
});
