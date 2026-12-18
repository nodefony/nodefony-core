/**
 * Banc — ce qu'un module COÛTE en mémoire, mesuré par son ABSENCE : la même
 * application générée, construite en image Linux (glibc) avec et sans le module,
 * N démarrages par variante, ENTRELACÉS, relevé au repos après un âge fixe.
 *
 * Pourquoi l'absence : ce qu'un module crée et fait tourner (supervision,
 * historique, catalogue) ne s'impute pas à ses fichiers — `inspect memory
 * modules` compte le code, pas le coût. Pourquoi N démarrages : sous glibc, la
 * mémoire native qu'un pic laisse reste comptée dans le RSS, et deux mesures
 * isolées d'une même liste de modules ont déjà différé de plus de 10 Mo — de
 * quoi imputer 37 Mo à deux modules qui en coûtent 1,4.
 *
 * Variantes : `base` (le gabarit tel quel), puis `without-<module>` pour chaque
 * module retiré seul (sa `policy: "mandatory"` passe à `"dev"`, qui le retire
 * en production), et `without-all` quand il y en a plusieurs. Une sonde préchargée
 * (`NODE_OPTIONS=--import`) écrit toutes les 30 s RSS, tas, code et externes ;
 * `/proc/1/smaps_rollup` donne la part anonyme et la part fichiers.
 *
 * @usage node .claude/skills/nodefony-load-test/scripts/module-absence.mjs --modules @nodefony/studio,@nodefony/ai
 * @usage node .claude/skills/nodefony-load-test/scripts/module-absence.mjs --modules @nodefony/studio --runs 5 --hold 540 --label studio
 * @requires docker démarré ; `npm run build` puis `npm run release:pack` (tarballs du jour) ; les variantes vivent ~hold s en parallèle (≈ 180 Mo chacune)
 * @output médianes par variante et écart à `base` sur la sortie ; détail `tmp/bench/module-absence-<label>.json`
 *
 * Pièges :
 * - le module doit être déclaré `use("<module>", …, { policy: "mandatory" })` SUR UNE LIGNE
 *   dans le manifeste généré, sinon le banc refuse plutôt que de mesurer une variante identique ;
 * - au repos ne dit rien de l'usage : une console regardée, des sockets ouvertes coûtent en plus ;
 * - ne comparer que des chiffres du même banc : la RSS dépend de l'architecture et de Node.
 */
import { execFileSync, spawnSync } from "node:child_process";
import {
  cpSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);
const args = process.argv.slice(2);
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : def;
};
const modules = (opt("modules", "") || "")
  .split(",")
  .map((m) => m.trim())
  .filter(Boolean);
if (modules.length === 0 || args.includes("--help")) {
  process.stdout.write(
    "usage : module-absence.mjs --modules <m1,m2> [--runs 5] [--hold 540] [--label x] [--preset complete]\n",
  );
  process.exit(modules.length === 0 && !args.includes("--help") ? 64 : 0);
}
const runs = Number(opt("runs", "5"));
const hold = Number(opt("hold", "540"));
const preset = opt("preset", "complete");
const label = opt(
  "label",
  modules.map((m) => m.replace(/^@nodefony\//u, "")).join("-"),
);
const nodeImage = opt("node-image", "node:26-slim");
const runtimeImage = opt(
  "runtime-image",
  "gcr.io/distroless/nodejs26-debian13",
);
const MB = (b) => Math.round((b / 1048576) * 10) / 10;
const step = (s) => process.stdout.write(`── ${s}\n`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const docker = (a) =>
  execFileSync("docker", a, {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });

// HORS du dépôt : dedans, la résolution remonterait aux node_modules des workspaces.
const work = mkdtempSync(path.join(os.tmpdir(), "nf-module-absence-"));
const app = path.join(work, "app");
const env = { ...process.env };
for (const l of execFileSync(
  "node",
  [path.join(ROOT, "scripts/lib/release-quarantine.mjs"), "--exports"],
  { encoding: "utf8" },
).split("\n")) {
  const m = /^export (\w+)=(.*)$/u.exec(l);
  if (m) env[m[1]] = m[2];
}
const run = (cmd, a, cwd, log) => {
  const r = spawnSync(cmd, a, { cwd, env, encoding: "utf8" });
  writeFileSync(path.join(work, `${log}.log`), `${r.stdout}${r.stderr}`);
  if (r.status !== 0)
    throw new Error(
      `${log} : échec (code ${r.status}) — ${path.join(work, `${log}.log`)}`,
    );
};
const names = [];
try {
  step(
    `application « ${preset} » générée depuis les tarballs du jour (${work})`,
  );
  run(
    "node",
    [
      path.join(ROOT, "node_modules/nodefony/bin/nodefony"),
      "create",
      "app",
      "absence",
      "--dir",
      app,
      "--yes",
      "--preset",
      preset,
      "--frontend",
      "none",
      "--no-install",
      "--no-git",
    ],
    ROOT,
    "scaffold",
  );
  cpSync(path.join(ROOT, "release/tarballs"), path.join(app, "tarballs"), {
    recursive: true,
  });
  const manifest = JSON.parse(
    readFileSync(path.join(app, "tarballs/manifest.json"), "utf8"),
  );
  const pkgPath = path.join(app, "package.json");
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  for (const block of ["dependencies", "devDependencies"]) {
    for (const dep of Object.keys(pkg[block] ?? {}))
      if (manifest[dep]) pkg[block][dep] = `file:./tarballs/${manifest[dep]}`;
  }
  writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
  run(
    "node",
    [path.join(ROOT, "scripts/lib/release-quarantine.mjs"), "--lift", app],
    ROOT,
    "quarantine",
  );
  // La migration s'écrit au poste (drizzle-kit est une devDependency) et voyage dans l'image.
  run("npm", ["install", "--no-audit", "--no-fund"], app, "install");
  run("npm", ["run", "build"], app, "build");
  if (pkg.dependencies?.["@nodefony/drizzle"])
    run("npx", ["nodefony", "orm:generate", "--name", "init"], app, "generate");

  step("variantes");
  const cfgPath = path.join(app, "nodefony.config.ts");
  const cfg0 = readFileSync(cfgPath, "utf8");
  const without = (cfg, mod) => {
    const lines = cfg.split("\n");
    const i = lines.findIndex(
      (l) => l.includes(`use("${mod}"`) && l.includes('policy: "mandatory"'),
    );
    if (i < 0)
      throw new Error(
        `${mod} : aucune ligne use("${mod}", …, { policy: "mandatory" }) dans le manifeste généré`,
      );
    lines[i] = lines[i].replace('policy: "mandatory"', 'policy: "dev"');
    return lines.join("\n");
  };
  const variants = { base: cfg0 };
  for (const m of modules)
    variants[`without-${m.replace(/^@nodefony\//u, "")}`] = without(cfg0, m);
  if (modules.length > 1)
    variants["without-all"] = modules.reduce(without, cfg0);
  for (const [v, cfg] of Object.entries(variants)) {
    writeFileSync(cfgPath, cfg);
    run(
      "docker",
      [
        "build",
        "-q",
        "--build-arg",
        `NODE_IMAGE=${nodeImage}`,
        "--build-arg",
        `RUNTIME_IMAGE=${runtimeImage}`,
        "-t",
        `nf-absence:${label}-${v}`,
        app,
      ],
      ROOT,
      `image-${v}`,
    );
    process.stdout.write(`   image ${v} construite\n`);
  }
  writeFileSync(cfgPath, cfg0);

  // Les clés de PRODUCTION, tirées par la commande du produit, dans un fichier jetable.
  const secrets = execFileSync(
    "node",
    [
      path.join(ROOT, "node_modules/nodefony/bin/nodefony"),
      "security:secrets",
      "--env",
    ],
    { cwd: ROOT, encoding: "utf8" },
  )
    .split("\n")
    .filter((l) => /^NF_[A-Z0-9_]+=/u.test(l));
  const envFile = path.join(work, "secrets.env");
  writeFileSync(envFile, `${secrets.join("\n")}\n`, { mode: 0o600 });
  const probe = path.join(work, "probe.mjs");
  writeFileSync(
    probe,
    [
      'import v8 from "node:v8";',
      "const t0 = Date.now();",
      "setInterval(() => {",
      "  const m = process.memoryUsage();",
      "  const sp = Object.fromEntries(v8.getHeapSpaceStatistics().map((s) => [s.space_name, s.space_used_size]));",
      '  process.stderr.write("NFBENCH " + JSON.stringify({ pid: process.pid, t: Math.round((Date.now() - t0) / 1000), rss: m.rss, heapUsed: m.heapUsed, external: m.external, code: (sp.code_space ?? 0) + (sp.code_large_object_space ?? 0) }) + "\\n");',
      "}, 30_000).unref();",
    ].join("\n"),
  );

  step(
    `${runs} démarrage(s) × ${Object.keys(variants).length} variante(s), entrelacés, relevé à ${hold} s`,
  );
  const plan = [];
  let port = 15500;
  for (let r = 0; r < runs; r++)
    for (const v of Object.keys(variants))
      plan.push({ v, name: `nf-absence-${label}-${v}-${r}`, port: port++ });
  for (const x of plan) {
    names.push(x.name);
    docker([
      "run",
      "-d",
      "--name",
      x.name,
      "-p",
      `127.0.0.1:${x.port}:5151`,
      "--env-file",
      envFile,
      "-v",
      `${probe}:/bench/probe.mjs:ro`,
      "-e",
      "NODE_OPTIONS=--import=file:///bench/probe.mjs",
      `nf-absence:${label}-${x.v}`,
    ]);
    x.started = Date.now();
    if (pkg.dependencies?.["@nodefony/drizzle"])
      docker([
        "exec",
        x.name,
        "/nodejs/bin/node",
        "node_modules/nodefony/bin/nodefony",
        "orm:migrate",
      ]);
    for (let i = 0; i < 180 && !x.ready; i++) {
      try {
        x.ready =
          (await fetch(`http://127.0.0.1:${x.port}/readyz`)).status === 200;
      } catch {
        /* pas encore à l'écoute */
      }
      if (!x.ready) await sleep(500);
    }
    if (!x.ready)
      throw new Error(`${x.name} : /readyz jamais 200 — docker logs ${x.name}`);
    process.stdout.write(`   ${x.name} prêt\n`);
    await sleep(12_000); // étale les démarrages : leurs pics CPU ne se chevauchent pas
  }
  const wait = plan.at(-1).started + (hold + 40) * 1000 - Date.now();
  if (wait > 0) {
    process.stdout.write(`   attente ${Math.round(wait / 1000)} s\n`);
    await sleep(wait);
  }
  for (const x of plan) {
    const out = spawnSync("docker", ["logs", x.name], { encoding: "utf8" });
    const samples = `${out.stdout}${out.stderr}`
      .split("\n")
      .filter((l) => l.startsWith("NFBENCH "))
      .map((l) => JSON.parse(l.slice(8)))
      .filter((s) => s.pid === 1);
    x.at = samples.findLast((s) => s.t <= hold + 15);
    const smaps = docker([
      "exec",
      x.name,
      "/nodejs/bin/node",
      "-e",
      "process.stdout.write(require('fs').readFileSync('/proc/1/smaps_rollup','utf8'))",
    ]);
    const kb = (k) =>
      Number(
        new RegExp(`^${k}:\\s+(\\d+) kB`, "mu").exec(smaps)?.[1] ?? Number.NaN,
      ) * 1024;
    x.anon = kb("Anonymous");
    x.file = kb("Rss") - kb("Anonymous");
  }
  const med = (a) => [...a].sort((p, q) => p - q)[Math.floor(a.length / 2)];
  const rows = Object.keys(variants).map((v) => {
    const xs = plan.filter((x) => x.v === v);
    const pick = (f) => MB(med(xs.map(f)));
    return {
      variant: v,
      rss: pick((x) => x.at.rss),
      rssRuns: xs.map((x) => MB(x.at.rss)),
      heapUsed: pick((x) => x.at.heapUsed),
      code: pick((x) => x.at.code),
      external: pick((x) => x.at.external),
      anon: pick((x) => x.anon),
      file: pick((x) => x.file),
    };
  });
  const base = rows[0];
  for (const r of rows) r.deltaRss = Math.round((base.rss - r.rss) * 10) / 10;
  mkdirSync(path.join(ROOT, "tmp/bench"), { recursive: true });
  const outFile = path.join(ROOT, `tmp/bench/module-absence-${label}.json`);
  writeFileSync(
    outFile,
    JSON.stringify(
      {
        modules,
        preset,
        runs,
        hold,
        nodeImage,
        runtimeImage,
        arch: os.arch(),
        rows,
        plan,
      },
      null,
      1,
    ),
  );
  process.stdout.write(
    `\nvariante                RSS (Mo)  retiré → gain   tas   anonyme  fichiers   les ${runs} RSS\n`,
  );
  for (const r of rows) {
    process.stdout.write(
      `${r.variant.padEnd(22)} ${String(r.rss).padStart(8)}  ${String(r.deltaRss).padStart(13)}  ${String(r.heapUsed).padStart(5)}  ${String(r.anon).padStart(7)}  ${String(r.file).padStart(8)}   ${r.rssRuns.join(" ")}\n`,
    );
  }
  process.stdout.write(`\ndétail : ${outFile}\n`);
} finally {
  for (const n of names) spawnSync("docker", ["rm", "-f", n]);
  rmSync(work, { recursive: true, force: true });
}
