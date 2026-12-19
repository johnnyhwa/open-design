import { buildNdsc } from "../src/easy-design/release.js";
import { releaseArguments } from "./args.js";

async function main() {
  const { os, options } = releaseArguments(process.argv.slice(2));
  const result = await buildNdsc(os, options);
  console.log(JSON.stringify(result, null, 2));
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
