// @vitest-environment node
import { JSDOM } from 'jsdom';
import { expect, it, vi } from 'vitest';
import { buildSrcdoc } from '../../src/runtime/srcdoc';

it('reports and locates saved link comments by their exact selector, independently of preview annotation IDs', async () => {
  const dom = new JSDOM('<main id="screen"><h2 data-od-id="local-title">Design title</h2><h2>Other title</h2></main>',
    { runScripts: 'outside-only', pretendToBeVisual: true });
  try {
    const win = dom.window;
    const postMessage = vi.fn();
    const parent = { postMessage };
    Object.defineProperty(win, 'parent', { value: parent });
    let y = 900;
    const target = win.document.querySelector('h2')!;
    const scroll = vi.fn(() => { y = 40; });
    Object.defineProperty(target, 'scrollIntoView', { value: scroll });
    Object.defineProperty(target, 'getBoundingClientRect', { value: () => ({ x: 20, y, width: 180, height: 32 }) });
    const script = buildSrcdoc('<body></body>', { selectionBridge: true })
      .match(/<script data-od-selection-bridge>([\s\S]*?)<\/script>/)?.[1];
    new win.Function(script!).call(win);
    const send = (data: unknown) => win.dispatchEvent(new win.MessageEvent('message', { data, source: parent as never }));
    const saved = { elementId: 'ndsc-link-comment', selector: '#screen > h2:nth-of-type(1)' };
    const ambiguous = { elementId: 'ndsc-ambiguous', selector: '#screen > h2' };
    const missing = { elementId: 'ndsc-missing', selector: '#old-screen > h2' };
    const invalid = { elementId: 'ndsc-invalid', selector: '#[' };
    const messages = () => postMessage.mock.calls.map(([message]) => message);
    send({ type: 'od:comment-mode', enabled: true, ndscShareAnchors: [saved, ambiguous, missing, invalid] });
    await vi.waitFor(() => {
      const report = messages().filter(message => message.type === 'od:comment-targets').at(-1);
      expect(report?.targets).toEqual(expect.arrayContaining([
        expect.objectContaining({ elementId: 'local-title' }),
        expect.objectContaining({ ...saved, position: { x: 20, y: 900, width: 180, height: 32 } }),
      ]));
      expect(report.targets.filter((entry: { elementId: string }) => entry.elementId.startsWith('ndsc-'))).toHaveLength(1);
    });
    send({ type: 'od:comment-active-target', ...saved, locate: true, requestId: 'link-comment' });
    expect(scroll).toHaveBeenCalledOnce();
    expect(messages()).toContainEqual(expect.objectContaining({
      ...saved, requestId: 'link-comment', type: 'od:comment-active-target-update',
      position: { x: 20, y: 40, width: 180, height: 32 },
    }));
    send({ type: 'od:comment-active-target', ...ambiguous, locate: true, requestId: 'ambiguous' });
    expect(scroll).toHaveBeenCalledOnce();
    expect(messages()).toContainEqual({ type: 'od:comment-location-missing', requestId: 'ambiguous' });
  } finally {
    dom.window.close();
  }
});
