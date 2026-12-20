// Le gain AFV (son qui suit l'image, ADR D18 F7) rendu par le moteur audio
// de CHROME : la page `afvChromePage.ts`, bundlée par esbuild, rejoue les cas
// des tests unitaires (node-web-audio-api) et ajoute ce que seul Chrome
// tranche — départ en retard, 2 000 reposes (timeline bornée), coût par bloc.
//
//   npx tsx frontend/src/tests/afvChrome.mts
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { findChrome, launchChrome } from "./headlessChrome.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const dir = mkdtempSync(path.join(os.tmpdir(), "afv-chrome-"));
const bundle = path.join(dir, "page.js");
execFileSync(
  path.join(here, "../../../node_modules/.bin/esbuild"),
  [
    path.join(here, "afvChromePage.ts"),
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
  const r = await chrome.evaluate<Record<string, Record<string, unknown>>>(
    "window.__afvBench()",
    300_000,
  );
  for (const [k, v] of Object.entries(r))
    console.log(k.padEnd(20), JSON.stringify(v));
} finally {
  await chrome.close();
  rmSync(dir, { recursive: true, force: true });
}
