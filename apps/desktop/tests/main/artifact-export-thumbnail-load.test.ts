import { runInNewContext } from "node:vm";
import { DESKTOP_ARTIFACT_CAPTURE_MODES } from "@open-design/sidecar-proto";
import { beforeEach, expect, it, vi } from "vitest";
import { exportArtifact } from "../../src/main/artifact-export.js";

const surface = vi.hoisted(() => ({
  loadURL: vi.fn(),
  executeJavaScript: vi.fn(),
}));

vi.mock("electron", () => ({
  BrowserWindow: class {
    loadURL = surface.loadURL;
    webContents = {
      executeJavaScript: surface.executeJavaScript,
      setWindowOpenHandler() {},
      on() {},
    };
    setContentSize() { throw new Error("Stop after loading"); }
    isDestroyed() { return false; }
    destroy() {}
  },
  dialog: {},
}));

beforeEach(() => {
  vi.resetAllMocks();
  surface.loadURL.mockResolvedValue(undefined);
});

it("loads large thumbnails as document content without changing the opaque data URL", async () => {
  const document = { open: vi.fn(), write: vi.fn(), close: vi.fn() };
  const context = { document };
  surface.executeJavaScript.mockImplementation(async (script: string) => runInNewContext(script, context));
  const html = `<html><head><title>Cover</title></head><body><!-- ${"{} []; ".repeat(150_000)} --></body></html>`;
  const result = await exportArtifact({
    html, captureMode: DESKTOP_ARTIFACT_CAPTURE_MODES.FIRST_VIEWPORT_THUMBNAIL,
    format: "image", title: "Cover", deck: false,
  });
  expect(result).toMatchObject({ ok: false, error: "Stop after loading" });
  expect(surface.loadURL).toHaveBeenCalledExactlyOnceWith("data:text/html;charset=utf-8,");
  expect(surface.executeJavaScript.mock.calls.length).toBeGreaterThan(3);
  expect(document.write).toHaveBeenCalledExactlyOnceWith(html);
  expect(document.close).toHaveBeenCalledOnce();
  expect(context).not.toHaveProperty("__odThumbnailHtml");
});

it("keeps the existing data URL load for small thumbnails", async () => {
  const html = "<html><head><title>Cover</title></head><body>Draft</body></html>";
  await exportArtifact({ html, captureMode: DESKTOP_ARTIFACT_CAPTURE_MODES.FIRST_VIEWPORT_THUMBNAIL,
    format: "image", title: "Cover", deck: false });
  expect(surface.loadURL).toHaveBeenCalledExactlyOnceWith(`data:text/html;charset=utf-8,${encodeURIComponent(html)}`);
  expect(surface.executeJavaScript).not.toHaveBeenCalled();
});
