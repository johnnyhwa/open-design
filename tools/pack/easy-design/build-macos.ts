import { buildLocalMacPackages } from "../src/easy-design/macos-local/build.js";

const args = process.argv.slice(2);
if (args.length === 1 && args[0] === "--help") {
  console.log("Usage: pnpm build:mac\nBuilds ARM64 and Intel EasyDesign DMG and NDSC ZIP packages on Apple Silicon.");
} else if (args.length !== 0) {
  console.error("Usage: pnpm build:mac");
  process.exitCode = 1;
} else {
  await buildLocalMacPackages().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  });
}
