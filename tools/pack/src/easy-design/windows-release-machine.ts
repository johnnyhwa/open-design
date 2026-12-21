import { readLocalReleaseProfile } from "./profile.js";
import { requireReleaseSigning } from "./signing-preflight.js";

export async function checkWindowsReleaseSigning() {
  const { target, version } = await readLocalReleaseProfile("win", "x64");
  await requireReleaseSigning("win");
  return { target, version, signingPreflight: "passed" as const };
}
