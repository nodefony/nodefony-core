import { writeSync } from "node:fs";
import path from "node:path";
import Cli from "../../Cli";
import {
  defaultDevPorts,
  detectRuntimeMode,
  devSupervisorPidFile,
  cwdReaderOf,
  discoverDevProcessesAsync,
  discoverFromRuntimeState,
  foreignPortOwners,
  formatForeignRuntimes,
  formatUptime,
  isNodefonyProjectDir,
  isPidAlive,
  portOwnership,
  probePorts,
  processCwdsAsync,
  detectPortShift,
  readReadinessState,
  readRuntimeState,
  readSupervisorPid,
  runtimeModes,
  splitByProject,
  type DevObservationDeps,
  type DevProcessInfo,
  type DevProcessWithCwd,
  type DiscoverOptions,
  type PortShift,
  type PortState,
  type RuntimeMode,
} from "./devProcess";
import { ANSI } from "./ansi";
import { buildProjectTable, type IProjectRuntime } from "./devProjects";
import { probeReadiness, type IReadinessProbe } from "./bootVerdict";
import { runStopReport } from "./devStop";
import {
  printUsage,
  printUsageError,
  type IUsagePage,
} from "../../cli/usageReport";
import { stripGlobalCliFlags } from "../../cli/globalFlags";
import { SysExit } from "../../cli/sysexits";
import {
  formatAge,
  readLastBoot,
  type ILastBoot,
} from "../../kernel/checks/lastBoot";

/**
 * Rapport `nodefony status` — composition + exécution DÉCOUPLÉES de la classe Command.
 *
 * Pur outillage de process (ps + sonde ports + pidfile) : aucun boot kernel, aucune
 * trunk requise → exécutable depuis N'IMPORTE OÙ (cf le fast-path « standalone » de
 * `CliKernel.start`). Cohérent avec le choix no-IPC du superviseur (observation externe).
 */

/** Commandes « système » exécutables SANS boot kernel ni trunk (outillage process). */
const STANDALONE_DEV_COMMANDS = new Set<string>(["status", "stop"]);

/** La page d'aide de `nodefony status`. */
export const STATUS_PAGE: IUsagePage = {
  command: "nodefony status",
  tagline:
    "dit quels processus Nodefony de ce projet tournent, dans quel mode, et " +
    "sur quels ports",
  synopsis: ["nodefony status [--json | --require-stopped]"],
  sections: [
    {
      title: "CE QU'ELLE OBSERVE",
      paragraph:
        "Le fichier de pid du superviseur, le fichier d'état du runtime, les " +
        "ports du poste, et — quand la machine l'offre — la table des " +
        "processus. Aucune de ces sources n'est déduite de la plateforme : ce " +
        "que `ps` ne peut pas donner ici est ANNONCÉ dans le rapport, jamais " +
        "remplacé par un silence. Elle ne démarre ni n'arrête rien.",
    },
    {
      title: "POUR UNE MACHINE",
      paragraph:
        "`--json` rend le même état en un seul objet, plus le BILAN du " +
        "démarrage (`var/last-boot.json`) : adresses à ouvrir, points " +
        "d'attention avec leur code stable et le geste qui les corrige. Le " +
        "champ `boot.source` dit d'où vient ce bilan — le serveur qui tourne, " +
        "ou le dernier démarrage d'un serveur arrêté. Rien n'est relancé.",
    },
  ],
  options: [
    {
      term: "--json",
      text: "l'état et le bilan du démarrage en JSON (schéma versionné)",
    },
    {
      term: "--require-stopped",
      text:
        "inverse le verdict : 0 si rien de ce projet ne tourne, 69 et le " +
        "geste sinon — à placer AVANT une étape qui en démarrera un",
    },
  ],
  examples: [
    { term: "nodefony status", text: "l'état des processus de ce projet" },
    {
      term: "nodefony status --json | jq .boot.notices",
      text: "ce qui manque ou s'est dégradé au démarrage",
    },
    {
      term: "nodefony status || nodefony dev",
      text: "démarrer seulement si rien ne tourne ici",
    },
    {
      term: "nodefony status --require-stopped && npm run build",
      text: "refuser AVANT de bâtir quand le projet tourne déjà (test:e2e)",
    },
  ],
  exitCodes: [
    {
      term: "0",
      text: "au moins un processus de CE projet tourne",
    },
    {
      term: "69",
      text:
        "aucun processus de ce projet — même si un port de la configuration " +
        "répond : ce serait celui d'une autre application",
    },
  ],
};

/** La page d'aide de `nodefony stop`. */
export const STOP_PAGE: IUsagePage = {
  command: "nodefony stop",
  tagline: "arrête proprement les processus Nodefony de ce projet",
  synopsis: ["nodefony stop [projet] [--all]"],
  sections: [
    {
      title: "CE QU'ELLE ARRÊTE",
      paragraph:
        "Le projet du répertoire courant, et lui seul. Un autre projet se " +
        "désigne par son nom ou son chemin ; `--all` étend le geste à TOUS " +
        "les projets Nodefony de cette machine, ce qui se demande " +
        "explicitement parce que personne ne veut l'obtenir par défaut.",
    },
  ],
  options: [
    {
      term: "--all",
      text:
        "arrête les processus Nodefony de TOUS les projets de cette machine " +
        "(défaut : le projet courant seulement)",
    },
  ],
  examples: [
    { term: "nodefony stop", text: "arrête le projet d'ici" },
    { term: "nodefony stop mon-app", text: "arrête un projet nommé" },
    { term: "nodefony stop --all", text: "arrête tout, sur cette machine" },
  ],
  exitCodes: [
    {
      term: "1",
      text: "la cible n'a pas pu être désignée — rien n'a été arrêté",
    },
  ],
};

/** `true` si `name` est une commande système standalone (status/stop). */
export function isStandaloneDevCommand(name: string): boolean {
  return STANDALONE_DEV_COMMANDS.has(name);
}

/**
 * Exécute une commande système standalone par son nom — point d'entrée du fast-path
 * `CliKernel.start` (avant tout boot). N'écrit jamais via le syslog (kernel non booté).
 * `stop --all` = trans-projets explicite (défaut : scope au projet du cwd).
 */
export async function runStandaloneDevCommand(name: string): Promise<number> {
  const cwd = process.cwd();
  const page = name === "stop" ? STOP_PAGE : STATUS_PAGE;
  const parsed = parseStandaloneArgs(name, process.argv);
  if ("error" in parsed) return printUsageError(page, parsed.error);
  if (parsed.help) return printUsage(page);
  if (name === "status") {
    return runStatusReport(
      cwd,
      {},
      { json: parsed.json, requireStopped: parsed.requireStopped === true },
    );
  }
  if (name === "stop")
    return runStopReport(cwd, { all: parsed.all, target: parsed.target });
  return 0;
}

/** Ce que `status`/`stop` ont reçu, une fois la ligne de commande lue. */
export interface IStandaloneArgs {
  help: boolean;
  /** `stop --all` — sans effet sur `status`, qui ne la déclare pas. */
  all: boolean;
  /** `status --json` — sans effet sur `stop`, qui ne la déclare pas. */
  json: boolean;
  /** `status --require-stopped` — posé seulement quand il est demandé. */
  requireStopped?: boolean;
  /** La cible de `stop` (nom ou chemin de projet), ou `undefined`. */
  target?: string;
}

/**
 * Lit la ligne de commande de `status`/`stop` — le raccourci court AVANT
 * commander, il n'a donc personne d'autre pour l'analyser.
 *
 * 🔴 Ce qu'elle ne connaît pas, elle le REFUSE. Elle retenait les seuls mots
 * qu'elle cherchait et laissait passer le reste : `nodefony status -y`
 * répondait comme si de rien n'était, et apprenait à son auteur qu'un `-y`
 * avait un sens ici. Un paramètre accepté puis jeté est pire qu'un refus.
 * Les options globales du CLI (`-d`, `-i`) restent absorbées, comme partout.
 *
 * @param name - nom de la commande (`status` ou `stop`).
 * @param argv - la ligne de commande complète.
 * @returns les arguments lus, ou l'erreur à afficher.
 */
export function parseStandaloneArgs(
  name: string,
  argv: readonly string[],
): IStandaloneArgs | { error: string } {
  const at = argv.indexOf(name);
  const words = at === -1 ? [] : stripGlobalCliFlags(argv.slice(at + 1));
  const parsed: IStandaloneArgs = { help: false, all: false, json: false };
  for (const word of words) {
    if (word === "-h" || word === "--help") parsed.help = true;
    else if (name === "stop" && word === "--all") parsed.all = true;
    else if (name === "status" && word === "--json") parsed.json = true;
    else if (name === "status" && word === "--require-stopped")
      parsed.requireStopped = true;
    else if (word.startsWith("-"))
      return { error: `option inconnue : ${word}` };
    else if (name === "stop" && parsed.target === undefined)
      parsed.target = word;
    else return { error: `argument inattendu : ${word}` };
  }
  // L'une décrit l'état, l'autre REFUSE : un flux JSON qui sortirait en échec
  // quand tout va bien tromperait le script qui le lit.
  if (parsed.json && parsed.requireStopped)
    return { error: "--json et --require-stopped s'excluent" };
  return parsed;
}

/**
 * Rapport d'introspection des process dev — forme JSON, SOURCE DE VÉRITÉ unique
 * partagée par le rendu ANSI CLI (`nodefony status`) et le data plane Studio
 * (`GET /nodefony/kernel/api/processes`). CLI et Web affichent EXACTEMENT le même état.
 */
export interface DevStatusReport {
  /**
   * `false` si l'OBSERVATION EXTERNE n'a pas pu être menée — CONSTATÉ, jamais déduit
   * de la plateforme : Windows, mais aussi `ps` absent (images Node minces, distroless,
   * Alpine nu) ou syntaxe refusée (certaines BSD).
   *
   * Ne signifie plus « rapport vide » : le pidfile, le fichier d'état et la sonde TCP
   * répondent partout, donc la topologie et les ports restent rapportés. Le drapeau dit
   * seulement que les colonnes issues de `ps` (mémoire résidente, part CPU, instances
   * Vite) manquent — ce qu'un avertissement du rapport énonce en toutes lettres.
   */
  readonly supported: boolean;
  /** `true` si au moins un process runtime Nodefony tourne. */
  readonly running: boolean;
  /**
   * Mode runtime dominant détecté (`dev`/`prod`/`cluster`), ou `null` si aucun process
   * principal vivant. Pilote le libellé du rapport (dev vs production vs cluster).
   */
  readonly mode: RuntimeMode | null;
  /** Process runtime observés (triés superviseur/master → serveur/worker → Vite). */
  readonly processes: readonly DevProcessInfo[];
  /** État des ports serveur sondés. */
  readonly ports: readonly PortState[];
  /** Décompte par rôle + ports à l'écoute. */
  readonly summary: {
    readonly supervisors: number;
    readonly servers: number;
    readonly vites: number;
    /** Masters cluster (superviseurs prod, 0 HTTP). */
    readonly masters: number;
    /** Workers cluster (servent le HTTP). */
    readonly workers: number;
    readonly portsUp: number;
    readonly portsTotal: number;
  };
  /** Incohérences détectées (pidfile périmé, orphelins, empilement) — fail-loud. */
  readonly warnings: readonly string[];
  /** Pidfile single-instance du superviseur — indice, chemin RELATIF (pas de fuite FS). */
  readonly pidfile: {
    readonly path: string;
    readonly pid: number | null;
    readonly alive: boolean;
  };
  /**
   * `false` si le cwd n'est PAS un projet Nodefony (`isNodefonyProjectDir`) —
   * le rendu remplace alors « lance nodefony dev » par un message explicite
   * (un dev perdu hors projet croyait l'app simplement arrêtée, vécu).
   */
  readonly inProject: boolean;
  /**
   * Runtimes des AUTRES projets du poste — jamais comptés dans {@link processes},
   * jamais tus. `status` s'attribuait ces process : une application arrêtée
   * s'entendait dire « 4 process · 2/2 ports UP », diagnostic faux et rassurant à
   * tort. Ils sont NOMMÉS avec leur dossier, exactement comme `nodefony stop` le
   * fait — un dev qui cherche qui tient son port a besoin de la réponse.
   */
  readonly foreign: readonly DevProcessWithCwd[];
  /**
   * Ce que le runtime dit de sa DISPONIBILITÉ — `null` quand la sonde n'a rien
   * pu conclure (aucun port en écoute, runtime muet), jamais un verdict deviné.
   *
   * Distinct des ports : un pod dont un composant retient la mise en service
   * (schéma de base en retard, cache froid) écoute parfaitement et ne reçoit
   * pourtant AUCUN trafic — l'orchestrateur l'a sorti du répartiteur de charge.
   * Annoncer « 2/2 ports UP » sans le dire serait le diagnostic faux et
   * rassurant que ce rapport s'interdit.
   */
  readonly readiness: IReadinessProbe | null;
  /**
   * Ports occupés par un projet identifié qui n'est PAS le nôtre (port → racine).
   * Sépare « pas à moi » de « pas mort » : sans cette table, un port du voisin se
   * lit comme un serveur à nous, ou comme un arrêt qui a échoué.
   */
  readonly portOwners: Readonly<Partial<Record<number, string>>>;
  /**
   * Le runtime sert-il ailleurs que là où sa configuration le demandait ?
   * `null` quand il sert bien ses ports, ou qu'il n'a rien publié.
   *
   * C'est la question qu'un démarrage en arrière-plan ne laisse poser à personne :
   * la sortie part dans un fichier, le port de la configuration répond quand même
   * — servi par le VOISIN — et rien ne distingue « mon application tourne » de
   * « celle d'à côté me répond ». Cette commande est alors le seul canal, et elle
   * doit donc porter le fait, pas seulement les ports constatés.
   */
  readonly portShift: PortShift | null;
}

/**
 * Compose le {@link DevStatusReport} (décompte + incohérences) — fonction PURE :
 * `pidAlive` est fourni par l'appelant (aucun syscall ici → testable sans `ps`/process).
 * Centralise la synthèse + les warnings consommés AUSSI BIEN par le rendu ANSI CLI
 * ({@link renderStatus}) que par le data plane Studio ({@link collectDevStatus}).
 */
export function buildDevStatus(
  cwd: string,
  pid: number | null,
  pidAlive: boolean,
  procs: readonly DevProcessInfo[],
  ports: readonly PortState[],
  inProject = true,
  /**
   * `true` si `ps` a réellement répondu — verdict fourni par l'appelant. Paramètre et
   * non lecture d'environnement : la fonction reste PURE, et un test peut éprouver
   * depuis n'importe quel système ce que dit un rapport privé d'observation.
   */
  discoverySupported = true,
  /**
   * Runtimes des AUTRES projets, déjà écartés de `procs` par l'appelant — la
   * partition coûte un `lsof` par pid hors Linux (mesuré à plus d'une seconde pour
   * un seul process), elle se fait donc UNE fois, là où les syscalls ont lieu.
   */
  foreign: readonly DevProcessWithCwd[] = [],
  /**
   * `true` si le rattachement au projet n'a pas pu être établi (répertoire courant
   * des pids illisible) : `procs` est alors la liste GLOBALE du poste, et le rapport
   * doit l'annoncer plutôt que laisser croire à un décompte scopé.
   */
  projectScopeBlind = false,
  /**
   * Verdict de disponibilité fourni par l'appelant (la fonction reste PURE, cf
   * `discoverySupported`) — `null` = non sondée, ce qui ne se lit jamais comme
   * « prêt ».
   */
  readiness: IReadinessProbe | null = null,
  /**
   * Décalage de ports CONSTATÉ par l'appelant (`detectPortShift` sur l'état publié)
   * — fourni, comme `readiness`, pour que la composition reste PURE.
   */
  portShift: PortShift | null = null,
): DevStatusReport {
  const nSup = procs.filter((p) => p.role === "supervisor").length;
  const nSrv = procs.filter((p) => p.role === "server").length;
  const nVite = procs.filter((p) => p.role === "vite").length;
  const nMaster = procs.filter((p) => p.role === "master").length;
  const nWorker = procs.filter((p) => p.role === "worker").length;
  const portsUp = ports.filter((p) => p.listening).length;
  const mode = detectRuntimeMode(procs);

  // États incohérents → fail-loud (principe « pas de dégradation silencieuse »).
  const warnings: string[] = [];

  // Cohabitation anormale de plusieurs runtimes (ex. un dev ET un prod tiennent les mêmes
  // ports) — la 1ʳᵉ cause du bug « dev démarré par-dessus prod ». À signaler en priorité.
  // Restreint à CE projet : un dev ici + un prod dans le dossier d'à côté n'a rien
  // d'anormal (chacun ses ports, cf `servers.portPolicy: "auto"`).
  //
  // `procs` NE CONTIENT QUE nos process — la partition par projet est faite par
  // l'appelant, une seule fois : `splitByProject` demande au système le répertoire
  // courant de chaque pid, ce qui coûte un `lsof` hors Linux (mesuré à plus d'une
  // seconde pour un seul process). La faire ICI, en plus, coûtait deux fois le même
  // prix — et surtout n'écartait les étrangers QUE des avertissements : le décompte,
  // les ports et le drapeau `running`, eux, comptaient l'application du voisin.
  const modes = runtimeModes(procs);
  if (modes.size > 1)
    warnings.push(
      `${modes.size} runtimes Nodefony cohabitent sur CE projet ` +
        `(${[...modes].join(" + ")}) — anormal : \`nodefony stop\` pour tout arrêter`,
    );

  // « Empilement » = plusieurs runtimes DE CE PROJET. Depuis que les ports se
  // replient tout seuls (`servers.portPolicy: "auto"`), faire tourner deux apps
  // Nodefony en parallèle est NORMAL — `ps` voit alors 2 superviseurs et 2
  // serveurs, et un compte GLOBAL criait « anormal » sur une situation saine.
  const supPids = procs
    .filter((p) => p.role === "supervisor")
    .map((p) => p.pid);
  // Le pidfile single-instance ne concerne QUE le superviseur dev — pas de warning en
  // mode prod/cluster (où il est légitimement absent).
  if (pid !== null && !supPids.includes(pid))
    warnings.push(
      pidAlive
        ? `pidfile pointe pid ${pid} (vivant) qui n'est pas le superviseur réel — pidfile incohérent`
        : `pidfile pointe pid ${pid} mort — pidfile périmé`,
    );
  // Orphelins = serveur/Vite DEV sans superviseur dev (un kill -9 brutal). N'a de sens
  // qu'en dev : en prod mono / cluster, l'absence de superviseur dev est NORMALE.
  const devSrv = procs.filter(
    (p) => p.mode === "dev" && p.role === "server",
  ).length;
  if (nSup === 0 && (devSrv > 0 || nVite > 0))
    warnings.push(
      "process dev orphelins (serveur/Vite sans superviseur) — `nodefony stop` les nettoiera",
    );
  if (nSup > 1)
    warnings.push(
      `${nSup} superviseurs simultanés sur CE projet — empilement anormal`,
    );
  if (nMaster > 1)
    warnings.push(
      `${nMaster} masters cluster simultanés sur CE projet — empilement anormal`,
    );
  // Plusieurs `server` (rôle prod/dev mono) = empilement ; les workers cluster (rôle
  // distinct) sont, eux, attendus en nombre → exclus de ce contrôle.
  if (nSrv > 1)
    warnings.push(
      `${nSrv} serveurs simultanés sur CE projet — empilement anormal`,
    );

  // Dire d'OÙ vient l'information : un tableau sans mémoire ni CPU, affiché sans un mot,
  // se lit comme un serveur au repos plutôt que comme une mesure absente.
  if (!discoverySupported && procs.length > 0)
    warnings.push(
      "process non observables ici (`ps` indisponible) — topologie lue dans le pidfile et le fichier d'état (ni RSS, ni %CPU, ni Vite)",
    );
  // Le port servi n'est pas celui qu'on a écrit : c'est une divergence entre ce
  // qu'un développeur croit et ce qui est — donc un avertissement, au même titre
  // qu'un pidfile périmé. Sans lui, le rapport affiche « 5153 ✓ UP » et tout a
  // l'air normal, y compris pour qui cherche pourquoi ses requêtes n'arrivent pas.
  if (portShift)
    warnings.push(
      `ports DÉCALÉS — configuration ${portShift.desired.join(", ")} déjà pris ` +
        `→ cette application sert ${portShift.served.join(", ")} ; viser CES ports`,
    );
  // Fail-loud : mieux vaut une liste trop large ANNONCÉE qu'un « aucune instance »
  // faux. Le décompte ci-dessous porte sur tout le poste, pas sur ce projet.
  if (projectScopeBlind)
    warnings.push(
      "appartenance au projet indéterminable (répertoire courant des process illisible — `lsof` absent ?) — liste GLOBALE du poste, `nodefony stop` n'agira que sur ce projet",
    );

  return {
    supported: discoverySupported,
    running: procs.length > 0,
    mode,
    processes: procs,
    ports,
    summary: {
      supervisors: nSup,
      servers: nSrv,
      vites: nVite,
      masters: nMaster,
      workers: nWorker,
      portsUp,
      portsTotal: ports.length,
    },
    warnings,
    pidfile: {
      path: path.relative(cwd, devSupervisorPidFile(cwd)),
      pid,
      alive: pidAlive,
    },
    inProject,
    foreign,
    portOwners: foreignPortOwners(foreign),
    readiness,
    portShift,
  };
}

/**
 * Collecte l'état dev (ps + sonde ports + pidfile) → {@link DevStatusReport} JSON.
 * Best-effort : Windows (pas de `ps` POSIX) → `supported:false`. `opts.includeSelf`
 * (data plane = le serveur DOIT se compter). AUCUN boot kernel requis (observation
 * externe pure) → utilisable depuis le fast-path standalone ET depuis le data plane.
 */
export async function collectDevStatus(
  cwd: string,
  opts: DiscoverOptions & DevObservationDeps = {},
): Promise<DevStatusReport> {
  const pid = readSupervisorPid(cwd);
  // Là où les process ne s'observent pas, on ne rend plus un rapport VIDE : c'était se
  // taire au moment précis où l'on a besoin de savoir ce qui tourne. Le pidfile, le
  // fichier d'état et la sonde TCP ne dépendent d'aucun `ps` — ils répondent partout.
  // Voie ASYNCHRONE par défaut : ce rapport est aussi servi par la page Runtime,
  // DANS le serveur de développement — `ps` et `lsof` synchrones l'y figeaient.
  const observed = await (opts.discover ?? discoverDevProcessesAsync)(opts);
  // Le balayage `ps` est GLOBAL au poste : il faut le ramener à CE projet, sinon on
  // rapporte l'application du voisin comme la sienne. Le repli par fichier d'état,
  // lui, est déjà scopé par construction (le fichier vit sous notre racine).
  const scoped = observed.supported
    ? splitByProject(
        observed.procs,
        cwd,
        opts.getCwd ??
          cwdReaderOf(await processCwdsAsync(observed.procs.map((p) => p.pid))),
      )
    : {
        mine: discoverFromRuntimeState(cwd),
        foreign: [] as DevProcessWithCwd[],
      };
  // Le rattachement à un projet repose sur le répertoire courant d'un pid — une
  // capacité qui se CONSTATE : `lsof` peut manquer (image mince), le lien
  // `/proc/<pid>/cwd` être refusé. Aucun process rattaché alors qu'il en tourne =
  // l'attribution est AVEUGLE, pas « rien à moi ». Écarter dans ce cas serait
  // annoncer « aucune instance » pendant que le serveur répond — un mensonge pire
  // que celui qu'on corrige. On rend alors la liste GLOBALE et on le DIT (warning).
  const cwdBlind =
    observed.procs.length > 0 &&
    scoped.mine.length === 0 &&
    scoped.foreign.every((p) => p.cwd === null);
  // Lu UNE fois : il donne les ports à sonder ET le décalage éventuel.
  const state = readRuntimeState(cwd);
  const ports = await (opts.probe ?? probePorts)(
    defaultDevPorts(cwd, process.env, state),
  );
  // La disponibilité ne se demande qu'à un runtime qui écoute, et JAMAIS à celui
  // d'un autre projet : afficher la disponibilité du voisin sous notre titre
  // serait la variante exacte du « 4 process · 2/2 ports UP » que ce rapport a
  // déjà eu à corriger. Sur des ports fermés, la sonde ne dirait rien de plus
  // que « ✗ DOWN ». Best-effort : `null` (muette) ne vaut jamais « prête ».
  const owners = foreignPortOwners(cwdBlind ? [] : scoped.foreign);
  const listening = ports.find(
    (p) => p.listening && owners[p.port] === undefined,
  );
  const probe = listening
    ? await (opts.probeReadiness ?? probeReadiness)(listening.port)
    : null;
  // Le compte vient du runtime, le détail du fichier qu'il publie. On ne NOMME
  // que si les deux concordent : nommer depuis un fichier en retard d'un cycle
  // ferait chercher une cause déjà levée.
  const readiness = withBlockedBy(probe, cwd);
  // Le décalage se lit dans le fichier que le runtime publie, jamais des ports
  // sondés : ceux-ci sont DÉJÀ les ports effectifs (`defaultDevPorts` lit le même
  // fichier), donc ils ne peuvent pas révéler l'écart avec la configuration.
  const portShift = detectPortShift(state);
  return buildDevStatus(
    cwd,
    pid,
    pid !== null && isPidAlive(pid),
    cwdBlind ? observed.procs : scoped.mine,
    ports,
    isNodefonyProjectDir(cwd),
    observed.supported,
    cwdBlind ? [] : scoped.foreign,
    cwdBlind,
    readiness,
    portShift,
  );
}

/** Version du schéma de `nodefony status --json` — incrémentée à toute rupture. */
export const STATUS_SCHEMA_VERSION = 1;

/**
 * D'où vient le bilan de démarrage rendu par `status --json` :
 * `running` — écrit par un processus qui tourne en ce moment ;
 * `previous` — un serveur tourne, mais ce bilan vient d'un démarrage antérieur
 * (le serveur en cours ne l'a pas encore réécrit : il démarre peut-être) ;
 * `stopped` — rien ne tourne, c'est le bilan du dernier démarrage ;
 * `absent` — aucun démarrage serveur n'a jamais été consigné ici.
 */
export type StatusBootSource = "running" | "previous" | "stopped" | "absent";

/**
 * Le bilan de `nodefony status --json` : l'état des processus, et le bilan du
 * démarrage en disant D'OÙ il vient.
 *
 * Fonction PURE (bilan lu et instant injectés) : rien n'est relancé, et le
 * rapport est éprouvable sans processus.
 *
 * @param report - l'état observé des processus.
 * @param lastBoot - `var/last-boot.json`, ou `null`.
 * @param now - instant de référence (âge du bilan).
 * @returns l'objet à sérialiser.
 */
export function buildStatusJson(
  report: DevStatusReport,
  lastBoot: ILastBoot | null,
  now: number,
): DevStatusReport & {
  schema: number;
  boot: { source: StatusBootSource; note: string } & Partial<ILastBoot>;
} {
  let source: StatusBootSource;
  let note: string;
  if (!lastBoot) {
    source = "absent";
    note = "aucun démarrage serveur consigné dans var/last-boot.json";
  } else if (report.processes.some((p) => p.pid === lastBoot.pid)) {
    source = "running";
    note = "bilan du serveur qui tourne";
  } else if (report.running) {
    source = "previous";
    note =
      "un serveur tourne, mais ce bilan vient d'un démarrage antérieur " +
      `(${formatAge(lastBoot.timestamp, now)}) — il n'est pas encore réécrit`;
  } else {
    source = "stopped";
    note =
      "aucun serveur ne tourne : bilan du dernier démarrage " +
      `(${formatAge(lastBoot.timestamp, now)})`;
  }
  return {
    schema: STATUS_SCHEMA_VERSION,
    ...report,
    boot: { source, note, ...lastBoot },
  };
}

/**
 * Collecte (ps + ports + pidfile) puis écrit le rapport status sur stdout.
 *
 * @returns le code de sortie : `EX_OK` si un runtime de CE projet tourne,
 *   `EX_UNAVAILABLE` sinon — cf {@link STATUS_PAGE}. Avec `requireStopped`, le
 *   MÊME verdict inversé : `EX_OK` si rien ne tourne (sans rien écrire),
 *   `EX_UNAVAILABLE` et le geste sinon.
 */
export async function runStatusReport(
  cwd: string,
  deps: DevObservationDeps = {},
  opts: { json?: boolean; requireStopped?: boolean } = {},
): Promise<number> {
  // CLI standalone : le process appelant n'est PAS un process dev → `includeSelf` neutre.
  const report = await collectDevStatus(cwd, deps);
  const write = deps.write ?? ((chunk: string) => writeSync(1, chunk));
  // Une PRÉCONDITION, posée avant une étape qui démarrera ce projet (`test:e2e`
  // d'une application générée) : le refus du lanceur — un runtime de CE projet
  // tourne déjà — tombait APRÈS le build. Même règle (`report.running`), dite
  // plus tôt ; muette quand elle passe, elle ne pollue pas la chaîne qu'elle ouvre.
  if (opts.requireStopped) {
    if (!report.running) return SysExit.OK;
    write(
      "⛔ un runtime Nodefony de CE projet tourne déjà — `nodefony stop` " +
        "l'arrête, `nodefony status` le décrit\n",
    );
    return SysExit.UNAVAILABLE;
  }
  if (opts.json) {
    write(
      `${JSON.stringify(buildStatusJson(report, readLastBoot(cwd), Date.now()), null, 2)}\n`,
    );
    return report.running ? SysExit.OK : SysExit.UNAVAILABLE;
  }
  const lines: string[] = [];
  // La table n'est composée QUE pour l'affichage CLI, et seulement s'il y a un
  // voisin : sans projet étranger elle n'apprendrait rien, et son coût (un
  // `package.json` lu par projet) ne se paierait pour personne.
  const projects =
    report.foreign.length > 0
      ? buildProjectTable(
          cwd,
          report.processes,
          report.foreign,
          report.ports.filter((p) => p.listening).map((p) => p.port),
        )
      : [];
  // Les ports d'un voisin se SONDENT, comme les nôtres : c'est une connexion TCP
  // locale, et un projet dont le serveur est vivant mérite mieux qu'un « déclaré »
  // qui laisse croire au doute. Ne restent « déclarés » que les ports qu'aucune
  // sonde n'a pu atteindre.
  const portsVoisins = [
    ...new Set(projects.filter((p) => !p.current).flatMap((p) => p.ports)),
  ].filter((port) => !report.ports.some((p) => p.port === port));
  const neighborProbes =
    portsVoisins.length > 0
      ? await (deps.probe ?? probePorts)(portsVoisins)
      : [];
  renderStatus(lines, report, projects, neighborProbes);
  // UN écrit synchrone (writeSync) → jamais tronqué par l'exit qui suit.
  write(lines.join("\n") + "\n");
  // Le VERDICT sort aussi par le code de retour, et pas seulement à l'écran :
  // qui lance un serveur en arrière-plan ne lit pas ce rapport — il enchaîne une
  // commande. Sans code distinct, « rien ne tourne » et « tout va bien » se
  // ressemblent pour un script, et un `curl` que le voisin honore achève de
  // convaincre. Même convention que `systemctl is-active` ou `pgrep`.
  return report.running ? SysExit.OK : SysExit.UNAVAILABLE;
}

/**
 * Tableau ANSI des process dev (RÔLE/PID/PPID/UPTIME/RSS/%CPU + `↳ bundles`) —
 * LE gabarit partagé `nodefony status` ⇄ bilan de fin de boot (même topologie,
 * même sérieux). `indent` décale toute la grille (le bilan l'aligne sous ses
 * lignes `➜`).
 *
 * Largeur de la colonne RÔLE = plus long label réel (labels courts : supervisor /
 * server / vite) → alignement stable. Le détail des bundles Vite passe sur une 2ᵉ
 * ligne indentée (hors colonne) au lieu de faire déborder la grille.
 */
export function renderProcessTable(
  lines: string[],
  procs: readonly DevProcessInfo[],
  indent: string = "  ",
): void {
  const roleW = Math.max(4, ...procs.map((p) => p.label.length));
  lines.push(
    `${ANSI.dim}${indent}${"RÔLE".padEnd(roleW)}  ${"PID".padEnd(7)}  ${"PPID".padEnd(7)}  ${"UPTIME".padEnd(9)}  ${"RSS".padEnd(9)}  %CPU${ANSI.reset}`,
    `${ANSI.dim}${indent}${"─".repeat(roleW + 46)}${ANSI.reset}`,
  );
  for (const p of procs) {
    const color =
      p.role === "supervisor" || p.role === "master"
        ? ANSI.cyan
        : p.role === "server" || p.role === "worker"
          ? ANSI.green
          : ANSI.dim;
    lines.push(
      `${indent}${color}${p.label.padEnd(roleW)}${ANSI.reset}  ` +
        `${String(p.pid).padEnd(7)}  ${String(p.ppid).padEnd(7)}  ` +
        `${formatUptime(p.uptimeSec).padEnd(9)}  ` +
        `${Cli.niceBytes(p.rssKb * 1024).padEnd(9)}  ${p.cpu.toFixed(1)}`,
    );
    if (p.detail)
      lines.push(
        `${indent}  ${ANSI.dim}↳ ${p.detail.replace(/\+/g, ", ")}${ANSI.reset}`,
      );
  }
}

/**
 * Bloc des runtimes ÉTRANGERS — même mise en forme que `nodefony stop` (une seule
 * implémentation, `formatForeignRuntimes`), y compris les commandes exactes pour
 * aller les arrêter. `status` les taisait tout en les COMPTANT comme les siens : le
 * dev voyait « 4 process » sans savoir qu'aucun n'était à lui.
 */
function renderForeign(
  lines: string[],
  report: DevStatusReport,
  /**
   * Table des projets vivants. Vide par défaut : un appelant qui ne la fournit
   * pas obtient EXACTEMENT le rendu d'avant — le bloc est un ajout, jamais une
   * réécriture de ce rendu.
   */
  projects: readonly IProjectRuntime[] = [],
  neighborProbes: readonly PortState[] = [],
): void {
  if (report.foreign.length === 0) return;
  // Un projet voisin se lit comme le nôtre : MÊME tableau, sous son nom. La liste
  // à plat qu'affichait `status` répétait ce que les blocs disent déjà, et le
  // lecteur devait recouper trois endroits pour répondre à « qui tient mon port ».
  const voisins = projects.filter((p) => !p.current);
  if (voisins.length === 0) {
    lines.push(
      `  ${ANSI.dim}${report.foreign.length} runtime(s) d'un AUTRE projet sur ce poste (non comptés ci-dessus) :${ANSI.reset}`,
      ...formatForeignRuntimes(report.foreign).map(
        (l) => `${ANSI.dim}${l}${ANSI.reset}`,
      ),
    );
    return;
  }
  // Les sondes DÉJÀ faites sont transmises : ce sont les mêmes ports, il n'y a
  // aucune raison de les présenter deux fois avec deux degrés de certitude.
  for (const project of voisins)
    renderProjectBlock(
      lines,
      project,
      [...report.ports, ...neighborProbes],
      report.portOwners,
    );
}

/**
 * Bloc d'UN projet : son nom, sa racine, ses process, ses ports.
 *
 * Le projet courant et un voisin s'affichent pareil — la seule différence est le
 * repère `▸` et le fait que NOS ports sont sondés quand ceux d'un voisin sont
 * seulement DÉCLARÉS (il publie son état, on ne va pas frapper à sa porte). Cette
 * nuance est écrite plutôt que gommée : un port « déclaré » n'est pas un port
 * vérifié, et laisser croire l'inverse est le genre de raccourci qui fait
 * chercher une panne au mauvais endroit.
 */
function renderProjectBlock(
  lines: string[],
  project: IProjectRuntime,
  /** États sondés — fournis pour NOTRE projet seulement. */
  probes: readonly PortState[] = [],
  owners: Readonly<Partial<Record<number, string>>> = {},
): void {
  const label = project.current
    ? `${ANSI.cyan}▸ ${ANSI.bold}${project.name}${ANSI.reset} ${ANSI.dim}— ce projet${ANSI.reset}`
    : `  ${ANSI.bold}${project.name}${ANSI.reset}`;
  const source =
    project.nameSource === "dossier"
      ? ` ${ANSI.dim}(nom du dossier — aucun nom dans package.json)${ANSI.reset}`
      : "";
  lines.push(
    "",
    `  ${label}${source}`,
    `    ${ANSI.dim}${project.root}${ANSI.reset}`,
  );
  if (project.procs.length > 0)
    renderProcessTable(lines, project.procs, "    ");

  // Un port dont la SONDE a déjà répondu ne se présente pas comme « non sondé » :
  // le rapport porte l'état de tous les ports qu'il a interrogés, et `portOwners`
  // dit à qui ils appartiennent. Annoncer « déclaré, non sondé » un port que la
  // ligne du dessus donne pour occupé est un mensonge du rapport sur lui-même —
  // exactement le genre d'écart qui fait douter de tout le reste.
  const rendered = project.ports.map((port) => {
    const probe = probes.find((s) => s.port === port);
    const heldBy = owners[port];
    // Un port déclaré par ce projet mais attribué à un AUTRE trahit un état
    // périmé : le dire plutôt que rendre un verdict qui semblerait le sien.
    if (heldBy !== undefined && heldBy !== project.root)
      return `${port} ${ANSI.yellow}tenu par ${heldBy}${ANSI.reset}`;
    if (probe)
      return probe.listening
        ? `${port} ${ANSI.green}✓ écoute${ANSI.reset}`
        : `${port} ${ANSI.red}✗ silencieux${ANSI.reset}`;
    return `${port} ${ANSI.dim}déclaré${ANSI.reset}`;
  });
  if (rendered.length > 0)
    lines.push(`    ${ANSI.dim}ports${ANSI.reset}   ${rendered.join("   ")}`);
  if (rendered.some((r) => r.includes("déclaré")))
    lines.push(
      `    ${ANSI.dim}        « déclaré » = publié par le projet, pas sondé par cette commande${ANSI.reset}`,
    );
}

/**
 * Résumé de fin — ce que le lecteur doit retenir, et le geste qui suit.
 *
 * Il n'est écrit QUE si un voisin existe : dans le cas nominal (une seule
 * application), expliquer le cloisonnement serait du bruit. C'est l'inverse qui
 * a coûté cher — voir « aucune instance » avec un serveur qui répond, sans que
 * rien ne dise que les deux phrases parlent de projets différents.
 */
function renderSummary(
  lines: string[],
  report: DevStatusReport,
  projects: readonly IProjectRuntime[],
): void {
  const voisins = projects.filter((p) => !p.current);
  if (voisins.length === 0) return;
  const nVoisinProcs = voisins.reduce((n, p) => n + p.procs.length, 0);
  const aMoi = report.processes.length;
  const portsUp = report.ports.filter((p) => p.listening).length;
  const pluriel = voisins.length > 1 ? "s" : "";
  lines.push(
    "",
    `  ${ANSI.bold}Résumé${ANSI.reset}`,
    // Hors projet, « ce projet » n'a aucun référent : le résumé dirait « rien ne
    // tourne » d'une application qui n'existe pas, et l'on retomberait dans la
    // contradiction que le titre vient de lever.
    report.inProject
      ? `    ce projet : ${aMoi === 0 ? `${ANSI.yellow}rien ne tourne${ANSI.reset}` : `${aMoi} process · ${portsUp}/${report.ports.length} ports en écoute`}`
      : `    ici       : ${ANSI.dim}aucun projet Nodefony${ANSI.reset}`,
    // « voisin » suppose qu'on est quelque part : hors projet, ce sont simplement
    // les projets du poste.
    report.inProject
      ? `    voisin${pluriel}   : ${voisins.length} projet${pluriel} · ${nVoisinProcs} process`
      : `    ailleurs  : ${voisins.length} projet${pluriel} · ${nVoisinProcs} process`,
    // L'explication suit la SITUATION : rappeler ce que « aucune instance » veut
    // dire à quelqu'un dont l'application tourne serait répondre à côté.
    ...(!report.inProject
      ? [
          `    ${ANSI.dim}place-toi dans un projet pour le piloter, ou vise-le par son nom${ANSI.reset}`,
          `    ${ANSI.dim}depuis ici — status et stop n'agissent jamais que sur UN projet.${ANSI.reset}`,
        ]
      : aMoi === 0
        ? [
            `    ${ANSI.dim}status et stop ne voient QUE ce projet : « aucune instance » signifie${ANSI.reset}`,
            `    ${ANSI.dim}« aucune à MOI », jamais « rien ne tourne sur ce poste ».${ANSI.reset}`,
          ]
        : [
            `    ${ANSI.dim}les process du haut sont ceux de CE projet ; le${pluriel} voisin${pluriel} n'${voisins.length > 1 ? "en font" : "en fait"} pas partie${ANSI.reset}`,
            `    ${ANSI.dim}et ${voisins.length > 1 ? "ne sont" : "n'est"} ni compté${pluriel} dans la synthèse, ni arrêté${pluriel} par ${ANSI.reset}${ANSI.cyan}nodefony stop${ANSI.reset}${ANSI.dim}.${ANSI.reset}`,
          ]),
    `    ${ANSI.dim}arrêter ${report.inProject ? "un voisin" : "l'un d'eux"}, sans changer de dossier : ${ANSI.reset}${ANSI.cyan}nodefony stop ${voisins[0]?.name ?? ""}${ANSI.reset}`,
  );
}

/**
 * Ligne d'état des ports. `listening` seul ne dit pas à QUI : un port tenu par le
 * projet voisin s'affichait `✓ UP` sous le titre de notre application. Le
 * propriétaire connu est donc nommé, et un port étranger n'est jamais un verdict
 * sur notre runtime.
 */
function portsLine(
  ports: readonly PortState[],
  owners: Readonly<Partial<Record<number, string>>>,
  upLabel: string,
  freeLabel: string,
): string {
  return ports
    .map((p) => {
      switch (portOwnership(p, owners)) {
        case "free":
          return `${p.port} ${freeLabel}`;
        case "foreign":
          return `${p.port} ${ANSI.yellow}occupé par ${owners[p.port]}${ANSI.reset}`;
        case "occupied":
        default:
          return `${p.port} ${upLabel}`;
      }
    })
    .join("   ");
}

/**
 * Rend le {@link DevStatusReport} en ANSI (tableau + ports + synthèse + warnings)
 * dans `lines`.
 *
 * `projects` est FACULTATIF : omis, le rendu est identique à celui d'avant. Il
 * n'entre pas dans {@link DevStatusReport} parce que le rapport est aussi le
 * contrat du data plane — nommer les projets exige de lire un `package.json` par
 * projet voisin, un coût que la console d'administration n'a pas demandé.
 */
function renderStatus(
  lines: string[],
  report: DevStatusReport,
  projects: readonly IProjectRuntime[] = [],
  /** États des ports des projets VOISINS, réellement sondés par l'appelant. */
  neighborProbes: readonly PortState[] = [],
): void {
  const tag = `${ANSI.dim}[status]${ANSI.reset}`;
  const { processes: procs } = report;

  // VÉRITÉ = `ps` (process réels), pas le pidfile : un PID recyclé ferait croire le
  // superviseur vivant. Aucun process dev réel → état « repos », et le pidfile n'est
  // qu'un indice (absent / périmé : pid mort, ou vivant mais étranger).
  if (!report.running) {
    const { pid, alive } = report.pidfile;
    const pidNote =
      pid === null
        ? `${ANSI.dim}absent${ANSI.reset}`
        : alive
          ? `${ANSI.yellow}périmé (pid ${pid} vivant mais non-superviseur)${ANSI.reset}`
          : `${ANSI.yellow}périmé (pid ${pid} mort)${ANSI.reset}`;
    // Quand des projets voisins sont détaillés plus bas, deux lignes deviennent du
    // BRUIT et l'une d'elles trompe : le pidfile d'un dossier qui n'est pas un
    // projet ne veut rien dire, et « 5151 occupé par <racine> » redit — moins bien
    // — ce que le bloc de ce projet montre avec ses process et ses ports sondés.
    const detaille = projects.some((p) => !p.current);
    lines.push(
      "",
      // « aucune instance de CE PROJET » présuppose un projet — et se contredisait
      // avec la ligne suivante, qui annonce qu'il n'y en a pas. Hors projet, le
      // titre dit d'abord OÙ l'on est ; ce qui tourne ailleurs est rapporté après.
      report.inProject
        ? `${tag} ${ANSI.bold}Nodefony dev — aucune instance de ce projet en cours${ANSI.reset}`
        : `${tag} ${ANSI.bold}Nodefony — ce dossier n'est pas un projet Nodefony${ANSI.reset}`,
      ...(report.inProject
        ? [
            `  ${ANSI.dim}pidfile${ANSI.reset}  ${report.pidfile.path} — ${pidNote}`,
          ]
        : []),
      // Les ports de la CONVENTION (5151/5152) ne sont ceux de personne ici : les
      // sonder depuis un dossier quelconque et titrer « libre » laisse croire à un
      // verdict sur une application qui n'existe pas. On ne les montre que dans un
      // projet, et seulement si aucun bloc de projet ne les rapporte déjà.
      ...(detaille || !report.inProject
        ? []
        : [
            `  ${ANSI.dim}ports${ANSI.reset}    ${portsLine(
              report.ports,
              report.portOwners,
              `${ANSI.yellow}occupé${ANSI.reset}`,
              `${ANSI.dim}libre${ANSI.reset}`,
            )}`,
          ]),
      // Hors projet, « lance nodefony dev » serait un conseil voué à l'échec →
      // dire pourquoi (le titre l'a annoncé) puis les deux sorties.
      report.inProject
        ? `  ${ANSI.dim}→ lance ${ANSI.reset}${ANSI.cyan}nodefony dev${ANSI.reset}${ANSI.dim} pour démarrer${ANSI.reset}`
        : `  ${ANSI.dim}aucun package.json qui dépende de « nodefony » ici${ANSI.reset}\n` +
            `  ${ANSI.dim}→ place-toi à la racine d'une app, ou crée-en une : ${ANSI.reset}${ANSI.cyan}nodefony create app${ANSI.reset}`,
    );
    renderForeign(lines, report, projects, neighborProbes);
    renderSummary(lines, report, projects);
    lines.push("");
    return;
  }

  lines.push(
    "",
    `${tag} ${ANSI.bold}Nodefony ${runtimeLabel(report.mode)} — ${procs.length} process${ANSI.reset}`,
  );
  // Hors projet : les process listés appartiennent à D'AUTRES dossiers — le dire,
  // sinon « stop » d'ici ne les touchera pas (scoping projet) et le dev tourne en rond.
  if (!report.inProject) {
    lines.push(
      `  ${ANSI.yellow}⚠ ce dossier n'est pas un projet Nodefony${ANSI.reset}${ANSI.dim} — vue globale du poste ;` +
        ` stop/dev se lancent depuis la racine d'une app (ou nodefony stop --all)${ANSI.reset}`,
    );
  }
  lines.push("");
  renderProcessTable(lines, procs);

  lines.push(
    "",
    `  ${ANSI.dim}ports serveur${ANSI.reset} : ${portsLine(
      report.ports,
      report.portOwners,
      `${ANSI.green}✓ UP${ANSI.reset}`,
      `${ANSI.red}✗ DOWN${ANSI.reset}`,
    )}`,
    `  ${ANSI.dim}synthèse${ANSI.reset}      : ${summaryLine(report)}`,
  );
  // « Les ports répondent » et « le pod sert » sont deux questions. Tant que la
  // seconde n'a pas de réponse (sonde muette, ports fermés), on ne l'invente pas.
  if (report.readiness !== null) {
    lines.push(
      `  ${ANSI.dim}disponibilité${ANSI.reset} : ${readinessLine(report.readiness)}`,
    );
  }
  for (const w of report.warnings)
    lines.push(`  ${ANSI.yellow}⚠ ${w}${ANSI.reset}`);
  renderForeign(lines, report, projects, neighborProbes);
  renderSummary(lines, report, projects);
  lines.push("");
}

/** Libellé du mode runtime pour le titre du rapport (`dev`/`production`/`cluster`). */
function runtimeLabel(mode: RuntimeMode | null): string {
  if (mode === "prod") return "production";
  if (mode === "cluster") return "cluster";
  if (mode === "dev") return "dev";
  return "runtime"; // que des Vite orphelins ou mode indéterminé
}

/**
 * Ajoute au verdict de la sonde le DÉTAIL que le serveur publie sur le disque.
 *
 * Deux sources, une règle : **le compte fait foi, le détail ne fait qu'illustrer.**
 * Le compte vient du runtime interrogé à l'instant ; le détail vient d'un fichier
 * qui peut avoir un cycle de retard. S'ils ne concordent pas — un contributeur
 * libéré entre-temps, un fichier d'un process mort, aucun fichier —, on garde le
 * compte seul. Un nom faux coûte plus cher qu'une absence de nom : il envoie
 * chercher une cause qui n'existe plus.
 *
 * @param probe - verdict rendu par le runtime, ou `null` s'il n'a rien dit.
 * @param cwd - racine du projet, où le serveur publie son détail.
 * @returns le verdict, enrichi seulement si les deux sources s'accordent.
 */
function withBlockedBy(
  probe: IReadinessProbe | null,
  cwd: string,
): IReadinessProbe | null {
  if (probe === null || probe.blocked === 0) {
    return probe;
  }
  const publies = readReadinessState(cwd);
  if (publies === null) {
    return probe;
  }
  const retenant = publies.filter((c) => !c.ready);
  if (retenant.length !== probe.blocked) {
    return probe;
  }
  return {
    ...probe,
    blockedBy: retenant.map((c) =>
      c.reason === undefined
        ? { name: c.name }
        : { name: c.name, reason: c.reason },
    ),
  };
}

/**
 * Ligne de disponibilité — ce que l'orchestrateur ferait de ce pod. Retenu, elle
 * NOMME la conséquence (aucun trafic) : « 503 » seul n'apprend rien à qui n'a pas
 * la doctrine k8s en tête, et c'est précisément le moment où l'on cherche.
 */
function readinessLine(probe: IReadinessProbe): string {
  if (probe.ready) {
    return `${ANSI.green}✓ prête${ANSI.reset} ${ANSI.dim}— /readyz rend 200${ANSI.reset}`;
  }
  // Nommer quand on sait : « 1 composant retient » n'apprend rien à qui cherche,
  // et c'est exactement le moment où l'on cherche. Le compte reste le repli.
  const qui =
    probe.blockedBy !== undefined && probe.blockedBy.length > 0
      ? probe.blockedBy
          .map((c) => (c.reason ? `${c.name} (${c.reason})` : c.name))
          .join(", ")
      : probe.blocked > 0
        ? `${probe.blocked} composant${probe.blocked > 1 ? "s" : ""} retien${probe.blocked > 1 ? "nent" : "t"} la mise en service`
        : "boot pas terminé";
  return (
    `${ANSI.yellow}⚠ RETENUE${ANSI.reset} ${ANSI.dim}— ${qui} ; ` +
    `/readyz rend 503, l'orchestrateur n'envoie AUCUN trafic${ANSI.reset}`
  );
}

/** Ligne de synthèse : segments non-nuls seulement (s'adapte à dev / prod / cluster). */
function summaryLine(report: DevStatusReport): string {
  const s = report.summary;
  const seg: string[] = [];
  if (s.supervisors) seg.push(`${s.supervisors} superviseur`);
  if (s.masters) seg.push(`${s.masters} master`);
  if (s.workers) seg.push(`${s.workers} worker`);
  if (s.servers) seg.push(`${s.servers} serveur`);
  if (s.vites) seg.push(`${s.vites} Vite`);
  seg.push(`${s.portsUp}/${s.portsTotal} ports UP`);
  return seg.join(" · ");
}
