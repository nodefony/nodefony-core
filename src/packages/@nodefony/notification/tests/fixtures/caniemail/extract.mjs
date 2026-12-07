// Fige un extrait des données de caniemail.com (MIT, © Rémi Parmentier) : la
// source du contrôle hors ligne d'un courriel (`checkEmail`).
//
// Usage :
//   mkdir -p tmp/scratch && curl -sSfL https://www.caniemail.com/api/data.json -o tmp/scratch/caniemail.json
//   node tests/fixtures/caniemail/extract.mjs tmp/scratch/caniemail.json
//   node tests/fixtures/caniemail/extract.mjs --embed   # régénère seulement la copie embarquée
//
// Écrit deux fichiers :
// - `support.json` à côté de ce script : pour chaque entrée css-*, html-* et
//   image-*, son titre (celui qu'affiche le contrôle HTML de Mailpit) et le
//   PIRE verdict de ses versions pour chaque messagerie, une lettre par
//   messagerie dans l'ordre de `clients` : y (pris), a (partiel), n (ignoré),
//   u (inconnu), « . » (non relevé). TOUTES les plateformes relevées sont gardées : le
//   contrôle de Mailpit juge sur toutes (SFR iOS, ProtonMail iOS…), un extrait
//   réduit rendait le banc hors Docker plus permissif que lui.
// - `nodefony/src/templates/emailClientSupport.ts`, la copie EMBARQUÉE dans le
//   paquet publié, réduite à ce que le contrôle consulte : les 48 plateformes
//   toujours, mais pour chaque entrée seulement « ignorée ou non » par chacune
//   (le titre n'est gardé que pour une entrée ignorée quelque part). Le banc
//   `emailClientSupport.test.ts` prouve que la réduction ne perd rien.
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE = path.join(here, "support.json");
const EMBEDDED = path.join(
  here,
  "..",
  "..",
  "..",
  "nodefony",
  "src",
  "templates",
  "emailClientSupport.ts",
);

/** Écrit la copie embarquée depuis l'extrait figé. */
async function writeEmbedded(extract) {
  const ignored = [];
  const supported = [];
  for (const [slug, { title, verdicts }] of Object.entries(extract.features)) {
    if (verdicts.includes("n")) {
      // Une lettre par messagerie : « n » ignorée, « . » sinon.
      const mask = verdicts.replace(/[^n]/g, ".");
      ignored.push(
        `    ${JSON.stringify(slug)}: [${JSON.stringify(title)}, ${JSON.stringify(mask)}],`,
      );
    } else {
      supported.push(`    ${JSON.stringify(slug)},`);
    }
  }
  const text = `// GÉNÉRÉ par tests/fixtures/caniemail/extract.mjs — ne pas éditer à la main.
import type { IEmailClientSupport } from "./checkEmail";

/**
 * Ce que chaque messagerie IGNORE en HTML et en CSS, selon caniemail.com —
 * la donnée du contrôle hors ligne d'un courriel (\`checkEmail\`).
 *
 * Données sous licence MIT, © Rémi Parmentier (caniemail.com) : l'attribution
 * voyage avec elles, dans le champ \`license\`.
 */
export const EMAIL_CLIENT_SUPPORT: IEmailClientSupport = {
  source: ${JSON.stringify(extract.source)},
  license: ${JSON.stringify(`${extract.license} — https://github.com/hteumeuleu/caniemail/blob/main/LICENSE`)},
  lastUpdate: ${JSON.stringify(extract.lastUpdate)},
  clients: [
${extract.clients.map((client) => `    ${JSON.stringify(client)},`).join("\n")}
  ],
  ignored: {
${ignored.join("\n")}
  },
  supported: [
${supported.join("\n")}
  ],
};
`;
  // Formaté comme le dépôt : une régénération ne produit que le vrai diff.
  const prettier = await import("prettier");
  const config = (await prettier.resolveConfig(EMBEDDED)) ?? {};
  writeFileSync(
    EMBEDDED,
    await prettier.format(text, { ...config, filepath: EMBEDDED }),
  );
  console.log(
    `${ignored.length} ignorées, ${supported.length} prises partout → ${EMBEDDED}`,
  );
}

if (process.argv[2] === "--embed") {
  await writeEmbedded(JSON.parse(readFileSync(FIXTURE, "utf8")));
  process.exit(0);
}

const source = process.argv[2];
if (source === undefined) {
  console.error(
    "usage : node extract.mjs <data.json de caniemail.com> | --embed",
  );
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

/** Du pire au meilleur : une messagerie vaut sa version la moins capable. */
const WORST_FIRST = ["n", "a", "u", "y"];

const features = {};
for (const entry of db.data) {
  if (!/^(css|html|image)-/.test(entry.slug)) continue;
  // TOUTES les versions relevées comptent, comme chez Mailpit : Outlook 2007
  // à 2019 restent en service, et la dernière version seule (Outlook 365)
  // rendait le contrôle plus permissif que lui (vécu : max-width).
  const verdicts = CLIENTS.map((client) => {
    const [family, platform] = client.split("/");
    const versions = entry.stats?.[family]?.[platform];
    if (versions === undefined) return ".";
    const letters = new Set(Object.values(versions).map(verdict));
    return WORST_FIRST.find((letter) => letters.has(letter)) ?? ".";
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
writeFileSync(FIXTURE, `${JSON.stringify(out, null, 1)}\n`);
console.log(`${Object.keys(features).length} entrées → ${FIXTURE}`);
await writeEmbedded(out);
