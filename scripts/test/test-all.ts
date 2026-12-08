/**
 * `npm run test:all` — lance **toute** la batterie de tests du monorepo, et rend
 * une image de ce qui a réellement été exercé.
 *
 * ## Pourquoi ce script existe
 *
 * Tester Nodefony demandait de connaître, de tête : quels conteneurs démarrer,
 * quelles variables poser (et sous quelle forme exacte — un mot de passe oublié
 * et Redis répond `NOAUTH`, une variable mal nommée et 14 tests se taisent), dans
 * quel ordre lancer les trois suites, et laquelle exige un serveur en marche.
 * Personne ne retient ça — alors on lance `npm test`, on lit « vert », et on croit
 * avoir testé. C'est ainsi qu'un bug d'authentification a dormi un mois derrière
 * une suite verte, et que 1 200 tests ne s'exécutaient jamais.
 *
 * Ce script rend la chose faisable d'une commande, et surtout **dit ce qu'il n'a
 * pas testé**. Un banc non joué n'est pas un banc réussi.
 *
 * ## Ce qu'il fait
 *
 *  1. inspecte les cibles d'infra (`scripts/test/vitest/gates.ts` — la source unique), démarre
 *     les conteneurs manquants et attend qu'ils soient sains ;
 *  2. pose les variables correspondantes ;
 *  3. enchaîne les phases : build, suite unitaire, serveur de développement,
 *     suite d'intégration, et la suite de charge si on la demande ;
 *  4. clôt par un tableau : ce qui a tourné, ce qui a été sauté, pourquoi — et
 *     ce qu'il ne joue **jamais** (les bancs de mesure, hors périmètre).
 *
 * ## Usage
 *
 * ```bash
 * npm run test:all                 # infra + build + unit + intégration
 * npm run test:all -- --load       # + charge, gate mémoire et cluster e2e
 * npm run test:all -- --no-infra   # n'utilise que ce qui tourne déjà
 * npm run test:all -- --unit       # la suite unitaire seule
 * npm run test:all -- --fresh      # rejoue les suites unitaires sans le cache de turbo
 * npm run test:all -- --json       # sortie machine (CI)
 * npm run test:all -- --infra      # état de l'infra seul, ne lance aucun test
 * npm run test:all -- --dialects   # + rejoue les suites ORM sur MySQL Community
 * npm run test:all -- --mongo      # + rejoue le DÉMARRAGE de l'app sur MongoDB
 * npm run test:all -- --proxy      # + joue le serveur derrière de vrais nginx et haproxy
 * npm run test:all -- --help       # l'aide, rendue depuis les @option ci-dessous
 * ```
 *
 * Une option inconnue est REFUSÉE (code 64), jamais ignorée — même garde que
 * les scripts de pilotage (`cliGate`), lu sur CET en-tête.
 *
 * Aucune donnée n'est détruite : les conteneurs déjà lancés sont réutilisés tels
 * quels, et le script ne les arrête jamais — c'est un banc de développement, pas
 * un pipeline jetable.
 *
 * @usage npm run test:all
 * @usage npm run test:all -- --infra
 * @usage npm run test:all -- --load --dialects --mongo
 * @option --load         ajoute la charge, le gate mémoire et le cluster e2e
 * @option --dialects     rejoue les suites ORM sur MySQL Community
 * @option --mongo        rejoue le DÉMARRAGE de l'application sur MongoDB, puis son intégration
 * @option --proxy        joue le serveur derrière de VRAIS nginx et haproxy (suite proxy de http)
 * @option --unit         la suite unitaire SEULE (avec --integration : les deux)
 * @option --integration  la suite d'intégration SEULE (avec --unit : les deux)
 * @option --fresh        EXÉCUTE les suites unitaires au lieu de rejouer leur journal en cache
 * @option --no-infra     n'utilise que l'infra qui tourne déjà, n'en démarre aucune
 * @option --infra        rend l'état de l'infra, ne lance AUCUN test
 * @option --json         sortie machine (CI)
 */
import { spawn, spawnSync } from "node:child_process";
import { lookup } from "node:dns/promises";
import { needsShell } from "nodefony";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { containerHealthy } from "./lib/docker.ts";
import { provisionGate } from "./lib/provision.ts";
import { resetMongoDatabase } from "./lib/mongoReset.ts";
import { acquire, holder, refusal, release } from "../repo/long-run-lock.mjs";
import { guardCli } from "../../.claude/skills/nodefony-session/scripts/cli-guard.mjs";
import {
  REDIS_GATE,
  MYSQL_COMMUNITY_GATE,
  MONGO_BOOT_GATE,
  PROXY_GATE,
  TEST_ALL_GATES,
  gateEnv,
  gateUpCommand,
  redactValue,
  OPT_IN_SWITCHES,
  type EnvGate,
} from "./vitest/gates";
import { REPO_ROOT as ROOT } from "../lib/repo-root.mjs";
import { replayedTasks } from "../lib/turbo-replay.mjs";
import { provideApplicationSecrets } from "../lib/test-secrets.ts";
import {
  purgeTestSessions,
  redisDatabase,
} from "../lib/redis-session-purge.mjs";

// La composition de la passe par défaut vit dans `gates.ts` (TEST_ALL_GATES) :
// l'onglet Décors de la console la lit aussi, pour dire quel décor aucune passe
// ne lève.
const GATES = TEST_ALL_GATES;

// ── Présentation ────────────────────────────────────────────────────────────
const C = {
  dim: (s: string) => `\x1b[2m${s}\x1b[0m`,
  bold: (s: string) => `\x1b[1m${s}\x1b[0m`,
  green: (s: string) => `\x1b[32m${s}\x1b[0m`,
  red: (s: string) => `\x1b[31m${s}\x1b[0m`,
  yellow: (s: string) => `\x1b[33m${s}\x1b[0m`,
  cyan: (s: string) => `\x1b[36m${s}\x1b[0m`,
};

interface Options {
  infra: boolean;
  /** Rejoue les suites ORM sur les dialectes qui partagent une même variable. */
  dialects: boolean;
  /** Rejoue le DÉMARRAGE de l'application sur MongoDB, puis son intégration. */
  mongo: boolean;
  /** Joue le serveur derrière de vrais reverse-proxy (nginx + haproxy). */
  proxy: boolean;
  /** Ne prépare que l'infra et rend son état — aucune suite lancée. */
  infraOnly: boolean;
  unit: boolean;
  integration: boolean;
  load: boolean;
  /** Exécute les tâches `test` même quand turbo en a le journal en cache. */
  fresh: boolean;
  json: boolean;
}

function parseArgs(argv: string[]): Options {
  const has = (flag: string) => argv.includes(flag);
  // `--unit` / `--integration` SÉLECTIONNENT (« seulement celle-ci »). `--load` et
  // `--dialects`, eux, AJOUTENT une phase optionnelle : les traiter comme une
  // sélection faisait taire les deux suites principales — `--load` rendait un
  // rapport « complet » qui n'avait lancé ni l'unitaire ni l'intégration.
  const picked = has("--unit") || has("--integration");
  return {
    infra: !has("--no-infra"),
    infraOnly: has("--infra"),
    dialects: has("--dialects"),
    mongo: has("--mongo"),
    proxy: has("--proxy"),
    unit: picked ? has("--unit") : true,
    integration: picked ? has("--integration") : true,
    load: has("--load"),
    fresh: has("--fresh"),
    json: has("--json"),
  };
}

// ── Infra ───────────────────────────────────────────────────────────────────

interface InfraState {
  gate: EnvGate;
  /** `true` si les variables de la cible sont posées à l'issue de la préparation. */
  ready: boolean;
  /** Ce qui empêche la cible d'être exercée, quand elle ne l'est pas. */
  reason?: string;
  /**
   * Les valeurs RÉELLEMENT utilisées pour cette cible, figées à la préparation.
   *
   * Nécessaire parce que deux cibles peuvent se partager une variable (MariaDB et
   * MySQL Community sur `NF_MYSQL_URL`) : relire `process.env` au moment du
   * rapport afficherait la dernière posée pour les deux, et le rapport mentirait
   * sur ce qui a été exercé.
   */
  used?: Record<string, string>;
}

/** Le conteneur `name` est-il en marche ET sain (ou sans sonde de santé) ? */

function dockerAvailable(): boolean {
  return spawnSync("docker", ["info"], { stdio: "ignore" }).status === 0;
}

/**
 * Prépare une cible : démarre son conteneur au besoin, attend qu'il soit sain,
 * puis pose ses variables dans `process.env`.
 *
 * Une variable déjà posée par l'utilisateur est **respectée** : il peut viser une
 * base distante, un port inhabituel, un serveur managé. Le script ne l'écrase
 * jamais.
 */
/**
 * L'URL répond-elle ? `false` sur tout refus, jamais une exception.
 *
 * Un serveur qui démarre refuse la connexion, puis répond 503, puis 200 : les
 * trois sont des états NORMAUX de l'attente, pas des erreurs à propager.
 */
async function respond(url: string): Promise<boolean> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(2000) });
    return res.ok;
  } catch {
    return false;
  }
}

async function prepare(
  gate: EnvGate,
  useDocker: boolean,
  force = false,
): Promise<InfraState> {
  const vars = gate.values();
  // `force` : la cible PARTAGE sa variable avec une autre (MariaDB ↔ MySQL
  // Community). La trouver « déjà posée » signifierait alors qu'on exerce la
  // voisine en croyant l'exercer elle — et le rapport afficherait l'URL de
  // l'autre serveur. Dans ce cas, ses propres valeurs font foi.
  const already =
    !force && gateEnv(gate).every((k) => (process.env[k] ?? "").trim());
  if (already) {
    const used: Record<string, string> = {};
    for (const k of gateEnv(gate)) used[k] = process.env[k] ?? "";
    return { gate, ready: true, used };
  }

  if (!gate.service) {
    return { gate, ready: false, reason: "aucun service docker déclaré" };
  }
  if (!dockerAvailable()) {
    return { gate, ready: false, reason: "docker indisponible" };
  }

  // TOUS les services du décor, compagnons compris : un nginx sain devant un
  // haproxy éteint n'est pas un décor prêt — deux portes sur trois n'auraient
  // pas de serveur, et le banc échouerait sur un refus loin de sa cause.
  const services = [gate.service.name, ...(gate.service.companions ?? [])];
  const allHealthy = (): boolean => services.every((s) => containerHealthy(s));
  // `--no-infra` ne DÉMARRE rien, mais utilise ce qui tourne déjà sain : c'est
  // ce que promet son aide. Il refusait auparavant toute cible dont les
  // variables n'étaient pas exportées à la main, conteneurs sains compris.
  if (!useDocker && !allHealthy()) {
    return {
      gate,
      ready: false,
      reason: "éteinte — --no-infra n'en démarre aucune",
    };
  }
  if (!allHealthy()) {
    const up = gateUpCommand(gate)!;
    process.stdout.write(`  ${C.dim("→")} démarrage ${gate.label}… `);
    const res = spawnSync(up, { shell: true, cwd: ROOT, stdio: "ignore" });
    if (res.status !== 0) {
      process.stdout.write(`${C.red("échec")}\n`);
      return { gate, ready: false, reason: "le conteneur n'a pas démarré" };
    }
    // Un conteneur « started » n'est pas un serveur prêt : Postgres rejoue son
    // WAL, Mongo initie son replica set. On attend la sonde de santé, pas le
    // démarrage — sinon les premiers tests échouent sur une connexion refusée.
    const deadline = Date.now() + 90_000;
    while (Date.now() < deadline) {
      if (allHealthy()) break;
      await new Promise((r) => setTimeout(r, 1000));
    }
    if (!allHealthy()) {
      process.stdout.write(`${C.red("pas sain")}\n`);
      return { gate, ready: false, reason: "conteneur jamais devenu sain" };
    }
    process.stdout.write(`${C.green("prêt")}\n`);
  }

  // Mise en état d'administration (`EnvGate.provision`), rejouée à chaque
  // préparation : un volume créé avant elle ne repasse jamais par les scripts
  // d'initialisation de l'image. Un échec rend la cible NON prête — le banc qui
  // en dépend tomberait sinon sur un refus de droit qui parle d'autre chose.
  const provisioned = provisionGate(gate);
  if (!provisioned.ok) {
    process.stdout.write(
      `  ${C.dim("→")} mise en état ${gate.label} : ${C.red("échec")}\n`,
    );
    return {
      gate,
      ready: false,
      reason: `mise en état refusée — ${provisioned.error}`,
    };
  }

  // Sonde côté HÔTE, quand l'image ne peut pas en porter (cf `EnvGate.readyUrl`).
  // Un conteneur distroless est « sain » dès qu'il tourne : sans cette attente,
  // Loki reçoit son premier envoi pendant qu'il rend encore 503.
  if (gate.readyUrl && !(await respond(gate.readyUrl))) {
    process.stdout.write(`  ${C.dim("→")} attente ${gate.label}… `);
    const deadline = Date.now() + 60_000;
    while (Date.now() < deadline && !(await respond(gate.readyUrl))) {
      await new Promise((r) => setTimeout(r, 1000));
    }
    if (!(await respond(gate.readyUrl))) {
      process.stdout.write(`${C.red("muet")}\n`);
      return { gate, ready: false, reason: "serveur jamais devenu joignable" };
    }
    process.stdout.write(`${C.green("prêt")}\n`);
  }

  for (const [k, v] of Object.entries(vars)) process.env[k] = v;
  return { gate, ready: true, used: vars };
}

// ── Phases ──────────────────────────────────────────────────────────────────

interface PhaseResult {
  name: string;
  ok: boolean;
  skipped?: string;
  durationMs: number;
  /** Totaux agrégés depuis la sortie vitest, quand ils sont lisibles. */
  tests?: { passed: number; failed: number; skipped: number };
  /** Paquets dont turbo a REJOUÉ le journal au lieu d'exécuter la suite. */
  replayed?: string[];
}

/** Lance une commande en héritant du terminal, et rend son code de sortie. */
function run(cmd: string): Promise<{ code: number; output: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, { shell: true, cwd: ROOT, env: process.env });
    let output = "";
    const capture = (chunk: Buffer): void => {
      const text = String(chunk);
      output += text;
      process.stdout.write(text);
    };
    child.stdout?.on("data", capture);
    child.stderr?.on("data", capture);
    child.on("close", (code) => resolve({ code: code ?? 1, output }));
  });
}

/**
 * Agrège les lignes `Tests N passed | M failed | K skipped` de toutes les suites.
 * Chaque workspace imprime la sienne ; le total du monorepo n'existe nulle part
 * ailleurs.
 */
function tally(output: string): {
  passed: number;
  failed: number;
  skipped: number;
} {
  const clean = output.replace(/\x1b\[[0-9;]*m/g, "");
  const total = { passed: 0, failed: 0, skipped: 0 };
  for (const line of clean.split("\n")) {
    const m = /^\s*(?:\S+\s+)?Tests\s+(.+)$/.exec(line);
    if (!m) continue;
    for (const part of m[1]!.split("|")) {
      const p = /(\d+)\s+(passed|failed|skipped)/.exec(part);
      if (p) total[p[2] as keyof typeof total] += Number(p[1]);
    }
  }
  return total;
}

async function phase(
  name: string,
  cmd: string,
  results: PhaseResult[],
): Promise<boolean> {
  console.log(`\n${C.cyan("▸")} ${C.bold(name)}  ${C.dim(cmd)}`);
  const started = Date.now();
  const { code, output } = await run(cmd);
  const result: PhaseResult = {
    name,
    ok: code === 0,
    durationMs: Date.now() - started,
    tests: tally(output),
    replayed: replayedTasks(output, /turbo run (\S+)/.exec(cmd)?.[1] ?? ""),
  };
  results.push(result);
  return result.ok;
}

// ── Serveur de développement (requis par la suite d'intégration) ────────────

function serverRunning(): boolean {
  const pidfile = join(ROOT, "node_modules/.cache/nodefony/dev-supervisor.pid");
  if (!existsSync(pidfile)) return false;
  return (
    spawnSync("npx", ["nodefony", "status"], {
      cwd: ROOT,
      stdio: "ignore",
      // `npx` est un `.cmd` sous Windows — sans shell, Node rend `ENOENT` et cette
      // sonde conclurait « aucun serveur » quel que soit l'état réel.
      shell: needsShell("npx"),
    }).status === 0
  );
}

/**
 * Purge les sessions que le serveur de test laisse dans sa base Redis (#399).
 *
 * Avant les suites, la passe part d'un tas vide quelle que soit la précédente :
 * le listing des sessions pagine sur toute la base, et ~9 000 sessions laissées
 * par la charge le faisaient sortir en délai. Après, la base est rendue sans
 * elles. Une purge impossible se DIT, sans faire échouer la passe.
 *
 * @param infra - l'état des cibles, pour l'URL Redis réellement posée.
 * @param moment - « avant » ou « après », pour la ligne affichée.
 */
async function purgeRedisSessions(
  infra: InfraState[],
  moment: string,
): Promise<void> {
  const redis = infra.find((s) => s.gate === REDIS_GATE);
  const url = redis?.ready ? redis.used?.NF_REDIS_URL : undefined;
  if (!url) return;
  try {
    if (redisDatabase(url) === 0) {
      console.log(
        `  ${C.yellow("○")} sessions Redis non purgées (${moment}) — NF_REDIS_URL vise la base 0, celle du développement`,
      );
      return;
    }
    const removed = await purgeTestSessions(url, ROOT);
    console.log(
      `  ${C.dim("→")} sessions Redis purgées (${moment}) : ${removed} clé(s), base ${redisDatabase(url)}`,
    );
  } catch (e) {
    console.log(
      `  ${C.yellow("○")} purge des sessions Redis impossible (${moment}) — ${(e as Error).message}`,
    );
  }
}

// ── Rapport ─────────────────────────────────────────────────────────────────

/**
 * Les bancs autonomes que cette commande ne joue **jamais**, pas même sous
 * `--load` : ce sont des instruments de MESURE (débit, latence, plafond de
 * connexions, fan-out entre pods), qui exigent un décor et un protocole propres.
 * Les taire ferait mentir le rapport par omission — un « tout est vert » qui
 * couvre la non-régression et laisse croire que la charge l'est aussi.
 *
 * Le compte est LU SUR DISQUE : une liste écrite ici se périmerait au premier
 * banc ajouté, et l'omission reviendrait par la porte de derrière.
 *
 * @returns Les lots présents (dossier, nombre de bancs, ce qu'ils mesurent).
 */
function standaloneBenches(): {
  dir: string;
  count: number;
  what: string;
}[] {
  const lots = [
    {
      dir: ".claude/skills/nodefony-load-test/scripts",
      what: "charge, RPS et percentiles, plafond de connexions WS, capacité d'un pod",
    },
    {
      dir: ".claude/skills/nodefony-multipod-bench/scripts",
      what: "fan-out cross-pod, cloisonnement des apps, bus Redis partagé",
    },
  ];
  const out: { dir: string; count: number; what: string }[] = [];
  for (const lot of lots) {
    const abs = join(ROOT, lot.dir);
    if (!existsSync(abs)) continue; // dépôt réduit (paquet publié) : rien à annoncer
    const count = readdirSync(abs).filter((f) => f.endsWith(".mjs")).length;
    if (count > 0) out.push({ ...lot, count });
  }
  return out;
}

function report(
  infra: InfraState[],
  phases: PhaseResult[],
  options: Options,
  drawnSecrets: readonly string[],
): void {
  if (options.json) {
    console.log(
      JSON.stringify(
        {
          infra: infra.map((i) => ({
            target: i.gate.label,
            exercised: i.ready,
            reason: i.reason ?? null,
          })),
          drawnSecrets,
          phases: phases.map((p) => ({
            name: p.name,
            ok: p.ok,
            skipped: p.skipped ?? null,
            durationMs: p.durationMs,
            tests: p.tests ?? null,
            replayed: p.replayed ?? [],
          })),
          outOfScope: standaloneBenches(),
        },
        null,
        2,
      ),
    );
    return;
  }

  const bar = "─".repeat(72);
  console.log(`\n${bar}\n${C.bold("CE QUI A ÉTÉ TESTÉ")}\n${bar}`);

  console.log(`\n${C.bold("Cibles d'infrastructure")}`);
  for (const state of infra) {
    const mark = state.ready ? C.green("✔") : C.yellow("○");
    if (!state.ready) {
      console.log(
        `  ${mark} ${state.gate.label.padEnd(26)} ${C.yellow(`non exercée — ${state.reason}`)}`,
      );
      continue;
    }
    // La valeur RÉELLEMENT utilisée, secret masqué : savoir quelle cible a
    // répondu vaut mieux que savoir quelle variable existe — c'est l'URL qui
    // distingue MariaDB de MySQL Community, ou une base locale d'une distante.
    console.log(`  ${mark} ${state.gate.label}`);
    for (const [key, value] of Object.entries(state.used ?? {})) {
      console.log(`      ${C.dim(`${key} = ${redactValue(key, value)}`)}`);
    }
  }
  // Les clés TIRÉES pour ce run se disent : le serveur et les commandes ont
  // tourné sur des clés que le poste ne connaît pas, et qui disparaissent avec
  // le run. Rien à dire quand le `.env` les fournit — le cas normal.
  if (drawnSecrets.length > 0) {
    console.log(`\n${C.bold("Clés de l'application")}`);
    console.log(
      `  ${C.yellow("○")} ${drawnSecrets.join(", ")} ${C.dim("— absentes du .env : tirées pour ce run, jamais écrites")}`,
    );
    console.log(
      `  ${C.dim("→ pour les garder : npx nodefony security:secrets --write")}`,
    );
  }

  console.log(`\n${C.bold("Phases")}`);
  const totals = { passed: 0, failed: 0, skipped: 0 };
  for (const p of phases) {
    if (p.skipped) {
      console.log(
        `  ${C.yellow("○")} ${p.name.padEnd(26)} ${C.yellow(p.skipped)}`,
      );
      continue;
    }
    const mark = p.ok ? C.green("✔") : C.red("✖");
    const secs = `${(p.durationMs / 1000).toFixed(0)}s`;
    const t = p.tests;
    const detail = t
      ? `${t.passed} passés` +
        (t.failed ? `, ${C.red(`${t.failed} échoués`)}` : "") +
        (t.skipped ? `, ${t.skipped} sautés` : "")
      : "";
    console.log(
      `  ${mark} ${p.name.padEnd(26)} ${detail.padEnd(40)} ${C.dim(secs)}`,
    );
    // Un journal rejoué compte ses tests comme passés : le DIRE, sinon le total
    // annonce joué ce qui ne l'a pas été — et une suite intermittente « verte ».
    if (p.replayed && p.replayed.length > 0) {
      console.log(
        `      ${C.yellow(`↺ ${p.replayed.length} suite(s) REJOUÉE(S) du cache, non exécutée(s)`)} ${C.dim(`— --fresh pour les lancer : ${p.replayed.join(", ")}`)}`,
      );
    }
    if (t) {
      totals.passed += t.passed;
      totals.failed += t.failed;
      totals.skipped += t.skipped;
    }
  }

  console.log(
    `\n  ${C.bold("Total")} : ${totals.passed} passés` +
      (totals.failed ? `, ${C.red(`${totals.failed} échoués`)}` : "") +
      (totals.skipped ? `, ${totals.skipped} sautés` : ""),
  );

  const closed = OPT_IN_SWITCHES.filter(
    (sw) => !(process.env[sw.env] ?? "").trim(),
  );
  if (closed.length > 0) {
    console.log(
      `\n${C.bold("Interrupteurs fermés")} ${C.dim("(l'essentiel des tests « sautés »)")}`,
    );
    for (const sw of closed) {
      console.log(`  ${C.yellow("○")} ${sw.env.padEnd(16)} ${C.dim(sw.what)}`);
    }
    console.log(
      `  ${C.dim(`→ pour les ouvrir : ${closed.map((c) => `${c.env}=1`).join(" ")} npm run test:all`)}`,
    );
  }

  const benches = standaloneBenches();
  if (benches.length > 0) {
    console.log(
      `\n${C.bold("Hors périmètre")} ${C.dim("(bancs de MESURE — jamais joués ici, même avec --load)")}`,
    );
    for (const b of benches) {
      console.log(
        `  ${C.yellow("○")} ${`${b.count} bancs`.padEnd(16)} ${C.dim(b.dir)}`,
      );
      console.log(`    ${C.dim(b.what)}`);
    }
    console.log(
      `  ${C.dim("→ un banc ne se lance pas seul : son protocole (décor, médiane de N runs) vit dans les skills nodefony-load-test / nodefony-multipod-bench")}`,
    );
  }

  const unmet = infra.filter((i) => !i.ready);
  if (unmet.length > 0) {
    console.log(
      `\n${C.yellow(`  ⚠ ${unmet.length} cible(s) non exercée(s) — ce résultat ne dit rien d'elles.`)}`,
    );
  }
  console.log(bar);
}

// ── Programme ───────────────────────────────────────────────────────────────

/**
 * Les phases optionnelles que cette passe n'a PAS demandées.
 *
 * Ce qu'on n'a pas lancé se dit aussi : une batterie « complète » qui tait ses
 * absences est exactement le genre de demi-vérité que ce script combat. Une
 * seule liste pour `--infra` et pour la passe complète — deux copies avaient
 * déjà divergé (le cluster e2e n'était annoncé que dans l'une).
 */
function notRequested(options: Options): PhaseResult[] {
  const skipped = (name: string, flag: string): PhaseResult => ({
    name,
    ok: true,
    skipped: `non lancée — \`npm run test:all -- ${flag}\``,
    durationMs: 0,
  });
  const out: PhaseResult[] = [];
  if (!options.load) {
    out.push(skipped("Suite de charge + mémoire", "--load"));
    out.push(skipped("Socket distribuée (cluster e2e)", "--load"));
  }
  if (!options.dialects) {
    out.push(skipped("Suites ORM — MySQL Community", "--dialects"));
  }
  if (!options.proxy) {
    out.push(skipped("Derrière de vrais proxys (nginx + haproxy)", "--proxy"));
  }
  if (!options.mongo) out.push(skipped("Démarrage sur MongoDB", "--mongo"));
  return out;
}

async function main(): Promise<void> {
  // Aide et refus d'une option inconnue : la règle des scripts de pilotage,
  // lue sur l'en-tête de ce fichier — une seule implémentation.
  guardCli(import.meta.url);
  const options = parseArgs(process.argv.slice(2));
  const phases: PhaseResult[] = [];

  // L'arbre est à nous jusqu'à la sortie : le pre-commit et le garde d'édition
  // de l'agent refusent tant que le verrou est tenu. Une seconde passe lancée à
  // côté se refuse elle aussi — deux builds dans le même `dist/` se mangent.
  const busy = holder();
  if (busy) {
    console.error(refusal(busy));
    process.exit(1);
  }
  acquire(`test:all ${process.argv.slice(2).join(" ")}`.trim());
  process.on("exit", () => release());
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.once(signal, () => process.exit(130));
  }

  console.log(C.bold("\n⬢ Nodefony — batterie de tests complète\n"));

  console.log(C.bold("Infrastructure"));
  const infra: InfraState[] = [];
  for (const gate of GATES) infra.push(await prepare(gate, options.infra));
  for (const state of infra) {
    if (state.ready) console.log(`  ${C.green("✔")} ${state.gate.label}`);
    else
      console.log(`  ${C.yellow("○")} ${state.gate.label} — ${state.reason}`);
  }
  // Avant toute phase qui démarre l'application : le serveur de banc et les
  // commandes lancées par les tests héritent de `process.env`, et doivent
  // partager les MÊMES clés (#1148). Celles du `.env` gagnent toujours.
  const drawnSecrets = provideApplicationSecrets(process.env, ROOT);

  if (options.infraOnly) {
    // Ce qu'on n'a pas lancé se dit aussi : une batterie « complète » qui tait ses
    // absences est exactement le genre de demi-vérité que ce script combat.
    phases.push(...notRequested(options));
    report(infra, phases, options, drawnSecrets);
    process.exit(infra.every((i) => i.ready) ? 0 : 1);
  }

  await purgeRedisSessions(infra, "avant");

  // `--continue`, jamais `--force`. Deux pièges appris à la dure :
  //
  //  - `--force` invalide TOUT le graphe, y compris les builds dont `test`
  //    dépend : un build (qui vide `dist`) repartait alors PENDANT qu'un test bootait
  //    l'application, qui échouait sur un module introuvable. On rebâtit une fois,
  //    proprement, puis on laisse le cache faire son travail.
  //  - sans `--continue`, la première suite en échec emporte les suivantes : 8
  //    suites n'étaient pas jouées, et le rapport comptait 4 000 tests au lieu de
  //    6 000. Un échec doit coûter un échec, pas l'aveuglement sur le reste.
  //
  // Le build précède TOUT : un test qui boote l'application tombe sinon sur le
  // build (qui vide `dist`) d’un autre paquet, et l'échec pointe un sujet sans rapport.
  //
  // `npm run build`, PAS `turbo run build` : le premier enchaîne les workspaces
  // ET l'application racine (`dist/index.js`). Sans elle, le kernel ne trouve pas
  // le point d'entrée, aucun module ne se charge, et un banc CLI se plaint qu'une
  // commande manque — un symptôme qui ne parle jamais de la vraie cause.
  const ok = await phase("Build", "npm run build", phases);
  // `--fresh` : `--force` ignore le cache, `--only` borne la passe aux tâches
  // `test` — sans lui, `--force` rebâtirait le graphe des builds PENDANT que les
  // suites bootent l'application (le piège décrit ci-dessus). Le build vient
  // d'être fait, une fois.
  const fresh = options.fresh ? " --only --force" : "";

  if (ok && options.unit) {
    await phase(
      "Suite unitaire",
      `npx turbo run test --continue${fresh}`,
      phases,
    );
  } else if (options.unit) {
    phases.push({
      name: "Suite unitaire",
      ok: false,
      skipped: "build en échec",
      durationMs: 0,
    });
  }

  // MariaDB et MySQL Community partagent `NF_MYSQL_URL` : ils ne peuvent pas être
  // couverts dans la même passe. « Même dialecte » n'est pas « même serveur » —
  // collation, bornes numériques et arbitrage des upserts ont déjà divergé entre
  // les deux. Sans cette passe, la moitié de la cible reste non exercée.
  if (options.dialects) {
    const community = await prepare(MYSQL_COMMUNITY_GATE, options.infra, true);
    infra.push(community);
    if (community.ready) {
      const saved = process.env.NF_MYSQL_URL;
      Object.assign(process.env, MYSQL_COMMUNITY_GATE.values());
      await phase(
        "Suites ORM — MySQL Community",
        `npx turbo run test --filter=@nodefony/drizzle --filter=@nodefony/orm-core --continue${fresh}`,
        phases,
      );
      if (saved !== undefined) process.env.NF_MYSQL_URL = saved;
    } else {
      phases.push({
        name: "Suites ORM — MySQL Community",
        ok: false,
        skipped: community.reason ?? "cible indisponible",
        durationMs: 0,
      });
    }
  }

  // 🔴 Le serveur que CETTE passe démarre, elle l'arrête en sortant. Laissé
  // levé, il faisait sauter en silence les boots réels de `test:boot` lancé
  // ensuite (`skipIfDevServerUp`) : un vert sans un seul démarrage. Un serveur
  // que le développeur avait déjà levé, lui, est réutilisé et laissé en place.
  let startedHere = false;

  if (options.integration) {
    if (!serverRunning()) {
      console.log(`\n${C.cyan("▸")} ${C.bold("Serveur de développement")}`);
      const started = await run(
        "bash .claude/skills/nodefony-start-server/start.sh",
      );
      startedHere = started.code === 0;
      if (started.code !== 0) {
        // Demandée et impossible : un ÉCHEC, pas un saut — un saut compte vert.
        phases.push({
          name: "Suite d'intégration — le serveur n'a pas démarré",
          ok: false,
          durationMs: 0,
        });
      }
    }
    if (serverRunning()) {
      await phase(
        "Suite d'intégration",
        "npx turbo run test:integration --continue",
        phases,
      );
      // Les bancs EXCLUSIFS saturent une ressource du serveur entier (budget de
      // connexions par IP) : joués SEULS, une fois la passe parallèle finie —
      // au milieu, ils volaient les places des autres suites (#1001).
      await phase(
        "Suite d'intégration — bancs exclusifs",
        "npm run test:integration:exclusive --workspace @nodefony/http",
        phases,
      );
      // La suite de conformité officielle de Connect (#695) contre le MÊME
      // serveur : ~4 900 cas normatifs gRPC, gRPC-Web et Connect, quelques
      // secondes. Un cas connu en échec qui se met à passer la fait échouer.
      await phase(
        "Conformité gRPC (suite officielle Connect)",
        "npm run test:grpc-conformance",
        phases,
      );
      // Conformité HTTP/2 (#778) : h2spec, 146 cas boîte noire, en clair (5153)
      // puis en TLS (5152). Un cas déclaré qui se met à passer la fait échouer ;
      // binaire non exécutable ici = sortie 78, jamais un vert.
      await phase(
        "Conformité HTTP/2 (h2spec)",
        "npm run test:http2-conformance",
        phases,
      );
    }
  }

  // La charge passe AVANT Mongo : celle-ci laisse le serveur arrêté, et une
  // charge jouée après elle ne trouvait plus de serveur — elle se déclarait
  // « sautée » et le run sortait vert sans l'avoir jouée (`--load --mongo`).
  if (options.load) {
    if (!serverRunning()) {
      console.log(`\n${C.cyan("▸")} ${C.bold("Serveur de développement")}`);
      const started = await run(
        "bash .claude/skills/nodefony-start-server/start.sh",
      );
      startedHere ||= started.code === 0;
    }
    if (serverRunning()) {
      await phase(
        "Suite de charge",
        "npx turbo run test:load --continue",
        phases,
      );
    } else {
      // Demandée et impossible : un ÉCHEC, pas un saut — un saut compte vert.
      phases.push({
        name: "Suite de charge — le serveur n'a pas démarré",
        ok: false,
        durationMs: 0,
      });
    }
  }

  // Les deux bancs qui forkent de VRAIS process (`clusterIpc.e2e`,
  // `redisCluster.e2e`) ont leur propre lot : joués au milieu d'une passe qui
  // sature les cœurs, le boot d'un worker dépasse le budget d'attente du master
  // et le banc rend un rouge qui parle de la machine. Ils n'ont pas besoin d'un
  // serveur — seulement de la machine pour eux, et de leur interrupteur.
  if (options.load) {
    const previous = process.env.NF_RUN_CLUSTER_E2E;
    // Posé ici et nulle part ailleurs : un `VAR=1 cmd` dans la chaîne de
    // commande casserait sous `cmd.exe` (axiome de portabilité n°9).
    process.env.NF_RUN_CLUSTER_E2E = "1";
    await phase(
      "Socket distribuée (cluster e2e)",
      "npx turbo run test:cluster",
      phases,
    );
    if (previous === undefined) delete process.env.NF_RUN_CLUSTER_E2E;
    else process.env.NF_RUN_CLUSTER_E2E = previous;
  }

  // ── Le serveur derrière de VRAIS reverse-proxy ────────────────────────────
  // Ce qu'un vrai proxy pose doit correspondre à ce que le serveur ATTEND — un
  // mot de configuration nginx renverse l'adresse du client sans qu'aucun test
  // unitaire ne bouge. Jusqu'ici seul un job de CI le jouait : en local, la
  // suite ne tournait qu'à la main. Même ordre que ce job, imposé par le décor :
  //  1. serveur relancé avec `NF_BIND_ALL=1` (joignable depuis un conteneur,
  //     `trustProxy`, `nodefony.com` dans le certificat) ;
  //  2. PEM de haproxy dérivé de CE certificat (il le lit au démarrage) ;
  //  3. nginx ET haproxy, puis les deux relais doivent répondre ;
  //  4. la suite ; le serveur est ARRÊTÉ en sortant — laissé ouvert sur
  //     0.0.0.0, il servirait le prochain test à la main sur toutes les
  //     interfaces sans que personne l'ait demandé.
  if (options.proxy) {
    const failProxy = (reason: string): void => {
      phases.push({
        name: "Derrière de vrais proxys (nginx + haproxy)",
        ok: false,
        skipped: reason,
        durationMs: 0,
      });
    };
    // Le client doit joindre `nodefony.com` sur cette machine (porte TLS de
    // haproxy). Constaté, jamais supposé : `/etc/hosts` n'est pas à nous.
    const resolved = await lookup("nodefony.com").catch(() => null);
    const savedBindAll = process.env.NF_BIND_ALL;
    if (resolved?.address !== "127.0.0.1" && resolved?.address !== "::1") {
      failProxy(
        "nodefony.com ne résout pas vers cette machine — ajouter « 127.0.0.1 nodefony.com » à /etc/hosts",
      );
    } else {
      process.env.NF_BIND_ALL = "1";
      if (serverRunning()) await run("npx nodefony stop");
      console.log(
        `\n${C.cyan("▸")} ${C.bold("Serveur de développement — NF_BIND_ALL=1")}`,
      );
      const started = await run(
        "bash .claude/skills/nodefony-start-server/start.sh",
      );
      const pem =
        started.code === 0 && serverRunning()
          ? await run("bash docker/certs/build-haproxy-pem.sh")
          : null;
      const decor =
        pem?.code === 0 ? await prepare(PROXY_GATE, options.infra, true) : null;
      if (decor) infra.push(decor);
      if (!pem) {
        failProxy("le serveur n'a pas démarré avec NF_BIND_ALL=1");
      } else if (pem.code !== 0) {
        failProxy(
          "PEM de haproxy non construit (docker/certs/build-haproxy-pem.sh)",
        );
      } else if (!decor?.ready) {
        failProxy(decor?.reason ?? "décor proxy indisponible");
      } else {
        // Les DEUX relais, pas le premier : n'attendre que nginx laissait partir
        // les cas sur un haproxy mort, et l'échec tombait en refus de connexion.
        const relays = [
          `${PROXY_GATE.values().NF_PROXY_NGINX_URL}/nodefony/test/context`,
          `${PROXY_GATE.values().NF_PROXY_HAPROXY_URL}/nodefony/test/context`,
        ];
        const deadline = Date.now() + 60_000;
        let relayed = false;
        while (!relayed && Date.now() < deadline) {
          relayed = (await Promise.all(relays.map(respond))).every(Boolean);
          if (!relayed) await new Promise((r) => setTimeout(r, 2000));
        }
        if (!relayed) {
          failProxy("un relais ne joint pas l'application (nginx ou haproxy)");
        } else {
          await phase(
            "Derrière de vrais proxys (nginx + haproxy)",
            "npm --workspace=@nodefony/http exec -- vitest run -c vitest.proxy.config.ts",
            phases,
          );
        }
      }
      if (serverRunning()) await run("npx nodefony stop");
      if (savedBindAll === undefined) delete process.env.NF_BIND_ALL;
      else process.env.NF_BIND_ALL = savedBindAll;
    }
  }

  // ── Démarrage de l'application sur MongoDB ────────────────────────────────
  // La cible que personne n'exerçait. Les bancs de magasin montent l'ORM à la
  // main, sans noyau : ils ne peuvent voir ni un ORM chargé après
  // `@nodefony/security`, ni une entité absente de l'auto-register. Les deux
  // défauts ont été trouvés en bootant à la MAIN — un geste qui meurt avec sa
  // session. Cette phase est ce qui le rejoue.
  //
  // Elle passe EN DERNIER et laisse le serveur ARRÊTÉ : elle remplace la base
  // de l'application le temps d'une passe, et rendre la main sur un serveur
  // branché à Mongo ferait, au prochain test lancé à la main, un rouge qui ne
  // parle pas de son code.
  if (options.mongo) {
    const boot = await prepare(MONGO_BOOT_GATE, options.infra, true);
    infra.push(boot);
    if (!boot.ready) {
      phases.push({
        name: "Démarrage sur MongoDB",
        ok: false,
        skipped: boot.reason ?? "cible indisponible",
        durationMs: 0,
      });
    } else {
      const saved = process.env.NF_DATABASE_URL;
      Object.assign(process.env, MONGO_BOOT_GATE.values());
      // Le serveur en marche est branché à la base PAR DÉFAUT : le garder
      // ferait jouer la passe contre le mauvais backend, et rendre un vert qui
      // ne dit rien de Mongo.
      if (serverRunning()) await run("npx nodefony stop");
      // Décor VIERGE : la base du banc survit sinon à sa passe, et ses comptes
      // périmés font tomber l'authentification — des rouges identiques avec ou
      // sans le diff éprouvé. Un échec ici est DIT, jamais contourné.
      let resetError: string | null = null;
      try {
        const dropped = await resetMongoDatabase(
          process.env.NF_DATABASE_URL ?? "",
          ROOT,
        );
        console.log(`  ${C.dim(`base « ${dropped} » remise à zéro`)}`);
      } catch (error) {
        resetError = error instanceof Error ? error.message : String(error);
      }
      console.log(
        `\n${C.cyan("▸")} ${C.bold("Serveur de développement — MongoDB")}`,
      );
      const started =
        resetError === null
          ? await run("bash .claude/skills/nodefony-start-server/start.sh")
          : { code: 1, output: "" };
      if (resetError !== null) {
        phases.push({
          name: "Démarrage sur MongoDB",
          ok: false,
          skipped: `base du banc non remise à zéro : ${resetError}`,
          durationMs: 0,
        });
      } else if (started.code !== 0 || !serverRunning()) {
        phases.push({
          name: "Démarrage sur MongoDB",
          ok: false,
          skipped: "le serveur n'a pas démarré sur MongoDB",
          durationMs: 0,
        });
      } else {
        await phase(
          "Démarrage sur MongoDB",
          "npx turbo run test:integration --continue",
          phases,
        );
      }
      if (serverRunning()) await run("npx nodefony stop");
      if (saved === undefined) delete process.env.NF_DATABASE_URL;
      else process.env.NF_DATABASE_URL = saved;
    }
  }

  phases.push(...notRequested(options));

  if (startedHere && serverRunning()) {
    console.log(
      `\n${C.cyan("▸")} ${C.bold("Serveur de développement")} ${C.dim("— démarré par cette passe, arrêté")}`,
    );
    await run("npx nodefony stop");
  }

  await purgeRedisSessions(infra, "après");
  report(infra, phases, options, drawnSecrets);

  const failed = phases.some((p) => !p.ok && !p.skipped);
  process.exit(failed ? 1 : 0);
}

void main();
