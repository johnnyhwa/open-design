import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";

import { expect, it, vi } from "vitest";

import { resolveToolPackConfig } from "@/config/index.js";
import { buildCustomWinNsisInstaller } from "@/win/custom-installer.js";
import { resolveWinPaths } from "@/win/paths.js";

vi.mock("node:child_process", async (importOriginal) => {
  const original = await importOriginal<typeof import("node:child_process")>();
  const execFile = Object.assign(original.execFile.bind(null), {
    [promisify.custom]: async (_command: string, args: string[]) => {
      const output = args.find((arg) => arg.startsWith("/DOUTPUT_EXE="));
      if (output) await writeFile(output.slice("/DOUTPUT_EXE=".length), "installer");
      return { stdout: "", stderr: "" };
    },
  });
  return { ...original, execFile };
});
vi.mock("@/win/nsis.js", () => ({ ensureNsisPersianLanguageAlias: async () => {} }));

it("generates a branded NSIS installer that replaces the previous executable and launches EasyDesign", async () => {
  const root = await mkdtemp(join(tmpdir(), "easy-win-nsis-"));
  const host = Object.getOwnPropertyDescriptor(process, "platform");
  try {
    const config = {
      ...resolveToolPackConfig("win", { dir: root, namespace: "ndsc-local", appVersion: "1.2.3", portable: true, to: "nsis" }),
      easyDesign: { product: "EasyDesign", releaseNotesUrl: "https://docs.popo.netease.com/example", windowsInstallerOnly: true },
    } as const;
    const paths = resolveWinPaths(config);
    Object.defineProperty(process, "platform", { value: "win32" });
    await buildCustomWinNsisInstaller(config, paths);
    const script = await readFile(paths.installerScriptPath, "utf8");
    expect(script).toContain('Name "EasyDesign"');
    expect(script).toContain('VIProductVersion "1.2.3.0"');
    expect(script).toContain('InstallDir "$LOCALAPPDATA\\Programs\\EasyDesign"');
    expect(script).toContain('${ElseIf} ${FileExists} "$INSTDIR\\Open Design.exe"');
    expect(script).toContain('Rename "$INSTDIR\\Open Design.exe" "$INSTDIR\\EasyDesign.exe"');
    expect(script).toContain('!define MUI_FINISHPAGE_RUN "$INSTDIR\\EasyDesign.exe"');
    expect(script).toContain('CreateShortCut "$SMPROGRAMS\\EasyDesign.lnk" "$INSTDIR\\EasyDesign.exe"');
  } finally {
    if (host) Object.defineProperty(process, "platform", host);
    await rm(root, { force: true, recursive: true });
  }
});
