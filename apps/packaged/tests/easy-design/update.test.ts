import { expect, it } from "vitest";

import { packagedUpdate } from "../../src/easy-design/update.js";

const official = { updateMetadataUrl: null };
const internal = { easyDesign: { product: "EasyDesign" as const }, updateMetadataUrl: "https://ndsc.example.test/path" };

it("cannot fall back to the public updater if an internal version loses its configuration", () => {
  expect(packagedUpdate(official, official)).toBeUndefined();
  expect(packagedUpdate(internal, official)).toEqual({ metadataUrl: null });
  expect(packagedUpdate(official, internal)).toEqual({ metadataUrl: null });
  expect(packagedUpdate(internal, { ...internal, updateMetadataUrl: "https://other.example/path" })).toEqual({ metadataUrl: null });
  expect(packagedUpdate(internal, internal)).toEqual({ metadataUrl: internal.updateMetadataUrl });
});
