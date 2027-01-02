#!/usr/bin/env node
/**
 * Rend le livre blanc de la couche IA en HTML autonome, depuis sa source Markdown.
 *
 * Le Markdown reste la SOURCE (relue en diff, lue par les agents) ; ce script n'en
 * est qu'une vue. Les schémas mermaid du texte sont dessinés par le moteur du
 * skill nodefony-html-report ; la carte des états et la frise par version
 * sont CALCULÉES depuis le tableau du §5 : aucune donnée n'est retapée ici.
 *
 * @usage node scripts/generate/white-paper.mjs [source.md] [sortie.html]
 */
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createRequire } from "node:module";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..");
/** Un import() prend une URL, pas un chemin (portabilité Windows). */
const load = (rel) => import(pathToFileURL(path.join(ROOT, rel)).href);

const SKILL = ".claude/skills/nodefony-html-report/lib";
const { doc, section, cards, esc, printButton } = await load(
  SKILL + "/report.mjs",
);
const { schema } = await load(SKILL + "/schemas.mjs");
const { STYLE_GRAPHES } = await load(SKILL + "/echarts.mjs");
const { highlight, STYLE_CODE } = await load(
  "scripts/site/markdown-highlight.mjs",
);
const { frenchSpacingPlugin } = await load(
  "scripts/site/lib/french-spacing.mjs",
);
const { anchorHeadings } = await load("scripts/site/lib/html-text.mjs");
const prettier = await import("prettier");
const MarkdownIt = createRequire(path.join(ROOT, "package.json"))(
  "markdown-it",
);

/** Le dossier où vit la source versionnée : les liens relatifs se résolvent depuis lui. */
const DOC_DIR = "docs/ia";
const SOURCE = path.resolve(
  process.argv[2] ?? path.join(ROOT, DOC_DIR, "livre-blanc-couche-ia.md"),
);
const OUTPUT = path.resolve(
  process.argv[3] ?? path.join(ROOT, DOC_DIR, "livre-blanc-couche-ia.html"),
);
const REPO_URL = "https://github.com/nodefony/nodefony-core/blob/dev/";

// ─── Source ─────────────────────────────────────────────────────────────────
const raw = readFileSync(SOURCE, "utf8").replaceAll("\r\n", "\n");
const fm = /^---\n([\s\S]*?)\n---\n/.exec(raw);
const meta = Object.create(null);
if (fm) {
  for (const line of fm[1].split("\n")) {
    const m = /^([a-zA-Z]+):\s*(.*)$/.exec(line);
    if (m) meta[m[1]] = m[2].replace(/^"(.*)"$/, "$1");
  }
}
const body = fm ? raw.slice(fm[0].length) : raw;
const title = (
  /^# (.+)$/m.exec(body)?.[1] ??
  meta.title ??
  "Livre blanc"
).replace(/^Livre blanc — /, "");

// ─── États : lus dans le tableau du §5, jamais retapés ──────────────────────
const STATES = {
  LIVRÉ: { cls: "st-done", mark: "●", say: "dans le code" },
  DÉCIDÉ: { cls: "st-next", mark: "◐", say: "ticket et jalon" },
  VISION: { cls: "st-idea", mark: "○", say: "rien d'arrêté" },
};
const stateOf = (text) =>
  Object.keys(STATES).find((s) => text.trim().startsWith(s)) ?? null;
const plain = (s) => s.replace(/\*\*|`|_/g, "").trim();

/** Les lignes du tableau d'état (celui dont l'en-tête porte « Version ou jalon »). */
function readStateRows(markdown) {
  const lines = markdown.split("\n");
  const head = lines.findIndex(
    (l) => l.startsWith("|") && l.includes("Version ou jalon"),
  );
  if (head < 0)
    throw new Error(
      "tableau d'état introuvable (en-tête « Version ou jalon »)",
    );
  const rows = [];
  for (let i = head + 2; i < lines.length && lines[i].startsWith("|"); i++) {
    const cells = lines[i]
      .split("|")
      .slice(1, -1)
      .map((c) => c.trim());
    const state = stateOf(cells[1]);
    if (state === null) throw new Error("état inconnu : " + lines[i]);
    rows.push({
      what: plain(cells[0]),
      state,
      nuance: plain(cells[1]).slice(state.length).replace(/^,\s*/, ""),
      when: plain(cells[2]),
      proof: plain(cells[3]),
    });
  }
  return rows;
}
const rows = readStateRows(body);
const count = (s) => rows.filter((r) => r.state === s).length;

// ─── Rendu du Markdown ──────────────────────────────────────────────────────
let figureCount = 0;
function renderMermaid(source) {
  figureCount++;
  let clair;
  let sombre;
  try {
    clair = schema({ source, theme: "clair" });
    sombre = schema({ source, theme: "sombre" });
  } catch (error) {
    throw new Error(
      "schéma " +
        figureCount +
        " non rendu : " +
        (error instanceof Error ? error.message : String(error)),
      { cause: error },
    );
  }
  if (!clair.includes("<svg"))
    throw new Error("schéma " + figureCount + " : type mermaid non couvert");
  return (
    '<figure class="graphe"><div class="graphe-zone schema-zone" tabindex="0" role="group" aria-label="Schéma ' +
    figureCount +
    ', défilable">' +
    '<div class="g-clair">' +
    clair +
    '</div><div class="g-sombre">' +
    sombre +
    "</div></div></figure>"
  );
}

const md = new MarkdownIt({
  html: false,
  linkify: true,
  typographer: true,
  highlight,
});
md.use(frenchSpacingPlugin);
const fence = md.renderer.rules.fence;
md.renderer.rules.fence = (tokens, idx, options, env, self) =>
  tokens[idx].info.trim() === "mermaid"
    ? renderMermaid(tokens[idx].content)
    : fence(tokens, idx, options, env, self);

const badge = (state, nuance = "") =>
  '<span class="st ' +
  STATES[state].cls +
  '"><span aria-hidden="true">' +
  STATES[state].mark +
  "</span> " +
  state +
  "</span>" +
  (nuance ? " " + nuance : "");

function decorate(html) {
  let out = html;
  // Liens relatifs de la source → adresse du dépôt : le rapport se lit hors du dépôt.
  out = out.replace(
    /<a href="(\.\.?\/[^"]+)"/g,
    (_, rel) =>
      '<a href="' +
      REPO_URL +
      path.posix.normalize(path.posix.join(DOC_DIR, rel)) +
      '"',
  );
  // Légende d'un schéma : le paragraphe « Figure N — … » qui le suit.
  out = out.replace(
    /<\/figure>\s*<p><em>(Figure[\s\S]*?)<\/em><\/p>/g,
    '<figcaption class="figcap">$1</figcaption></figure>',
  );
  // Un état se lit sans la couleur : pictogramme + mot, dans chaque cellule.
  out = out.replace(/<td>((?:LIVRÉ|DÉCIDÉ|VISION)[^<]*)/g, (_, text) => {
    const state = stateOf(text);
    return "<td>" + badge(state) + esc(text.slice(state.length));
  });
  out = out.replace(
    /<table>([\s\S]*?)<\/table>/g,
    '<div class="table-zone" tabindex="0" role="group" aria-label="Tableau défilable"><table>$1</table></div>',
  );
  out = out.replace(/<pre>/g, '<pre tabindex="0">');
  return out;
}

// ─── Visuels propres au HTML, calculés depuis le tableau ────────────────────
function stateMap() {
  const column = (state) =>
    '<div class="map-col ' +
    STATES[state].cls +
    '"><p class="map-h">' +
    badge(state) +
    " <small>" +
    STATES[state].say +
    " · " +
    count(state) +
    "</small></p><ul>" +
    rows
      .filter((r) => r.state === state)
      .map(
        (r) =>
          "<li><strong>" +
          esc(r.what) +
          "</strong><span>" +
          esc(r.when) +
          (r.nuance ? " · " + esc(r.nuance) : "") +
          "</span></li>",
      )
      .join("") +
    "</ul></div>";
  return (
    '<figure class="graphe"><div class="map">' +
    Object.keys(STATES).map(column).join("") +
    '</div><figcaption class="figcap">Figure 6 — La carte des états, calculée depuis le tableau ci-dessus : ' +
    count("LIVRÉ") +
    " livrés, " +
    count("DÉCIDÉ") +
    " décidés, " +
    count("VISION") +
    " à l'état de vision.</figcaption></figure>"
  );
}

function roadmap() {
  const versionOf = (when) => /^(\d+\.\d+)/.exec(when)?.[1] ?? null;
  const versions = [
    ...new Set(rows.map((r) => versionOf(r.when)).filter((v) => v !== null)),
  ].sort(
    (a, b) =>
      a.split(".").reduce((n, p) => n * 1000 + Number(p), 0) -
      b.split(".").reduce((n, p) => n * 1000 + Number(p), 0),
  );
  const step = (v) => {
    const mine = rows.filter((r) => versionOf(r.when) === v);
    const published = mine.every(
      (r) => r.state === "LIVRÉ" && !r.when.includes("paraître"),
    );
    const label = published
      ? "publiée"
      : mine.some((r) => r.when.includes("paraître"))
        ? "à paraître"
        : "jalon visé";
    return (
      '<li class="road-step"><div class="road-v">' +
      esc(v) +
      "<small>" +
      label +
      "</small></div><ul>" +
      mine
        .map(
          (r) =>
            '<li><span class="st ' +
            STATES[r.state].cls +
            '" title="' +
            r.state +
            '"><span aria-hidden="true">' +
            STATES[r.state].mark +
            '</span><span class="sr">' +
            r.state +
            " : </span></span> " +
            esc(r.what) +
            "</li>",
        )
        .join("") +
      "</ul></li>"
    );
  };
  return (
    '<figure class="graphe"><ol class="road">' +
    versions.map(step).join("") +
    '</ol><figcaption class="figcap">Figure 7 — La feuille de route par version, calculée depuis le tableau du §5. ' +
    "● livré · ◐ décidé · ○ vision. Un jalon est une intention, pas un engagement de date.</figcaption></figure>"
  );
}

// ─── Découpe en sections ────────────────────────────────────────────────────
const afterTitle = body.slice(body.indexOf("\n", body.indexOf("# ")) + 1);
const parts = afterTitle.split(/\n(?=## )/);
const intro = parts.shift();
const toc = [];
const sections = [];

const slug = (text) =>
  anchorHeadings("<h2>" + esc(text) + "</h2>").match(/id="([^"]*)"/)?.[1] ?? "";
const render = (markdown) => decorate(anchorHeadings(md.render(markdown)));

// L'essentiel : le bloc d'ouverture, puis les trois compteurs.
sections.push(
  section(
    "",
    '<p class="meta">Version ' +
      esc(meta.version ?? "") +
      " · " +
      esc(meta.date ?? "") +
      " · " +
      esc(meta.auteur ?? "") +
      " · licence " +
      esc(meta.licence ?? "") +
      '</p><div class="bluf">' +
      render(intro.replace(/\n---\s*$/, "")) +
      "</div>" +
      cards(
        Object.keys(STATES).map((s) => ({
          k: STATES[s].mark + " " + s,
          v: String(count(s)),
          unit: "capacités",
          sub: STATES[s].say,
        })),
      ),
    { id: "essentiel", break: "auto" },
  ),
);

for (const part of parts) {
  const nl = part.indexOf("\n");
  const heading = part.slice(3, nl).trim();
  let html = render(part.slice(nl + 1).replace(/\n---\s*$/, ""));
  if (heading.startsWith("5.")) html += stateMap();
  if (heading.startsWith("6.")) html = html.replace(/<h3 /, roadmap() + "<h3 ");
  const id = slug(heading);
  toc.push({ id, text: heading });
  sections.push(section(heading, html, { id, break: "auto" }));
}

const tocHtml =
  '<nav class="toc no-print" aria-label="Sommaire"><strong>Sommaire</strong><ol>' +
  toc
    .map(
      (t) =>
        '<li><a href="#' +
        t.id +
        '">' +
        esc(t.text.replace(/^\d+\.\s*/, "")) +
        "</a></li>",
    )
    .join("") +
  "</ol></nav>";
sections.splice(1, 0, tocHtml);

const STYLE = String.raw`
.bluf blockquote{margin:0;padding:14px 18px;border:1px solid var(--line);border-left:4px solid var(--accent);border-radius:10px;background:var(--card);max-width:none}
.bluf blockquote ul{margin:.4rem 0 .6rem;padding-left:1.1rem;max-width:none}
.bluf blockquote li{margin:.35rem 0}
.meta{font-size:.875rem;color:var(--dim);margin:0 0 .75rem}
.toc{border:1px solid var(--line);border-radius:10px;padding:12px 16px;margin:1rem 0 1.5rem;font-size:.95rem}
.toc ol{margin:.4rem 0 0;padding-left:1.2rem;columns:2;column-gap:2rem}
.toc li{margin:.2rem 0;break-inside:avoid}
.figcap{font-size:.875rem;color:var(--dim);margin:8px 0 0;font-weight:400;max-width:none}
.graphe{margin:1.25rem 0 1.5rem;padding:12px;border:1px solid var(--line);border-radius:10px;background:var(--card)}
.graphe-zone:focus-visible,.table-zone:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.table-zone{overflow-x:auto;margin:1rem 0}
.table-zone table{min-width:34rem}
td code,li code{overflow-wrap:anywhere}
.st{display:inline-flex;align-items:center;gap:.3em;font-weight:700;font-size:.8em;letter-spacing:.03em;padding:1px 7px;border-radius:999px;border:1.5px solid currentColor;white-space:nowrap}
.st-done{color:#0b6e4f;border-style:solid}
.st-next{color:#0a58a8;border-style:dashed}
.st-idea{color:#6b5b00;border-style:dotted}
:root[data-theme="dark"] .st-done{color:#5fd3a8}
:root[data-theme="dark"] .st-next{color:#7db7ff}
:root[data-theme="dark"] .st-idea{color:#e3c65a}
@media (prefers-color-scheme:dark){
  :root:not([data-theme="light"]) .st-done{color:#5fd3a8}
  :root:not([data-theme="light"]) .st-next{color:#7db7ff}
  :root:not([data-theme="light"]) .st-idea{color:#e3c65a}
}
.map{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
.map-col{color:inherit;border:1.5px solid var(--line);border-radius:10px;padding:10px 12px;background:var(--bg)}
.map-col.st-done{border-style:solid}.map-col.st-next{border-style:dashed}.map-col.st-idea{border-style:dotted}
.map-col .map-h{margin:0 0 8px;font-size:1rem;color:var(--fg)}
.map-col .map-h small{font-weight:400;color:var(--dim);font-size:.8rem}
.map-col ul{list-style:none;margin:0;padding:0;max-width:none}
.map-col li{padding:6px 0;border-top:1px solid var(--line);font-size:.875rem;line-height:1.35;color:var(--fg)}
.map-col li strong{display:block;font-weight:600}
.map-col li span{color:var(--dim);font-size:.8rem}
.road{list-style:none;margin:0;padding:0;display:grid;grid-template-columns:repeat(auto-fit,minmax(11.5rem,1fr));gap:10px;max-width:none}
.road-step{border-top:4px solid var(--accent);background:var(--bg);border-radius:0 0 10px 10px;padding:8px 10px;margin:0}
.road-v{font-size:1.35rem;font-weight:720;color:var(--fg)}
.road-v small{display:block;font-size:.75rem;font-weight:400;color:var(--dim);text-transform:uppercase;letter-spacing:.04em}
.road-step ul{list-style:none;margin:8px 0 0;padding:0;max-width:none}
.road-step li{font-size:.84rem;line-height:1.35;margin:.4rem 0;color:var(--fg)}
.road .st{border:0;padding:0;font-size:1em}
.sr{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%)}
@media (max-width:720px){.map{grid-template-columns:1fr}.toc ol{columns:1}}
@media print{.graphe{break-inside:avoid;background:none}.map-col,.road-step{break-inside:avoid}.table-zone{overflow:visible}.table-zone table{min-width:0}.graphe-zone{overflow:visible}.graphe-zone svg{max-width:100%!important}}
`;

const html = doc({
  title,
  documentTitle: "Livre blanc — couche IA de Nodefony",
  subtitle:
    "Une application ouvre ses outils à un agent dès aujourd'hui ; le moteur reste son choix, la gouvernance des outils est le travail de Nodefony.",
  sections,
  style: STYLE_GRAPHES + STYLE_CODE + STYLE,
  actions: printButton(),
  data: { meta, etats: rows },
  footer:
    "Livre blanc, version " +
    esc(meta.version ?? "?") +
    " du " +
    esc(meta.date ?? "?") +
    " — licence " +
    esc(meta.licence ?? "Apache 2.0") +
    ".<br>Généré par <code>node scripts/generate/white-paper.mjs</code> depuis <code>" +
    esc(path.basename(SOURCE)) +
    "</code> ; " +
    figureCount +
    " schémas, " +
    rows.length +
    " lignes d'état.",
});

mkdirSync(path.dirname(OUTPUT), { recursive: true });
// Au format du dépôt dès l'écriture : sinon le hook de commit réécrit la sortie, et
// régénérer sans rien changer salirait l'arbre.
const style = (await prettier.resolveConfig(OUTPUT)) ?? {};
writeFileSync(
  OUTPUT,
  await prettier.format(html, { ...style, parser: "html" }),
);
console.log(
  path.relative(ROOT, OUTPUT) +
    " — " +
    Math.round(html.length / 1024) +
    " Ko, " +
    figureCount +
    " schémas, " +
    rows.length +
    " lignes d'état (" +
    count("LIVRÉ") +
    " livrés, " +
    count("DÉCIDÉ") +
    " décidés, " +
    count("VISION") +
    " vision)",
);
