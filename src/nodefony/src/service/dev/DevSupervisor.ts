import { spawn, type ChildProcess } from "node:child_process";
import { existsSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { Nodefony } from "../../Nodefony";
import path from "node:path";
import { waitBootVerdict } from "./bootVerdict";
import {
  DEV_BUILD_ISSUE_ENV,
  DEV_RELOAD_ENV,
  devSupervisorMode,
  isDebugRequested,
  type StartupOutputMode,
} from "./outputMode";
import { isTerminal } from "../../runtime/isTerminal";
import {
  DEV_CHANNEL,
  DEV_CHILD_ENV,
  listenToServer,
  sendToServer,
} from "./devChannel";
import { HeldReadyAnnouncer, HeldServiceRegistry } from "./heldServices";
import { DevTerminal } from "./DevTerminal";
import { shouldColorize } from "../../kernel/checks/report";
import { brandMark, resolveBrandCharset } from "../../cli/brand";
import { type ICliManifest } from "../../cli/completion";
import { childExecArgv } from "./detachedStart";
import { refreshProjectSymbols } from "../../cli/symbolsGenerate";
import {
  clearRuntimeState,
  readSupervisorSuspension,
  readRuntimeState,
  readyAnnouncement,
  signalChildTree,
  spawnsAsGroupLeader,
  onProcessEnded,
} from "./devProcess";
import { installShutdownSignals } from "./shutdownSignals";
import { DebugSession } from "./debugSession";
import { RestartCycle } from "./restartCycle";
import { ANSI } from "./ansi";
import {
  APP_MODULES_DIR,
  attachWatcherErrorGuard,
  CORE_BROWSER_SOURCE_ROOT,
  DEV_WATCH_PATHS,
  hasWatchedSourceNewerThan,
  isBrowserOnlySource,
  isIgnoredWatchPath,
  localModuleDirOf,
  needsServerRestart,
  planStandaloneRebuild,
  shouldIgnoreWatchEntry,
  watchSources,
  type ISourceWatcher,
  type IWatchHandle,
  type WatchFunction,
} from "./devWatch";
import {
  APP_DEV_BUILD_ARGS,
  DIRECT_BINS,
  directBuildPlan,
  isRootDistStale,
  PACKAGE_DECLARATIONS_ARGS,
  PACKAGE_DEV_BUILD_ARGS,
  planBinInvocation,
  readWorkspaceInfo,
  resolveLocalBin,
  type IBinInvocation,
  type IWorkspaceInfo,
} from "./devBuildPlan";
import {
  relayedTerminalEnv,
  relayServerOutput,
  routeServerMessages,
  type IServerMessageRoutes,
} from "./serverMessages";
import {
  failedTaskOutput,
  runCapturedCommand,
  type IRunCapturedOptions,
} from "./capturedCommand";
import { crashVerdict } from "./crashVerdict";
import { ServerPortWatch } from "./serverPorts";
import { SingleInstanceLock } from "./singleInstance";
import { DevBuilder } from "./DevBuilder";
import { PromptSession } from "./devPromptSetup";
import {
  fullscreenOptions,
  processTerminalEnvironment,
  readProjectName,
} from "./devTerminalSetup";

// Les règles du watch vivent dans `devWatch.ts` ; le superviseur les ré-exporte
// pour que chaque consommateur garde son import. Importées puis exportées (et non
// `export … from`) : le nom reste LIÉ ici, donc les `{@link isIgnoredWatchPath}`
// de la classe se résolvent.
export {
  APP_MODULES_DIR,
  attachWatcherErrorGuard,
  CORE_BROWSER_SOURCE_ROOT,
  DEV_WATCH_PATHS,
  hasWatchedSourceNewerThan,
  isBrowserOnlySource,
  isIgnoredWatchPath,
  localModuleDirOf,
  needsServerRestart,
  planStandaloneRebuild,
  shouldIgnoreWatchEntry,
  watchSources,
};
export type { ISourceWatcher, IWatchHandle, WatchFunction };

// Le plan de build vit dans `devBuildPlan.ts` et l'exécution capturée dans
// `capturedCommand.ts` ; le superviseur les ré-exporte, même patron que le watch.
export {
  APP_DEV_BUILD_ARGS,
  DIRECT_BINS,
  directBuildPlan,
  failedTaskOutput,
  isRootDistStale,
  PACKAGE_DECLARATIONS_ARGS,
  PACKAGE_DEV_BUILD_ARGS,
  planBinInvocation,
  readWorkspaceInfo,
  resolveLocalBin,
  runCapturedCommand,
};
export type { IBinInvocation, IRunCapturedOptions, IWorkspaceInfo };

// Le rendu vu du superviseur vit dans `outputMode.ts`, l'aiguillage de la sortie
// et des messages du serveur dans `serverMessages.ts` ; le superviseur les
// ré-exporte, même patron que le watch.
export {
  devSupervisorMode,
  relayedTerminalEnv,
  relayServerOutput,
  routeServerMessages,
};
export type { IServerMessageRoutes };

// Le nom du projet pour la barre vit avec la négociation du terminal
// (`devTerminalSetup.ts`) ; importé puis exporté, même patron que le watch.
export { readProjectName };

/** Options du superviseur de dev. */
export interface DevSupervisorOptions {
  /** Racine du projet (cwd). */
  readonly cwd: string;
  /** Dossiers/fichiers backend surveillés (relatifs au cwd). */
  readonly paths?: readonly string[];
  /** Délai d'anti-rebond avant rebuild+restart (ms). */
  readonly debounceMs?: number;
  /** Variable d'env injectée dans l'enfant pour le distinguer du parent. */
  readonly childEnvKey?: string;
  /**
   * Ports serveur à attendre **libres** avant de relancer l'enfant (évite
   * `EADDRINUSE` au restart). Défaut : `[5151, 5152]` (HTTP/HTTPS Nodefony) ou
   * `NF_DEV_PORTS` (liste séparée par des virgules). Les ports Vite ne sont
   * pas listés : chaque hôte Vite s'arrête avec le serveur qui le tient, et
   * chaque instance a son propre port-retry au redémarrage.
   */
  readonly ports?: readonly number[];
  /**
   * Les commandes INTÉGRÉES du CLI, construites en mémoire par la commande qui
   * lance ce superviseur (`CliKernel.buildBuiltinManifest`). L'invite les
   * fusionne au manifeste du disque (`mergeManifests`, comme le TAB du shell) :
   * le disque n'est écrit que par le serveur, à son démarrage — sans elles, le
   * premier lancement ne connaîtrait aucun refus déclaré (`prompt: "refuse"`).
   */
  readonly builtinManifest?: () => ICliManifest;
}

/**
 * Lignes « ↻ changement » écrites par cycle : au-delà, une seule ligne dit que
 * le reste est regroupé (un `git checkout` touche des milliers de fichiers).
 */
export const WATCH_LOG_MAX = 5;

/**
 * Cadence de re-vérification du verrou de suspension du superviseur.
 *
 * Assez court pour que le rechargement suive de près la fin du job, assez long pour ne
 * pas relire un fichier en boucle serrée pendant un `npm install` d'une minute.
 */
const SUSPENSION_RECHECK_MS = 1000;

/** Pause avant un redémarrage après crash rapide (laisse les ports se libérer). */
const RETRY_DELAY_MS = 1200;
/**
 * Délai max d'attente de l'écoute des ports après un (re)spawn avant de signaler
 * un boot qui ne vient pas. Le boot dev peut être lent (Vite + modules) → marge
 * large : on ne crie au loup que si le serveur est vraiment muet.
 */
const READY_TIMEOUT_MS = 30000;
/** Cadence de sonde « le serveur écoute-t-il ? » après un (re)spawn. */
const READY_POLL_MS = 200;
/**
 * Borne de l'attente « le serveur relancé écoute » à la fin d'un cycle de
 * rechargement (cf `DevSupervisor.#waitChildSettled`). Au-delà, un boot qui
 * pend ne retient plus la correction que le développeur vient de sauver : le
 * rejeu le remplace. Le boot d'un enfant en développement en prend ~3,5.
 */
const SWAP_SETTLE_MAX_MS = 10000;
/**
 * Fenêtre de stabilisation du verdict de santé après que les ports écoutent. Les ports
 * TCP acceptent (bind OS) AVANT que le Kernel finalise `bootServers` / la fin du boot →
 * `livez.degraded` est transitoirement vrai (`healthy=false` tant qu'aucun serveur n'est
 * encore enregistré). On re-sonde jusqu'au verdict STABLE (`booted:true`) au plus ce
 * délai avant de conclure : crier « dégradé » à tort érode la confiance dans le signal
 * (anti-pattern « au loup », l'inverse du but de la sonde).
 */
const DEGRADED_SETTLE_MS = 5000;

/**
 * Superviseur de développement « auto-restart » (modèle nodemon, cloud-native :
 * le process serveur est jetable).
 *
 * Topologie : ce process **parent** ne boote PAS le kernel applicatif — il
 * `spawn` le serveur dans un process **enfant** (même commande + variable d'env
 * `NF_DEV_CHILD=1`), surveille les sources **backend** et, à chaque
 * changement, rebuild puis **redémarre l'enfant**.
 *
 * Le restart doit emporter l'**arbre** de l'enfant, sans quoi chaque sauvegarde
 * laisse un orphelin retenant son port. Deux grammaires y mènent, une par
 * famille de système, et une seule implémentation les porte
 * (`signalProcessGroup`) : en POSIX l'enfant est spawné **detached**, donc
 * leader d'un groupe que `process.kill(-pid, …)` emporte d'un coup ; sous
 * Windows, où les groupes POSIX n'existent pas, il est au contraire
 * **rattaché** pour que `taskkill /T` puisse descendre la filiation. Avant
 * chaque relance, le superviseur attend que les ports serveur soient libres
 * (anti-`EADDRINUSE`) et retente de façon bornée si l'enfant crashe
 * immédiatement.
 *
 * Les services de longue durée que l'enfant demande (Vite, demain un serveur
 * d'inférence) ne sont PAS dans cet arbre : le superviseur les PORTE
 * (`HeldServiceRegistry`, ADR-0030) — ils survivent au redémarrage de
 * l'enfant, et ne sont relancés que si leur empreinte change.
 *
 * Pourquoi pas de HMR backend : Node ne décharge pas un module ESM déjà importé →
 * un re-bundle du `dist/` ne rechargerait rien. Le restart de process est le seul
 * rechargement backend fiable. Le **frontend** (Vite) garde son HMR : le dossier
 * `frontend/` est exclu de la surveillance → une modif front ne redémarre pas le
 * serveur.
 */
export class DevSupervisor {
  readonly #cwd: string;
  /** Un échec de régénération du graphe symbolique n'est dit qu'une fois. */
  #symbolsWarned = false;
  readonly #paths: readonly string[];
  readonly #childEnvKey: string;
  /**
   * Où parlent les lignes `[dev]` : la sortie standard, sauf en rendu `json`
   * — ce flux appartient alors au bilan JSON du serveur, et une seule ligne
   * étrangère casserait le `| jq` qui le lit. Elles passent sur la sortie
   * d'erreur, où un humain les voit toujours.
   */
  readonly #out: NodeJS.WriteStream;
  /** Rendu du démarrage demandé — le même que celui du serveur. */
  readonly #mode: StartupOutputMode;
  /** Rechargements à chaud depuis le lancement — affichés par le serveur. */
  #reloads = 0;
  /**
   * Le terminal, dont le superviseur est le SEUL écrivain en rendu humain
   * (ADR-0013 §1) : la sortie du serveur y arrive par des tubes, les lignes
   * `[dev]` aussi. `null` hors rendu humain (`plain`, `json`, `--debug`, pas
   * de terminal) : le serveur hérite alors du terminal, comme avant.
   */
  #terminal: DevTerminal | null = null;
  /**
   * Les services de longue durée que le serveur demande de PORTER (Vite,
   * demain un serveur d'inférence — ADR-0030) : ils survivent à ses
   * redémarrages. `null` tant qu'aucun plan n'est arrivé.
   */
  #held: HeldServiceRegistry | null = null;
  /**
   * Le serveur tourne-t-il en `--debug` ? Alors il ne rend pas de bilan, et le
   * superviseur annonce lui-même qu'il est prêt.
   */
  readonly #childDebug: boolean;
  /**
   * Mode débogage demandé depuis le Deck (`/debug`) : le serveur est relancé
   * avec `--debug --inspect`, sa sortie TRANSITE toujours par le terminal —
   * au contraire de `--debug` tapé au shell, la porte de secours (ADR-0013 §10).
   */
  readonly #debugSession = new DebugSession();
  /** L'invite : lancements, report du rechargement, voie en direct, manifeste. */
  readonly #prompt: PromptSession;
  /** Verrou d'instance unique du projet — seul à lire et écrire le pidfile. */
  readonly #instanceLock: SingleInstanceLock;
  /** Ports surveillés et leur état — seul propriétaire de leurs relevés. */
  readonly #portWatch: ServerPortWatch;
  /** Les builds : exécution, indicateur d'étape, verdict du démarrage. */
  readonly #builder: DevBuilder;

  #child: ChildProcess | null = null;
  /**
   * L'enfant que {@link #killChild} est en train d'arrêter : `#child` est
   * remis à `null` dès l'ordre donné, et l'arrêt forcé doit encore l'atteindre.
   */
  #dyingChild: ChildProcess | null = null;
  #childSpawnedAt = 0;
  #spawnRetries = 0;
  /** Signal d'arrêt annoncé par le serveur COURANT, `null` tant qu'aucun. */
  #announcedSignal: NodeJS.Signals | null = null;
  #watcher: ISourceWatcher | null = null;
  /** Anti-rebond, puis build → remplacement du serveur, un cycle à la fois. */
  readonly #cycle: RestartCycle;
  /**
   * Raison de la suspension en cours du rechargement (verrou posé par le serveur), ou
   * `null`. Sert aussi à ne l.annoncer QU.UNE fois, et à dire quand elle se lève.
   */
  #suspendedBy: string | null = null;
  #stopping = false;
  /**
   * Relit `#stopping` APRÈS un `await` ou dans un callback : un arrêt a pu être
   * demandé entre-temps. Le compilateur, lui, garde le rétrécissement du test
   * précédent — un appel de méthode ne se rétrécit pas.
   */
  #isStopping(): boolean {
    return this.#stopping;
  }
  /**
   * `true` une fois annoncé qu'un arrêt n'a pu emporter que l'enfant direct. Dit une
   * seule fois : le mode dev rejoue ce chemin à CHAQUE sauvegarde, et un avertissement
   * répété à l'infini cesse d'être lu.
   */
  #orphanRiskWarned = false;

  constructor(options: DevSupervisorOptions) {
    this.#cwd = options.cwd;
    this.#cycle = new RestartCycle(
      {
        isStopping: () => this.#isStopping(),
        isSuspended: () => this.#isSuspended(),
        isDeferred: () => this.#prompt.isDeferred(),
        build: (files) => this.#buildStep(files),
        needsSwap: (files) => needsServerRestart(files),
        swap: () => this.#swapChild(),
        onReplay: (count) =>
          this.#log(
            `↻ ${count} modification(s) reçue(s) pendant le rechargement — nouveau cycle`,
          ),
      },
      {
        debounceMs: options.debounceMs ?? 250,
        recheckMs: SUSPENSION_RECHECK_MS,
      },
    );
    this.#childEnvKey = options.childEnvKey ?? DEV_CHILD_ENV;
    this.#mode = devSupervisorMode(process.argv, process.env);
    // En `json`, le flux standard appartient au bilan JSON du serveur.
    this.#out = this.#mode === "json" ? process.stderr : process.stdout;
    this.#childDebug = isDebugRequested(process.argv);
    // Inclut les fichiers de config racine `nodefony.config.ts` + `env.ts` (modèle
    // defineConfig, Lot 5) : un changement déclenche un rebuild root (`rolldown -c` via
    // resolveWorkspace → null) puis le restart → la config éditée est appliquée en dev.
    // `nodefony` couvre AUSSI `nodefony/config/`, l'emplacement d'extraction en
    // vigueur (recette « grandir », cf docs/guides/configuration.md). `config`
    // racine reste dans la liste pour les applications qui l'ont héritée de
    // Nodefony 7 : `existsSync` le filtre partout ailleurs, donc il ne coûte
    // rien — mais ce n'est plus une convention, et rien ne doit y renvoyer.
    const wanted = options.paths ?? DEV_WATCH_PATHS;
    this.#paths = wanted.filter((p) => existsSync(path.resolve(this.#cwd, p)));
    // Ports + pidfile = source de vérité PARTAGÉE avec les commandes d'introspection
    // (`nodefony status`/`stop`, cf devProcess.ts) : une divergence écrivain/lecteur
    // serait un bug (status ne verrait jamais l'instance). Définis une seule fois là-bas.
    this.#portWatch = new ServerPortWatch(
      this.#cwd,
      options.ports ?? null,
      (msg, color) => this.#log(msg, color),
    );
    this.#prompt = new PromptSession(
      this.#cwd,
      options.builtinManifest ?? null,
      process.argv[1],
      {
        restart: () => this.#restartFromPrompt(),
        debug: () => this.#debugSession.toggle(() => this.#restartFromPrompt()),
        quit: () => void this.#shutdown(),
        log: (msg, color) => this.#log(msg, color),
      },
    );
    this.#instanceLock = new SingleInstanceLock(this.#cwd, this.#portWatch, {
      log: (msg, color) => this.#log(msg, color),
      write: (chunk) => this.#write(chunk),
    });
    this.#builder = new DevBuilder(this.#cwd, this.#out, {
      terminal: () => this.#terminal,
      write: (text) => this.#write(text),
      log: (msg, color) => this.#log(msg, color),
      isStopping: () => this.#isStopping(),
      signalGroup: (child, signal) => this.#signalGroup(child, signal),
    });
  }

  /**
   * Prend le terminal, en rendu humain seulement : un seul écrivain, le
   * superviseur. Les deux flux ne passent par lui que s'ils aboutissent au
   * même terminal — c'est la condition de la barre de #533. Le plein écran
   * (#537) s'y ajoute s'il est demandé ET que le terminal répond à la sonde.
   */
  async #ownTerminal(): Promise<void> {
    if (
      this.#mode !== "human" ||
      this.#childDebug ||
      process.env.NF_NO_TTY ||
      !isTerminal(process.stdout)
    ) {
      return;
    }
    const color = shouldColorize(process.env, true);
    const environment = processTerminalEnvironment();
    const charset = resolveBrandCharset(environment.platform, environment.env);
    const fullscreen = await fullscreenOptions(environment, {
      write: (text) => this.#out.write(text),
      quit: () => void this.#shutdown(),
      writeTerminal: (sequence) => this.#terminal?.writeRaw(sequence) ?? false,
    });
    const terminal = new DevTerminal({
      stdout: process.stdout,
      stderr: process.stderr,
      color,
      charset,
      mark: brandMark(charset, color),
      project: readProjectName(this.#cwd),
      version: Nodefony.version,
      ...(fullscreen ? { fullscreen } : {}),
    });
    this.#terminal = terminal;
    process.once("exit", () => terminal.close());
    this.#prompt.attach(terminal);
    // Le serveur écrit dans un tube : il ne reçoit pas `SIGWINCH`. La barre
    // se recompose ici, et la taille lui est relayée.
    process.stdout.on("resize", () => {
      terminal.resize();
      const { columns, rows } = process.stdout;
      if (columns > 0 && rows > 0) {
        sendToServer(this.#child, {
          channel: DEV_CHANNEL,
          type: "resize",
          columns,
          rows,
        });
      }
    });
  }

  /**
   * Écrit sur le terminal : par {@link DevTerminal} quand le superviseur le
   * possède, en direct sinon. Aucune autre écriture n'existe ici.
   */
  #write(text: string): void {
    if (this.#terminal) this.#terminal.ingest("supervisor", "out", text);
    else this.#out.write(text);
  }

  /**
   * Régénère le graphe symbolique du code de l'application, sans l'attendre :
   * l'onglet « API » des modules de l'application, dans la console
   * d'administration, se remplit sans que personne n'ait à y penser.
   *
   * Ici, dans le superviseur, et pas dans le serveur : l'analyse est du calcul
   * synchrone, qui ne doit jamais retarder une requête. Lancée quand le serveur
   * (re)lancé ÉCOUTE — jamais pendant son boot : ce calcul bloque la boucle du
   * superviseur, qui relaie la sortie de l'enfant et sonde ses ports. Silencieuse
   * quand tout va bien ; un échec est dit UNE fois.
   */
  #refreshSymbols(): void {
    refreshProjectSymbols(this.#cwd).then(
      (outcome) => {
        if (!outcome.ok && "message" in outcome)
          this.#symbolsFailed(outcome.message);
      },
      (error: unknown) =>
        this.#symbolsFailed(
          error instanceof Error ? error.message : String(error),
        ),
    );
  }

  #symbolsFailed(reason: string): void {
    if (this.#symbolsWarned) return;
    this.#symbolsWarned = true;
    this.#log(`graphe symbolique non régénéré : ${reason.trim()}`, "yellow");
  }

  #log(msg: string, color: keyof typeof ANSI = "cyan"): void {
    this.#write(
      `${ANSI.dim}[dev]${ANSI.reset} ${ANSI[color]}${msg}${ANSI.reset}\n`,
    );
  }

  /**
   * Démarre le superviseur : revendique le verrou single-instance (tue tout
   * superviseur précédent resté en vie), branche les signaux d'arrêt, attend les
   * ports libres puis lance l'enfant et la surveillance.
   */
  async start(): Promise<void> {
    // Nom de process repérable (`ps`/`top`/`pgrep nodefony-dev`) — même convention
    // que le master cluster (`nodefony master [cluster Nw]`). L'enfant serveur prend
    // `nodefony-dev-server` (DevCommand). Pose APRÈS le boot CLI (qui set un title
    // générique) → ce nom gagne.
    process.title = "nodefony-dev-supervisor";
    await this.#ownTerminal();
    await this.#instanceLock.claim();
    this.#installSignals();
    // Garantit un dist FRAIS avant le premier spawn (anti « vert mais cassé » :
    // booter sur un dist périmé = routes manquantes en 404 silencieux).
    await this.#builder.ensureBuilt();
    // Un ancien enfant peut encore tenir les ports le temps de mourir.
    await this.#portWatch.waitPortsFree();
    // Arrêt demandé pendant le build ou l'attente des ports : `#shutdown`
    // attend la fin du build, puis l'enfant. Lancé maintenant, un serveur
    // naîtrait pour être abattu — et la surveillance s'ouvrirait après sa
    // fermeture.
    if (this.#stopping) return;
    this.#spawnChild();
    this.#startWatch();
    this.#log(
      `superviseur actif (pid ${process.pid}) — recharge le backend à chaque ` +
        `modif de ${this.#paths.join(", ")} (frontend exclu → HMR Vite)`,
      "green",
    );
  }

  /**
   * Bâtit ce qui est périmé, SANS superviser — le démarrage de `--no-watch`.
   *
   * Même garantie que l'enfant supervisé (pas de boot sur un `dist` périmé ou sans
   * maps), par la même implémentation. Un échec n'interrompt pas le démarrage : il
   * est annoncé avec sa sortie, et le serveur part sur le `dist` existant.
   */
  ensureBuilt(): Promise<void> {
    return this.#builder.ensureBuilt();
  }

  /**
   * Le registre des services portés, créé au premier plan. Ses états vont
   * au serveur COURANT, sa sortie au terminal (un canal par service), ou telle
   * quelle sur la sortie du superviseur hors rendu humain — là où le serveur,
   * qui hérite alors du terminal, l'aurait écrite.
   *
   * @returns le registre.
   */
  #heldServices(): HeldServiceRegistry {
    if (this.#held !== null) return this.#held;
    const announcer = new HeldReadyAnnouncer();
    this.#held = new HeldServiceRegistry({
      baseEnv: process.env,
      onState: (owner, status) => {
        sendToServer(this.#child, {
          channel: DEV_CHANNEL,
          type: "held-state",
          owner,
          status,
        });
        // Dans SON canal : l'onglet du service paraît dès qu'il est prêt,
        // même si l'hôte ne dit rien d'autre (Vite se tait jusqu'au HMR).
        const terminal = this.#terminal;
        const notice = terminal ? announcer.notice(status) : null;
        if (terminal && notice !== null) {
          terminal.ingest(
            status.key,
            "out",
            `${ANSI.dim}[dev]${ANSI.reset} ${ANSI.green}${notice}${ANSI.reset}\n`,
          );
        }
      },
      onOutput: (key, stream, lines) => {
        const terminal = this.#terminal;
        // Un canal par service, nommé par sa clé (`vite:<nom>`) : la fin
        // coupée d'un hôte (ligne trop longue, sortie à sa mort) ne se colle
        // jamais à la ligne d'un autre.
        if (terminal) terminal.ingest(key, stream, lines);
        else (stream === "err" ? process.stderr : process.stdout).write(lines);
      },
    });
    return this.#held;
  }

  /** (Re)lance le serveur enfant — même commande + flag enfant, en leader de groupe. */
  #spawnChild(reload = false): void {
    this.#childSpawnedAt = Date.now();
    this.#announcedSignal = null;
    const terminal = this.#terminal;
    terminal?.setPhase("booting");
    // Le state file du run PRÉCÉDENT ne doit jamais signer la readiness du run
    // suivant (il ferait « prêt » avant même que l'enfant n'ait bindé). L'enfant
    // le réécrira quand il écoutera VRAIMENT.
    clearRuntimeState(this.#cwd);
    // Les drapeaux `node` du superviseur suivent le serveur (`--expose-gc`,
    // `--max-old-space-size`, `--import`…) — même règle que le runtime détaché.
    // Sauf l'inspection : le serveur ouvre la sienne (`--inspect` de la commande).
    const child = spawn(
      process.execPath,
      [
        ...childExecArgv(process.execArgv),
        // Complétés en mode débogage (`/debug`, `debugSession.ts#DebugSession`).
        ...this.#debugSession.args(process.argv.slice(1)),
      ],
      {
        cwd: this.#cwd,
        // `NF_DEV_RELOAD` : ce lancement suit une modification — le serveur
        // dira ce qui a changé au lieu de répéter tout l'écran. Jamais au
        // premier lancement ni après un crash (le bilan complet sert alors).
        env: {
          ...process.env,
          [this.#childEnvKey]: "1",
          // Sa valeur est le NUMÉRO du rechargement : la ligne d'état l'affiche.
          [DEV_RELOAD_ENV]: reload ? String(++this.#reloads) : undefined,
          // Le verdict d'un build de démarrage en échec part avec le serveur,
          // qui en fait un point de son bilan : le rappel ci-dessous défile,
          // le bilan reste.
          [DEV_BUILD_ISSUE_ENV]: this.#builder.bootBuildVerdict,
          ...(terminal
            ? relayedTerminalEnv(
                process.env,
                { columns: process.stdout.columns, rows: process.stdout.rows },
                process.stdout.getColorDepth(),
              )
            : {}),
        },
        // Rendu humain : la sortie du serveur TRANSITE par le superviseur, seul
        // écrivain du terminal (ADR-0013 §1). Ailleurs (`plain`, `json`,
        // `--debug`), le terminal est hérité, comme avant. Le canal IPC porte
        // le bilan de la barre et les redimensionnements.
        stdio: terminal
          ? ["ignore", "pipe", "pipe", "ipc"]
          : ["inherit", "inherit", "inherit", "ipc"],
        // POSIX : leader de groupe → `kill(-pid)` emporte le groupe du serveur au
        // restart. Les hôtes Vite n'en sont pas : portés par CE process (registre
        // des services portés), ils survivent au restart (ADR-0030 §D7). Windows :
        // pas de groupes, et le rattachement est ce qui
        // rend l'arbre atteignable — `taskkill /T` suit la FILIATION. Détacher y
        // couperait le lien de parenté, seul chemin vers les Vite.
        detached: spawnsAsGroupLeader(),
      },
    );
    this.#child = child;
    // Un pair par enfant : disposé à la fermeture de SON canal, il rejette
    // dans l'instant les requêtes en vol (ADR-0013 §6).
    const peer = this.#prompt.live.connect(child, (context, err) =>
      this.#log(`voie en direct (${context}) : ${String(err)}`, "yellow"),
    );
    if (terminal) relayServerOutput(child, terminal);
    listenToServer(
      child,
      routeServerMessages({
        isCurrent: () => this.#child === child,
        applyHeldPlan: (plan) => this.#heldServices().apply(plan),
        // Sans registre, aucun service à balayer : ne pas le créer pour rien.
        retainHeldOwners: (owners) => void this.#held?.retainOwners(owners),
        reply: (ack) => sendToServer(child, ack),
        receiveRpc: (frame) => peer.receive(frame),
        receiveSignal: (signal) => {
          this.#announcedSignal = signal;
        },
        requestRestart: () => void this.#restartRequested(),
        terminal,
      }),
    );
    onProcessEnded(child, (code, signal) => {
      terminal?.flush("server");
      // Restart sollicité : `#killChild` a déjà mis `#child` à null avant l'exit.
      if (this.#child !== child) return;
      this.#child = null;
      if (this.#stopping) return;
      terminal?.setPhase("crashed");
      this.#prompt.live.crashed();
      this.#onChildCrash(code, signal);
    });
    // Confirme « framework ready » par OBSERVATION EXTERNE (sonde de ports),
    // jamais sur la parole du serveur : un serveur qui se dit prêt sans écouter
    // ne l'est pas. Non bloquant.
    void this.#reportReady(child);
  }

  /**
   * Signale « serveur prêt » dès que les ports écoutent — et, surtout, détecte un
   * boot qui **ne vient jamais** (enfant vivant mais muet : import qui pend, hook
   * lifecycle bloqué) en émettant un avertissement après {@link READY_TIMEOUT_MS}.
   *
   * 100 % OBSERVATION EXTERNE (sonde TCP loopback, `serverPorts.ts#ServerPortWatch.anyPortListening`) — aucun
   * IPC avec l'enfant (choix d'architecture). La sonde s'efface dès qu'un restart
   * remplace l'enfant ({@link #child} change) ou que le superviseur s'arrête.
   */
  async #reportReady(child: ChildProcess): Promise<void> {
    const t0 = Date.now();
    const deadline = t0 + READY_TIMEOUT_MS;
    for (;;) {
      if (this.#child !== child || this.#stopping) return; // restart/stop → abandon
      if (await this.#portWatch.anyPortListening(child.pid)) {
        // Ports à l'écoute ≠ boot SAIN : un module peut être tombé en fail-soft
        // (cascade silencieuse « vert mais cassé »). On interroge `livez` (HTTP
        // loopback, observation externe) pour le dire HAUT (fail-loud DX). MAIS les
        // ports TCP acceptent avant la fin du boot → on attend le verdict STABLE
        // (`booted:true`, `#probeDegraded` renvoie null tant qu'il est en cours) par
        // re-sonde brève, pour ne pas crier « dégradé » sur la race port-up/boot.
        const degraded = await waitBootVerdict(
          this.#portWatch.ports[0],
          DEGRADED_SETTLE_MS,
          { aborted: () => this.#child !== child || this.#stopping },
        );
        // Où ce serveur-ci sert, lu de ce qu'il a PUBLIÉ — jamais des ports que
        // le superviseur surveille, qui ne sont qu'une convention : quand l'un
        // d'eux est déjà pris, l'écoute a glissé et c'est le voisin qui répond là.
        const served = readyAnnouncement(
          readRuntimeState(this.#cwd),
          this.#portWatch.ports,
        );
        if (degraded === true) {
          this.#log(
            `✓ ports à l'écoute en ${Date.now() - t0}ms — ⚠ MAIS boot DÉGRADÉ ` +
              "(modules ignorés) : lance `nodefony status` / vois les logs ci-dessus",
            "yellow",
          );
        } else if (this.#childDebug) {
          // Hors `--debug`, le serveur rend LUI-MÊME son bilan (adresses à
          // ouvrir comprises) : cette ligne le doublait, coupait sa jauge de
          // progression, et citait l'adresse de LIAISON au lieu de celle à
          // ouvrir. Elle reste pour `--debug`, où aucun bilan n'est rendu.
          this.#log(
            `✓ serveur prêt en ${Date.now() - t0}ms — ${served.served}`,
            "green",
          );
        }
        // Le décalage se DIT même quand le boot est dégradé : c'est l'adresse
        // qu'on s'apprête à interroger, et l'erreur qu'elle provoque ne ressemble
        // en rien à un port glissé.
        if (served.shift !== null) this.#log(`⚠ ${served.shift}`, "yellow");
        // Verdict de build rejoué APRÈS le boot : le splash + les logs de
        // l'enfant ont défilé — sans rappel, l'erreur se perdait dans le scroll.
        this.#builder.replayBuildIssues();
        this.#refreshSymbols();
        return;
      }
      if (Date.now() >= deadline) {
        if (this.#child === child && !this.#isStopping()) {
          this.#log(
            `⚠ serveur toujours pas à l'écoute après ${Math.round(READY_TIMEOUT_MS / 1000)}s ` +
              `(ports ${this.#portWatch.ports.join(", ")}) — boot bloqué ? voir les logs ci-dessus`,
            "yellow",
          );
          this.#builder.replayBuildIssues();
          this.#refreshSymbols();
        }
        return;
      }
      await delay(READY_POLL_MS);
    }
  }

  /**
   * Sortie **non sollicitée** de l'enfant. Crash rapide (≤ `FAST_CRASH_MS`, `crashVerdict.ts`)
   * → probable port pas encore libre : retry borné après attente des ports. Crash
   * tardif ou exit propre → on attend une sauvegarde (workflow nodemon).
   *
   * Le verdict est celui de {@link crashVerdict} ; cette méthode l'APPLIQUE :
   * elle écrit la ligne, tient le compteur de reprises et relance.
   */
  #onChildCrash(code: number | null, signal: NodeJS.Signals | null): void {
    const verdict = crashVerdict(
      code,
      signal,
      Date.now() - this.#childSpawnedAt,
      this.#spawnRetries,
      this.#announcedSignal,
    );
    if (!verdict.retry) {
      this.#log(verdict.message, verdict.color);
      // Toute sortie sans reprise rend son quota entier à la série suivante.
      this.#spawnRetries = 0;
      return;
    }
    // La ligne annonce la reprise DÉJÀ comptée : `crashVerdict` l'a composée
    // avec `retries + 1`.
    this.#spawnRetries += 1;
    this.#log(verdict.message, verdict.color);
    void this.#respawnAfterPorts();
  }

  /** Attend les ports libres puis relance (sauf arrêt en cours). */
  async #respawnAfterPorts(): Promise<void> {
    await delay(RETRY_DELAY_MS);
    if (this.#stopping) return;
    await this.#portWatch.waitPortsFree();
    if (this.#isStopping()) return;
    this.#spawnChild();
  }

  /**
   * Surveillance des sources backend (sources client / dist / tests exclus —
   * cf {@link isIgnoredWatchPath}, la règle EXACTE, testée à part).
   */
  #startWatch(): void {
    // `file` est déjà relatif au projet (cf `watchSources`). Une ligne par fichier
    // NOUVEAU du cycle, plafonnée : un `git checkout` en compte des milliers, et
    // chaque ligne traverse le terminal.
    this.#watcher = watchSources(this.#cwd, this.#paths, (file) => {
      const pending = this.#cycle.mark(file);
      if (pending === 0 || pending > WATCH_LOG_MAX + 1) return;
      this.#log(
        pending <= WATCH_LOG_MAX
          ? `↻ changement : ${file}`
          : "↻ … d'autres changements, regroupés dans le même cycle",
      );
    });
    attachWatcherErrorGuard(this.#watcher, (message) =>
      this.#log(message, "yellow"),
    );
  }

  /**
   * Le serveur écrit EN CE MOMENT dans les sources (génération de code depuis
   * Studio, migration, installation d'un module…) : redémarrer maintenant
   * tuerait le `npm install` en cours — le process npm est un enfant du
   * serveur — et laisserait un `node_modules` à moitié écrit. Le cycle DIFFÈRE :
   * les fichiers touchés restent notés, rien n'est perdu, et le rechargement
   * part dès la levée du verrou (le code généré est alors chargé).
   */
  #isSuspended(): boolean {
    const suspension = readSupervisorSuspension(this.#cwd);
    if (suspension) {
      if (!this.#suspendedBy) {
        this.#suspendedBy = suspension.reason;
        // On DIT pourquoi : un rechargement muet qui ne part pas est un mystère.
        this.#log(`⏸ ${suspension.reason} — rechargement différé`, "yellow");
      }
      return true;
    }
    if (this.#suspendedBy) {
      this.#log(`▶ ${this.#suspendedBy} — terminé, rechargement`, "green");
      this.#suspendedBy = null;
    }
    return false;
  }

  /**
   * Étape « build » du cycle : rebuild CIBLÉ sur les workspaces touchés.
   *
   * @param files - fichiers modifiés depuis le cycle précédent.
   * @returns `false` si le build échoue (serveur courant conservé) ou si un
   *   arrêt a été demandé pendant le build.
   */
  async #buildStep(files: readonly string[]): Promise<boolean> {
    const t0 = Date.now();
    const before = this.#terminal?.phase ?? null;
    this.#terminal?.setPhase("building");
    const ok = await this.#builder.build(files);
    if (this.#isStopping()) return false;
    if (!ok) {
      // Le serveur courant est conservé : sa barre revient, et dit pourquoi
      // elle n'a pas bougé tant que le build ne repasse pas. Une commande de
      // l'invite qui attendait ce build ne part pas : le `dist` est douteux.
      if (before !== null) {
        this.#terminal?.setPhase(before, { buildFailed: true });
      }
      this.#terminal?.setIssue("build en échec — serveur précédent conservé");
      this.#log(
        "build en échec — serveur courant conservé, corrige puis sauvegarde",
        "red",
      );
      return false;
    }
    this.#terminal?.setIssue(null);
    if (!needsServerRestart(files)) {
      // Code navigateur seul : Vite recharge la page, le serveur et ses
      // sockets restent debout (présence des canaux comprise).
      this.#log(
        `✓ build OK (${Date.now() - t0}ms) — code navigateur seul, serveur conservé`,
        "green",
      );
      if (before !== null) this.#terminal?.setPhase(before);
      return true;
    }
    this.#log(
      `✓ build OK (${Date.now() - t0}ms) — rechargement backend…`,
      "green",
    );
    this.#terminal?.setPhase("restarting");
    return true;
  }

  /**
   * Le verbe `restart` de l'invite : relance le serveur — et force le
   * rechargement que diffère un lancement en cours (`devPromptSetup.ts#PromptSession.isDeferred`),
   * sous la garde du cycle — jamais pendant un rechargement en vol.
   *
   * @returns `false` si rien n'a été lancé.
   */
  async #restartFromPrompt(): Promise<boolean> {
    if (this.#cycle.busy || this.#isStopping()) return false;
    const before = this.#terminal?.phase ?? null;
    this.#terminal?.setPhase("restarting");
    let restarted = false;
    try {
      restarted = await this.#cycle.restartNow();
      // Forcé : le report annoncé est levé, ses fichiers viennent d'être bâtis.
      if (restarted) this.#prompt.clearDeferral();
    } finally {
      // Refusé ou en échec : la barre ne reste pas sur « redémarrage ».
      if (!restarted && before !== null) this.#terminal?.setPhase(before);
    }
    return restarted;
  }

  /**
   * Le serveur demande sa relance (`SupervisorLink.requestRestart`, appelé par
   * l'application) : même chemin que `/restart`, et le terminal dit d'où vient
   * le rechargement — sinon il part sans que personne ne l'ait tapé.
   */
  async #restartRequested(): Promise<void> {
    this.#log("↻ redémarrage demandé par le serveur");
    try {
      if (!(await this.#restartFromPrompt())) {
        this.#log(
          "redémarrage demandé non lancé : rechargement en cours, rechargement suspendu ou arrêt",
          "yellow",
        );
      }
    } catch (err) {
      this.#log(`redémarrage demandé en échec : ${String(err)}`, "red");
    }
  }

  /** Étape « remplacement » du cycle : tue le groupe de l'enfant, attend les ports, relance. */
  async #swapChild(): Promise<void> {
    this.#terminal?.setActivity("arrêt du serveur");
    await this.#killChild();
    this.#terminal?.setActivity("libération des ports");
    await this.#portWatch.waitPortsFree();
    this.#spawnRetries = 0;
    this.#spawnChild(true);
    await this.#waitChildSettled();
  }

  /**
   * Attend que le serveur tout juste relancé ÉCOUTE, meure, ou soit remplacé —
   * borné par {@link SWAP_SETTLE_MAX_MS}.
   *
   * Le cycle reste occupé jusque-là : une sauvegarde reçue pendant le boot ne
   * relance son build qu'APRÈS. Sinon rolldown, qui vide `dist/` avant d'écrire
   * (`cleanDir`), le viderait sous un serveur en train de l'importer — boot
   * tombé (code 78), réparé au cycle suivant, mais un faux diagnostic affiché.
   * Les ports n'écoutent qu'une fois les modules chargés : c'est le signal.
   */
  async #waitChildSettled(): Promise<void> {
    const child = this.#child;
    if (child === null) return;
    const deadline = Date.now() + SWAP_SETTLE_MAX_MS;
    while (Date.now() < deadline) {
      if (this.#isStopping() || this.#child !== child) return;
      if (child.exitCode !== null || child.signalCode !== null) return;
      if (await this.#portWatch.anyPortListening(child.pid)) return;
      await delay(READY_POLL_MS);
    }
  }

  /**
   * Envoie un signal à l'**arbre** de l'enfant — Vite et tout descendant compris —
   * via l'unique implémentation du dépôt ({@link signalChildTree}), qui refuse un enfant déjà sorti.
   *
   * Ce point était le plus coûteux du chantier Windows : il retombait sur
   * `child.kill()`, qui n'atteint que l'enfant DIRECT. Chaque rechargement laissait
   * donc un Vite orphelin, et le mode dev en enchaîne un par sauvegarde.
   *
   * Quand même l'arbre est hors de portée, on le DIT (une fois) plutôt que de laisser
   * l'utilisateur découvrir sa machine saturée.
   */
  #signalGroup(c: ChildProcess, signal: NodeJS.Signals): void {
    if (typeof c.pid !== "number") {
      try {
        c.kill(signal);
      } catch {
        /* déjà mort */
      }
      return;
    }
    const outcome = signalChildTree(c, signal);
    if (outcome === "single" && !this.#orphanRiskWarned) {
      this.#orphanRiskWarned = true;
      this.#log(
        "arrêt limité au process serveur (arbre hors de portée) — des instances Vite " +
          "peuvent survivre à ce rechargement ; `nodefony stop` les balaie",
        "yellow",
      );
    }
  }

  /**
   * Tue le groupe de l'enfant (SIGTERM, puis SIGKILL après 4 s) et attend sa
   * FIN — processus et flux (cf {@link onProcessEnded}) : ses dernières lignes
   * (arrêt de Vite, `terminate`) passent par le terminal du superviseur, qui
   * ne doit ni se fermer ni relancer un serveur avant de les avoir reçues.
   */
  #killChild(): Promise<void> {
    return new Promise((resolve) => {
      const c = this.#child;
      this.#child = null; // marque le restart sollicité avant l'exit
      if (c?.exitCode !== null || c.signalCode !== null) return resolve();
      this.#dyingChild = c;
      const kill9 = setTimeout(() => this.#signalGroup(c, "SIGKILL"), 4000);
      onProcessEnded(c, () => {
        clearTimeout(kill9);
        if (this.#dyingChild === c) this.#dyingChild = null;
        resolve();
      });
      this.#signalGroup(c, "SIGTERM");
    });
  }

  /** Arrête le superviseur : ferme le watcher, tue le groupe, libère le verrou. */
  async #shutdown(): Promise<void> {
    if (this.#stopping) return;
    this.#stopping = true;
    // Le terminal d'abord : la séquence d'arrêt du serveur s'affiche dans
    // l'écran normal, pas dans un écran alternatif qui va disparaître.
    this.#terminal?.leaveFullscreen();
    this.#cycle.cancel();
    this.#watcher?.close();
    this.#terminal?.setPhase("restarting");
    // Les services portés s'arrêtent DÈS l'arrêt décidé, sans attendre la fin
    // d'un build : leur registre est clos sur-le-champ, et un hôte abattu de
    // l'extérieur pendant l'attente n'est plus vu planté ni relancé.
    const heldStopped = this.#held?.stopAll();
    await this.#builder.killBuild();
    // Le serveur et les services portés s'arrêtent ensemble : ce sont des
    // arbres distincts, et chacun attend la mort effective du sien.
    await Promise.all([
      this.#killChild(),
      heldStopped,
      // La dernière saisie de l'invite est écrite avant de quitter.
      this.#terminal?.flushPrompt(),
    ]);
    this.#terminal?.close();
    this.#instanceLock.release();
    process.exit(0);
  }

  /**
   * Arrêt FORCÉ — un signal insistant pendant l'arrêt propre : SIGKILL à
   * l'arbre du serveur et du build, puis sortie. Forcé ne veut pas dire
   * abandonné : sortir sans tuer l'arbre laisserait le serveur sur les ports.
   */
  #forceShutdown(): void {
    const child = this.#child ?? this.#dyingChild;
    // `null?.exitCode` vaut `undefined` : un enfant absent ne passe pas.
    if (child?.exitCode === null && child.signalCode === null) {
      this.#signalGroup(child, "SIGKILL");
    }
    this.#builder.forceKill();
    this.#held?.killAll();
    this.#terminal?.close();
    this.#instanceLock.release();
    process.exit(130);
  }

  /**
   * Branche les signaux d'arrêt : le premier lance l'arrêt propre, un doublon
   * (le relais de `npm run`) est absorbé, une insistance force l'arrêt — cf
   * {@link installShutdownSignals}. Les écouteurs restent posés jusqu'à la
   * sortie : retirés au premier signal, le relais de npm tuait le superviseur
   * par l'action par défaut, avant qu'il ait tué le serveur (#598).
   *
   * `SIGHUP` est **essentiel** : c'est le signal reçu quand le terminal se ferme.
   * Sans lui, un superviseur lancé `detached` survivait indéfiniment (orphelin
   * PPID 1 qui rebuild en boucle). Le handler `exit` libère le verrou en dernier
   * recours (kill non interceptable, ou sortie inattendue).
   */
  #installSignals(): void {
    this.#builder.supervise();
    installShutdownSignals({
      graceful: () => void this.#shutdown(),
      force: () => this.#forceShutdown(),
      // Terminal prêté (`/term`) : le Ctrl+C est pour le programme. `SIGTERM`
      // (`nodefony stop`) et `SIGHUP` (terminal fermé) arrêtent toujours.
      absorb: (signal) => signal === "SIGINT" && this.#terminal?.lent === true,
    });
    process.once("exit", () => this.#instanceLock.release());
  }
}

export default DevSupervisor;
