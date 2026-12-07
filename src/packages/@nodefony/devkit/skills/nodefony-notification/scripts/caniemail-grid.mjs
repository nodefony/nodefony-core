#!/usr/bin/env node
/**
 * Régénère la grille « dernier verdict » de caniemail.com en Markdown — celle de
 * `references/rendu.md` : une ligne par propriété, une colonne par messagerie.
 *
 * Les données (licence MIT, © Rémi Parmentier) se lisent sur l'API publique ; le
 * script ne fait qu'une requête, et aucune donnée de l'application ne part.
 * Une cellule rend le DERNIER verdict publié pour la messagerie : ✅ pris,
 * 🟡 partiel, ❌ ignoré, · non relevé.
 *
 * `@usage` node node_modules/@nodefony/devkit/skills/nodefony-notification/scripts/caniemail-grid.mjs
 * `@usage` node node_modules/@nodefony/devkit/skills/nodefony-notification/scripts/caniemail-grid.mjs --data data.json "border-radius" "@media"
 * `@option` --data lire un `data.json` déjà téléchargé au lieu de l'API (hors ligne)
 * `@output` la grille Markdown sur la sortie standard ; un titre inconnu est nommé sur la sortie d'erreur
 */
import { readFileSync } from "node:fs";

const API = "https://www.caniemail.com/api/data.json";

/** Messageries de la grille : famille, plateforme, libellé. */
const CLIENTS = [
  ["gmail", "desktop-webmail", "Gmail web"],
  ["gmail", "android", "Gmail Android"],
  ["gmail", "ios", "Gmail iOS"],
  ["apple-mail", "ios", "Apple iOS"],
  ["apple-mail", "macos", "Apple macOS"],
  ["outlook", "windows", "Outlook Windows"],
  ["outlook", "outlook-com", "Outlook.com"],
  ["yahoo", "desktop-webmail", "Yahoo"],
  ["samsung-email", "android", "Samsung"],
  ["thunderbird", "macos", "Thunderbird"],
  ["orange", "desktop-webmail", "Orange"],
  ["free-fr", "desktop-webmail", "Free"],
  ["sfr", "desktop-webmail", "SFR"],
  ["laposte", "desktop-webmail", "La Poste"],
  ["protonmail", "desktop-webmail", "Proton"],
];

/** Lignes de la grille, par titre caniemail — celles qui changent un geste. */
const DEFAULT_TITLES = [
  "<style> element",
  "@media",
  "@media (prefers-color-scheme)",
  "color-scheme CSS property",
  "color-scheme meta tag",
  "!important keyword",
  "padding",
  "margin",
  "width property",
  "max-width",
  "height property",
  "border",
  "border-radius",
  "background-color",
  "background-image",
  "linear-gradient()",
  "box-shadow",
  "rgb()",
  "rgba()",
  "opacity",
  "CSS Variables (Custom Properties)",
  "rem unit",
  "display",
  "display:flex",
  "display:grid",
  "float",
  "position",
  "text-align",
  "vertical-align",
  "line-height",
  "letter-spacing",
  "text-transform",
  "white-space",
  "@font-face",
  ":hover",
  "align attribute",
  "valign attribute",
  "width attribute",
  "cellpadding attribute",
  "role attribute",
  "aria-hidden attribute",
  "SVG image format",
  "webP image format",
];

/**
 * Lit les arguments : `--data <fichier>` facultatif, puis des titres.
 *
 * @param argv - arguments de la ligne de commande, sans `node` ni le script
 * @returns le fichier de données éventuel et les titres demandés
 */
function parseArgs(argv) {
  let dataFile = null;
  const titles = [];
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--data") dataFile = argv[++i] ?? null;
    else titles.push(argv[i]);
  }
  return { dataFile, titles: titles.length > 0 ? titles : DEFAULT_TITLES };
}

/**
 * Traduit un verdict caniemail (`y`, `a #1`, `n`, `u`) en symbole.
 *
 * @param value - verdict brut, notes comprises
 * @returns le symbole de la cellule
 */
function symbol(value) {
  const head = String(value)[0];
  if (head === "y") return "✅";
  if (head === "a") return "🟡";
  if (head === "n") return "❌";
  return "?";
}

/**
 * Rend la cellule d'une messagerie : son verdict le plus récent.
 *
 * @param entry - une entrée de `data.json`
 * @param family - famille de messagerie (`gmail`, `outlook`…)
 * @param platform - plateforme (`ios`, `windows`…)
 * @returns le symbole, ou `·` si la messagerie n'est pas relevée
 */
function cell(entry, family, platform) {
  const versions = entry.stats?.[family]?.[platform];
  if (!versions) return "·";
  const keys = Object.keys(versions);
  return keys.length === 0 ? "·" : symbol(versions[keys[keys.length - 1]]);
}

const { dataFile, titles } = parseArgs(process.argv.slice(2));
const db = dataFile
  ? JSON.parse(readFileSync(dataFile, "utf8"))
  : await fetch(API).then((r) => {
      if (!r.ok) throw new Error(`${API} a répondu ${r.status}`);
      return r.json();
    });

const byTitle = new Map(db.data.map((d) => [d.title, d]));
const lines = [
  `| Propriété | ${CLIENTS.map((c) => c[2]).join(" | ")} |`,
  `| --- | ${CLIENTS.map(() => ":-:").join(" | ")} |`,
];
let missing = 0;
for (const title of titles) {
  const entry = byTitle.get(title);
  if (!entry) {
    console.error(`absent de caniemail : ${title}`);
    missing++;
    continue;
  }
  const cells = CLIENTS.map(([family, platform]) =>
    cell(entry, family, platform),
  );
  lines.push(`| \`${title}\` | ${cells.join(" | ")} |`);
}
console.log(lines.join("\n"));
if (db.last_update_date)
  console.error(`données caniemail du ${db.last_update_date}`);
process.exitCode = missing > 0 ? 1 : 0;
