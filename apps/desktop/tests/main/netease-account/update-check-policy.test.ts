import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { DESKTOP_UPDATE_ACTIONS, SIDECAR_SOURCES } from "@open-design/sidecar-proto";
import { describe, expect, it, vi } from "vitest";

import { createNeteaseUpdateCheckPolicy } from "../../../src/main/netease-account/update-check-policy.js";
import { createDesktopUpdater } from "../../../src/main/updater.js";

const accountEnv = { OD_NDSC_AUTH_ORIGIN: "https://accounts.example.invalid" };
const discoverDaemonBaseUrl = async () => "http://127.0.0.1:8765";

describe("NDSC update check policy", () => {
  it("does not opt into the policy when the integration is not configured", () => {
    const request = vi.fn<typeof fetch>();
    expect(createNeteaseUpdateCheckPolicy(discoverDaemonBaseUrl, { env: {}, request })).toBeUndefined();
    expect(request).not.toHaveBeenCalled();
  });

  it.each(["disabled", "signed-out", "pending", "error"])(
    "allows updates for the explicit %s account state",
    async (state) => {
      const request = vi.fn<typeof fetch>(async () => Response.json({ state }));
      const canCheck = createNeteaseUpdateCheckPolicy(discoverDaemonBaseUrl, { env: accountEnv, request });
      expect(await canCheck?.()).toBe(true);
      expect(request).toHaveBeenCalledWith(new URL("http://127.0.0.1:8765/api/account/status"), {
        redirect: "error",
        signal: expect.any(AbortSignal),
      });
    },
  );

  it.each([
    () => new Response(null, { status: 503 }),
    () => new Response("not-json"),
    () => Response.json({ state: "unknown" }),
    () => { throw new Error("daemon unavailable"); },
  ])("pauses checks when the account state cannot be confirmed (%#)", async (respond) => {
    const request = vi.fn<typeof fetch>(async () => respond());
    const canCheck = createNeteaseUpdateCheckPolicy(discoverDaemonBaseUrl, { env: accountEnv, request });
    expect(await canCheck?.()).toBe(false);
  });

  it("blocks scheduled, manual and download-triggered feed lookups while signed in", async () => {
    const downloadRoot = await mkdtemp(join(tmpdir(), "od-ndsc-update-policy-"));
    try {
      let state = "signed-in";
      const metadataUrl = "https://releases.example.invalid/latest/metadata.json";
      const accountRequest = vi.fn<typeof fetch>(async () => Response.json({ state }));
      const releaseRequest = vi.fn<typeof fetch>(async () => Response.json({
        channel: "stable",
        stableVersion: "1.0.1",
        platforms: {
          mac: {
            arch: "arm64",
            enabled: true,
            artifacts: {
              dmg: { url: "https://releases.example.invalid/update.dmg", sha256: "0".repeat(64) },
            },
          },
        },
      }));
      const updater = createDesktopUpdater(
        {
          arch: "arm64",
          currentVersion: "1.0.0",
          downloadRoot,
          env: { OD_UPDATE_METADATA_URL: metadataUrl, OD_UPDATE_AUTO_DOWNLOAD: "0" },
          platform: "darwin",
          source: SIDECAR_SOURCES.PACKAGED,
        },
        {
          canCheckForUpdates: createNeteaseUpdateCheckPolicy(discoverDaemonBaseUrl, { env: accountEnv, request: accountRequest }),
          fetch: releaseRequest,
          logger: { error: vi.fn(), warn: vi.fn() },
        },
      );

      const paused = { enabled: false, state: "idle" };
      expect(await updater.checkForUpdates({ trigger: "silent" })).toMatchObject(paused);
      expect(await updater.handle(DESKTOP_UPDATE_ACTIONS.CHECK)).toMatchObject(paused);
      expect(await updater.downloadUpdate()).toMatchObject(paused);
      expect(releaseRequest).not.toHaveBeenCalled();

      state = "signed-out";
      expect(await updater.checkForUpdates({ trigger: "silent" })).toMatchObject({
        enabled: true,
        state: "available",
        availableVersion: "1.0.1",
      });
      expect(releaseRequest).toHaveBeenCalledTimes(1);

      state = "signed-in";
      expect(await updater.checkForUpdates({ trigger: "manual" })).toMatchObject(paused);
      expect(releaseRequest).toHaveBeenCalledTimes(1);
      expect(accountRequest).toHaveBeenCalledTimes(5);
    } finally {
      await rm(downloadRoot, { recursive: true, force: true });
    }
  });
});
