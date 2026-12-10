/// <reference types="node" />
/**
 * Sonde de `xmlLazyLoad.test.ts`, lancée dans un process NEUF (`node --import tsx`).
 *
 * La suite unit partage ses workers entre fichiers (`isolate: false`) : un test
 * antérieur qui analyse un corps XML a déjà inscrit `xml2js` au cache de
 * `require`, et l'import de la requête n'est plus réévalué. Seul un process
 * vierge dit si importer la requête HTTP charge l'analyseur XML.
 *
 * Écrit sur stdout `{"before":bool,"after":bool}` : `xml2js` au cache avant puis
 * après l'import de la requête et de ses analyseurs de corps.
 */
import "reflect-metadata";
import { createRequire } from "node:module";

// `xml2js` est un module CommonJS : chargé, il s'inscrit au cache de `require`,
// que ce soit par `require` ou par un `import` ESM.
const require = createRequire(import.meta.url);
const xml2jsEntry = require.resolve("xml2js");

const before = xml2jsEntry in require.cache;
await import("../../src/context/http/parser.js");
await import("../../src/context/http/Request.js");
const after = xml2jsEntry in require.cache;

process.stdout.write(JSON.stringify({ before, after }));
