import { describe, expect, it, vi } from "vitest";

import { internalSource } from "../../../src/main/easy-design/source.js";

const origin = "https://ndsc.example.test";
const base = origin + "/releases/open-design/mac-arm64/";
const url = base + "latest/metadata.json";

describe("EasyDesign update transport", () => {
  it("uses the embedded source and preserves Range while blocking redirects", async () => {
    const request = vi.fn<typeof fetch>().mockImplementation(async () => Response.json({}));
    const policy = internalSource(url, "darwin", "arm64", request);
    expect(policy.env).toMatchObject({ OD_UPDATE_METADATA_URL: url, OD_UPDATE_CHECK_INITIAL_DELAY_MS: "5000",
      OD_UPDATE_CHECK_INTERVAL_MS: "1800000", OD_UPDATE_AUTO_DOWNLOAD: "1", OD_UPDATE_AUTO_OPEN: "0" });
    await policy.readMetadata();
    await policy.fetch(new Request(base + "1.0.1/payload.zip", { headers: { range: "bytes=3-" } }));
    expect(request).toHaveBeenNthCalledWith(1, expect.objectContaining({ url, redirect: "error", credentials: "omit" }));
    expect(request.mock.calls[1][0]).toBeInstanceOf(Request);
    expect((request.mock.calls[1][0] as Request).headers.get("range")).toBe("bytes=3-");
    request.mockResolvedValueOnce(Response.redirect("https://elsewhere.example/"));
    await expect(policy.readMetadata()).rejects.toThrow(/redirect/i);
  });

  it.each([
    null, "https://open-design.ai/releases/open-design/mac-arm64/latest/metadata.json",
    "https://releases.open-design.ai/releases/open-design/mac-arm64/latest/metadata.json",
    url.replace("mac-arm64", "mac-x64"), url.replace("https:", "http:"), url.replace("https://", "https://user@"),
  ])("disables updates rather than falling back for %s", async (source) => {
    const request = vi.fn<typeof fetch>();
    const policy = internalSource(source, "darwin", "arm64", request);
    expect(policy.env.OD_UPDATE_ENABLED).toBe("0");
    await expect(policy.readMetadata()).rejects.toThrow(/source/i);
    await expect(policy.fetch(url)).rejects.toThrow(/source/i);
    expect(request).not.toHaveBeenCalled();
  });

  it("rejects out-of-scope files before network access", async () => {
    const request = vi.fn<typeof fetch>();
    const policy = internalSource(url, "darwin", "arm64", request);
    for (const target of [url.replace("ndsc.example.test", "elsewhere.example"), base + "1.0.1/payload.7z",
      base + "1.0.1/EasyDesign-1.0.2-arm64.dmg", base + "1.0.1/payload.zip?token=no", base + "latest/payload.zip"]) {
      await expect(policy.fetch(target)).rejects.toThrow(/source/i);
    }
    expect(request).not.toHaveBeenCalled();
  });

  it("classifies malformed metadata separately from a network error", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response("<html>"))
      .mockRejectedValueOnce(new Error("offline"));
    const policy = internalSource(url, "darwin", "arm64", request);
    await expect(policy.readMetadata()).resolves.toEqual({});
    await expect(policy.readMetadata()).rejects.toThrow("offline");
  });
});
