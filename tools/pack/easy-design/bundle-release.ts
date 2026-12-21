import { bundleNdsc } from "../src/easy-design/release.js";
import { releaseArguments } from "../src/easy-design/release-args.js";

async function main() {
  const { os, options, receipt } = releaseArguments(process.argv.slice(2), true);
  if (typeof receipt !== "string") throw new Error("Missing native build receipt");
  const result = await bundleNdsc(os, options, receipt);
  console.log(JSON.stringify(result, null, 2));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
