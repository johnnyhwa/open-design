import { parseArgs } from "node:util";

import { releaseNdsc } from "../src/easy-design/release.js";
import { buildWindowsInstaller } from "../src/easy-design/windows-installer.js";

async function main() {
  const { values } = parseArgs({ options: { dir: { type: "string" }, upload: { type: "boolean" } } });
  if (values.upload) {
    console.log(JSON.stringify(await releaseNdsc("win", { arch: "x64", dir: values.dir }), null, 2));
    return;
  }
  delete process.env.CSC_LINK;
  delete process.env.WIN_CSC_LINK;
  console.log(JSON.stringify(await buildWindowsInstaller(values.dir), null, 2));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
