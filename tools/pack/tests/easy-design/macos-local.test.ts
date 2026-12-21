import { expect, it } from "vitest";

import { snapshotFiles } from "@/easy-design/macos-local/build.js";

it("keeps local working files but excludes deletions, duplicates, and build output", () => {
  const paths = [
    "package.json",
    "old.ts",
    "package.json",
    "tools/pack/easy-design/new file.ts",
    ".tmp/bundle.zip",
    ".tmp-other/retained.ts",
  ];
  expect(snapshotFiles(paths.join("\0"), "old.ts\0", ".tmp")).toEqual([
    "package.json",
    "tools/pack/easy-design/new file.ts",
    ".tmp-other/retained.ts",
  ]);
});
