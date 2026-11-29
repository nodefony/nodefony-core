/**
 * prod-readiness-report.mjs — « Nodefony peut-il partir en production ? »
 *
 * Agrège les mesures qui répondent à cette question et rien d'autre :
 *   1. le comparatif inter-frameworks (à travail égal), face à Express ET à
 *      NestJS équipés, sur une route triviale puis avec une base de données ;
 *   2. le soak, pour la tenue dans la durée (fuite mémoire, dérive du débit) ;
 *   3. le banc de capacité, pour dimensionner un pod.
 *
 * Le rapport porte AUSSI ce que les chiffres ne disent pas : une page qui ne
 * montre que ses bons résultats n'aide personne à décider, elle rassure — ce
 * n'est pas la même chose.
 *
 * Les données sont EMBARQUÉES dans la page (`doc({ data })`) : le rapport reste
 * comparable d'une release à l'autre et ré-ingérable par un outil.
 *
 * Prérequis — les JSON produits par les bancs :
 *   tmp/bench/ab/nf-bench-{bare,fastify,express,express-fair,nodefony}.json (NF_BENCH_OUT)
 *   tmp/bench/soak.json
 *
 * Usage :
 *   node .claude/skills/nodefony-load-test/scripts/prod-readiness-report.mjs
 *   node ... prod-readiness-report.mjs --soak tmp/bench/soak.json --out tmp/reports/rapport.html
 *   node ... prod-readiness-report.mjs --data docs/performance/data/10.0.0.json --out tmp/reports/rapport.html
 */
import { readFileSync, writeFileSync, existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { benchOut } from "./bench-out.mjs";
import { execFileSync } from "node:child_process";
import {
  doc,
  section,
  cards,
  table,
  calculator,
  warn,
  note,
  printButton,
  deckControls,
  csvExport,
  fmt,
  COLORS,
} from "../../nodefony-html-report/lib/report.mjs";
// Les figures viennent du moteur ECharts — mêmes signatures, rendu vectoriel
// dans les DEUX thèmes, sans un octet de JavaScript servi au lecteur.
import {
  barChart,
  lineChart,
} from "../../nodefony-html-report/lib/report-echarts.mjs";
// La cascade et les boîtes n'ont pas d'adaptateur dans `report-echarts.mjs` :
// on prend le moteur directement, et `couple`/`figure` rendent les deux thèmes.
import {
  STYLE_GRAPHES,
  cascade,
  boxplot,
  couple,
  figure,
} from "../../nodefony-html-report/lib/echarts.mjs";
import { renderFigures } from "./perf-figures.mjs";
// Rendue DANS le site publié (`--site-path /performance/<version>/`), la page
// pose le menu des sites voisins — sa seule implémentation vit avec le site.
const SITE_PATH = (() => {
  const i = process.argv.indexOf("--site-path");
  return i >= 0 ? (process.argv[i + 1] ?? "") : "";
})();
const siteNav = SITE_PATH
  ? (
      await import(
        new URL("../../../../scripts/site/lib/site-nav.mjs", import.meta.url)
          .href
      )
    ).siteNav
  : null;

const arg = (n, d) => {
  const i = process.argv.indexOf(`--${n}`);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d;
};
const OUT = arg("out", "tmp/reports/nodefony-prod-readiness.html");
const SOAK = arg("soak", "tmp/bench/soak.json");
// Jeu de mesures VERSIONNÉ (`docs/performance/data/<version>.json`). Sans lui, on
// lit les fichiers que les bancs viennent de déposer dans `/tmp` — pratique en
// session, mais ces fichiers disparaissent au premier ménage : une page publiée
// dont les données ne survivent pas n'est plus reproductible, et un chiffre qu'on
// ne peut pas rejouer n'est pas réfutable.
const DATA = arg("data", null);

const readJson = (p) =>
  existsSync(p) ? JSON.parse(readFileSync(p, "utf8")) : null;

const dataset = DATA ? readJson(DATA) : null;
if (DATA && !dataset) throw new Error(`jeu de mesures introuvable : ${DATA}`);

// ── 1. comparatif ──────────────────────────────────────────────────────────
// 🔴 Fastify est HORS PÉRIMÈTRE, et c'est une décision, pas une mesure manquante.
// Il sature à ~41 000 req/s ce que cette machine mesure proprement : trois paires
// tentées, trois INCONCLUSIVES. Surtout, il n'informe pas la question de ce dossier —
// Nodefony se compare à ce qu'un développeur écrirait pour rendre le MÊME service,
// et ce camp-là s'appelle `express-fair`. Le banc `bench-frameworks/fastify.mjs`
// reste disponible pour qui voudra le rejouer sur une machine plus rapide.
const FRAMEWORKS = [
  {
    id: "bare",
    label: "node:http nu",
    note: "aucun framework — plancher théorique",
  },
  {
    id: "express",
    label: "Express (nu)",
    note: "route + res.json(), rien d'autre",
  },
  {
    id: "express-fair",
    label: "Express équipé",
    note: "ALS, CORS, en-têtes de sécurité, CSRF, traceparent, zones",
  },
  {
    // Facultatif : un jeu versionné antérieur à son entrée ne le porte pas, et
    // l'absence se DIT dans la page au lieu de faire tomber le rendu.
    id: "nest-fair",
    label: "NestJS équipé (Fastify)",
    note: "adaptateur Fastify + les mêmes garanties, décorateurs et injection NestJS",
    optional: true,
  },
  {
    id: "nest-fair-node",
    label: "NestJS équipé (node:http)",
    note: "adaptateur node:http natif — le même serveur HTTP que Nodefony",
    optional: true,
  },
  {
    id: "nodefony",
    label: "Nodefony",
    note: "le même travail, intégré au pipeline",
  },
];
const bench = FRAMEWORKS.flatMap((f) => {
  const d = dataset
    ? (dataset.comparison?.frameworks?.[f.id] ?? null)
    : readJson(path.join(benchOut(), `nf-bench-${f.id}.json`));
  if (!d && f.optional) return [];
  if (!d)
    throw new Error(
      dataset
        ? `camp absent du jeu versionné : comparison.frameworks.${f.id} (${DATA})`
        : `mesure manquante : ${path.join(benchOut(), `nf-bench-${f.id}.json`)}`,
    );
  // ⚠️ `d` d'abord : le JSON du banc porte un champ `label` ("bare", "express-fair")
  // qui écraserait le libellé lisible de `f` si l'ordre était inversé. Vu à l'écran,
  // pas au typecheck — deux objets qui partagent une clé ne lèvent rien.
  return [Object.assign({}, d, f)];
});
const ref = bench.find((b) => b.id === "express-fair");
const nest = bench.find((b) => b.id === "nest-fair") ?? null;
// Les RAPPORTS se lisent paire par paire : chaque camp n'est comparable qu'au
// camp avec lequel il a alterné. Les absolus du graphe viennent de fenêtres
// distinctes ; le rapport d'une paire, lui, porte sa propre séparation.
const pairs = dataset?.comparison?.pairs ?? [];
const pairOf = (a, b) => pairs.find((p) => p.paire === `${a} ↔ ${b}`) ?? null;
const nestPair = pairOf("nest-fair", "nodefony");
const nestNodePair = pairOf("nest-fair-node", "nodefony");
const nestNode = bench.find((b) => b.id === "nest-fair-node") ?? null;
// Les figures calculées depuis le jeu (registre partagé avec la prose du site).
const figures = dataset ? renderFigures(dataset) : new Map();
const witnesses = prov0()?.witnesses ?? {};
function prov0() {
  return dataset?.provenance ?? null;
}
const nullPair = pairs.find((p) => p.role === "test nul") ?? null;
/** Part de Nodefony dans une paire où il est le camp B (rapport imprimé = A/B). */
const shareOfB = (p) => (p ? 10000 / p.rapportPct : null);
/**
 * Une part de Nodefony écrite en ÉCART signé : « +5,7 % » (plus de requêtes
 * servies que le témoin), « −3,8 % » (moins). Un rapport à 105,7 % laisse le
 * sens à deviner. Calculé sur la part arrondie — le même nombre que la figure.
 */
const signedGap = (share) => {
  if (share == null) return "—";
  const g = Math.round((Math.round(share * 10) / 10 - 100) * 10) / 10;
  return `${g > 0 ? "+" : g < 0 ? "−" : ""}${fmt.dec(Math.abs(g), 1)} %`;
};
const applicative = dataset?.applicative ?? null;
const nestOrm = dataset?.applicativeNest?.cases ?? [];
const cpuThread = dataset?.cpuThread ?? null;
const cpuRow = cpuThread?.rows?.find((r) =>
  r.metric.startsWith("CPU fil principal"),
);
const nf = bench.find((b) => b.id === "nodefony");
const paire1 = pairOf("express-fair", "nodefony");
// Le rapport publié est celui de la PAIRE (mêmes fenêtres alternées) ; à défaut
// d'une paire nommée, celui des médianes.
// Le rapport face à Express équipé n'existe que si SA paire a conclu : deux
// médianes de fenêtres distinctes ne font pas un rapport.
const ratioRps = paire1 ? shareOfB(paire1) : null;

// ── 2. soak ────────────────────────────────────────────────────────────────
// Le soak est l'un des TROIS piliers de la question posée par cette page : sans lui,
// on publierait un débit sans rien dire de la tenue dans la durée. La garde reste
// donc bloquante — elle nomme le geste qui la lève plutôt que de rendre une page
// qui répond à moitié.
const soak = dataset ? dataset.soak : readJson(SOAK);
if (!soak)
  throw new Error(
    dataset
      ? `le jeu ${DATA} n'a pas de soak. Rejouer :\n` +
          `  node .claude/skills/nodefony-load-test/scripts/soak.mjs --minutes 20 --out tmp/bench/soak.json\n` +
          `puis renseigner le champ "soak" (échantillons COMPLETS — la pente se recalcule ici, ` +
          `jamais depuis un résumé).`
      : `soak manquant : ${SOAK}`,
  );
// 🔴 CE QUI SUIT SE LIT, IL NE S'AFFIRME PAS.
// Trois phrases de cette page étaient écrites EN DUR : « Fuite mémoire : aucune »,
// « le débit ne s'érode pas » et « palier atteint, pas une rampe ». Elles disaient
// vrai le jour où elles ont été écrites, et la page a continué de les servir quand
// la mesure a cessé de les soutenir : un soak de 90 min a rendu +108,6 MB/h de RSS
// (R² 0,99, SANS plateau) et −6,4 % de débit — la page l'aurait publié sous
// « aucune fuite » et « palier atteint », c'est-à-dire l'inverse exact de sa donnée.
// Un rapport qui affirme ce qu'il n'a pas lu n'est pas un rapport.
// 🔴 ET CE QUI SE LIT DOIT ÊTRE LE BON COMPTEUR.
// La correction ci-dessus a fait dériver les phrases de la donnée — mais la donnée
// lue était `rss`, et sous macOS `rss` COMPTE les pages que l'allocateur a déjà
// rendues au noyau. Cette page a donc publié trois semaines durant « RSS en hausse,
// sans plateau » sur un processus dont l'empreinte réelle n'avait pas bougé de 2 MB.
// Le verdict porte désormais sur `phys_footprint` (Darwin) / `VmRSS` (Linux), et un
// run qui ne l'a PAS relevé ne conclut rien — il le dit, au lieu d'accuser.
const aEmpreinte = typeof soak.footprintSlopeMbPerHour === "number";
const empreinteMonte =
  aEmpreinte &&
  soak.footprintSlopeMbPerHour > 20 &&
  (soak.footprintR2 ?? 0) > 0.7;
const artefact = soak.artefactComptage === true;
const rssMonte =
  soak.rssPlateau === false && (soak.rssSlopeMbPerHour ?? 0) > 20;
const tasMonte = soak.verdict === "leak";
const debitErode = (soak.rpsDriftPct ?? 0) < -3;
const fuiteLabel = tasMonte
  ? "tas en hausse"
  : empreinteMonte
    ? "empreinte en hausse"
    : !aEmpreinte && rssMonte
      ? "non conclusif"
      : "aucune";
const fuiteSub = tasMonte
  ? `tas +${fmt.dec(soak.heapSlopeMbPerHour, 1)} MB/h (R² ${fmt.dec(soak.heapR2, 2)}) sur ${Math.round(soak.observedMinutes ?? soak.minutes)} min`
  : empreinteMonte
    ? `tas stable mais empreinte système +${fmt.dec(soak.footprintSlopeMbPerHour, 1)} MB/h (R² ${fmt.dec(soak.footprintR2, 2)}) sur ${Math.round(soak.observedMinutes ?? soak.minutes)} min`
    : !aEmpreinte && rssMonte
      ? `run ancien : seul <code>rss</code> relevé (+${fmt.dec(soak.rssSlopeMbPerHour, 1)} MB/h), or il inclut les pages déjà rendues au noyau — l'empreinte système n'a pas été mesurée`
      : artefact
        ? `${Math.round(soak.observedMinutes ?? soak.minutes)} min de trafic continu · empreinte plate (+${fmt.dec(soak.footprintSlopeMbPerHour, 1)} MB/h) ; le <code>rss</code> monte de ${fmt.dec(soak.rssSlopeMbPerHour, 1)} MB/h, dont ${fmt.dec((soak.reclaimableSlopeMbPerHour / soak.rssSlopeMbPerHour) * 100, 0)} % de pages réutilisables`
        : `${Math.round(soak.observedMinutes ?? soak.minutes)} min de trafic continu · tas sans tendance (R² ${fmt.dec(soak.heapR2, 2)})`;

const kept = soak.samples.slice(soak.skipped);
const p99s = kept.map((s) => s.p99Ms).sort((a, b) => a - b);

// Pente RECALCULÉE ici, jamais lue dans le JSON du soak : un fichier produit
// par une version antérieure du banc n'a pas le champ, et un `?? 0` afficherait
// alors « 0,0 MB/h » — un chiffre FAUX, présenté avec le même aplomb qu'un vrai.
// Le rapport a les échantillons : il calcule, il ne fait pas confiance.
const slopePerHour = (pts) => {
  const n = pts.length;
  if (n < 3) return 0;
  const mx = pts.reduce((a, p) => a + p.x, 0) / n;
  const my = pts.reduce((a, p) => a + p.y, 0) / n;
  let sxy = 0;
  let sxx = 0;
  for (const p of pts) {
    sxy += (p.x - mx) * (p.y - my);
    sxx += (p.x - mx) ** 2;
  }
  return sxx === 0 ? 0 : (sxy / sxx) * 3600;
};
const rssPts = kept.map((s) => ({ x: s.atSec, y: s.rssMb }));
const rssSlopeAll = slopePerHour(rssPts);
const rssSlopeLate = slopePerHour(rssPts.slice(Math.floor(rssPts.length / 2)));
const isPlateau = rssSlopeAll > 5 && rssSlopeLate < rssSlopeAll / 3;
// Run propre dont l'écart de RSS observé (première → dernière fenêtre retenue)
// reste sous le bruit du GC : aucune pente à lire. Le seuil vient du soak
// lui-même (`noiseMb`), jamais recopié ici. ⚠️ `amplitudeMb` est l'écart du TAS,
// pas du RSS : ne pas les confondre.
const rssDeltaMb = soak.rssKeptLastMb - soak.rssKeptFirstMb;
const rssFlat =
  soak.verdict === "clean" &&
  Number.isFinite(soak.noiseMb) &&
  Number.isFinite(rssDeltaMb) &&
  Math.abs(rssDeltaMb) < soak.noiseMb;

// ── 3. capacité — `capacity.mjs --json`, composé dans le jeu par perf-compose ──
// JAMAIS recopiée à la main : la copie précédente (relevé console en mode
// développement, profileur actif) a survécu à deux chantiers de performance et
// affichait 3 067 req/s à côté des 21 700 de la même page. Une constante que
// l'instrument a marquée non valide (runs dispersés, ELU non relevé pendant la
// charge) n'est PAS affichée : un banc qui n'a pas mesuré se tait.
const capacity = dataset?.capacity ?? null;
const validOf = (r) => (r?.valid ? r : null);
const capRamTls = validOf(
  capacity?.ram?.find((r) => r.label.startsWith("wss")),
);
const capRamClear = validOf(
  capacity?.ram?.find((r) => r.label.startsWith("ws ")),
);
const capEchoTls = validOf(
  capacity?.ws?.find((w) => w.label.startsWith("wss")),
);
const capEchoClear = validOf(
  capacity?.ws?.find((w) => w.label.startsWith("ws ")),
);
const capFanout = validOf(capacity?.fanout);
// La mesure TLS brute, même NON valide : on n'en publie pas la valeur, mais on
// DIT qu'elle n'est pas publiable et pourquoi (étendue de ses runs).
const rawRamTls = capacity?.ram?.find((r) => r.label.startsWith("wss")) ?? null;
// La mémoire par socket retenue par le calculateur : la mesure TLS si elle est
// valide, sinon celle du TLS terminé en amont — et la page dit laquelle.
const ramForCalc = capRamTls ?? capRamClear;
const capHttps = validOf(
  capacity?.http?.find((h) => h.label.startsWith("https")),
);

// 🔴 LE DÉCOR D'UNE MESURE NE VIENT PAS DE LA MACHINE QUI L'AFFICHE.
// Ces deux champs se lisaient sur la machine du RENDU (`process.version`, `sysctl`).
// En session interactive, rendu et mesure ont lieu au même endroit, donc c'était juste
// par coïncidence — et l'erreur est restée invisible jusqu'à la première publication :
// l'exécuteur d'intégration continue, qui n'a pas `sysctl`, a rendu « ? cœurs logiques »,
// et il aurait tout aussi bien pu afficher SES quatre cœurs comme ceux du banc. Un décor
// faux et crédible est pire qu'un décor absent. Le jeu versionné porte ces valeurs
// (`provenance.machine`, `provenance.node`) : elles priment toujours, et la machine
// locale ne sert que de repli pour le mode éphémère, où elle EST la machine de mesure.
const prov = dataset?.provenance ?? null;
const node = prov?.node ?? (dataset ? "non enregistré" : process.version);
const cpus =
  prov?.machine?.logicalCores ??
  (dataset
    ? "non enregistré"
    : (() => {
        try {
          return execFileSync("sysctl", ["-n", "hw.logicalcpu"], {
            encoding: "utf8",
          }).trim();
        } catch {
          return "?";
        }
      })());
const cpuModel = prov?.machine?.cpu ?? null;

// ── Rendu ──────────────────────────────────────────────────────────────────
const shareCards = [
  {
    k: "Face à Express équipé",
    v: ratioRps != null ? signedGap(ratioRps) : "même zone",
    sub:
      ratioRps != null
        ? `de débit face à un Express ${witnesses.express ?? ""} qui rend le même résultat`
        : "paire non séparée : séries du témoin refusées pour dispersion — aucun rapport publié",
  },
  nestPair && {
    k: "Face à NestJS équipé (Fastify)",
    v: signedGap(shareOfB(nestPair)),
    sub: `NestJS ${witnesses["@nestjs/core"] ?? ""} sur Fastify ${witnesses.fastify ?? ""}${
      cpuRow ? ` · CPU du fil ×${fmt.dec(cpuRow.ratio, 2)}` : ""
    }`,
  },
  nestNodePair && {
    k: "Face à NestJS équipé (node:http)",
    v: signedGap(shareOfB(nestNodePair)),
    sub: "le même serveur HTTP que Nodefony — écart décomposé dans « Où part le temps »",
  },
].filter(Boolean);

const verdict = section(
  "Le verdict",
  cards([
    ...shareCards,
    {
      k: "Latence p99",
      v: fmt.dec(nf.medP99Ms, 2),
      unit: "ms",
      sub: nest
        ? `${fmt.dec(nest.medP99Ms, 2)} ms pour NestJS équipé (Fastify), même paire`
        : "route triviale, 64 connexions",
    },
    {
      k: "Fuite mémoire",
      v: fuiteLabel,
      sub: fuiteSub,
    },
    {
      k: aEmpreinte ? "Empreinte d'un pod en régime" : "RSS en fin de run",
      v: fmt.dec(
        aEmpreinte
          ? kept[kept.length - 1].footprintMb
          : kept[kept.length - 1].rssMb,
        0,
      ),
      unit: "MB",
      sub: aEmpreinte
        ? `parti de ${fmt.dec(kept[0].footprintMb, 0)} MB · ${fmt.dec(soak.footprintMbPerMillionReq ?? 0, 2)} MB par million de requêtes`
        : `parti de ${fmt.dec(kept[0].rssMb, 0)} MB — empreinte système non relevée sur ce run`,
    },
  ]) +
    (figures.get("parts") ?? "") +
    `<p>À <strong>résultat observable égal</strong> — même statut, mêmes en-têtes de sécurité,
     identifiant de requête, <code>traceparent</code>, CORS, contrôle anti-CSRF, zones du pare-feu,
     vérifiés par un contrôle de parité avant chaque campagne —, chaque barre dit combien de
     requêtes Nodefony sert en plus (à droite de zéro) ou en moins (à gauche) qu'un témoin. Sur la
     route triviale, où le framework est tout le budget, l'écart va de ${
       nestNodePair ? signedGap(shareOfB(nestNodePair)) : "?"
     } à ${nestPair ? signedGap(shareOfB(nestPair)) : "?"} selon le témoin NestJS ; dès qu'une base entre
     dans la boucle, les camps se tiennent à quelques pourcents, le refus de validation face à
     Express mis à part. La résolution du banc, mesurée par le test nul, est de ${
       nullPair ? fmt.dec(Math.abs(nullPair.rapportPct - 100), 1) : "3"
     } %.</p>
     <p>Sur ${Math.round(soak.observedMinutes ?? soak.minutes)} minutes de charge continue, ${
       tasMonte
         ? `le tas monte de ${fmt.dec(soak.heapSlopeMbPerHour, 1)} MB/h`
         : "le tas ne monte pas"
     }${
       empreinteMonte
         ? ` — mais l'<strong>empreinte système</strong> monte de
     <strong>${fmt.dec(soak.footprintSlopeMbPerHour, 1)} MB/h</strong> (R² ${fmt.dec(soak.footprintR2, 2)})`
         : ""
     }${
       debitErode
         ? `, et le débit s'érode de ${fmt.dec(Math.abs(soak.rpsDriftPct), 1)} %`
         : ", et le débit ne s'érode pas"
     }. <a href="#limites">Ce que ces chiffres ne disent pas</a> est nommé plus bas.</p>`,
  { break: "avoid" },
);

const comparatif = section(
  "Le débit, camp par camp",
  `<p>Même route, même charge utile, même protocole de mesure, même concurrence (c${nf.conn}),
   <code>NODE_ENV=production</code>. Chaque valeur est la <strong>médiane de 3 tirs</strong>, une série
   étant refusée au-delà de 3 % de dispersion.</p>` +
    barChart(
      bench.map((b) => ({
        label: b.label,
        value: b.med,
        color: b.id === "nodefony" ? COLORS.accent : COLORS.grey,
      })),
      { unit: "req/s", title: "Débit", desc: "Débit médian par framework" },
    ) +
    barChart(
      bench.map((b) => ({
        label: b.label,
        value: b.medP99Ms,
        color: b.id === "nodefony" ? COLORS.amber : COLORS.grey,
      })),
      {
        unit: "ms",
        title: "Latence p99 (plus bas = mieux)",
        desc: "p99 par framework",
        fmt: (v) => fmt.dec(v, 2),
      },
    ) +
    table(
      [
        { label: "Pile" },
        { label: "req/s", align: "right", strong: true },
        { label: "p50 (ms)", align: "right" },
        { label: "p99 (ms)", align: "right" },
        { label: "dispersion", align: "right", dim: true },
        { label: "Ce qu'il fait par requête", dim: true },
      ],
      bench.map((b) => [
        b.id === "nodefony" ? `<strong>${b.label}</strong>` : b.label,
        fmt.int(b.med),
        fmt.dec(b.medP50Ms, 2),
        fmt.dec(b.medP99Ms, 2),
        `${fmt.dec(b.dispersionPct, 1)} %`,
        b.note,
      ]),
      { sortable: true, id: "tbl-fw" },
    ) +
    csvExport("tbl-fw", "nodefony-comparatif.csv") +
    (pairs.length
      ? `<h3>Les rapports, paire par paire</h3>
   <p>Chaque ligne oppose deux camps mesurés en <strong>alternance</strong> (A₁ B₁ A₂ B₂) : c'est le
   seul rapport qui tienne, les absolus du tableau ci-dessus venant de fenêtres différentes. Un
   écart ne classe que si les deux séries d'un camp encadrent celles de l'autre.</p>` +
        table(
          [
            { label: "Paire (A ↔ B)" },
            { label: "A / B", align: "right", strong: true },
            { label: "Séparation" },
            { label: "Lecture", dim: true },
          ],
          pairs.map((p) => [
            p.paire,
            `${fmt.dec(p.rapportPct, 1)} %`,
            p.separation === "nette"
              ? "nette"
              : `<strong>dans le bruit</strong>`,
            p.role === "test nul"
              ? "test nul — le banc ne doit voir AUCUN écart entre un camp et lui-même"
              : p.paire.endsWith("↔ nodefony")
                ? `débit de Nodefony ${signedGap(shareOfB(p))} face à ce camp`
                : "prix du service rendu, hors Nodefony",
          ]),
          { id: "tbl-pairs" },
        )
      : "") +
    (cpuRow
      ? note(
          `<strong>L'arbitre des écarts fins : le CPU du fil principal par requête</strong>, mesuré sans
       profileur en ${cpuThread.A?.length ?? 3} paires alternées face à NestJS équipé —
       ${fmt.dec(cpuRow.nodefony, 1)} µs contre ${fmt.dec(cpuRow["nest-fair"], 1)} µs, soit
       <strong>×${fmt.dec(cpuRow.ratio, 3)}</strong> (${cpuRow.separated ? "séparé" : "non séparé"}).
       Le débit agrège le noyau, les autres fils et la machine ; cette grandeur ne garde que le
       travail que le framework impose au fil qui sert les requêtes, à moins de 1 % de dispersion.`,
        )
      : "") +
    (nullPair?.separation === "nette"
      ? warn(
          `Le test nul a rendu une SÉPARATION (${fmt.dec(nullPair.rapportPct, 1)} %) : le banc voit un
       écart entre un camp et lui-même. Les rapports de cette page sont à lire avec cette réserve.`,
        )
      : "") +
    note(
      `La ligne qui compte est <strong>Express équipé</strong>, pas Express nu : comparer un pipeline
       complet à un <code>res.json()</code> ne compare pas le même travail. L'écart
       entre les deux lignes Express (${fmt.int(bench.find((b) => b.id === "express").med)} →
       ${fmt.int(ref.med)} req/s) chiffre le prix de ces fonctionnalités, indépendamment de Nodefony.`,
    ),
);

/**
 * Le cas applicatif : une lecture de 20 lignes puis l'UPDATE de la ligne lue,
 * à ORM, pilote, schéma et base égaux. Chaque ligne porte SON commit : une
 * pièce réutilisée d'une autre séance ne prend pas la provenance de la campagne.
 */
const orm = applicative
  ? (() => {
      const exp = applicative.frameworks?.["express-fair-sqlite"];
      const nfo = applicative.frameworks?.["nodefony-orm"];
      const rows = [];
      if (exp && nfo)
        rows.push([
          "Express équipé + drizzle",
          "GET lecture + écriture",
          `${fmt.int(exp.med)} · ${fmt.int(nfo.med)}`,
          `<strong>${signedGap(applicative.rapportPct)}</strong>`,
          applicative.separation,
          `${fmt.dec(exp.medP99Ms, 1)} · ${fmt.dec(nfo.medP99Ms, 1)}`,
          `<code>${prov?.headCommit ?? "?"}</code>`,
        ]);
      const LABEL = {
        "read-write": "GET lecture + écriture",
        "post-valid": "POST validé (200)",
        "post-422": "POST invalide (422)",
      };
      const cas = [
        ...(applicative.cases ?? []).map((c) => ({
          c,
          ref: "express-fair-sqlite",
          nom: "Express équipé + drizzle",
        })),
        ...nestOrm.map((c) => ({
          c,
          ref: "nest-fair-sqlite",
          nom: "NestJS équipé + drizzle",
        })),
      ];
      for (const { c, ref, nom } of cas) {
        const w = c.frameworks?.[ref];
        const n = c.frameworks?.["nodefony-orm"];
        rows.push([
          nom,
          LABEL[c.id] ?? c.id,
          w && n
            ? `${fmt.int(w.med)} · ${fmt.int(n.med)}`
            : (c.rpsRanges ?? "—"),
          `<strong>${signedGap(c.rapportPct)}</strong>`,
          c.separation,
          w && n
            ? `${fmt.dec(w.medP99Ms, 1)} · ${fmt.dec(n.medP99Ms, 1)}`
            : (c.p99Ms ?? "—"),
          `<code>${c.commit}</code>${c.source ? ` <span title="${c.source}">ⓘ</span>` : ""}`,
        ]);
      }
      return section(
        "Avec une base de données",
        `<p>Une route qui ne fait rien ne ressemble à aucun logiciel. Ce banc exerce ce que fait un vrai
   service : <strong>lire un état, puis l'écrire</strong> — 20 lignes lues avec leurs clés étrangères,
   puis la mise à jour de la ligne lue, sur 10 000 factures SQLite. Les camps utilisent le
   <strong>même ORM, le même pilote, le même schéma</strong> et chacun sa copie de la même base.
   25 connexions (le pilote est synchrone : au-delà, on mesure une file), tirs de
   ${applicative.frameworks?.["nodefony-orm"]?.durSec ?? 60} s.</p>` +
          (figures.get("parts-applicatif") ?? "") +
          table(
            [
              { label: "Témoin" },
              { label: "Requête" },
              { label: "req/s (témoin · Nodefony)", align: "right" },
              { label: "Débit de Nodefony", align: "right" },
              { label: "Séparation" },
              {
                label: "p99 ms (témoin · Nodefony)",
                align: "right",
                dim: true,
              },
              { label: "Commit mesuré", dim: true },
            ],
            rows,
            { id: "tbl-orm" },
          ) +
          csvExport("tbl-orm", "nodefony-applicatif.csv") +
          note(
            `Le budget d'une requête passe de quelques dizaines de microsecondes (route triviale) à près
       d'une milliseconde : <strong>la base domine</strong>, et l'écart entre frameworks devient une
       fraction de ce budget.${
         cas.some((x) => x.c.id === "post-422")
           ? ` Sur le POST invalide, aucune base n'est touchée : il reste un POST nu, et
       l'écart face à Express vient de l'entrée d'audit que Nodefony écrit pour chaque refus, et que
       le témoin n'écrit pas (profil comparé).`
           : ""
       } À débit égal le p99 suit le débit : à
       25 connexions fixes, la latence est inversement proportionnelle au débit.`,
          ),
      );
    })()
  : null;

const tenue = section(
  "Ce que la durée révèle",
  `<p>${Math.round(soak.observedMinutes ?? soak.minutes)} minutes de trafic continu, ${kept.length} fenêtres retenues sur
   ${soak.samples.length} (les premières sont écartées : un tas monte jusqu'à son régime). Ce banc
   cherche une <strong>pente</strong>, pas un écart entre deux mesures bruitées.</p>` +
    // ── DE QUOI la mémoire résidente est-elle FAITE ? ────────────────────
    //
    // Deux courbes superposées — `rss` et le tas — laissaient le lecteur devant
    // une pente montante sans lui dire ce qui monte, et la conclusion qu'il en
    // tirait (« ça fuit ») était fausse. Une pile répond à la question posée :
    // la couche qui grossit est celle que l'allocateur a DÉJÀ rendue au noyau.
    // La courbe `rss` reste tracée PAR-DESSUS (`outsideStack`) pour montrer que
    // la somme des couches le rejoint — une décomposition qui ne referme pas
    // son total ne prouve rien.
    (kept.every((s) => typeof s.footprintMb === "number")
      ? lineChart(
          [
            {
              label: "empreinte système (ce que le noyau compte)",
              color: COLORS.blue,
              points: kept.map((s) => ({ x: s.atSec / 60, y: s.footprintMb })),
            },
            ...(kept.every((s) => typeof s.cleanMb === "number")
              ? [
                  {
                    label: "mappé partageable (code, non modifiable)",
                    color: COLORS.grey,
                    points: kept.map((s) => ({
                      x: s.atSec / 60,
                      y: s.cleanMb,
                    })),
                  },
                ]
              : []),
            {
              label: "pages réutilisables (déjà rendues au noyau)",
              color: COLORS.amber,
              points: kept.map((s) => ({
                x: s.atSec / 60,
                y: s.reclaimableMb ?? 0,
              })),
            },
            {
              label: "rss affiché",
              color: COLORS.red,
              outsideStack: true,
              dashed: true,
              points: kept.map((s) => ({ x: s.atSec / 60, y: s.rssMb })),
            },
          ],
          {
            xLabel: "minutes",
            // Pas de titre d'axe Y ici : le moteur le place en haut à gauche,
            // où il chevauche le sous-titre. L'unité vit donc dans le
            // sous-titre, qui est lu de toute façon.
            stacked: true,
            title: "De quoi la mémoire résidente est faite",
            desc: "en MB — seule la couche du bas coûte quelque chose au système",
          },
        )
      : "") +
    // Le tas SEUL, sur sa propre échelle. Le tracer avec le `rss` écrasait une
    // courbe à 45 MB sous une courbe à 250 : on ne voyait plus rien de celle
    // qui répond à la question « y a-t-il une fuite JavaScript ? ». Et quand la
    // figure empilée est là, le `rss` y est déjà, mieux dit.
    lineChart(
      [
        {
          label: "tas (heap)",
          color: COLORS.green,
          points: kept.map((s) => ({ x: s.atSec / 60, y: s.heapUsedMb })),
        },
        ...(kept.every((s) => typeof s.footprintMb === "number")
          ? []
          : [
              {
                label: "RSS",
                color: COLORS.blue,
                points: kept.map((s) => ({ x: s.atSec / 60, y: s.rssMb })),
              },
            ]),
      ],
      {
        xLabel: "minutes",
        title: "Le tas JavaScript",
        desc: "en MB — sur sa propre échelle, sinon il disparaît sous le rss",
      },
    ) +
    // ── OÙ SONT PASSÉS LES MÉGAOCTETS ? ──────────────────────────────────
    //
    // Une pente dit COMBIEN, jamais OÙ. La cascade décompose la hausse du
    // `rss` en postes qui envoient chacun chercher à un endroit DIFFÉRENT —
    // et rend visible en une seconde que le poste dominant est celui qui ne
    // coûte rien. C'est la figure qui aurait évité trois semaines d'erreur.
    (kept.every((s) => typeof s.reclaimableMb === "number")
      ? figure(
          couple(cascade, {
            // Partir de ZÉRO, pas du `rss` initial : avec un départ à 233 MB,
            // l'axe s'étire jusqu'au sommet et les postes — qui valent quelques
            // mégaoctets — deviennent des traits invisibles. On décompose la
            // VARIATION, qui est la question posée ; le niveau absolu est déjà
            // sur la figure précédente.
            depart: 0,
            // Même raison qu'au-dessus : le titre d'axe chevauche le sous-titre.
            titre: "Où sont passés les mégaoctets",
            sousTitre: `en MB — la hausse du rss (${fmt.dec(kept[0].rssMb, 0)} → ${fmt.dec(kept[kept.length - 1].rssMb, 0)} MB), poste par poste`,
            postes: [
              {
                nom: "tas réservé par V8",
                delta: +(
                  kept[kept.length - 1].heapTotalMb - kept[0].heapTotalMb
                ).toFixed(1),
              },
              {
                nom: "mémoire externe",
                delta: +(
                  kept[kept.length - 1].externalMb - kept[0].externalMb
                ).toFixed(1),
              },
              {
                nom: "pages réutilisables",
                delta: +(
                  kept[kept.length - 1].reclaimableMb - kept[0].reclaimableMb
                ).toFixed(1),
              },
              {
                nom: "empreinte système",
                delta: +(
                  kept[kept.length - 1].footprintMb - kept[0].footprintMb
                ).toFixed(1),
              },
            ],
          }),
          {},
        )
      : "") +
    // ── LE DÉBIT S'ÉRODE-T-IL ? ──────────────────────────────────────────
    //
    // Une courbe de débit se lit mal : elle bruite, et l'œil y voit la pente
    // qu'on lui a annoncée. Trois boîtes disent la DISPERSION — si elles se
    // recouvrent, il ne se passe rien, et aucun commentaire ne peut prétendre
    // le contraire. Cette page a publié « le débit s'érode de 6,4 % » parce
    // qu'elle comparait deux points ; trois boîtes l'auraient démentie.
    (kept.length >= 9
      ? figure(
          couple(boxplot, {
            axeValeur: "req/s",
            titre: "Le débit tient-il ? — la distribution, pas deux points",
            sousTitre: "un tiers du run par boîte",
            data: [
              {
                label: "1ᵉʳ tiers",
                valeurs: kept
                  .slice(0, Math.floor(kept.length / 3))
                  .map((s) => s.rps),
              },
              {
                label: "2ᵉ tiers",
                valeurs: kept
                  .slice(
                    Math.floor(kept.length / 3),
                    Math.floor((kept.length * 2) / 3),
                  )
                  .map((s) => s.rps),
              },
              {
                label: "3ᵉ tiers",
                valeurs: kept
                  .slice(Math.floor((kept.length * 2) / 3))
                  .map((s) => s.rps),
              },
            ],
          }),
          {},
        )
      : "") +
    lineChart(
      [
        {
          label: "débit req/s",
          color: COLORS.accent,
          points: kept.map((s) => ({ x: s.atSec / 60, y: s.rps })),
        },
      ],
      { xLabel: "minutes", yLabel: "req/s" },
    ) +
    cards([
      {
        k: "Tas",
        v: `${fmt.dec(kept[0].heapUsedMb, 1)} → ${fmt.dec(kept[kept.length - 1].heapUsedMb, 1)}`,
        unit: "MB",
        sub: `R² ${fmt.dec(soak.heapR2, 2)} — aucune droite ne décrit ces points`,
      },
      {
        k: "RSS",
        v: `${fmt.dec(kept[0].rssMb, 0)} → ${fmt.dec(kept[kept.length - 1].rssMb, 0)}`,
        unit: "MB",
        // Le cas NÉGATIF ne doit pas ressembler au positif : « montée puis palier »
        // affirmait un palier là où le critère venait de dire qu'il n'était pas
        // confirmé, et les deux libellés se lisaient pareil. Quand on frôle le seuil
        // — ici 8,16 contre 8,10 MB/h, 0,7 % d'écart — le rendu le DIT, plutôt que de
        // trancher dans un sens ou dans l'autre sur du bruit.
        // Un run propre dont l'écart total tient sous le bruit du ramasse-miettes
        // n'a pas de pente à lire : « monte encore » y affirmait une montée de
        // 0,4 MB sur 88 minutes.
        sub: rssFlat
          ? `plat — ${fmt.dec(rssDeltaMb, 1)} MB d'écart, sous le bruit du ramasse-miettes (${fmt.dec(soak.noiseMb, 0)} MB)`
          : isPlateau
            ? "plateau confirmé"
            : rssSlopeLate < rssSlopeAll / 2.5
              ? `palier NON confirmé — ${fmt.dec(rssSlopeLate, 1)} MB/h en seconde moitié, tout près du seuil`
              : "monte encore — à observer plus longtemps",
      },
      {
        k: "Dérive du débit",
        v: `${soak.rpsDriftPct >= 0 ? "+" : ""}${fmt.dec(soak.rpsDriftPct, 1)} %`,
        sub:
          soak.rpsDriftPct >= 1
            ? "il monte — aucune érosion"
            : soak.rpsDriftPct > -1
              ? "stable — aucune érosion"
              : "il baisse — à examiner",
      },
      {
        k: "p99 sur la durée",
        v: fmt.dec(p99s[Math.floor(p99s.length / 2)], 2),
        unit: "ms",
        sub: `médiane · max ${fmt.dec(p99s[p99s.length - 1], 2)} ms`,
      },
    ]) +
    note(
      rssFlat
        ? `<strong>Rien ne monte.</strong> Le tas est plat (${fmt.dec(soak.amplitudeMb, 1)} MB d'écart), le RSS
       aussi : ${fmt.dec(rssDeltaMb, 1)} MB d'écart en ${Math.round(soak.observedMinutes ?? soak.minutes)} minutes, soit
       ${fmt.dec(soak.rssMbPerMillionReq, 3)} MB par million de requêtes servies — la grandeur qui se
       compare d'une machine à l'autre, contrairement aux MB/h, qui suivent le débit.`
        : `<strong>Le RSS monte, et c'est normal.</strong> Le tas, lui, est plat : aucun objet JavaScript
       n'est retenu. Un RSS qui croît puis se stabilise, c'est l'allocateur qui ne rend pas ses arènes au
       système. La distinction se fait en découpant la série : ${
         rssSlopeLate < rssSlopeAll / 2.5
           ? `la pente s'effondre sur la seconde moitié (${fmt.dec(rssSlopeLate, 1)} MB/h contre ${fmt.dec(rssSlopeAll, 1)} MB/h globalement)`
           : `ici elle ne s'effondre pas sur la seconde moitié (${fmt.dec(rssSlopeLate, 1)} MB/h contre ${fmt.dec(rssSlopeAll, 1)} MB/h globalement) : à observer plus longtemps`
       }. Une vraie fuite garde sa pente jusqu'au bout — c'est ce qui la définit.`,
    ),
);

const capaciteCards = [
  capRamTls && {
    k: "RAM par socket WebSocket",
    v: fmt.dec(capRamTls.heapKB, 1),
    unit: "Ko",
    sub: `tas retenu, TLS terminé par Node${capRamClear ? ` · ${fmt.dec(capRamClear.heapKB, 1)} Ko si le TLS est terminé en amont` : ""}`,
  },
  !capRamTls &&
    capRamClear && {
      k: "RAM par socket WebSocket",
      v: fmt.dec(capRamClear.heapKB, 1),
      unit: "Ko",
      sub: `tas retenu, TLS terminé en amont${rawRamTls ? ` · TLS terminé par Node : non publiable (runs de ${fmt.dec(rawRamTls.min, 1)} à ${fmt.dec(rawRamTls.max, 1)} Ko)` : ""}`,
    },
  capHttps && {
    k: "Latence à vide (HTTPS)",
    v: `${fmt.dec(capHttps.p50, 2)} / ${fmt.dec(capHttps.p95, 2)} / ${fmt.dec(capHttps.p99, 2)}`,
    unit: "ms",
    sub: "p50 / p95 / p99, une requête à la fois",
  },
  cpuRow && {
    k: "CPU du fil principal",
    v: fmt.dec(cpuRow.nodefony, 1),
    unit: "µs/req",
    sub: `face à ${fmt.dec(cpuRow["nest-fair"], 1)} µs/req chez NestJS équipé`,
  },
  (capEchoTls || capEchoClear) && {
    k: "Écho WebSocket",
    v: fmt.int((capEchoTls ?? capEchoClear).observed),
    unit: "msg/s",
    sub: [
      capEchoTls ? "en TLS" : "en clair",
      capEchoTls && capEchoClear
        ? `${fmt.int(capEchoClear.observed)} msg/s en clair`
        : null,
      capFanout
        ? `diffusion 1→${capFanout.n} : ${fmt.int(capFanout.observed)} livraisons/s`
        : null,
    ]
      .filter(Boolean)
      .join(" · "),
  },
].filter(Boolean);

const capacite = section(
  "Les constantes d'un pod",
  (capacity
    ? `<p>Mesurées par <code>capacity.mjs</code> en <strong>${capacity.mode ?? "?"}</strong>, Node
       ${capacity.node ?? "?"}, commit <code>${capacity.headCommit ?? "?"}</code>, le
       ${capacity.measuredAt} : ${capacity.repeat} runs de ${capacity.params?.SECONDS ?? "?"} s par
       constante, messages WebSocket de ${fmt.int(capacity.params?.PAYLOAD ?? 0)} octets, serveur saturé (ELU relevé pendant la charge). Une constante dont les runs
       divergent de plus de ±${Math.round((capacity.params?.MAX_SPREAD ?? 0) * 50)} %, ou dont l'ELU n'a pas été relevé, n'est
       pas affichée. Le CPU du fil principal vient de la campagne de comparaison, pas de ce banc ;
       le débit HTTP d'un pod aussi — ce banc charge le serveur depuis un client Node, plus lent
       que <code>wrk</code>, et son débit HTTP n'est pas publié.</p>${
         capEchoTls &&
         capEchoClear &&
         capEchoClear.observed < capEchoTls.observed
           ? `<p>L'écho WebSocket <strong>en clair</strong> sort plus lent qu'en TLS sur ce banc
       (${fmt.int(capEchoClear.observed)} contre ${fmt.int(capEchoTls.observed)} msg/s). Ce n'est pas un
       gain du TLS : c'est la façon dont Node lit un trafic en rafale (ici ${capacity.params?.WINDOW}
       messages en vol par socket), reproduite sur un serveur <code>ws</code> nu, sans Nodefony. Le
       déchiffrement remet au serveur des blocs qui portent plusieurs messages ; en clair, chaque
       segment le réveille presque seul — un appel système, un rappel, une analyse de trame. Mesuré
       sur le serveur nu, en messages par lecture : <strong>6,8 contre 2,4</strong> à 5 octets,
       <strong>5,4 contre 2,2</strong> à 1 Ko. Le coût fixe d'une lecture domine tant que les
       messages sont petits ; à 4 Ko le clair repasse devant (~45 000 contre ~40 000 msg/s, séries
       séparées). Preuve rejouable : <code>ws-tls-batching.mjs</code>.</p>`
           : ""
       }`
    : `<p><strong>Constantes non mesurées pour cette version</strong> : aucun relevé de
       <code>capacity.mjs</code> n'a été composé dans le jeu de données. Le calculateur n'ajoute
       alors aucune mémoire par socket.</p>`) +
    (capaciteCards.length ? cards(capaciteCards) : "") +
    calculator({
      id: "pods",
      inputs: [
        {
          id: "rps",
          label: "Trafic visé (requêtes/s)",
          value: 2000,
          min: 1,
          step: 100,
        },
        {
          id: "marge",
          label: "Charge max par pod (%)",
          value: 70,
          min: 10,
          max: 100,
          step: 5,
        },
        {
          id: "ramPod",
          label: "RAM allouée par pod (MB)",
          value: 768,
          min: 128,
          step: 128,
        },
        {
          id: "ws",
          label: "Sockets WebSocket simultanées",
          value: 0,
          min: 0,
          step: 100,
        },
      ],
      constants: {
        RPS_POD: Math.round(nf.med),
        RSS_BASE: Math.round(kept[kept.length - 1].rssMb),
        WS_KB: ramForCalc ? Math.round(ramForCalc.heapKB * 10) / 10 : 0,
      },
      compute: `(v, K) => {
        const util = Math.min(Math.max(v.marge, 10), 100) / 100;
        const parPod = K.RPS_POD * util;
        const pods = Math.max(1, Math.ceil(v.rps / parPod));
        const wsParPod = pods > 0 ? Math.ceil(v.ws / pods) : 0;
        const ramWs = (wsParPod * K.WS_KB) / 1024;
        const ramPod = K.RSS_BASE + ramWs;
        const alerts = [];
        if (ramPod > v.ramPod) alerts.push("La RAM allouée (" + v.ramPod + " MB) est SOUS le besoin estimé (" + Math.ceil(ramPod) + " MB) — le pod sera tué par l'orchestrateur.");
        if (v.ramPod < K.RSS_BASE * 1.3) alerts.push("Marge mémoire faible : moins de 30 % au-dessus du RSS mesuré au repos.");
        if (util > 0.85) alerts.push("Au-delà de 85 % de charge par pod, la p99 se dégrade avant le débit : garder de la marge.");
        return {
          alerts,
          html: "<table><tbody>"
            + "<tr><th>Pods nécessaires</th><td><strong>" + pods + "</strong></td></tr>"
            + "<tr><th>Débit par pod retenu</th><td>" + Math.round(parPod) + " req/s (" + Math.round(util*100) + " % de " + K.RPS_POD + ")</td></tr>"
            + "<tr><th>Sockets WS par pod</th><td>" + wsParPod + "</td></tr>"
            + "<tr><th>RAM estimée par pod</th><td>" + Math.ceil(ramPod) + " MB <span style=\\"opacity:.6\\">(" + K.RSS_BASE + " MB de base + " + ramWs.toFixed(1) + " MB de sockets)</span></td></tr>"
            + "<tr><th>RAM totale du déploiement</th><td>" + (pods * v.ramPod) + " MB</td></tr>"
            + "</tbody></table>"
        };
      }`,
    }) +
    note(
      `${
        ramForCalc && !capRamTls
          ? `La mémoire par socket retenue est celle du TLS terminé en amont : la mesure avec TLS terminé par Node n'est pas publiable pour cette version. `
          : ""
      }Le débit par pod (<strong>${fmt.int(nf.med)} req/s</strong>) vient du comparatif ci-dessus, mesuré
       sur une route sans base de données. Une route qui lit et écrit une base — le banc applicatif,
       vingt lectures puis une écriture SQLite — descend à ~${fmt.int(applicative?.frameworks?.["nodefony-orm"]?.med ?? 0)} req/s sur ce même
       poste : c'est la base qui borne. Pour dimensionner un déploiement réel, refaire la mesure sur
       la cible, avec sa base.`,
    ),
);

const limites = section(
  "Ce que ces chiffres ne disent PAS",
  warn(
    `<p>Un rapport qui ne montre que ses bons résultats rassure au lieu d'aider à décider. Les limites
     de cette campagne, nommées :</p>
     <ul>
       <li><strong>${Math.round(soak.observedMinutes ?? soak.minutes)} minutes ne sont pas trois jours.</strong> Ce soak élimine les fuites
           grossières. Une fuite lente — quelques mégaoctets par heure — resterait invisible ici et
           tuerait un pod au bout d'une semaine.</li>
       <li><strong>Aucune valeur ABSOLUE n'est transposable.</strong> Poste de développement, macOS,
           ${cpus} cœurs logiques, base SQLite dans le processus. Les comparaisons
           <em>à l'intérieur</em> de cette page sont valides (même décor des deux côtés) ; les chiffres
           bruts, non.</li>
       <li><strong>La parité prouve le résultat, pas le travail.</strong> Nodefony tient en plus,
           sur chaque requête, une portée d'injection, un contexte commun à HTTP et WebSocket, un
           délai de réponse armé : ce travail invisible est décomposé, et ses pistes de gain
           nommées, dans <a href="../analyses/">Où part le temps</a>.</li>
       <li><strong>Le multi-pod sous trafic réel n'est pas couvert ici</strong> — fan-out entre pods,
           backplane Redis, cohérence des sessions. D'autres bancs le font, pas celui-ci.</li>
       <li><strong>Le démarrage à froid coûte.</strong> Un pipeline riche présente plus de fonctions
           distinctes à optimiser au JIT : les premiers milliers de requêtes d'un pod neuf sont plus
           lentes. À couvrir par une sonde de disponibilité qui attend, ou un préchauffage.</li>
       <li><strong>Aucune mesure ne remplace des heures de vol.</strong> C'est le déficit réel, et il ne
           se comble pas en codant : il se comble en étant déployé.</li>
     </ul>`,
  ),
  // Le verdict y renvoie (« il est nommé plus bas ») : sans `id`, le lien était mort.
  { id: "limites" },
);

const decor = section(
  "Décor et provenance",
  table(
    [{ label: "Élément" }, { label: "Valeur" }],
    [
      ["Node.js", node],
      ["Cœurs logiques", cpus],
      ...(cpuModel ? [["Processeur", cpuModel]] : []),
      ...(Object.keys(witnesses).length
        ? [
            [
              "Témoins",
              Object.entries(witnesses)
                .filter(([, v]) => v)
                .map(([k, v]) => `${k} ${v}`)
                .join(" · "),
            ],
          ]
        : []),
      [
        "Concurrence (wrk)",
        `c${nf.conn} · ${nf.threads} fils · ${nf.durSec}s par tir`,
      ],
      ["Route du comparatif", `<code>${nf.url}</code>`],
      ["Route du soak", `<code>${soak.url}</code>`],
      [
        "Tirs par mesure",
        "3, médiane retenue, refus au-delà de 3 % de dispersion",
      ],
      [
        "Fenêtres du soak",
        `${soak.samples.length} × ${soak.windowSec}s, ${soak.skipped} écartée(s)`,
      ],
    ],
  ) +
    `<pre><code># toute la campagne publiée (parité, paires, ORM, CPU du fil, soak)
caffeinate -dims bash .claude/skills/nodefony-load-test/scripts/perf-campaign.sh --at 01:30
# une pièce seule, ex. le face-à-face NestJS
bash .claude/skills/nodefony-load-test/scripts/perf-campaign.sh --only "parite nest-fair"
# une paire à la main (alternance A₁ B₁ A₂ B₂ + verdict de séparation)
BENCH_CONN=64 BENCH_WARMUP=20 bash .claude/skills/nodefony-load-test/bench-frameworks/bench-pairs.sh nest-fair nodefony
# le fichier publié, composé depuis le dossier de campagne
node .claude/skills/nodefony-load-test/scripts/perf-compose.mjs --campaign tmp/perf-campaign-&lt;date&gt; --data docs/performance/data/&lt;version&gt;.json

# tenue dans la durée
node .claude/skills/nodefony-load-test/scripts/soak.mjs --minutes ${soak.minutes} --window ${soak.windowSec}

# capacité — serveur de PRODUCTION (NF_BENCH_ROUTE=1, modules de banc autorisés)
node .claude/skills/nodefony-load-test/scripts/capacity.mjs --http-path /nodefony/kernel/bench --seconds 8 --json tmp/capacity.json

# cette page
node .claude/skills/nodefony-load-test/scripts/prod-readiness-report.mjs</code></pre>`,
);

/* ── Découpage en PAGES ───────────────────────────────────────────────────
 *
 * 🔴 UNE SEULE PAGE NOYAIT SON LECTEUR. Elle empilait le verdict, le comparatif,
 * quatre figures de tenue dans la durée, un calculateur de dimensionnement, les
 * limites et le décor — plusieurs milliers de pixels de haut, sans autre repère
 * qu'une barre de défilement. Constaté sur un lecteur réel : il a trouvé la page,
 * et n'y a pas trouvé les graphes.
 *
 * Le découpage suit les QUESTIONS, pas la structure du script : « où se
 * situe-t-il ? », « est-ce que ça tient ? », « combien de pods ? », « comment
 * l'avez-vous mesuré ? ». L'accueil répond en trente secondes et renvoie ; chaque
 * page répond à une seule chose, et porte la navigation vers les autres.
 *
 * Les données restent EMBARQUÉES sur l'accueil, à un seul endroit : les répliquer
 * sur cinq pages multiplierait le poids sans rien ajouter, et deux copies d'un
 * jeu de mesures finissent par diverger.
 */
const PAGES = [
  { slug: "", titre: "Le verdict", quoi: "la réponse en trente secondes" },
  {
    slug: "comparatif",
    titre: "Où se situe Nodefony",
    quoi: "le débit face à Express et NestJS qui font le même travail",
  },
  ...(orm
    ? [
        {
          slug: "applicatif",
          titre: "Avec une base de données",
          quoi: "lecture et écriture SQLite, face à Express et NestJS équipés",
        },
      ]
    : []),
  {
    slug: "duree",
    titre: "La tenue dans la durée",
    quoi: "mémoire et débit sous charge continue",
  },
  {
    slug: "dimensionner",
    titre: "Dimensionner un pod",
    quoi: "combien d'exemplaires pour votre trafic",
  },
  {
    slug: "methode",
    titre: "Méthode et décor",
    quoi: "la machine, le protocole, et les commandes qui rejouent chaque chiffre",
  },
];

/** La navigation, rendue du point de vue de la page COURANTE. */
const nav = (courant) =>
  `<nav class="perf-nav" aria-label="Sections du dossier">` +
  PAGES.map((x) => {
    const href =
      courant === x.slug ? null : x.slug === "" ? "../" : `../${x.slug}/`;
    const cible = courant === "" && x.slug !== "" ? `./${x.slug}/` : href;
    return cible === null
      ? `<span aria-current="page">${x.titre}</span>`
      : `<a href="${cible}">${x.titre}</a>`;
  }).join("") +
  `</nav>`;

const STYLE_NAV = `
.perf-nav { display:flex; flex-wrap:wrap; gap:.35rem .5rem; margin:0 0 1.6rem;
  padding:.55rem .7rem; border:1px solid rgba(128,128,128,.28); border-radius:10px;
  font-size:13.5px; max-width:none; }
.perf-nav a, .perf-nav span { padding:.2rem .5rem; border-radius:6px; text-decoration:none; }
.perf-nav a:hover { background:rgba(128,128,128,.14); }
.perf-nav [aria-current="page"] { font-weight:650; background:rgba(128,128,128,.16); }`;

const pied = (courant) =>
  (courant === ""
    ? `<a href="../">← Toutes les versions</a> · <a href="../../">Documentation</a>`
    : `<a href="../">← Le verdict</a> · <a href="../../">Toutes les versions</a>`) +
  ` — généré par <code>node .claude/skills/nodefony-load-test/scripts/prod-readiness-report.mjs</code> — Node ${node}`;

/**
 * L'accueil ne répète pas les sections : il les ANNONCE. Trois cartes qui disent
 * ce qu'on trouve derrière chaque lien — un sommaire qui n'énonce que des titres
 * oblige à ouvrir pour savoir, et c'est exactement ce qu'on cherche à éviter.
 */
const sommaire = section(
  `Le dossier, en ${PAGES.length - 1} pages`,
  cards(
    PAGES.filter((x) => x.slug !== "").map((x) => ({
      k: x.titre,
      v: `<a href="./${x.slug}/"><strong>Ouvrir</strong></a>`,
      sub: x.quoi,
    })),
  ),
);

const corps = {
  "": [printButton() + deckControls(), verdict, sommaire, limites],
  comparatif: [comparatif],
  ...(orm ? { applicatif: [orm] } : {}),
  duree: [tenue],
  dimensionner: [capacite],
  methode: [
    decor,
    ...(figures.has("qualite")
      ? [section("La qualité des séries publiées", figures.get("qualite"))]
      : []),
  ],
};

const titres = {
  "": "Nodefony peut-il partir en production ?",
  comparatif: "Où se situe Nodefony",
  applicatif: "Avec une base de données",
  duree: "La tenue dans la durée",
  dimensionner: "Dimensionner un pod",
  methode: "Méthode et décor",
};

const soustitres = {
  "": "Trois mesures — débit à travail égal, tenue dans la durée, dimensionnement d'un pod — et ce qu'elles ne prouvent pas.",
  comparatif:
    "Le débit, face à un serveur nu et face à Express et NestJS munis des mêmes garanties.",
  applicatif:
    "Une lecture et une écriture par requête, à ORM, pilote et base égaux.",
  duree:
    "Ce qu'un banc de dix secondes ne peut pas voir : la mémoire et le débit sur la durée.",
  dimensionner:
    "Des constantes mesurées, un calculateur, et ce que le modèle suppose.",
  methode:
    "La machine, le protocole, les commandes qui rejouent chaque chiffre — et ce qu'un décor sale déplace.",
};

const dossierOut = path.dirname(OUT);
let ecrites = 0;
// Rendue DANS le site (`--site-url` avec `--site-path`), chaque page porte son
// référencement — titre et description PROPRES à la version, canonique, aperçu,
// données structurées — par la brique du site (`scripts/site/lib/seo-head.mjs`),
// jamais recopié ici. Hors site (rapport local), rien ne change.
const SITE_URL = arg("site-url", "").replace(/\/+$/, "");
const seo =
  SITE_URL && SITE_PATH
    ? {
        ...(await import(
          new URL("../../../../scripts/site/lib/seo-head.mjs", import.meta.url)
            .href
        )),
        ...(await import(
          new URL(
            "../../../../scripts/site/lib/page-summary.mjs",
            import.meta.url,
          ).href
        )),
      }
    : null;
/** Le `<head>` de référencement d'une page de la version, ou rien hors site. */
function seoOf(slug) {
  if (seo === null) return {};
  const version = dataset?.version ?? "";
  const title = version
    ? `${titres[slug]} — Nodefony ${version}`
    : titres[slug];
  const description = seo.clipSummary(
    version ? `Nodefony ${version} — ${soustitres[slug]}` : soustitres[slug],
  );
  const url = `${SITE_URL}${SITE_PATH}${slug ? `${slug}/` : ""}`;
  return {
    documentTitle: seo.brandTitle(title),
    head: seo.seoHead({
      image: seo.siteImage(SITE_URL),
      noindex: process.argv.includes("--noindex"),
      // Le plan qui couvre la page (llms.txt v2) : un seul, à la racine du site.
      describedBy: `${SITE_URL}/llms.txt`,
      title,
      description,
      url,
      jsonLd: seo.webPage({ title, description, url, siteUrl: SITE_URL }),
    }),
  };
}

for (const page of PAGES) {
  const html = doc({
    ...seoOf(page.slug),
    nav: siteNav
      ? siteNav(`${SITE_PATH}${page.slug ? `${page.slug}/` : ""}`)
      : "",
    style: STYLE_GRAPHES + STYLE_NAV,
    title: titres[page.slug],
    subtitle: soustitres[page.slug],
    sections: [nav(page.slug), ...corps[page.slug]],
    footer: pied(page.slug),
    // Les données ne sont embarquées QUE sur l'accueil (cf le commentaire
    // ci-dessus) : cinq copies pèseraient cinq fois et divergeraient un jour.
    ...(page.slug === ""
      ? {
          data: {
            comparatif: bench,
            paires: pairs,
            applicatif: applicative?.frameworks ?? null,
            applicatifNest: nestOrm,
            cpuFil: cpuThread?.rows ?? null,
            soak,
            capacite: capacity,
            etages: dataset?.stages ?? null,
            profil: dataset?.profile ?? null,
            binaire: dataset?.binary ?? null,
            temoins: witnesses,
          },
        }
      : {}),
  });
  const cible =
    page.slug === "" ? OUT : path.join(dossierOut, page.slug, "index.html");
  mkdirSync(path.dirname(cible), { recursive: true });
  writeFileSync(cible, html);
  ecrites++;
  console.log(
    `  ${page.slug === "" ? "(accueil)" : page.slug} — ${(html.length / 1024).toFixed(0)} Ko`,
  );
}
console.log(`rapport écrit : ${ecrites} pages sous ${dossierOut}`);
