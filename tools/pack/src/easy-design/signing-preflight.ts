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
  await resolveSigntoolPath(signtoolPath);
  await run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command",
    "$cert = Get-Item ('Cert:\\CurrentUser\\My\\' + $env:OD_EASY_BUILD_SIGNER) -ErrorAction Stop; if (-not $cert.HasPrivateKey -or $cert.NotBefore -gt (Get-Date) -or $cert.NotAfter -le (Get-Date)) { throw 'The signing certificate is invalid or has no private key' }"],
    { windowsHide: true, env: { ...process.env, OD_EASY_BUILD_SIGNER: certificateSha1 } });
}
