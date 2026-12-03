import {
  openSync,
  closeSync,
  fstatSync,
  mkdirSync,
  readFileSync,
  readSync,
  writeSync,
} from "node:fs";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { stripVTControlCharacters } from "node:util";
import { spawn } from "node:child_process";
import https from "node:https";
import http from "node:http";
import { SysExit } from "../../cli/sysexits";
import { DELEGATED_ENV } from "../../bin/resolveLocalCli";
import {
  clearRuntimeState,
  detachedLogFile,
  launchPorts,
  discoverDevProcesses,
  discoverDevProcessesDetailed,
  processSubtree,
  terminateDevProcesses,
  probePorts,
  readRuntimeState,
  detectPortShift,
  signalChildTree,
  type HeldChild,
  splitByProject,
  formatForeignRuntimes,
  type PortState,
} from "./devProcess";
import { extractSkippedModules, waitBootVerdict } from "./bootVerdict";

/**
 * Lancement DÉTACHÉ d'un runtime Nodefony (`nodefony development --detach`) —
 * absorbe l'expérience du script `start.sh` du skill dans le framework :
 * spawn détaché + attente de readiness + health check + code de sortie sémantique.
 *
 * Pur outillage de process (spawn + sonde ports + log file) : AUCUN boot kernel dans
 * le process appelant → exécuté par le fast-path standalone de `CliKernel.start`
 * (même famille que `status`/`stop`). Le kill préalable n'est PAS dupliqué ici :
 * le child le porte nativement (`singleInstance.ts#SingleInstanceLock.claim` dev balaie les résiduels ;
 * prod/cluster refuse fail-loud un runtime concurrent).
 *
 * Fail-fast SANS heuristique fragile : contrairement au script (détection « log figé
 * 20 s » → faux TIMEOUT pendant un rebuild turbo légitime), on n'observe que des
 * signaux SÛRS — process mort (exit code) OU plafond global dépassé. Un boot lent
 * qui rebuilde reste un boot sain tant que le process vit.
 */

/** Options du détacheur, parsées d'argv (cf {@link parseDetachArgs}). */
export interface DetachedStartOptions {
  /** Ligne de spawn complète — injectable pour les tests. */
  spawnCmd: string;
  spawnArgs: string[];
  /** Répertoire de travail du child (défaut `process.cwd()`). */
  cwd?: string | undefined;
  /** Fichier de log du runtime détaché (stdout+stderr du child). */
  logFile: string;
  /** Plafond d'attente de readiness en secondes (défaut 120). */
  waitSec?: number | undefined;
  /** Ports dont l'écoute signe la readiness (défaut `launchPorts()`). */
  ports?: number[] | undefined;
  /** Path d'un GET de santé post-listen (best-effort, jamais bloquant). */
  healthPath?: string | undefined;
  /**
   * Déclarer prêt un runtime dont le boot est DÉGRADÉ (cf `ParsedDetachArgs`).
   * Défaut `false` : un module déclaré et non chargé est un échec de readiness.
   */
  allowDegraded?: boolean | undefined;
  /** Callback de progression (une ligne ~toutes les 5 s). */
  onProgress?: ((msg: string) => void) | undefined;
  /** Variables d'env additionnelles pour le child. */
  env?: Record<string, string> | undefined;
  /**
   * Horloge du plafond `waitSec`, en ms (défaut `Date.now`) — injectable pour
   * éprouver l'échéance sans attendre.
   */
  now?: (() => number) | undefined;
  /** Pause entre deux sondes (défaut : minuteur natif) — injectable en test. */
  delay?: ((ms: number) => Promise<unknown>) | undefined;
}

/** Résultat du lancement détaché. */
export interface DetachedStartResult {
  ok: boolean;
  /** PID du process détaché (leader de groupe), `null` si le spawn a échoué. */
  pid: number | null;
  /** Code de sortie sémantique pour le process appelant (sysexits). */
  exitCode: number;
  /** État final des ports sondés. */
  ports: PortState[];
  logFile: string;
  /** Résultat du health check (`"200"`, `"skipped (…)"`), absent si non demandé. */
  health?: string | undefined;
  /**
   * Ports DEMANDÉS par la config quand l'app a dû glisser ailleurs
   * (`servers.portPolicy: "auto"`), absent sinon. Un décalage tu en silence est la
   * cause n°1 des « tout répond 404 » : le client garde le port de sa config et
   * tombe sur le serveur du voisin, qui lui répond très bien — mais autre chose.
   */
  desiredPorts?: number[] | undefined;
  /**
   * Modules que le boot a IGNORÉS (`nom — motif`), lus dans le journal du runtime.
   * Renseigné quand la readiness est refusée pour boot dégradé : sans ces noms, le
   * refus serait un « dégradé » sans coupable, aussi muet que le silence qu'il
   * remplace.
   */
  modulesSkipped?: string[];
  /** Cause de l'échec (`ok: false`) — diagnostic humain. */
  reason?: string;
  /** Dernières lignes du log (strip ANSI) pour le diagnostic d'échec. */
  logTail?: string[];
}

/** Options des flags détacheur reconnues dans argv. */
export interface ParsedDetachArgs {
  detach: boolean;
  waitSec: number;
  healthPath?: string | undefined;
  logFile?: string | undefined;
  /**
   * Accepter un boot DÉGRADÉ (un module du manifeste ignoré) comme « prêt ».
   *
   * Le défaut est NON, et c'est le contrat même de la readiness : une application
   * amputée d'un module qu'elle DÉCLARE ne peut pas servir ce qu'on lui demandera,
   * et un orchestrateur ne doit pas lui envoyer de trafic. Le drapeau existe pour
   * qui l'assume — un module optionnel absent d'un décor donné — mais la décision
   * s'écrit alors, elle ne se subit plus en silence.
   */
  allowDegraded: boolean;
  /** argv à relayer au child (flags détacheur STRIPPÉS — anti-récursion). */
  relayArgs: string[];
}

/** Marqueur env anti-récursion : posé sur le child pour couper tout re-détachement. */
export const DETACH_CHILD_ENV = "NF_DETACH_CHILD";

/**
 * Environnement du child détaché — hérité du parent, MOINS ce qui ne se
 * transmet pas.
 *
 * `DELEGATED_ENV` est une garde **anti-boucle de process** : le CLI global la
 * pose sur lui-même juste avant de charger le CLI de l'application, pour que
 * celui-ci exécute au lieu de redéléguer à l'infini. Elle décrit donc un état
 * du process COURANT, pas une intention à propager.
 *
 * La transmettre au child était une panne silencieuse, et coûteuse à lire : le
 * child était relancé sur le binaire d'ENTRÉE — `argv[1]` désignait alors le
 * CLI global — et la garde héritée lui interdisait précisément la délégation
 * qui l'aurait renvoyé vers le CLI de l'application. Depuis
 * `alignArgvWithDelegate`, `argv[1]` désigne le CLI RÉELLEMENT exécuté, donc
 * celui de l'application : le child repart au bon endroit même si la garde
 * voyage. Les deux protections restent, et ce n'est pas de la ceinture et des
 * bretelles — un `argv[1]` aligné ne sert à rien si la garde interdit la
 * délégation, et l'inverse est vrai aussi. Le framework du CLI global bootait alors
 * l'application locale. Mesuré sur une application installée depuis les
 * tarballs : **un seul module chargé sur huit**, puis « profil serveur mais
 * aucun serveur en écoute » — un diagnostic qui ne parle jamais de délégation.
 * Invisible en monorepo lié, où les deux CLI sont le même code.
 *
 * Le child repart donc du binaire d'entrée SANS la garde : il refait le chemin
 * complet du parent, redélègue de lui-même, et exécute le CLI de l'application.
 *
 * @param parent - environnement du process appelant (`process.env`).
 * @param extra - variables propres au lancement (cf `DetachedStartOptions.env`).
 * @returns l'environnement à passer au child.
 */
export function childEnv(
  parent: NodeJS.ProcessEnv,
  extra?: Record<string, string>,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...parent,
    ...extra,
    [DETACH_CHILD_ENV]: "1",
  };
  delete env[DELEGATED_ENV];
  return env;
}

/**
 * Drapeaux `node` qui TIENNENT un port — les seuls à ne pas suivre le child.
 *
 * Tout le reste de `process.execArgv` doit le suivre : `--expose-gc`,
 * `--max-old-space-size`, `--import`, `--loader`… Un runtime lancé
 * `node --expose-gc bin/nodefony production --detach` obtenait sinon un serveur SANS
 * ce drapeau, et toute sonde mémoire y devenait un no-op parfaitement muet — le
 * banc mesurait alors le déchet en attente de collecte au lieu du heap retenu.
 *
 * L'inspection fait exception parce que le parent est encore VIVANT pendant que
 * l'enfant démarre (il attend sa readiness) : hériter le même port d'inspection tue
 * l'enfant sur une adresse déjà prise, et le diagnostic ne parle jamais de débogueur.
 */
const PORT_HOLDING_FLAGS = /^--(inspect|debug)(-brk|-port|-publish-uid)?(=|$)/u;

/**
 * Drapeaux `node` à transmettre au runtime détaché.
 *
 * Fonction PURE — c'est ce qui permet de l'éprouver sans lancer de process.
 *
 * @param parentExecArgv - `process.execArgv` du lanceur.
 * @returns les drapeaux à replacer devant le binaire du child.
 */
export function childExecArgv(parentExecArgv: string[]): string[] {
  return parentExecArgv.filter((a) => !PORT_HOLDING_FLAGS.test(a));
}

/** Fenêtre de tick de la boucle d'attente (ms). */
const TICK_MS = 500;

/** Cadence de la ligne de progression pendant l'attente (ms). */
const PROGRESS_MS = 5000;

/**
 * Octets lus en fin de journal pour retrouver la phase courante : de quoi
 * couvrir les quarante dernières lignes d'un boot bavard, sans relire le
 * fichier entier toutes les cinq secondes.
 */
const PHASE_TAIL_BYTES = 16 * 1024;

/** Nombre de lignes de log remontées au diagnostic d'échec. */
const TAIL_LINES = 10;

/**
 * Fenêtre laissée au verdict de boot pour se STABILISER (ms).
 *
 * Les ports TCP acceptent avant que les modules soient debout : sonder trop tôt
 * rendrait « dégradé » sur une application saine, c'est-à-dire une alarme qu'on
 * apprend à ignorer.
 */
const DEGRADED_SETTLE_MS = 3000;

/**
 * Parse les flags du détacheur depuis argv (après node + bin) et STRIP ces flags
 * des args relayés au child — un `--detach` relayé re-détacherait à l'infini.
 * Fonction PURE (testable sans process).
 *
 * @param args - `process.argv.slice(2)`.
 */
export function parseDetachArgs(args: string[]): ParsedDetachArgs {
  const relayArgs: string[] = [];
  let detach = false;
  let waitSec = 120;
  let healthPath: string | undefined;
  let logFile: string | undefined;
  let allowDegraded = false;
  // La valeur d'une option se lit dans l'argument SUIVANT seulement s'il n'est
  // pas lui-même une option : `--wait --health /readyz` avalait `--health` comme
  // valeur de `--wait` — le contrôle de santé disparaissait sans un mot, et
  // `/readyz` partait au runtime comme un argument.
  const valueAt = (i: number): string | undefined => {
    const next = args.at(i + 1);
    return next !== undefined && !next.startsWith("-") ? next : undefined;
  };
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === undefined) break;
    if (a === "--detach") {
      detach = true;
    } else if (a === "--allow-degraded") {
      allowDegraded = true;
    } else if (a === "--wait" || a.startsWith("--wait=")) {
      // `--wait` NU est la forme documentée (délai par défaut) : il ne consomme
      // l'argument suivant que si c'est un nombre de secondes.
      let v: string | undefined;
      if (a.includes("=")) v = a.split("=")[1] ?? "";
      else if (/^\d+$/u.test(args[i + 1] ?? "")) v = args[++i];
      const n = Number.parseInt(v ?? "", 10);
      if (Number.isInteger(n) && n > 0) waitSec = n;
    } else if (a === "--health" || a.startsWith("--health=")) {
      if (a.includes("=")) healthPath = a.split("=")[1] ?? "";
      else if (valueAt(i) !== undefined) healthPath = args[++i];
    } else if (a === "--log" || a.startsWith("--log=")) {
      if (a.includes("=")) logFile = a.split("=")[1] ?? "";
      else if (valueAt(i) !== undefined) logFile = args[++i];
    } else {
      relayArgs.push(a);
    }
  }
  return { detach, waitSec, healthPath, logFile, allowDegraded, relayArgs };
}

/** `true` si l'invocation demande un lancement détaché (et n'est PAS déjà le child). */
export function isDetachRequested(args: string[]): boolean {
  return args.includes("--detach") && process.env[DETACH_CHILD_ENV] !== "1";
}

/** Contenu brut du journal, ou chaîne vide s'il est illisible. */
function readLog(logFile: string): string {
  try {
    return readFileSync(logFile, "utf8");
  } catch {
    return "";
  }
}

/** Dernières lignes non vides d'un fichier de log, ANSI strippé (diagnostic). */
function tailLog(logFile: string, n = TAIL_LINES): string[] {
  try {
    return stripVTControlCharacters(readFileSync(logFile, "utf8"))
      .split("\n")
      .filter((l) => l.trim().length > 0)
      .slice(-n);
  } catch {
    return [];
  }
}

/**
 * Fin d'un fichier de log, décodée — au plus `bytes` octets, la première ligne
 * (tronquée par la coupe) retirée. Le journal d'un boot grossit sans cesse : le
 * relire en entier à chaque ligne de progression coûtait d'autant plus que le
 * boot était lent.
 */
function readLogEnd(logFile: string, bytes: number): string {
  let fd: number | undefined;
  try {
    fd = openSync(logFile, "r");
    const size = fstatSync(fd).size;
    const start = Math.max(0, size - bytes);
    const chunk = new Uint8Array(size - start);
    const read = readSync(fd, chunk, 0, chunk.length, start);
    const text = new TextDecoder().decode(chunk.subarray(0, read));
    return start === 0 ? text : text.slice(text.indexOf("\n") + 1);
  } catch {
    return "";
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

/** Dernière ligne de phase du DevSupervisor (`[dev] …`) pour la progression. */
function lastPhaseLine(logFile: string): string {
  const lines = stripVTControlCharacters(
    readLogEnd(logFile, PHASE_TAIL_BYTES),
  ).split("\n");
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i] ?? "";
    if (line.startsWith("[dev]")) return line.slice(0, 70);
  }
  return "";
}

/**
 * GET de santé best-effort après readiness des ports : https insecure sur le DERNIER
 * port (convention dev : TLS), fallback http sur le premier. 2 tentatives (le watch
 * peut occuper l'event loop juste après le boot) — n'échoue JAMAIS le lancement :
 * les ports écoutent déjà, un health raté = information, pas un verdict.
 */
function probeHealth(ports: number[], healthPath: string): Promise<string> {
  const tlsPort = ports[ports.length - 1];
  const plainPort = ports[0];
  const attempt = (
    useTls: boolean,
    tries: number,
    resolve: (v: string) => void,
  ): void => {
    const mod = useTls ? https : http;
    const req = mod.request(
      {
        hostname: "127.0.0.1",
        port: useTls ? tlsPort : plainPort,
        path: healthPath,
        // Validation désactivée À DESSEIN, et l'analyse statique la signale à
        // raison — la réponse ici est qu'il n'y a aucune identité à vérifier :
        // la sonde parle en boucle locale au process qu'on VIENT de lancer, dont
        // le certificat de développement est auto-signé par construction. Elle
        // ne lit qu'un code de statut, jamais un contenu. Exiger une autorité
        // rendrait le démarrage détaché impossible sans une PKI, c'est-à-dire
        // pour une garantie que ce chemin ne peut pas offrir.
        rejectUnauthorized: false,
        timeout: 4000,
      },
      (res) => {
        res.resume();
        resolve(String(res.statusCode));
        req.destroy();
      },
    );
    const retry = (why: string): void => {
      if (useTls) {
        attempt(false, tries, resolve); // fallback http (serveur non-TLS)
      } else if (tries > 1) {
        setTimeout(() => attempt(true, tries - 1, resolve), 1500);
      } else {
        resolve(`skipped (${why}) — servers listen OK`);
      }
    };
    req.on("error", (e: NodeJS.ErrnoException) => {
      if (e.code !== "ECONNRESET") retry(`ERR ${e.code}`);
    });
    req.on("timeout", () => {
      req.destroy();
      retry("TIMEOUT");
    });
    req.end();
  };
  return new Promise((resolve) => attempt(true, 2, resolve));
}

/**
 * Spawn le runtime détaché puis attend sa readiness (AU MOINS UN port en écoute).
 *
 * « Au moins un » et pas « tous » : la liste de ports est une CONVENTION du parent
 * (défaut `[5151, 5152]`), pas la topologie réelle de l'app — une app `https: false`
 * n'ouvrira JAMAIS 5152 et un « tous » l'attendrait à vie (faux négatif, vécu).
 * L'état COMPLET port par port reste dans `ports` du résultat (fail-loud : un port
 * attendu fermé est VISIBLE dans le récap, il ne bloque juste pas la readiness).
 *
 * Signaux d'échec (fail-fast, cf en-tête du module) :
 * - le child MEURT avant la readiness → `EX_UNAVAILABLE` + exit code du child + tail log ;
 * - plafond `waitSec` dépassé → group-kill du child (pas de runtime zombie à moitié
 *   booté) + `EX_UNAVAILABLE` + tail log.
 *
 * @returns résultat structuré — l'appelant décide du rendu et du `process.exit`.
 */
export async function launchDetached(
  opts: DetachedStartOptions,
): Promise<DetachedStartResult> {
  // Les ports de CE lancement (`launchPorts`), dans le projet du child et avec
  // l'environnement qu'il recevra — pas ceux d'un runtime voisin déjà en marche.
  const ports =
    opts.ports ??
    launchPorts(opts.cwd ?? process.cwd(), { ...process.env, ...opts.env });
  const waitSec = opts.waitSec ?? 120;
  const logFile = path.resolve(opts.cwd ?? process.cwd(), opts.logFile);
  const progress = opts.onProgress ?? (() => {});

  // ─── Pre-flight : ports LIBRES avant spawn ────────────────────────────────
  // La readiness = « ports en écoute » sans notion de propriétaire : un runtime
  // préexistant sur ces ports rendrait un FAUX READY (vécu : le child refuse via
  // son garde single-instance et meurt, la sonde voit les ports du VIEUX serveur
  // et sort UP). Refuser AVANT de spawner — même verdict que le garde du child,
  // mais côté parent, avec le bon exit code.
  const cwd = opts.cwd ?? process.cwd();
  const preflight = await probePorts(ports);
  const busy = preflight.filter((p) => p.listening);
  // `foreignBusy` : les ports pris ne le sont PAS par nous. Depuis
  // `servers.portPolicy: "auto"`, ce n'est plus un motif de refus — l'enfant
  // glissera sur des ports libres et les publiera. En revanche la readiness ne
  // doit alors JAMAIS se fier à une sonde de port : elle verrait le serveur du
  // voisin écouter et sortirait un FAUX READY.
  let foreignBusy = false;
  if (busy.length > 0) {
    // QUI occupe ? Nommer le PROJET occupant (multi-app sur un poste de dev) :
    // le dev sait immédiatement où agir — jamais un « port pris » sans réponse.
    let mineRunning = false;
    let who = "";
    try {
      const { mine, foreign } = splitByProject(discoverDevProcesses(), cwd);
      mineRunning = mine.length > 0;
      if (foreign.length > 0) {
        who =
          " — occupés par un AUTRE projet Nodefony :\n" +
          formatForeignRuntimes(foreign).join("\n");
      }
    } catch {
      /* introspection best-effort — le verdict ci-dessous ne dépend que de `mine` */
    }
    if (mineRunning) {
      // CE projet tourne déjà : c'est un vrai doublon, et aucun repli de port ne
      // le rendra légitime (single-instance). Refus, comme avant.
      return {
        ok: false,
        pid: null,
        exitCode: SysExit.UNAVAILABLE,
        ports: preflight,
        logFile,
        reason:
          `port(s) déjà en écoute : ${busy.map((p) => p.port).join(", ")} — ` +
          `un runtime de CE projet tourne déjà (nodefony status · nodefony stop)`,
      };
    }
    foreignBusy = true;
    progress(
      `ports ${busy.map((p) => p.port).join(", ")} déjà pris${who}\n` +
        `   → si sa politique l'autorise (servers.portPolicy: "auto", défaut hors ` +
        `production) cette app glissera sur les premiers ports libres ; sinon le ` +
        `démarrage sera refusé`,
    );
  }
  // Le state file d'un run précédent ne doit pas signer la readiness du nôtre.
  clearRuntimeState(cwd);

  // Standalone : aucun Kernel n'a garanti `tmp/` ici (contrairement au boot) —
  // le dossier du log peut ne pas exister sur un checkout/pod frais.
  mkdirSync(path.dirname(logFile), { recursive: true });
  const out = openSync(logFile, "w");
  const child = spawn(opts.spawnCmd, opts.spawnArgs, {
    cwd: opts.cwd ?? process.cwd(),
    stdio: ["ignore", out, out],
    detached: true,
    env: childEnv(process.env, opts.env),
  });
  // Le fd parent est dupliqué dans le child au spawn → on referme le nôtre (sinon
  // fuite d'un fd par lancement dans le process appelant). Une seule fois, quel
  // que soit l'event qui arrive (spawn OU error de spawn).
  let fdClosed = false;
  const closeFd = (): void => {
    if (!fdClosed) {
      fdClosed = true;
      closeSync(out);
    }
  };
  child.once("spawn", closeFd);
  child.once("error", closeFd);
  child.unref();

  // Posés par le callback `exit` : `as` empêche le compilateur de les figer
  // à leur valeur initiale.
  let exited = false as boolean;
  let exitCode = null as number | null;
  // Relecture APRÈS un `await` : le rétrécissement du test précédent ne vaut plus.
  const hasExited = (): boolean => exited;
  child.once("exit", (code) => {
    exited = true;
    exitCode = code;
  });
  child.once("error", () => {
    exited = true;
  });

  // Le plafond se compte en TEMPS, jamais en tours : chaque tour paie ses
  // sondes (ports, state file, santé) en plus de sa pause, et un compte de
  // tours laissait `--wait 120` durer bien au-delà de 120 s — en affichant un
  // écoulé faux pour la même raison.
  const now = opts.now ?? Date.now;
  const pause = opts.delay ?? sleep;
  const startedAt = now();
  const deadline = startedAt + waitSec * 1000;
  let nextProgressAt = startedAt + PROGRESS_MS;
  // Ports RÉELLEMENT sondés : ceux du state file dès que l'enfant l'a publié
  // (seule source exacte si un repli a décalé l'écoute), la convention sinon.
  let watched = ports;
  for (;;) {
    if (exited) {
      return {
        ok: false,
        pid: child.pid ?? null,
        exitCode: SysExit.UNAVAILABLE,
        ports: await probePorts(watched),
        logFile,
        reason: `process mort avant la readiness (exit ${exitCode ?? "?"})`,
        logTail: tailLog(logFile),
      };
    }
    // L'enfant a-t-il publié sa topologie ? (Il le fait dès que ses serveurs
    // écoutent.) On ne se fie qu'à un state file dont le process est VIVANT.
    const state = readRuntimeState(cwd);
    const published = state !== null && state.ports.length > 0;
    if (published) watched = state.ports;
    // 🔴 L'enfant écoute-t-il sur un port qu'un AUTRE serveur servait DÉJÀ ?
    //
    // « Le port est pris » et « le bind échoue » ne sont pas la même chose, et
    // c'est le piège : un serveur lié à `127.0.0.1:P` n'empêche pas, sur les
    // noyaux BSD (macOS), un second de prendre `0.0.0.0:P` — le bind RÉUSSIT,
    // donc il n'y a ni `EADDRINUSE`, ni glissement, ni refus de `portPolicy:
    // "strict"`. Les deux écoutent, et c'est le socket le PLUS SPÉCIFIQUE qui
    // reçoit le trafic de la boucle locale : notre enfant, publié « en écoute
    // sur P », est injoignable là où tout le monde l'appellera.
    //
    // Vécu, et coûteux : la suite de bout en bout d'une application générée a
    // interrogé le serveur du voisin et rendu trois `404` qui accusaient les
    // routes mesurées. Un faux READY qui parle de code, pas de décor.
    //
    // On ne peut pas départager deux serveurs par une sonde TCP — elle dit
    // « quelqu'un répond », jamais « qui ». Ce qu'on SAIT en revanche, c'est
    // qu'un port publié par l'enfant figurait déjà parmi les ports occupés
    // AVANT son spawn : l'ambiguïté est établie, et on refuse plutôt que de
    // certifier. Le refus est franc et récupérable (relancer une fois le voisin
    // arrêté) ; le faux READY, lui, envoie chercher un défaut qui n'existe pas.
    const contested = published
      ? state.ports.filter((p) => busy.some((b) => b.port === p))
      : [];
    if (contested.length > 0) {
      if (child.pid) {
        try {
          signalChildTree(child, "SIGKILL");
        } catch {
          /* déjà mort */
        }
      }
      return {
        ok: false,
        pid: child.pid ?? null,
        exitCode: SysExit.UNAVAILABLE,
        ports: await probePorts(watched),
        logFile,
        reason:
          `port(s) ${contested.join(", ")} SERVIS PAR DEUX serveurs — un autre ` +
          `programme les écoutait déjà avant ce démarrage, et cette app a pu s'y ` +
          `lier quand même (adresses d'écoute différentes : boucle locale contre ` +
          `toutes interfaces). Le trafic local irait à l'autre : cette app serait ` +
          `injoignable là où on l'appelle.\n` +
          `  → libérer le port (nodefony status · nodefony stop), OU donner le sien ` +
          `à cette app (NF_PORT), OU la laisser en prendre un libre (NF_PORT=0)`,
        logTail: tailLog(logFile),
      };
    }
    const states = await probePorts(watched);
    const up = states.filter((p) => p.listening).length;
    // Un port qui écoute ne prouve rien tant qu'un AUTRE projet en tient : ce
    // serait SON serveur qu'on verrait. Dans ce cas la readiness EXIGE le state
    // file (la seule preuve que c'est bien NOTRE enfant qui répond).
    const trustworthy = published || !foreignBusy;
    // `!exited` re-vérifié APRÈS la sonde : des ports up + un child mort entre
    // les deux checks = jamais un READY (ceinture du pre-flight ci-dessus).
    if (up > 0 && trustworthy && !hasExited()) {
      const health = opts.healthPath
        ? await probeHealth(watched, opts.healthPath)
        : undefined;
      // Des ports qui écoutent ne disent pas que l'application est ENTIÈRE. Un
      // module du manifeste qui n'a pas chargé est écarté en fail-soft — ce qui
      // est juste, sans quoi un module en masquerait N — mais le boot poursuit,
      // les serveurs montent, et TOUTES les routes de ce module rendent 404. Rien
      // ne le disait ici : le mode détaché est précisément celui qui n'a pas de
      // superviseur pour le journaliser, et c'est celui que sert la production.
      //
      // Le verdict vient du runtime lui-même (`livez`), et il n'est jamais déduit :
      // muet ou pas encore stabilisé, il ne conclut pas — une sonde qui ne répond
      // pas ne doit ni bloquer un démarrage, ni le certifier.
      const degraded = opts.allowDegraded
        ? null
        : await waitBootVerdict(
            watched[0],
            // La fenêtre de stabilisation ne repousse pas le plafond.
            Math.min(DEGRADED_SETTLE_MS, Math.max(0, deadline - now())),
          );
      if (degraded === true) {
        const skipped = extractSkippedModules(readLog(logFile));
        // Pas de runtime à moitié debout laissé derrière : l'appelant a reçu un
        // échec, il n'appellera pas l'arrêt. Même geste que le plafond dépassé.
        await abortDetachedRuntime(child);
        return {
          ok: false,
          pid: child.pid ?? null,
          exitCode: SysExit.UNAVAILABLE,
          ports: states,
          logFile,
          modulesSkipped: skipped,
          reason:
            "boot DÉGRADÉ — l'application a démarré SANS " +
            (skipped.length > 0
              ? `${skipped.length} module(s) de son manifeste : ${skipped.join(" · ")}`
              : "au moins un module de son manifeste") +
            ". Leurs routes répondront 404. Corrige, ou assume avec --allow-degraded.",
          logTail: tailLog(logFile),
        };
      }
      // Le runtime a-t-il dû GLISSER ? (`portPolicy: "auto"` sur des ports pris.)
      // Un glissement tu envoie le client sur le port de sa config — donc chez le
      // voisin, qui répond 404 à tout : le décalage doit être DIT, pas déduit.
      // La comparaison est celle de `detectPortShift`, et pas une seconde écrite
      // ici : deux copies d'une même règle divergent sans que rien ne le dise.
      const shift = detectPortShift(state);
      return {
        ok: true,
        pid: child.pid ?? null,
        exitCode: SysExit.OK,
        ports: states,
        logFile,
        health,
        desiredPorts: shift ? [...shift.desired] : undefined,
      };
    }
    const t = now();
    if (t >= deadline) break;
    // Progression ~toutes les 5 s, avec la phase courante du superviseur si visible.
    if (t >= nextProgressAt) {
      nextProgressAt = t + PROGRESS_MS;
      const phase = lastPhaseLine(logFile);
      const elapsed = Math.round((t - startedAt) / 1000);
      progress(
        `booting (${up}/${watched.length} ports, ${elapsed}s)${phase ? ` — ${phase}` : ""}`,
      );
    }
    await pause(Math.min(TICK_MS, deadline - t));
  }

  // Plafond dépassé : pas de runtime zombie à moitié booté.
  await abortDetachedRuntime(child);
  return {
    ok: false,
    pid: child.pid ?? null,
    exitCode: SysExit.UNAVAILABLE,
    ports: await probePorts(ports),
    logFile,
    reason: `readiness non atteinte après ${waitSec}s — runtime tué (group-kill)`,
    logTail: tailLog(logFile),
  };
}

/**
 * Arrête TOUT ce qu'un démarrage détaché a lancé — l'arbre, pas seulement le groupe.
 *
 * Un `SIGKILL` au groupe du process lancé ne suffit pas : en développement, ce
 * process est le superviseur, qui démarre son serveur dans un groupe À LUI. Tué
 * sans préavis, il ne l'arrête pas, et le serveur orphelin garde les ports —
 * l'appelant, qui a reçu un échec, n'appellera jamais `stop`, et le run suivant
 * échoue sur « port occupé ». On relève donc l'arbre (découverte de `stop`) et on
 * l'arrête par la MÊME implémentation que `nodefony stop` (SIGTERM aux racines,
 * puis SIGKILL un à un des récalcitrants). Découverte impossible (Windows, `ps`
 * absent) : le group-kill reste le repli — sous Windows il suit l'arbre, tant
 * que le process lancé vit : sorti, son PID a pu être réattribué, et rien ne
 * lui est plus envoyé.
 *
 * @param child - process lancé par le démarrage détaché (sa poignée, pas son PID)
 */
async function abortDetachedRuntime(child: HeldChild): Promise<void> {
  const pid = child.pid;
  if (typeof pid !== "number") return;
  const discovery = discoverDevProcessesDetailed({});
  const tree = discovery.supported ? processSubtree(pid, discovery.procs) : [];
  if (tree.length > 0) await terminateDevProcesses(tree);
  // Ceinture : la racine peut échapper au relevé (titre non reconnu), son
  // groupe est tué quoi qu'il arrive — un groupe déjà vide ne coûte rien.
  signalChildTree(child, "SIGKILL");
}

/**
 * Point d'entrée du fast-path standalone (`CliKernel.start`) : parse argv, lance le
 * runtime détaché, rend le rapport sur stdout et retourne le code de sortie.
 *
 * @param argv - `process.argv` complet (node + bin + args).
 * @returns code de sortie sémantique (`EX_OK` / `EX_UNAVAILABLE` / `EX_USAGE`).
 */
export async function runDetachedStart(argv: string[]): Promise<number> {
  const entry = argv[1];
  if (entry === undefined) {
    throw new Error("runDetachedStart : argv sans script d'entrée");
  }
  const parsed = parseDetachArgs(argv.slice(2));
  if (parsed.relayArgs.length === 0) {
    writeSync(1, "--detach exige une commande de runtime (ex: development)\n");
    return SysExit.USAGE;
  }
  const cwd = process.cwd();
  const logFile = parsed.logFile ?? detachedLogFile(cwd);
  const say = (msg: string): void => {
    writeSync(1, `>>> ${msg}\n`);
  };

  say(`SPAWN nodefony ${parsed.relayArgs.join(" ")} (detached)`);
  const result = await launchDetached({
    spawnCmd: process.execPath,
    spawnArgs: [...childExecArgv(process.execArgv), entry, ...parsed.relayArgs],
    cwd,
    logFile,
    waitSec: parsed.waitSec,
    healthPath: parsed.healthPath,
    allowDegraded: parsed.allowDegraded,
    onProgress: (m) => say(`... ${m}`),
  });

  if (!result.ok) {
    say(`FATAL — ${result.reason}`);
    for (const line of result.logTail ?? []) writeSync(1, `  ${line}\n`);
    say(`log complet : ${result.logFile}`);
    return result.exitCode;
  }
  // N'afficher que les ports RÉELLEMENT en écoute — la liste sondée est une
  // convention (5151/5152) : annoncer « 5152 en écoute » sur une app
  // https:false serait un mensonge (vécu : confusion « qui a ouvert 5152 ? »).
  const portsUp = result.ports
    .filter((p) => p.listening)
    .map((p) => p.port)
    .join(" | ");
  say(`READY — ports en écoute : ${portsUp}`);
  // Glissement de ports : le dire FORT. Sans cette ligne, celui qui a écrit 5151
  // dans sa config (ou son test) tape sur le serveur qui occupait le port et
  // reçoit 404 sur TOUTES ses routes — le diagnostic part alors très loin.
  if (result.desiredPorts) {
    say(
      `⚠️  PORTS DÉCALÉS — config ${result.desiredPorts.join(", ")} déjà pris ` +
        `→ cette app écoute sur ${portsUp}. Viser CES ports (nodefony status).`,
    );
  }
  if (result.health !== undefined) say(`HEALTH ${result.health}`);
  say(`UP — PID=${result.pid} | log : ${result.logFile}`);
  say(`arrêt : nodefony stop · état : nodefony status`);
  return result.exitCode;
}
