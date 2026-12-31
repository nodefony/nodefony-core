/**
 * Le budget d'une entrée porte sur ce que la page télécharge en l'important :
 * elle et ses imports statiques. Le code à la demande se lit à côté.
 *
 * @usage npm run test:tooling
 */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { measure } from "./size-check.mjs";

/** Texte que gzip ne réduit presque pas : `kb` Ko de source, reproductibles. */
const noise = (seed, kb) => {
  let out = "";
  for (let i = 0; out.length < kb * 1024; i++) {
    out += createHash("sha512").update(`${seed}${i}`).digest("base64");
  }
  return JSON.stringify(out.slice(0, kb * 1024));
};

describe("size-check — ce qu'une entrée fait télécharger", () => {
  let dir = "";
  const file = (name) => path.join(dir, name);
  const put = (name, code) => writeFileSync(file(name), code);

  beforeAll(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), "nf-size-check-"));
    put("deep.js", `export const deep = ${noise("deep", 8)};`);
    put("near.js", `export { deep } from "./deep.js";`);
    put("lazy.js", `export const lazy = ${noise("lazy", 60)};`);
    put("plain.js", `export { deep } from "./near.js";`);
    put(
      "split.js",
      `export { deep } from "./near.js";\nexport const load = () => import("./lazy.js");`,
    );
    put(
      "both.js",
      `import { lazy } from "./lazy.js";\nexport const size = () => lazy.length;\nexport const load = () => import("./lazy.js");`,
    );
    put(
      "nested.js",
      `export const load = () => import("./split.js");\nexport const own = 1;`,
    );
  });
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  it("ne compte pas un module chargé à la demande, et le rapporte à côté", async () => {
    const plain = await measure([file("plain.js")], 9, { wrap: false });
    const split = await measure([file("split.js")], 9, { wrap: false });
    expect(plain.lazyKB).toBe(0);
    expect(split.kb - plain.kb).toBeLessThan(1);
    expect(split.lazyKB).toBeGreaterThan(40);
  });

  it("compte les imports statiques à toute profondeur", async () => {
    const plain = await measure([file("plain.js")], 9, { wrap: false });
    expect(plain.kb).toBeGreaterThan(5);
  });

  it("compte un module importé AUSSI statiquement", async () => {
    const both = await measure([file("both.js")], 9, { wrap: false });
    expect(both.kb).toBeGreaterThan(40);
  });

  it("un import statique d'un morceau à la demande reste à la demande", async () => {
    const nested = await measure([file("nested.js")], 9, { wrap: false });
    expect(nested.kb).toBeLessThan(1);
    expect(nested.lazyKB).toBeGreaterThan(45);
  });

  it("mesuré au-dessus d'une base, le code à la demande n'entre pas non plus", async () => {
    const base = await measure([file("plain.js")], 9);
    const added = await measure([file("plain.js"), file("split.js")], 9);
    expect(added.kb - base.kb).toBeLessThan(1);
  });
});
