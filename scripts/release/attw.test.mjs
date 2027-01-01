import { describe, expect, it } from "vitest";
import { assetEntrypoints, countedProblems } from "./attw.mjs";

describe("attw — ce qui refuse un tarball", () => {
  it("écarte node10 et require(), quel que soit le champ qui les nomme", () => {
    expect(
      countedProblems([
        { kind: "NoResolution", resolutionKind: "node10" },
        { kind: "CJSResolvesToESM", resolutionKind: "node16-cjs" },
        { kind: "InternalResolutionError", resolutionOption: "node10" },
      ]),
    ).toEqual([]);
  });

  it("garde node16-ESM, bundler, et un problème sans résolution", () => {
    const kept = [
      { kind: "NoResolution", resolutionKind: "node16-esm" },
      { kind: "InternalResolutionError", resolutionOption: "node16" },
      { kind: "InternalResolutionError", resolutionOption: "bundler" },
      { kind: "FalseExportDefault" },
    ];
    expect(countedProblems(kept)).toEqual(kept);
  });

  it("un asset (cible nue, hors JSON) n'a pas de types à juger", () => {
    expect(
      assetEntrypoints({
        exports: {
          ".": { types: "./a.d.ts" },
          "./x.css": "./x.css",
          "./package.json": "./package.json",
        },
      }),
    ).toEqual(["./x.css"]);
  });
});
