import { describe, expect, it } from "vitest";

import { resolveEasyDesignDesktopBrand } from "../../src/easy-design/branding.js";

describe("EasyDesign packaged desktop branding", () => {
  it("uses the macOS bundle icon and product name", () => {
    expect(resolveEasyDesignDesktopBrand("darwin", "ndsc-local", "EasyDesign")).toEqual({
      useBundleIcon: true,
      windowTitle: "EasyDesign",
    });
  });

  it("leaves other platforms and app identities alone", () => {
    expect(resolveEasyDesignDesktopBrand("darwin", "ndsc-local", "Open Design Beta")).toBeUndefined();
    expect(resolveEasyDesignDesktopBrand("darwin", "default", "EasyDesign")).toBeUndefined();
    expect(resolveEasyDesignDesktopBrand("win32", "ndsc-local", "EasyDesign")).toBeUndefined();
  });
});
