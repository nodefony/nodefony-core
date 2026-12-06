// Fige un extrait des données de caniemail.com (MIT, © Rémi Parmentier) pour
// le banc hors Docker des composants de courriel (`emailComponents.test.ts`).
//
// Usage :
//   mkdir -p tmp/scratch && curl -sSfL https://www.caniemail.com/api/data.json -o tmp/scratch/caniemail.json
//   node tests/fixtures/caniemail/extract.mjs tmp/scratch/caniemail.json
//
// Écrit `support.json` à côté de ce script : pour chaque entrée css-*, html-*
// et image-*, son titre (celui qu'affiche le contrôle HTML de Mailpit) et le
// DERNIER verdict publié pour chaque messagerie, une lettre par messagerie
// dans l'ordre de `clients` : y (pris), a (partiel), n (ignoré), u (inconnu),
// « . » (non relevé). TOUTES les plateformes relevées sont gardées : le
// contrôle de Mailpit juge sur toutes (SFR iOS, ProtonMail iOS…), un extrait
// réduit rendait le banc hors Docker plus permissif que lui.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const source = process.argv[2];
if (source === undefined) {
  console.error("usage : node extract.mjs <data.json de caniemail.com>");
  process.exit(64);
}
const db = JSON.parse(readFileSync(source, "utf8"));

/** Chaque couple messagerie/plateforme relevé quelque part, en ordre stable. */
const CLIENTS = [
  ...new Set(
    db.data.flatMap((entry) =>
      Object.entries(entry.stats ?? {}).flatMap(([family, platforms]) =>
        Object.keys(platforms).map((platform) => `${family}/${platform}`),
      ),
    ),
  ),
].sort();

const verdict = (value) => {
  if (value === undefined) return ".";
  const letter = String(value).trim().charAt(0);
  return "yanu".includes(letter) ? letter : "u";
};

const features = {};
for (const entry of db.data) {
  if (!/^(css|html|image)-/.test(entry.slug)) continue;
  const verdicts = CLIENTS.map((client) => {
    const [family, platform] = client.split("/");
    const versions = entry.stats?.[family]?.[platform];
    if (versions === undefined) return ".";
    const keys = Object.keys(versions);
    return verdict(versions[keys[keys.length - 1]]);
  }).join("");
  features[entry.slug] = { title: entry.title, verdicts };
}

const out = {
  source: "https://www.caniemail.com/api/data.json",
  license: "MIT — © Rémi Parmentier, caniemail.com",
  lastUpdate: db.last_update_date,
  clients: CLIENTS,
  features,
};
const target = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "support.json",
);
writeFileSync(target, `${JSON.stringify(out, null, 1)}\n`);
console.log(`${Object.keys(features).length} entrées → ${target}`);
