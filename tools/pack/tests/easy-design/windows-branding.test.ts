import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";

import { ToolPackCache } from "@/cache/index.js";
import { resolveToolPackConfig } from "@/config/index.js";
import { winResources } from "@/resources/index.js";
import { runElectronBuilder } from "@/win/builder.js";
import { resolveEasyDesignWinIcon } from "@/win/easy-design/branding.js";
import { resolveWinPaths } from "@/win/paths.js";
import { copyWinIcon } from "@/win/resources.js";

const release = { product: "EasyDesign", releaseNotesUrl: "https://example.test/notes" } as const;

it("stages the multi-size Windows icon only for EasyDesign builds", async () => {
  const root = await mkdtemp(join(tmpdir(), "easy-design-icon-"));
  try {
    const paths = { winIconPath: join(root, "resources", "icon.ico") };
    const icon = resolveEasyDesignWinIcon("ndsc-local", release);
    expect(icon).toBeDefined();
    expect(resolveEasyDesignWinIcon("ndsc-local")).toBeUndefined();
    expect(resolveEasyDesignWinIcon("default", release)).toBeUndefined();
    await copyWinIcon(paths, icon);
    const bytes = await readFile(paths.winIconPath);
    expect(bytes).toEqual(await readFile(icon!));
    expect(bytes.readUInt16LE(2)).toBe(1);
    const frames = Array.from({ length: bytes.readUInt16LE(4) }, (_, index) => {
      const entry = 6 + index * 16;
      const pngOffset = bytes.readUInt32LE(entry + 12);
      const width = bytes.readUInt32BE(pngOffset + 16);
      expect(bytes.readUInt32BE(pngOffset + 20)).toBe(width);
      expect(bytes[entry] || 256).toBe(width);
      return width;
    });
    expect(frames).toEqual([16, 24, 32, 48, 64, 128, 256]);
    await copyWinIcon(paths);
    expect(await readFile(paths.winIconPath)).toEqual(await readFile(winResources.icon));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it("uses the staged icon bytes as an Electron build cache input", async () => {
  const root = await mkdtemp(join(tmpdir(), "easy-design-icon-cache-"));
  try {
    const config = resolveToolPackConfig("win", {
      dir: root, namespace: "ndsc-local", appVersion: "1.0.2", to: "dir",
    });
    const paths = resolveWinPaths(config);
    const stop = new Error("stop before invoking electron-builder");
    const readKey = async () => {
      let key: string | undefined;
      const cache = new ToolPackCache(config.roots.cacheRoot);
      cache.readHit = async ({ node }) => {
        key = node.key;
        throw stop;
      };
      await expect(runElectronBuilder(config, paths, cache, "packaged-app", async () => root, {
        key: "resources", resourceRoot: root,
      })).rejects.toBe(stop);
      expect(key).toBeDefined();
      return key;
    };
    await copyWinIcon(paths);
    const upstream = await readKey();
    await copyWinIcon(paths, resolveEasyDesignWinIcon("ndsc-local", release));
    const branded = await readKey();
    expect(branded).not.toBe(upstream);
    await writeFile(join(root, "unrelated.ico"), "not a builder input");
    expect(await readKey()).toBe(branded);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
