import { describe, expect, it } from "vitest";

import { internalDaemonEnvironment, readInternalRelease } from "../../src/easy-design/release.js";
import { resolveEasyDesignDesktopBrand } from "../../src/easy-design/branding.js";

const notes = "https://docs.popo.netease.com/team/pc/sample/pageDetail/0123456789abcdef0123456789abcdef";
const release = { product: "EasyDesign", releaseNotesUrl: notes } as const;

describe("packaged release identity", () => {
  it("keeps unmarked packages unchanged", () => {
    expect(readInternalRelease(undefined, "default")).toBeUndefined();
    expect(resolveEasyDesignDesktopBrand("win32", "ndsc-local", "Open Design")).toBeUndefined();
    expect(internalDaemonEnvironment(undefined)).toEqual({});
  });

  it("rejects corrupt or unrelated release-note profiles", () => {
    expect(() => readInternalRelease(null, "ndsc-local")).toThrow();
    expect(() => readInternalRelease({ ...release, releaseNotesUrl: "https://elsewhere.example/" }, "ndsc-local")).toThrow();
    expect(() => readInternalRelease({ ...release, releaseNotesUrl: "https://user@docs.popo.netease.com/" }, "ndsc-local")).toThrow();
    expect(() => readInternalRelease(release, "default")).toThrow();
  });

  it("passes the validated notes and uses the internal product name on Windows", () => {
    expect(readInternalRelease(release, "ndsc-local")).toEqual(release);
    expect(internalDaemonEnvironment(release)).toMatchObject({ OD_EASY_DESIGN_NOTES_URL: notes });
    expect(resolveEasyDesignDesktopBrand("win32", "ndsc-local", "Open Design", release))
      .toEqual({ windowTitle: "EasyDesign", useBundleIcon: false });
  });

  it("serves an empty What's New document without network access for EasyDesign", async () => {
    const source = internalDaemonEnvironment(release).OD_WHATS_NEW_URL;
    expect(source).toMatch(/^data:application\/json,/);
    const response = await fetch(source ?? "");
    expect(await response.json()).toEqual({});
  });

  it("uses the allowlisted account origin after launch from Finder", () => {
    const authOrigin = "https://ndsc.example.test";
    const configured = readInternalRelease({ ...release, authOrigin }, "ndsc-local");
    expect(internalDaemonEnvironment(configured)).toMatchObject({
      OD_EASY_DESIGN_NOTES_URL: notes, OD_NDSC_AUTH_ORIGIN: authOrigin,
    });
    expect(() => readInternalRelease({ ...release, authOrigin: authOrigin + "/path" }, "ndsc-local")).toThrow();
  });
});
