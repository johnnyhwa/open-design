import { parseArgs } from "node:util";

import { buildWindowsInstaller } from "../src/easy-design/windows-installer.js";

async function main() {
  const { values } = parseArgs({ options: { dir: { type: "string" } } });
  delete process.env.CSC_LINK;
  delete process.env.WIN_CSC_LINK;
  console.log(JSON.stringify(await buildWindowsInstaller(values.dir), null, 2));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
