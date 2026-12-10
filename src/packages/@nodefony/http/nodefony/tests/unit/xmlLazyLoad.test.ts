/// <reference types="node" />
import { createRequire } from "node:module";
import { beforeAll, describe, expect, it } from "vitest";

// `xml2js` est un module CommonJS : chargé, il s'inscrit au cache de
// `require`, que ce soit par `require` ou par un `import` ESM. Le fichier de
// test tourne dans son propre process : le cache part vierge.
const require = createRequire(import.meta.url);
const xml2jsEntry = require.resolve("xml2js");
const xml2jsLoaded = (): boolean => xml2jsEntry in require.cache;

describe("xml2js — chargé au premier corps XML, jamais au démarrage (#928)", () => {
  let loadedBeforeImport = true;

  // Import à froid de la requête HTTP et de ses analyseurs : tout le graphe
  // du module, d'où le délai.
  beforeAll(async () => {
    loadedBeforeImport = xml2jsLoaded();
    await import("../../src/context/http/parser.js");
    await import("../../src/context/http/Request.js");
  }, 60_000);

  it("le cache partait vierge (témoin du décor)", () => {
    expect(loadedBeforeImport).toBe(false);
  });

  it("importer la requête HTTP et ses analyseurs de corps ne charge pas xml2js", () => {
    expect(xml2jsLoaded()).toBe(false);
  });
});
