#!/usr/bin/env node
/**
 * Banc — EMPREINTE d'un process Nodefony qui ne sort pas (démon, serveur) ou
 * coût d'IMPORT paquet par paquet : RSS et tas après GC, pic RSS, CPU, durée
 * jusqu'au dernier module chargé, nombre de modules par paquet. N runs, médiane.
 *
 * Mesure prise au SILENCE du chargement (crochet `footprint-hook.mjs`), pas à la
 * sortie : `console-boot-bench.mjs` couvre le run ponctuel, `boot-bench.mjs` le
 * temps jusqu'à l'écoute.
 *
 * @usage node .claude/skills/nodefony-load-test/scripts/footprint-bench.mjs --app <dir> --runs 5 --label worker -- worker:probe
 * @usage node .claude/skills/nodefony-load-test/scripts/footprint-bench.mjs --app <dir> --runs 3 --imports nodefony,@nodefony/http,@nodefony/drizzle
 * @usage node .claude/skills/nodefony-load-test/scripts/footprint-bench.mjs --app <dir> --runs 5 --label node-nu --bare
 * @requires dist à jour (npm run build) ; l'environnement (NODE_ENV, NF_*) vient de l'appelant
 * @output médianes en JSON, `tmp/bench/footprint-<label>.json` ; journaux `tmp/bench/footprint-<label>-<i>.log`
 *
 * Pièges :
 * - un démon de banc se déclare dans l'application (commande `lifetime: "longrunning"`,
 *   `runProfile: CONSOLE_RUN_PROFILE`) et écrit un marqueur sur stderr : une
 *   médiane n'a de sens que si chaque run a DÉMARRÉ — le banc compte les journaux
 *   qui portent `--ready` (défaut : `PROBE READY|BOOT ok`) ;
 * - la RSS de macOS ne se compare pas à celle de Linux : comparer sur le même système.
 */
import { spawn } from "node:child_process";
import {
  mkdirSync,
  openSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const sep = process.argv.indexOf("--");
const { values } = parseArgs({
  args: process.argv.slice(2, sep === -1 ? undefined : sep),
  options: {
    app: { type: "string", default: process.cwd() },
    runs: { type: "string", default: "5" },
    label: { type: "string" },
    imports: { type: "string" },
    bare: { type: "boolean", default: false },
    ready: { type: "string", default: "PROBE READY|BOOT ok" },
  },
});
const nodefonyArgs = sep === -1 ? [] : process.argv.slice(sep + 1);
const app = path.resolve(values.app);
const N = Number(values.runs);
const hook = pathToFileURL(
  path.join(path.dirname(fileURLToPath(import.meta.url)), "footprint-hook.mjs"),
).href;
const outDir = path.resolve("tmp", "bench");
mkdirSync(outDir, { recursive: true });

const median = (xs) => [...xs].sort((a, b) => a - b)[Math.floor(xs.length / 2)];
const KEYS = [
  "bootS",
  "rssMB",
  "heapUsedMB",
  "externalMB",
  "maxRssMB",
  "cpuMs",
  "modules",
];

function once(label, i, args) {
  const out = path.join(outDir, `footprint-${label}-${i}.json`);
  const logPath = path.join(outDir, `footprint-${label}-${i}.log`);
  rmSync(out, { force: true });
  const log = openSync(logPath, "w");
  return new Promise((resolve) => {
    const child = spawn(
      process.execPath,
      ["--expose-gc", `--import=${hook}`, ...args],
      {
        cwd: app,
        env: { ...process.env, NF_FOOTPRINT_OUT: out },
        stdio: ["ignore", log, log],
      },
    );
    const guard = setTimeout(() => child.kill("SIGKILL"), 120_000);
    child.on("exit", () => {
      clearTimeout(guard);
      let data = null;
      try {
        data = JSON.parse(readFileSync(out, "utf8"));
      } catch {}
      rmSync(out, { force: true });
      const ready = new RegExp(values.ready).test(
        readFileSync(logPath, "utf8"),
      );
      resolve({ data, ready });
    });
  });
}

async function scenario(label, args) {
  const samples = [];
  for (let i = 0; i < N; i++) samples.push(await once(label, i, args));
  const ok = samples.filter((s) => s.data).map((s) => s.data);
  const summary = {
    label,
    runs: N,
    measured: ok.length,
    ready: samples.filter((s) => s.ready).length,
    ...Object.fromEntries(
      KEYS.map((k) => [k, ok.length ? median(ok.map((x) => x[k])) : null]),
    ),
    range: Object.fromEntries(
      KEYS.map((k) => [
        k,
        ok.length
          ? [Math.min(...ok.map((x) => x[k])), Math.max(...ok.map((x) => x[k]))]
          : null,
      ]),
    ),
    byPackage: ok[0]?.byPackage ?? null,
  };
  writeFileSync(
    path.join(outDir, `footprint-${label}.json`),
    JSON.stringify(summary, null, 1),
  );
  const { byPackage, range, ...line } = summary;
  console.log(JSON.stringify(line));
  return summary;
}

if (values.imports) {
  for (const pkg of values.imports.split(",")) {
    const code = `await import("nodefony"); await import(${JSON.stringify(pkg)}); setInterval(() => {}, 1e6);`;
    await scenario(`import-${pkg.replace(/[@/]/g, "_")}`, [
      "--input-type=module",
      "-e",
      code,
    ]);
  }
} else if (values.bare) {
  await scenario(values.label ?? "node-nu", [
    "-e",
    "setInterval(() => {}, 1e6)",
  ]);
} else {
  const bin = path.join(app, "node_modules", "nodefony", "bin", "nodefony");
  await scenario(values.label ?? nodefonyArgs.join("_"), [
    bin,
    ...nodefonyArgs,
  ]);
}
