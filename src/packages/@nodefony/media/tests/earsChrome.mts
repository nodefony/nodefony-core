// Le coût d'une sortie binaurale par enceintes virtuelles (ADR D25, étape 2)
// dans le moteur audio de CHROME : la page `earsChromePage.ts`, bundlée par
// esbuild, rend hors ligne (le code de rendu du temps réel, sans la carte
// son) les enceintes virtuelles, la chaîne écrite en entier (matrice N → 16
// puis décodeur de D22) et une console avec et sans la sortie.
//
//   npx tsx frontend/src/tests/earsChrome.mts
//
// Avant de mesurer : la charge de la machine fausse tout (`uptime` ; sur le
// Mac de développement, la stack Docker peut la saturer). Le banc l'affiche.
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { findChrome, launchChrome } from "./headlessChrome.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(path.join(os.tmpdir(), "ears-chrome-"));
const bundle = path.join(dir, "page.js");
execFileSync(
  path.join(here, "../../../node_modules/.bin/esbuild"),
  [
    path.join(here, "earsChromePage.ts"),
    "--bundle",
    "--format=iife",
    `--outfile=${bundle}`,
    "--log-level=warning",
  ],
  { stdio: "inherit" },
);
writeFileSync(
  path.join(dir, "index.html"),
  '<!doctype html><meta charset="utf-8"><script src="page.js"></script>',
);
const load = (): string =>
  os
    .loadavg()
    .map((x) => x.toFixed(2))
    .join(" ");
const found = findChrome();
if (found.path === null) throw new Error(found.reason);
const chrome = await launchChrome(found.path, [
  "--allow-file-access-from-files",
]);
try {
  await chrome.cdp("Page.navigate", {
    url: "file://" + path.join(dir, "index.html"),
  });
  await new Promise((r) => setTimeout(r, 1500));
  console.log(chrome.product);
  console.log(`charge avant : ${load()} (${String(os.cpus().length)} cœurs)`);
  const r = await chrome.evaluate<Record<string, Record<string, unknown>>>(
    "window.__earsBench()",
    600_000,
  );
  console.log(`charge après : ${load()}`);
  for (const [k, v] of Object.entries(r))
    console.log(k.padEnd(14), JSON.stringify(v));
} finally {
  await chrome.close();
  rmSync(dir, { recursive: true, force: true });
}
