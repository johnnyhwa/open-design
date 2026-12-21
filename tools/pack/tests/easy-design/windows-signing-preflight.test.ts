import { expect, it, vi } from "vitest";

import { requireReleaseSigning } from "@/easy-design/signing-preflight.js";
import { resolveSigntoolPath, resolveWinSigningConfig } from "@/win/sign.js";

const { run } = vi.hoisted(() => ({ run: vi.fn() }));
vi.mock("node:child_process", async () => {
  const { promisify } = await import("node:util");
  return { execFile: Object.assign(() => undefined, { [promisify.custom]: run }) };
});
vi.mock("@/win/sign.js", () => ({ resolveWinSigningConfig: vi.fn(), resolveSigntoolPath: vi.fn() }));

it("probes SignTool and the current account's certificate before running a Windows release", async () => {
  const certificateSha1 = "A".repeat(40);
  const signtoolPath = "C:\\Program Files\\Windows Kits\\signtool.exe";
  vi.mocked(resolveWinSigningConfig).mockReturnValue({
    certificateSha1, signtoolPath, digestAlgorithm: "sha256", timestampAlgorithm: "sha256",
    timestampUrl: "https://timestamp.example.test",
  });
  vi.mocked(resolveSigntoolPath).mockResolvedValue(signtoolPath);
  run.mockResolvedValue({ stdout: "", stderr: "" });

  await requireReleaseSigning("win");

  expect(run).toHaveBeenCalledExactlyOnceWith("powershell.exe", [
    "-NoProfile", "-NonInteractive", "-Command",
    expect.stringContaining("Get-Command -Name $env:OD_EASY_BUILD_SIGNTOOL -CommandType Application"),
  ], {
    windowsHide: true,
    env: expect.objectContaining({ OD_EASY_BUILD_SIGNER: certificateSha1, OD_EASY_BUILD_SIGNTOOL: signtoolPath }),
  });
  expect(run.mock.calls[0]?.[1][3]).toContain("$cert.HasPrivateKey");
});
