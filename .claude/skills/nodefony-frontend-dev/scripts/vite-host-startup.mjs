#!/usr/bin/env node
/**
 * Mesure le démarrage d'un hôte Vite de développement, famille par famille :
 * temps jusqu'à « prêt », mémoire, puis première transformation de chaque
 * entrée — le coût qu'une famille ferait payer aux autres si elle partageait
 * leur instance (#1176).
 *
 * Fidélité : chaque démarrage est un process NEUF qui charge le service hôte
 * BÂTI (`createViteHostService`, `dist/`) — le code que le superviseur lance —,
 * sur une config produite par le générateur du framework
 * (`ViteConfigGenerator`) à partir des entrées réelles de l'application de
 * développement. Le temps se lit sur l'horloge du process mesuré, depuis sa
 * naissance (`performance.now()`) : démarrage de Node et chargement de Vite
 * compris, comme pour un hôte relancé.
 *
 * Isolation : rien n'est écrit à côté des fronts. Les configs vont sous
 * `tmp/bench/vite-startup/`, avec un `cacheDir` PROPRE — partager celui de
 * l'hôte qui tourne le viderait sous ses pieds. Ports hors du bloc de
 * l'application. Le `nodefony development` en cours n'est pas touché.
 *
 * Deux états de cache :
 * - `cold` : `cacheDir` vidé avant chaque démarrage — premier démarrage d'un
 *   poste, ou après un changement de dépendances ;
 * - `warm` : `cacheDir` gardé — l'hôte relancé sur un poste qui a déjà servi.
 *
 * Usage :
 *   node .claude/skills/nodefony-frontend-dev/scripts/vite-host-startup.mjs [--runs 5] [--variants a,b] [--states cold,warm]
 *
 * @usage node .claude/skills/nodefony-frontend-dev/scripts/vite-host-startup.mjs --runs 5
 */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import http from "node:http";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const REPO = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "..",
);
const FRONTEND_DIST = path.join(
  REPO,
  "src",
  "packages",
  "@nodefony",
  "frontend",
  "dist",
  "nodefony",
  "service",
);
const OUT = path.join(REPO, "tmp", "bench", "vite-startup");
const HOST = "127.0.0.1";
/** Hors du bloc de l'application (5151-5160 et leurs voisins). */
const BASE_PORT = 5790;

/** Une entrée front, sous la forme que le superviseur passe au générateur. */
function entry(moduleName, entryName, type, root, entryFile) {
  const abs = path.join(REPO, root);
  return {
    moduleName,
    entryName,
    type,
    root: abs,
    entryFile: path.join(abs, entryFile),
    outDir: path.join(path.dirname(abs), "public", "dist"),
    publicPath: `/_assets/${moduleName}/`,
  };
}

/** Les entrées de l'application de développement, famille `default` d'abord. */
const DEFAULT_ENTRIES = [
  entry("demo", "demo", "react19", "src/demo/frontend", "src/main.tsx"),
  entry(
    "test-frontend-react",
    "test-frontend-react",
    "react19",
    "src/modules/test-frontend-react/frontend",
    "src/main.tsx",
  ),
  entry(
    "test-frontend-vue",
    "test-frontend-vue",
    "vue3",
    "src/modules/test-frontend-vue/frontend",
    "src/main.ts",
  ),
  entry(
    "test-frontend-svelte",
    "test-frontend-svelte",
    "svelte5",
    "src/modules/test-frontend-svelte/frontend",
    "src/main.ts",
  ),
  entry(
    "mediasoup",
    "mediasoup",
    "vue3",
    "src/modules/mediasoup/frontend",
    "src/main.ts",
  ),
  entry(
    "studio",
    "studio",
    "react19",
    "src/packages/@nodefony/studio/frontend",
    "src/main.tsx",
  ),
  entry(
    "langchain",
    "langchain-page",
    "react19",
    "src/modules/langchain/frontend",
    "src/main.tsx",
  ),
];
const ANGULAR_ENTRY = entry(
  "test-frontend-angular",
  "test-frontend-angular",
  "angular",
  "src/modules/test-frontend-angular/frontend",
  "src/main.ts",
);

/**
 * Les variantes du ticket. `typed: false` coupe le typage des templates que le
 * preset Angular force (`disableTypeChecking: false`).
 */
const VARIANTS = {
  "angular-typed": { family: "angular", entries: [ANGULAR_ENTRY] },
  "angular-untyped": {
    family: "angular",
    entries: [ANGULAR_ENTRY],
    untyped: true,
  },
  default: { family: "default", entries: DEFAULT_ENTRIES },
  merged: { family: "default", entries: [...DEFAULT_ENTRIES, ANGULAR_ENTRY] },
};

/** Remplace un fragment qui DOIT être là : une config mal réécrite fausserait la mesure en silence. */
function mustReplace(text, from, to, what) {
  if (!text.includes(from)) {
    throw new Error(`config générée : ${what} introuvable (« ${from} »)`);
  }
  return text.replace(from, to);
}

/** Écrit la config d'une variante, cacheDir déplacé sous tmp/ ; rend ses chemins. */
async function writeVariant(name, variant) {
  const { default: ViteConfigGenerator } = await import(
    pathToFileURL(path.join(FRONTEND_DIST, "ViteConfigGenerator.js")).href
  );
  const dir = path.join(OUT, name);
  mkdirSync(dir, { recursive: true });
  const cacheDir = path.join(dir, ".vite");
  let text = new ViteConfigGenerator().toMjs(variant.entries, "development", {
    devBase: `/_vite/${variant.family}/`,
  });
  const generatedCache = path
    .join(variant.entries[0].root, "node_modules", ".vite")
    .split(path.sep)
    .join("/");
  text = mustReplace(
    text,
    JSON.stringify(generatedCache),
    JSON.stringify(cacheDir.split(path.sep).join("/")),
    "cacheDir",
  );
  if (variant.untyped) {
    text = mustReplace(
      text,
      '"disableTypeChecking":false',
      '"disableTypeChecking":true',
      "typage des templates",
    );
  }
  const configFile = path.join(dir, "vite.config.generated.mjs");
  writeFileSync(configFile, text, "utf8");
  return { configFile, cacheDir };
}

/** GET d'un module par le chemin que la page demanderait ; rend la durée en ms. */
function transform(port, url) {
  const t0 = performance.now();
  return new Promise((resolve, reject) => {
    http
      .get({ host: HOST, port, path: url }, (res) => {
        res.resume();
        res.on("end", () => {
          if (res.statusCode !== 200) {
            reject(new Error(`${url} → HTTP ${res.statusCode}`));
          } else resolve(performance.now() - t0);
        });
      })
      .on("error", reject);
  });
}

/**
 * RSS après deux GC complets : sans eux, le chiffre dit surtout QUAND le
 * ramasse-miettes est passé (vu : 896 puis 709 Mo pour la même variante).
 */
function settledRss() {
  globalThis.gc?.();
  globalThis.gc?.();
  return process.memoryUsage().rss;
}

/** Côté process mesuré : un démarrage, puis la première transformation de chaque entrée. */
async function child(name, port, configFile) {
  const variant = VARIANTS[name];
  const { createViteHostService } = await import(
    pathToFileURL(path.join(FRONTEND_DIST, "viteHost.js")).href
  );
  const service = createViteHostService({
    loadVite: () => import("vite"),
    probePort: async () => "free",
    // Journal de Vite tu : il ne mesure rien, et brouillerait le rapport.
    write: () => {},
    setTitle: () => {},
  });
  const ready = await service.start({
    family: variant.family,
    configFile,
    host: HOST,
    port,
    portRetryAttempts: 0,
    mode: "development",
    title: `nf-bench-vite-${name}`,
  });
  const readyMs = performance.now();
  const rssReady = settledRss();
  const firstTransform = {};
  for (const e of variant.entries) {
    const url = `/_vite/${variant.family}/@fs${e.entryFile.split(path.sep).join("/")}`;
    firstTransform[e.entryName] = await transform(ready.port, url);
  }
  const rssAfter = settledRss();
  await service.stop();
  process.stdout.write(
    `${JSON.stringify({ readyMs, rssReady, rssAfter, firstTransform })}\n`,
  );
  process.exit(0);
}

/** Lance un process mesuré et rend sa ligne JSON. */
function runOnce(name, port, configFile) {
  return new Promise((resolve, reject) => {
    const proc = spawn(
      process.execPath,
      [
        "--expose-gc",
        fileURLToPath(import.meta.url),
        "--child",
        name,
        String(port),
        configFile,
      ],
      { cwd: REPO, stdio: ["ignore", "pipe", "pipe"] },
    );
    let out = "";
    let err = "";
    proc.stdout.on("data", (d) => (out += d));
    proc.stderr.on("data", (d) => (err += d));
    proc.on("exit", (code) => {
      const line = out.trim().split("\n").pop() ?? "";
      if (code !== 0 || !line.startsWith("{")) {
        reject(new Error(`${name} : sortie ${code}\n${err.slice(-2000)}`));
      } else resolve(JSON.parse(line));
    });
  });
}

const median = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const mb = (bytes) => Math.round(bytes / 1024 / 1024);

/** Lit `--clé valeur`. */
function option(name, fallback) {
  const i = process.argv.indexOf(`--${name}`);
  return i === -1 ? fallback : process.argv[i + 1];
}

async function main() {
  const runs = Number(option("runs", "5"));
  const names = option("variants", Object.keys(VARIANTS).join(",")).split(",");
  const states = option("states", "cold,warm").split(",");
  for (const n of names) {
    if (!(n in VARIANTS)) throw new Error(`variante inconnue : ${n}`);
  }
  const paths = {};
  for (const n of names) paths[n] = await writeVariant(n, VARIANTS[n]);

  const samples = {};
  for (const state of states) {
    // Un premier démarrage de chaque variante remplit son cache : `warm` part
    // d'un cache rempli, `cold` le vide à chaque tour.
    if (state === "warm") {
      for (const n of names) {
        await runOnce(n, BASE_PORT, paths[n].configFile);
      }
    }
    // Tours entrelacés : une dérive de la machine touche toutes les variantes.
    for (let round = 1; round <= runs; round++) {
      for (const n of names) {
        if (state === "cold" && existsSync(paths[n].cacheDir)) {
          rmSync(paths[n].cacheDir, { recursive: true, force: true });
        }
        const r = await runOnce(n, BASE_PORT, paths[n].configFile);
        (samples[`${n}/${state}`] ??= []).push(r);
        process.stdout.write(
          `  ${state} ${n} #${round} : prêt ${Math.round(r.readyMs)} ms, ${mb(r.rssReady)} Mo\n`,
        );
      }
    }
  }

  const rows = Object.entries(samples).map(([key, rs]) => {
    const entries = Object.keys(rs[0].firstTransform);
    return {
      key,
      runs: rs.length,
      readyMs: Math.round(median(rs.map((r) => r.readyMs))),
      readyMin: Math.round(Math.min(...rs.map((r) => r.readyMs))),
      readyMax: Math.round(Math.max(...rs.map((r) => r.readyMs))),
      rssReadyMb: mb(median(rs.map((r) => r.rssReady))),
      rssAfterMb: mb(median(rs.map((r) => r.rssAfter))),
      firstTransformMs: Object.fromEntries(
        entries.map((e) => [
          e,
          Math.round(median(rs.map((r) => r.firstTransform[e]))),
        ]),
      ),
    };
  });
  const report = {
    date: new Date().toISOString(),
    node: process.version,
    platform: `${process.platform}-${process.arch}`,
    rows,
  };
  mkdirSync(OUT, { recursive: true });
  const file = path.join(
    OUT,
    `startup-${report.date.slice(0, 19).replace(/:/gu, "-")}.json`,
  );
  writeFileSync(file, JSON.stringify(report, null, 2));
  process.stdout.write(`\n${JSON.stringify(rows, null, 2)}\n\n→ ${file}\n`);
}

if (process.argv[2] === "--child") {
  await child(process.argv[3], Number(process.argv[4]), process.argv[5]);
} else {
  await main();
}
