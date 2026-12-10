/*
 *   Tests d'INTÉGRATION CLI — exécutent le binaire réel `node bin/nodefony <cmd>`.
 *
 *   Complète les tests UNITAIRES de dispatch (CliKernelDispatch.test.ts, classification
 *   sans boot) : ici on spawn le process complet et on observe son comportement de bout
 *   en bout. C'est le FILET qui sécurise le refacto « parse-pur + registry + 1 seul
 *   Kernel » (cf project_cli_module_command_dispatch).
 *
 *   Deux familles :
 *   - commandes TERMINANTES (--help / --version) : process sort seul, rapide → assert
 *     exit code + sortie. Gardées par la présence du `dist/` (le bin importe `nodefony`).
 *   - commandes SERVEUR + typo : bootent l'app réelle → lourdes, gardées par NF_RUN_CLI_BOOT=1.
 *     Le cœur = INVARIANT BOOT-COUNT : `production`/`cluster -w1` ne doivent créer qu'UN
 *     SEUL Kernel par process (avant refacto : 2 → ces asserts sont RED jusqu'à l'étape C).
 *     Observé via NF_KERNEL_TRACE_FILE (1 ligne par `new Kernel()`).
 */

import assert from "node:assert";
import { spawn, spawnSync, ChildProcess } from "node:child_process";
import { connect, createServer } from "node:net";
import http from "node:http";
import https from "node:https";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import xterm from "@xterm/headless";
import { findReservedEntity } from "../cli/scaffold/reservedEntities";
import {
  detachedLogFile,
  isPidAlive,
  readRuntimeState,
  readSupervisorPid,
} from "../service/dev/devProcess";
import { resolveEnvCascade } from "../runtime/loadEnv";
import { reloadProbePath } from "./reloadProbe.global";

const HERE = path.dirname(fileURLToPath(import.meta.url)); // src/nodefony/src/tests
const CORE_ROOT = path.resolve(HERE, "../.."); // src/nodefony
const REPO_ROOT = path.resolve(CORE_ROOT, "../.."); // racine repo (= app dev)
const BIN = path.join(CORE_ROOT, "bin", "nodefony");
const DIST = path.join(CORE_ROOT, "dist", "node", "index.js"); // entrée `import` (cf package.json exports)

/**
 * Les bilans de démarrage du DÉPÔT, préservés le temps de cette suite.
 *
 * 🔴 Ce fichier lance le vrai CLI avec `cwd = REPO_ROOT`, et certains de ses cas
 * font ÉCHOUER un boot exprès (base injoignable). Le kernel fige alors son bilan
 * dans le `var/` du dépôt — c'est-à-dire dans l'état que `nodefony doctor`
 * présentera ensuite à l'utilisateur comme « le dernier démarrage de votre
 * application ». Vécu : après une passe de tests, `doctor` annonçait un
 * `nodefony inspect` en échec sur `base-absente.invalid`, en production, à
 * quelqu'un qui venait de lancer `nodefony dev` sans le moindre problème.
 *
 * Le diagnostic disait vrai ; c'est le fait qu'il rapportait qui avait été
 * fabriqué par la suite de tests. Un banc qui laisse une trace dans l'état
 * observable du dépôt fait mentir l'outil sans qu'aucun test ne rougisse.
 *
 * On restaure donc l'état d'avant : le contenu quand le fichier existait, son
 * ABSENCE quand il n'existait pas — les deux, sinon on remplace une pollution
 * par une autre.
 */
const BILANS = [
  path.join(REPO_ROOT, "var", "last-boot.json"),
  path.join(REPO_ROOT, "var", "last-boot-console.json"),
];
const bilansAvant = new Map<string, string | null>();

beforeAll(() => {
  for (const f of BILANS) {
    bilansAvant.set(f, fs.existsSync(f) ? fs.readFileSync(f, "utf8") : null);
  }
});

afterAll(() => {
  for (const [f, contenu] of bilansAvant) {
    if (contenu === null) {
      if (fs.existsSync(f)) fs.rmSync(f);
    } else {
      fs.mkdirSync(path.dirname(f), { recursive: true });
      fs.writeFileSync(f, contenu, "utf8");
    }
  }
});

const HTTP_PORT = 5151; // port http principal de l'app dev — sert au garde-fou EADDRINUSE
const HTTPS_PORT = 5152; // port https/http2 (probe d'intégrité, cert auto-signé)
const READY_RE = /Server Listen on/i; // marqueur readiness (server-static.ts)
const SERVER_NET_RE = /Server Listen on http/i; // serveur RÉSEAU (exclut les statics)
const FAILSOFT_RE = /Cannot find package/i; // module physiquement introuvable → fail-soft
const RUN_BOOT = process.env.NF_RUN_CLI_BOOT === "1";

// Readiness d'un boot serveur RÉEL. Sous turbo (N workspaces buildent/testent en
// parallèle → CPU saturé), le spawn + import du dist + init des modules + listen
// peut dépasser un seuil serré et faire FLAKER le test : un seuil de 45 s en dur
// donnait un échec sporadique (même code → 1 échec puis vert) alors que le budget
// vitest était déjà de 90 s — la readiness abandonnait à mi-parcours. Seuil large,
// surchargeable pour une machine lente, et le budget test en dérive → readiness
// TOUJOURS < testTimeout par construction (plus de course entre les deux).
const READY_TIMEOUT_MS = Number(process.env.NF_CLI_READY_TIMEOUT_MS) || 80_000;
const BOOT_TEST_TIMEOUT_MS = READY_TIMEOUT_MS + 25_000; // marge countBoots + killAndWait

/** Résultat d'un spawn d'une commande terminante. */
interface CliResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stdout: string;
  stderr: string;
}

/** Spawn `node bin/nodefony <args>` et attend la sortie du process (commandes terminantes). */
/**
 * Budget d'attente d'une commande CLI qui BOOTE un kernel.
 *
 * Ces bancs vérifient un COMPORTEMENT (« le help liste telle commande »), pas une
 * performance : leur horloge doit tolérer une machine chargée. Sous `turbo run
 * test`, une trentaine de suites tournent de front et le boot d'un kernel dépasse
 * allègrement 30 s — le test échouait alors sur la charge de ses voisins, pas sur
 * son sujet. Réglable par `NF_CLI_TIMEOUT_MS` (CI lente, machine modeste).
 */
const CLI_TIMEOUT_MS = Number(process.env.NF_CLI_TIMEOUT_MS) || 120_000;

/**
 * Le décor d'un boot qui ne doit RIEN au `.env` du poste : chaque clé que ce
 * fichier pose est passée vide — une valeur vide vaut absente pour le
 * catalogue d'environnement, et une variable déjà posée gagne sur le fichier.
 * Ce que le shell ou la CI ont posé passe toujours.
 *
 * Sans lui, le verdict dépendait de la machine. Vécu : un `NF_TLS_CA_FILE`
 * visant une autorité pas encore régénérée arrêtait le démarrage AVANT la
 * panne de base que le banc veut voir nommée — rouge pour une raison qui
 * n'était pas la sienne.
 *
 * @param extra - ce que le banc pose lui-même, qui gagne.
 * @returns l'environnement à ajouter à celui du processus.
 */
function withoutWorkstationEnv(
  extra: Record<string, string>,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of Object.keys(resolveEnvCascade({}, { cwd: REPO_ROOT }))) {
    if (process.env[key] === undefined) out[key] = "";
  }
  return { ...out, ...extra };
}

function runCli(
  args: string[],
  timeoutMs = CLI_TIMEOUT_MS,
  extraEnv?: Record<string, string>,
  cwd: string = REPO_ROOT,
): Promise<CliResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [BIN, ...args], {
      cwd,
      env: { ...process.env, ...extraEnv },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += d.toString()));
    child.stderr.on("data", (d) => (stderr += d.toString()));
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(
        new Error(`runCli timeout (${timeoutMs}ms) for: ${args.join(" ")}`),
      );
    }, timeoutMs);
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });
    child.on("exit", (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, stdout, stderr });
    });
  });
}

/**
 * Attend que le runtime publie un PID DIFFÉRENT — la signature d'un rechargement.
 *
 * Sonde le fichier d'état plutôt que les journaux : c'est le canal que le serveur
 * alimente lui-même une fois ses ports ouverts, donc il ne dit « rechargé » qu'une fois
 * le nouvel enfant réellement en écoute. Rend le PID d'origine si le délai expire —
 * l'appelant conclut, jamais ce helper.
 */
/**
 * Fin du journal du runtime détaché, pour joindre à un échec.
 *
 * Un « le superviseur n'a pas relancé » ne dit RIEN de la cause : le watcher
 * n'a pas vu la modification, le rebuild a échoué, l'arrêt du groupe a traîné ?
 * Sur une plateforme qu'on ne peut pas reproduire en local — Windows —, la
 * seule pièce disponible est ce journal, et il faut donc qu'il voyage AVEC
 * l'échec plutôt que de rester sur un runner déjà détruit.
 *
 * @returns les dernières lignes, ou une mention explicite si le journal manque.
 */
function tailDetachedLog(lines = 40): string {
  const file = detachedLogFile(REPO_ROOT);
  if (!fs.existsSync(file)) {
    return `\n(aucun journal détaché à ${file})`;
  }
  const tail = fs
    .readFileSync(file, "utf8")
    .split("\n")
    .slice(-lines)
    .join("\n");
  return `\n─── fin de ${file} ───\n${tail}`;
}

async function waitForRuntimePidChange(
  from: number,
  timeoutMs: number,
): Promise<number> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const state = readRuntimeState(REPO_ROOT);
    if (state && state.pid !== from) return state.pid;
    await new Promise((r) => setTimeout(r, 500));
  }
  return from;
}

/** true si un serveur écoute déjà sur le port (garde-fou conflit pour les tests serveur). */
function isPortOpen(port: number, timeoutMs = 500): Promise<boolean> {
  return new Promise((resolve) => {
    const sock = connect(port, "127.0.0.1");
    const done = (open: boolean) => {
      sock.destroy();
      resolve(open);
    };
    sock.setTimeout(timeoutMs);
    sock.once("connect", () => done(true));
    sock.once("timeout", () => done(false));
    sock.once("error", () => done(false));
  });
}

/**
 * Ports qu'un boot `production` ouvre : HTTP ET HTTPS. La garde les sonde
 * TOUS — un serveur tiers qui ne tient que le second faisait partir le bloc,
 * puis échouer trois tests en EADDRINUSE imputés au diff en cours (#387).
 */
const BOOT_PORTS: readonly number[] = [HTTP_PORT, HTTPS_PORT];

/** Le saut s'annonce UNE fois par fichier : sinon N lignes identiques. */
let bootSkipAnnounced = false;

/**
 * Fabrique la garde d'un bloc de boot réel : saute le cas dès qu'un des ports
 * est déjà tenu. Le child échouerait sur EADDRINUSE, et le `stop` de son
 * nettoyage arrêterait le serveur du développeur — vécu, un serveur profilé
 * tué en pleine passe. Le saut reste un vert : la note nomme le port, et
 * `announce` le dit hors du rapport de test.
 *
 * @param ports - ports que le boot ouvrira
 * @param announce - reçoit la note de chaque saut
 * @param probe - dit si un port est tenu ; la vraie sonde réseau par défaut,
 *   une sonde injectée pour éprouver la garde sans dépendre de l'OS
 * @returns le crochet `beforeEach`
 */
function skipIfPortsBusy(
  ports: readonly number[],
  announce: (note: string) => void,
  probe: (port: number) => Promise<boolean> = isPortOpen,
): (ctx: { skip(note?: string): void }) => Promise<void> {
  return async (ctx) => {
    const open = await Promise.all(ports.map((port) => probe(port)));
    const busy = ports.filter((_, i) => open[i]);
    if (busy.length === 0) return;
    const note = `port ${busy.join(", ")} déjà occupé — boot réel NON exercé`;
    announce(note);
    ctx.skip(note);
  };
}

const skipIfDevServerUp = skipIfPortsBusy(BOOT_PORTS, (note) => {
  if (bootSkipAnnounced) return;
  bootSkipAnnounced = true;
  process.stderr.write(`⚠️ CliIntegration : ${note}\n`);
});

/** Écoute sur un port éphémère de la boucle locale et rend ce port. */
async function listenEphemeral(): Promise<{
  server: ReturnType<typeof createServer>;
  port: number;
}> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("adresse d'écoute inattendue");
  }
  return { server, port: address.port };
}

// La garde ne demande ni dist ni boot : elle se prouve à CHAQUE passe, dans
// les deux sens — un port tenu fait sauter, le même port libéré laisse partir.
//
// Le sens « libéré » ne s'éprouve PAS sur un vrai port : un port éphémère rendu
// à l'OS peut être repris aussitôt par un autre fichier de la suite (workers en
// parallèle) ou choisi comme port SOURCE d'une connexion sortante — la sonde le
// voit alors ouvert, et le test rougit sans que la garde soit en faute (vu en
// CI, ubuntu Node 24). Ce sens passe donc par une sonde injectée ; seul le sens
// « tenu », qu'on contrôle de bout en bout, garde la vraie sonde réseau.
describe("CLI integration — garde des ports du boot réel (#387)", () => {
  it("saute sur un port réellement tenu et le nomme (vraie sonde réseau)", async () => {
    const held = await listenEphemeral();
    const notes: string[] = [];
    const announced: string[] = [];
    const ctx = { skip: (note?: string) => void notes.push(note ?? "") };
    const guard = skipIfPortsBusy([held.port], (note) => announced.push(note));
    const expected = `port ${held.port} déjà occupé — boot réel NON exercé`;
    try {
      await guard(ctx);
    } finally {
      await new Promise<void>((resolve) => held.server.close(() => resolve()));
    }
    assert.deepStrictEqual(notes, [expected]);
    assert.deepStrictEqual(announced, [expected]);
  });

  it("saute dès qu'UN des ports est tenu, ne nomme que lui, puis laisse partir une fois libéré", async () => {
    const held = new Set<number>([5152]);
    const probe = (port: number): Promise<boolean> =>
      Promise.resolve(held.has(port));
    const notes: string[] = [];
    const announced: string[] = [];
    const ctx = { skip: (note?: string) => void notes.push(note ?? "") };
    const guard = skipIfPortsBusy(
      [5151, 5152],
      (note) => announced.push(note),
      probe,
    );
    const expected = "port 5152 déjà occupé — boot réel NON exercé";

    await guard(ctx);
    assert.deepStrictEqual(notes, [expected]);
    assert.deepStrictEqual(announced, [expected]);

    held.clear();
    notes.length = 0;
    announced.length = 0;
    await guard(ctx);
    assert.deepStrictEqual(notes, []);
    assert.deepStrictEqual(announced, []);
  });
});

/** Compte les lignes non vides du trace file (1 ligne = 1 `new Kernel()`). */
function countKernelBoots(traceFile: string): number {
  if (!fs.existsSync(traceFile)) return 0;
  return fs
    .readFileSync(traceFile, "utf8")
    .split("\n")
    .filter((l) => l.trim().length > 0).length;
}

/** GET https://127.0.0.1:5152<path> (cert auto-signé accepté) → status code. */
function httpsGetStatus(p: string, timeoutMs = 6000): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = https.get(
      {
        host: "127.0.0.1",
        port: HTTPS_PORT,
        path: p,
        rejectUnauthorized: false,
        timeout: timeoutMs,
      },
      (res) => {
        res.resume();
        resolve(res.statusCode ?? 0);
      },
    );
    req.once("error", reject);
    req.once("timeout", () => {
      req.destroy();
      reject(new Error(`https GET timeout ${p}`));
    });
  });
}

/** Tue un child et attend sa sortie (SIGTERM puis SIGKILL de secours). */
function killAndWait(child: ChildProcess): Promise<void> {
  return new Promise((resolve) => {
    if (child.exitCode !== null || child.signalCode !== null) return resolve();
    const hard = setTimeout(() => child.kill("SIGKILL"), 5000);
    child.once("exit", () => {
      clearTimeout(hard);
      resolve();
    });
    child.kill("SIGTERM");
  });
}

/**
 * Spawn une commande SERVEUR, attend la readiness (regex stdout), compte les `new Kernel()`
 * via le trace file, puis tue le process. Retourne le boot-count observé.
 */
async function spawnServerAndCountBoots(
  args: string[],
  readyTimeoutMs = READY_TIMEOUT_MS,
): Promise<{ boots: number; out: string }> {
  const traceFile = path.join(
    os.tmpdir(),
    `nodefony-kernel-trace-${process.pid}-${Date.now()}-${Math.random()
      .toString(36)
      .slice(2)}.log`,
  );
  const child = spawn(process.execPath, [BIN, ...args], {
    cwd: REPO_ROOT,
    env: { ...process.env, NF_KERNEL_TRACE_FILE: traceFile },
  });
  let out = "";
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(
        () =>
          reject(new Error(`readiness timeout — no "${READY_RE}" in:\n${out}`)),
        readyTimeoutMs,
      );
      const onData = (d: Buffer) => {
        out += d.toString();
        if (READY_RE.test(out)) {
          clearTimeout(timer);
          resolve();
        }
      };
      child.stdout.on("data", onData);
      child.stderr.on("data", onData);
      child.once("error", (e) => {
        clearTimeout(timer);
        reject(e);
      });
      child.once("exit", (code, signal) => {
        clearTimeout(timer);
        reject(
          new Error(
            `process exited (code=${code} signal=${signal}) before readiness:\n${out}`,
          ),
        );
      });
    });
    // À la readiness, le(s) Kernel(s) sont tous construits (kernel#2 est créé AVANT son
    // propre boot serveur). Le compte est donc stable et fiable ici.
    const boots = countKernelBoots(traceFile);
    return { boots, out };
  } finally {
    await killAndWait(child);
    try {
      fs.rmSync(traceFile, { force: true });
    } catch {
      /* best-effort cleanup */
    }
  }
}

// Skip si le dist n'est pas bâti (le bin importe `nodefony` depuis dist).
describe.skipIf(!fs.existsSync(DIST))(
  "CLI integration — commandes terminantes (--help / --version)",
  () => {
    // Le budget du test doit rester AU-DESSUS de celui de la commande qu'il
    // attend, sinon vitest coupe avant `runCli` et le diagnostic se perd.
    vi.setConfig({
      testTimeout: CLI_TIMEOUT_MS + 10_000,
      hookTimeout: CLI_TIMEOUT_MS + 10_000,
    });

    it("--help → exit 0 et liste les commandes built-in", async () => {
      const r = await runCli(["--help"]);
      assert.strictEqual(
        r.code,
        0,
        `exit code attendu 0, reçu ${r.code}\n${r.stderr}`,
      );
      const txt = r.stdout + r.stderr;
      for (const name of ["production", "cluster", "build", "development"]) {
        assert.ok(txt.includes(name), `--help doit lister "${name}"\n${txt}`);
      }
    });

    // ─── L'aide est groupée par INTENTION, et rien n'y échappe ───────────────
    // Une commande intégrée sans `helpGroup` tombe sous « AUTRES » : elle reste
    // listée, mais dans le fourre-tout de fin de page, là où personne ne la
    // cherche. L'invariant s'observe donc sur le PRODUIT, pas sur une table.
    it("⭐ aucune commande intégrée ne tombe dans le fourre-tout de l'aide", async () => {
      const r = await runCli(["--help"], CLI_TIMEOUT_MS, { NF_NO_COLOR: "1" });
      assert.strictEqual(r.code, 0, r.stderr);
      const txt = r.stdout + r.stderr;
      assert.ok(
        !/^\s{2}AUTRES\s/mu.test(txt),
        `une intégrée a perdu son groupe d'intention\n${txt}`,
      );
      // …et les groupes attendus sont bien là, dans l'ordre de la journée.
      const ordre = ["LANCER", "COMPRENDRE", "GÉNÉRER ET CONSTRUIRE"];
      const positions = ordre.map((g) => txt.indexOf(`  ${g} `));
      // `node:assert` strict ici (le fichier n'importe pas chai) : ses
      // comparaisons se disent avec `ok`, et le message porte le diagnostic.
      for (const [i, at] of positions.entries()) {
        assert.ok(at >= 0, `groupe absent de l'aide : ${ordre[i]}`);
        if (i > 0) {
          assert.ok(
            at > (positions[i - 1] ?? -1),
            `groupes dans le désordre : ${ordre[i]} devrait suivre ${ordre[i - 1]}`,
          );
        }
      }
    });

    // ─── Hors d'une APPLICATION — le moment où l'on découvre l'outil ─────────
    // `Kernel.startBoot` ne LÈVE pas quand il n'y a rien à démarrer : il
    // `terminate(1)`. Le repli greffé sur un rejet ne s'exécutait donc jamais,
    // et `nodefony --help` répondait par un CRITIC et un code 1 à qui venait
    // d'installer le paquet et cherchait `create app`.
    it("⭐ `--help` hors d'un projet rend l'aide des intégrées, et sort en 0", async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nf-help-hors-"));
      try {
        const r = await runCli(["--help"], CLI_TIMEOUT_MS, {}, dir);
        assert.strictEqual(
          r.code,
          0,
          `demander de l'aide n'est pas une erreur\n${r.stderr}`,
        );
        const txt = r.stdout + r.stderr;
        for (const name of ["create", "development", "production", "doctor"]) {
          assert.ok(txt.includes(name), `l'aide doit lister "${name}"\n${txt}`);
        }
        assert.ok(
          txt.includes("create app"),
          `l'aide doit dire par quoi commencer\n${txt}`,
        );
        assert.ok(
          !txt.includes("CRITIC"),
          `un help n'est pas un incident\n${txt}`,
        );
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("⭐ une application NON INSTALLÉE reçoit l'aide, et SON geste à elle", async () => {
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nf-help-brut-"));
      try {
        fs.writeFileSync(
          path.join(dir, "package.json"),
          '{"name":"a","version":"1.0.0","main":"dist/index.js",' +
            '"dependencies":{"nodefony":"^10.0.0"}}',
        );
        fs.writeFileSync(
          path.join(dir, "nodefony.config.ts"),
          "export default {};",
        );
        const r = await runCli(["--help"], CLI_TIMEOUT_MS, {}, dir);
        assert.strictEqual(r.code, 0, r.stderr);
        const txt = r.stdout + r.stderr;
        assert.ok(txt.includes("development"), "l'aide est bien rendue");
        assert.ok(
          txt.includes("npm install"),
          `qui A une application ne doit pas s'entendre dire d'en créer une\n${txt}`,
        );
        assert.ok(
          !txt.includes("create app"),
          `…et surtout pas le contraire de son geste\n${txt}`,
        );
      } finally {
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });

    it("--help (production) liste les commandes des modules MANDATORY, pas les dev-only", async () => {
      // Sans commande d'env, le bin résout le mode runtime au défaut PRODUCTION
      // (12-factor safe — cf Kernel.resolveRuntimeEnv). On le force ici pour un test
      // déterministe quel que soit le NODE_ENV de la suite mocha.
      const r = await runCli(["--help"], CLI_TIMEOUT_MS, {
        NODE_ENV: "production",
      });
      assert.strictEqual(
        r.code,
        0,
        `exit code attendu 0, reçu ${r.code}\n${r.stderr}`,
      );
      const txt = r.stdout + r.stderr;
      // Commandes posées par des modules MANDATORY (@nodefony/http → network,
      // @nodefony/frontend → frontend:build) : présentes même en production.
      for (const name of ["network", "frontend:build"]) {
        assert.ok(
          txt.includes(name),
          `--help doit lister la commande de module "${name}"\n${txt}`,
        );
      }
      // Les commandes des modules `policy:"dev"` (ex. test:batch du module
      // @nodefony/test) sont légitimement ABSENTES du help en production (gating).
      assert.ok(
        !txt.includes("test:batch"),
        `--help en production ne doit PAS lister une commande dev-only\n${txt}`,
      );
      // Help-only : aucun serveur ne doit démarrer.
      assert.ok(
        !READY_RE.test(txt),
        `--help ne doit JAMAIS démarrer un serveur\n${txt}`,
      );
    });

    it("--help en development liste AUSSI les commandes des modules dev (test:batch)", async () => {
      // En mode development, les modules `policy:"dev"` sont chargés → leurs commandes
      // apparaissent dans le help (gating dev reflété dans la surface CLI).
      const r = await runCli(["--help"], CLI_TIMEOUT_MS, {
        NODE_ENV: "development",
      });
      assert.strictEqual(
        r.code,
        0,
        `exit code attendu 0, reçu ${r.code}\n${r.stderr}`,
      );
      const txt = r.stdout + r.stderr;
      assert.ok(
        txt.includes("test:batch"),
        `--help (development) doit lister la commande dev "test:batch"\n${txt}`,
      );
      assert.ok(
        !READY_RE.test(txt),
        `--help ne doit JAMAIS démarrer un serveur\n${txt}`,
      );
    });

    it("invocation nue `nodefony` → même help complet (built-ins + modules), exit 0", async () => {
      const r = await runCli([]);
      assert.strictEqual(
        r.code,
        0,
        `exit code attendu 0, reçu ${r.code}\n${r.stderr}`,
      );
      const txt = r.stdout + r.stderr;
      assert.ok(
        txt.includes("development"),
        `nu doit lister un built-in\n${txt}`,
      );
      assert.ok(
        txt.includes("network"),
        `nu doit lister une commande de module\n${txt}`,
      );
    });

    it("--version → exit 0 et imprime un numéro de version", async () => {
      const r = await runCli(["--version"]);
      assert.strictEqual(
        r.code,
        0,
        `exit code attendu 0, reçu ${r.code}\n${r.stderr}`,
      );
      assert.ok(
        /\d+\.\d+\.\d+/.test(r.stdout + r.stderr),
        `version semver attendue\n${r.stdout}${r.stderr}`,
      );
    });

    it("completion zsh → exit 0, script compdef (standalone, 0 boot)", async () => {
      const traceFile = path.join(
        os.tmpdir(),
        `nodefony-kernel-trace-compl-${process.pid}-${Date.now()}.log`,
      );
      try {
        const r = await runCli(["completion", "zsh"], CLI_TIMEOUT_MS, {
          NF_KERNEL_TRACE_FILE: traceFile,
        });
        assert.strictEqual(r.code, 0, r.stderr);
        assert.ok(r.stdout.includes("#compdef nodefony"), r.stdout);
        assert.ok(r.stdout.includes("__complete --"), r.stdout);
        assert.ok(r.stdout.includes("./node_modules/.bin/nodefony"), r.stdout);
        assert.strictEqual(
          countKernelBoots(traceFile),
          0,
          "completion est standalone : AUCUN Kernel",
        );
      } finally {
        fs.rmSync(traceFile, { force: true });
      }
    });

    it("__complete → candidats de commandes, exit 0, sortie machine propre", async () => {
      const r = await runCli(["__complete", "--", ""], CLI_TIMEOUT_MS);
      assert.strictEqual(r.code, 0, r.stderr);
      const candidates = r.stdout.split("\n").filter((l) => l.length > 0);
      assert.ok(
        candidates.includes("development"),
        `development attendu dans les candidats\n${r.stdout}`,
      );
      assert.ok(candidates.includes("cluster"));
      // Sortie MACHINE : uniquement des candidats (1 token par ligne, pas de log).
      assert.ok(
        candidates.every((l) => /^[\w:@/.-]+$/.test(l)),
        `sortie polluée par des logs :\n${r.stdout}`,
      );
    });

    it("__complete après commande validée → options (--detach, --workers)", async () => {
      const r = await runCli(
        ["__complete", "--", "cluster", "--"],
        CLI_TIMEOUT_MS,
      );
      assert.strictEqual(r.code, 0, r.stderr);
      const candidates = new Set(
        r.stdout.split("\n").filter((l) => l.length > 0),
      );
      assert.ok(candidates.has("--workers"), r.stdout);
      assert.ok(candidates.has("--detach"), r.stdout);
    });

    it("status (standalone) → verdict par le code de sortie, ZÉRO Kernel construit", async () => {
      // `status`/`stop` sont des commandes SYSTÈME standalone (CliKernel.start
      // court-circuite AVANT `new Kernel`) — l'équivalent du niveau d'arrêt le plus
      // précoce. Le trace file prouve qu'aucun Kernel n'est instancié.
      //
      // Le CODE, lui, porte un verdict : 0 si un runtime de ce projet tourne,
      // `EX_UNAVAILABLE` sinon. Ce banc ne peut donc pas exiger l'un des deux —
      // il s'exécute aussi bien sur un poste où le serveur de dev tourne que sur
      // une machine d'intégration où rien n'écoute. Il exige qu'il n'y en ait
      // pas d'AUTRE : un code inattendu signerait une panne de la commande,
      // qu'un `assert.strictEqual(0)` aurait confondue avec « rien ne tourne ».
      const traceFile = path.join(
        os.tmpdir(),
        `nodefony-kernel-trace-status-${process.pid}-${Date.now()}.log`,
      );
      try {
        const r = await runCli(["status"], CLI_TIMEOUT_MS, {
          NF_KERNEL_TRACE_FILE: traceFile,
        });
        assert.ok(
          r.code === 0 || r.code === 69,
          `status rend 0 (ça tourne) ou 69 (rien ici), jamais autre chose — vu ${r.code}\n${r.stderr}`,
        );
        assert.strictEqual(
          countKernelBoots(traceFile),
          0,
          "status est standalone : AUCUN `new Kernel()` ne doit être tracé",
        );
      } finally {
        fs.rmSync(traceFile, { force: true });
      }
    });
  },
);

/*
 * Contrat de la sortie MACHINE : une commande qui échoue ne part jamais muette.
 *
 * Ce banc existe parce que le contraire s'est produit (BUG_REPORT, BUG-1) : base
 * injoignable, `inspect <sujet> --json` rendait zéro octet sur les deux flux et
 * sortait en 1. L'appelant — ici un agent — en a conclu que l'application n'avait
 * aucune route, et a écrit un chiffre inventé plutôt que de constater la panne.
 *
 * Il vérifie le COMPORTEMENT OBSERVABLE, pas le chemin interne qui le produit :
 * c'est ce qui le rend robuste au refactor. Le silence avait justement survécu à
 * un test unitaire vert, lequel forçait sa condition avec `setOptionValue` et
 * validait donc une branche que le CLI réel n'emprunte jamais.
 *
 * L'hôte `.invalid` est un TLD réservé (RFC 2606) : sa résolution échoue partout
 * et tout de suite, là où un nom fantaisiste peut être capté par le résolveur
 * d'un fournisseur d'accès et transformer l'échec attendu en attente longue.
 */
describe.skipIf(!fs.existsSync(DIST))(
  "CLI integration — sortie machine : un boot en échec n'est jamais silencieux",
  () => {
    vi.setConfig({
      testTimeout: CLI_TIMEOUT_MS + 10_000,
      hookTimeout: CLI_TIMEOUT_MS + 10_000,
    });

    it("base injoignable + --json → l'échec se lit sur la sortie d'erreur", async () => {
      // 🔴 La commande a CHANGÉ, et c'est le fond du sujet. `inspect routes` ne
      // compose plus le numéro de la base : un run qui ne déclare pas
      // `externalServices` enregistre l'ORM sans s'y connecter, donc une base
      // injoignable ne le concerne plus — il rend ses routes et sort 0, ce qui
      // est le comportement voulu (une commande qui n'a pas besoin de données
      // ne doit pas échouer faute de base).
      //
      // La garantie que ce banc protège n'a pas disparu pour autant : elle
      // appartient désormais à une commande qui DÉCLARE en avoir besoin.
      // `security:user:list` lit des comptes (`CONSOLE_DATA_RUN_PROFILE`), donc
      // l'échec de connexion y est fatal, et il doit rester LISIBLE.
      const r = await runCli(
        ["security:user:list", "--json"],
        CLI_TIMEOUT_MS,
        withoutWorkstationEnv({
          NF_DATABASE_URL: "postgres://app:pwd@base-absente.invalid:5432/app",
        }),
      );

      assert.notStrictEqual(
        r.code,
        0,
        `un boot en échec doit sortir en code non nul\nstdout: ${r.stdout}\nstderr: ${r.stderr}`,
      );
      assert.ok(
        r.stderr.trim().length > 0,
        "MUET : boot en échec, et pas un octet sur la sortie d'erreur — " +
          "l'appelant ne peut pas distinguer « aucune route » de « rien n'a démarré »",
      );
      // `ERROR|CRITIC` a été RETIRÉ du motif : ces mots apparaissent dans
      // n'importe quelle ligne de journal, si bien que le banc passait sans
      // que la panne soit nommée — vert pour la mauvaise raison.
      assert.match(
        r.stderr,
        /ENOTFOUND|connecteur/,
        `la sortie d'erreur doit NOMMER la panne, pas seulement exister\n${r.stderr}`,
      );
    });

    it("l'échec ne pollue pas la sortie standard réservée aux données", async () => {
      const r = await runCli(
        ["security:user:list", "--json"],
        CLI_TIMEOUT_MS,
        withoutWorkstationEnv({
          NF_DATABASE_URL: "postgres://app:pwd@base-absente.invalid:5432/app",
        }),
      );

      // Rien, ou du JSON — jamais du texte de journal : `… --json | jq` doit
      // rester utilisable, y compris le jour où la commande échoue.
      const out = r.stdout.trim();
      if (out.length > 0) {
        assert.doesNotThrow(
          () => JSON.parse(out),
          `stdout doit rester du JSON pur en mode machine\n${out.slice(0, 400)}`,
        );
      }
    });
  },
);

/**
 * Le cycle de vie d'un compte, joué par le VRAI binaire.
 *
 * `security:user:add`, `:password` et `:delete` sont éprouvées en unitaire avec
 * un faux service et un proxy de prototype : cela prouve leur logique, et rien
 * de ce qui les entoure — le câblage commander (argument optionnel, option
 * `--password`), le profil de run `CONSOLE_DATA_RUN_PROFILE` qui réclame la
 * base, et l'ordre des phases du kernel (`onPostReady`, sans lequel le service
 * « users » n'est pas encore posé quand la commande s'exécute). Trois choses qui
 * ne tombent qu'au spawn, et qu'un « identique à `user:add` » ne prouve pas.
 *
 * Le compte est JETABLE, son nom porte le pid — deux runs concurrents ne se
 * marchent pas dessus — et `afterAll` le retire même quand un cas échoue : un
 * banc qui laisse un compte derrière lui pollue l'annuaire que
 * `security:user:list` présente ensuite à l'utilisateur comme le sien.
 *
 * Le décor est celui du dépôt (une application réelle). Si son annuaire ne
 * répond pas, les cas se SAUTENT en le disant : un échec de décor ne doit pas se
 * lire comme une régression de la commande.
 */
describe.skipIf(!fs.existsSync(DIST))(
  "CLI integration — cycle de vie d'un compte par la ligne de commande",
  () => {
    vi.setConfig({
      testTimeout: CLI_TIMEOUT_MS + 10_000,
      hookTimeout: CLI_TIMEOUT_MS + 10_000,
    });

    const LOGIN = `nf-cli-pwd-${process.pid}`;
    const PASSWORD_INITIAL = "Xk9!vaLid-Probe7";
    const PASSWORD_NOUVEAU = "Zq4@autreValeur-Probe1";
    let annuaireJoignable = false;

    beforeAll(async () => {
      const r = await runCli(["security:user:list", "--json"], CLI_TIMEOUT_MS);
      annuaireJoignable = r.code === 0;
    });

    afterAll(async () => {
      if (!annuaireJoignable) return;
      await runCli(["security:user:delete", LOGIN, "--yes"], CLI_TIMEOUT_MS);
    });

    beforeEach((ctx) => {
      if (!annuaireJoignable) ctx.skip();
    });

    it("add → password → delete : le cycle complet sort en 0", async () => {
      const ajout = await runCli(
        ["security:user:add", LOGIN, "--password", PASSWORD_INITIAL],
        CLI_TIMEOUT_MS,
      );
      assert.strictEqual(
        ajout.code,
        0,
        `création du compte jetable\nstdout: ${ajout.stdout}\nstderr: ${ajout.stderr}`,
      );
      assert.match(
        ajout.stdout,
        new RegExp(LOGIN),
        "la création nomme le compte",
      );

      // Le compte existe VRAIMENT dans l'annuaire — un exit 0 ne le prouve pas.
      const liste = await runCli(
        ["security:user:list", "--json"],
        CLI_TIMEOUT_MS,
      );
      assert.strictEqual(liste.code, 0, `liste des comptes\n${liste.stderr}`);
      assert.ok(
        liste.stdout.includes(LOGIN),
        `le compte créé doit figurer dans la liste\n${liste.stdout.slice(0, 600)}`,
      );

      const motDePasse = await runCli(
        ["security:user:password", LOGIN, "--password", PASSWORD_NOUVEAU],
        CLI_TIMEOUT_MS,
      );
      assert.strictEqual(
        motDePasse.code,
        0,
        `changement du mot de passe\nstdout: ${motDePasse.stdout}\nstderr: ${motDePasse.stderr}`,
      );
      // La révocation n'est pas une option : elle doit être DITE à l'exploitant,
      // sinon il croit ses sessions intactes.
      assert.match(
        motDePasse.stdout,
        /révoqu/i,
        `le changement doit annoncer la révocation des sessions et jetons\n${motDePasse.stdout}`,
      );

      const suppression = await runCli(
        ["security:user:delete", LOGIN, "--yes"],
        CLI_TIMEOUT_MS,
      );
      assert.strictEqual(
        suppression.code,
        0,
        `suppression du compte jetable\nstdout: ${suppression.stdout}\nstderr: ${suppression.stderr}`,
      );
    });

    // #538 lot 2b-1 : sans terminal, la porte `ask()` REFUSE au lieu d'attendre
    // une frappe que personne ne donnera — et nomme le drapeau qui répond.
    it("sans terminal ni --password : refus qui nomme --password, aucun compte", async () => {
      const r = await runCli(
        ["security:user:add", `${LOGIN}-sans-tty`],
        CLI_TIMEOUT_MS,
      );
      assert.strictEqual(
        r.code,
        1,
        `un refus, pas une annulation (130) ni un succès\nstdout: ${r.stdout}\nstderr: ${r.stderr}`,
      );
      assert.match(
        `${r.stdout}${r.stderr}`,
        /--password <valeur>/,
        `le refus nomme le drapeau à passer\n${r.stderr}`,
      );
      const liste = await runCli(
        ["security:user:list", "--json"],
        CLI_TIMEOUT_MS,
      );
      assert.ok(
        !liste.stdout.includes(`${LOGIN}-sans-tty`),
        "un compte refusé ne doit pas figurer dans l'annuaire",
      );
    });

    it("compte inconnu → exit non nul, et la sortie d'erreur NOMME le compte et le geste", async () => {
      const r = await runCli(
        [
          "security:user:password",
          "nf-compte-qui-nexiste-pas",
          "--password",
          PASSWORD_NOUVEAU,
        ],
        CLI_TIMEOUT_MS,
      );
      assert.notStrictEqual(
        r.code,
        0,
        `un compte inconnu doit sortir en code non nul\nstdout: ${r.stdout}`,
      );
      assert.match(
        r.stderr,
        /nf-compte-qui-nexiste-pas/,
        `l'erreur doit nommer le compte cherché\n${r.stderr}`,
      );
      assert.match(
        r.stderr,
        /security:user:list/,
        `l'erreur doit donner le geste qui liste les comptes\n${r.stderr}`,
      );
    });

    // ─── La politique de mot de passe, éprouvée par les DEUX portes (#360) ────
    // Le mécanisme existait entièrement — contrat, erreur, appel sur les deux
    // chemins d'écriture — et personne ne posait d'implémentation : le champ
    // valait `null`, donc `--password abc` sortait en 0. Un test unitaire ne
    // l'aurait pas vu : ce qui manquait était le CÂBLAGE, et il ne se constate
    // qu'au spawn du binaire réel.
    it("un mot de passe trop court est REFUSÉ à la création, en nommant la règle", async () => {
      const r = await runCli(
        ["security:user:add", `${LOGIN}-faible`, "--password", "abc"],
        CLI_TIMEOUT_MS,
      );
      assert.notStrictEqual(
        r.code,
        0,
        `un mot de passe de 3 caractères doit sortir en code non nul\nstdout: ${r.stdout}`,
      );
      assert.match(
        `${r.stdout}${r.stderr}`,
        /trop court/i,
        `le refus doit NOMMER la règle enfreinte, pas dire « refusé »\n${r.stderr}`,
      );
      // Et le compte ne doit pas exister : un refus qui crée quand même serait
      // le pire des deux mondes.
      const liste = await runCli(
        ["security:user:list", "--json"],
        CLI_TIMEOUT_MS,
      );
      assert.ok(
        !liste.stdout.includes(`${LOGIN}-faible`),
        `un compte refusé ne doit pas figurer dans l'annuaire`,
      );
    });

    it("un mot de passe COURANT est refusé au changement (la liste embarquée mord)", async () => {
      // `basketball` fait 10 caractères, ne répète aucun motif et ne contient
      // aucune suite de touches : seule la liste des mots de passe les plus
      // courants peut l'attraper. Le cas est donc discriminant — il passe au
      // vert uniquement si la liste est réellement consultée.
      const ajout = await runCli(
        ["security:user:add", LOGIN, "--password", PASSWORD_INITIAL],
        CLI_TIMEOUT_MS,
      );
      assert.strictEqual(ajout.code, 0, `décor : création\n${ajout.stderr}`);
      const r = await runCli(
        ["security:user:password", LOGIN, "--password", "basketball"],
        CLI_TIMEOUT_MS,
      );
      assert.notStrictEqual(
        r.code,
        0,
        `un mot de passe du top-10k doit sortir en code non nul\nstdout: ${r.stdout}`,
      );
      assert.match(
        `${r.stdout}${r.stderr}`,
        /les plus courants/i,
        `le refus doit nommer la liste\n${r.stderr}`,
      );
    });
  },
);

// Skip hors NF_RUN_CLI_BOOT ou sans dist (conditions sync). « Serveur déjà up » est
// une condition ASYNC → vérifiée par beforeEach via ctx.skip().
describe.skipIf(!RUN_BOOT || !fs.existsSync(DIST))(
  "CLI integration — boot réel (NF_RUN_CLI_BOOT=1)",
  () => {
    vi.setConfig({
      testTimeout: BOOT_TEST_TIMEOUT_MS,
      hookTimeout: BOOT_TEST_TIMEOUT_MS,
    });
    beforeEach(skipIfDevServerUp);

    // ─── Anti-dérive : la liste des noms d'entités réservés dit-elle encore vrai ? ──
    // `create entity` refuse les noms que les modules du framework occupent, sur la
    // foi d'une table écrite à la main (`scaffold/reservedEntities.ts`). Une table
    // écrite à la main se périme : un module qui ajoute une entité rouvrirait la
    // panne qu'elle ferme. Ce dépôt EST une application chargeant user/http/security/
    // framework — on lui DEMANDE ses entités plutôt que de les déduire.
    it("reservedEntities couvre ce que `inspect entities` rapporte VRAIMENT", async () => {
      const r = await runCli(["inspect", "entities", "--json"], CLI_TIMEOUT_MS);
      assert.strictEqual(
        r.code,
        0,
        `inspect entities doit sortir 0\n${r.stderr}`,
      );
      const parsed = JSON.parse(r.stdout) as
        | { entities?: { name: string; module: string }[] }
        | { name: string; module: string }[];
      const live = Array.isArray(parsed) ? parsed : (parsed.entities ?? []);
      assert.ok(live.length > 0, "l'app dev doit déclarer des entités");
      const missing = live.filter((e) => findReservedEntity(e.name) === null);
      assert.deepStrictEqual(
        missing.map((e) => `${e.name} (${e.module})`),
        [],
        "entités du framework absentes de RESERVED_ENTITY_NAMES — " +
          "`create entity <ce nom>` casserait le boot de l'app générée",
      );
    });

    it("commande inconnue (typo) → exit 64 (EX_USAGE) et AUCUN serveur démarré", async () => {
      const r = await runCli(["foobar:nope"], CLI_TIMEOUT_MS);
      // dispatchModuleCommand → terminate(SysExit.USAGE) : code SÉMANTIQUE lisible
      // par un orchestrateur (usage ≠ crash logiciel), pas juste « ≠ 0 ».
      assert.strictEqual(
        r.code,
        64,
        `une typo doit sortir EX_USAGE (64), reçu ${r.code}\n${r.stderr}`,
      );
      assert.ok(
        !READY_RE.test(r.stdout + r.stderr),
        `une typo ne doit JAMAIS démarrer un serveur (fallback serveur legacy)\n${r.stdout}`,
      );
    });

    // ─── #480 — un refus d'usage écrit l'extrait de doc de la commande ────────
    // Option inconnue, argument manquant, argument en trop : sur une commande
    // INTÉGRÉE comme sur une commande de MODULE (dispatch différé), Commander
    // écrit l'erreur, l'extrait suit (usage · options · exemple · détail), et le
    // code est 64. Avant : un argument en trop sur une intégrée sortait en 1
    // avec une pile, et sur une commande de module affichait « command not
    // found » — qui envoyait chercher une faute dans un nom pourtant juste.
    for (const [famille, argv, commande, erreur] of [
      ["intégrée", ["build", "--nope"], "build", "unknown option"],
      ["intégrée", ["build", "extra"], "build", "too many arguments"],
      [
        "module",
        ["security:user:list", "--nope"],
        "security:user:list",
        "unknown option",
      ],
      [
        "module",
        ["proxy:generate"],
        "proxy:generate",
        "missing required argument",
      ],
      [
        "module",
        ["http:network", "a", "b"],
        "http:network",
        "too many arguments",
      ],
    ] as const) {
      it(`commande ${famille} « ${argv.join(" ")} » → 64, l'erreur PUIS l'extrait de doc`, async () => {
        const r = await runCli([...argv], CLI_TIMEOUT_MS);
        assert.strictEqual(r.code, 64, `reçu ${r.code}\n${r.stderr}`);
        assert.ok(r.stderr.includes(erreur), r.stderr);
        assert.ok(
          r.stderr.includes(`usage   : nodefony ${commande}`),
          r.stderr,
        );
        assert.ok(
          r.stderr.includes(`exemple : nodefony ${commande}`),
          r.stderr,
        );
        assert.ok(
          r.stderr.includes(`détail  : nodefony ${commande} --help`),
          r.stderr,
        );
        assert.ok(!r.stderr.includes("command not found"), r.stderr);
        assert.ok(!READY_RE.test(r.stdout + r.stderr), r.stdout);
      });
    }

    // ─── `doctor --live` sur une app qui NE DÉMARRE PAS ───────────────────────
    // La BRIQUE (`runDoctorWithoutLive`) est éprouvée à part ; ici la CHAÎNE —
    // le binaire réel, un boot qui meurt pour de bon, et ce que l'utilisateur
    // reçoit. C'est le cas POUR lequel `doctor` existe : tant qu'il n'était pas
    // rattrapé, `--live` rendait 61 lignes de pile et aucun rapport, soit moins
    // que `doctor` nu.
    it("⭐ boot MORT → le rapport statique est rendu quand même, étage 2 expliqué", async () => {
      const r = await runCli(["doctor", "--live"], CLI_TIMEOUT_MS, {
        // 🔴 Décor DÉTERMINISTE et SANS RÉSEAU : un scheme d'URL non supporté
        // est refusé fail-loud à la résolution de l'infra (`config/infra.ts`),
        // pendant le chargement du manifeste — donc bien avant l'étage 2.
        //
        // L'ancien décor (hôte `.invalid`) ne tue PLUS le boot : `doctor` ne
        // déclare pas `externalServices`, il ne compose donc pas le numéro de
        // la base et une adresse injoignable ne l'arrête plus. Le banc serait
        // resté vert en apparence tout en ayant cessé de mesurer un boot mort.
        NF_DATABASE_URL: "oracle://app:x@db:1521/app",
        NF_NO_COLOR: "1",
      });
      assert.ok(
        r.stdout.includes("ÉTAT"),
        `le rapport doit être rendu malgré le boot mort\n${r.stdout.slice(0, 600)}\n--- stderr ---\n${r.stderr.slice(0, 600)}`,
      );
      assert.ok(
        r.stdout.includes("n'a pas démarré"),
        `l'étage 2 doit DIRE pourquoi il n'a pas pu répondre\n${r.stdout.slice(-1500)}`,
      );
      assert.ok(
        !READY_RE.test(r.stdout + r.stderr),
        "un diagnostic ne monte aucun serveur",
      );
      // La CAUSE doit être nommée, pas seulement l'échec constaté : sans cette
      // assertion, le banc se contentait d'un rapport qui dit « ça n'a pas
      // démarré » sans jamais dire pourquoi — et c'est précisément ce que
      // l'utilisateur vient chercher dans un diagnostic.
      assert.match(
        r.stdout + r.stderr,
        /oracle/,
        `le rapport doit NOMMER la cause du boot mort\n${r.stdout.slice(-800)}`,
      );
    });

    // ─── Happy-path d'une commande de MODULE (dispatch différé) ────────────────
    // La typo ci-dessus couvre le chemin d'ERREUR du dispatch différé ; ici le chemin
    // NOMINAL : la commande `http:network` (posée par @nodefony/http à onPreRegister,
    // kernelEvent onRegister) doit s'exécuter au point d'arrêt déclaré, produire sa
    // sortie, ne monter AUCUN serveur et ne construire qu'UN SEUL Kernel (console).
    it("http:network -j (commande de module) → exit 0, JSON, 0 serveur, 1 Kernel", async () => {
      const traceFile = path.join(
        os.tmpdir(),
        `nodefony-kernel-trace-modcmd-${process.pid}-${Date.now()}.log`,
      );
      try {
        const r = await runCli(["http:network", "-j"], CLI_TIMEOUT_MS, {
          NF_KERNEL_TRACE_FILE: traceFile,
        });
        assert.strictEqual(
          r.code,
          0,
          `http:network doit sortir 0\n${r.stderr}`,
        );
        assert.ok(
          r.stdout.includes('"address"'),
          `sortie JSON des interfaces réseau attendue\n${r.stdout.slice(-1500)}`,
        );
        assert.ok(
          !READY_RE.test(r.stdout + r.stderr),
          `une commande console ne doit JAMAIS démarrer un serveur\n${r.stdout.slice(-1500)}`,
        );
        assert.strictEqual(
          countKernelBoots(traceFile),
          1,
          "une commande de module doit booter UN SEUL Kernel (console)",
        );
      } finally {
        fs.rmSync(traceFile, { force: true });
      }
    });

    // ─── Lancement DÉTACHÉ (volet F — l'expérience start.sh absorbée) ───────────
    // `development --detach` : fast-path standalone (0 boot dans le process appelant),
    // spawn détaché + readiness ports + exit 0. Cleanup par `nodefony stop` (natif).
    it("development --detach → readiness, exit 0, puis stop propre", async () => {
      const r = await runCli(
        ["development", "--detach", "--wait", "150"],
        170000,
      );
      try {
        assert.strictEqual(
          r.code,
          0,
          `--detach doit sortir 0 à la readiness\n${r.stdout}\n${r.stderr}`,
        );
        assert.ok(
          r.stdout.includes("READY — ports en écoute"),
          `le rapport doit annoncer la readiness\n${r.stdout}`,
        );
        assert.ok(
          /UP — PID=\d+/.test(r.stdout),
          `le rapport doit donner le PID du runtime détaché\n${r.stdout}`,
        );
        // Le runtime détaché écoute réellement (indépendant du process CLI, sorti).
        assert.strictEqual(await isPortOpen(HTTP_PORT), true);
        // Le boot dev a écrit le manifest de complétion — commandes de MODULE
        // incluses (la donnée du TAB reste fraîche sans regénérer le script).
        const manifest = JSON.parse(
          fs.readFileSync(
            path.join(
              REPO_ROOT,
              "node_modules",
              ".cache",
              "nodefony",
              "cli-manifest.json",
            ),
            "utf8",
          ),
        ) as { commands: { name: string }[] };
        assert.ok(
          manifest.commands.some((c) => c.name === "http:network"),
          "le manifest de complétion doit contenir les commandes de module",
        );
      } finally {
        const stop = await runCli(["stop"], CLI_TIMEOUT_MS);
        assert.strictEqual(stop.code, 0, `stop doit nettoyer\n${stop.stderr}`);
      }
      // Ports libérés après stop — aucun zombie.
      assert.strictEqual(await isPortOpen(HTTP_PORT), false);
    }, 210000);

    // ─── Cycle dev COMPLET : démarrer → recharger → arrêter ─────────────────────
    // Le mode dev n'était éprouvé sur AUCUNE plateforme autre que par lecture de
    // code : le job d'intégration est ubuntu-only et démarre en `production`. Ce
    // test est en Node pur (aucun shell), donc il s'exécute là où le reste du
    // filet CLI s'exécute — Windows compris, qui est précisément l'endroit où
    // rien ne prouvait que le superviseur sait relancer son enfant.
    it("development --detach → le superviseur RECHARGE sur modification, puis stop propre", async () => {
      const r = await runCli(
        ["development", "--detach", "--wait", "150"],
        170000,
      );
      try {
        assert.strictEqual(
          r.code,
          0,
          `--detach doit sortir 0 à la readiness\n${r.stdout}\n${r.stderr}`,
        );
        const before = readRuntimeState(REPO_ROOT);
        assert.ok(before, "le runtime détaché doit publier son fichier d'état");
        const pidBefore = before.pid;
        assert.strictEqual(await isPortOpen(HTTP_PORT), true);

        // Touche un fichier SURVEILLÉ sans écrire dedans : `utimesSync` ne change que
        // les dates, donc l'arbre git reste identique — alors que le watch, lui, voit
        // bien un changement. Modifier le contenu pour déclencher un watcher est un
        // piège : le test laisserait un diff derrière lui s'il échoue avant sa
        // restauration.
        const watched = path.join(
          REPO_ROOT,
          "src",
          "modules",
          "test",
          "index.ts",
        );
        assert.ok(
          fs.existsSync(watched),
          `fichier surveillé absent : ${watched}`,
        );
        const now = new Date();
        fs.utimesSync(watched, now, now);

        // Rechargement = anti-rebond + rebuild ciblé + arrêt du groupe + respawn.
        // Le capteur est le PID publié dans le fichier d'état : c'est le canal que
        // le serveur alimente lui-même, pas une heuristique de log.
        const pidAfter = await waitForRuntimePidChange(pidBefore, 180000);
        if (pidAfter === pidBefore) {
          // Échec MUET jusqu'ici : le PID inchangé ne distingue pas « le watcher
          // n'a rien vu » de « le rebuild a échoué » ni de « l'arrêt du groupe
          // n'a pas rendu la main ». Le journal du runtime tranche, et c'est la
          // seule pièce qui survit à un runner distant.
          assert.fail(
            `le superviseur doit relancer son enfant après modification d'une source ` +
              `(pid inchangé : ${pidBefore})${tailDetachedLog()}`,
          );
        }
        // Un rechargement qui ne réécoute pas est un rechargement raté.
        assert.strictEqual(
          await isPortOpen(HTTP_PORT),
          true,
          "le serveur doit réécouter après rechargement",
        );
      } finally {
        const stop = await runCli(["stop"], CLI_TIMEOUT_MS);
        assert.strictEqual(stop.code, 0, `stop doit nettoyer\n${stop.stderr}`);
      }
      assert.strictEqual(await isPortOpen(HTTP_PORT), false);
    }, 400000);

    // ─── Développement SANS superviseur (`--no-watch`) ──────────────────────────
    // La sortie explicite du rechargement automatique. Une suite d'intégration en a
    // besoin : un rebuild déclenché au milieu d'un run coupe les connexions sous les
    // tests, et le diagnostic qui suit accuse le code plutôt que le décor.
    // La preuve porte sur le PIDFILE du superviseur, pas sur une liste de process :
    // l'observation externe n'existe pas partout (Windows, images minces), le fichier
    // si — c'est le seul capteur qui vaut sur les trois plateformes.
    it("development --no-watch → serveur en écoute et AUCUN superviseur", async () => {
      const r = await runCli(
        ["development", "--no-watch", "--detach", "--wait", "150"],
        170000,
      );
      try {
        assert.strictEqual(
          r.code,
          0,
          `--no-watch doit sortir 0 à la readiness\n${r.stdout}\n${r.stderr}`,
        );
        assert.strictEqual(
          await isPortOpen(HTTP_PORT),
          true,
          "le serveur de développement doit écouter, superviseur ou non",
        );
        const supervisor = readSupervisorPid(REPO_ROOT);
        assert.ok(
          supervisor === null || !isPidAlive(supervisor),
          `aucun superviseur ne doit tourner avec --no-watch (pid ${supervisor})`,
        );
      } finally {
        const stop = await runCli(["stop"], CLI_TIMEOUT_MS);
        assert.strictEqual(stop.code, 0, `stop doit nettoyer\n${stop.stderr}`);
      }
      assert.strictEqual(await isPortOpen(HTTP_PORT), false);
    }, 210000);

    // ─── PRODUCTION sur un port NON conventionnel ───────────────────────────────
    // Le chemin réel du déploiement : l'app déclare son port (`NF_PORT`, ou `PORT`
    // en PaaS Cloud Run/Heroku). Elle écoute donc AILLEURS que la convention
    // `[5151, 5152]` que sonde le parent — en `portPolicy: "strict"` compris.
    //
    // Sans le state file publié EN PRODUCTION, `--wait` sondait la convention, ne
    // voyait rien, épuisait son plafond, puis group-killait un serveur qui écoutait
    // parfaitement (faux négatif). Ce test verrouille le chemin de bout en bout :
    // readiness → ports publiés → `status` → `stop`. Le test de `detachedStart` ne
    // couvre que le parent (child factice) : la publication, elle, vit dans le vrai
    // HttpKernel — une capacité prouvée sur un chemin n'existe pas sur le voisin.
    it("production --detach --wait sur un port déclaré (NF_PORT) → readiness sur le port RÉEL", async () => {
      const port = 5361; // hors convention [5151, 5152]
      const portHttps = 5362;
      const stateFile = path.join(
        REPO_ROOT,
        "node_modules",
        ".cache",
        "nodefony",
        "runtime.json",
      );
      const r = await runCli(
        ["production", "--detach", "--wait", "150"],
        170000,
        { NF_PORT: String(port), NF_PORT_HTTPS: String(portHttps) },
      );
      try {
        assert.strictEqual(
          r.code,
          0,
          `--wait doit sortir 0 : le serveur écoute sur ${port}, pas sur la convention\n${r.stdout}\n${r.stderr}`,
        );
        // Il écoute VRAIMENT sur le port déclaré, et rien sur la convention.
        assert.strictEqual(await isPortOpen(port), true);
        assert.strictEqual(await isPortOpen(HTTP_PORT), false);
        // Le serveur a PUBLIÉ sa topologie (le canal qui rend `status`/`stop`/
        // readiness lucides) — en production aussi, pas seulement en dev.
        const state = JSON.parse(fs.readFileSync(stateFile, "utf8")) as {
          pid: number;
          ports: number[];
        };
        assert.ok(
          state.ports.includes(port),
          `le state file doit porter le port réel — vu: ${JSON.stringify(state.ports)}`,
        );
        // `status` lit le state file → il rapporte le port réel, pas 5151.
        const st = await runCli(["status"], CLI_TIMEOUT_MS);
        assert.strictEqual(st.code, 0);
        assert.ok(
          st.stdout.includes(String(port)),
          `status doit rapporter le port réel ${port}\n${st.stdout}`,
        );
      } finally {
        const stop = await runCli(["stop"], CLI_TIMEOUT_MS);
        assert.strictEqual(stop.code, 0, `stop doit nettoyer\n${stop.stderr}`);
      }
      assert.strictEqual(await isPortOpen(port), false);
    }, 210000);

    // ─── Un mot de passe en clair est refusé par la production RÉELLE ──────────
    //
    // Les bancs unitaires simulent la production par un faux kernel. Celui-ci
    // démarre la vraie : configuration de production, modules de production,
    // firewall bâti au boot — c'est le seul endroit où l'on voit que la politique
    // `credentialTransport` est POSÉE sans aucune config, et que les quatre
    // routes la consultent. Le refus doit précéder la vérification : un compte
    // inexistant suffit, il ne doit jamais être cherché.
    it("production : un mot de passe reçu en HTTP est refusé (403), en HTTPS il est jugé (401)", async () => {
      const port = 5363;
      const portHttps = 5364;
      const base = "/nodefony/security/api";
      const credentials = { username: "absent-du-banc", password: "x" };
      const post = (
        url: string,
        body: unknown,
        headers: Record<string, string> = {},
      ): Promise<{ status: number; body: string }> =>
        new Promise((resolve, reject) => {
          const target = new URL(url);
          const lib = target.protocol === "https:" ? https : http;
          const payload = JSON.stringify(body);
          const req = lib.request(
            target,
            {
              method: "POST",
              // Certificat de développement auto-signé : seul le TRANSPORT est
              // éprouvé ici, pas la chaîne de confiance.
              rejectUnauthorized: false,
              headers: {
                "content-type": "application/json",
                "content-length": Buffer.byteLength(payload),
                ...headers,
              },
            },
            (res) => {
              let data = "";
              res.setEncoding("utf8");
              res.on("data", (chunk: string) => (data += chunk));
              res.on("end", () =>
                resolve({ status: res.statusCode ?? 0, body: data }),
              );
            },
          );
          req.on("error", reject);
          req.end(payload);
        });
      const r = await runCli(
        ["production", "--detach", "--wait", "150"],
        170000,
        { NF_PORT: String(port), NF_PORT_HTTPS: String(portHttps) },
      );
      try {
        assert.strictEqual(
          r.code,
          0,
          `production doit démarrer\n${r.stdout}\n${r.stderr}`,
        );
        const plain = `http://127.0.0.1:${port}${base}`;
        const tls = `https://127.0.0.1:${portHttps}${base}`;
        const insecure = "Credentials must be sent over HTTPS";

        const login = await post(`${plain}/auth/login`, credentials);
        assert.strictEqual(login.status, 403, login.body);
        assert.deepStrictEqual(JSON.parse(login.body), { error: insecure });

        // Un `X-Forwarded-Proto` posé par le CLIENT ne vaut rien sans
        // `trustProxy` : sinon n'importe qui ferait passer son clair pour du TLS.
        const forged = await post(`${plain}/auth/login`, credentials, {
          "x-forwarded-proto": "https",
        });
        assert.strictEqual(forged.status, 403, forged.body);

        const totp = await post(`${plain}/auth/login/totp`, { code: "123456" });
        assert.strictEqual(totp.status, 403, totp.body);

        const token = await post(`${plain}/token`, credentials);
        assert.strictEqual(token.status, 403, token.body);
        assert.strictEqual(
          (JSON.parse(token.body) as { error_description?: string })
            .error_description,
          insecure,
        );

        // Témoin : sur TLS, la même requête est JUGÉE — refus d'identifiants,
        // pas refus de canal. Sans lui, un 403 partout passerait pour un succès.
        const judged = await post(`${tls}/auth/login`, credentials);
        assert.strictEqual(judged.status, 401, judged.body);
      } finally {
        const stop = await runCli(["stop"], CLI_TIMEOUT_MS);
        assert.strictEqual(stop.code, 0, `stop doit nettoyer\n${stop.stderr}`);
      }
    }, 210000);

    // ─── L'interface pré-bâtie part figée par la production RÉELLE (#895) ──
    //
    // Les bancs du service statique tournent sur un dossier jetable. Celui-ci
    // démarre la vraie production : le Studio y est servi par `PrebuiltUi`
    // depuis son build de PUBLICATION (`dist/frontend`), celui que reçoit un
    // utilisateur npm — c'est la seule preuve que ce build porte la liste des
    // empreintes ET que le montage de production la lit.
    it("production : l'interface pré-bâtie du Studio part figée un an, sa page non (#895)", async () => {
      const port = 5365;
      const portHttps = 5366;
      const uiDir = path.join(
        REPO_ROOT,
        "src",
        "packages",
        "@nodefony",
        "studio",
        "dist",
        "frontend",
      );
      const list: unknown = JSON.parse(
        fs.readFileSync(
          path.join(uiDir, ".vite", "nodefony-immutable.json"),
          "utf8",
        ),
      );
      const first: unknown =
        typeof list === "object" &&
        list !== null &&
        "files" in list &&
        Array.isArray(list.files)
          ? list.files[0]
          : undefined;
      assert.ok(
        typeof first === "string",
        "le build de publication du Studio doit lister ses fichiers empreints",
      );
      const asset = first;
      const get = (
        url: string,
      ): Promise<{ status: number; headers: http.IncomingHttpHeaders }> =>
        new Promise((resolve, reject) => {
          http
            .get(url, (res) => {
              res.resume();
              res.on("end", () =>
                resolve({ status: res.statusCode ?? 0, headers: res.headers }),
              );
            })
            .on("error", reject);
        });
      const r = await runCli(
        ["production", "--detach", "--wait", "150"],
        170000,
        { NF_PORT: String(port), NF_PORT_HTTPS: String(portHttps) },
      );
      try {
        assert.strictEqual(
          r.code,
          0,
          `production doit démarrer\n${r.stdout}\n${r.stderr}`,
        );
        const base = `http://127.0.0.1:${port}/_assets/studio/`;
        const fingerprinted = await get(`${base}${asset}`);
        assert.strictEqual(fingerprinted.status, 200, asset);
        assert.strictEqual(
          fingerprinted.headers["cache-control"],
          "public, max-age=31536000, immutable",
        );
        // Témoin : la page d'entrée n'a pas d'empreinte — figée, elle
        // servirait l'ancienne interface après chaque montée de version.
        const page = await get(`${base}index.html`);
        assert.strictEqual(page.status, 200);
        assert.ok(
          !String(page.headers["cache-control"]).includes("immutable"),
          `index.html ne doit pas être figé : ${page.headers["cache-control"]}`,
        );
      } finally {
        const stop = await runCli(["stop"], CLI_TIMEOUT_MS);
        assert.strictEqual(stop.code, 0, `stop doit nettoyer\n${stop.stderr}`);
      }
    }, 210000);

    // ─── Le port a glissé : l'application le DIT, personne n'a à le deviner ─────
    //
    // Cinq minutes perdues sur une session réelle, une inspection de base de
    // données et une conclusion en cours d'écriture selon laquelle
    // l'authentification du framework était cassée : elle ne l'était pas. Les
    // ports étaient pris, le serveur avait glissé sans le dire, et c'est
    // l'application VOISINE qui répondait — même sonde de vie, même racine, et
    // le refus des comptes qu'elle ne connaît pas.
    //
    // Le décor reproduit exactement cela : le port demandé est TENU avant le
    // lancement. Ce cas passe par le vrai serveur (publication de l'adresse) ET
    // par le vrai superviseur (annonce) — les tests unitaires n'éprouvent que
    // les fonctions, et une capacité prouvée sur un chemin n'existe pas sur le
    // voisin.
    it("development : port occupé → le journal NOMME l'adresse servie et le décalage", async () => {
      const wanted = 5371; // hors convention [5151, 5152]
      const log = path.join(os.tmpdir(), `nf-shift-${process.pid}.log`);
      const stateFile = path.join(
        REPO_ROOT,
        "node_modules",
        ".cache",
        "nodefony",
        "runtime.json",
      );
      // L'occupant : un socket ordinaire, tenu pendant tout le démarrage. Ses
      // connexions entrantes sont RETENUES — la sonde de conflit du serveur en
      // ouvre une, et sans elles sous la main `close()` ne rendrait jamais.
      const squatteur = createServer();
      const liens = new Set<import("node:net").Socket>();
      squatteur.on("connection", (s) => {
        liens.add(s);
        s.on("close", () => liens.delete(s));
      });
      await new Promise<void>((resolve) =>
        squatteur.listen(wanted, "127.0.0.1", resolve),
      );
      try {
        const r = await runCli(
          ["development", "--detach", "--wait", "90", "--log", log],
          120000,
          { NF_PORT: String(wanted), NF_PORT_HTTPS: String(wanted + 10) },
        );
        assert.strictEqual(
          r.code,
          0,
          `le serveur doit démarrer AILLEURS, pas échouer
${r.stdout}
${r.stderr}`,
        );
        // 1. Le serveur a publié l'ADRESSE, pas seulement le port : un port seul
        //    ne dit pas son protocole, et personne ne peut le déduire.
        const state = JSON.parse(fs.readFileSync(stateFile, "utf8")) as {
          ports: number[];
          desiredPorts?: number[];
          urls?: string[];
        };
        assert.ok(
          !state.ports.includes(wanted),
          `le port ${wanted} est tenu : l'app doit servir ailleurs — vu ${JSON.stringify(state.ports)}`,
        );
        assert.ok(
          state.urls?.some((u) => u.startsWith("http://")),
          `l'adresse servie doit être publiée — vu ${JSON.stringify(state.urls)}`,
        );
        assert.ok(
          state.desiredPorts?.includes(wanted),
          `le port VOULU doit rester lisible — vu ${JSON.stringify(state.desiredPorts)}`,
        );
        // 2. Le superviseur l'a ANNONCÉ dans son journal — c'est tout l'objet :
        //    ce que l'on ne dit pas, on le cherche.
        //    L'annonce SUIT le verdict de boot du superviseur (re-sondes de
        //    `livez`, `DevSupervisor`), alors que `--wait` rend la main dès que
        //    l'état publié et `livez` répondent : lue une seule fois, elle
        //    manquait parfois au journal (vécu en CI). On l'attend, borné.
        let journal = fs.readFileSync(log, "utf8");
        for (
          const until = Date.now() + 15000;
          !journal.includes("PORTS DÉCALÉS") && Date.now() < until;
          journal = fs.readFileSync(log, "utf8")
        ) {
          await new Promise((resolve) => setTimeout(resolve, 200));
        }
        const queue = journal.replace(/\x1b\[[0-9;]*m/g, "").slice(-4000);
        assert.match(
          journal,
          /PORTS DÉCALÉS/,
          `décalage non annoncé :\n${queue}`,
        );
        assert.ok(
          journal.includes(String(state.ports[0])),
          `l'adresse réellement servie doit figurer dans l'annonce :\n${queue}`,
        );
        // Et JAMAIS le port ESPÉRÉ présenté comme celui qui sert : c'est le
        // mensonge exact que ce ticket ferme.
        assert.ok(
          !new RegExp(`serveur prêt[^\n]*${wanted}`).test(queue),
          `l'annonce de démarrage cite le port DEMANDÉ :\n${queue}`,
        );
        // 3. Et `status` le porte aussi, pour qui arrive après le démarrage.
        const st = await runCli(["status"], CLI_TIMEOUT_MS);
        assert.strictEqual(st.code, 0, "notre serveur tourne → code 0");
        assert.match(st.stdout, /DÉCALÉS/);
      } finally {
        await runCli(["stop"], CLI_TIMEOUT_MS);
        // ⚠️ Ne PAS attendre le `close` : la sonde de conflit du serveur a ouvert
        // une connexion vers ce socket, et `close()` ne rend la main qu'une fois
        // toutes les connexions terminées. Le banc restait bloqué là, APRÈS avoir
        // fait son travail — et mourait sur son propre délai, en emportant le
        // verdict qu'il venait d'établir.
        for (const lien of liens) lien.destroy();
        squatteur.close();
        fs.rmSync(log, { force: true });
      }
    }, 210000);

    // ─── Point d'arrêt onReady SANS serveur ─────────────────────────────────────
    // `proxy:generate` déclare `kernelEvent: "onReady"` : la phase la plus profonde
    // AVANT initServers. Preuve que le boot s'arrête bien à la phase déclarée : la
    // conf est générée (introspection des serveurs) mais AUCUNE socket n'écoute.
    it("proxy:generate nginx (kernelEvent onReady) → conf générée, 0 serveur", async () => {
      const r = await runCli(["proxy:generate", "nginx"], CLI_TIMEOUT_MS);
      assert.strictEqual(
        r.code,
        0,
        `proxy:generate doit sortir 0\n${r.stderr}`,
      );
      assert.ok(
        r.stdout.includes("upstream nodefony"),
        `la conf nginx doit être générée sur stdout\n${r.stdout.slice(-1500)}`,
      );
      // Les bundles front entrent dans la conf, avec la liste de leurs
      // fichiers empreints (#895) — la commande s'arrête avant le démarrage
      // des serveurs, elle les lit donc dans la DÉCLARATION des entrées.
      assert.ok(
        r.stdout.includes("location /_assets/studio/ {"),
        `le bundle du Studio doit être servi par le proxy\n${r.stdout.slice(0, 1500)}`,
      );
      assert.ok(
        r.stdout.includes("map $uri $nf_static_cache_control {"),
        `la map des fichiers empreints doit être écrite\n${r.stdout.slice(0, 1500)}`,
      );
      assert.ok(
        !SERVER_NET_RE.test(r.stdout + r.stderr),
        `kernelEvent onReady = arrêt AVANT initServers : aucun serveur réseau\n${r.stdout.slice(-1500)}`,
      );
    });

    it("production --workers 1 → UN SEUL Kernel par process", async () => {
      const { boots, out } = await spawnServerAndCountBoots([
        "production",
        "--workers",
        "1",
      ]);
      assert.strictEqual(
        boots,
        1,
        `production -w1 doit créer 1 seul Kernel, observé ${boots} (double-boot)\n${out.slice(-2000)}`,
      );
    });

    it("cluster --workers 1 → UN SEUL Kernel par process (mono)", async () => {
      const { boots, out } = await spawnServerAndCountBoots([
        "cluster",
        "--workers",
        "1",
      ]);
      assert.strictEqual(
        boots,
        1,
        `cluster -w1 doit créer 1 seul Kernel, observé ${boots} (double-boot)\n${out.slice(-2000)}`,
      );
    });

    // ─── Intégrité du chargement des modules (anti fail-soft silencieux) ───────
    // Mon filet initial ne vérifiait QUE « Server Listen » → un module en fail-soft
    // (Cannot find package) cassait la chaîne sans rien faire échouer (serveur up mais
    // module absent → routes 404). Ce test attrape ce cas : modules chargés + route servie.
    it("production -w1 → intégrité des modules (0 fail-soft, pipeline HTTP servi)", async () => {
      const child = spawn(
        process.execPath,
        [BIN, "production", "--workers", "1"],
        {
          cwd: REPO_ROOT,
          env: { ...process.env },
        },
      );
      let out = "";
      try {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(
            () => reject(new Error(`readiness timeout:\n${out.slice(-1500)}`)),
            READY_TIMEOUT_MS,
          );
          const onData = (d: Buffer) => {
            out += d.toString();
            if (SERVER_NET_RE.test(out)) {
              clearTimeout(timer);
              resolve();
            }
          };
          child.stdout.on("data", onData);
          child.stderr.on("data", onData);
          child.once("exit", (c, s) => {
            clearTimeout(timer);
            reject(
              new Error(
                `exited before ready (code=${c} sig=${s}):\n${out.slice(-1500)}`,
              ),
            );
          });
        });
        // 1) Aucun module en fail-soft (Cannot find package) → chaîne de modules intègre.
        assert.ok(
          !FAILSOFT_RE.test(out),
          `aucun module ne doit échouer au chargement (fail-soft)\n${out.slice(-2500)}`,
        );
        // 2) Les modules MANDATORY (présents en production) sont chargés. Le module
        //    `test` est dev-only → absent en prod ; on vérifie le socle mandatory
        //    (framework/security/studio) à la place, ce qui garde le sens du test :
        //    détecter une chaîne de modules cassée EN PRODUCTION.
        for (const m of ["framework", "security", "studio"]) {
          assert.ok(
            new RegExp(`MODULE ADD\\s*:\\s*${m}`, "i").test(out),
            `le module mandatory "${m}" doit être chargé en production\n${out.slice(-2500)}`,
          );
        }
        // 3) Preuve ultime : le pipeline HTTP RÉPOND réellement (au-delà de "Server
        //    Listen") — une requête obtient un status HTTP, pas un ECONNREFUSED.
        const status = await httpsGetStatus("/");
        assert.ok(
          status >= 200 && status < 600,
          `le serveur doit router une requête en production (status reçu ${status})`,
        );
      } finally {
        await killAndWait(child);
      }
    });

    // ─── Modes BATCH / DAEMON — les commandes de démo du module `test` ─────────
    // Le module `test` est `policy:"dev"` : seul `development` le charge, d'où
    // `NODE_ENV` imposé (vitest pose le sien). `-d` rend visibles les marqueurs, des
    // logs INFO. Ni l'une ni l'autre n'est `nodefony development` : aucun
    // superviseur, aucun Vite — la sortie arrive directe et le oneshot termine.
    it("test:batch → mode BATCH : exit 0, AUCUN serveur, terminaison propre", async () => {
      const r = await runCli(["-d", "test:batch"], CLI_TIMEOUT_MS, {
        NODE_ENV: "development",
      });
      assert.strictEqual(
        r.code,
        0,
        `batch doit terminer proprement (exit 0)\n${r.stderr}`,
      );
      const txt = r.stdout + r.stderr;
      assert.ok(
        /BATCH MODE OK/i.test(txt),
        `le job batch doit s'exécuter\n${txt.slice(-1500)}`,
      );
      assert.ok(
        !SERVER_NET_RE.test(txt),
        `un batch CONSOLE ne démarre AUCUN serveur réseau\n${txt.slice(-1500)}`,
      );
      // Le hook onKernelTerminate (cleanup, tous modes) doit fire au terminate.
      assert.ok(
        /BATCH cleanup/i.test(txt),
        "onKernelTerminate doit fire (cleanup)",
      );
    });

    // ─── Mode DAEMON (CONSOLE long-running, 0 serveur, SIGTERM → graceful) ─────
    // Joué en `development` (seul env qui charge le module `test`, `policy:"dev"`)
    // et en `-d` : le marqueur de prêt est un log INFO, masqué sans lui. La commande
    // n'est pas `nodefony development` : aucun superviseur, la sortie arrive directe.
    it("test:daemon → mode DAEMON : reste vivant sans serveur, SIGTERM = graceful", async () => {
      const child = spawn(process.execPath, [BIN, "-d", "test:daemon"], {
        cwd: REPO_ROOT,
        env: { ...process.env, NODE_ENV: "development" },
      });
      let out = "";
      try {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(
            () =>
              reject(new Error(`daemon n'a pas atteint son ready:\n${out}`)),
            READY_TIMEOUT_MS,
          );
          const onData = (d: Buffer) => {
            out += d.toString();
            if (/DAEMON MODE OK/i.test(out)) {
              clearTimeout(timer);
              resolve();
            }
          };
          child.stdout.on("data", onData);
          child.stderr.on("data", onData);
          child.once("exit", () => {
            clearTimeout(timer);
            reject(
              new Error(
                `le daemon a quitté avant son ready (devrait park)\n${out}`,
              ),
            );
          });
        });
        assert.ok(
          !SERVER_NET_RE.test(out),
          `un daemon CONSOLE ne démarre AUCUN serveur réseau\n${out.slice(-1500)}`,
        );
        // Un oneshot sort juste APRÈS son ready : on lui laisse le temps de le faire.
        await new Promise<void>((resolve) => {
          const hold = setTimeout(resolve, 2_000);
          child.once("exit", () => {
            clearTimeout(hold);
            resolve();
          });
        });
        assert.strictEqual(
          child.exitCode,
          null,
          "le daemon doit rester VIVANT (park), pas terminer seul",
        );
        // Lu APRÈS la tenue : le Kernel ne juge le démon qu'en le parquant, donc
        // après le marqueur de prêt. Un démon qui DÉCLARE son profil — même sans
        // connexion — n'est jamais repris (la base du dépôt, elle, a renoncé).
        assert.ok(
          !out.includes("tourne sans connexion"),
          `un démon qui DÉCLARE son profil n'est pas repris\n${out.slice(-1500)}`,
        );
      } finally {
        await killAndWait(child); // SIGTERM = docker stop / k8s
      }
      // Sous Windows, aucun arrêt gracieux (axiome 6) : `kill` y vaut
      // TerminateProcess, le démon meurt sans passer par onKernelTerminate.
      // Le reste du contrat (vivant, sans serveur, non repris) y est joué.
      if (process.platform === "win32") return;
      assert.ok(
        /DAEMON graceful shutdown/i.test(out),
        `SIGTERM doit déclencher le graceful shutdown (onKernelTerminate)\n${out.slice(-1500)}`,
      );
    });
  },
);

/*
 * ─── L'ÉCRAN de `nodefony development`, jugé tel qu'un humain le voit.
 *
 *   Ce que voit l'utilisateur n'est pas ce qu'écrit le processus : c'est ce
 *   qu'un TERMINAL fait de ces octets — effacements, retours chariot, barre
 *   d'état redessinée en bas. Les bancs en tube (`devTerminal.test.ts`,
 *   `terminalVerdict.test.ts`) jugent les octets ; celui-ci juge l'écran RENDU.
 *
 *   Deux pièces, aucune dépendance native :
 *   - le pseudo-terminal vient de la commande système `script` (Linux et macOS) :
 *     Node n'en a pas sans module natif, et Windows n'en a pas au sens POSIX ;
 *   - l'écran est rendu par `@xterm/headless`, le moteur de xterm.js — un
 *     émulateur écrit ici jugerait l'écran selon NOTRE lecture des séquences,
 *     c'est-à-dire le test complaisant par construction.
 *
 *   La capacité se CONSTATE (`script` présent, saveur util-linux ou BSD) ; une
 *   plateforme qui ne l'a pas l'énonce par `NF_GATES_ALLOW=pty` — l'attente
 *   vit dans `vitest.config.ts`, gardée par la preuve « sous pseudo-terminal ».
 *
 *   Pourquoi DANS ce fichier : vitest joue les fichiers en parallèle, et deux
 *   fichiers qui démarrent l'app du dépôt (mêmes ports, même `var/`) se tuent
 *   l'un l'autre — vécu en CI : le superviseur de ce banc vu par le cas
 *   `--no-watch`, et ce banc privé de serveur. Tout démarrage RÉEL de l'app du
 *   dépôt vit ici, où les cas s'enchaînent un par un.
 */
const COLS = 120;
const ROWS = 40;
/** Boot réel de l'app du dépôt, trois Vite compris — large, comme le filet CLI. */
const SCREEN_READY_TIMEOUT_MS =
  Number(process.env.NF_CLI_READY_TIMEOUT_MS) || 150_000;
/** Libellé de la barre d'état prête (`startupScreen.ts`). */
/**
 * La ligne d'état de la barre d'un serveur PRÊT (`✓ prêt à 16:48`, `⚠ 2 à
 * regarder à 16:48`) — une par barre, et absente du corps (dont le verdict
 * est « Prêt en … » et la section « À regarder (N) »). La barre ne porte plus
 * d'aide permanente : c'est l'état prêt qu'on attend, pas un rappel de touche.
 */
const BAR_RE = /(prêt|à regarder) à \d{1,2}:\d{2}/;
const isBar = (line: string): boolean => BAR_RE.test(line);
/** Préfixe du code de sortie de `script`, écrit par l'enveloppe `sh`. */
const EXIT_MARK = "__NF_SCRIPT_EXIT__";

/** Les deux grammaires de `script`, constatées — jamais déduites du système. */
type ScriptFlavor = "util-linux" | "bsd";

/**
 * Constate la présence de `script` et sa grammaire.
 *
 * @returns la saveur, ou `null` quand la machine n'a pas l'outil.
 */
function scriptFlavor(): ScriptFlavor | null {
  const r = spawnSync("script", ["--version"], { encoding: "utf8" });
  if (r.error) return null;
  // `cat` porte l'entrée (cf {@link startPty}) : sans lui, pas de pilotage.
  if (spawnSync("cat", ["/dev/null"]).error) return null;
  return `${r.stdout}${r.stderr}`.includes("util-linux") ? "util-linux" : "bsd";
}

const FLAVOR = RUN_BOOT ? scriptFlavor() : null;

/** Citation POSIX d'un argument (chemins avec espaces). */
const quote = (s: string): string => `'${s.replaceAll("'", `'\\''`)}'`;

/** Une session pilotée : le processus, l'émulateur, et le texte reçu. */
interface IPtySession {
  child: ChildProcess;
  term: InstanceType<typeof xterm.Terminal>;
  exited: Promise<number | null>;
  /** Les octets reçus, en latin1 : les séquences de dessin y sont lisibles. */
  raw: string[];
}

/**
 * Lance `nodefony <args>` sous un pseudo-terminal de COLS×ROWS.
 *
 * La taille est posée par `stty` DANS le terminal, avant l'`exec` : un
 * changement après coup arriverait trop tard pour un processus qui a déjà lu
 * ses dimensions.
 *
 * `answerProbe` : l'émulateur RÉPOND aux requêtes du processus (position du
 * curseur, DECRQM) comme un vrai terminal — ses réponses repartent dans
 * l'entrée. Sans lui, le terminal est muet : la sonde du plein écran échoue.
 *
 * `after` : une commande shell jouée DANS le même terminal une fois
 * `nodefony` mort — ce que ferait le shell du développeur (`stty -a`, pour
 * constater le mode qu'on lui a rendu). Sans elle, `nodefony` remplace le
 * shell (`exec`).
 */
function startPty(
  flavor: ScriptFlavor,
  args: string[],
  env: NodeJS.ProcessEnv,
  answerProbe = false,
  after?: string,
): IPtySession {
  const run = [process.execPath, BIN, ...args].map(quote).join(" ");
  const inner =
    `stty cols ${COLS} rows ${ROWS} && ` +
    (after === undefined ? `exec ${run}` : `${run}; ${after}`);
  // `-c` reçoit la commande NUE : l'envelopper d'un `sh -c` ajoute une couche
  // de shell qui reçoit AUSSI le SIGINT du Ctrl+C et rend 130 à la place du
  // code du processus (vécu sous util-linux).
  const scriptCmd =
    flavor === "util-linux"
      ? `script -q -e -c ${quote(inner)} /dev/null`
      : `script -q /dev/null sh -c ${quote(inner)}`;
  // `cat |` : l'entrée de `script` doit être un VRAI tube. Celle que Node
  // fournit est un socket, et `script` (BSD) refuse d'en lire les attributs
  // — sous macOS une FIFO est aussi un socket. Le Ctrl+C écrit sur notre
  // entrée traverse `cat`, puis le terminal, qui signale le premier plan.
  //
  // Le code de `script` remonte par un MARQUEUR sur stderr : `sh` attend `cat`
  // autant que `script`, et `cat` ne finit qu'à la fin de notre entrée. La
  // fermer plus tôt ferait écrire `^D` au terminal, en plein écran jugé.
  const child = spawn(
    "sh",
    ["-c", `cat | { ${scriptCmd}; printf '\\n${EXIT_MARK}%s\\n' "$?" >&2; }`],
    {
      cwd: REPO_ROOT,
      env: { TERM: "xterm-256color", ...env },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  const term = new xterm.Terminal({
    cols: COLS,
    rows: ROWS,
    scrollback: 20_000,
    allowProposedApi: true,
  });
  // Octets bruts : l'émulateur recolle lui-même un caractère UTF-8 coupé entre
  // deux paquets — `chunk.toString()` paquet par paquet ne le fait pas.
  const raw: string[] = [];
  child.stdout?.on("data", (chunk: Buffer) => {
    raw.push(chunk.toString("latin1"));
    term.write(new Uint8Array(chunk));
  });
  if (answerProbe) term.onData((data) => child.stdin?.write(data));
  const exited = new Promise<number | null>((resolve) => {
    let err = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      err += chunk.toString("latin1");
      const m = new RegExp(`${EXIT_MARK}(\\d+)`).exec(err);
      if (m) {
        child.stdin?.end();
        resolve(Number(m[1]));
      }
    });
    child.once("close", () => resolve(null));
  });
  return { child, term, exited, raw };
}

/**
 * Attend qu'une ligne de l'écran RENDU (historique compris) porte `pattern` —
 * ce qu'un humain lirait, pas ce que le processus a écrit.
 */
async function waitFor(
  s: IPtySession,
  pattern: RegExp,
  timeoutMs = SCREEN_READY_TIMEOUT_MS,
): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const sc = await snap(s);
    if ([...sc.history, ...sc.screen].some((l) => pattern.test(l))) return;
    if (s.child.exitCode !== null) break;
    await new Promise((r) => setTimeout(r, 300));
  }
  assert.fail(
    `« ${pattern.source} » jamais vu à l'écran\n${screenText(await snap(s))}`,
  );
}

/** L'écran rendu : l'historique défilé, puis les ROWS lignes visibles. */
interface IScreen {
  history: string[];
  screen: string[];
}

/** Fige l'écran, une fois les octets reçus entièrement interprétés. */
async function snap(s: IPtySession): Promise<IScreen> {
  await new Promise<void>((r) => s.term.write("", r));
  const buf = s.term.buffer.active;
  const lines: string[] = [];
  for (let i = 0; i < buf.length; i++) {
    lines.push(buf.getLine(i)?.translateToString(true) ?? "");
  }
  return {
    history: lines.slice(0, buf.baseY),
    screen: lines.slice(buf.baseY, buf.baseY + ROWS),
  };
}

const screenText = (sc: IScreen): string =>
  [...sc.history, "──── écran ────", ...sc.screen].join("\n");

/**
 * Un reste de séquence imprimé en clair : ce qu'on lit quand une séquence a été
 * coupée entre deux paquets ou mal relayée (`[2K`, `[0m`, `[?25h`, octet ESC, `�`).
 *
 * La lettre finale est BORNÉE aux commandes que le superviseur émet (curseur,
 * effacement, défilement, couleur, modes) : un journal de requête se termine
 * par son identifiant hexadécimal (`… 127.0.0.1 [0e46`), et une classe
 * `[A-Za-z]` le prenait pour une séquence coupée — rouge au hasard, chaque
 * fois que l'identifiant commençait par un chiffre suivi d'une lettre. Aucune
 * lettre hexadécimale minuscule n'est dans la liste.
 */
function garbage(sc: IScreen): string[] {
  return [...sc.history, ...sc.screen].filter((l) =>
    /\x1b|\[\??[0-9;]+[ABCDGHJKSTmhl]|�/.test(l),
  );
}

/**
 * Le journal défilé PAR LE TERMINAL : marges posées sur sa région, `SU`, marges
 * rendues dans la même écriture (`devFrame.ts#diffFrameScrolled`, #903).
 */
const SCROLL_RE = /\x1b\[1;\d+r\x1b\[\d+S\x1b\[r/;

/**
 * Ctrl+C TAPÉ, comme devant un humain : invite branchée, le premier appui
 * PRÉVIENT (« Ctrl+C encore… ») et seul le second arrête ; sans invite, le
 * premier suffit. Le second n'est tapé qu'APRÈS avoir lu l'avertissement à
 * l'écran — jamais deux appuis à l'aveugle, qui confondraient un arrêt au
 * premier appui avec un avertissement jamais affiché.
 */
async function ctrlC(s: IPtySession): Promise<number | null> {
  const warned = "Ctrl+C encore pour arrêter";
  const seen = async (): Promise<number> => {
    const sc = await snap(s);
    return [...sc.history, ...sc.screen].filter((l) => l.includes(warned))
      .length;
  };
  const before = await seen();
  s.child.stdin?.write("\x03");
  const end = Date.now() + 10_000;
  while (s.child.exitCode === null && Date.now() < end) {
    if ((await seen()) > before) {
      s.child.stdin?.write("\x03");
      break;
    }
    await new Promise((r) => setTimeout(r, 100));
  }
  const timeout = new Promise<"pendu">((r) =>
    setTimeout(() => r("pendu"), 30_000),
  );
  const code = await Promise.race([s.exited, timeout]);
  assert.notStrictEqual(code, "pendu", "Ctrl+C doit arrêter la session");
  return code as number | null;
}

/** Filet : un cas qui échoue en route ne laisse ni serveur ni `script` vivant. */
async function cleanup(s: IPtySession | null): Promise<void> {
  if (s?.child.exitCode === null) {
    s.child.stdin?.end();
    s.child.kill("SIGKILL");
  }
  await runCli(["stop"], CLI_TIMEOUT_MS);
}

describe.skipIf(!RUN_BOOT || !fs.existsSync(DIST) || FLAVOR === null)(
  "écran de développement sous pseudo-terminal",
  () => {
    const flavor = FLAVOR as ScriptFlavor;
    beforeEach(skipIfDevServerUp);

    it(
      "prêt, rechargé puis arrêté : une seule barre, en bas, jamais figée dans l'historique",
      async () => {
        let s: IPtySession | null = null;
        try {
          s = startPty(flavor, ["development"], process.env);
          await waitFor(s, BAR_RE);
          // La barre se pose APRÈS le bilan du serveur : quelques instants
          // pour que la sortie des Vite finisse de couler.
          await new Promise((r) => setTimeout(r, 3000));
          const ready = await snap(s);
          const all = [...ready.history, ...ready.screen];
          assert.strictEqual(
            all.filter(isBar).length,
            1,
            `une seule barre, nulle part ailleurs\n${screenText(ready)}`,
          );
          assert.ok(
            ready.screen.slice(-8).some(isBar),
            `la barre est en BAS de l'écran\n${screenText(ready)}`,
          );
          // Le bilan est écrit par le SERVEUR : il n'arrive à l'écran que
          // relayé par le superviseur, seul écrivain du terminal.
          assert.ok(
            all.some((l) =>
              l.includes("état machine : nodefony status --json"),
            ),
            `le bilan du serveur passe par le superviseur\n${screenText(ready)}`,
          );
          assert.deepStrictEqual(
            garbage(ready),
            [],
            "aucune séquence imprimée en clair",
          );
          // UN bandeau dans tout l'historique : celui de la page « prêt ». Le
          // splash du début le doublait (même processus, deux versions).
          assert.strictEqual(
            all.filter((l) => /\bapp\s{2,}\S+ · development/.test(l)).length,
            1,
            `un seul bandeau dans l'historique\n${screenText(ready)}`,
          );
          // « Nodefony x.y.z » dit la version du FRAMEWORK, jamais celle de l'app.
          const frameworkVersion = (
            JSON.parse(
              fs.readFileSync(path.join(CORE_ROOT, "package.json"), "utf8"),
            ) as { version: string }
          ).version;
          const shown = all.flatMap((l) =>
            [...l.matchAll(/Nodefony (\d+\.\d+\.\d+\S*)/g)].map((m) => m[1]),
          );
          assert.ok(shown.length > 0, "la version est affichée");
          for (const v of shown) {
            assert.strictEqual(
              v,
              frameworkVersion,
              `version affichée\n${screenText(ready)}`,
            );
          }

          // Rechargement : dates seulement, l'arbre git reste intact.
          const watched = path.join(
            REPO_ROOT,
            "src",
            "modules",
            "test",
            "index.ts",
          );
          const now = new Date();
          fs.utimesSync(watched, now, now);
          await waitFor(s, /rechargement backend/);
          await waitFor(s, /↻ 1/);
          await new Promise((r) => setTimeout(r, 3000));
          const reloaded = await snap(s);
          assert.strictEqual(
            [...reloaded.history, ...reloaded.screen].filter(isBar).length,
            1,
            `après rechargement, toujours UNE barre\n${screenText(reloaded)}`,
          );
          // Un rechargement est PRÉCIS : ni page ni bandeau reposés — la ligne
          // « ↻ Rechargé » dit ce qui s'est passé, l'historique reste lisible.
          const afterReload = [...reloaded.history, ...reloaded.screen];
          assert.strictEqual(
            afterReload.filter((l) => /\bapp\s{2,}\S+ · development/.test(l))
              .length,
            1,
            `le rechargement ne repose pas le bandeau\n${screenText(reloaded)}`,
          );
          assert.ok(
            afterReload.some((l) => l.includes("Rechargé")),
            `la ligne du rechargement\n${screenText(reloaded)}`,
          );
          assert.deepStrictEqual(
            garbage(reloaded),
            [],
            "aucune séquence imprimée en clair",
          );

          const code = await ctrlC(s);
          const final = await snap(s);
          assert.strictEqual(code, 0, `arrêt propre\n${screenText(final)}`);
          assert.strictEqual(
            [...final.history, ...final.screen].filter(isBar).length,
            0,
            `la barre est effacée à l'arrêt\n${screenText(final)}`,
          );
          assert.strictEqual(
            await isPortOpen(HTTP_PORT),
            false,
            "ports libérés",
          );
        } finally {
          await cleanup(s);
        }
      },
      SCREEN_READY_TIMEOUT_MS * 2 + 60_000,
    );

    it(
      "sans drapeau (défaut hors Windows) : plein écran, glisser surligne et copie par le presse-papiers du poste, Ctrl+C rend la souris",
      async () => {
        let s: IPtySession | null = null;
        // Un faux `pbcopy` en tête du PATH : la cascade le trouve en premier
        // sur le poste (ni SSH, ni tmux, ni affichage X11/Wayland ici).
        const bin = fs.mkdtempSync(path.join(os.tmpdir(), "nf-clip-"));
        const clip = path.join(bin, "copied.txt");
        fs.writeFileSync(
          path.join(bin, "pbcopy"),
          `#!/bin/sh\ncat > ${quote(clip)}\n`,
          { mode: 0o755 },
        );
        const env: NodeJS.ProcessEnv = {
          ...process.env,
          PATH: `${bin}${path.delimiter}${process.env.PATH ?? ""}`,
        };
        for (const key of [
          "SSH_CONNECTION",
          "SSH_TTY",
          "SSH_CLIENT",
          "TMUX",
          "DISPLAY",
          "WAYLAND_DISPLAY",
        ]) {
          Reflect.deleteProperty(env, key);
        }
        try {
          // SANS drapeau : plein écran et souris captée sont le défaut hors
          // Windows dès que le terminal répond à la sonde.
          s = startPty(flavor, ["development"], env, true);
          await waitFor(s, BAR_RE);
          await new Promise((r) => setTimeout(r, 3000));
          assert.strictEqual(s.term.buffer.active.type, "alternate");
          // 1002 : clics et glisser bouton tenu — jamais tout mouvement (1003).
          assert.strictEqual(s.term.modes.mouseTrackingMode, "drag");

          // Remonté, la fenêtre ne bouge plus quand des lignes arrivent : la
          // ligne visée reste sous la souris entre la lecture et le geste.
          s.child.stdin?.write("\x1b[5~");
          await new Promise((r) => setTimeout(r, 500));
          const up = await snap(s);
          // Les colonnes 1 à 10 doivent porter du texte : une ligne de
          // continuation (indentée) donnerait une sélection blanche, que
          // l'écran ne copie pas — le test dépendrait alors de la mise en page.
          const row = up.screen.findIndex(
            (l, i) =>
              i < ROWS - 10 &&
              l.trim().length >= 12 &&
              l.slice(0, 10).trim().length > 0,
          );
          assert.ok(row !== -1, `une ligne à sélectionner\n${screenText(up)}`);
          const expected = (up.screen[row] ?? "").slice(0, 10).trimEnd();

          // Séquences SGR tapées : enfoncer colonne 1, glisser jusqu'à 10.
          const y = row + 1;
          s.child.stdin?.write(
            `\x1b[<0;1;${y}M\x1b[<32;5;${y}M\x1b[<32;10;${y}M`,
          );
          await new Promise((r) => setTimeout(r, 500));
          await snap(s);
          const line = s.term.buffer.active.getLine(
            s.term.buffer.active.baseY + row,
          );
          const inverse = Array.from({ length: 12 }, (_, x) =>
            line?.getCell(x)?.isInverse() ? "#" : ".",
          ).join("");
          assert.strictEqual(
            inverse,
            "##########..",
            `surlignage de la colonne 1 à 10\n${screenText(await snap(s))}`,
          );

          s.child.stdin?.write(`\x1b[<0;10;${y}m`);
          try {
            await waitFor(s, /copié \(pbcopy\)/, 10_000);
          } catch (error) {
            assert.fail(
              `faux pbcopy appelé : ${fs.existsSync(clip)} — ${String(error)}`,
            );
          }
          assert.strictEqual(fs.readFileSync(clip, "utf8"), expected);

          // Après un RECHARGEMENT, la souris reste captée et la molette fait
          // défiler le journal de l'écran — pas l'historique du terminal.
          // Rien ne l'éprouvait : un enfant qui écrirait sur le terminal, ou
          // un rechargement qui redessinerait l'écran, la rendrait au terminal
          // sans qu'un seul test ne tombe.
          s.child.stdin?.write("\x1b[F");
          const watched = path.join(
            REPO_ROOT,
            "src",
            "modules",
            "test",
            "index.ts",
          );
          const now = new Date();
          fs.utimesSync(watched, now, now);
          await waitFor(s, /↻ 1/);
          await waitFor(s, /build OK|rechargé/, 60_000);
          await new Promise((r) => setTimeout(r, 4000));
          assert.strictEqual(
            s.term.modes.mouseTrackingMode,
            "drag",
            `souris toujours captée après le rechargement\n${screenText(await snap(s))}`,
          );
          s.child.stdin?.write("\x1b[F");
          await new Promise((r) => setTimeout(r, 300));
          // Molette vers le haut, trois crans (SGR, bouton 64).
          s.child.stdin?.write("\x1b[<64;5;5M\x1b[<64;5;5M\x1b[<64;5;5M");
          await new Promise((r) => setTimeout(r, 500));
          const wheeled = await snap(s);
          assert.ok(
            wheeled.screen.some((l) => /nouvelles? lignes?/.test(l)),
            `la molette remonte le journal de l'écran après le rechargement\n${screenText(wheeled)}`,
          );

          const code = await ctrlC(s);
          const final = await snap(s);
          assert.strictEqual(code, 0, `arrêt propre\n${screenText(final)}`);
          assert.strictEqual(s.term.buffer.active.type, "normal");
          assert.strictEqual(
            s.term.modes.mouseTrackingMode,
            "none",
            "la souris est rendue au shell",
          );
          assert.strictEqual(
            await isPortOpen(HTTP_PORT),
            false,
            "ports libérés",
          );
        } finally {
          await cleanup(s);
          fs.rmSync(bin, { recursive: true, force: true });
        }
      },
      SCREEN_READY_TIMEOUT_MS * 2 + 60_000,
    );

    it(
      "plein écran (--ui) : la barre reste en bas pendant le défilement, Ctrl+C rend un terminal normal",
      async () => {
        let s: IPtySession | null = null;
        try {
          // `--no-mouse` : le chemin « souris laissée au terminal » (la capture
          // est le défaut hors Windows, éprouvée par le cas sans drapeau).
          s = startPty(
            flavor,
            ["development", "--ui", "--no-mouse"],
            process.env,
            true,
          );
          await waitFor(s, BAR_RE);
          await new Promise((r) => setTimeout(r, 3000));
          assert.strictEqual(
            s.term.buffer.active.type,
            "alternate",
            "la sonde a répondu : écran alternatif",
          );
          // La souris reste au terminal : sélection et copier-coller natifs.
          assert.strictEqual(s.term.modes.mouseTrackingMode, "none");
          assert.strictEqual(s.term.modes.bracketedPasteMode, true);
          const live = await snap(s);
          assert.ok(
            live.screen.slice(-8).some(isBar),
            `la barre est en BAS\n${screenText(live)}`,
          );
          assert.deepStrictEqual(garbage(live), [], "aucune séquence en clair");

          // PgUp : le journal remonte, la barre ne bouge pas.
          s.child.stdin?.write("\x1b[5~");
          await new Promise((r) => setTimeout(r, 500));
          const up = await snap(s);
          assert.ok(
            up.screen.some((l) => /nouvelles? lignes?/.test(l)),
            `remonté, l'indicateur des lignes du dessous\n${screenText(up)}`,
          );
          assert.ok(
            up.screen.slice(-8).some(isBar),
            `remonté, la barre reste en bas\n${screenText(up)}`,
          );
          const firstLine = up.screen[0];

          // Rechargement à chaud pendant qu'on lit : on reste où l'on est.
          const watched = path.join(
            REPO_ROOT,
            "src",
            "modules",
            "test",
            "index.ts",
          );
          const now = new Date();
          fs.utimesSync(watched, now, now);
          await waitFor(s, /↻ 1/);
          await new Promise((r) => setTimeout(r, 3000));
          const reloaded = await snap(s);
          assert.strictEqual(
            reloaded.screen[0],
            firstLine,
            `le rechargement ne ramène pas en bas de force\n${screenText(reloaded)}`,
          );

          // Fin : retour au direct.
          s.child.stdin?.write("\x1b[F");
          await new Promise((r) => setTimeout(r, 500));
          const back = await snap(s);
          assert.ok(
            !back.screen.some((l) => /nouvelles? lignes?/.test(l)),
            `Fin revient au direct\n${screenText(back)}`,
          );

          // Au direct, un second rechargement : ses lignes poussent le journal,
          // et c'est le TERMINAL qui le fait défiler (le défaut, #903 D2).
          fs.utimesSync(watched, new Date(), new Date());
          await waitFor(s, /↻ 2/);
          await new Promise((r) => setTimeout(r, 3000));
          const scrolled = await snap(s);
          assert.match(
            s.raw.join(""),
            SCROLL_RE,
            "le journal défile par le terminal",
          );
          assert.ok(
            scrolled.screen.slice(-8).some(isBar),
            `défilé, la barre reste en bas\n${screenText(scrolled)}`,
          );
          assert.deepStrictEqual(
            garbage(scrolled),
            [],
            "défilé, aucune séquence en clair",
          );

          // Ctrl+C : en mode brut c'est une touche, l'arrêt passe par le foyer.
          const code = await ctrlC(s);
          const final = await snap(s);
          assert.strictEqual(code, 0, `arrêt propre\n${screenText(final)}`);
          assert.strictEqual(
            s.term.buffer.active.type,
            "normal",
            "plus d'écran alternatif",
          );
          assert.strictEqual(s.term.modes.mouseTrackingMode, "none");
          assert.strictEqual(s.term.modes.bracketedPasteMode, false);
          assert.strictEqual(
            await isPortOpen(HTTP_PORT),
            false,
            "ports libérés",
          );
        } finally {
          await cleanup(s);
        }
      },
      SCREEN_READY_TIMEOUT_MS * 2 + 60_000,
    );

    it(
      "plein écran (NF_DEV_PAINT=diff) : l'aide s'ouvre et se ferme, les onglets répondent, le journal n'est jamais défilé par le terminal",
      async () => {
        let s: IPtySession | null = null;
        try {
          s = startPty(
            flavor,
            ["development", "--ui", "--no-mouse"],
            // Décor ÉPINGLÉ monochrome : les crochets `[1 serveur]│` que le
            // test lit sont le rendu SANS couleur. Hérité, le décor variait —
            // `NO_COLOR` chez l'auteur, `FORCE_COLOR=1` en CI, où les onglets
            // deviennent des pastilles colorées sans crochets (rouge vécu).
            { ...process.env, NF_DEV_PAINT: "diff", NO_COLOR: "1" },
            true,
          );
          await waitFor(s, BAR_RE);
          await new Promise((r) => setTimeout(r, 3000));
          assert.strictEqual(s.term.buffer.active.type, "alternate");
          const live = await snap(s);
          assert.ok(
            live.screen.some((l) => l.includes("[1 serveur]│ 2 vite")),
            `les Vite ont écrit : la ligne d'onglets, serveur actif\n${screenText(live)}`,
          );

          // `?` ouvre l'aide des gestes, `?` la referme.
          s.child.stdin?.write("?");
          await new Promise((r) => setTimeout(r, 500));
          const help = await snap(s);
          assert.ok(
            help.screen.some((l) => l.includes("Échap ou ? pour fermer")),
            `l'aide est ouverte\n${screenText(help)}`,
          );
          s.child.stdin?.write("?");
          await new Promise((r) => setTimeout(r, 500));
          const closed = await snap(s);
          assert.ok(
            !closed.screen.some((l) => l.includes("Échap ou ? pour fermer")),
            `l'aide est refermée\n${screenText(closed)}`,
          );

          // Alt+2 montre Vite, Alt+1 rend le serveur.
          s.child.stdin?.write("\x1b2");
          await new Promise((r) => setTimeout(r, 500));
          const vite = await snap(s);
          assert.ok(
            vite.screen.some((l) => l.includes("│[2 vite]")),
            `Alt+2 montre Vite\n${screenText(vite)}`,
          );
          s.child.stdin?.write("\x1b1");
          await new Promise((r) => setTimeout(r, 500));
          const server = await snap(s);
          assert.ok(
            server.screen.some((l) => l.includes("[1 serveur]│")),
            `Alt+1 rend le serveur\n${screenText(server)}`,
          );

          // Un rechargement au direct : en `diff`, le terminal ne défile pas —
          // la variable est bien parvenue au plein écran (#903 D3).
          const watched = path.join(
            REPO_ROOT,
            "src",
            "modules",
            "test",
            "index.ts",
          );
          fs.utimesSync(watched, new Date(), new Date());
          await waitFor(s, /↻ 1/);
          await new Promise((r) => setTimeout(r, 3000));
          const reloaded = await snap(s);
          assert.doesNotMatch(
            s.raw.join(""),
            /\x1b\[1;\d+r/,
            "aucune marge de défilement posée",
          );
          assert.ok(
            reloaded.screen.slice(-8).some(isBar),
            `rechargé, la barre reste en bas\n${screenText(reloaded)}`,
          );
          assert.deepStrictEqual(
            garbage(reloaded),
            [],
            "aucune séquence en clair",
          );

          const code = await ctrlC(s);
          assert.strictEqual(code, 0, "arrêt propre");
          assert.strictEqual(s.term.buffer.active.type, "normal");
        } finally {
          await cleanup(s);
        }
      },
      SCREEN_READY_TIMEOUT_MS * 2 + 60_000,
    );

    it(
      "plein écran : Ctrl+C pendant un rechargement emporte le build en cours",
      async () => {
        let rebuilt: {
          status: number | null;
          stdout: string;
          stderr: string;
        } | null;
        // En mode brut, Ctrl+C est une TOUCHE : aucun SIGINT n'atteint le
        // groupe du terminal. Seul le superviseur peut tuer le build — laissé
        // vivant, il écrirait `dist/` pendant que le développeur relance.
        //
        // L'arbre du build se lit sur la table des process, depuis la session :
        // un outil de build (turbo, ou rolldown et tsgo quand le superviseur
        // rejoue lui-même le script standard d'un paquet) qui DESCEND d'elle,
        // et tous ses descendants. Jamais un `pgrep` global, qui attribuerait
        // au cas le build d'un fichier voisin lancé en parallèle.
        const BUILD_TOOL =
          /turbo.* run build|rolldown[\\/]bin[\\/]cli\.mjs|\btsgo\b/;
        const buildTree = (
          root: number,
        ): Array<{ pid: number; command: string }> => {
          const rows = spawnSync("ps", ["-A", "-o", "pid=,ppid=,command="], {
            encoding: "utf8",
          })
            .stdout.split("\n")
            .map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line))
            .filter((m): m is RegExpExecArray => m !== null)
            .map((m) => ({
              pid: Number(m[1]),
              ppid: Number(m[2]),
              command: m[3] ?? "",
            }));
          const found: Array<{ pid: number; command: string }> = [];
          const walk = (parent: number, inBuild: boolean): void => {
            for (const row of rows) {
              if (row.ppid !== parent) continue;
              const isBuild = inBuild || BUILD_TOOL.test(row.command);
              if (isBuild) found.push({ pid: row.pid, command: row.command });
              walk(row.pid, isBuild);
            }
          };
          walk(root, false);
          return found;
        };
        const isAlive = (pid: number): boolean => {
          try {
            process.kill(pid, 0);
            return true;
          } catch {
            return false;
          }
        };
        // Les autres fichiers de la suite lancent le binaire EN PARALLÈLE de
        // ce cas : si le `dist/` du cœur disparaît un instant (rolldown le
        // vide avant d'écrire), l'un d'eux échoue sur un module introuvable
        // — vécu en CI macOS, `storeOrderBoot` sur `dist/node/Tools.js`.
        const coreEntry = path.join(CORE_ROOT, "dist", "node", "Tools.js");
        let coreVanished = false;
        const sentinel = setInterval(() => {
          if (!fs.existsSync(coreEntry)) coreVanished = true;
        }, 20);
        // Un VRAI build, pas un rejeu de cache qui finit en quelques centaines
        // de millisecondes — mais d'une FEUILLE : `documentation` n'a aucun
        // dépendant et aucun test ne lit son `dist`. Un fichier neuf, non
        // suivi, change son empreinte turbo ; ses dépendances, le cœur
        // compris, restent en cache et sont rejouées sans être vidées.
        // `TURBO_FORCE` rebâtissait au contraire TOUT le graphe, cœur compris.
        // Retirée au teardown GLOBAL, jamais ici : des bancs voisins balayent
        // `src/` en parallèle, et un fichier listé puis disparu leur rendait
        // ENOENT (`reloadProbe.global.ts`).
        const probe = reloadProbePath(process.pid);
        let s: IPtySession | null = null;
        try {
          s = startPty(flavor, ["development", "--ui"], process.env, true);
          await waitFor(s, BAR_RE);
          await new Promise((r) => setTimeout(r, 3000));
          fs.writeFileSync(probe, "export {};\n");
          await waitFor(s, /construction…/);
          // Sans build vivant au moment du Ctrl+C, le cas ne prouverait rien.
          // Un BINAIRE natif (turbo, ou le tsgo natif qu'ouvre son lanceur
          // Node), pas seulement une enveloppe `node`/`npm` : orpheline,
          // l'enveloppe meurt seule à la fermeture de ses tubes, et le cas
          // passerait sans prouver l'arrêt de l'arbre — petits-enfants compris.
          const root = s.child.pid ?? -1;
          const isNative = (command: string): boolean =>
            !/^(npm|npx|node)$/.test(
              path.basename(command.split(" ")[0] ?? ""),
            );
          let tree: Array<{ pid: number; command: string }> = [];
          const end = Date.now() + 15_000;
          while (Date.now() < end) {
            tree = buildTree(root);
            if (tree.some((p) => isNative(p.command))) break;
            await new Promise((r) => setTimeout(r, 50));
          }
          assert.ok(
            tree.some((p) => isNative(p.command)),
            `précondition : un binaire de build tourne au moment du Ctrl+C\n${tree.map((p) => p.command).join("\n")}\n${screenText(await snap(s))}`,
          );
          const code = await ctrlC(s);
          // AU RETOUR du Ctrl+C, sans délai de grâce : orphelin, l'arbre du
          // build vit encore ~2 s (jusqu'à l'EPIPE de sa prochaine écriture),
          // et c'est assez pour écrire `dist/` pendant que le développeur
          // relance. Constaté : 3 processus vivants si l'arrêt l'oublie.
          const left = tree.map((p) => p.pid).filter(isAlive);
          assert.strictEqual(
            code,
            0,
            `arrêt propre\n${screenText(await snap(s))}`,
          );
          for (const pid of left) {
            try {
              process.kill(pid, "SIGKILL");
            } catch {
              /* déjà parti */
            }
          }
          assert.deepStrictEqual(left, [], "aucun build ne survit à l'arrêt");
          assert.strictEqual(
            await isPortOpen(HTTP_PORT),
            false,
            "ports libérés",
          );
        } finally {
          await cleanup(s);
          // Le build interrompu a pu vider `dist/` de la feuille (rolldown le
          // nettoie AVANT d'écrire) : turbo le rebâtit, sonde comprise — elle
          // n'est retirée qu'au teardown global (`reloadProbe.global.ts`).
          rebuilt = spawnSync(
            "npx",
            ["turbo", "run", "build", "--filter=@nodefony/documentation"],
            { cwd: REPO_ROOT, encoding: "utf8" },
          );
          clearInterval(sentinel);
        }
        assert.ok(
          fs.existsSync(
            path.join(
              REPO_ROOT,
              "src",
              "packages",
              "@nodefony",
              "documentation",
              "dist",
              "index.js",
            ),
          ),
          `dist de la feuille non restauré après le build interrompu (turbo ${rebuilt?.status})\n${rebuilt?.stdout ?? ""}${rebuilt?.stderr ?? ""}`,
        );
        assert.strictEqual(
          coreVanished,
          false,
          "le dist du cœur a disparu pendant le cas : les fichiers voisins qui " +
            "lancent le binaire au même moment échouent sur un module introuvable",
        );
      },
      SCREEN_READY_TIMEOUT_MS * 2 + 60_000,
    );

    it(
      "plein écran délogé par un second démarrage : le terminal est rendu (écran normal, mode cuit)",
      async () => {
        // Le second `development` balaie les résiduels de CE projet : SIGTERM
        // au groupe, SIGKILL après un délai. Le terminal du premier doit
        // revenir intact — c'est le shell du développeur qui le récupère.
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nf-devscreen-"));
        const sttyFile = path.join(dir, "stty.txt");
        let s: IPtySession | null = null;
        let second: ChildProcess | null = null;
        try {
          // `NF_DEV_PAINT` invalide : dit AVANT le plein écran, il doit se
          // relire une fois le terminal rendu (#903 D3).
          s = startPty(
            flavor,
            ["development", "--ui"],
            { ...process.env, NF_DEV_PAINT: "bof" },
            true,
            `stty -a > ${quote(sttyFile)} 2>&1`,
          );
          await waitFor(s, BAR_RE);
          assert.strictEqual(s.term.buffer.active.type, "alternate");
          second = spawn(process.execPath, [BIN, "development"], {
            cwd: REPO_ROOT,
            env: { ...process.env, NF_NO_TTY: "1" },
            stdio: "ignore",
          });
          const end = Date.now() + 60_000;
          while (!fs.existsSync(sttyFile) && Date.now() < end) {
            await new Promise((r) => setTimeout(r, 300));
          }
          await new Promise((r) => setTimeout(r, 300));
          const final = await snap(s);
          assert.ok(
            fs.existsSync(sttyFile),
            `le premier superviseur n'a jamais rendu la main\n${screenText(final)}`,
          );
          assert.strictEqual(
            s.term.buffer.active.type,
            "normal",
            `plus d'écran alternatif\n${screenText(final)}`,
          );
          assert.strictEqual(s.term.modes.bracketedPasteMode, false);
          const stty = fs.readFileSync(sttyFile, "utf8");
          assert.match(stty, /(^|\s)icanon\b/, `mode cuit rendu\n${stty}`);
          assert.match(stty, /(^|\s)echo\b/, `écho rendu\n${stty}`);
          assert.ok(
            [...final.history, ...final.screen].some((l) =>
              l.includes("NF_DEV_PAINT=bof ignorée : scroll, diff ou full"),
            ),
            `la valeur rejetée est nommée\n${screenText(final)}`,
          );
        } finally {
          second?.kill("SIGTERM");
          await cleanup(s);
          fs.rmSync(dir, { recursive: true, force: true });
        }
      },
      SCREEN_READY_TIMEOUT_MS + 90_000,
    );

    it(
      "crash au démarrage : la pile s'affiche AVANT le verdict du superviseur",
      async () => {
        // Le crash vit dans le SEUL serveur (`NF_DEV_CHILD`) : le superviseur
        // charge le même module et ne lève pas.
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nf-devscreen-"));
        let s: IPtySession | null = null;
        try {
          const crash = path.join(dir, "crash.mjs");
          fs.writeFileSync(
            crash,
            'if (process.env.NF_DEV_CHILD === "1") ' +
              'throw new Error("crash volontaire du banc d\'écran");\n',
          );
          // `--ui` sur un terminal MUET (l'émulateur ne répond pas) : la sonde
          // échoue, la surface `inline` tient le même écran — et le dit.
          s = startPty(flavor, ["development", "--ui"], {
            ...process.env,
            NODE_OPTIONS:
              `${process.env.NODE_OPTIONS ?? ""} --import="${pathToFileURL(crash).href}"`.trim(),
          });
          await waitFor(s, /abandon/);
          const sc = await snap(s);
          const lines = [...sc.history, ...sc.screen];
          assert.ok(
            lines.some((l) => l.includes("n'a pas répondu à la sonde")),
            `la sonde muette est dite\n${screenText(sc)}`,
          );
          assert.strictEqual(
            s.term.buffer.active.type,
            "normal",
            "sonde muette : jamais d'écran alternatif",
          );
          const firstError = lines.findIndex((l) =>
            l.includes("crash volontaire du banc"),
          );
          const firstFrame = lines.findIndex(
            (l, i) => i > firstError && /^\s+at /.test(l),
          );
          const firstVerdict = lines.findIndex((l) =>
            /\[dev\].*crash rapide/.test(l),
          );
          assert.ok(
            firstError >= 0,
            `la cause est à l'écran\n${screenText(sc)}`,
          );
          assert.ok(
            firstVerdict >= 0,
            `le verdict est à l'écran\n${screenText(sc)}`,
          );
          assert.ok(
            firstError < firstVerdict &&
              firstFrame > 0 &&
              firstFrame < firstVerdict,
            `la pile (cause + cadres) précède le verdict\n${screenText(sc)}`,
          );
          assert.deepStrictEqual(
            garbage(sc),
            [],
            "aucune séquence imprimée en clair",
          );
          assert.strictEqual(await ctrlC(s), 0, "arrêt propre après abandon");
        } finally {
          await cleanup(s);
          fs.rmSync(dir, { recursive: true, force: true });
        }
      },
      SCREEN_READY_TIMEOUT_MS + 60_000,
    );

    it(
      "base injoignable (#313) : UN boot, la cause nommée — ni relance, ni procès des modules",
      async () => {
        // Vécu : base absente → trois relances, puis un écran final tiré de la
        // DERNIÈRE tentative qui accusait un manifeste `modules: []`. Une erreur
        // de CONFIGURATION (78) ne se relance pas : relancer ne la corrige pas,
        // et chaque essai recouvre l'écran de la cause par un autre diagnostic.
        // La base n'est rendue injoignable que dans le SEUL serveur enfant.
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nf-devscreen-"));
        let s: IPtySession | null = null;
        try {
          const unreachable = path.join(dir, "unreachable-db.mjs");
          fs.writeFileSync(
            unreachable,
            'if (process.env.NF_DEV_CHILD === "1") ' +
              'process.env.NF_DATABASE_URL = "postgres://nf:nf@127.0.0.1:1/nf";\n',
          );
          s = startPty(flavor, ["development"], {
            ...process.env,
            NODE_OPTIONS:
              `${process.env.NODE_OPTIONS ?? ""} --import="${pathToFileURL(unreachable).href}"`.trim(),
          });
          await waitFor(s, /configuration invalide, code 78/);
          const sc = await snap(s);
          const text = screenText(sc);
          // Le terminal coupe les lignes longues en plein mot : la cause se lit
          // sur le texte recousu.
          const unwrapped = text.replace(/\n/g, "");
          assert.match(
            unwrapped,
            /"drizzle"/,
            `le module en cause est nommé\n${text}`,
          );
          assert.match(
            unwrapped,
            /n'a pas pu se connecter/,
            `la cause (connexion) est à l'écran\n${text}`,
          );
          assert.doesNotMatch(
            unwrapped,
            /TimeStamp:|ModuleName:|UID:/,
            `l'erreur se lit au format console, pas en enregistrement brut\n${text}`,
          );
          assert.doesNotMatch(
            text,
            /crash rapide/,
            `une erreur de configuration ne se relance pas\n${text}`,
          );
          assert.doesNotMatch(
            text,
            /manifeste|aucun module/i,
            `le diagnostic n'accuse pas les modules\n${text}`,
          );
          assert.strictEqual(await ctrlC(s), 0, "arrêt propre");
        } finally {
          await cleanup(s);
          fs.rmSync(dir, { recursive: true, force: true });
        }
      },
      SCREEN_READY_TIMEOUT_MS + 60_000,
    );
  },
);

/**
 * Filet SANS `nodefony stop` : la commande ne démarre aucun serveur, et un
 * `stop` arrêterait celui du développeur.
 */
function killPty(s: IPtySession | null): void {
  if (s?.child.exitCode === null) {
    s.child.stdin?.end();
    s.child.kill("SIGKILL");
  }
}

/**
 * Une question posée au pied d'un VRAI terminal, de bout en bout (#538 lot 2b-1).
 *
 * Le moteur et son hôte sont éprouvés par octets devant un faux clavier ; ce
 * qu'un faux clavier ne voit pas, c'est la discipline de ligne d'un vrai
 * terminal — l'écho qu'elle ajoute tant que le mode brut n'est pas posé, le
 * Ctrl+C qu'elle change en signal, le mode qu'il faut lui rendre. D'où
 * `security:user:add` joué sous `script(1)` : quatre questions (identifiant,
 * mot de passe deux fois, rôles), un secret qui ne doit paraître nulle part.
 *
 * Comptes jetables (pid), retirés en `afterAll`. Annuaire injoignable → les cas
 * se SAUTENT en le disant, comme le banc des comptes.
 */
describe.skipIf(!RUN_BOOT || !fs.existsSync(DIST) || FLAVOR === null)(
  "une question au pied d'un vrai terminal",
  () => {
    vi.setConfig({
      testTimeout: SCREEN_READY_TIMEOUT_MS + 60_000,
      hookTimeout: CLI_TIMEOUT_MS + 10_000,
    });
    const flavor = FLAVOR as ScriptFlavor;
    const LOGIN = `nf-pty-ask-${process.pid}`;
    const PASSWORD = "Xk9!vaLid-Probe7";
    // Le terminal que verrait un humain : rien ne l'interdit de demander.
    const env: NodeJS.ProcessEnv = { ...process.env };
    delete env.NF_NO_TTY;
    let annuaireJoignable = false;

    beforeAll(async () => {
      const r = await runCli(["security:user:list", "--json"], CLI_TIMEOUT_MS);
      annuaireJoignable = r.code === 0;
    });

    afterAll(async () => {
      if (!annuaireJoignable) return;
      await runCli(["security:user:delete", LOGIN, "--yes"], CLI_TIMEOUT_MS);
    });

    beforeEach((ctx) => {
      if (!annuaireJoignable) ctx.skip();
    });

    it("security:user:add répondu au clavier : compte créé, secret jamais à l'écran", async () => {
      let s: IPtySession | null = null;
      try {
        s = startPty(flavor, ["security:user:add"], env);
        await waitFor(s, /Identifiant \(login\) du compte/);
        s.child.stdin?.write(`${LOGIN}\r`);
        // La saisie, PUIS Entrée : envoyés d'un seul paquet, la question se
        // réglerait sans jamais redessiner ce qui a été tapé — et un secret
        // dessiné en clair passerait inaperçu.
        const dots = "•".repeat(PASSWORD.length);
        await waitFor(s, new RegExp(`Mot de passe de « ${LOGIN} »`));
        s.child.stdin?.write(PASSWORD);
        await waitFor(s, new RegExp(`Mot de passe de « ${LOGIN} ».*${dots}`));
        s.child.stdin?.write("\r");
        await waitFor(s, /Confirme le mot de passe/);
        s.child.stdin?.write(PASSWORD);
        await waitFor(s, new RegExp(`Confirme le mot de passe.*${dots}`));
        s.child.stdin?.write("\r");
        await waitFor(s, new RegExp(`Rôles de « ${LOGIN} »`));
        // ROLE_USER est coché d'office : Entrée le garde.
        s.child.stdin?.write("\r");
        const code = await s.exited;
        const final = await snap(s);
        assert.strictEqual(
          code,
          0,
          `création au clavier\n${screenText(final)}`,
        );
        const all = [...final.history, ...final.screen];
        assert.ok(
          all.some((l) => l.includes("✓ compte créé") && l.includes(LOGIN)),
          `la création nomme le compte\n${screenText(final)}`,
        );
        assert.ok(
          all.some((l) => l.includes("rôles : ROLE_USER")),
          `le rôle coché d'office est retenu\n${screenText(final)}`,
        );
        // Le secret : ni à l'écran rendu, ni dans un seul octet émis.
        assert.ok(
          !s.raw.join("").includes(PASSWORD),
          "le mot de passe n'est jamais écrit au terminal",
        );
        assert.deepStrictEqual(garbage(final), [], "aucune séquence en clair");
        const liste = await runCli(
          ["security:user:list", "--json"],
          CLI_TIMEOUT_MS,
        );
        assert.ok(
          liste.stdout.includes(LOGIN),
          "le compte figure dans l'annuaire",
        );
      } finally {
        killPty(s);
      }
    });

    it("Ctrl+C sur le mot de passe : sortie 130, aucun compte, terminal rendu", async () => {
      let s: IPtySession | null = null;
      const login = `${LOGIN}-annule`;
      try {
        // `after` : le shell du développeur, une fois la commande sortie —
        // son code, puis le mode du terminal qu'on lui a rendu.
        s = startPty(
          flavor,
          ["security:user:add", login],
          env,
          false,
          `echo "nf-exit=$?"; stty -a`,
        );
        await waitFor(s, new RegExp(`Mot de passe de « ${login} »`));
        s.child.stdin?.write("\x03");
        await s.exited;
        const final = await snap(s);
        const text = [...final.history, ...final.screen].join("\n");
        assert.match(text, /nf-exit=130\b/, `annulée = 130\n${text}`);
        // Mode canonique et écho rendus : sinon le shell reste muet après coup.
        // ⚠️ Node remet lui-même le terminal à la sortie : retirer la
        // restauration de l'hôte laisse ce cas VERT (mutation jouée). Ce que
        // l'hôte rend, lui, est tenu par `questionFooter.test.ts` (`modes`).
        assert.match(text, /(^|\s)icanon\b/, `icanon rendu\n${text}`);
        assert.doesNotMatch(text, /(^|\s)-icanon\b/, `icanon rendu\n${text}`);
        assert.doesNotMatch(text, /(^|\s)-echo\b/, `écho rendu\n${text}`);
        const liste = await runCli(
          ["security:user:list", "--json"],
          CLI_TIMEOUT_MS,
        );
        assert.ok(!liste.stdout.includes(login), "aucun compte créé");
      } finally {
        killPty(s);
      }
    });
  },
);

/*
 * ─── La même question sous node-pty : ConPTY sous Windows.
 *
 *   `script(1)` n'existe pas sous Windows : le cas précédent s'y saute. Or
 *   c'est là que le mode brut a sa propre mécanique — la console traduit les
 *   touches en évènements, et libuv les retraduit en séquences ; un Ctrl+C n'y
 *   devient une touche que si le traitement d'entrée est coupé. Seule une
 *   console RÉELLE le dit, et ConPTY en est une.
 *
 *   La PREUVE exigée passe par la porte publique `ask()` du paquet bâti, dans
 *   un script sans base ni kernel (`fixtures/askConsole.fixture.mjs`) : ce qui
 *   est jugé, c'est la console et la porte. `security:user:add` y est joué en
 *   plus quand l'annuaire répond, et SAUTÉ sinon — un décor absent ne doit pas
 *   se lire comme une console cassée.
 *
 *   `node-pty` n'est PAS une dépendance du dépôt : la tâche de CI l'installe
 *   sans l'inscrire (`--no-save`). Demandé (`NF_RUN_CONPTY=1`) et introuvable,
 *   le banc ÉCHOUE au lieu de se sauter — l'attente vit dans `vitest.config.ts`.
 */
const RUN_CONPTY = process.env.NF_RUN_CONPTY === "1";
const ASK_FIXTURE = path.join(
  import.meta.dirname,
  "fixtures",
  "askConsole.fixture.mjs",
);

/** Ce que le banc emploie de `node-pty`. */
interface INodePtyProcess {
  onData(listener: (data: string) => void): { dispose(): void };
  onExit(listener: (e: { exitCode: number }) => void): { dispose(): void };
  write(data: string): void;
  kill(signal?: string): void;
}
interface INodePty {
  spawn(
    file: string,
    args: string[],
    options: {
      name: string;
      cols: number;
      rows: number;
      cwd: string;
      env: Record<string, string>;
    },
  ): INodePtyProcess;
}

function isNodePty(mod: unknown): mod is INodePty {
  return (
    typeof mod === "object" &&
    mod !== null &&
    "spawn" in mod &&
    typeof mod.spawn === "function"
  );
}

/** Une session node-pty rendue par le même émulateur que `startPty`. */
interface IConptySession {
  pty: INodePtyProcess;
  term: InstanceType<typeof xterm.Terminal>;
  raw: string[];
  exited: Promise<number>;
  done: boolean;
}

/**
 * Lance `node <nodeArgs>` dans une console node-pty de COLS×ROWS.
 *
 * @param pty - le module node-pty.
 * @param nodeArgs - les arguments de Node (script puis les siens).
 * @returns la session.
 */
function startConpty(pty: INodePty, nodeArgs: string[]): IConptySession {
  // Le terminal que verrait un humain : rien ne l'interdit de demander.
  const env: Record<string, string> = { TERM: "xterm-256color" };
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && k !== "NF_NO_TTY") env[k] = v;
  }
  const proc = pty.spawn(process.execPath, nodeArgs, {
    name: "xterm-256color",
    cols: COLS,
    rows: ROWS,
    cwd: REPO_ROOT,
    env,
  });
  const term = new xterm.Terminal({
    cols: COLS,
    rows: ROWS,
    scrollback: 20_000,
    allowProposedApi: true,
  });
  const raw: string[] = [];
  proc.onData((data) => {
    raw.push(data);
    term.write(data);
  });
  // ConPTY interroge la position du curseur à l'ouverture : l'émulateur
  // répond, comme le ferait un vrai terminal.
  term.onData((data) => proc.write(data));
  const session: IConptySession = {
    pty: proc,
    term,
    raw,
    exited: Promise.resolve(0),
    done: false,
  };
  session.exited = new Promise((resolve) => {
    proc.onExit(({ exitCode }) => {
      session.done = true;
      resolve(exitCode);
    });
  });
  return session;
}

async function conptyText(s: IConptySession): Promise<string> {
  await new Promise<void>((r) => s.term.write("", r));
  const buf = s.term.buffer.active;
  const lines: string[] = [];
  for (let i = 0; i < buf.length; i++) {
    lines.push(buf.getLine(i)?.translateToString(true) ?? "");
  }
  return lines.join("\n");
}

/** Attend `pattern` à l'écran RENDU — un fait, jamais un délai. */
async function conptyWaitFor(
  s: IConptySession,
  pattern: RegExp,
): Promise<void> {
  const end = Date.now() + SCREEN_READY_TIMEOUT_MS;
  while (Date.now() < end) {
    if (pattern.test(await conptyText(s))) return;
    if (s.done) break;
    await new Promise((r) => setTimeout(r, 200));
  }
  assert.fail(
    `« ${pattern.source} » jamais vu à l'écran\n${await conptyText(s)}`,
  );
}

/**
 * Répond au nom puis au secret deux fois, en attendant chaque DESSIN : envoyés
 * d'un seul paquet avec Entrée, une saisie se réglerait sans jamais être
 * redessinée — et un secret dessiné en clair passerait inaperçu.
 */
async function answerAccount(
  s: IConptySession,
  ask: { name: RegExp; login: string; password: string },
): Promise<void> {
  const dots = "•".repeat(ask.password.length);
  await conptyWaitFor(s, ask.name);
  s.pty.write(ask.login);
  await conptyWaitFor(s, new RegExp(`${ask.name.source}.*${ask.login}`));
  s.pty.write("\r");
  const first = `Mot de passe de « ${ask.login} »`;
  await conptyWaitFor(s, new RegExp(first));
  s.pty.write(ask.password);
  await conptyWaitFor(s, new RegExp(`${first}.*${dots}`));
  s.pty.write("\r");
  await conptyWaitFor(s, /Confirme le mot de passe/);
  s.pty.write(ask.password);
  await conptyWaitFor(s, new RegExp(`Confirme le mot de passe.*${dots}`));
  s.pty.write("\r");
}

describe.skipIf(!RUN_CONPTY || !fs.existsSync(DIST))(
  "une question au pied d'une console node-pty (ConPTY sous Windows)",
  () => {
    vi.setConfig({
      testTimeout: SCREEN_READY_TIMEOUT_MS + 60_000,
      hookTimeout: CLI_TIMEOUT_MS + 10_000,
    });
    const LOGIN = `nf-conpty-ask-${process.pid}`;
    const PASSWORD = "Xk9!vaLid-Probe7";
    let pty: INodePty | null = null;
    let annuaireJoignable = false;

    beforeAll(async () => {
      const mod: unknown = createRequire(import.meta.url)("node-pty");
      assert.ok(
        isNodePty(mod),
        "NF_RUN_CONPTY=1 exige node-pty (npm i --no-save node-pty)",
      );
      pty = mod;
      const r = await runCli(["security:user:list", "--json"], CLI_TIMEOUT_MS);
      annuaireJoignable = r.code === 0;
    });

    afterAll(async () => {
      if (!annuaireJoignable) return;
      await runCli(["security:user:delete", LOGIN, "--yes"], CLI_TIMEOUT_MS);
    });

    function kill(s: IConptySession | null): void {
      if (s !== null && !s.done) s.pty.kill();
    }

    it("node-pty : ask() répondu au clavier — saisie, secret masqué, flèche et Espace", async () => {
      let s: IConptySession | null = null;
      try {
        s = startConpty(pty as INodePty, [ASK_FIXTURE, DIST]);
        await answerAccount(s, {
          name: /Nom du compte/,
          login: "alice",
          password: PASSWORD,
        });
        await conptyWaitFor(s, /Rôles/);
        // ↓ puis Espace : coche ROLE_ADMIN — la console traduit les touches.
        s.pty.write("\x1b[B");
        s.pty.write(" ");
        await conptyWaitFor(s, /◉ ROLE_ADMIN/);
        s.pty.write("\r");
        const code = await s.exited;
        const text = await conptyText(s);
        assert.strictEqual(code, 0, `réponses au clavier\n${text}`);
        assert.match(
          text,
          /RÉSULTAT \{"name":"alice","length":16,"roles":\["ROLE_USER","ROLE_ADMIN"\]\}/,
          text,
        );
        assert.ok(
          !s.raw.join("").includes(PASSWORD),
          "le secret n'est jamais écrit à la console",
        );
      } finally {
        kill(s);
      }
    });

    it("node-pty : Ctrl+C sur le secret sort en 130, sans résultat", async () => {
      let s: IConptySession | null = null;
      try {
        s = startConpty(pty as INodePty, [ASK_FIXTURE, DIST]);
        await conptyWaitFor(s, /Nom du compte/);
        s.pty.write("bob");
        await conptyWaitFor(s, /Nom du compte.*bob/);
        s.pty.write("\r");
        await conptyWaitFor(s, /Mot de passe de « bob »/);
        // En mode brut, Ctrl+C est une TOUCHE : sans lui, la console
        // tuerait le processus (code ≠ 130) au lieu de l'annuler.
        s.pty.write("\x03");
        const code = await s.exited;
        const text = await conptyText(s);
        assert.strictEqual(code, 130, `annulée = 130\n${text}`);
        assert.doesNotMatch(text, /RÉSULTAT/, text);
      } finally {
        kill(s);
      }
    });

    it("node-pty : Échap SEUL annule les cases à cocher — sortie 130, sans résultat", async () => {
      let s: IConptySession | null = null;
      try {
        s = startConpty(pty as INodePty, [ASK_FIXTURE, DIST]);
        await answerAccount(s, {
          name: /Nom du compte/,
          login: "carol",
          password: PASSWORD,
        });
        await conptyWaitFor(s, /Rôles/);
        // ↓ d'abord : la console vient de livrer une séquence qui COMMENCE
        // par Échap. L'Échap seul qui suit doit encore se lire comme une
        // touche (délai du décodeur), et non attendre la suite d'une séquence.
        s.pty.write("\x1b[B");
        s.pty.write(" ");
        await conptyWaitFor(s, /◉ ROLE_ADMIN/);
        s.pty.write("\x1b");
        const code = await s.exited;
        const text = await conptyText(s);
        assert.strictEqual(code, 130, `Échap = annulée = 130\n${text}`);
        assert.doesNotMatch(text, /RÉSULTAT/, text);
      } finally {
        kill(s);
      }
    });

    it("node-pty, avec annuaire : security:user:add répondu au clavier", async (ctx) => {
      if (!annuaireJoignable) ctx.skip();
      let s: IConptySession | null = null;
      try {
        s = startConpty(pty as INodePty, [BIN, "security:user:add"]);
        await answerAccount(s, {
          name: /Identifiant \(login\) du compte/,
          login: LOGIN,
          password: PASSWORD,
        });
        await conptyWaitFor(s, new RegExp(`Rôles de « ${LOGIN} »`));
        s.pty.write("\r");
        const code = await s.exited;
        const text = await conptyText(s);
        assert.strictEqual(code, 0, `création au clavier\n${text}`);
        assert.match(text, new RegExp(`✓ compte créé.*${LOGIN}`), text);
        assert.ok(
          !s.raw.join("").includes(PASSWORD),
          "le mot de passe n'est jamais écrit à la console",
        );
      } finally {
        kill(s);
      }
    });

    it("node-pty, avec annuaire : Ctrl+C dans security:user:add sort en 130", async (ctx) => {
      if (!annuaireJoignable) ctx.skip();
      let s: IConptySession | null = null;
      const login = `${LOGIN}-annule`;
      try {
        s = startConpty(pty as INodePty, [BIN, "security:user:add", login]);
        await conptyWaitFor(s, new RegExp(`Mot de passe de « ${login} »`));
        s.pty.write("\x03");
        const code = await s.exited;
        assert.strictEqual(code, 130, `annulée = 130\n${await conptyText(s)}`);
        const liste = await runCli(
          ["security:user:list", "--json"],
          CLI_TIMEOUT_MS,
        );
        assert.ok(!liste.stdout.includes(login), "aucun compte créé");
      } finally {
        kill(s);
      }
    });
  },
);
