import { buildNdsc, releaseNdsc } from "../src/easy-design/release.js";
import { releaseArguments } from "./args.js";

async function main() {
  const { os, options, nativeOnly } = releaseArguments(process.argv.slice(2));
  const result = nativeOnly ? await buildNdsc(os, options) : await releaseNdsc(os, options);
  console.log(JSON.stringify(result, null, 2));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
