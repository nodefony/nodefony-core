/**
 * Banc — la mémoire NATIVE rendue (ou non) au système après un pic, par allocateur.
 *
 * Sous glibc, un pic natif — instantané du tas, rafale de requêtes, gros parse —
 * reste résident : le haut de l'arène principale ne redescend que par
 * `malloc_trim`, que Node n'expose pas. Ce banc provoque deux pics sur la même
 * application générée (image Linux `with-packages`, glibc) et relève le RSS
 * 60 s après chacun, pour six variantes : glibc par défaut, `MALLOC_ARENA_MAX=2`,
 * `MALLOC_TRIM_THRESHOLD_`, jemalloc (sans puis avec `background_thread`) et
 * mimalloc par `LD_PRELOAD`. Débit et p99
 * sont relevés pendant la rafale : un levier mémoire se paie en débit ou en latence.
 *
 * Déroulé d'un démarrage : repos (`--rest` s) → chauffe `wrk` non comptée →
 * rafale `wrk` mesurée (pic 1) → `--after` s → instantané du tas par
 * l'inspecteur (pic 2, le geste constaté en production) → `--after` s. Les pics se
 * lisent par `VmHWM` remis à zéro avant chaque phase : une seule horloge, celle du
 * noyau du conteneur. Démarrages, rafales et instantanés passent un par un (verrou) :
 * deux phases CPU simultanées fausseraient le débit ; les attentes se chevauchent.
 * Chaque rafale attend la machine CALME (`machine-regime.sh`, garde unique du skill)
 * et note la charge de l'hôte : sans ces gardes, le débit a varié ×30 sur une variante.
 *
 * @usage node .claude/skills/nodefony-load-test/scripts/native-peak.mjs
 * @usage node .claude/skills/nodefony-load-test/scripts/native-peak.mjs --runs 5 --variants glibc,jemalloc --label essai
 * @requires docker démarré ; `npm run build` puis `npm run release:pack` ; 3 conteneurs vivants (≈ 350 Mo chacun) ; ≈ 50 min
 * @output médianes par variante sur la sortie ; détail `tmp/bench/native-peak-<label>.json` ; code 1 si un run est invalide
 *
 * Pièges :
 * - derrière Docker Desktop, débit et p99 ne valent qu'en A/B dans la même fenêtre, jamais en absolu ;
 * - la variante n'est prouvée que si l'allocateur est MAPPÉ dans le processus (`/proc/1/maps`) : le banc le vérifie ;
 * - au premier `wrk` après le démarrage, le JIT n'est pas chaud (×10 sur le débit) : la chauffe n'est jamais comptée.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  prepareGeneratedApp,
  readProcMemory,
  writeProductionSecrets,
} from "./lib/generated-app.mjs";

const REGIME = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  "machine-regime.sh",
);
const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../../..",
);
const args = process.argv.slice(2);
if (args.includes("--help")) {
  process.stdout.write(
    "usage : native-peak.mjs [--runs 5] [--variants glibc,arena2,trim,jemalloc,jemalloc-bg,mimalloc] [--rest 120] [--after 60] [--path /] [--conn 32] [--dur 20] [--warmup 10] [--parallel 3] [--calm-max 300] [--label x]\n",
  );
  process.exit(0);
}
const opt = (name, def) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : def;
};
const runs = Number(opt("runs", "5"));
const rest = Number(opt("rest", "120"));
const after = Number(opt("after", "60"));
const route = opt("path", "/");
const conn = opt("conn", "32");
const dur = opt("dur", "20");
const warmup = opt("warmup", "10");
const parallel = Number(opt("parallel", "3"));
// Plafond d'attente de la garde de calme, en secondes : passé, la rafale part SOUS RÉSERVE.
const calmMax = Number(opt("calm-max", "300"));
const label = opt("label", "default");
const nodeImage = opt("node-image", "node:26-slim");
const ALL = ["glibc", "arena2", "trim", "jemalloc", "jemalloc-bg", "mimalloc"];
const chosen = opt("variants", ALL.join(",")).split(",");
const unknown = chosen.filter((v) => !ALL.includes(v));
if (unknown.length > 0) {
  process.stderr.write(`variante(s) inconnue(s) : ${unknown.join(", ")}\n`);
  process.exit(64);
}

const MB = (b) => Math.round((b / 1048576) * 10) / 10;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const docker = (a, input) =>
  execFileSync("docker", a, {
    encoding: "utf8",
    input,
    stdio: [input === undefined ? "ignore" : "pipe", "pipe", "pipe"],
  });
const step = (s) => process.stdout.write(`── ${s}\n`);

/** Verrou des phases CPU : un seul démarrage, une seule rafale, un seul instantané à la fois. */
let chain = Promise.resolve();
const exclusive = (fn) => {
  const p = chain.then(fn);
  chain = p.catch(() => undefined);
  return p;
};

const ctx = prepareGeneratedApp(ROOT, { prefix: "nf-native-peak-" });
const names = [];
// Interrompu (Ctrl+C, kill), le `finally` ne s'exécute pas : conteneurs et dossier resteraient.
for (const sig of ["SIGINT", "SIGTERM"]) {
  process.once(sig, () => {
    for (const n of names) spawnSync("docker", ["rm", "-f", n]);
    ctx.cleanup();
    process.exit(130);
  });
}
try {
  step(`application générée (${ctx.work})`);
  const image = `nf-native-peak:${label}`;
  ctx.run(
    "docker",
    [
      "build",
      "-q",
      "--target",
      "with-packages",
      "--build-arg",
      `NODE_IMAGE=${nodeImage}`,
      "--build-arg",
      "PACKAGES=libjemalloc2 libmimalloc3",
      "-t",
      image,
      ctx.app,
    ],
    ROOT,
    "image",
  );
  const wrkImage = "nf-native-peak:wrk";
  docker(
    ["build", "-q", "-t", wrkImage, "-"],
    'FROM debian:trixie-slim\nRUN apt-get update && apt-get install -y --no-install-recommends wrk && rm -rf /var/lib/apt/lists/*\nENTRYPOINT ["wrk"]\n',
  );
  const libs = docker([
    "run",
    "--rm",
    "--entrypoint",
    "sh",
    image,
    "-c",
    "ls /usr/lib/*/libjemalloc.so.2 /usr/lib/*/libmimalloc.so.3",
  ])
    .trim()
    .split("\n");
  const lib = (name) =>
    libs.find((l) => l.includes(name)) ??
    (() => {
      throw new Error(`${name} absent de l'image`);
    })();
  const variants = {
    glibc: { env: [], mapped: null },
    arena2: { env: ["MALLOC_ARENA_MAX=2"], mapped: null },
    trim: { env: ["MALLOC_TRIM_THRESHOLD_=131072"], mapped: null },
    jemalloc: {
      env: [`LD_PRELOAD=${lib("libjemalloc")}`],
      mapped: "libjemalloc",
    },
    // Sans fil de fond, jemalloc ne purge qu'au fil des allocations : jamais au repos complet.
    "jemalloc-bg": {
      env: [
        `LD_PRELOAD=${lib("libjemalloc")}`,
        "MALLOC_CONF=background_thread:true",
      ],
      mapped: "libjemalloc",
    },
    mimalloc: {
      env: [`LD_PRELOAD=${lib("libmimalloc")}`],
      mapped: "libmimalloc",
    },
  };
  step(
    `image ${image} (glibc ${docker(["run", "--rm", "--entrypoint", "sh", image, "-c", "ldd --version | head -1"]).trim().split(" ").at(-1)}), wrk prêt`,
  );

  const envFile = writeProductionSecrets(
    ROOT,
    path.join(ctx.work, "secrets.env"),
  );
  const probe = path.join(ctx.work, "probe.mjs");
  writeFileSync(
    probe,
    [
      "// SIGUSR2 → instantané du tas par l'inspecteur, morceaux jetés ; une ligne à la fin.",
      'import inspector from "node:inspector";',
      'process.on("SIGUSR2", () => {',
      "  const s = new inspector.Session();",
      "  s.connect();",
      "  let bytes = 0;",
      '  s.on("HeapProfiler.addHeapSnapshotChunk", (m) => { bytes += m.params.chunk.length; });',
      '  s.post("HeapProfiler.takeHeapSnapshot", null, (err) => { s.disconnect(); process.stderr.write("NFPEAK snapshot-end " + JSON.stringify({ bytes, err: err?.message ?? null }) + "\\n"); });',
      "});",
    ].join("\n"),
  );

  const wrk = (name, seconds) => {
    const r = spawnSync(
      "docker",
      [
        "run",
        "--rm",
        "--network",
        `container:${name}`,
        wrkImage,
        "-t2",
        `-c${conn}`,
        `-d${seconds}s`,
        "--latency",
        `http://127.0.0.1:5151${route}`,
      ],
      { encoding: "utf8" },
    );
    const o = `${r.stdout}${r.stderr}`;
    const ms = (re) => {
      const m = re.exec(o);
      if (!m) return Number.NaN;
      const f = { us: 0.001, ms: 1, s: 1000 }[m[2]];
      return Number(m[1]) * f;
    };
    return {
      rps: Number(/Requests\/sec:\s+([\d.]+)/u.exec(o)?.[1] ?? Number.NaN),
      p50: ms(/50%\s+([\d.]+)(us|ms|s)\b/u),
      p99: ms(/99%\s+([\d.]+)(us|ms|s)\b/u),
      non2xx: Number(/Non-2xx or 3xx responses:\s+(\d+)/u.exec(o)?.[1] ?? 0),
      socketErrors: /Socket errors/u.test(o),
      raw: o,
    };
  };

  const plan = [];
  for (let r = 0; r < runs; r++)
    for (const v of chosen)
      plan.push({ v, name: `nf-native-peak-${label}-${v}-${r}` });
  step(
    `${runs} démarrage(s) × ${chosen.length} variante(s), entrelacés ; repos ${rest} s, relevés ${after} s après chaque pic`,
  );

  const one = async (x) => {
    names.push(x.name);
    const variant = variants[x.v];
    await exclusive(async () => {
      docker([
        "run",
        "-d",
        "--name",
        x.name,
        "--env-file",
        envFile,
        "-v",
        `${probe}:/bench/probe.mjs:ro`,
        "-e",
        "NODE_OPTIONS=--import=file:///bench/probe.mjs",
        ...variant.env.flatMap((e) => ["-e", e]),
        image,
      ]);
      x.started = Date.now();
      if (ctx.hasOrm)
        docker([
          "exec",
          x.name,
          "node",
          "node_modules/nodefony/bin/nodefony",
          "orm:migrate",
        ]);
      for (let i = 0; i < 180; i++) {
        const r = spawnSync("docker", [
          "exec",
          x.name,
          "node",
          "-e",
          `fetch("http://127.0.0.1:5151/readyz").then(r=>process.exit(r.status===200?0:1),()=>process.exit(1))`,
        ]);
        if (r.status === 0) {
          x.ready = true;
          break;
        }
        await sleep(500);
      }
    });
    if (!x.ready)
      throw new Error(`${x.name} : /readyz jamais 200 — docker logs ${x.name}`);
    // La variante est-elle VRAIMENT en place ? L'allocateur doit être mappé dans le processus 1.
    const maps = docker([
      "exec",
      x.name,
      "sh",
      "-c",
      "cat /proc/1/cmdline | tr '\\0' ' '; echo; grep -c -E 'libjemalloc|libmimalloc' /proc/1/maps || true",
    ])
      .trim()
      .split("\n");
    x.cmdline = maps[0];
    const mappedCount = Number(maps.at(-1));
    x.proven =
      variant.mapped === null
        ? mappedCount === 0
        : docker([
            "exec",
            x.name,
            "sh",
            "-c",
            `grep -c ${variant.mapped} /proc/1/maps || true`,
          ]).trim() !== "0";
    await sleep(Math.max(0, x.started + rest * 1000 - Date.now()));
    x.rest = readProcMemory(x.name, { resetPeak: true });
    await exclusive(async () => {
      // La garde UNIQUE du skill (thermal + indexeur, deux constats à 30 s) ; la charge
      // moyenne de l'hôte, qu'elle ne regarde pas, part dans le décor du run.
      const calm = spawnSync(
        "bash",
        ["-c", `source "${REGIME}" && attendre_machine_calme 45 2 ${calmMax}`],
        { encoding: "utf8" },
      );
      x.calm = calm.status === 0;
      x.loadavg = Math.round(os.loadavg()[0] * 10) / 10;
      x.thermal = spawnSync("bash", ["-c", `source "${REGIME}" && therm`], {
        encoding: "utf8",
      }).stdout.trim();
      wrk(x.name, warmup);
      readProcMemory(x.name, { resetPeak: true });
      x.load = wrk(x.name, dur);
      x.loadPeak = readProcMemory(x.name).hwm;
    });
    await sleep(after * 1000);
    x.afterLoad = readProcMemory(x.name, { resetPeak: true });
    await exclusive(async () => {
      docker(["kill", "-s", "USR2", x.name]);
      for (let i = 0; i < 240 && !x.snapshot; i++) {
        // --tail : après une rafale, le journal porte des centaines de milliers de lignes d'accès.
        const out = spawnSync("docker", ["logs", "--tail", "200", x.name], {
          encoding: "utf8",
        });
        const line = `${out.stdout}${out.stderr}`
          .split("\n")
          .find((l) => l.startsWith("NFPEAK snapshot-end "));
        if (line)
          x.snapshot = JSON.parse(line.slice("NFPEAK snapshot-end ".length));
        else await sleep(500);
      }
      x.snapPeak = readProcMemory(x.name).hwm;
    });
    await sleep(after * 1000);
    x.afterSnap = readProcMemory(x.name);
    x.valid =
      x.proven &&
      x.load.non2xx === 0 &&
      !x.load.socketErrors &&
      Number.isFinite(x.load.rps) &&
      x.snapshot?.err === null;
    process.stdout.write(
      `   ${x.name.padEnd(36)} repos ${MB(x.rest.rss)} · rafale ${MB(x.loadPeak)} → ${MB(x.afterLoad.rss)} · instantané ${MB(x.snapPeak)} → ${MB(x.afterSnap.rss)} Mo · ${Math.round(x.load.rps)} req/s p99 ${x.load.p99} ms · charge hôte ${x.loadavg} thermique ${x.thermal}${x.calm ? "" : " ⚠ machine non calme"}${x.valid ? "" : "  ✗ INVALIDE"}\n`,
    );
    spawnSync("docker", ["rm", "-f", x.name]);
  };

  // `parallel` démarrages vivants au plus ; l'ordre entrelacé est conservé.
  const queue = [...plan];
  await Promise.all(
    Array.from({ length: Math.min(parallel, queue.length) }, async () => {
      while (queue.length > 0) await one(queue.shift());
    }),
  );

  const med = (a) => {
    const s = a.filter(Number.isFinite).sort((p, q) => p - q);
    return s[Math.floor(s.length / 2)];
  };
  const rows = chosen.map((v) => {
    const xs = plan.filter((x) => x.v === v);
    const m = (f) => med(xs.map(f));
    return {
      variant: v,
      valid: xs.every((x) => x.valid),
      runs: xs.length,
      rest: MB(m((x) => x.rest.rss)),
      loadPeak: MB(m((x) => x.loadPeak)),
      afterLoad: MB(m((x) => x.afterLoad.rss)),
      snapPeak: MB(m((x) => x.snapPeak)),
      afterSnap: MB(m((x) => x.afterSnap.rss)),
      keptAfterSnap: MB(m((x) => x.afterSnap.rss - x.rest.rss)),
      keptAfterLoad: MB(m((x) => x.afterLoad.rss - x.rest.rss)),
      rps: Math.round(m((x) => x.load.rps)),
      rpsRange: [
        Math.round(Math.min(...xs.map((x) => x.load.rps))),
        Math.round(Math.max(...xs.map((x) => x.load.rps))),
      ],
      p50: m((x) => x.load.p50),
      p99: m((x) => x.load.p99),
      notCalm: xs.filter((x) => !x.calm).length,
      loadavg: m((x) => x.loadavg),
    };
  });
  // La sortie brute de wrk ne part pas dans le détail : elle pèse sans rien apprendre.
  for (const x of plan) if (x.load) x.load.raw = undefined;
  mkdirSync(path.join(ROOT, "tmp/bench"), { recursive: true });
  const outFile = path.join(ROOT, `tmp/bench/native-peak-${label}.json`);
  writeFileSync(
    outFile,
    JSON.stringify(
      {
        runs,
        rest,
        after,
        route,
        conn,
        dur,
        warmup,
        nodeImage,
        arch: os.arch(),
        regime: spawnSync(
          "bash",
          [
            "-c",
            `source "${REGIME}" && echo "$(cpu_regime) · hyperviseur $(hyperviseur)"`,
          ],
          { encoding: "utf8" },
        ).stdout.trim(),
        rows,
        plan,
      },
      null,
      1,
    ),
  );
  process.stdout.write(
    `\nvariante     repos  rafale→+${after}s  gardé  instantané→+${after}s  gardé   req/s (min–max)     p50 ms  p99 ms\n`,
  );
  for (const r of rows) {
    process.stdout.write(
      `${r.variant.padEnd(11)} ${String(r.rest).padStart(6)}  ${String(r.loadPeak).padStart(5)}→${String(r.afterLoad).padEnd(6)} ${String(r.keptAfterLoad).padStart(5)}  ${String(r.snapPeak).padStart(6)}→${String(r.afterSnap).padEnd(8)} ${String(r.keptAfterSnap).padStart(6)}  ${String(r.rps).padStart(6)} (${r.rpsRange.join("–")})  ${String(r.p50).padStart(6)}  ${String(r.p99).padStart(6)}${r.notCalm > 0 ? `  ⚠ ${r.notCalm} rafale(s) sous réserve` : ""}${r.valid ? "" : "  ✗ INVALIDE"}\n`,
    );
  }
  process.stdout.write(`\ndétail : ${outFile}\n`);
  if (!rows.every((r) => r.valid)) process.exitCode = 1;
} finally {
  for (const n of names) spawnSync("docker", ["rm", "-f", n]);
  ctx.cleanup();
}
