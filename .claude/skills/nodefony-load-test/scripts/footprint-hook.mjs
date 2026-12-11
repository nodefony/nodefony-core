/**
 * Crochet de banc (`footprint-bench.mjs`) — chargé par `--import=<ce fichier>`.
 * Compte chaque module chargé PAR PAQUET (ESM et CJS, crochets synchrones de
 * `node:module`), attend que le chargement se taise, force deux collectes,
 * écrit la mesure dans `NF_FOOTPRINT_OUT`, puis sort.
 *
 * Mesurer au SILENCE et non à la sortie : un démon ou un serveur ne sort jamais
 * de lui-même (`heap-at-exit.mjs` couvre le run ponctuel).
 *
 * Aucun import de `nodefony` ici : importer le paquet depuis ce crochet
 * inscrirait une seconde copie au registre d'instances (garde de dualité).
 */
import { registerHooks } from "node:module";
import { writeFileSync } from "node:fs";

const out = process.env.NF_FOOTPRINT_OUT;
const QUIET_S = Number(process.env.NF_FOOTPRINT_QUIET_S ?? 2.5);
/**
 * Paquets comptés PAR SOUS-DOSSIER (`NF_FOOTPRINT_SPLIT=drizzle-orm`) : un
 * paquet qui livre plusieurs variantes sous un même nom (un dialecte par
 * dossier) se lit alors `paquet/dossier`, les fichiers de sa racine
 * `paquet/(racine)`. Sans la variable, un paquet = une ligne.
 */
const SPLIT = new Set(
  (process.env.NF_FOOTPRINT_SPLIT ?? "").split(",").filter(Boolean),
);
const loaded = new Map();
let total = 0;
let builtins = 0;
let lastLoadS = process.uptime();

function packageOf(url) {
  if (url.startsWith("node:")) return null;
  const nm = url.lastIndexOf("/node_modules/");
  if (nm !== -1) {
    const rest = url.slice(nm + 14).split("/");
    const scoped = rest[0].startsWith("@");
    const name = scoped ? `${rest[0]}/${rest[1]}` : rest[0];
    if (!SPLIT.has(name)) return name;
    const tail = rest.slice(scoped ? 2 : 1);
    return tail.length > 1 ? `${name}/${tail[0]}` : `${name}/(racine)`;
  }
  const pk = url.match(/\/src\/packages\/(@nodefony\/[^/]+)\//);
  if (pk) return pk[1];
  if (url.includes("/src/nodefony/")) return "nodefony";
  return "(app)";
}

registerHooks({
  load(url, context, nextLoad) {
    const pkg = packageOf(url);
    if (pkg === null) builtins++;
    else {
      total++;
      loaded.set(pkg, (loaded.get(pkg) ?? 0) + 1);
    }
    lastLoadS = process.uptime();
    return nextLoad(url, context);
  },
});

const timer = setInterval(() => {
  if (process.uptime() - lastLoadS < QUIET_S) return;
  clearInterval(timer);
  globalThis.gc?.();
  globalThis.gc?.();
  const m = process.memoryUsage();
  const r = process.resourceUsage();
  const data = {
    bootS: lastLoadS,
    rssMB: m.rss / 1048576,
    heapUsedMB: m.heapUsed / 1048576,
    externalMB: m.external / 1048576,
    maxRssMB: r.maxRSS / 1024,
    cpuMs: (r.userCPUTime + r.systemCPUTime) / 1000,
    modules: total,
    builtins,
    byPackage: Object.fromEntries([...loaded].sort((a, b) => b[1] - a[1])),
  };
  if (out) writeFileSync(out, JSON.stringify(data));
  process.exit(0);
}, 250);
timer.unref();
