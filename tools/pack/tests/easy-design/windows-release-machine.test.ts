import { beforeEach, expect, it, vi } from "vitest";

import { readLocalReleaseProfile } from "@/easy-design/profile.js";
import { requireReleaseSigning } from "@/easy-design/signing-preflight.js";
import { checkWindowsReleaseSigning } from "@/easy-design/windows-release-machine.js";

vi.mock("@/easy-design/profile.js", () => ({ readLocalReleaseProfile: vi.fn() }));
vi.mock("@/easy-design/signing-preflight.js", () => ({ requireReleaseSigning: vi.fn() }));

beforeEach(() => {
  vi.resetAllMocks();
  vi.mocked(readLocalReleaseProfile).mockResolvedValue({
    target: "win-x64", platform: "win32", arch: "x64", version: "1.2.3",
    namespace: "ndsc-local", metadataUrl: "https://ndsc.example.test/releases/open-design/win-x64/latest/metadata.json",
    release: { product: "EasyDesign", releaseNotesUrl: "https://docs.popo.netease.com/example" },
  });
});

it("checks the target and signer without building or publishing", async () => {
  await expect(checkWindowsReleaseSigning()).resolves.toEqual({
    target: "win-x64", version: "1.2.3", signingPreflight: "passed",
  });
  expect(readLocalReleaseProfile).toHaveBeenCalledWith("win", "x64");
  expect(requireReleaseSigning).toHaveBeenCalledWith("win");
});

it("fails preflight when the signing account is not ready", async () => {
  vi.mocked(requireReleaseSigning).mockRejectedValueOnce(new Error("SignTool is unavailable"));
  await expect(checkWindowsReleaseSigning()).rejects.toThrow("SignTool is unavailable");
});
