import { describe, expect, it } from "vitest";

import { resolveEasyDesignDaemonEnv } from "../../src/easy-design/daemon-env.js";

describe("EasyDesign daemon environment", () => {
  it("forwards only the configured account origin", () => {
    expect(resolveEasyDesignDaemonEnv({
      OD_NDSC_AUTH_ORIGIN: " https://accounts.example.com ",
      OD_DATA_DIR: "/ignored",
      UNRELATED_SECRET: "not-forwarded",
    })).toEqual({ OD_NDSC_AUTH_ORIGIN: "https://accounts.example.com" });
  });

  it.each([undefined, "", " "])("does not forward an empty origin (%s)", (origin) => {
    expect(resolveEasyDesignDaemonEnv({ OD_NDSC_AUTH_ORIGIN: origin })).toEqual({});
  });
});
