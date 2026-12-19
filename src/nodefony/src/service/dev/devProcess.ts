import { execFile, spawnSync, type ChildProcess } from "node:child_process";
import { readlink } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import net from "node:net";
import type { INativeErrorFields } from "../../Error";
import path from "node:path";

/**
 * Helpers d'INTROSPECTION des process de développement Nodefony — source de vérité
 * PARTAGÉE entre le superviseur (`DevSupervisor`, écrivain du pidfile) et les
 * commandes de diagnostic (`nodefony status`, `nodefony stop`, lecteurs).
 *
 * 100 % OBSERVATION EXTERNE : pidfile + `ps` + sonde TCP, AUCUN IPC superviseur↔enfant
 * (choix d'architecture). Toute valeur dont la divergence écrivain/lecteur serait un
 * bug (chemin du pidfile, ports surveillés) vit ICI et n'est dupliquée nulle part.
 */

/** Titre de process du superviseur de dev (posé par {@link DevSupervisor.start}). */
export const DEV_SUPERVISOR_TITLE = "nodefony-dev-supervisor";
/** Titre de process du serveur enfant supervisé (posé par `DevCommand` à `onReady`). */
export const DEV_SERVER_TITLE = "nodefony-dev-server";
/** Préfixe de titre des process Vite (`ViteProcessSupervisor`, via `argv0`). */
export const DEV_VITE_PREFIX = "nodefony-vite";

/**
 * Préfixe de titre d'un hôte de service porté (`nodefony-held[<clé>]`). Même
 * valeur que `heldChannel.ts#HELD_HOST_TITLE_PREFIX`, qui le POSE — recopiée,
 * pas importée : ce fichier est chargé tel quel par Node (`scripts/repo/turbo.mjs`),
 * où un import relatif sans extension ne se résout pas. Un test compare les deux.
 */
export const DEV_HELD_PREFIX = "nodefony-held";
/**
 * Titre du serveur prod **mono-process** (`production` ou `cluster` avec `workers:1`,
 * posé par `Prod`/`ClusterCommand.generate`). Espace (≠ tiret de `nodefony-dev-server`)
 * → aucune collision de `String.includes` entre les deux.
 */
export const PROD_SERVER_TITLE = "nodefony server";
/** Préfixe du titre du master cluster (posé par `startClusterMaster`, ex. `nodefony master [cluster 6w]`). */
export const CLUSTER_MASTER_PREFIX = "nodefony master";
/** Préfixe du titre d'un worker cluster (posé par `Prod`/`ClusterCommand.generate`, ex. `nodefony worker 3 [cluster]`). */
export const CLUSTER_WORKER_PREFIX = "nodefony worker";

/**
 * Mode de runtime d'un process Nodefony — la « molette front » (cf modèle 2 molettes).
 * `dev` = superviseur + serveur + Vite (HMR) ; `prod` = serveur mono-process foreground
 * (1 pod) ; `cluster` = master superviseur + N workers. Distingue un `nodefony server`
 * (prod) d'un `nodefony-dev-server` (dev) là où le seul `role` ne suffit pas.
 */
export type RuntimeMode = "dev" | "prod" | "cluster";

/**
 * Rôle d'un process dans la topologie runtime Nodefony (dev OU prod OU cluster).
 * `supervisor`/`master` = superviseurs (0 HTTP) ; `server`/`worker` = servent le HTTP ;
 * `vite` = enfant dev (bundler) ; `held` = hôte d'un service porté par le
 * superviseur (ADR-0030), quel que soit le service.
 */
export type DevProcessRole =
  "supervisor" | "server" | "vite" | "held" | "master" | "worker";

/** Rôles « principaux » (tiennent les ports ou supervisent) — Vite exclu (enfant jetable). */
const PRIMARY_ROLES: ReadonlySet<DevProcessRole> = new Set<DevProcessRole>([
  "supervisor",
  "server",
  "master",
  "worker",
]);

/** Process runtime Nodefony vivant observé via `ps` (sans IPC) — dev, prod ou cluster. */
export interface DevProcessInfo {
  readonly pid: number;
  /** PID du parent (relie l'enfant au superviseur/master, Vite à l'enfant). */
  readonly ppid: number;
  /** Mode runtime du process (dev/prod/cluster) — distingue prod-server de dev-server. */
  readonly mode: RuntimeMode;
  readonly role: DevProcessRole;
  /** Étiquette courte de colonne (`supervisor`, `server`, `vite`). */
  readonly label: string;
  /** Détail optionnel hors colonne (bundles d'une instance Vite : `react+vue`). */
  readonly detail?: string | undefined;
  /** Mémoire résidente en kilo-octets (champ `rss` de `ps`). */
  readonly rssKb: number;
  /** Pourcentage CPU instantané (champ `pcpu` de `ps`). */
  readonly cpu: number;
  /** Durée de vie en secondes (champ `etime` de `ps`, normalisé). */
  readonly uptimeSec: number;
}

/** État de sonde d'un port serveur. */
export interface PortState {
  readonly port: number;
  /** `true` si un service accepte une connexion loopback sur ce port. */
  readonly listening: boolean;
}

/**
 * Chemin du pidfile single-instance du superviseur dev — **source UNIQUE** lue par
 * `status`/`stop` et écrite par le superviseur (divergence = bug : le lecteur ne
 * verrait jamais l'instance). Sous `node_modules/.cache` (déjà gitignoré).
 */
export function devSupervisorPidFile(cwd: string): string {
  return path.join(
    cwd,
    "node_modules",
    ".cache",
    "nodefony",
    "dev-supervisor.pid",
  );
}

/** Ports Nodefony historiques — le point de départ, pas une vérité. */
export const FALLBACK_DEV_PORTS: readonly number[] = [5151, 5152];

/**
 * Dossier des journaux d'une application, relatif à son répertoire — défaut de
 * `log.dir`. SOURCE UNIQUE : le sink fichier du noyau et le journal du runtime
 * détaché y écrivent tous deux.
 */
export const DEFAULT_LOG_DIR = "logs";

/**
 * Journal par défaut d'un runtime lancé avec `--detach` (surchargé par `--log`).
 *
 * Dans le dossier des journaux, pas dans `tmp/` : c'est un journal, qu'on
 * relit après coup — `tmp/` est jetable. Le lanceur détaché court AVANT le
 * démarrage du noyau et ne lit donc pas `log.dir` : un `log.dir` personnalisé
 * ne le déplace pas, `--log` oui.
 *
 * @param cwd - le répertoire de l'application.
 * @returns le chemin absolu du journal.
 */
export function detachedLogFile(cwd: string): string {
  return path.join(cwd, DEFAULT_LOG_DIR, "nodefony-detached.log");
}

/**
 * Chemin du **state file runtime** — le canal par lequel le serveur DIT sur quels
 * ports il écoute VRAIMENT.
 *
 * Il existe parce que le port n'est plus une convention : avec
 * `servers.portPolicy: "auto"`, un port occupé fait glisser l'écoute (5151 → 5153).
 * `status`, `stop` et la readiness `--detach` sondaient `[5151, 5152]` **en dur** —
 * ils deviendraient aveugles à la première app décalée. Le serveur écrit donc ses
 * ports effectifs ici, et les lecteurs les prennent à la source.
 *
 * À côté du pidfile, même dossier déjà gitignoré.
 */
export function runtimeStateFile(
  cwd: string,
  env: Record<string, string | undefined> = process.env,
): string {
  return path.join(runtimeStateDir(cwd, env), "runtime.json");
}

/**
 * Dossier où un runtime PUBLIE son état (ports, disponibilité) — par défaut
 * `node_modules/.cache/nodefony/`, à côté du pidfile.
 *
 * `NF_RUNTIME_STATE_DIR` le déplace, et c'est ce qui permet à DEUX runtimes du
 * même projet de coexister : la suite de bout en bout démarre son propre
 * serveur de production pendant que le serveur de développement tourne. Sur un
 * fichier commun, le second écrasait l'état du premier — `status` décrivait le
 * mauvais serveur, et la suite risquait d'interroger celui du développement si
 * celui-ci se rechargeait pendant le run. Chacun publie désormais chez lui, et
 * chaque lecteur lit l'état du runtime que SON environnement désigne.
 *
 * Seul l'état publié se déplace : le pidfile et le verrou du superviseur restent
 * à leur place, ils appartiennent au serveur de développement.
 *
 * @param cwd - racine du projet ; un chemin relatif dans la variable s'y résout.
 * @param env - l'environnement lu (défaut : `process.env`).
 * @returns le chemin absolu du dossier d'état.
 */
export function runtimeStateDir(
  cwd: string,
  env: Record<string, string | undefined> = process.env,
): string {
  const dir = env.NF_RUNTIME_STATE_DIR;
  return dir
    ? path.resolve(cwd, dir)
    : path.join(cwd, "node_modules", ".cache", "nodefony");
}

/**
 * Chemin du **canal de disponibilité** — par lequel le serveur DIT *qui* retient
 * sa mise en service, et pourquoi.
 *
 * ## Pourquoi un fichier, et pas la sonde HTTP
 *
 * Le serveur publie déjà ce détail sur `/nodefony/kernel/api/livez`, mais
 * **réservé à un appelant authentifié** : les noms décrivent l'architecture
 * interne, et cette route est publique en production. La gradation est
 * délibérée — l'anonyme reçoit un compte, jamais des noms — et l'ouvrir pour le
 * confort d'un outil local serait payer en surface publique un service rendu sur
 * une seule machine.
 *
 * Le système de fichiers **est** la frontière « local », et une bien meilleure
 * que l'adresse d'appel : un conteneur voisin ou un mandataire présentent la
 * boucle locale sans être l'exploitant. Ici, lire le fichier suppose déjà un
 * accès au dossier du projet.
 *
 * Et il répond quand la sonde ne répond plus — pipeline saturé, boucle
 * d'événements bloquée. C'est précisément le moment où l'on tape `status`.
 *
 * À côté du pidfile et du state file runtime, même dossier déjà gitignoré.
 */
export function readinessStateFile(
  cwd: string,
  env: Record<string, string | undefined> = process.env,
): string {
  return path.join(runtimeStateDir(cwd, env), "readiness.json");
}

/** Un contributeur de disponibilité, tel que le serveur le publie. */
export interface ReadinessContributorState {
  /** Nom du contributeur, tel qu'il s'est inscrit. */
  name: string;
  /** `false` retient la mise en service. */
  ready: boolean;
  /** Ce qui retient, en clair — absent quand le contributeur est prêt. */
  reason?: string;
}

/** Ce que le serveur publie sur sa disponibilité. */
export interface ReadinessState {
  /** PID du process qui l'a écrit — un fichier d'un mort ne vaut rien. */
  pid: number;
  /** Un par contributeur inscrit, triés par nom. */
  contributors: ReadinessContributorState[];
  /** Horodatage d'écriture (`Date.now()`). */
  ts: number;
}

/**
 * Publie qui retient la mise en service — **best-effort, jamais bloquant**.
 *
 * Écrit seulement quand l'état a changé (l'appelant en décide) : en régime
 * établi, ce fichier ne coûte rien. Un système de fichiers en lecture seule, un
 * dossier absent, un disque plein : on n'écrit pas, et le diagnostic retombe sur
 * le compte que la sonde donne déjà. Publier son état ne doit jamais mettre en
 * péril le processus qui sert.
 *
 * @param cwd - racine du projet.
 * @param contributors - l'état de chaque contributeur, tel que le registre le rend.
 */
export function writeReadinessState(
  cwd: string,
  contributors: readonly ReadinessContributorState[],
): void {
  try {
    const file = readinessStateFile(cwd);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(
      file,
      JSON.stringify({ pid: process.pid, contributors, ts: Date.now() }),
      "utf8",
    );
  } catch {
    /* best-effort — cf TSDoc */
  }
}

/**
 * Efface le canal de disponibilité — geste d'un processus qui s'arrête.
 *
 * @param cwd - racine du projet.
 */
export function clearReadinessState(cwd: string): void {
  try {
    rmSync(readinessStateFile(cwd), { force: true });
  } catch {
    /* best-effort */
  }
}

/**
 * Lit qui retient la mise en service, ou `null`.
 *
 * **Un fichier dont le process est MORT est ignoré** : sinon `status` nommerait
 * le contributeur d'un serveur d'hier, ce qui est pire que de ne rien nommer —
 * on chercherait une cause déjà disparue.
 *
 * @param cwd - racine du projet à interroger.
 * @returns les contributeurs publiés, ou `null` si rien d'exploitable.
 */
export function readReadinessState(
  cwd: string,
): ReadinessContributorState[] | null {
  try {
    const raw = JSON.parse(
      readFileSync(readinessStateFile(cwd), "utf8"),
    ) as Partial<ReadinessState>;
    if (!Array.isArray(raw.contributors)) {
      return null;
    }
    const pid = typeof raw.pid === "number" ? raw.pid : 0;
    if (pid > 0 && !isPidAlive(pid)) {
      return null;
    }
    const out: ReadinessContributorState[] = [];
    // Fichier lu sur disque : un élément peut être n'importe quoi, `null` compris.
    const contributors =
      raw.contributors as ReadonlyArray<Partial<ReadinessContributorState> | null>;
    for (const c of contributors) {
      if (typeof c?.name !== "string" || typeof c.ready !== "boolean") {
        continue;
      }
      out.push(
        typeof c.reason === "string"
          ? { name: c.name, ready: c.ready, reason: c.reason }
          : { name: c.name, ready: c.ready },
      );
    }
    return out;
  } catch {
    return null;
  }
}

/** Ce que le serveur publie sur lui-même une fois ses serveurs en écoute. */
export interface RuntimeState {
  /** PID du process qui écoute. */
  pid: number;
  /** Ports EFFECTIFS (après résolution d'un éventuel conflit). */
  ports: number[];
  /** Ports DÉSIRÉS (config) — diffèrent des effectifs si `auto` a dû décaler. */
  desiredPorts?: number[] | undefined;
  /**
   * Adresses à VISER, telles qu'un client doit les écrire (`http://localhost:5151`).
   *
   * Un port seul ne dit pas son protocole, et personne ne peut le déduire : `5152`
   * sert du TLS ici, du clair ailleurs. Seul le serveur le SAIT — il publie donc
   * l'adresse entière plutôt que de laisser ses lecteurs la reconstituer, chacun
   * avec sa propre supposition.
   *
   * Absent d'un runtime antérieur à ce champ : les lecteurs retombent alors sur
   * {@link RuntimeState.ports}, qui n'a jamais cessé d'être publié.
   */
  urls?: string[] | undefined;
  /** Horodatage d'écriture (`Date.now()`). */
  ts: number;
}

/**
 * L'adresse où TAPER pour atteindre un serveur qui écoute sur `host:port`.
 *
 * Une adresse d'écoute et une adresse de client sont deux choses : `0.0.0.0` et
 * `::` disent « toutes les interfaces », ce qu'aucun client ne peut composer — les
 * y envoyer produit un échec de connexion sous Windows et un aller simple vers la
 * passerelle ailleurs. Ils se rendent donc en boucle locale, la seule interface
 * dont on sache qu'elle atteint CE processus.
 *
 * @param scheme - `http` ou `https`, connu du serveur seul.
 * @param host - l'hôte d'écoute tel que le runtime le déclare.
 * @param port - le port EFFECTIF.
 * @returns l'origine à viser (`https://localhost:5152`).
 */
export function servedUrl(
  scheme: "http" | "https",
  host: string,
  port: number,
): string {
  const wildcard = host === "" || host === "0.0.0.0" || host === "::";
  const target = wildcard ? "localhost" : host;
  // Une IPv6 littérale s'écrit entre crochets dans une URL (RFC 3986 §3.2.2).
  const authority =
    target.includes(":") && !target.startsWith("[") ? `[${target}]` : target;
  return `${scheme}://${authority}:${port}`;
}

/** Un décalage de ports CONSTATÉ : ce que la config demandait, ce qui sert. */
export interface PortShift {
  /** Ports écrits dans la configuration. */
  readonly desired: readonly number[];
  /** Ports réellement servis. */
  readonly served: readonly number[];
}

/**
 * Le décalage de ports d'un runtime, ou `null` s'il sert bien ce qu'on lui a demandé.
 *
 * `servers.portPolicy: "auto"` (défaut en développement) fait glisser l'écoute au
 * prochain port libre quand le port voulu est pris — le plus souvent par une AUTRE
 * application Nodefony du poste. Le glissement est le bon comportement ; c'est son
 * SILENCE qui coûte : on interroge le port de sa config, le voisin répond, sert la
 * même racine et refuse les comptes qu'il ne connaît pas — et l'on cherche un défaut
 * chez soi pendant que l'on parle à quelqu'un d'autre.
 *
 * Fonction PURE et implémentation UNIQUE de cette comparaison : le démarrage
 * détaché, le superviseur de développement et `nodefony status` la posaient chacun
 * de leur côté, ou pas du tout.
 *
 * @param state - l'état publié par le runtime, ou `null` s'il n'a rien publié.
 * @returns le décalage constaté, ou `null` (rien publié, aucun port désiré connu,
 *   ou ports servis identiques aux ports voulus).
 */
export function detectPortShift(state: RuntimeState | null): PortShift | null {
  const desired = state?.desiredPorts;
  if (!state || desired === undefined || desired.length === 0) return null;
  const served = state.ports;
  const shifted =
    desired.length !== served.length ||
    desired.some((port, index) => port !== served[index]);
  return shifted ? { desired, served } : null;
}

/** Ce qu'un démarrage annonce de l'endroit où il sert. */
export interface ReadyAnnouncement {
  /** Où taper — adresses publiées, ou à défaut les ports constatés. */
  readonly served: string;
  /** Le décalage, en toutes lettres, ou `null` s'il n'y en a pas. */
  readonly shift: string | null;
}

/**
 * Ce qu'un démarrage doit DIRE de l'endroit où il sert.
 *
 * Un serveur qui démarre sans dire son adresse laisse interroger celle qu'on
 * croyait — c'est-à-dire, quand le port a glissé, l'application VOISINE : elle
 * répond à la même sonde de vie, sert la même racine et refuse les comptes qu'elle
 * ne connaît pas. On cherche alors un défaut chez soi, avec des réponses plausibles
 * en face. Le décalage est donc énoncé, jamais laissé à déduire.
 *
 * Fonction PURE — aucune lecture de fichier ni d'environnement : l'état lui est
 * remis, et c'est ce qui permet d'éprouver la phrase du décalage sans occuper un
 * port réel.
 *
 * @param state - l'état publié par le runtime, ou `null` s'il n'a rien publié.
 * @param probedPorts - les ports que l'appelant a constatés à l'écoute, employés
 *   seulement si le runtime n'a rien publié (dist antérieur au canal d'état).
 * @returns l'adresse à viser et, le cas échéant, la phrase du décalage.
 */
export function readyAnnouncement(
  state: RuntimeState | null,
  probedPorts: readonly number[] = [],
): ReadyAnnouncement {
  const urls = state?.urls ?? [];
  // Les adresses d'abord : elles portent le protocole, qu'un port seul tait.
  // Puis les ports PUBLIÉS. Les ports seulement SURVEILLÉS viennent en dernier et
  // ne se présentent jamais comme l'endroit qui sert : c'est ce qu'on ESPÉRAIT, et
  // l'annoncer comme un fait est précisément ce qui fait chercher pendant cinq
  // minutes une panne chez soi alors qu'on parle à l'application d'à côté.
  const served =
    urls.length > 0
      ? urls.join(" · ")
      : state && state.ports.length > 0
        ? `ports ${state.ports.join(", ")}`
        : probedPorts.length > 0
          ? `ports surveillés ${probedPorts.join(", ")} — adresse NON publiée par le serveur`
          : "adresse inconnue (le runtime n'a rien publié)";
  const shift = detectPortShift(state);
  return {
    served,
    shift:
      shift === null
        ? null
        : `PORTS DÉCALÉS — ${shift.desired.join(", ")} déjà pris par un autre ` +
          `processus → cette app sert ${served}. Viser CETTE adresse ` +
          `(nodefony status) ; figer le port : servers.http.port ; échouer au ` +
          `lieu de glisser : servers.portPolicy = "strict".`,
  };
}

/**
 * Publie les ports EFFECTIFS du runtime. Best-effort : un échec d'écriture ne doit
 * jamais faire tomber un serveur qui, lui, écoute très bien (les lecteurs
 * retomberont sur les ports par défaut).
 */
export function writeRuntimeState(
  cwd: string,
  state: Omit<RuntimeState, "ts">,
): void {
  try {
    const file = runtimeStateFile(cwd);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, JSON.stringify({ ...state, ts: Date.now() }), "utf8");
  } catch {
    /* best-effort — cf TSDoc */
  }
}

/**
 * `true` si `n` est un port TCP adressable (`1..65535`) — la seule règle de
 * validité d'un port des outils de développement.
 *
 * @param n - valeur à éprouver, de forme inconnue.
 * @returns `true` pour un entier de `1` à `65535`.
 */
export function isTcpPort(n: unknown): n is number {
  return typeof n === "number" && Number.isInteger(n) && n > 0 && n <= 65535;
}

/**
 * Ports lus d'un FICHIER, ramenés à ce qu'un port peut être.
 *
 * Le fichier d'état est écrit par un process du projet, pas par un tiers — mais
 * il reste une entrée sur disque qui alimente ensuite une sonde réseau (l'hôte,
 * lui, est écrit en dur en boucle locale). Une valeur hors bornes n'ouvre donc
 * aucune porte vers l'extérieur ; elle enverrait la sonde frapper un service
 * local au hasard, et un fichier tronqué suffit à la produire.
 *
 * @param value - la valeur brute lue dans le fichier, de forme inconnue.
 * @returns les entiers retenus dans `1..65535` ; tableau vide si rien n'est valide.
 */
function sanitizePorts(value: unknown): number[] {
  if (!Array.isArray(value)) return [];
  return value.filter(isTcpPort);
}

/**
 * Adresses lues d'un FICHIER, ramenées à ce qu'une adresse servie peut être.
 *
 * Même exigence que {@link sanitizePorts}, pour la même raison : ces chaînes sont
 * ensuite AFFICHÉES comme l'endroit où taper, et l'on suivrait ce qui y est écrit.
 * Une adresse n'est retenue que si elle parle `http`/`https` et porte un port que
 * le runtime déclare servir — un fichier tronqué ou réécrit ne peut donc pas
 * envoyer ailleurs que là où cette application écoute.
 *
 * @param value - la valeur brute lue dans le fichier, de forme inconnue.
 * @param ports - les ports déjà validés du même état.
 * @returns les adresses retenues, normalisées par `URL` ; tableau vide sinon.
 */
function sanitizeUrls(value: unknown, ports: readonly number[]): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const raw of value) {
    if (typeof raw !== "string" || raw.length > 2048) continue;
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      continue;
    }
    if (url.protocol !== "http:" && url.protocol !== "https:") continue;
    if (!ports.includes(Number(url.port))) continue;
    out.push(url.origin);
  }
  return out;
}

/**
 * Lit les ports publiés par le runtime, ou `null`.
 *
 * **Un state file dont le process est MORT est ignoré** (et purgé) : sinon un
 * `status` lirait les ports d'un serveur d'hier et sonderait dans le vide.
 *
 * @param cwd - racine du projet à interroger.
 * @param opts.purgeStale - retirer le fichier d'un process mort (défaut `true`).
 *   À passer `false` pour lire l'état d'un projet ÉTRANGER : on interroge son canal
 *   pour savoir à qui appartient un port, on ne fait pas son ménage. Purger le décor
 *   d'un autre projet depuis une commande scopée à celui-ci serait un effet de bord
 *   hors périmètre — et le voisin perdrait la trace de ses propres ports.
 */
export function readRuntimeState(
  cwd: string,
  opts: { purgeStale?: boolean } = {},
): RuntimeState | null {
  try {
    const file = runtimeStateFile(cwd);
    // Pas d'`existsSync` avant la lecture : le fichier peut disparaître entre
    // les deux (TOCTOU), et `readFileSync` lève ENOENT — que le `catch` rend
    // déjà en `null`.
    const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (typeof raw !== "object" || raw === null) return null;
    const pid = "pid" in raw && typeof raw.pid === "number" ? raw.pid : 0;
    const ports = sanitizePorts("ports" in raw ? raw.ports : undefined);
    if (ports.length === 0) return null;
    if (pid > 0 && !isPidAlive(pid)) {
      // reliquat d'un run mort — ne jamais s'y fier
      if (opts.purgeStale !== false) clearRuntimeState(cwd);
      return null;
    }
    return {
      pid,
      ports,
      // `desiredPorts` passe par la MÊME garde que `ports` : c'est le même
      // fichier, donc la même confiance. Les valider d'un côté seulement était
      // un écart silencieux — une seule des deux listes servait de source à une
      // sonde réseau.
      desiredPorts:
        "desiredPorts" in raw && Array.isArray(raw.desiredPorts)
          ? sanitizePorts(raw.desiredPorts)
          : undefined,
      urls:
        "urls" in raw && Array.isArray(raw.urls)
          ? sanitizeUrls(raw.urls, ports)
          : undefined,
      ts: "ts" in raw && typeof raw.ts === "number" ? raw.ts : 0,
    };
  } catch {
    return null;
  }
}

/**
 * Retrouve le runtime de CE projet par son fichier d'état, sans observer les process.
 *
 * Repli employé là où l'observation externe n'existe pas ({@link isProcessDiscoverySupported}).
 * Le fichier vit sous le `cwd` du projet et porte le PID de qui écoute : l'appartenance au
 * projet est donc acquise par construction, là où `ps` exigeait de lire le répertoire
 * courant d'un process tiers. {@link readRuntimeState} a déjà vérifié que le PID est
 * vivant et purgé le fichier sinon — un reliquat ne peut pas faire tuer un PID recyclé.
 *
 * Rend la TOPOLOGIE, pas un process isolé : le superviseur (pidfile) EN TÊTE, puis le
 * serveur qui écoute (fichier d'état). L'ordre porte une conséquence — un superviseur
 * relance son enfant dès qu'il le voit mourir, donc arrêter le serveur seul ne fait que
 * provoquer un rechargement. Les instances Vite, elles, restent hors de portée : rien ne
 * les publie, et elles meurent avec le superviseur qui les a lancées.
 *
 * Ce que le repli NE donne pas, faute de les observer : mémoire résidente, part CPU,
 * durée de vie du superviseur. Ces colonnes valent zéro et le rapport le dit.
 *
 * @param cwd - racine du projet.
 * @returns les process du projet, du superviseur au serveur ; vide si rien d'exploitable.
 */
export function discoverFromRuntimeState(cwd: string): DevProcessInfo[] {
  const supervisor = readSupervisorPid(cwd);
  const supervisorAlive = supervisor !== null && isPidAlive(supervisor);
  const state = readRuntimeState(cwd);
  const found: DevProcessInfo[] = [];
  // Le SUPERVISEUR d'abord, et ce n'est pas cosmétique : il relance son enfant dès
  // qu'il le voit mourir. L'omettre revenait à tuer le serveur d'un parent qui le
  // ressuscitait aussitôt — l'arrêt sortait 0, le port se rouvrait derrière.
  if (supervisorAlive) {
    found.push({
      pid: supervisor,
      ppid: 0,
      mode: "dev",
      role: "supervisor",
      label: "supervisor",
      rssKb: 0,
      cpu: 0,
      uptimeSec: 0,
    });
  }
  if (state && state.pid > 0) {
    found.push({
      pid: state.pid,
      ppid: supervisorAlive ? supervisor : 0,
      // Le mode est INFÉRÉ, faute d'être publié : un superviseur vivant signe un
      // runtime de développement ; son absence, un serveur de production.
      mode: supervisorAlive ? "dev" : "prod",
      role: "server",
      label: "server",
      rssKb: 0,
      cpu: 0,
      uptimeSec: Math.max(0, Math.round((Date.now() - state.ts) / 1000)),
    });
  }
  return found;
}

/** Retire le state file (arrêt propre, ou reliquat d'un process mort). */
export function clearRuntimeState(cwd: string): void {
  try {
    rmSync(runtimeStateFile(cwd), { force: true });
  } catch {
    /* best-effort */
  }
}

/**
 * Chemin du **verrou de suspension du superviseur dev** — le canal par lequel le serveur
 * dit à son parent : « je suis en train d'écrire dans les sources, ne me redémarre pas
 * maintenant ».
 *
 * Il existe parce que le watcher regarde `nodefony/`, `index.ts`, `src/` — et que
 * certaines opérations du serveur écrivent PRÉCISÉMENT là : générer un module depuis
 * Studio, appliquer une migration, installer un module tiers. Sans verrou, le
 * rechargement part au milieu de l'opération et tue le `npm install` en cours (le process
 * npm est un enfant du serveur), laissant un `node_modules` à moitié écrit.
 *
 * Un fichier, et pas un IPC, parce que parent et enfant n'en ont pas (`stdio: [ignore,
 * pipe, pipe]`) — et parce que c'est déjà le patron du pidfile et du state file, au même
 * endroit, déjà gitignoré.
 */
export function supervisorLockFile(cwd: string): string {
  return path.join(
    cwd,
    "node_modules",
    ".cache",
    "nodefony",
    "supervisor.lock",
  );
}

/** Ce que le serveur publie quand il demande au superviseur de patienter. */
export interface SupervisorLock {
  /** PID du process qui tient le verrou — sert à détecter un verrou ORPHELIN. */
  pid: number;
  /**
   * Pourquoi le rechargement est suspendu, en clair.
   *
   * Affiché tel quel par le superviseur : un rechargement qui ne part pas SANS
   * explication est un mystère pour l'utilisateur (« j'édite, rien ne se passe »).
   * La raison est donc obligatoire.
   */
  reason: string;
  /** Précision libre (id de job, nom de migration…) — traçabilité. */
  detail?: string | undefined;
  /** Horodatage de pose (`Date.now()`) — sert à l'expiration. */
  ts: number;
}

/**
 * Au-delà de cette durée, un verrou est tenu pour périmé quoi qu'il arrive.
 *
 * Deuxième filet après la vérification du PID : une opération très longue (`npm install`)
 * reste couverte, mais aucun verrou ne peut museler le watcher indéfiniment.
 */
const SUPERVISOR_LOCK_TTL_MS = 15 * 60 * 1000;

/**
 * Suspend le rechargement automatique le temps d'une opération qui écrit dans les
 * sources.
 *
 * À utiliser par TOUTE opération serveur qui touche aux fichiers surveillés — génération
 * de code, migration, installation d'un module. Best-effort : un échec d'écriture ne doit
 * jamais faire échouer l'opération elle-même (au pire, le superviseur redémarre).
 *
 * @param cwd - racine du projet.
 * @param reason - raison affichée à l'utilisateur (« génération de code »…).
 * @param detail - précision optionnelle (id de job…).
 */
export function suspendSupervisor(
  cwd: string,
  reason: string,
  detail?: string,
): void {
  try {
    const file = supervisorLockFile(cwd);
    mkdirSync(path.dirname(file), { recursive: true });
    const lock: SupervisorLock = {
      pid: process.pid,
      reason,
      detail,
      ts: Date.now(),
    };
    writeFileSync(file, JSON.stringify(lock), "utf8");
  } catch {
    /* best-effort : au pire le watcher redémarre — pas de quoi faire échouer l'opération */
  }
}

/** Rend la main au superviseur (fin de l'opération, quelle qu'en soit l'issue). */
export function resumeSupervisor(cwd: string): void {
  try {
    rmSync(supervisorLockFile(cwd), { force: true });
  } catch {
    /* best-effort */
  }
}

/**
 * Le rechargement est-il suspendu, et pourquoi ?
 *
 * **Fail-safe par construction** : dans le doute, on répond `null` (le watcher fait son
 * travail). Un verrou muselle le rechargement automatique — le laisser traîner serait
 * pire que le mal : on éditerait ses fichiers sans que plus rien ne se recharge, sans la
 * moindre explication. Un verrou n'est donc retenu que s'il est VIVANT :
 *
 *  - son process existe encore (`kill(pid, 0)`) — un serveur tué en pleine opération
 *    laisse son fichier derrière lui ; on ne le croit pas sur parole ;
 *  - il a moins de {@link SUPERVISOR_LOCK_TTL_MS} — filet si un PID est recyclé par l'OS.
 *
 * Un verrou mort est SUPPRIMÉ au passage, pour ne pas se reposer la question.
 *
 * @param cwd - racine du projet.
 * @returns le verrou vivant (avec sa raison, à afficher), ou `null`.
 */
export function readSupervisorSuspension(cwd: string): SupervisorLock | null {
  let raw: string;
  try {
    raw = readFileSync(supervisorLockFile(cwd), "utf8");
  } catch {
    return null; // pas de verrou = cas nominal
  }
  // Fichier lu sur disque : rien n'y est garanti tant que ce n'est pas vérifié.
  let lock: unknown;
  try {
    lock = JSON.parse(raw);
  } catch {
    resumeSupervisor(cwd); // illisible → on ne muselle rien sur la foi d'un déchet
    return null;
  }
  if (
    !isSupervisorLock(lock) ||
    Date.now() - lock.ts > SUPERVISOR_LOCK_TTL_MS
  ) {
    resumeSupervisor(cwd); // mal formé ou périmé → traité comme un verrou mort
    return null;
  }
  try {
    process.kill(lock.pid, 0); // signal 0 : « ce process existe-t-il ? »
  } catch {
    resumeSupervisor(cwd); // le poseur est mort → verrou orphelin
    return null;
  }
  return lock;
}

/**
 * Le contenu d'un verrou lu sur disque a-t-il la forme qu'écrit {@link suspendSupervisor} ?
 *
 * La raison est affichée telle quelle par le superviseur : elle doit être un texte, pas
 * seulement « présente ».
 */
function isSupervisorLock(value: unknown): value is SupervisorLock {
  return (
    typeof value === "object" &&
    value !== null &&
    "pid" in value &&
    typeof value.pid === "number" &&
    value.pid > 0 &&
    "ts" in value &&
    typeof value.ts === "number" &&
    "reason" in value &&
    typeof value.reason === "string" &&
    (!("detail" in value) ||
      value.detail === undefined ||
      typeof value.detail === "string")
  );
}

/**
 * Ports serveur à SONDER (`status`, `stop`, readiness, attente de libération).
 *
 * Ordre de vérité, du plus fiable au moins fiable :
 *  1. `NF_DEV_PORTS` — override explicite de l'opérateur, il gagne toujours ;
 *  2. le **state file runtime** — ce que le serveur écoute VRAIMENT (seule source
 *     exacte quand `portPolicy: "auto"` a décalé l'écoute) ;
 *  3. `NF_PORT` / `NF_PORT_HTTPS` — ce que l'application DÉCLARE. L'alias
 *     plateforme `PORT` (Cloud Run, Heroku) n'est PAS lu ici : il appartient au
 *     gabarit d'application, qui choisit de l'accepter, pas au framework — le
 *     lire depuis le cœur ferait précisément la collision que le préfixe `NF_`
 *     existe pour empêcher (un `PORT` posé pour un autre outil détournerait la
 *     sonde). Sans cette marche, une application qui tourne ailleurs que sur la
 *     convention était jugée sur les ports d'un projet VOISIN : `check` rendait
 *     « port déjà tenu » sur du code parfait dès qu'un autre serveur tournait
 *     sur le poste, et le verdict devenait dépendant de la machine ;
 *  4. `[5151, 5152]` — la convention historique, quand rien n'est déclaré ni ne
 *     tourne (cas du tout premier boot : personne n'a pu publier quoi que ce soit).
 *
 * @param cwd - racine du projet (le state file est par projet).
 * @param env - l'environnement de l'application jugée (défaut `process.env`).
 *   Un diagnostic qui vise un AUTRE projet que celui du processus passe le sien
 *   (`projectEnv`) : sinon les marches 1 et 3 lisent les ports d'un voisin.
 * @param state - fichier d'état déjà lu par l'appelant (défaut : lu ici) — un
 *   rapport qui en a besoin ailleurs ne le relit pas.
 */
export function defaultDevPorts(
  cwd: string = process.cwd(),
  env: Record<string, string | undefined> = process.env,
  state?: RuntimeState | null,
): number[] {
  const override = env.NF_DEV_PORTS;
  if (override) {
    const parsed = override
      .split(",")
      .map((s) => Number.parseInt(s.trim(), 10))
      .filter(isTcpPort);
    if (parsed.length > 0) return parsed;
  }
  const published = state === undefined ? readRuntimeState(cwd) : state;
  if (published && published.ports.length > 0) return [...published.ports];
  // Ce que l'application DÉCLARE. On ne sonde QUE ce qui est déclaré : compléter
  // avec un port par défaut reviendrait à surveiller celui d'un voisin.
  const declares = declaredPorts(env);
  if (declares.length > 0) return declares;
  return [...FALLBACK_DEV_PORTS];
}

/**
 * Les ports que CE processus déclare par son environnement (`NF_PORT`,
 * `NF_PORT_HTTPS`) — ceux qu'il écoutera, par opposition à ceux qu'un runtime
 * déjà en marche a publiés.
 *
 * `0` (le noyau attribue un port libre) n'est rendu que sur demande
 * (`kernelAssigned`) : c'est une DÉCLARATION — ce lancement ne prendra aucun
 * port convoité — mais ce n'est pas un port qu'on puisse sonder.
 *
 * @param env - l'environnement lu (défaut : `process.env`).
 * @param options - `kernelAssigned` : garder les `0` déclarés.
 * @returns les ports déclarés valides, ou une liste vide.
 */
export function declaredPorts(
  env: Record<string, string | undefined> = process.env,
  options: { readonly kernelAssigned?: boolean } = {},
): number[] {
  const min = options.kernelAssigned === true ? 0 : 1;
  return [env.NF_PORT, env.NF_PORT_HTTPS]
    .map((v) => Number.parseInt(v ?? "", 10))
    .filter((n) => Number.isInteger(n) && n >= min);
}

/**
 * Ports qu'un NOUVEAU lancement va écouter, donc ceux à vérifier libres avant de le
 * démarrer : ce qu'il DÉCLARE (`NF_PORT`, `NF_PORT_HTTPS`), sinon la même source que
 * `status` et `stop` ({@link defaultDevPorts}).
 *
 * L'ordre diffère de `defaultDevPorts` sur un point, et c'est voulu : là, le fichier
 * d'état d'un runtime DÉJÀ en marche passe avant la déclaration, parce qu'on sonde
 * ce qui tourne. Ici, on prépare ce qui va tourner. Lire d'abord l'état faisait
 * refuser `production --detach` sur 6151/6152 au motif qu'un serveur de
 * développement tenait 5151/5152 — alors que le démarrage au premier plan, qui
 * juge sur les ports déclarés, constatait « aucune collision ».
 *
 * @param cwd - racine du projet (le fichier d'état est par projet).
 * @param env - l'environnement du lancement (défaut `process.env`).
 * @returns les ports déclarés hors `0` — liste VIDE quand tous sont attribués
 *   par le noyau —, ou à défaut ceux de {@link defaultDevPorts}.
 */
export function launchPorts(
  cwd: string = process.cwd(),
  env: Record<string, string | undefined> = process.env,
): number[] {
  // Un `0` déclaré est une DÉCLARATION : le noyau attribuera un port libre, ce
  // lancement n'en convoite aucun. L'ignorer faisait retomber sur les ports du
  // runtime déjà en marche, et refuser le démarrage comme un doublon — la
  // suite de bout en bout ne pouvait pas tourner à côté du serveur de dev.
  const declares = declaredPorts(env, { kernelAssigned: true });
  return declares.length > 0
    ? declares.filter((port) => port > 0)
    : defaultDevPorts(cwd, env);
}

/** Lit le PID du superviseur depuis le pidfile, ou `null` si absent / illisible. */
export function readSupervisorPid(cwd: string): number | null {
  const file = devSupervisorPidFile(cwd);
  try {
    if (!existsSync(file)) return null;
    const pid = Number.parseInt(readFileSync(file, "utf8").trim(), 10);
    return Number.isInteger(pid) && pid > 0 ? pid : null;
  } catch {
    return null;
  }
}

/** `true` si le process `pid` est vivant (signal 0 — ne le tue pas). */
export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/**
 * Le PID du superviseur de développement de ce projet s'il est VIVANT, sinon
 * `null` — constaté par son pidfile et un signal 0, jamais supposé. Un pidfile
 * orphelin (superviseur tué) ne compte pas.
 *
 * @param cwd - racine du projet.
 * @returns le PID vivant, ou `null`.
 */
export function liveSupervisorPid(cwd: string): number | null {
  const pid = readSupervisorPid(cwd);
  return pid !== null && isPidAlive(pid) ? pid : null;
}

/**
 * Nom d'image d'une ligne `tasklist /NH /FO CSV` — fonction PURE.
 *
 * `tasklist` sort `"node.exe","4212","Console","1","52 480 K"`, mais aussi, quand le
 * PID n'existe plus, une phrase en clair (`INFO: No tasks are running…`) avec un code
 * de sortie NUL. Ne rendre un nom que sur la forme CSV attendue est donc ce qui
 * distingue « je l'ai vu » de « je n'ai rien vu ».
 *
 * @param out - sortie brute de `tasklist`.
 * @returns le nom d'image, ou `null` si la sortie ne décrit aucun process.
 */
export function parseTasklistImage(out: string): string | null {
  for (const raw of out.split("\n")) {
    const line = raw.trim();
    if (!line.startsWith('"')) continue; // phrase INFO:/ERROR: → pas une ligne de données
    const name = /^"([^"]+)","(\d+)"/.exec(line)?.[1];
    if (name !== undefined) return name;
  }
  return null;
}

/** Ce qu'on a pu CONSTATER d'un process — le verdict d'observation avec la donnée. */
export interface ProcessIdentity {
  /**
   * `true` si l'outil a réellement répondu. Sépare « ce PID n'est pas à nous » de
   * « je n'ai pas pu regarder » — deux états qu'une chaîne vide confondait, et dont
   * dépend le droit de tuer.
   */
  readonly observed: boolean;
  /** Ligne de commande (POSIX) ou nom d'image (Windows). `null` si non observé. */
  readonly command: string | null;
}

/**
 * Identifie un process vivant par OBSERVATION EXTERNE, sur toutes les plateformes.
 *
 * POSIX lit la ligne de commande (`ps -o command=`) — la preuve la plus forte, elle
 * contient le titre de process Nodefony. Windows n'a pas d'équivalent bon marché :
 * `tasklist` ne rend que le nom d'IMAGE (`node.exe`), preuve plus faible, qui suffit
 * néanmoins à écarter un PID recyclé par un process tiers. C'est à l'appelant de
 * corroborer (le pidfile qui nomme ce PID vit dans SON projet).
 *
 * @param pid - process à identifier (supposé vivant).
 * @returns le verdict d'observation, cf {@link ProcessIdentity}.
 */
export function identifyProcess(pid: number): ProcessIdentity {
  const cmd =
    process.platform === "win32"
      ? {
          file: "tasklist",
          args: ["/FI", `PID eq ${pid}`, "/NH", "/FO", "CSV"],
        }
      : { file: "ps", args: ["-p", String(pid), "-o", "command="] };
  try {
    const res = spawnSync(cmd.file, cmd.args, {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C", LANG: "C" },
    });
    // `res.error` = binaire ABSENT (`procps` manquant d'une image mince, PATH nu).
    if (res.error || typeof res.stdout !== "string")
      return { observed: false, command: null };
    if (process.platform === "win32") {
      const image = parseTasklistImage(res.stdout);
      // Code non nul OU aucune ligne de données : `tasklist` a parlé et n'a rien vu.
      return image === null
        ? { observed: res.status === 0, command: null }
        : { observed: true, command: image };
    }
    if (res.status !== 0) return { observed: true, command: null }; // `ps` a répondu : ce PID n'existe plus
    const out = res.stdout.trim();
    return { observed: true, command: out.length > 0 ? out : null };
  } catch {
    return { observed: false, command: null };
  }
}

/**
 * Comment atteindre l'ARBRE de `pid` sur `platform` — fonction PURE, sans effet.
 *
 * POSIX répond par un signal au groupe (`-pid`), qui n'a pas d'équivalent Windows :
 * là-bas la seule voie est un programme externe, `taskkill /T`, qui descend la
 * FILIATION (parent → enfants → petits-enfants) au lieu du groupe. C'est pourquoi
 * l'enfant serveur y est spawné `detached:false` : rattaché, il est atteignable.
 *
 * `/F` (forcé) est là par nécessité, pas par choix : `taskkill` sans `/F` poste un
 * `WM_CLOSE` aux FENÊTRES du process, ce qu'un process console n'a pas — la demande
 * gracieuse n'arriverait donc nulle part. **Windows n'offre aucun arrêt gracieux
 * d'arbre**, et ce fait s'ÉNONCE ({@link TreeSignalOutcome}) plutôt qu'il ne se
 * masque derrière un `SIGTERM` qui n'en a que le nom.
 *
 * @param pid - racine de l'arbre à emporter.
 * @param platform - `process.platform` (injecté : c'est ce qui rend la règle testable
 *   depuis n'importe quel système).
 * @returns le programme à lancer, ou `null` quand la plateforme passe par les signaux.
 */
export function killTreeCommand(
  pid: number,
  platform: NodeJS.Platform,
): { file: string; args: string[] } | null {
  if (platform !== "win32") return null;
  return { file: "taskkill", args: ["/PID", String(pid), "/T", "/F"] };
}

/**
 * Ce qu'un envoi de signal a RÉELLEMENT pu atteindre — le verdict, pas l'intention.
 *
 * - `group` : le groupe POSIX a reçu le signal (descendants inclus), gracieux respecté.
 * - `forced-tree` : l'arbre Windows a été emporté de FORCE (aucune autre voie n'existe).
 * - `single` : seul le process visé a été atteint. **Ses descendants survivent** — un
 *   Vite orphelin par rechargement, ce qui rend le mode dev inutilisable à la longue.
 *   Cet état se DIT à l'utilisateur ; c'est tout l'intérêt de le distinguer.
 * - `gone` : plus rien à atteindre (déjà mort). À ne surtout pas confondre avec
 *   `single` : le second annonce un risque d'orphelin, le premier un non-événement —
 *   les confondre ferait crier au Vite fantôme à chaque arrêt normal.
 */
export type TreeSignalOutcome = "group" | "forced-tree" | "single" | "gone";

/** Dépendances de {@link signalProcessGroup} — injectées pour éprouver Windows sans Windows. */
export interface SignalTreeDeps {
  readonly platform?: NodeJS.Platform;
  /**
   * Lance le programme de kill d'arbre ; rend sa sortie standard si l'arbre a
   * été traité, `null` sinon (binaire absent, refus).
   */
  readonly runTreeKill?: (cmd: {
    file: string;
    args: string[];
  }) => string | null;
  /** Retient les descendants que l'outil DIT avoir terminés. Défaut : {@link rememberKilledTree}. */
  readonly recordTree?: (rootPid: number, members: readonly number[]) => void;
  readonly killPid?: (pid: number, signal: NodeJS.Signals) => void;
  readonly killGroup?: (pid: number, signal: NodeJS.Signals) => void;
}

/** Lance `taskkill` et CONSTATE le résultat (code 128 = process déjà parti : succès). */
function defaultRunTreeKill(cmd: {
  file: string;
  args: string[];
}): string | null {
  try {
    const res = spawnSync(cmd.file, cmd.args, { encoding: "utf8" });
    if (res.error) return null; // binaire absent (image Windows nue) → repli
    if (res.status !== 0 && res.status !== 128) return null;
    return typeof res.stdout === "string" ? res.stdout : "";
  } catch {
    return null;
  }
}

/**
 * Les descendants de `rootPid` que `taskkill /T` DIT avoir terminés — fonction PURE.
 *
 * Chaque ligne de succès porte deux nombres, le pid terminé puis celui de son
 * parent (« PID 5678 (child process of PID 1234) », « PID 5678 (processus enfant
 * de PID 1234) »…). Le texte est traduit, les nombres et leur ordre ne le sont
 * pas : on ne lit que les lignes à DEUX entiers, et on suit la filiation depuis
 * la racine. Les erreurs partent sur la sortie d'erreur, jamais lue ici.
 *
 * @param output - la sortie standard de `taskkill /PID <root> /T /F`.
 * @param rootPid - la racine de l'arbre emporté (exclue du résultat).
 * @param selfPid - le process appelant, parent de la racine : jamais un membre.
 * @returns les pids des descendants, dans l'ordre de la filiation.
 */
export function parseTaskkillTree(
  output: string,
  rootPid: number,
  selfPid: number = process.pid,
): number[] {
  const childrenOf = new Map<number, number[]>();
  for (const line of output.split("\n")) {
    const ids = line.match(/\d+/gu);
    if (ids?.length !== 2) continue;
    const child = Number(ids[0]);
    const parent = Number(ids[1]);
    const siblings = childrenOf.get(parent);
    if (siblings === undefined) childrenOf.set(parent, [child]);
    else siblings.push(child);
  }
  const members: number[] = [];
  const seen = new Set<number>([rootPid, selfPid]);
  const queue = [rootPid];
  for (const pid of queue) {
    for (const child of childrenOf.get(pid) ?? []) {
      if (seen.has(child) || child <= 0) continue;
      seen.add(child);
      members.push(child);
      queue.push(child);
    }
  }
  return members;
}

/**
 * Arbres Windows emportés par `taskkill /T`, par racine — ce qui y tient lieu de
 * GROUPE pour {@link isProcessGroupAlive}. `TerminateProcess` est asynchrone :
 * un descendant « terminé » répond encore un instant après que `taskkill` a
 * rendu la main, et la racine meurt souvent la première ; sonder la racine
 * seule déclarait l'arbre mort trop tôt (axiome 7). Alloué au premier arbre.
 */
let killedTrees: Map<number, readonly number[]> | null = null;

/**
 * Retient les descendants terminés de `rootPid` (fusionnés avec un relevé
 * précédent de la même racine : le second `taskkill` d'une racine déjà morte
 * ne relève plus rien). Les arbres entièrement morts sont oubliés au passage :
 * la table ne garde que des arbres en train de mourir.
 *
 * @param rootPid - la racine emportée.
 * @param members - ses descendants, cf {@link parseTaskkillTree}.
 */
export function rememberKilledTree(
  rootPid: number,
  members: readonly number[],
): void {
  killedTrees ??= new Map();
  for (const [root, pids] of killedTrees) {
    if (!isPidAlive(root) && !pids.some(isPidAlive)) killedTrees.delete(root);
  }
  const previous = killedTrees.get(rootPid);
  const merged =
    previous === undefined
      ? members
      : [...previous, ...members.filter((p) => !previous.includes(p))];
  if (merged.length > 0) killedTrees.set(rootPid, merged);
}

/** Les descendants retenus de `rootPid`, cf {@link rememberKilledTree}. */
function killedTreeMembers(rootPid: number): readonly number[] | undefined {
  return killedTrees?.get(rootPid);
}

/**
 * Un process qu'on lance doit-il devenir LEADER de son groupe ?
 *
 * POSIX : oui — `kill(-pid)` emporte alors l'arbre entier, et un redémarrage
 * du lanceur n'atteint plus ce groupe. Windows : non — il n'y a pas de
 * groupes, `detached` y ouvre une console à part et coupe la FILIATION, seul
 * chemin que `taskkill /T` suit pour atteindre les descendants.
 * SEULE implémentation de la règle (lancement de l'enfant de développement,
 * des hôtes de services, des serveurs de test).
 *
 * @param platform - la plateforme ; `process.platform` par défaut.
 * @returns la valeur à donner à l'option `detached` de `spawn`/`fork`.
 */
export function spawnsAsGroupLeader(
  platform: NodeJS.Platform = process.platform,
): boolean {
  return platform !== "win32";
}

/**
 * Envoie `signal` à l'ARBRE de `pid` — enfant serveur ET ses Vite — et dit ce qu'il a
 * pu atteindre. No-op silencieux si le process n'existe plus.
 *
 * POSIX : signal au groupe (`-pid`) puis au pid en repli. Windows : `taskkill /T /F`
 * (cf {@link killTreeCommand}) puis, si le programme manque, `process.kill(pid)` —
 * qui n'emporte QUE l'enfant direct, d'où le verdict `single` à annoncer.
 *
 * @returns ce qui a été atteint, cf {@link TreeSignalOutcome}.
 */
export function signalProcessGroup(
  pid: number,
  signal: NodeJS.Signals,
  deps: SignalTreeDeps = {},
): TreeSignalOutcome {
  const platform = deps.platform ?? process.platform;
  const killPid =
    deps.killPid ??
    ((p: number, s: NodeJS.Signals): void => {
      process.kill(p, s);
    });
  const tree = killTreeCommand(pid, platform);
  if (tree) {
    const output = (deps.runTreeKill ?? defaultRunTreeKill)(tree);
    if (output !== null) {
      (deps.recordTree ?? rememberKilledTree)(
        pid,
        parseTaskkillTree(output, pid),
      );
      return "forced-tree";
    }
    try {
      killPid(pid, signal); // repli : l'enfant direct au moins
    } catch {
      return "gone";
    }
    return "single";
  }
  const killGroup =
    deps.killGroup ??
    ((p: number, s: NodeJS.Signals): void => {
      process.kill(-p, s);
    });
  let group = true;
  try {
    killGroup(pid, signal);
  } catch {
    group = false; // pas leader de groupe / groupe déjà parti
  }
  let self = true;
  try {
    killPid(pid, signal);
  } catch {
    self = false; // déjà mort
  }
  if (group) return "group";
  return self ? "single" : "gone";
}

/** Ce qu'il faut savoir d'un enfant pour viser son arbre — une poignée, pas un PID. */
export type HeldChild = Pick<ChildProcess, "pid" | "exitCode" | "signalCode">;

/**
 * Envoie `signal` à l'ARBRE d'un enfant qu'on TIENT — jamais à un PID rendu au système.
 *
 * Un PID n'appartient à l'enfant que tant que sa sortie n'est pas constatée : tant
 * que Node n'a pas émis `exit`, la poignée du process reste ouverte, et le système
 * ne peut pas réattribuer ce numéro. Après, il le peut — et Windows le fait presque
 * aussitôt. Le PID désigne alors un process ÉTRANGER, et `taskkill /T /F` emporte
 * son arbre entier. C'est la seule voie d'arbre sous Windows : sur un enfant sorti,
 * rien n'est donc envoyé (`gone`).
 *
 * Sous POSIX, le GROUPE survit à son chef (un `npm exec` meurt avant le `turbo`
 * qu'il a lancé) et son identifiant n'est pas réattribué tant qu'un membre vit :
 * on le vise encore, mais jamais le PID seul en repli.
 *
 * @param child - l'enfant tel que `spawn` l'a rendu (`pid`, `exitCode`, `signalCode`).
 * @param signal - le signal à porter.
 * @param deps - cf {@link SignalTreeDeps}.
 * @returns ce qui a été atteint, cf {@link TreeSignalOutcome}.
 */
export function signalChildTree(
  child: HeldChild,
  signal: NodeJS.Signals,
  deps: SignalTreeDeps = {},
): TreeSignalOutcome {
  const pid = child.pid;
  if (typeof pid !== "number" || pid <= 0) return "gone";
  if (child.exitCode === null && child.signalCode === null) {
    return signalProcessGroup(pid, signal, deps);
  }
  // Sorti : seul un groupe POSIX reste atteignable sans viser un PID rendu —
  // règle portée par `signalExitedGroup`, jamais recopiée.
  const outcome = signalExitedGroup(
    pid,
    signal,
    deps.platform ?? process.platform,
    deps.killGroup,
  );
  return outcome === "group" ? "group" : "gone";
}

/** Supprime le pidfile du superviseur (best-effort, idempotent). */
export function clearSupervisorPidFile(cwd: string): void {
  try {
    const f = devSupervisorPidFile(cwd);
    if (existsSync(f)) rmSync(f, { force: true });
  } catch {
    /* best-effort */
  }
}

/**
 * Le sous-arbre d'un process : lui-même s'il est observé, et tous ses descendants.
 *
 * Fonction PURE sur un relevé `ps` (lien `ppid`). Sert à arrêter ce qu'un lanceur
 * a démarré sans compter sur le GROUPE : le superviseur de développement démarre
 * son serveur dans un groupe À LUI, qu'un signal au groupe du superviseur
 * n'atteint pas — tué ainsi, le superviseur laisse un serveur orphelin qui tient
 * les ports.
 *
 * @param rootPid - process dont on veut l'arbre
 * @param procs - relevé des process (`discoverDevProcessesDetailed`)
 * @returns le sous-arbre, racine comprise si elle figure au relevé
 */
export function processSubtree(
  rootPid: number,
  procs: readonly DevProcessInfo[],
): DevProcessInfo[] {
  const members = new Set<number>([rootPid]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const p of procs) {
      if (!members.has(p.pid) && members.has(p.ppid)) {
        members.add(p.pid);
        grew = true;
      }
    }
  }
  return procs.filter((p) => members.has(p.pid));
}

/**
 * Racines d'un ensemble de process : ceux dont le parent n'est PAS lui-même dans
 * l'ensemble, plus les hôtes de service, qui dirigent leur propre groupe. Tuer le
 * GROUPE d'une racine emporte ses descendants restés dans ce groupe (le
 * superviseur emporte l'enfant serveur ; un orphelin est sa propre racine).
 */
export function rootProcesses(
  procs: readonly DevProcessInfo[],
): DevProcessInfo[] {
  const pids = new Set(procs.map((p) => p.pid));
  return procs.filter((p) => !pids.has(p.ppid) || leadsOwnGroup(p.role));
}

/**
 * Racines à qui l'arrêt GRACIEUX s'adresse en premier : les racines, moins les
 * hôtes de service dont le TENEUR est dans l'ensemble. Un hôte appartient à
 * son teneur (superviseur, ou serveur hors superviseur) : c'est lui qui
 * l'arrête par son canal. Signalé en même temps, l'hôte mourait avant que le
 * teneur ait appris l'arrêt — faux « plantage », relance armée, et parfois un
 * hôte neuf forké pendant l'arrêt, inconnu du relevé. Un hôte ORPHELIN (teneur
 * absent de l'ensemble) reste une racine : personne d'autre ne l'arrêtera.
 * Les hôtes tenus qui survivent sont emportés par le balayage forcé.
 *
 * @param procs - les process à arrêter.
 * @returns les racines à signaler d'abord.
 */
export function gracefulRoots(
  procs: readonly DevProcessInfo[],
): DevProcessInfo[] {
  const pids = new Set(procs.map((p) => p.pid));
  return procs.filter((p) => !pids.has(p.ppid));
}

/**
 * Un hôte de service (Vite, service porté) est lancé DÉTACHÉ par son teneur
 * (`HostHolder`) : il dirige son propre groupe, que le groupe de son parent
 * n'emporte pas. Il est donc une racine à lui seul — sinon un hôte figé, qui
 * ne sort plus à la perte de son canal, survivait à `nodefony stop`.
 */
function leadsOwnGroup(role: DevProcessRole): boolean {
  return role === "vite" || role === "held";
}

/** Ce qu'a atteint {@link signalExitedGroup}. */
export type ExitedGroupOutcome = "group" | "gone" | "unsupported";

/**
 * Signale le GROUPE d'un process DÉJÀ SORTI — les descendants qu'il a laissés
 * derrière lui (POSIX). Jamais de repli sur le PID lui-même : rendu au
 * système, il peut désigner un étranger. Le numéro de groupe, lui, ne peut pas
 * être réattribué tant qu'un membre du groupe vit (POSIX `setpgid`) : le
 * signaler ne touche que l'arbre du défunt.
 *
 * Sous Windows, il n'y a pas de groupe, et `taskkill /T` ne part que d'un PID
 * VIVANT : l'arbre d'un process sorti y est inatteignable. Le verdict
 * `unsupported` l'énonce — au service hôte de tuer ses propres enfants.
 *
 * @param pid - le PID du défunt, leader de son groupe (`detached`).
 * @param signal - le signal à envoyer au groupe.
 * @param platform - la plateforme ; `process.platform` par défaut.
 * @param killGroup - le geste, injectable pour l'éprouver.
 * @returns `group` si le groupe a été atteint, `gone` s'il était vide.
 */
export function signalExitedGroup(
  pid: number,
  signal: NodeJS.Signals,
  platform: NodeJS.Platform = process.platform,
  killGroup: (pid: number, signal: NodeJS.Signals) => void = (p, s) => {
    process.kill(-p, s);
  },
): ExitedGroupOutcome {
  if (!spawnsAsGroupLeader(platform)) return "unsupported";
  try {
    killGroup(pid, signal);
    return "group";
  } catch {
    return "gone";
  }
}

/**
 * Après la sortie d'un process, délai max d'attente de la fin de ses flux
 * (`close`) avant de rendre le verdict : un petit-enfant qui garderait le tube
 * ouvert ne doit pas le taire.
 */
const CLOSE_GRACE_MS = 1000;

/**
 * Appelle `onEnded` UNE fois, quand le process est fini — process ET flux.
 *
 * Armé sur `close`, pas sur `exit` : sous tube, les dernières lignes d'un
 * process (la pile d'un crash au démarrage, la cause d'un hôte mort avant
 * `ready`) arrivent APRÈS `exit`, et le verdict les précédait (ADR-0013 §9).
 * Un petit-enfant qui garderait le tube ouvert ne doit pas taire le verdict :
 * passé `graceMs` après `exit`, il part quand même. Seule implémentation —
 * le superviseur l'emploie pour le serveur, le teneur pour ses hôtes.
 *
 * @param child - le process.
 * @param onEnded - le verdict, avec le code et le signal de sortie.
 * @param graceMs - attente max des flux après `exit`.
 */
export function onProcessEnded(
  child: ChildProcess,
  onEnded: (code: number | null, signal: NodeJS.Signals | null) => void,
  graceMs = CLOSE_GRACE_MS,
): void {
  let settled = false;
  let grace: ReturnType<typeof setTimeout> | null = null;
  const settle = (code: number | null, signal: NodeJS.Signals | null) => {
    if (settled) return;
    settled = true;
    if (grace) clearTimeout(grace);
    onEnded(code, signal);
  };
  child.once("exit", (code, signal) => {
    grace = setTimeout(() => settle(code, signal), graceMs);
    grace.unref();
  });
  child.once("close", (code, signal) => settle(code, signal));
}

/** Attend que tous les `pids` soient morts (poll), renvoie ceux encore vivants à l'échéance. */
export async function waitAllDead(
  pids: readonly number[],
  timeoutMs: number,
): Promise<number[]> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const alive = pids.filter((pid) => isPidAlive(pid));
    if (alive.length === 0) return [];
    if (Date.now() >= deadline) return alive;
    await delay(120);
  }
}

/** Ce dont la sonde de groupe a besoin — injectable en test. */
export interface GroupProbeDeps {
  platform?: NodeJS.Platform;
  /** `process.kill(pid, 0)` : lève si personne ne répond. */
  probe?: (pid: number) => void;
  /**
   * Un membre VIVANT du groupe existe-t-il ? `null` quand la capacité manque —
   * le verdict reste alors celui de `probe`. Défaut :
   * {@link procGroupHasLiveMember}.
   */
  liveMember?: (pgid: number) => boolean | null;
  /**
   * Windows : les descendants de `pgid` que l'arrêt de l'arbre a constatés.
   * Défaut : la table tenue par {@link signalProcessGroup}.
   */
  treeMembers?: (pgid: number) => readonly number[] | undefined;
}

/** `probe(pid)` répond-il ? EPERM compris : le process existe. */
function responds(probe: (pid: number) => void, pid: number): boolean {
  try {
    probe(pid);
    return true;
  } catch (error) {
    if (!(error instanceof Error)) return false;
    const failure: INativeErrorFields = error;
    return failure.code === "EPERM";
  }
}

/**
 * Un membre VIVANT du groupe de processus `pgid` existe-t-il, lu dans `/proc` ?
 * Un zombie (`Z` : mort, pas encore ramassé par son parent) ou un mort (`X`)
 * ne compte pas — dans un conteneur sans process d'init, où le superviseur est
 * le PID 1, l'orphelin d'un build tué reste zombie sans fin, et `kill(-pgid, 0)`
 * le dit vivant.
 *
 * Le chef est lu d'abord : vivant, il répond en une lecture — le cas courant.
 *
 * Limite : un membre passé sous un autre utilisateur (`setuid`), invisible
 * sous `hidepid=2`, serait dit mort — un build ne change pas d'utilisateur.
 *
 * @param pgid - le pid du chef de groupe.
 * @param procRoot - la racine de `/proc`, injectable en test.
 * @returns `true` / `false`, ou `null` quand `/proc` n'est pas lisible
 *   (macOS, BSD, Windows) : la capacité se constate, elle ne se déduit pas de
 *   la plateforme.
 */
export function procGroupHasLiveMember(
  pgid: number,
  procRoot = "/proc",
): boolean | null {
  // Un chef `Z` dont le thread principal est sorti, mais d'autres threads non,
  // VIT : `task/` les liste — un vrai zombie n'y garde que lui-même (constaté).
  const isLive = (name: string, state: string): boolean => {
    if (state === "X") return false;
    if (state !== "Z") return true;
    try {
      return readdirSync(path.join(procRoot, name, "task")).length > 1;
    } catch {
      return false;
    }
  };
  // « pid (comm) ÉTAT ppid pgrp … » — `comm` peut contenir espaces et « ) ».
  const member = (
    name: string,
  ): { pid: number; live: boolean; pgrp: number } | null => {
    let stat: string;
    try {
      stat = readFileSync(path.join(procRoot, name, "stat"), "utf8");
    } catch {
      return null; // parti entre la liste et la lecture
    }
    const [state = "", , pgrp = ""] = stat
      .slice(stat.lastIndexOf(")") + 2)
      .split(" ", 3);
    return {
      pid: Number.parseInt(stat, 10),
      live: isLive(name, state),
      pgrp: Number(pgrp),
    };
  };
  // La capacité : un `/proc` qui NOUS voit sous notre pid. Monté depuis un
  // autre espace de noms de PID, ses numéros ne sont pas les nôtres — il dirait
  // mort un groupe vivant, et l'arrêt sauterait le SIGKILL.
  if (member("self")?.pid !== process.pid) return null;
  const leader = member(String(pgid));
  if (leader?.pgrp === pgid && leader.live) return true;
  let entries: string[];
  try {
    entries = readdirSync(procRoot);
  } catch {
    return null;
  }
  for (const name of entries) {
    const first = name.charCodeAt(0);
    if (first < 48 || first > 57) continue; // pas un pid
    const m = member(name);
    if (m?.pgrp === pgid && m.live) return true;
  }
  return false;
}

/**
 * Un membre du groupe de processus `pgid` vit-il encore ? Le chef de groupe
 * peut être sorti pendant que ses descendants travaillent : c'est le GROUPE
 * qu'on interroge (`kill(-pgid, 0)`), pas son chef. Sous Windows, sans groupes,
 * le chef ET les descendants que `taskkill /T` a dit terminer se sondent un à
 * un : la terminaison y est asynchrone, et le chef meurt souvent le premier.
 * Un groupe qui répond n'est vivant que s'il garde un membre qui n'est pas
 * zombie, quand `/proc` permet de le constater ({@link procGroupHasLiveMember}).
 *
 * @param pgid - le pid du chef de groupe (un enfant lancé `detached`).
 * @param deps - plateforme, sonde et lecteur de membres vivants, injectables en test.
 * @returns `true` tant qu'un membre répond (EPERM compris : il existe) et
 *   n'est pas un zombie ; sans `/proc` lisible, la réponse de la sonde.
 */
export function isProcessGroupAlive(
  pgid: number,
  deps: GroupProbeDeps = {},
): boolean {
  const platform = deps.platform ?? process.platform;
  const probe =
    deps.probe ??
    ((pid: number): void => {
      process.kill(pid, 0);
    });
  if (platform === "win32") {
    if (responds(probe, pgid)) return true;
    const members = (deps.treeMembers ?? killedTreeMembers)(pgid);
    return members?.some((pid) => responds(probe, pid)) ?? false;
  }
  if (!responds(probe, -pgid)) return false;
  // Le groupe répond — un zombie aussi : seul un membre VIVANT compte.
  return (deps.liveMember ?? procGroupHasLiveMember)(pgid) ?? true;
}

/**
 * Attend la mort EFFECTIVE de tout le groupe `pgid` (poll court) : plus aucun
 * membre vivant, zombies exclus quand `/proc` le constate.
 *
 * @param pgid - le pid du chef de groupe.
 * @param timeoutMs - échéance.
 * @param deps - cf {@link isProcessGroupAlive}.
 * @returns `true` si le groupe est mort avant l'échéance.
 */
export async function waitGroupDead(
  pgid: number,
  timeoutMs: number,
  deps: GroupProbeDeps = {},
): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (!isProcessGroupAlive(pgid, deps)) return true;
    if (Date.now() >= deadline) return false;
    await delay(20);
  }
}

/** Options de {@link terminateDevProcesses}. */
export interface TerminateOptions {
  /** Délai d'arrêt gracieux (SIGTERM) avant d'escalader en SIGKILL. Défaut 4000 ms. */
  readonly termWaitMs?: number;
  /** Délai d'attente de la mort après SIGKILL. Défaut 1500 ms. */
  readonly killWaitMs?: number;
}

/**
 * Arrête un ensemble de process dev par GROUPE — SIGTERM (arrêt gracieux) sur les
 * racines (hôtes tenus exceptés : leur teneur les arrête, cf {@link gracefulRoots})
 * puis SIGKILL des récalcitrants (groupes racines, hôtes compris, + PID restants
 * un à un).
 * Renvoie les PID encore vivants à la fin (vide = arrêt complet).
 *
 * OBSERVATION EXTERNE pure (signaux POSIX, aucun IPC). Logique PARTAGÉE entre
 * `nodefony stop` (rapport user, cf {@link DevProcessInfo}) et le verrou single-instance
 * du superviseur (nettoyage des résiduels au démarrage) → une seule définition de « tuer
 * proprement un arbre de process dev » (divergence = bug).
 */
export async function terminateDevProcesses(
  procs: readonly DevProcessInfo[],
  opts: TerminateOptions = {},
): Promise<number[]> {
  if (procs.length === 0) return [];
  const termWaitMs = opts.termWaitMs ?? 4000;
  const killWaitMs = opts.killWaitMs ?? 1500;
  const roots = rootProcesses(procs);
  for (const r of gracefulRoots(procs)) signalProcessGroup(r.pid, "SIGTERM");
  let alive = await waitAllDead(
    procs.map((p) => p.pid),
    termWaitMs,
  );
  if (alive.length > 0) {
    for (const r of roots) signalProcessGroup(r.pid, "SIGKILL");
    for (const pid of alive) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        /* déjà mort entre-temps */
      }
    }
    alive = await waitAllDead(alive, killWaitMs);
  }
  return alive;
}

/** Lecture du répertoire courant d'un pid — `null` si irrésolu. Seam du scoping projet. */
export type CwdReader = (pid: number) => string | null;

/** Arguments d'un `lsof` qui rend le répertoire courant de TOUS les `pids` d'un appel. */
function lsofCwdArgs(pids: readonly number[]): string[] {
  return ["-a", "-p", pids.join(","), "-d", "cwd", "-Fpn"];
}

/**
 * Analyse la sortie `lsof -Fpn` : une ligne `p<pid>` ouvre un process, la ligne
 * `n<chemin>` qui suit porte son répertoire courant. Fonction PURE.
 *
 * @param out - sortie brute de `lsof -a -p … -d cwd -Fpn`.
 * @returns le répertoire courant de chaque pid résolu ; un pid absent est irrésolu.
 */
export function parseLsofCwd(out: string): Map<number, string> {
  const cwds = new Map<number, string>();
  let pid = -1;
  for (const line of out.split("\n")) {
    if (line.startsWith("p")) {
      pid = Number.parseInt(line.slice(1), 10);
    } else if (line.startsWith("n") && pid > 0 && !cwds.has(pid)) {
      cwds.set(pid, line.slice(1));
    }
  }
  return cwds;
}

/**
 * Répertoires de travail de plusieurs process, en UN appel système de lecture —
 * `/proc/<pid>/cwd` (Linux) ou UN seul `lsof` pour tous les pids (macOS/BSD).
 *
 * Sert au SCOPING PAR PROJET du multi-app : plusieurs apps Nodefony peuvent
 * tourner en dev sur le même poste — un balayage `ps` global sans notion de
 * projet faisait tuer le runtime d'un AUTRE dossier (destructeur, vécu en
 * design review). Le cwd est le seul identifiant de projet observable de
 * l'extérieur (aucun IPC — choix d'architecture de ce module).
 *
 * Un `lsof` coûte environ 120 ms sous macOS, quel que soit le nombre de pids
 * demandés : un appel par process rendait `nodefony status` linéaire en process.
 * `lsof` sort en code 1 dès qu'UN pid est illisible (mort, autre utilisateur) :
 * sa sortie reste exploitable pour les autres, on la lit quel que soit le code.
 *
 * @param pids - process à résoudre.
 * @returns le répertoire de chaque pid résolu ; un pid absent est irrésolu.
 */
export function processCwds(pids: readonly number[]): Map<number, string> {
  if (pids.length === 0) return new Map<number, string>();
  if (process.platform === "linux") {
    const cwds = new Map<number, string>();
    for (const pid of pids) {
      try {
        cwds.set(pid, readlinkSync(`/proc/${pid}/cwd`));
      } catch {
        /* process mort / interdit → irrésolu */
      }
    }
    return cwds;
  }
  try {
    const res = spawnSync("lsof", lsofCwdArgs(pids), {
      encoding: "utf8",
      env: { ...process.env, LC_ALL: "C" },
    });
    return typeof res.stdout === "string"
      ? parseLsofCwd(res.stdout)
      : new Map<number, string>();
  } catch {
    /* lsof absent / interdit → inconnu */
    return new Map<number, string>();
  }
}

/**
 * Variante ASYNCHRONE de {@link processCwds}, pour un appelant qui SERT des
 * requêtes (la page Runtime de la console d'administration) : le `lsof` ne
 * bloque plus la boucle d'évènements du serveur pendant qu'il tourne.
 *
 * @param pids - process à résoudre.
 * @returns le répertoire de chaque pid résolu ; un pid absent est irrésolu.
 */
export async function processCwdsAsync(
  pids: readonly number[],
): Promise<Map<number, string>> {
  if (pids.length === 0) return new Map<number, string>();
  if (process.platform === "linux") {
    const cwds = new Map<number, string>();
    await Promise.all(
      pids.map(async (pid) => {
        try {
          cwds.set(pid, await readlink(`/proc/${pid}/cwd`));
        } catch {
          /* process mort / interdit → irrésolu */
        }
      }),
    );
    return cwds;
  }
  const out = await new Promise<string>((resolve) => {
    // Le rappel reçoit la sortie même en code 1 (un pid illisible parmi d'autres).
    execFile(
      "lsof",
      lsofCwdArgs(pids),
      { encoding: "utf8", env: { ...process.env, LC_ALL: "C" } },
      (_err, stdout) => resolve(typeof stdout === "string" ? stdout : ""),
    );
  });
  return parseLsofCwd(out);
}

/**
 * Lecteur de répertoire courant adossé à un relevé déjà fait.
 *
 * @param cwds - relevé de {@link processCwds} ou {@link processCwdsAsync}.
 * @returns le lecteur, qui rend `null` pour un pid absent du relevé.
 */
export function cwdReaderOf(cwds: ReadonlyMap<number, string>): CwdReader {
  return (pid) => cwds.get(pid) ?? null;
}

/**
 * Relève en UNE lecture le répertoire courant de `procs` et rend son lecteur —
 * le défaut de toute fonction qui rattache des process à un projet.
 *
 * @param procs - process à résoudre.
 * @returns le lecteur adossé au relevé.
 */
export function readCwdsOf(procs: readonly { pid: number }[]): CwdReader {
  return cwdReaderOf(processCwds(procs.map((p) => p.pid)));
}

/**
 * Répertoire de travail d'UN process. Pour plusieurs process, {@link processCwds}
 * — un seul appel système pour tous.
 *
 * @param pid - process à résoudre.
 * @returns son répertoire courant, ou `null` si irrésolu.
 */
export function processCwd(pid: number): string | null {
  return processCwds([pid]).get(pid) ?? null;
}

/** Un process découvert, enrichi du cwd résolu (`null` = irrésolu). */
export type DevProcessWithCwd = DevProcessInfo & { cwd: string | null };

/**
 * Scinde des process découverts entre CE projet (`mine` — tuables par les gardes
 * single-instance / `nodefony stop`) et les AUTRES (`foreign` — JAMAIS touchés).
 *
 * Règles de rattachement :
 * - rôles racine (supervisor/master/server/worker) : cwd EXACTEMENT le projet —
 *   ils sont toujours spawnés à la racine ;
 * - `vite` : projet OU sous-dossier (le builder peut travailler dans `frontend/`) ;
 * - cwd IRRÉSOLU → `foreign` : on préfère laisser vivre un orphelin (bénin, la
 *   collision de ports est refusée plus loin) plutôt que tuer la session d'un
 *   autre projet (destructeur).
 *
 * Limite assumée : deux projets IMBRIQUÉS (une app dans un sous-dossier du repo)
 * partagent le préfixe → le Vite de l'app peut être adopté par le parent.
 *
 * @param getCwd - lecteur de répertoire courant ; par défaut, UN relevé groupé
 *   de tous les `procs` ({@link readCwdsOf}).
 */
export function splitByProject(
  procs: readonly DevProcessInfo[],
  projectCwd: string,
  getCwd: CwdReader = readCwdsOf(procs),
): { mine: DevProcessInfo[]; foreign: DevProcessWithCwd[] } {
  const root = path.resolve(projectCwd);
  const mine: DevProcessInfo[] = [];
  const foreign: DevProcessWithCwd[] = [];
  for (const p of procs) {
    const cwd = getCwd(p.pid);
    const resolved = cwd === null ? null : path.resolve(cwd);
    const belongs =
      resolved !== null &&
      (resolved === root ||
        ((p.role === "vite" || p.role === "held") &&
          resolved.startsWith(root + path.sep)));
    if (belongs) {
      mine.push(p);
    } else {
      foreign.push({ ...p, cwd: resolved });
    }
  }
  return { mine, foreign };
}

/**
 * `true` si `cwd` ressemble à un projet Nodefony : `package.json` déclarant la
 * dépendance `nodefony`, OU `node_modules/nodefony` présent (app installée sans
 * la déclarer). MÊME heuristique que `Kernel.resolveAppEntry` (détection d'app),
 * mais STANDALONE (fs seul, aucun kernel) — pour que `nodefony status`/`stop`
 * lancés hors projet le DISENT au lieu de suggérer un `nodefony dev` voué à
 * l'échec.
 *
 * @param cwd - dossier à tester.
 */
export function isNodefonyProjectDir(cwd: string): boolean {
  try {
    const pkg = JSON.parse(
      readFileSync(path.resolve(cwd, "package.json"), "utf8"),
    ) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };
    if (
      pkg.dependencies?.nodefony ??
      pkg.devDependencies?.nodefony ??
      pkg.peerDependencies?.nodefony
    ) {
      return true;
    }
  } catch {
    // pas de package.json lisible → on retombe sur node_modules/nodefony
  }
  return existsSync(path.resolve(cwd, "node_modules", "nodefony"));
}

/**
 * Racines de projet des runtimes ÉTRANGERS = cwd des rôles racine
 * (supervisor/master/server/worker), toujours spawnés à la racine de leur projet.
 * Un Vite, lui, peut travailler dans un sous-dossier : il se rattache par préfixe.
 *
 * Fonction PURE, partagée par le groupement d'affichage
 * ({@link formatForeignRuntimes}) et l'attribution des ports
 * ({@link foreignPortOwners}) — deux lectures du même découpage, une seule règle.
 */
export function foreignProjectRoots(
  foreign: readonly DevProcessWithCwd[],
): string[] {
  return [
    ...new Set(
      foreign
        .filter((p) => p.role !== "vite" && p.cwd)
        .map((p) => p.cwd as string),
    ),
  ];
}

/**
 * À QUI appartient chaque port occupé, quand ce n'est pas à nous.
 *
 * Un port tenu par le voisin n'est pas un arrêt qui a échoué : `stop` marquait
 * `✗ encore occupé` les ports 5151/5152 juste après avoir annoncé lui-même que ces
 * runtimes appartenaient à un AUTRE projet — la croix suggérait un échec là où il
 * n'y avait rien à arrêter. Et `status`, faute de cette distinction, annonçait
 * « 2/2 ports UP » à une application qui ne tournait pas.
 *
 * On interroge le canal que chaque projet publie sur lui-même
 * ({@link readRuntimeState}) : c'est la seule source qui dise les ports EFFECTIFS
 * quand `portPolicy: "auto"` les a décalés. Lecture SANS purge — le ménage d'un
 * projet étranger ne nous appartient pas.
 *
 * @param foreign - runtimes d'autres projets (sortie `splitByProject().foreign`).
 * @param readState - lecture d'un état de projet (injectable pour les tests).
 * @returns port → racine du projet qui le tient (objet nu : sérialisable JSON,
 *   donc transportable tel quel par le data plane, là où une `Map` se perdrait).
 */
export function foreignPortOwners(
  foreign: readonly DevProcessWithCwd[],
  readState: (cwd: string) => RuntimeState | null = (cwd) =>
    readRuntimeState(cwd, { purgeStale: false }),
): Partial<Record<number, string>> {
  const owners: Partial<Record<number, string>> = {};
  for (const root of foreignProjectRoots(foreign)) {
    const state = readState(root);
    if (!state) continue;
    for (const port of state.ports) {
      // Premier propriétaire déclaré gagne : deux projets ne peuvent pas écouter
      // le même port, et un état périmé ne doit pas déloger un état vivant.
      owners[port] ??= root;
    }
  }
  return owners;
}

/** Appartenance d'un port sondé — ce que le symbole affiché doit distinguer. */
export type PortOwnership =
  /** Personne n'écoute. */
  | "free"
  /** Occupé par un projet Nodefony IDENTIFIÉ, qui n'est pas le nôtre. */
  | "foreign"
  /** Occupé sans propriétaire identifié (notre runtime, ou un tiers quelconque). */
  | "occupied";

/**
 * Qualifie un port sondé à partir des propriétaires connus
 * ({@link foreignPortOwners}). Fonction PURE : c'est LA règle « pas à moi ≠ pas
 * mort », et elle vit à un seul endroit pour que `status` et `stop` la lisent pareil.
 */
export function portOwnership(
  state: PortState,
  owners: Partial<Record<number, string>> = {},
): PortOwnership {
  if (!state.listening) return "free";
  return owners[state.port] === undefined ? "occupied" : "foreign";
}

/**
 * Met en forme les runtimes ÉTRANGERS (autre projet) en bloc multi-lignes AÉRÉ :
 * groupés par racine de projet (un Vite au cwd sous-dossier est rattaché à la
 * racine qui le préfixe, affiché en relatif), un process par ligne (pid + rôle),
 * puis les commandes EXACTES à copier-coller pour les arrêter. Partagé par le
 * refus de boot (`DevSupervisor`), `nodefony dev --detach`, `nodefony stop` et
 * `nodefony status` — même pédagogie partout (vécu : un pavé mono-ligne de 4 pids,
 * dev bloqué sans savoir QUOI taper).
 *
 * @param foreign - runtimes d'autres projets (sortie `splitByProject().foreign`).
 * @returns lignes prêtes à afficher (sans couleur ; l'appelant préfixe/colore).
 */
export function formatForeignRuntimes(
  foreign: readonly DevProcessWithCwd[],
): string[] {
  const roots = foreignProjectRoots(foreign);
  const projectOf = (p: DevProcessWithCwd): string => {
    const { cwd } = p;
    if (!cwd) return "(dossier inconnu)";
    return roots.find((r) => cwd === r || cwd.startsWith(r + path.sep)) ?? cwd;
  };
  const byProject = new Map<string, DevProcessWithCwd[]>();
  for (const p of foreign) {
    const key = projectOf(p);
    const list = byProject.get(key);
    if (list) {
      list.push(p);
    } else {
      byProject.set(key, [p]);
    }
  }
  const lines: string[] = [""];
  for (const [project, procs] of byProject) {
    lines.push(`  projet ${project}`);
    for (const p of procs) {
      const sub =
        p.cwd && p.cwd !== project
          ? `  (${path.relative(project, p.cwd)})`
          : "";
      lines.push(`    · pid ${p.pid}  ${p.label}${sub}`);
    }
  }
  lines.push("", "  pour les arrêter :");
  for (const project of byProject.keys()) {
    if (!project.startsWith("(")) {
      // 🔴 La voie CIBLÉE d'abord — celle qui n'arrête QUE ce projet et
      // n'oblige pas à changer de répertoire. Vécu : ce bloc ne proposait que
      // `cd <projet> && nodefony stop` et `--all` ; un agent dont le répertoire
      // courant est sa PROPRE application ne peut pas prendre la première, et a
      // pris la seconde — il a arrêté le serveur du développeur pour débloquer
      // son contrôle. Un geste trans-projets ne se propose jamais avant le
      // geste borné qui fait le travail.
      lines.push(`    nodefony stop ${path.basename(project)}`);
      lines.push(`    cd ${project} && nodefony stop`);
    }
  }
  lines.push(
    "    nodefony stop --all        (tout Nodefony, tous projets)",
    "",
  );
  return lines;
}

/** Verdict d'une sonde de port : à l'écoute, ou la raison du silence. */
export interface IPortProbeResult {
  /** Une connexion a été acceptée. */
  listening: boolean;
  /**
   * Pourquoi rien n'a répondu — code d'erreur du système (`ECONNREFUSED`,
   * `EHOSTUNREACH`…) ou `"timeout"` ; `null` quand le port répond.
   */
  cause: string | null;
}

/**
 * Sonde un port par une connexion TCP, et dit pourquoi il est muet.
 *
 * SEULE implémentation de la sonde de port du cœur : {@link isPortListening},
 * le superviseur de développement et `doctor` (infrastructure déclarée) la
 * partagent — trois copies avaient divergé, deux sans la garde ci-dessous.
 *
 * 🔴 Le délai ne conclut « muet » qu'APRÈS la phase d'entrées/sorties. Une boucle
 * d'événements bloquée plus longtemps que `timeoutMs` (machine chargée, `spawnSync`
 * voisin) reprend par les MINUTEURS, avant d'avoir lu le `connect` pourtant déjà
 * arrivé : le délai gagnait, et un port OCCUPÉ était déclaré LIBRE. Le pre-flight de
 * `launchDetached` ratait alors le port contesté — un faux READY, le défaut même
 * qu'il existe pour empêcher. Reporter le verdict d'un `setImmediate` (qui passe
 * après la lecture des entrées/sorties) laisse le `connect` arrivé l'emporter.
 *
 * Ce report ne suffit pas quand l'appel `connect()` lui-même n'est parti qu'APRÈS
 * le blocage : la connexion n'a alors eu aucun temps, et le délai, armé à la
 * création, est déjà échu (mesuré : 59 ports occupés sur 300 déclarés libres, CPU
 * saturé). Le délai mesure donc le temps réellement OFFERT : un minuteur qui se
 * déclenche avec plus d'un délai de retard rouvre une fenêtre complète, une fois.
 *
 * @param port - port sondé
 * @param host - hôte sondé (boucle locale par défaut)
 * @param timeoutMs - temps offert à la connexion
 * @returns le verdict et, s'il est muet, sa cause
 */
export function probePort(
  port: number,
  host = "127.0.0.1",
  timeoutMs = 400,
): Promise<IPortProbeResult> {
  return new Promise((resolve) => {
    const socket = net.connect({ host, port });
    let settled = false;
    const settle = (cause: string | null): void => {
      if (settled) return;
      settled = true;
      socket.removeAllListeners();
      socket.destroy();
      resolve({ listening: cause === null, cause });
    };
    socket.once("connect", () => settle(null)); // quelqu'un répond → à l'écoute
    // refusé / injoignable → muet, et le système dit pourquoi
    socket.once("error", (e: NodeJS.ErrnoException) =>
      settle(e.code ?? e.message),
    );
    const armedAt = Date.now();
    let rearmed = false;
    // `setTimeout(ms, cb)` pose `cb` en `once` : le réarmement le repasse.
    const onTimeout = (): void => {
      if (!rearmed && Date.now() - armedAt > 2 * timeoutMs) {
        rearmed = true; // boucle bloquée : la connexion n'a pas eu son délai
        socket.setTimeout(timeoutMs, onTimeout);
        return;
      }
      setImmediate(() => settle("timeout"));
    };
    socket.setTimeout(timeoutMs, onTimeout);
  });
}

/**
 * `true` si un service écoute sur `port` en loopback (connexion acceptée). Inverse de
 * la sonde « port libre » du superviseur : ici on confirme qu'un serveur RÉPOND.
 * Le verdict de {@link probePort}, sans sa cause.
 */
export async function isPortListening(
  port: number,
  host = "127.0.0.1",
  timeoutMs = 400,
): Promise<boolean> {
  return (await probePort(port, host, timeoutMs)).listening;
}

/** Sonde TCP de plusieurs ports en parallèle. */
export async function probePorts(
  ports: readonly number[],
): Promise<PortState[]> {
  return Promise.all(
    ports.map(async (port) => ({
      port,
      listening: await isPortListening(port),
    })),
  );
}

/** Intervalle de re-sonde pendant l'attente de libération des ports (ms). */
const PORTS_FREE_POLL_MS = 120;

/**
 * Attend que plus rien n'écoute sur `ports`, ou l'échéance — la seule attente de
 * libération des outils de développement (`nodefony stop`, relance par le
 * superviseur).
 *
 * @param ports - ports à voir se libérer.
 * @param timeoutMs - échéance.
 * @param probe - sonde des ports (défaut {@link probePorts}), injectable en test.
 * @returns le DERNIER état sondé : tout libre, ou ce qui écoute encore à l'échéance.
 */
export async function waitPortsFree(
  ports: readonly number[],
  timeoutMs: number,
  probe: (ports: readonly number[]) => Promise<PortState[]> = probePorts,
): Promise<PortState[]> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const states = await probe(ports);
    if (states.every((s) => !s.listening) || Date.now() >= deadline) {
      return states;
    }
    await delay(PORTS_FREE_POLL_MS);
  }
}

/** Convertit le champ `etime` de `ps` (`[[DD-]HH:]MM:SS`) en secondes. */
function parseEtime(etime: string): number {
  let rest = etime.trim();
  let days = 0;
  const dash = rest.indexOf("-");
  if (dash >= 0) {
    days = Number.parseInt(rest.slice(0, dash), 10) || 0;
    rest = rest.slice(dash + 1);
  }
  const parts = rest.split(":").map((n) => Number.parseInt(n, 10) || 0);
  let h = 0;
  let m = 0;
  let s = 0;
  if (parts.length === 3) [h = 0, m = 0, s = 0] = parts;
  else if (parts.length === 2) [m = 0, s = 0] = parts;
  else if (parts.length === 1) [s = 0] = parts;
  return days * 86400 + h * 3600 + m * 60 + s;
}

/** Formate une durée (s) en libellé court (`45s`, `2m14s`, `1h03m`, `2d 05h`). */
export function formatUptime(sec: number): string {
  if (sec < 60) return `${sec}s`;
  const d = Math.floor(sec / 86400);
  const h = Math.floor((sec % 86400) / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = sec % 60;
  if (d > 0) return `${d}d ${String(h).padStart(2, "0")}h`;
  if (h > 0) return `${h}h${String(m).padStart(2, "0")}m`;
  return `${m}m${String(s).padStart(2, "0")}s`;
}

/** Extrait le détail d'un titre Vite (`nodefony-vite[studio]` → `studio`). */
function viteEntries(command: string): string {
  const m = command.match(/nodefony-vite\[([^\]]*)\]/);
  return m?.[1] ?? "";
}

/** Regex d'une ligne `ps -o pid=,ppid=,rss=,pcpu=,etime=,command=`. */
const PS_ROW_RE = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([\d.,]+)\s+(\S+)\s+(.*)$/;

/**
 * Parse UNE ligne `ps` (pid ppid rss pcpu etime command) en {@link DevProcessInfo},
 * ou `null` si la ligne ne matche pas ou n'est pas un process dev connu. `%CPU` toléré
 * avec point OU virgule décimale (robustesse locale — la virgule FR a déjà fait passer
 * la détection à zéro). Fonction PURE (testable sans `ps`).
 */
export function parsePsRow(line: string): DevProcessInfo | null {
  // Tous les titres reconnus par `classify` portent « nodefony » : les centaines
  // d'autres lignes de `ps -A` s'écartent sans passer par la regex à six groupes.
  if (!line.includes("nodefony")) return null;
  const m = line.match(PS_ROW_RE);
  if (!m) return null;
  const [, pid = "", ppid = "", rss = "", cpu = "", etime = "", command = ""] =
    m;
  const c = classify(command);
  if (!c) return null;
  return {
    pid: Number.parseInt(pid, 10),
    ppid: Number.parseInt(ppid, 10),
    mode: c.mode,
    role: c.role,
    label: c.label,
    detail: c.detail,
    rssKb: Number.parseInt(rss, 10),
    cpu: Number.parseFloat(cpu.replace(",", ".")),
    uptimeSec: parseEtime(etime),
  };
}

/**
 * Classe une ligne de commande `ps` en (mode, rôle) runtime Nodefony, ou `null` si hors
 * périmètre. Ordre du matching : titres dev (les plus spécifiques) d'abord, puis cluster
 * (master/worker), puis le serveur prod mono générique en dernier — `nodefony-dev-server`
 * (tiret) ne contient jamais `nodefony server` (espace), donc aucune ambiguïté.
 *
 * **Le titre est ANCRÉ EN TÊTE, jamais cherché dans la ligne.** Poser un
 * `process.title` REMPLACE l'argv entier : `ps` rend alors le titre seul (au
 * padding d'espaces près). Un process qui porte le motif AILLEURS ne fait que le
 * mentionner — `tail -f /dev/null nodefony server`, `vim nodefony master.ts`,
 * `grep -r nodefony-dev-server` — et il ne doit jamais devenir une cible :
 * `nodefony stop --all` ne filtre par aucun projet, la reconnaissance du titre y
 * est le SEUL rempart. Corollaire assumé : la fenêtre PRÉ-titre d'un boot
 * (`npm exec nodefony development`, avant que la commande pose son titre) n'est
 * pas détectée — mieux vaut manquer un process de 200 ms que tuer celui d'autrui.
 */
function classify(command: string): {
  mode: RuntimeMode;
  role: DevProcessRole;
  label: string;
  detail?: string | undefined;
} | null {
  const cmd = command.trim();
  if (cmd.startsWith(DEV_SUPERVISOR_TITLE))
    return { mode: "dev", role: "supervisor", label: "supervisor" };
  if (cmd.startsWith(DEV_SERVER_TITLE))
    return { mode: "dev", role: "server", label: "server" };
  if (cmd.startsWith(DEV_HELD_PREFIX)) {
    // `nodefony-held[<clé>]` : la clé en détail, hors colonne.
    const key = /^nodefony-held\[([^\]]*)\]/.exec(cmd)?.[1];
    return { mode: "dev", role: "held", label: "held", detail: key };
  }
  if (cmd.startsWith(DEV_VITE_PREFIX)) {
    // Rôle court en colonne (`vite`) ; les bundles vont en `detail` (hors colonne)
    // pour ne pas faire déborder l'alignement quand ils sont nombreux/longs.
    const e = viteEntries(cmd);
    return { mode: "dev", role: "vite", label: "vite", detail: e || undefined };
  }
  if (cmd.startsWith(CLUSTER_MASTER_PREFIX)) {
    // Détail = nombre de workers déclaré dans le titre (`[cluster 6w]`).
    const w = cmd.match(/\[cluster\s+(\d+)w\]/);
    return {
      mode: "cluster",
      role: "master",
      label: "master",
      detail: w ? `${w[1]} workers` : undefined,
    };
  }
  if (cmd.startsWith(CLUSTER_WORKER_PREFIX)) {
    // Détail = id du worker (`nodefony worker 3 [cluster]`).
    const id = cmd.match(/^nodefony worker (\d+)/);
    return {
      mode: "cluster",
      role: "worker",
      label: "worker",
      detail: id ? `#${id[1]}` : undefined,
    };
  }
  if (cmd.startsWith(PROD_SERVER_TITLE))
    return { mode: "prod", role: "server", label: "server" };
  return null;
}

/** Options de {@link discoverDevProcesses}. */
export interface DiscoverOptions {
  /**
   * Inclure le process APPELANT s'il porte lui-même un titre dev connu. Défaut
   * `false` (comportement CLI : `nodefony status`/`stop` tournent dans un process
   * standalone qui n'est PAS un process dev → l'exclusion est neutre). Le data
   * plane (`GET /kernel/api/processes`) tourne DANS le serveur enfant
   * (`nodefony-dev-server`) → il doit `includeSelf:true` pour SE compter, sinon
   * le rôle « server » manquerait à la topologie rapportée.
   */
  readonly includeSelf?: boolean;
}

/**
 * Sondes système d'un rapport de process (`nodefony status`, `nodefony stop`),
 * INJECTABLES. Les trois valeurs par défaut sont les vraies sondes ; les fournir
 * permet d'éprouver un rapport complet — y compris ses libellés — sans dépendre de
 * ce qui tourne sur la machine, et sans jamais risquer de signaler un process réel.
 */
export interface DevObservationDeps {
  /**
   * Observation externe des process. Défaut : la voie synchrone pour une
   * commande, {@link discoverDevProcessesAsync} pour un rapport servi par HTTP.
   */
  readonly discover?: (
    opts: DiscoverOptions,
  ) => ProcessDiscovery | Promise<ProcessDiscovery>;
  /**
   * Répertoire courant d'un pid — clé du scoping projet. Défaut : UN relevé
   * groupé de tous les process découverts ({@link processCwds}).
   */
  readonly getCwd?: CwdReader;
  /** Sonde TCP des ports (défaut : {@link probePorts}). */
  readonly probe?: (ports: readonly number[]) => Promise<PortState[]>;
  /**
   * Demande au runtime s'il peut SERVIR (défaut : `probeReadiness`, canal
   * `livez`). Injectable pour éprouver un rapport sans réseau. Rend `null`
   * quand rien d'exploitable n'a été obtenu — jamais un verdict deviné.
   */
  readonly probeReadiness?: (
    port: number,
  ) => Promise<{ readonly ready: boolean; readonly blocked: number } | null>;
  /** Écriture du rapport (défaut : `writeSync(1, …)` — un seul écrit, jamais tronqué). */
  readonly write?: (chunk: string) => void;
}

/** Résultat d'une tentative d'observation externe — le VERDICT avec la liste. */
export interface ProcessDiscovery {
  /**
   * `true` si `ps` a réellement répondu. Distingue « aucun process » de « je n'ai pas
   * pu regarder » — deux états que la seule liste vide confondait, et dont dépend
   * l'existence d'un repli.
   */
  readonly supported: boolean;
  readonly procs: DevProcessInfo[];
}

/**
 * Découvre les process dev Nodefony vivants par OBSERVATION EXTERNE (`ps`), et DIT si
 * l'observation a eu lieu.
 *
 * Ne retient que les process dont la commande porte un titre dev connu (superviseur /
 * serveur / Vite) et en extrait PID/PPID/RSS/CPU/uptime. S'auto-exclut par défaut (le
 * process appelant) sauf `opts.includeSelf`. Tri : superviseur, puis serveur, puis Vite.
 *
 * @remarks La disponibilité de `ps` ne se DÉDUIT pas de la plateforme, elle se CONSTATE.
 *   La supposer d'après `process.platform` revenait à parier que tout ce qui n'est pas
 *   Windows embarque `ps` — faux là où ça compte le plus : `procps` n'est pas installé
 *   dans les images Node minces (`node:*-slim`, distroless, Alpine nu) qui SONT le
 *   modèle de déploiement de Nodefony, et les BSD n'acceptent pas forcément cette
 *   syntaxe. Le pari donnait alors « aucun process » sans repli et sans un mot. On rend
 *   donc `supported:false` sur tout ce qui empêche de conclure : plateforme sans `ps`,
 *   binaire absent (`ENOENT`), code de sortie non nul, sortie illisible.
 */
export function discoverDevProcessesDetailed(
  opts: DiscoverOptions = {},
): ProcessDiscovery {
  if (process.platform === "win32") return unsupportedDiscovery();
  try {
    const res = spawnSync("ps", PS_ARGS, psSpawnOptions());
    // `res.error` couvre le binaire ABSENT (`ENOENT`) — le cas des images minces.
    if (res.error || res.status !== 0 || typeof res.stdout !== "string")
      return unsupportedDiscovery();
    return { supported: true, procs: parsePsOutput(res.stdout, opts) };
  } catch {
    return unsupportedDiscovery();
  }
}

/**
 * Variante ASYNCHRONE de {@link discoverDevProcessesDetailed}, pour un appelant
 * qui SERT des requêtes (la page Runtime de la console d'administration) : `ps`
 * ne bloque plus la boucle d'évènements du serveur. Même analyse
 * ({@link parsePsOutput}), mêmes verdicts de capacité.
 *
 * @param opts - options de découverte.
 * @returns les process observés, ou `supported:false` si `ps` n'a pas pu répondre.
 */
export function discoverDevProcessesAsync(
  opts: DiscoverOptions = {},
): Promise<ProcessDiscovery> {
  if (process.platform === "win32")
    return Promise.resolve(unsupportedDiscovery());
  return new Promise((resolve) => {
    execFile("ps", PS_ARGS, psSpawnOptions(), (err, stdout) => {
      // `err` couvre le binaire absent ET le code de sortie non nul.
      resolve(
        err || typeof stdout !== "string"
          ? unsupportedDiscovery()
          : { supported: true, procs: parsePsOutput(stdout, opts) },
      );
    });
  });
}

/** Colonnes demandées à `ps` — l'ordre est celui de {@link PS_ROW_RE}. */
const PS_ARGS = ["-A", "-o", "pid=,ppid=,rss=,pcpu=,etime=,command="];

/** Options du `ps`, communes aux voies synchrone et asynchrone — l'environnement est lu à l'appel. */
function psSpawnOptions(): {
  encoding: "utf8";
  maxBuffer: number;
  env: NodeJS.ProcessEnv;
} {
  return {
    encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024,
    // Locale POSIX forcée : sans ça, une locale FR/… formate `%CPU` avec une
    // VIRGULE décimale (`0,0`) que le parsing rejetterait silencieusement
    // (→ 0 process détecté). `C` garantit un format stable, machine-indépendant.
    env: { ...process.env, LC_ALL: "C", LANG: "C" },
  };
}

/** Verdict « je n'ai pas pu regarder ». */
function unsupportedDiscovery(): ProcessDiscovery {
  return { supported: false, procs: [] };
}

/** Rang d'affichage par rôle : superviseurs/masters, puis ceux qui servent, puis Vite. */
const ROLE_ORDER: Readonly<Record<DevProcessRole, number>> = {
  supervisor: 0,
  master: 0,
  server: 1,
  worker: 1,
  vite: 2,
  held: 2,
};

/**
 * Analyse la sortie complète de `ps` en process dev Nodefony triés. Fonction PURE,
 * partagée par les voies synchrone et asynchrone.
 *
 * @param out - sortie brute de `ps -A -o pid=,ppid=,rss=,pcpu=,etime=,command=`.
 * @param opts - `includeSelf` : garder le process appelant.
 * @returns les process reconnus, superviseurs en tête puis par pid.
 */
export function parsePsOutput(
  out: string,
  opts: DiscoverOptions = {},
): DevProcessInfo[] {
  const procs: DevProcessInfo[] = [];
  // On saute d'occurrence en occurrence de « nodefony » au lieu de découper la
  // sortie : `ps -A` rend des centaines de lignes, une dizaine nous concerne.
  // Mesuré sur 945 lignes : 525 µs (regex sur chaque ligne) → 186 µs (découpe
  // + pré-filtre) → 160 µs (ce balayage, aucune chaîne pour les autres lignes).
  let from = 0;
  for (;;) {
    const hit = out.indexOf("nodefony", from);
    if (hit === -1) break;
    let end = out.indexOf("\n", hit);
    if (end === -1) end = out.length;
    const info = parsePsRow(out.slice(out.lastIndexOf("\n", hit) + 1, end));
    from = end + 1;
    if (!info) continue;
    if (!opts.includeSelf && info.pid === process.pid) continue; // ignore soi-même (défaut CLI)
    procs.push(info);
  }
  procs.sort(
    (a, b) => ROLE_ORDER[a.role] - ROLE_ORDER[b.role] || a.pid - b.pid,
  );
  return procs;
}

/**
 * Liste seule des process observés — commodité pour les appelants qui n'ont rien à
 * décider du « je n'ai pas pu regarder » (le rendu d'un tableau, un décompte).
 * Quiconque doit choisir un REPLI prend {@link discoverDevProcessesDetailed}, sans quoi
 * une liste vide se lit « rien ne tourne » alors qu'elle peut signifier l'inverse.
 */
export function discoverDevProcesses(
  opts: DiscoverOptions = {},
): DevProcessInfo[] {
  return discoverDevProcessesDetailed(opts).procs;
}

/**
 * Modes runtime présents parmi les process PRINCIPAUX (Vite exclu — un Vite ne « tient »
 * pas les ports serveur). Set vide = aucun runtime principal vivant. Fonction PURE.
 */
export function runtimeModes(
  procs: readonly DevProcessInfo[],
): Set<RuntimeMode> {
  const modes = new Set<RuntimeMode>();
  for (const p of procs) if (PRIMARY_ROLES.has(p.role)) modes.add(p.mode);
  return modes;
}

/**
 * Mode runtime dominant observé, ou `null` si aucun process principal. Priorité
 * dev > cluster > prod en cas de cohabitation anormale (le conflit est signalé par
 * ailleurs en warning / refus). Fonction PURE.
 */
export function detectRuntimeMode(
  procs: readonly DevProcessInfo[],
): RuntimeMode | null {
  const modes = runtimeModes(procs);
  if (modes.has("dev")) return "dev";
  if (modes.has("cluster")) return "cluster";
  if (modes.has("prod")) return "prod";
  return null;
}

/**
 * Process PRINCIPAUX appartenant à un runtime d'un mode DIFFÉRENT de `intended` — un
 * conflit de cohabitation (ex. un `prod`/`cluster` occupe les ports quand on veut
 * démarrer en `dev`, ou l'inverse). Vite exclu (enfant). Sert aux gardes anti-collision :
 * fail-loud (refus + message), JAMAIS de kill cross-mode automatique (un prod est
 * intentionnel). Fonction PURE.
 */
export function findRuntimeConflict(
  procs: readonly DevProcessInfo[],
  intended: RuntimeMode,
): DevProcessInfo[] {
  return procs.filter((p) => PRIMARY_ROLES.has(p.role) && p.mode !== intended);
}

/** Résout les globs `workspaces` (`a/b`, `a/*`) en chemins de dossiers absolus. */
function resolveWorkspaceDirs(cwd: string, globs: readonly string[]): string[] {
  const out: string[] = [];
  for (const g of globs) {
    if (g.endsWith("/*")) {
      const base = path.join(cwd, g.slice(0, -2));
      try {
        for (const e of readdirSync(base, { withFileTypes: true }))
          if (e.isDirectory()) out.push(path.join(base, e.name));
      } catch {
        /* base de glob absente → rien */
      }
    } else {
      out.push(path.join(cwd, g));
    }
  }
  return out;
}

/**
 * Lit le nom d'un projet dans son `package.json`.
 *
 * Repli sur le nom du DOSSIER, jamais sur une chaîne inventée : un projet sans
 * `package.json` lisible reste désignable, et l'appelant sait par `nameSource`
 * que le nom n'a pas été déclaré.
 *
 * @param root - racine du projet.
 * @returns le nom déclaré, ou `null` si aucun n'est lisible.
 */
export function readProjectName(root: string): string | null {
  try {
    const raw: unknown = JSON.parse(
      readFileSync(path.join(root, "package.json"), "utf8"),
    );
    if (typeof raw !== "object" || raw === null || !("name" in raw)) {
      return null;
    }
    const { name } = raw;
    return typeof name === "string" && name.length > 0 ? name : null;
  } catch {
    return null;
  }
}

/**
 * Liste les workspaces qui DEVRAIENT produire un dist (présence d'un `rolldown.config.ts`)
 * mais dont le dossier `dist/` est absent ou vide — renvoie leurs **noms de package**
 * (pour `turbo --filter`). On cible l'ABSENCE de build, pas l'entrée exacte (le core
 * sort `dist/node/…`, d'autres `dist/index.js`) → vérifier « dist non vide » est le
 * critère robuste et uniforme.
 *
 * POST-CONDITION du build du superviseur : `turbo run build` peut renvoyer 0 en « cache
 * hit » SANS restaurer un dist supprimé (gitignored, `clean` partiel, checkout de
 * branche) → le module manquant tombe en fail-soft au boot et cascade en silence
 * (« vert mais cassé »). On vérifie le terrain (la confiance n'exclut pas le contrôle).
 * Pur filesystem, aucun boot. Un workspace sans config de bundler (WIP non câblé) est
 * ignoré : aucun dist n'est attendu de lui.
 */
export function missingWorkspaceDists(cwd: string): string[] {
  let globs: readonly string[];
  try {
    const root: unknown = JSON.parse(
      readFileSync(path.join(cwd, "package.json"), "utf8"),
    );
    const workspaces =
      typeof root === "object" && root !== null && "workspaces" in root
        ? root.workspaces
        : undefined;
    // Une liste de motifs, ou rien : une autre forme ne se devine pas.
    globs = Array.isArray(workspaces)
      ? workspaces.filter(
          (glob: unknown): glob is string => typeof glob === "string",
        )
      : [];
  } catch {
    return []; // pas de package.json racine lisible → rien à vérifier
  }
  const missing: string[] = [];
  for (const dir of resolveWorkspaceDirs(cwd, globs)) {
    if (!existsSync(path.join(dir, "rolldown.config.ts"))) continue; // pas de build attendu
    if (distIsBuilt(dir)) continue;
    // dist absent/vide → le NOM de package (pour `turbo --filter`) ; sans nom
    // déclaré lisible, celui du dossier.
    missing.push(readProjectName(dir) ?? path.basename(dir));
  }
  return missing;
}

/** `true` si le dossier `dist/` du workspace existe et contient au moins un fichier. */
function distIsBuilt(dir: string): boolean {
  try {
    return readdirSync(path.join(dir, "dist")).length > 0;
  } catch {
    return false; // dist/ absent → pas buildé
  }
}

/** Que faire si le port désiré est occupé — `servers.portPolicy`. */
export type PortPolicy = "auto" | "strict";

/**
 * Politique de port effective.
 *
 * Le défaut dépend de l'environnement, et ce n'est pas de la coquetterie :
 * - **production** → `strict`. Le port y est un contrat (service k8s, ingress,
 *   sonde de santé). Un bind silencieux ailleurs donnerait un pod déclaré sain
 *   que personne n'atteint : une panne invisible, le pire des deux mondes.
 * - **test** → `strict`. Un port occupé veut dire « un serveur est resté debout » ;
 *   le banc doit s'arrêter, pas viser à côté (il taperait le serveur du voisin).
 * - **développement** → `auto`. Ici un port pris n'est qu'une nuisance.
 *
 * @param environment - `kernel.environment` (normalisé `development`/`production`/`test`).
 * @param explicit - `servers.portPolicy` s'il est configuré (il gagne toujours).
 */
export function resolvePortPolicy(
  environment: string | undefined,
  explicit?: PortPolicy,
): PortPolicy {
  if (explicit === "auto" || explicit === "strict") return explicit;
  return environment === "development" ? "auto" : "strict";
}
