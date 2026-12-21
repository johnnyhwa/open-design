import { buildNdsc, releaseNdsc } from "../src/easy-design/release.js";
import { releaseArguments } from "../src/easy-design/release-args.js";
import { buildWindowsInstaller } from "../src/easy-design/windows-installer.js";
import { checkWindowsReleaseSigning } from "../src/easy-design/windows-release-machine.js";

async function main() {
  const { os, options, nativeOnly, checkSigning, installerOnly } = releaseArguments(process.argv.slice(2));
  if (installerOnly) {
    delete process.env.CSC_LINK;
    delete process.env.WIN_CSC_LINK;
  }
  const result = checkSigning ? await checkWindowsReleaseSigning()
    : installerOnly ? await buildWindowsInstaller(options.dir)
    : nativeOnly ? await buildNdsc(os, options)
    : await releaseNdsc(os, options);
  console.log(JSON.stringify(result, null, 2));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
