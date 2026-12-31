/**
 * Gate de budget bundle des subpaths client (ADR-0007 D10).
 *
 * Ce que ce script mesure, et pourquoi ainsi :
 *
 * - **L'artefact PUBLIÉ, pas les sources.** Il part de `dist/client/**`, ce que
 *   le consommateur reçoit vraiment par npm. Mesurer les sources reviendrait à
 *   certifier un fichier que personne n'installe.
 * - **Bundlé, minifié, gzippé.** Le `dist` est émis en
 *   `preserveModules` : la taille du seul `index.js` ne veut rien dire, il ne
 *   fait que réexporter. Ce qui compte est ce que le bundler d'une application
 *   tire derrière l'entry — donc on le tire, avec le bundler DU DÉPÔT (rolldown),
 *   et on gzippe par `node:zlib`. Aucun outil tiers ne re-bundle avec un autre
 *   moteur : la mesure porte sur la chaîne réelle.
 * - **Le code à la demande ne compte pas dans le budget.** Un `import()` n'est
 *   téléchargé que par la page qui s'en sert : le compter refuserait une entry
 *   justement parce qu'elle est bien découpée. Sa taille s'affiche à côté.
 * - **Les peerDeps de vue restent externes** (react, vue, angular, svelte) :
 *   elles sont fournies par l'application ; les compter gonflerait un budget de
 *   code qu'on ne livre pas.
 * - **Une entry qui s'appuie sur une autre se mesure en INCRÉMENT** (`base`
 *   dans le fichier de budgets). `nodefony/react` importe le client (socket,
 *   SSE, JSON-RPC) : une application React charge les deux, et mesurée seule
 *   l'entry comptait le client une seconde fois. On mesure alors
 *   gzip(base + entry) − gzip(base) : ce que l'entry AJOUTE à la page.
 *
 * Sortie : un tableau, et un code de sortie non nul au premier dépassement.
 *
 * @example
 * ```bash
 * npm run size:check
 * npm run size:check -- --json
 * ```
 *
 * @usage npm run size:check
 * @usage npm run size:check -- --json
 */
import { readFileSync, existsSync, statSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gzipSync } from "node:zlib";
import { rolldown } from "rolldown";
import { REPO_ROOT as ROOT } from "../lib/repo-root.mjs";

const BUDGETS = path.join(ROOT, ".size-budgets.json");

/** Les runtimes de vue sont fournis par l'application — jamais dans notre budget. */
const isPeer = (id) =>
  ["react", "react-dom", "vue", "svelte"].includes(id) ||
  id.startsWith("react/") ||
  id.startsWith("react-dom/") ||
  id.startsWith("vue/") ||
  id.startsWith("@angular/") ||
  id.startsWith("svelte/");

/**
 * Sépare ce que la page télécharge en important l'entrée (elle et ses imports
 * statiques, à toute profondeur) de ce qu'un `import()` ira chercher plus tard.
 *
 * @param {import("rolldown").RolldownOutput["output"]} output - sortie du bundler
 */
function splitByLoading(output) {
  const chunks = output.filter((o) => o.type === "chunk");
  const byName = new Map(chunks.map((c) => [c.fileName, c]));
  const initial = new Set(chunks.filter((c) => c.isEntry));
  // Un Set se parcourt en s'allongeant : la fermeture se fait en un passage.
  for (const chunk of initial) {
    for (const name of chunk.imports) {
      const next = byName.get(name);
      if (next) initial.add(next);
    }
  }
  return {
    initial: [...initial],
    lazy: chunks.filter((c) => !initial.has(c)),
  };
}

/**
 * Taille gzip, en kilo-octets, des fichiers donnés une fois tirés ensemble et
 * minifiés. Chacun est importé en espace de noms : aucun export n'est élagué,
 * et deux entries qui exportent le même nom ne s'annulent pas.
 *
 * @returns `kb`, ce que l'import fait télécharger, et `lazyKB`, ce qui reste à la demande
 */
export async function measure(files, gzipLevel, { wrap = true } = {}) {
  const ENTRY = "\0size-entry";
  const source =
    files
      .map((f, i) => `import * as e${i} from ${JSON.stringify(f)};`)
      .join("\n") + `\nexport { ${files.map((_, i) => `e${i}`).join(", ")} };`;
  const bundle = await rolldown({
    // Une entry seule se tire telle quelle : l'enveloppe en espace de noms
    // n'est utile qu'à la soustraction, où les deux mesures la portent.
    input: wrap ? ENTRY : files[0],
    platform: "browser",
    external: isPeer,
    plugins: [
      {
        name: "size-entry",
        resolveId: (id) => (id === ENTRY ? id : null),
        load: (id) => (id === ENTRY ? source : null),
      },
    ],
    // Le journal de rolldown n'a rien à dire ici : un avertissement de
    // résolution rendrait la sortie illisible sans changer la mesure.
    onLog: () => {},
  });
  const { output } = await bundle.generate({
    format: "esm",
    minify: true,
    sourcemap: false,
  });
  await bundle.close();
  const gzipKB = (chunks) =>
    chunks.length === 0
      ? 0
      : gzipSync(Buffer.from(chunks.map((c) => c.code).join(""), "utf8"), {
          level: gzipLevel,
        }).length / 1024;
  const { initial, lazy } = splitByLoading(output);
  return { kb: gzipKB(initial), lazyKB: gzipKB(lazy) };
}

async function main() {
  const asJson = process.argv.includes("--json");
  const config = JSON.parse(readFileSync(BUDGETS, "utf8"));
  const rows = [];
  let failed = 0;

  for (const entry of config.entries) {
    // Un chemin qui VOYAGE (le fichier de budgets) s'écrit en `/` ; un chemin
    // qu'on OUVRE se recompose natif.
    const file = path.join(ROOT, ...entry.file.split("/"));
    if (!existsSync(file)) {
      console.error(
        `✖ ${entry.subpath} — artefact absent : ${entry.file}\n` +
          `  Le budget porte sur ce que npm publie. Lancer \`npm run build\` d'abord.`,
      );
      process.exit(2);
    }
    const level = config.gzipLevel ?? 9;
    const base = entry.base
      ? config.entries.find((e) => e.subpath === entry.base)
      : null;
    if (entry.base && !base) {
      console.error(`✖ ${entry.subpath} — base inconnue : ${entry.base}`);
      process.exit(2);
    }
    const baseFile = base ? path.join(ROOT, ...base.file.split("/")) : null;
    let { kb, lazyKB } = baseFile
      ? await measure([baseFile, file], level)
      : await measure([file], level, { wrap: false });
    if (baseFile) {
      const under = await measure([baseFile], level);
      kb -= under.kb;
      lazyKB = Math.max(0, lazyKB - under.lazyKB);
    }
    const over = kb > entry.budgetKB;
    if (over) failed += 1;
    rows.push({
      subpath: entry.subpath,
      kb: Number(kb.toFixed(2)),
      lazyKB: Number(lazyKB.toFixed(2)),
      budgetKB: entry.budgetKB,
      referenceKB: entry.referenceKB,
      deltaKB: Number((kb - entry.referenceKB).toFixed(2)),
      base: entry.base ?? null,
      over,
      builtAt: statSync(file).mtime.toISOString(),
    });
  }

  if (asJson) {
    console.log(JSON.stringify({ failed, rows }, null, 2));
  } else {
    const pad = (s, n) => String(s).padEnd(n);
    console.log("\n  Budgets bundle client (gzip, ADR-0007 D10)\n");
    for (const r of rows) {
      const sign = r.deltaKB >= 0 ? "+" : "";
      console.log(
        `  ${pad(r.subpath, 20)} ${pad(r.kb.toFixed(1) + " KB", 10)}` +
          `/ ${pad(r.budgetKB + " KB", 8)} ${r.over ? "✖ DÉPASSÉ" : "✅"}` +
          `   (référence ${r.referenceKB} KB, ${sign}${r.deltaKB})` +
          (r.base ? `   au-delà de ${r.base}` : "") +
          (r.lazyKB > 0 ? `   + ${r.lazyKB} KB à la demande` : ""),
      );
    }
    console.log("");
  }

  if (failed > 0) {
    console.error(
      `✖ ${failed} budget(s) dépassé(s) — blocker de release (ADR-0007 D10).\n` +
        `  Un budget ne se relève pas pour faire passer un merge : il se relève par un ADR.`,
    );
    process.exit(1);
  }
}

if (
  process.argv[1] &&
  path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
) {
  await main();
}
