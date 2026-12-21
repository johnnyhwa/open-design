import { link, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

import { buildNdsc, bundleNdsc } from "../src/easy-design/release.js";

const [output, working] = process.argv.slice(2);
if (!output || !working || (process.arch !== "arm64" && process.arch !== "x64")) {
  throw new Error("Expected output and working directories on a supported Mac architecture");
}

const options = { arch: process.arch, dir: working, macAdhoc: true };
const native = await buildNdsc("mac", options);
const installer = join(output, basename(native.installer));
await link(native.installer, installer);

try {
  const { archive } = await bundleNdsc("mac", options, native.receipt);
  const upload = join(output, archive.name);
  await link(archive.path, upload);
  await rm(dirname(native.receipt), { recursive: true, force: true });
  console.log(JSON.stringify({ arch: process.arch, installer, upload }, null, 2));
} catch (error) {
  throw new Error(`Could not bundle ${process.arch}; original artifacts retained at ${native.receipt}`, { cause: error });
}
