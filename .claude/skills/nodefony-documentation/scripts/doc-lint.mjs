#!/usr/bin/env node
// doc-lint.mjs — Definition of Done mécanique pour la doc Nodefony.
// Une page ne peut être marquée ✅ que si elle PASSE ce linter.
// Usage : node doc-lint.mjs /tmp/corpus/*.md
import fs, { readFileSync, existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { resoudreCorpus, instructionsDe } from "./corpus.mjs";
import { indexerIdentifiants, symbolesFantomes } from "./symboles.mjs";
import { defautsDesFigures } from "./figures.mjs";
import { exampleDefects } from "./examples.mjs";
import { fenceDefects } from "./fences.mjs";
import { SYMBOL_ANCHOR_RE } from "./anchor-context.mjs";
import { inspectDocImages } from "../../../../scripts/site/lib/doc-images.mjs";
import { translationParityDefects } from "./translation-parity.mjs";

// Les compteurs sont des ARTEFACTS régénérables (gen-counters.mjs) → tmp/scratch/doc-work/.
import { execSync } from "node:child_process";
const REPO = execSync("git rev-parse --show-toplevel", {
  encoding: "utf8",
}).trim();
const COVERAGE = path.join(REPO, "tmp/scratch/doc-work/coverage");
// `--instructions` ne garde que le régime des `CLAUDE.md`/`MEMORY.md`. La forge
// en a besoin : son étage « pages publiées » reçoit une liste que
// `build-docs-site.mjs --list` produit, et les fichiers d'instructions n'en font
// PAS partie — brancher le contrôle sans ce drapeau l'aurait laissé ne jamais
// tourner, ce qui est la façon la plus discrète de n'avoir aucun gate.
const seulementInstructions = process.argv.includes("--instructions");
// `--published` juge le corpus PUBLIÉ — celui que garde la forge. Sur le dépôt
// entier, le contrôle échoue à juste titre sur des documents de pilotage (livre
// blanc, plan de release) qui ne suivent pas ce standard : un `npm run doc:lint`
// rouge par construction n'apprend qu'à être ignoré. Le périmètre est DIT par
// `build-docs-site.mjs --list`, jamais recopié ici — une seconde règle de
// publication divergerait de la première en silence.
const seulementPubliees = process.argv.includes("--published");
const cibles = process.argv
  .slice(2)
  .filter((a) => a !== "--instructions" && a !== "--published");
// `--help` n'est pas une page : lu comme telle, il rendait « FICHIER ABSENT ».
if (process.argv.includes("--help")) {
  console.log(
    "usage: node doc-lint.mjs <fichier.md|dossier ...> | --published [--instructions]",
  );
  process.exit(0);
}
// Une option inconnue est refusée, jamais prise pour un chemin.
const inconnue = cibles.find((a) => a.startsWith("--"));
if (inconnue) {
  console.error(`doc-lint : option inconnue « ${inconnue} »`);
  process.exit(2);
}
if (!cibles.length && !seulementPubliees) {
  console.error(
    "usage: node doc-lint.mjs <fichier.md|dossier ...> | --published",
  );
  process.exit(2);
}

const pagesPubliees = () =>
  execSync(
    `"${process.execPath}" "${path.join(REPO, "scripts", "site", "build-docs-site.mjs")}" --list`,
    { cwd: REPO, encoding: "utf8" },
  )
    .split(/\r?\n/u)
    .filter(Boolean)
    .map((p) => path.relative(process.cwd(), path.join(REPO, p)));

let publishedPaths = null;
const publishedSet = () =>
  (publishedPaths ??= new Set(pagesPubliees().map((p) => path.resolve(p))));

const files = seulementInstructions
  ? []
  : seulementPubliees
    ? [...pagesPubliees(), ...resoudreCorpus(cibles)]
    : resoudreCorpus(cibles);
if (!files.length && !seulementInstructions) {
  console.error(`aucune page .md sous : ${cibles.join(", ")}`);
  process.exit(2);
}

// Sections obligatoires (regex sur les titres H2, insensible casse/accents partiels).
// `(?:\S+\s+)?` tolère l'icône de section canonique (standard §6-ergo n°8 : `## 🚀 Démarrage…`).
//
// Un HUB (`index.md`) n'est pas une page de brique : il ORIENTE (parcours guidés + catalogue en
// cards) au lieu d'expliquer un concept. Lui réclamer Lexique/Pièges/Tests/ancres produirait du
// remplissage — exactement ce que le standard interdit. Il a donc ses propres exigences (§8bis-index).
const REQUIRED_HUB = [
  {
    // Un hub doit offrir un POINT DE DÉPART, pas forcément une section : il peut
    // porter les parcours lui-même (titre) ou mener à la page qui les porte.
    key: "point de départ (parcours guidés, ou lien vers la page qui les porte)",
    re: /^#{1,2}\s+(?:\S+\s+)?Par o[uù] commencer|demarrer\.md/im,
  },
  // Catalogue : soit des cards déclaratives (bloc de fence `nodefony-cards`),
  // soit la forme markdown historique `### `nom` — titre`.
  { key: "catalogue (cards)", re: /^```nodefony-cards\b|^###\s+\[?`/m },
  {
    key: "pour aller plus loin",
    re: /^##\s+(?:\S+\s+)?Pour aller plus loin/im,
  },
];
const REQUIRED = [
  { key: "lexique", re: /^##\s+(?:\S+\s+)?Lexique/im },
  {
    key: "qu'est-ce / vision",
    re: /^##\s+(?:\S+\s+)?(Qu['e]|La vision|Le mod[eè]le)/im,
  },
  { key: "pièges", re: /^##\s+(?:\S+\s+)?Pi[eè]ges/im },
  {
    key: "pour aller plus loin",
    re: /^##\s+(?:\S+\s+)?Pour aller plus loin/im,
  },
];
// Un LEXIQUE / GLOSSAIRE ne décrit pas UN concept : il DÉFINIT du vocabulaire (tables
// sigle → développé). Lui réclamer « Qu'est-ce/Vision », « Pièges », des ancres `fichier:ligne`
// et un inventaire de tests fabriquerait du remplissage — exactement ce que le hub évite déjà.
// 3ᵉ régime, ses propres exigences : une section « Lexique » (le cœur) + une sortie
// « Pour aller plus loin ». Frontmatter, intro et navigation (Ariane + retour) restent dus.
const REQUIRED_LEXIQUE = [
  { key: "lexique", re: /^##\s+(?:\S+\s+)?Lexique/im },
  {
    key: "pour aller plus loin",
    re: /^##\s+(?:\S+\s+)?Pour aller plus loin/im,
  },
];
// Un ADR n'explique pas un concept : il TRACE UNE DÉCISION, à une date, avec ce qu'on
// savait alors. Il est IMMUABLE (cf `docs/adr/README.md`) — s'il est remis en cause on en
// écrit un nouveau qui le supersede. Lui réclamer Lexique/Pièges/Tests/ancres reviendrait
// donc à demander de RÉÉCRIRE un texte qu'on s'interdit de toucher : le gabarit de page de
// brique et l'immuabilité sont incompatibles par construction. 5ᵉ régime, avec ses propres
// sections canoniques (format Nygard, déjà tenu par les 7 ADR du dépôt).
const REQUIRED_ADR = [
  { key: "statut", re: /^##\s+(?:\S+\s+)?Statut/im },
  { key: "contexte", re: /^##\s+(?:\S+\s+)?Contexte/im },
  { key: "décision", re: /^##\s+(?:\S+\s+)?D[eé]cision/im },
  { key: "conséquences", re: /^##\s+(?:\S+\s+)?Cons[eé]quences/im },
];
// 5ᵉ RÉGIME — une page GÉNÉRÉE. Elle se reconnaît au champ `generated:` de son
// frontmatter, qui nomme le script producteur ; `source:` nomme ce qu'il faut corriger.
// Ce qu'on lui demande est ce qu'un GÉNÉRATEUR peut tenir : une identité, une source, et
// des liens vivants. Ce qu'on ne lui demande PAS — lexique, pièges, inventaire de tests,
// compteur de couverture, ancres `fichier:ligne` — n'est pas une faveur : ces sections
// devraient être ÉCRITES DANS la page, or la page est réécrite à chaque régénération et
// toute main y est effacée. Le gate y exigeait donc l'impossible, sur 34 fiches à la fois,
// soit les deux tiers de ses rouges — et un gate qui échoue toujours pour de mauvaises
// raisons finit ignoré, y compris le jour où il a raison (même motif que le régime index).
// Ce qui manque à une page générée se corrige dans SON SCRIPT, jamais dans la page.
const REQUIRED_GENERATED = [];

// Le cycle de vie d'une décision. `superseded`/`deprecated` sont ce qui remplace la
// SUPPRESSION : un ADR périmé garde sa valeur (il dit pourquoi on avait tranché ainsi),
// seul son statut change. Un statut hors liste est une décision au cycle de vie inconnu.
const ADR_STATUS = /^(proposed|accepted|rejected|deprecated|superseded)\b/i;

// Section Tests : obligatoire SAUF opt-out explicite via frontmatter `tests: none`.
const TESTS_HEADING = /^##\s+(?:\S+\s+)?Tests?\b/im;

// Neutralise le CODE (fences + code inline) en préservant le nombre de lignes.
// Sans ça, une page qui ENSEIGNE la syntaxe des liens est punie pour ses exemples :
// `[Service](../../src/nodefony/docs/service.md)` cité en modèle était compté comme un
// lien réel, donc mort — un gate qui crie sur l'illustration d'une règle apprend à être
// ignoré. Un exemple n'est pas une navigation : il n'est ni cliquable, ni promis au lecteur.
// Scan ligne à ligne (et non regex globale) pour tenir les fences à 4 backticks, qui
// encadrent les blocs contenant eux-mêmes du ```.
// ⚠️ Les fences DÉCLARATIVES (`nodefony-cards`) sont bien de la navigation : elles restent
// vérifiées en 5ter, qui lit la source brute et non ce texte-ci.
function stripCode(src) {
  const out = [];
  let fence = null;
  for (const line of src.split("\n")) {
    const m = line.match(/^\s*(`{3,})(.*)$/);
    if (fence !== null) {
      out.push("");
      if (m && m[1].length >= fence.length && !m[2].trim()) fence = null;
      continue;
    }
    if (m) {
      fence = m[1];
      out.push("");
      continue;
    }
    out.push(line);
  }
  // Code en ligne APRÈS les fences : CommonMark le laisse courir sur une fin de
  // ligne (jamais sur une ligne vide), et le formateur coupe les longues
  // citations — `<img src="…" alt="…"⏎width="…">` était lu comme du HTML brut.
  // Les fins de ligne sont rendues telles quelles : les numéros restent justes.
  return out
    .join("\n")
    .replace(/`(?:[^`\n]|\n(?![ \t]*\n))*`/g, (code) =>
      "``".concat("\n".repeat(code.split("\n").length - 1)),
    );
}

function parseFrontmatter(src) {
  const m = src.match(/^---\n([\s\S]*?)\n---/);
  const fm = {};
  if (!m) return fm;
  for (const line of m[1].split("\n")) {
    const mm = line.match(/^([a-zA-Z_]+):\s*(.*)$/);
    if (mm) fm[mm[1]] = mm[2].replace(/^["']|["']$/g, "").trim();
  }
  return fm;
}

let failed = 0;
const report = [];
for (const f of files) {
  if (!existsSync(f)) {
    report.push([f, ["FICHIER ABSENT"]]);
    failed++;
    continue;
  }
  const src = readFileSync(f, "utf8");
  const prose = stripCode(src);
  const fm = parseFrontmatter(src);
  const errs = [];

  // Un `README.md` de dossier n'est pas une page du portail : le portail publie `index.md`.
  // C'est une pancarte lue dans l'ARBORESCENCE (dépôt, forge, session IA) qui dit ce que
  // contient le répertoire. Lui réclamer Lexique, Pièges, ancres `fichier:ligne`, carte de
  // tests et fil d'Ariane produirait du remplissage sur quatre lignes de sommaire — et un
  // gate qui échoue toujours pour de mauvaises raisons finit ignoré, y compris le jour où
  // il a raison. 4ᵉ régime, donc : on ne garde que ce qu'un index doit tenir — dire à quoi
  // sert le dossier (intro), et POINTER JUSTE (liens vivants), son unique travail.
  const isIndexReadme = path.basename(f) === "README.md";
  // Un ADR se reconnaît à son numéro d'ordre (`NNNN-titre.md`) ou au champ `adr:`.
  // ⚠️ Une page DATÉE (`2026-07-23-titre.md`) commence elle aussi par quatre chiffres et un
  // tiret : sans l'exclusion ci-dessous, elle se voyait réclamer `adr`/`date`/`deciders` et les
  // quatre sections Nygard — un rouge permanent pour une page qui n'a jamais prétendu être un
  // ADR, donc un gate qu'on finit par ignorer. Une année suivie d'un mois et d'un jour n'est pas
  // un numéro d'ordre : `2026-07-23-` est écarté, `0007-` reste un ADR.
  const isAdr =
    /^\d{4}-(?!\d{2}-\d{2}-)/.test(path.basename(f)) ||
    /^adr:\s*\d+/im.test(src);
  // Une page générée le DÉCLARE (`generated: <script>`) — on ne le déduit ni du chemin ni
  // du nom, qui changeraient au prochain producteur.
  const isGenerated = Boolean(fm.generated);
  // 6ᵉ RÉGIME — une TRADUCTION. Elle se reconnaît à `translationOf`, qui nomme sa
  // source. Lui réclamer « Lexique », « Pièges », « Pour aller plus loin » serait lui
  // demander d'écrire en français : elle porte ces sections DANS SA LANGUE. Elle se
  // juge donc sur ce qui ne se traduit pas — la forme de sa source
  // (`translation-parity.mjs`) et l'empreinte du texte traduit — et la source, elle,
  // passe le standard complet. Le site refuse déjà de bâtir une traduction
  // périmée ; ce contrôle le dit avant, à l'endroit où l'on écrit.
  const isTranslation = Boolean(fm.translationOf);

  // 1) Frontmatter minimal (convention A). Un index de dossier ne porte pas les champs de
  // publication (`title`/`updated`/`source`) : il n'est ni rendu, ni versionné comme une page.
  // Un ADR porte les siens : il est daté une fois (`date`) et jamais « mis à jour »
  // (`updated` serait un contresens), et il engage quelqu'un (`deciders`).
  for (const k of isAdr
    ? ["adr", "title", "date", "status", "deciders"]
    : isGenerated
      ? ["title", "topic", "audience", "status", "generated", "source"]
      : isIndexReadme
        ? ["module", "topic", "audience", "status"]
        : isTranslation
          ? [
              "title",
              "topic",
              "audience",
              "updated",
              "source",
              "status",
              "lang",
              "translationOf",
              "sourceHash",
            ]
          : ["title", "topic", "audience", "updated", "source", "status"]) {
    if (!fm[k]) errs.push(`frontmatter manquant: ${k}`);
  }
  if (isAdr && fm.status && !ADR_STATUS.test(fm.status))
    errs.push(
      `statut ADR inconnu: « ${fm.status} » (attendu: proposed|accepted|rejected|deprecated|superseded)`,
    );

  // LIBELLÉ DE MENU — un `title` est écrit pour être lu en tête d'article ; le menu,
  // lui, est une colonne étroite. Sans second champ, il affiche des PHRASES, et le
  // lecteur ne repère plus la page qu'il cherche : la navigation devient un mur de
  // texte. `navTitle` est facultatif tant que le titre tient de lui-même.
  const NAV_MAX = 32;
  if (fm.title && fm.title.length > NAV_MAX && !fm.navTitle)
    errs.push(
      `navTitle manquant: le titre fait ${fm.title.length} caractères (> ${NAV_MAX}) — ` +
        `le menu afficherait la phrase entière`,
    );
  if (fm.navTitle && fm.navTitle.length > NAV_MAX)
    errs.push(
      `navTitle trop long: ${fm.navTitle.length} caractères (> ${NAV_MAX}) — ` +
        `un libellé de menu est un NOM, pas un résumé`,
    );

  // Deux régimes : HUB (oriente) vs page de BRIQUE (explique). Un hub est
  // généralement un `index.md`, mais une page d'orientation peut porter un autre
  // nom (`demarrer.md`) — elle le déclare alors par `hub: true`.
  const isHub =
    path.basename(f) === "index.md" || /^hub:\s*true\s*$/im.test(src);
  // Un glossaire se reconnaît à son nom canonique (`lexique.md`/`glossaire.md`, aux deux
  // niveaux — global et par-module) ou au drapeau `lexique: true` en secours.
  const isLexique =
    /^(lexique|glossaire)\.md$/i.test(path.basename(f)) ||
    /^lexique:\s*true\s*$/im.test(src);
  // La racine `docs/index.md` n'a pas de parent : elle EST le sommet de l'Ariane.
  const isRoot = f.replace(/^\.\//, "") === "docs/index.md";

  // 2) Sections obligatoires (un régime par nature de page).
  const required =
    isIndexReadme || isTranslation
      ? []
      : isGenerated
        ? REQUIRED_GENERATED
        : isAdr
          ? REQUIRED_ADR
          : isHub
            ? REQUIRED_HUB
            : isLexique
              ? REQUIRED_LEXIQUE
              : REQUIRED;
  for (const r of required)
    if (!r.re.test(src)) errs.push(`section manquante: ${r.key}`);

  // 3) Intro blockquote (schéma général/mise en contexte). Un ADR en est dispensé : sa mise
  // en contexte EST sa section « Contexte », déjà exigée, et l'exiger demanderait de rouvrir
  // des textes immuables pour une raison cosmétique. Le contrôle ne mesurait d'ailleurs rien
  // ici — il cherche un `>` N'IMPORTE OÙ dans le fichier, si bien que deux ADR le passaient
  // grâce à une citation perdue dans leur corps, sans avoir la moindre intro.
  if (!isAdr && !/^>\s+/m.test(src))
    errs.push("intro (blockquote >) manquante");

  // 4) INVENTAIRE DES TESTS — le défaut historique. Obligatoire sauf opt-out.
  // Un hub renvoie aux compteurs de ses pages, il n'en porte pas lui-même. Un lexique
  // définit du vocabulaire, il ne teste aucun code : dispensé de tests ET d'ancres.
  const testsOptOut =
    /^tests:\s*none/im.test(src) ||
    isHub ||
    isLexique ||
    isIndexReadme ||
    isAdr ||
    isGenerated ||
    isTranslation;
  if (!testsOptOut) {
    if (!TESTS_HEADING.test(src))
      errs.push("section « Tests » manquante (ou `tests: none` si justifié)");
    if (fm.topic && !existsSync(`${COVERAGE}/tests.${fm.topic}.json`))
      errs.push(
        `compteur absent: coverage/tests.${fm.topic}.json (carte tests non rendue)`,
      );
  }

  // 4bis) NAVIGATION (standard §8bis-nav) — on ne se perd jamais : fil d'Ariane en tête,
  // retour au hub en pied. Un hub (`index.md`) porte l'Ariane mais ne se renvoie pas à
  // lui-même : il est la destination.
  // Un index de dossier n'est atteint par aucun parcours de lecture : on tombe dessus en
  // ouvrant le répertoire. Il n'a donc ni amont à rappeler, ni retour à proposer. Un ADR
  // non plus : on l'atteint par son numéro depuis le registre, et lui coudre une Ariane
  // demanderait de rouvrir un texte qu'on s'interdit de modifier.
  if (!isRoot && !isIndexReadme && !isAdr && !/^📍\s+.*›/m.test(src))
    errs.push(
      "fil d'Ariane manquant (ligne `📍 [Documentation](…) › [Module](index.md) › **Page**`)",
    );
  // « Retour au hub » pour une page de module ; « Retour » suffit pour une page
  // transverse, qui n'a pas de hub de module au-dessus d'elle — seulement la racine.
  // Une traduction dit « retour » dans sa langue : seul le repère ⬆️ en gras est commun.
  const backLink = isTranslation
    ? /⬆️\s+\*\*[^*\n]+\*\*/m
    : /⬆️\s+\*\*Retour(\s+au\s+hub)?\*\*/m;
  if (!isHub && !isIndexReadme && !isAdr && !backLink.test(src))
    errs.push(
      "retour manquant (1ʳᵉ ligne de « Pour aller plus loin » : `- ⬆️ **Retour au hub** : …`)",
    );

  // 4ter) TRADUCTION — la forme de sa source, et une empreinte à jour. Un seul calcul
  // d'empreinte dans le dépôt : celui du site (`translations.mjs#sourceFingerprint`).
  if (isTranslation) {
    const sourcePath = path.resolve(path.dirname(f), fm.translationOf);
    if (!existsSync(sourcePath))
      errs.push(`translationOf vise ${fm.translationOf}, introuvable`);
    else {
      const sourceSrc = readFileSync(sourcePath, "utf8");
      errs.push(...translationParityDefects(src, sourceSrc));
      const { sourceFingerprint } = await import(
        pathToFileURL(path.join(REPO, "scripts/site/lib/translations.mjs")).href
      );
      const expected = sourceFingerprint(sourceSrc);
      if (fm.sourceHash !== expected)
        errs.push(
          `traduction périmée : sourceHash « ${fm.sourceHash || "absent"} », la source est à « ${expected} » — mettre la traduction à jour, puis sourceHash: ${expected}`,
        );
    }
  }

  // 5) Ancres <fichier>#<Symbole> présentes (une doc « code = vérité » sans ancre = suspecte).
  // Un hub oriente et ne cite pas le code : lui réclamer des ancres fabriquerait du faux.
  // Le motif est celui d'anchor-check : une ancre de ligne ne compte plus, il la refuse.
  const anchors = [...src.matchAll(SYMBOL_ANCHOR_RE)];
  if (!isHub && !testsOptOut && anchors.length < 3)
    errs.push(
      `trop peu d'ancres <fichier>#<Symbole> (${anchors.length}) — doc probablement superficielle`,
    );

  // 5bis) LIENS INTERNES VIVANTS — une navigation par hubs ne vaut que si les liens tiennent.
  // Un lien mort dans un hub est pire qu'une absence de lien : il promet une page qui n'existe pas.
  const dir = path.dirname(f);
  const dead = [];
  for (const m of prose.matchAll(
    /\]\((?!https?:|#|mailto:)([^)\s]+\.md)(?:#[^)\s]*)?\)/g,
  )) {
    if (!existsSync(path.resolve(dir, m[1]))) dead.push(m[1]);
  }
  if (dead.length)
    errs.push(`lien(s) interne(s) mort(s) : ${[...new Set(dead)].join(", ")}`);

  // 5bis-2) IMAGES — la règle est celle du générateur du site, qui s'arrête dessus : ici on
  // le dit à l'endroit où l'on écrit.
  errs.push(
    ...inspectDocImages(src, (target) => {
      const file = path.resolve(dir, target);
      return existsSync(file) ? readFileSync(file) : null;
    }).defects,
  );

  // 5ter) LIENS DES FENCES DÉCLARATIVES — un catalogue de hub rendu en cards porte ses
  // cibles dans du JSON (`"href": "./x.md"`), pas dans la syntaxe `](…)`. Sans ce contrôle,
  // convertir un catalogue en cards SORT tous ses liens du champ de vision du gate : la
  // navigation d'un hub cesse d'être vérifiée au moment précis où elle devient sa raison
  // d'être. On valide donc aussi le JSON lui-même — une fence illisible ne rend rien.
  for (const fence of src.matchAll(/```nodefony-cards\s*\n([\s\S]*?)\n```/g)) {
    let items;
    try {
      items = JSON.parse(fence[1]);
    } catch (e) {
      errs.push(
        `fence nodefony-cards illisible (JSON invalide) : ${e.message}`,
      );
      continue;
    }
    if (!Array.isArray(items)) {
      errs.push("fence nodefony-cards : un tableau d'objets est attendu");
      continue;
    }
    const deadCards = [];
    for (const it of items) {
      if (!it || typeof it !== "object") continue;
      if (typeof it.title !== "string" || !it.title.trim())
        errs.push("card sans `title` (une card sans titre n'a pas de sens)");
      const href = it.href;
      if (typeof href !== "string" || /^(https?:|#|mailto:)/.test(href))
        continue;
      const target = href.replace(/#.*$/, "");
      if (target.endsWith(".md") && !existsSync(path.resolve(dir, target)))
        deadCards.push(target);
    }
    if (deadCards.length)
      errs.push(
        `card(s) pointant une page inexistante : ${[...new Set(deadCards)].join(", ")}`,
      );
  }

  // 5 ter) Pas de résidu d'appel d'outil. Un agent qui écrit une page par un
  // outil peut en laisser la fermeture (`</content>`, `</invoke>`) en fin de
  // fichier : la règle HTML ci-dessous ne la voit pas (liste de balises
  // fermée), et le site la publie telle quelle — vécu sur quatre pages.
  if (/^<\/?(content|invoke|parameter|function_calls)\b[^>]*>\s*$/m.test(prose))
    errs.push(
      "résidu d'appel d'outil (`</content>`, `</invoke>`…) — à retirer du fichier",
    );

  // 6) Pas de HTML brut (le portail n'a pas rehype-raw). Une balise CITÉE (fence ou
  // backticks) s'affiche comme du texte : elle ne demande rien au moteur de rendu.
  if (/<(div|span|table|br|img|svg)\b/i.test(prose))
    errs.push(
      "HTML brut détecté (interdit — le portail Studio n'a pas rehype-raw)",
    );

  // 7) LISIBILITÉ DES FIGURES — ce qu'on ne voyait qu'en regardant le rendu de
  // la console : courbe pâle ou trop haute (erreur), schéma vertical réduit à
  // l'illisible (avertissement, qui ne casse pas les pages existantes).
  const figures = defautsDesFigures(src);
  errs.push(...figures.erreurs);

  // 8) EXEMPLES — un exemple de page PUBLIÉE se recopie : il ne lit pas `process.env` hors
  // de `env.ts` et ne range pas sa base sous `nodefony/databases/`. Le périmètre est celui du
  // générateur (jamais recopié) ; il n'est demandé qu'au premier défaut, pour ne pas payer
  // un balayage du corpus à chaque page conforme.
  for (const d of exampleDefects(src)) {
    if (publishedSet().has(path.resolve(f)))
      errs.push(`exemple, ligne ${d.line} : ${d.message}`);
  }

  // 9) BLOCS DE CODE MAL FERMÉS — une clôture collée au texte ne ferme rien : la
  // suite de la page devient du code, sans que le rendu local ni les schémas le
  // disent (`fences.mjs`, vécu #558).
  for (const d of fenceDefects(src))
    errs.push(`bloc de code, ligne ${d.line} : ${d.message}`);

  if (errs.length) failed++;
  report.push([f, errs, figures.avertissements]);
}

console.log("\n=== doc-lint — Definition of Done ===\n");

// ── Régime « instructions » — `CLAUDE.md` et `MEMORY.md` ──────────────────────
// Ces fichiers ne sont pas des pages du portail : ni frontmatter, ni sections
// imposées, ni ancres. Ils portent une exigence qui leur est propre — les
// symboles qu'ils citent doivent exister. Rien ne les relisait quand le code
// bougeait, si bien qu'un composant supprimé y restait décrit, et qu'un agent
// le cherchait dans un dépôt qui ne l'avait plus.
const instructions = [
  ...new Set(
    cibles.flatMap((c) => {
      if (!existsSync(c)) return [];
      if (fs.statSync(c).isDirectory()) return instructionsDe(c);
      const n = path.basename(c);
      return n === "CLAUDE.md" || n === "MEMORY.md" ? [c] : [];
    }),
  ),
];

if (instructions.length) {
  // L'index coûte une lecture de toutes les sources : ne le payer que s'il sert.
  const index = indexerIdentifiants(path.join(REPO, "src"));
  for (const f of instructions) {
    const fantomes = symbolesFantomes(readFileSync(f, "utf8"), index);
    if (fantomes.length) failed++;
    report.push([
      f,
      fantomes.map(
        (nom) =>
          `symbole \`${nom}\` cité, absent de tout le code source — le corriger, ` +
          `le retirer, ou dire en toutes lettres qu'il est retiré`,
      ),
    ]);
  }
}

// Le nom court se lit mieux… tant qu'il désigne UNE page. Or `README.md` et `index.md` se
// répètent d'un dossier à l'autre : un rapport de sept lignes « ❌ README.md » ne dit pas
// lequel réparer. Les noms ambigus DANS CE LOT passent donc en chemin relatif au dépôt.
const seen = new Map();
for (const [f] of report) {
  const n = f.split("/").pop();
  seen.set(n, (seen.get(n) || 0) + 1);
}
for (const [f, errs, avertissements = []] of report) {
  const short = f.split("/").pop();
  const name =
    seen.get(short) > 1 ? path.relative(REPO, path.resolve(f)) : short;
  if (!errs.length) console.log(`✅ ${name}`);
  else {
    console.log(`❌ ${name}`);
    for (const e of errs) console.log(`     - ${e}`);
  }
  for (const a of avertissements) console.log(`     ⚠️  ${a}`);
}
const ok = report.length - failed;
console.log(
  `\n${ok}/${report.length} pages conformes. ${failed} à corriger.\n`,
);
process.exit(failed ? 1 : 0);
