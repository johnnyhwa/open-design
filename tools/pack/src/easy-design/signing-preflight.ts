import { execFile } from "node:child_process";
import { promisify } from "node:util";

import { resolveSigntoolPath, resolveWinSigningConfig } from "../win/sign.js";

const run = promisify(execFile);

export async function requireReleaseSigning(os: "mac" | "win") {
  if (os === "mac") {
    if (process.env.CSC_LINK?.trim()) return;
    const { stdout } = await run("/usr/bin/security", ["find-identity", "-v", "-p", "codesigning",
      ...(process.env.CSC_KEYCHAIN?.trim() ? [process.env.CSC_KEYCHAIN.trim()] : [])]);
    if (!/Developer ID Application:/.test(stdout)) {
      throw new Error("EasyDesign formal macOS builds need a valid Developer ID Application identity with its private key, or CSC_LINK");
    }
    return;
  }
  const { certificateSha1, signtoolPath } = resolveWinSigningConfig();
  const signtool = await resolveSigntoolPath(signtoolPath);
  await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    "if (-not (Get-Command -Name $env:OD_EASY_BUILD_SIGNTOOL -CommandType Application -ErrorAction SilentlyContinue)) { throw 'SignTool is unavailable; install the Windows SDK or set OD_WIN_SIGNTOOL_PATH' }; " +
    "$cert = Get-Item -LiteralPath ('Cert:\\CurrentUser\\My\\' + $env:OD_EASY_BUILD_SIGNER) -ErrorAction Stop; " +
    "if (-not $cert.HasPrivateKey -or $cert.NotBefore -gt (Get-Date) -or $cert.NotAfter -le (Get-Date)) { throw 'The signing certificate is invalid or has no private key' }"],
    { windowsHide: true, env: { ...process.env, OD_EASY_BUILD_SIGNER: certificateSha1, OD_EASY_BUILD_SIGNTOOL: signtool } });
}
