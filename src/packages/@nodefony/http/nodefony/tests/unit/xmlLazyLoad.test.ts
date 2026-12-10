/// <reference types="node" />
import { execFile } from "node:child_process";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { beforeAll, describe, expect, it } from "vitest";

const run = promisify(execFile);

// La suite unit partage ses workers entre fichiers (`isolate: false`) : un
// fichier passé avant celui-ci a pu charger `xml2js` en analysant un corps XML,
// et le cache de `require` ne partirait pas vierge — rouge ou vert selon
// l'ordre des fichiers. Le constat se fait donc dans un process NEUF.
const probe = fileURLToPath(
  new URL("../support/xmlLazyLoadProbe.ts", import.meta.url),
);
const packageRoot = fileURLToPath(new URL("../../../", import.meta.url));

describe("xml2js — chargé au premier corps XML, jamais au démarrage (#928)", () => {
  let verdict: { before: boolean; after: boolean } = {
    before: true,
    after: true,
  };

  // Import à froid de la requête HTTP et de ses analyseurs : tout le graphe
  // du module, transpilé par tsx, d'où le délai.
  beforeAll(async () => {
    const { stdout } = await run(process.execPath, ["--import", "tsx", probe], {
      cwd: packageRoot,
    });
    const parsed: unknown = JSON.parse(stdout);
    if (
      typeof parsed === "object" &&
      parsed !== null &&
      "before" in parsed &&
      "after" in parsed &&
      typeof parsed.before === "boolean" &&
      typeof parsed.after === "boolean"
    ) {
      verdict = { before: parsed.before, after: parsed.after };
    } else {
      throw new Error(`sonde xml2js : sortie illisible — ${stdout}`);
    }
  }, 60_000);

  it("le cache partait vierge (témoin du décor)", () => {
    expect(verdict.before).toBe(false);
  });

  it("importer la requête HTTP et ses analyseurs de corps ne charge pas xml2js", () => {
    expect(verdict.after).toBe(false);
  });
});
