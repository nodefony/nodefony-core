import { tabPalette } from "./tabPalette";
import { spawn, type ChildProcess } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  watch,
  writeFileSync,
  type WatchEventType,
} from "node:fs";
import { EventEmitter } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { createRequire } from "node:module";
import { Nodefony } from "../../Nodefony";
import path from "node:path";
import { SysExit } from "../../cli/sysexits";
import { portableSpawn } from "../../cli/execPortable";
import {
  packageManagerExecArgs,
  resolvePackageManager,
} from "../../cli/packageManager";
import type { PackageManagerName } from "../../Cli";
import { waitBootVerdict } from "./bootVerdict";
import {
  DEV_BUILD_ISSUE_ENV,
  DEV_RELOAD_ENV,
  isDebugRequested,
  mouseCaptureBlocker,
  readDevMouseRequest,
  readDevPaint,
  readDevUiRequest,
  readOutputFlag,
  resolveOutputMode,
  type StartupOutputMode,
} from "./outputMode";
import {
  chooseClipboardRoutes,
  copyToClipboard,
  describeCopy,
} from "./clipboard";
import {
  DEV_TERMINAL_ENV,
  encodeTerminalVerdict,
  isTerminal,
} from "../../runtime/isTerminal";
import { ERASE_LINE } from "./statusLine";
import {
  DEV_CHANNEL,
  DEV_CHILD_ENV,
  listenToServer,
  sendToServer,
  type DevChannelMessage,
  type IDevHeldPlan,
  type IDevHeldPlanAck,
} from "./devChannel";
import { HeldReadyAnnouncer, HeldServiceRegistry } from "./heldServices";
import { LiveCommandRoute } from "./liveRoute";
import {
  DevTerminal,
  probeTerminal,
  type IDevFullscreenOptions,
} from "./DevTerminal";
import { shouldColorize } from "../../kernel/checks/report";
import { brandMark, resolveBrandCharset } from "../../cli/brand";
import {
  mergeManifests,
  readCliManifest,
  type ICliManifest,
} from "../../cli/completion";
import { buildStatusPanel } from "./devStatusPanel";
import { collectDevStatus } from "./devStatusReport";
import { childExecArgv } from "./detachedStart";
import { refreshProjectSymbols } from "../../cli/symbolsGenerate";
import {
  clearRuntimeState,
  defaultDevPorts,
  devSupervisorPidFile,
  discoverDevProcesses,
  findRuntimeConflict,
  readSupervisorSuspension,
  missingWorkspaceDists,
  probePorts,
  isPortListening,
  readRuntimeState,
  readyAnnouncement,
  readCwdsOf,
  splitByProject,
  formatForeignRuntimes,
  identifyProcess,
  isPidAlive,
  signalProcessGroup,
  spawnsAsGroupLeader,
  waitGroupDead,
  terminateDevProcesses,
  waitPortsFree,
  onProcessEnded,
} from "./devProcess";
import { installShutdownSignals } from "./shutdownSignals";
import { RestartCycle } from "./restartCycle";
import {
  cliCommandAction,
  type PromptCommandLauncher,
  type PromptShellLauncher,
  type PromptTerminalLauncher,
  shellLineAction,
  supervisorActions,
  terminalLineAction,
} from "./promptAction";
import {
  type IPromptLaunch,
  launchInTerminal,
  launchPromptCommand,
  promptShell,
} from "./promptLaunch";
import { buildPromptMenu } from "./devMenuBand";
import { INSPECT_SUBJECTS } from "../../kernel/inspect/adminSubjects";
import { ANSI } from "./ansi";
import {
  describeTurboFreeze,
  TurboFreezeWatch,
  turboVerbosityArgs,
  type ITurboFreezeVerdict,
} from "./turboFreeze";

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
 * Arguments du build de l'application en DÉVELOPPEMENT — le `rolldown -c` de
 * `npm run build`, plus `--sourcemap`.
 *
 * Le socle `nodefony/bundler` n'émet pas de sourcemaps par défaut : c'est le bon
 * défaut pour un build de production et pour les paquets publiés. Mais en
 * développement, le serveur exécute `dist/` : sans maps, une pile d'appels pointe
 * vers le `.js` compilé (lignes décalées) et un point d'arrêt posé dans le `.ts`
 * ne s'arrête jamais. Le drapeau CLI SURCHARGE la config, donc une application
 * déjà générée en profite sans toucher à son `rolldown.config.ts`, et le build de
 * production (`npm run build`) reste sans maps.
 */
export const APP_DEV_BUILD_ARGS: readonly string[] = Object.freeze([
  "-c",
  "rolldown.config.ts",
  "--sourcemap",
]);

/** Dossier des modules locaux d'une application (`create module`). */
export const APP_MODULES_DIR = "modules";

/**
 * Ce que le superviseur surveille, relatif à la racine de l'application —
 * filtré à l'existence. `modules` : les modules locaux (`create module`), du
 * code SERVEUR comme le reste ; sans lui, les modifier ne rechargeait rien
 * (leur `frontend/` reste exclu, cf {@link isIgnoredWatchPath}). `config`
 * racine n'est gardé que pour les applications héritées de Nodefony 7.
 */
export const DEV_WATCH_PATHS: readonly string[] = Object.freeze([
  "src",
  "nodefony",
  "config",
  APP_MODULES_DIR,
  "index.ts",
  "nodefony.config.ts",
  "env.ts",
]);

/**
 * Le module local qui porte un fichier de l'application — `modules/<nom>` —,
 * ou `null` pour le code de l'application elle-même.
 *
 * Un module local est un WORKSPACE : l'application le charge par son nom, donc
 * par son `dist/`, et le laisse hors de son propre bundle (`externalDeps`).
 * Reconstruire l'application après une modification d'un module ne change donc
 * RIEN à ce qui s'exécute — c'est le module qu'il faut reconstruire.
 *
 * Fonction PURE (aucun accès disque) : testable sans superviseur.
 *
 * @param file - chemin relatif à la racine de l'application (n'importe quel séparateur).
 * @returns `modules/<nom>` en `/`, ou `null`.
 */
export function localModuleDirOf(file: string): string | null {
  const [head, name, ...rest] = file.split(/[/\\]/u).filter(Boolean);
  return head === APP_MODULES_DIR && name && rest.length > 0
    ? `${APP_MODULES_DIR}/${name}`
    : null;
}

/**
 * Ce qu'une série de fichiers modifiés impose de reconstruire, dans une
 * application SANS orchestrateur (`standalone`) : chaque module local touché,
 * puis l'application si son propre code a bougé.
 *
 * @param dirty - fichiers modifiés, relatifs à la racine de l'application.
 * @returns les modules à bâtir (triés, sans doublon) et si l'application l'est aussi.
 */
export function planStandaloneRebuild(dirty: readonly string[]): {
  modules: string[];
  app: boolean;
} {
  const modules = new Set<string>();
  let app = false;
  for (const file of dirty) {
    const dir = localModuleDirOf(file);
    if (dir === null) app = true;
    else modules.add(dir);
  }
  // Rien d'identifiable : on retombe sur le build de l'application, le geste
  // historique — mieux vaut un build de trop qu'un serveur relancé sur un dist
  // inchangé.
  if (modules.size === 0) app = true;
  return { modules: [...modules].sort(), app };
}

/** Workspace du dépôt qui contient un fichier modifié. */
export interface IWorkspaceInfo {
  /** Nom npm du workspace (`@nodefony/test`). */
  name: string;
  /** Dossier absolu du workspace. */
  dir: string;
  /** Son script `build`, tel qu'écrit dans son `package.json`. */
  buildScript: string | undefined;
}

/** Build d'un paquet au gabarit standard : rolldown seul. */
const ROLLDOWN_BUILD = "rolldown -c rolldown.config.ts";
/** Build d'un paquet au gabarit standard : rolldown, puis ses déclarations. */
const ROLLDOWN_DECLARATIONS_BUILD = `${ROLLDOWN_BUILD} && tsgo -p tsconfig.declarations.json`;

/**
 * Binaires que le superviseur lance par leur FICHIER (sans le lanceur du
 * gestionnaire de paquets) → paquet qui les déclare. Ce sont des scripts Node :
 * `node <fichier>` les exécute sur les trois systèmes, sans shell.
 */
export const DIRECT_BINS: Readonly<Record<string, string>> = Object.freeze({
  rolldown: "rolldown",
  tsgo: "@typescript/native-preview",
  // Le lanceur de turbo est un script Node qui choisit le binaire natif de la
  // plateforme : `npm exec` coûtait ~0,46 s des ~0,7 s d'un build à cache
  // chaud, à chaque démarrage (#64).
  turbo: "turbo",
});

/**
 * Lignes « ↻ changement » écrites par cycle : au-delà, une seule ligne dit que
 * le reste est regroupé (un `git checkout` touche des milliers de fichiers).
 */
export const WATCH_LOG_MAX = 5;

/** Comment lancer un binaire du projet — cf {@link planBinInvocation}. */
export interface IBinInvocation {
  /** Fichier du binaire, lancé sous `node` ; `null` → lanceur du gestionnaire. */
  readonly file: string | null;
  /** Arguments du binaire, options de journal de turbo comprises. */
  readonly args: readonly string[];
  /** Un `turbo run` : la garde de gel (#479) s'applique, QUELLE QUE SOIT la voie. */
  readonly turbo: boolean;
}

/**
 * Décide comment lancer le binaire `bin` : par son fichier quand
 * {@link DIRECT_BINS} le connaît et qu'il se résout, sinon par le lanceur.
 *
 * La garde de gel de turbo suit le BINAIRE, pas la voie : la porter sur une
 * seule branche la perdrait le jour où turbo change de voie.
 *
 * @param bin - nom du binaire (`turbo`, `rolldown`, `tsgo`).
 * @param args - arguments de la commande.
 * @param resolveFile - résout le fichier d'un binaire de {@link DIRECT_BINS}.
 * @param ci - valeur de `CI` : turbo y écrit son journal détaillé.
 * @returns le plan de lancement.
 */
export function planBinInvocation(
  bin: string,
  args: readonly string[],
  resolveFile: (pkg: string, bin: string) => string | null,
  ci: string | undefined,
): IBinInvocation {
  const turbo = bin === "turbo";
  // L'option de journal va AVANT la sous-commande : un `--` l'enverrait aux tâches.
  const binArgs = turbo ? [...turboVerbosityArgs(ci), ...args] : args;
  const owner = DIRECT_BINS[bin];
  const file = owner === undefined ? null : resolveFile(owner, bin);
  return { file, args: binArgs, turbo };
}

/** Arguments rolldown du gabarit standard, identiques au script `build`. */
export const PACKAGE_DEV_BUILD_ARGS: readonly string[] = Object.freeze([
  "-c",
  "rolldown.config.ts",
]);

/** Arguments tsgo qui régénèrent les déclarations d'un paquet. */
export const PACKAGE_DECLARATIONS_ARGS: readonly string[] = Object.freeze([
  "-p",
  "tsconfig.declarations.json",
]);

/**
 * Dit si un workspace peut être rebâti SANS turbo, en mode développement.
 *
 * Turbo coûte, pour une seule sauvegarde, son lanceur et le calcul des
 * empreintes de la clôture `^build` (~3,5 s mesurées, contre ~1,6 s pour les
 * deux étapes lancées directement). Un paquet dont le script `build` est
 * EXACTEMENT le gabarit standard rejoue ce script étape par étape — rolldown,
 * puis tsgo s'il y en a —, aux mêmes arguments : même sortie, même verdict.
 * Tout autre script (étape d'interface, types par un script npm…) garde
 * turbo : on ne devine pas ce qu'un build fait de plus.
 *
 * @param buildScript - le script `build` du `package.json` du workspace.
 * @returns `null` si le paquet garde turbo ; sinon si son script régénère
 *   aussi ses déclarations (`tsgo`).
 */
export function directBuildPlan(
  buildScript: string | undefined,
): { declarations: boolean } | null {
  if (buildScript === ROLLDOWN_BUILD) return { declarations: false };
  if (buildScript === ROLLDOWN_DECLARATIONS_BUILD) {
    return { declarations: true };
  }
  return null;
}

/**
 * Lit le workspace décrit par un `package.json` : son nom et son script
 * `build`.
 *
 * @param manifestPath - chemin du `package.json`.
 * @param dir - dossier du workspace.
 * @returns le workspace, ou `null` si le fichier est illisible ou sans nom.
 */
export function readWorkspaceInfo(
  manifestPath: string,
  dir: string,
): IWorkspaceInfo | null {
  let manifest: unknown;
  try {
    manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
  } catch {
    return null;
  }
  if (typeof manifest !== "object" || manifest === null) return null;
  if (!("name" in manifest) || typeof manifest.name !== "string") return null;
  let buildScript: string | undefined;
  if (
    "scripts" in manifest &&
    typeof manifest.scripts === "object" &&
    manifest.scripts !== null &&
    "build" in manifest.scripts &&
    typeof manifest.scripts.build === "string"
  ) {
    buildScript = manifest.scripts.build;
  }
  return { name: manifest.name, dir, buildScript };
}

/**
 * Chemin du fichier qu'exécute le binaire `bin` du paquet `pkg`, tel que
 * Node le résout depuis `fromDir` — ou `null` s'il est introuvable.
 *
 * Lancer ce fichier par `node` évite le lanceur du gestionnaire de paquets
 * (`npm exec` coûte ~0,9 s par appel). Le chemin est celui que le gestionnaire
 * aurait exécuté : même résolution, même version.
 *
 * @param fromDir - dossier depuis lequel résoudre (celui du build).
 * @param pkg - paquet qui déclare le binaire (`rolldown`).
 * @param bin - nom du binaire dans son champ `bin`.
 * @returns le chemin absolu du fichier, ou `null`.
 */
export function resolveLocalBin(
  fromDir: string,
  pkg: string,
  bin: string = pkg,
): string | null {
  try {
    const require = createRequire(path.join(fromDir, "package.json"));
    const manifestPath = require.resolve(`${pkg}/package.json`);
    const manifest: unknown = JSON.parse(readFileSync(manifestPath, "utf8"));
    if (typeof manifest !== "object" || manifest === null) return null;
    if (!("bin" in manifest)) return null;
    const field: unknown = manifest.bin;
    let relative: unknown = typeof field === "string" ? field : undefined;
    if (typeof field === "object" && field !== null) {
      for (const [name, value] of Object.entries(field)) {
        if (name === bin) relative = value;
      }
    }
    if (typeof relative !== "string") return null;
    const file = path.resolve(path.dirname(manifestPath), relative);
    return existsSync(file) ? file : null;
  } catch {
    return null;
  }
}

/** Frames braille du spinner de build (mêmes que le BootReporter enfant). */
const SPIN = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"] as const;

/**
 * Racine des sources NAVIGATEUR du cœur, relative au paquet `nodefony` — la
 * même que l'`include` de `src/nodefony/tsconfigClient.json` (un test compare
 * les deux). Ce code part dans `dist/client`, que Vite sert à la page ; le
 * serveur ne le charge jamais (un test le garde : aucun import serveur n'y
 * entre, sauf de type).
 */
export const CORE_BROWSER_SOURCE_ROOT = "src/client";

/** Un chemin NORMALISÉ (`/`) qui passe par la racine navigateur du paquet `nodefony`. */
const CORE_BROWSER_SOURCE = new RegExp(
  `(^|/)nodefony/${CORE_BROWSER_SOURCE_ROOT}/`,
  "u",
);

/**
 * Ce fichier est-il du code navigateur SEUL du cœur (`nodefony/src/client/…`) ?
 *
 * Normalisé AVANT de filtrer (les deux séparateurs) : un chemin Windows
 * `src\nodefony\src\client\x.ts` est reconnu comme son équivalent POSIX.
 *
 * @param p - chemin du fichier modifié, relatif ou absolu.
 * @returns `true` si le serveur n'en charge rien.
 */
export function isBrowserOnlySource(p: string): boolean {
  const n = p.replaceAll("\\", "/");
  return CORE_BROWSER_SOURCE.test(n) && !n.includes("/tests/");
}

/**
 * Faut-il REMPLACER le serveur après le build de ces fichiers ?
 *
 * Non quand ils sont TOUS du code navigateur du cœur : le build régénère
 * `dist/client`, Vite recharge la page, le serveur et ses sockets restent
 * debout — un redémarrage coupait la connexion de chaque page ouverte et
 * remettait à zéro la présence de ses canaux, pour rien. Oui dans tous les
 * autres cas, et sur une liste vide (le geste historique).
 *
 * @param files - fichiers modifiés depuis le cycle précédent.
 * @returns `true` si le serveur doit être relancé.
 */
export function needsServerRestart(files: readonly string[]): boolean {
  if (files.length === 0) return true;
  for (const f of files) if (!isBrowserOnlySource(f)) return true;
  return false;
}

/**
 * Ce chemin doit-il être IGNORÉ par le watch des sources backend ?
 *
 * Le superviseur ne surveille que le **serveur** : les sources client ont leur
 * propre boucle (HMR Vite), les artefacts (`dist`) sont produits par le build, et
 * les tests ne font pas partie du runtime.
 *
 * ⚠️ Le piège que cette fonction referme : « frontend » est un RÔLE (le dossier
 * des sources SPA d'un module : `studio/frontend/`, `modules/x/frontend/`) **et**
 * un NOM DE PAQUET (`@nodefony/frontend`, le builder Vite — qui est du code
 * SERVEUR). Ignorer tout segment nommé `frontend` rendait le watch AVEUGLE sur
 * tout ce paquet : on l'éditait, il ne se passait rien, jamais. On n'exclut donc
 * le dossier `frontend` que lorsqu'il n'est PAS le paquet `@nodefony/frontend`.
 *
 * Fonction PURE (pas de fs) → testable sans watcher ni serveur.
 *
 * @param p - chemin du fichier ou dossier (relatif au projet, ou absolu).
 * @param isFile - `true` si l'entrée est un fichier (un non-`.ts` est alors ignoré).
 */
export function isIgnoredWatchPath(p: string, isFile = false): boolean {
  // En tête : le cas le plus fréquent d'une rafale (`.js`/`.map` d'un build), sans regex.
  if (isFile && !p.endsWith(".ts")) return true;
  if (IGNORED_WATCH_DIR.test(p)) return true;
  if (CLIENT_SOURCES_DIR.test(p)) return true;
  return TEST_SOURCE_FILE.test(p);
}

/**
 * Artefacts (`node_modules`, `dist`, `.git`), tests, et dossiers de TRAVAIL
 * (`tmp`, `var`) : réécrits en permanence par le runtime et les suites de tests,
 * ils ne contiennent aucune source. Les scanner n'apporte rien et coûte un
 * crash : sous Windows, lire un dossier en train d'être supprimé rend `EBUSY`.
 */
const IGNORED_WATCH_DIR =
  /(^|[/\\])(node_modules|dist|\.git|tests|tmp|var)([/\\]|$)/;
/** Sources client d'un module (HMR Vite) — mais PAS le paquet `@nodefony/frontend`. */
const CLIENT_SOURCES_DIR = /(^|[/\\])(?<!@nodefony[/\\])frontend([/\\]|$)/;
const TEST_SOURCE_FILE = /\.(test|spec)\.ts$/;

/**
 * Applique {@link isIgnoredWatchPath} à une entrée relative au projet ou absolue —
 * la règle doit tenir dans les deux formes.
 *
 * ⚠️ Le piège que cette fonction referme : les segments qui désignent un dossier de
 * travail (`tmp`, `var`) sont des noms ORDINAIRES ailleurs. Sur macOS, `TMPDIR` vaut
 * `/var/folders/…` — une application lancée depuis un dossier temporaire (ce que font
 * nos propres bancs de scaffold) verrait donc CHAQUE entrée rejetée, et le watch
 * deviendrait aveugle sans un mot. La règle ne vaut que **dans** le projet : on
 * relativise au répertoire du projet AVANT de filtrer.
 *
 * @param cwd - racine du projet surveillé.
 * @param p - chemin fourni par le watcher (absolu ou déjà relatif).
 * @param isFile - `true` si l'entrée est un fichier.
 */
export function shouldIgnoreWatchEntry(
  cwd: string,
  p: string,
  isFile = false,
): boolean {
  // Le verdict d'un fichier non-`.ts` ne dépend pas de la forme du chemin.
  if (isFile && !p.endsWith(".ts")) return true;
  // Relatif (le watcher) : `normalize` suffit — c'est ce que rendrait
  // `relative(cwd, resolve(cwd, p))`, sans résoudre ni relativiser.
  const relative = path.isAbsolute(p)
    ? path.relative(cwd, p)
    : path.normalize(p);
  // Hors du projet (`..`) : rien à dire, on laisse les autres règles trancher.
  return isIgnoredWatchPath(relative.startsWith("..") ? p : relative, isFile);
}

/**
 * Rend une erreur du watcher NON FATALE : la signale et poursuit la surveillance.
 *
 * Le watch est un **capteur**, pas une garantie : un dossier qui disparaît pendant
 * son scan, un lien symbolique cassé, une permission refusée sont des faits du
 * système de fichiers, pas des fautes du superviseur. Sans écouteur `error`, Node
 * convertit l'événement en exception non rattrapée — et le serveur de développement
 * entier meurt d'un incident d'observation.
 *
 * Vécu en intégration continue : la suite de tests supprimait
 * `src/nodefony/tmp/copied` pendant qu'un serveur détaché tournait ; le parcours
 * rendait `EBUSY` et le process sortait en 1. Le garde en fait un avertissement, et
 * {@link isIgnoredWatchPath} évite d'abord de DESCENDRE dans les dossiers de travail.
 *
 * Le prix d'une erreur avalée est réel — le watch peut avoir perdu une branche —
 * donc on la DIT : un rechargement qui ne part plus sans un mot est un mystère.
 *
 * @param watcher - l'émetteur à protéger ({@link watchSources} en production).
 * @param log - reçoit le message à journaliser.
 */
export function attachWatcherErrorGuard(
  watcher: EventEmitter,
  log: (message: string) => void,
): void {
  watcher.on("error", (error: unknown) => {
    // Un émetteur peut rejeter n'importe quoi, `undefined` compris.
    const err = error as Partial<NodeJS.ErrnoException> | null | undefined;
    const code = err?.code ? `${err.code} ` : "";
    const where = err?.path ? ` sur ${err.path}` : "";
    log(
      `watch : ${code}${err?.message ?? String(error)}${where} — ignoré, surveillance maintenue`,
    );
  });
}

/** Surveillance des sources rendue par {@link watchSources}. */
export interface ISourceWatcher extends EventEmitter {
  /** Ferme tous les watchers sous-jacents. Idempotent. */
  close(): void;
}

/** Ce que {@link watchSources} attend d'un watcher ouvert. */
export interface IWatchHandle {
  on(event: "error", listener: (error: Error) => void): unknown;
  close(): void;
}

/**
 * Signature de `fs.watch` réduite à ce que {@link watchSources} utilise —
 * injectable pour éprouver ce que le disque local ne reproduit pas (un Node
 * sans l'option `ignore`, une ouverture qui lève).
 */
export type WatchFunction = (
  target: string,
  options: { recursive: boolean; ignore?: (filename: string) => boolean },
  listener: (event: WatchEventType, filename: string | null) => void,
) => IWatchHandle;

/**
 * Surveille les sources backend avec le `fs.watch` de Node, sans dépendance :
 * chaque dossier en récursif, les fichiers isolés par leur dossier parent.
 *
 * Un fichier isolé (`index.ts`, `nodefony.config.ts`…) se surveille par son
 * DOSSIER : un éditeur qui enregistre par renommage (écriture atomique) remplace
 * le fichier, et un watch posé sur l'ancien fichier deviendrait sourd sans un mot.
 *
 * {@link shouldIgnoreWatchEntry} s'applique deux fois. En option `ignore`, il
 * ÉLAGUE le parcours là où Node le fait lui-même dossier par dossier (Linux) :
 * `node_modules` et les dossiers de travail ne sont jamais lus. Sur l'événement,
 * il fait FOI : `ignore` n'existe que depuis Node 24.14, un Node plus ancien
 * l'ignore sans un mot — le parcours est alors plus large, le résultat identique.
 *
 * Les erreurs de chaque watcher, y compris celles levées à l'ouverture, sont
 * relayées en `error` sur l'émetteur rendu, au tick suivant : le brancher à
 * {@link attachWatcherErrorGuard} dans le même tick.
 *
 * @param cwd - racine du projet.
 * @param entries - dossiers et fichiers à surveiller, relatifs à `cwd`.
 * @param onChange - reçoit chaque fichier `.ts` modifié, relatif à `cwd`.
 * @param watchFn - l'ouverture d'un watcher ; `fs.watch` hors tests.
 * @returns l'émetteur des erreurs, qui ferme la surveillance par `close()`.
 */
export function watchSources(
  cwd: string,
  entries: readonly string[],
  onChange: (file: string) => void,
  watchFn: WatchFunction = watch,
): ISourceWatcher {
  const watchers: IWatchHandle[] = [];
  const hub: ISourceWatcher = Object.assign(new EventEmitter(), {
    close(): void {
      for (const w of watchers.splice(0)) w.close();
    },
  });
  const open = (
    target: string,
    recursive: boolean,
    listener: (filename: string | null) => void,
    ignore?: (filename: string) => boolean,
  ): void => {
    try {
      const w = watchFn(
        path.resolve(cwd, target),
        ignore ? { recursive, ignore } : { recursive },
        (_event, filename) => listener(filename),
      );
      w.on("error", (error: unknown) => hub.emit("error", error));
      watchers.push(w);
    } catch (error) {
      process.nextTick(() => hub.emit("error", error));
    }
  };
  // Fichiers isolés, regroupés par dossier parent.
  const files = new Map<string, Set<string>>();
  for (const entry of entries) {
    let isDir: boolean;
    try {
      isDir = statSync(path.resolve(cwd, entry)).isDirectory();
    } catch (error) {
      process.nextTick(() => hub.emit("error", error));
      continue;
    }
    if (isDir) {
      open(
        entry,
        true,
        (filename) => {
          if (!filename) return;
          const file = path.join(entry, filename);
          if (!shouldIgnoreWatchEntry(cwd, file, true)) onChange(file);
        },
        (filename) => shouldIgnoreWatchEntry(cwd, path.join(entry, filename)),
      );
      continue;
    }
    const dir = path.dirname(entry);
    let names = files.get(dir);
    if (names === undefined) files.set(dir, (names = new Set()));
    names.add(path.basename(entry));
  }
  for (const [dir, names] of files) {
    open(dir, false, (filename) => {
      if (filename && names.has(filename)) onChange(path.join(dir, filename));
    });
  }
  return hub;
}

/**
 * Cadence de re-vérification du verrou de suspension du superviseur.
 *
 * Assez court pour que le rechargement suive de près la fin du job, assez long pour ne
 * pas relire un fichier en boucle serrée pendant un `npm install` d'une minute.
 */
const SUSPENSION_RECHECK_MS = 1000;

/** Au-delà de cette durée de vie, un crash n'est plus considéré « rapide ». */
const FAST_CRASH_MS = 3000;
/** Nombre maximal de redémarrages auto après un crash rapide (anti-boucle). */
const MAX_SPAWN_RETRIES = 3;
/** Pause avant un redémarrage après crash rapide (laisse les ports se libérer). */
const RETRY_DELAY_MS = 1200;
/**
 * Silence au-delà duquel un build lancé par le superviseur est déclaré CALÉ.
 *
 * Une borne d'INACTIVITÉ, pas de durée : un premier build complet dure
 * légitimement plusieurs minutes, mais il parle (turbo relaie la sortie de
 * chaque tâche). Vécu sous Windows + Node 26 : `turbo.exe` affiche son résumé
 * puis ne rend jamais la main — le démarrage restait figé sur « Vérification du
 * framework », sans fin et sans un mot.
 */
const BUILD_IDLE_TIMEOUT_MS = 120_000;
/** Délai max d'attente de libération des ports avant un restart. */
const PORTS_FREE_TIMEOUT_MS = 5000;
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
 * Ne garde, d'une sortie turbo en échec, que les lignes des tâches qui ont
 * ÉCHOUÉ.
 *
 * turbo rejoue la sortie de CHAQUE paquet, cache compris : pour une erreur dans
 * un seul module, des centaines de lignes de bundles réussis l'enterraient. Une
 * sortie sans préfixe de tâche (rolldown seul) est rendue telle quelle ; si
 * aucune tâche n'est identifiée comme fautive, tout est rendu — mieux vaut un
 * mur qu'une erreur tue.
 *
 * @param output - sortie capturée du build.
 * @returns la sortie utile.
 */
export function failedTaskOutput(output: string): string {
  const lines = output.split("\n");
  const prefix = /^([^\s:]+:[^\s:]+): /;
  const failed = new Set<string>();
  for (const line of lines) {
    const task = prefix.exec(line)?.[1];
    if (task && /\bERROR\b|npm error|Build failed/u.test(line))
      failed.add(task);
  }
  if (failed.size === 0) return output;
  return lines
    .filter((line) => {
      const task = prefix.exec(line)?.[1];
      // Les lignes sans préfixe (résumé final de turbo) restent.
      return task === undefined || failed.has(task);
    })
    .join("\n");
}

/**
 * Le nom du projet tel que le donne son `package.json` — repli : le nom du
 * dossier. Sert la barre du plein écran avant le premier bilan du serveur.
 *
 * @param cwd - la racine du projet.
 * @returns le nom.
 */
export function readProjectName(cwd: string): string {
  try {
    const { name } = JSON.parse(
      readFileSync(path.join(cwd, "package.json"), "utf8"),
    ) as { name?: unknown };
    if (typeof name === "string" && name.length > 0) return name;
  } catch {
    /* pas de package.json lisible : le dossier */
  }
  return path.basename(cwd);
}

/**
 * `true` si un fichier source SURVEILLÉ de `dir` (mêmes exclusions que le
 * watch, cf {@link shouldIgnoreWatchEntry}) est plus récent que `since`.
 *
 * @param cwd - racine du projet, à laquelle les exclusions se rapportent.
 * @param dir - dossier à parcourir.
 * @param since - instant de référence (`mtimeMs` du `dist`).
 * @returns `true` dès le premier fichier plus récent.
 * @throws Si un dossier est illisible — l’appelant décide.
 */
export function hasWatchedSourceNewerThan(
  cwd: string,
  dir: string,
  since: number,
): boolean {
  // Pile explicite : un dossier ignoré (`node_modules`, `dist`, `frontend`…)
  // n'est jamais LU — une lecture récursive les matérialisait avant de filtrer.
  const pending = [dir];
  let current: string | undefined;
  while ((current = pending.pop()) !== undefined) {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const p = path.join(current, entry.name);
      if (entry.isDirectory()) {
        if (!shouldIgnoreWatchEntry(cwd, p)) pending.push(p);
      } else if (
        entry.isFile() &&
        !shouldIgnoreWatchEntry(cwd, p, true) &&
        statSync(p).mtimeMs > since
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * `true` si le `dist/index.js` de l'application est absent, bâti pour la
 * production (sans sourcemaps), ou plus ancien qu'une de ses sources : fichiers
 * racine (`index.ts`, `nodefony.config.ts`, `env.ts`) et sources de l'app sous
 * `nodefony/` et `config/`.
 *
 * La règle vaut DANS le dépôt du framework comme dans une application
 * autonome : l'app racine du dépôt n'est pas un workspace turbo, `turbo run
 * build` ne la couvre donc pas. Restreinte aux trois fichiers racine, elle
 * laissait une config éditée serveur arrêté (`nodefony/config/security.ts`)
 * démarrer sur l'ancien `dist`, sans un mot. `modules/` n'y est PAS : un
 * module local est hors du bundle de l'app, sa fraîcheur se juge sur SON dist.
 * Une app est petite : la marche récursive coûte quelques stats, une fois, au
 * boot.
 *
 * @param cwd - la racine de l'application.
 * @returns `true` s'il faut rebâtir.
 */
export function isRootDistStale(cwd: string): boolean {
  const dist = path.join(cwd, "dist", "index.js");
  if (!existsSync(dist)) return true;
  // Un dist SANS maps vient de `npm run build` (production) : le dev le rebâtit,
  // sinon les piles d'appels restent sur le `.js` jusqu'à la première édition.
  if (!existsSync(`${dist}.map`)) return true;
  let distMtime: number;
  try {
    distMtime = statSync(dist).mtimeMs;
  } catch {
    return true;
  }
  const newer = (p: string): boolean => {
    try {
      return statSync(p).mtimeMs > distMtime;
    } catch {
      return false;
    }
  };
  if (
    ["index.ts", "nodefony.config.ts", "env.ts"].some((src) =>
      newer(path.join(cwd, src)),
    )
  ) {
    return true;
  }
  // `nodefony` porte `nodefony/config/` ; `config` racine n'est gardé que pour
  // l'existant.
  for (const dirName of ["nodefony", "config"]) {
    const dir = path.join(cwd, dirName);
    if (!existsSync(dir)) continue;
    try {
      for (const entry of readdirSync(dir, {
        withFileTypes: true,
        recursive: true,
      })) {
        if (!entry.isFile() || !entry.name.endsWith(".ts")) continue;
        if (newer(path.join(entry.parentPath, entry.name))) return true;
      }
    } catch {
      // dossier illisible → ne bloque pas la détection
    }
  }
  return false;
}

/**
 * Le rendu du démarrage, vu du superviseur — il en dérive où écrire ses
 * lignes `[dev]` et s'il doit libérer une zone épinglée. Une valeur invalide
 * rend `human` : la commande l'a déjà refusée en la nommant.
 *
 * @param argv - la ligne de commande.
 * @param env - l'environnement.
 * @returns le rendu.
 */
export function devSupervisorMode(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
): StartupOutputMode {
  try {
    return resolveOutputMode(
      readOutputFlag(argv),
      env,
      env.NF_NO_TTY ? false : isTerminal(process.stdout),
    );
  } catch {
    return "human";
  }
}

/**
 * Les variables posées sur un serveur dont la sortie est relayée : le verdict
 * du terminal (lu par la porte `runtime/isTerminal.ts`, puis retiré de son
 * environnement) et `FORCE_COLOR` pour les bibliothèques de couleur de
 * l'écosystème, qui ne lisent pas notre verdict. Un `FORCE_COLOR` ou un
 * `NO_COLOR` déjà posé par l'utilisateur est respecté.
 *
 * @param env - l'environnement du superviseur.
 * @param size - dimensions du terminal du superviseur.
 * @param colorDepth - profondeur de couleur du terminal (`getColorDepth()`).
 * @returns les variables à ajouter à l'environnement du serveur.
 */
export function relayedTerminalEnv(
  env: Readonly<Record<string, string | undefined>>,
  size: { columns: number | undefined; rows: number | undefined },
  colorDepth: number,
): Record<string, string> {
  const out: Record<string, string> = {
    [DEV_TERMINAL_ENV]: encodeTerminalVerdict({
      columns: size.columns && size.columns > 0 ? size.columns : 80,
      rows: size.rows && size.rows > 0 ? size.rows : 24,
    }),
  };
  const colored = shouldColorize(env, true);
  if (colored && env.FORCE_COLOR === undefined && colorDepth > 1) {
    // Échelle de l'écosystème : 1 = 16 couleurs, 2 = 256, 3 = 16 millions.
    out.FORCE_COLOR = colorDepth >= 24 ? "3" : colorDepth >= 8 ? "2" : "1";
  }
  return out;
}

/**
 * Verse la sortie du serveur dans le terminal du superviseur, son seul
 * écrivain (ADR-0013 §1).
 *
 * @param child - le serveur, lancé avec des tubes.
 * @param terminal - le terminal de développement.
 */
export function relayServerOutput(
  child: ChildProcess,
  terminal: DevTerminal,
): void {
  child.stdout?.on("data", (chunk: Buffer) =>
    terminal.ingest("server", "out", chunk),
  );
  child.stderr?.on("data", (chunk: Buffer) =>
    terminal.ingest("server", "err", chunk),
  );
}

/** Options de {@link runCapturedCommand}. */
export interface IRunCapturedOptions {
  /**
   * La commande devient chef de son propre groupe (POSIX ; ignoré sous
   * Windows, où l'arbre se suit par filiation). Elle ne reçoit alors plus le
   * Ctrl+C du terminal : seul un appelant qui tue lui-même l'arbre à l'arrêt
   * peut le demander.
   */
  readonly detached?: boolean;
  /** Reçoit le processus lancé, pour pouvoir tuer son arbre à l'arrêt. */
  readonly onSpawn?: (child: ChildProcess) => void;
  /**
   * La commande est un `turbo run` : son bilan est lu, et un turbo qui l'a
   * affiché puis se tait `turboGraceMs` est FIGÉ (#479) — arbre arrêté, verdict
   * pris sur le bilan, au lieu d'attendre la borne d'inactivité.
   */
  readonly turbo?: boolean;
  /** Silence toléré après le bilan de turbo (défaut {@link TURBO_FREEZE_GRACE_MS}). */
  readonly turboGraceMs?: number;
}

/**
 * Lance une commande en CAPTURANT sa sortie au lieu de l'hériter — le
 * spinner remplace le mur de logs turbo/rolldown. La sortie n'est révélée que sur
 * ÉCHEC (le dev doit voir l'erreur de build : fail-loud).
 *
 * Muette plus de `idleMs`, la commande est déclarée calée : son ARBRE est tué
 * (`signalProcessGroup`), et l'échec la NOMME dans la sortie — c'est cette
 * sortie que le verdict de build rejoue après le démarrage.
 *
 * @param cmd - l'exécutable.
 * @param args - ses arguments.
 * @param cwd - le répertoire de travail.
 * @param idleMs - silence toléré avant de déclarer la commande calée.
 * @param options - groupe de processus propre, et accès au processus lancé.
 * @returns `ok` (sortie 0 et jamais calée) et la sortie capturée.
 */
export function runCapturedCommand(
  cmd: string,
  args: readonly string[],
  cwd: string,
  idleMs = BUILD_IDLE_TIMEOUT_MS,
  options: IRunCapturedOptions = {},
): Promise<{ ok: boolean; output: string }> {
  return new Promise((resolve) => {
    let output = "";
    let stalled = false;
    let frozen: ITurboFreezeVerdict | null = null;
    let idle: ReturnType<typeof setTimeout> | null = null;
    let confirm: ReturnType<typeof setImmediate> | null = null;
    let lastOutputAt = Date.now();
    const turboWatch = options.turbo
      ? new TurboFreezeWatch(lastOutputAt, options.turboGraceMs)
      : null;
    // `portableSpawn` : sous Windows le gestionnaire est un `.cmd`, et
    // `shell: true` concaténerait les arguments sans les échapper (DEP0190).
    const run = portableSpawn(cmd, args);
    const p = spawn(run.file, run.args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      detached: options.detached === true && spawnsAsGroupLeader(),
      windowsVerbatimArguments: run.windowsVerbatimArguments,
    });
    options.onSpawn?.(p);
    const kill = (): void => {
      if (p.pid !== undefined) signalProcessGroup(p.pid, "SIGKILL");
    };
    // Échéance du minuteur : une sortie qui arrive ne le réarme pas (`check`
    // recalcule le silence au réveil) — sauf si elle RAPPROCHE l'échéance, ce que
    // fait seul le bilan de turbo (borne de gel plus courte que l'inactivité).
    let dueAt = 0;
    const schedule = (ms: number, now: number): void => {
      if (idle) clearTimeout(idle);
      dueAt = now + ms;
      idle = setTimeout(check, ms);
      idle.unref();
    };
    // Une seule horloge pour les deux bornes : le gel (bilan + silence court)
    // et l'inactivité (silence long, sans bilan).
    function check(confirmed = false): void {
      const now = Date.now();
      const verdict = turboWatch?.verdict(now) ?? null;
      // Un silence se CONSTATE : au réveil d'un superviseur bloqué, les minuteurs
      // passent avant la lecture du tube — ce qui y attend est lu d'abord
      // (`setImmediate` suit la phase d'entrées-sorties), puis on retranche.
      if (!confirmed && (verdict || now - lastOutputAt >= idleMs)) {
        confirm = setImmediate(() => {
          confirm = null;
          check(true);
        });
        return;
      }
      if (verdict) {
        frozen = verdict;
        output += describeTurboFreeze(verdict, turboWatch?.logTail ?? []);
        kill();
        return;
      }
      const silent = now - lastOutputAt;
      if (silent >= idleMs) {
        stalled = true;
        output +=
          `\n${[cmd, ...args].join(" ")} : aucune sortie depuis ` +
          `${Math.round(idleMs / 1000)} s — déclaré calé, arbre tué (pid ${p.pid})\n`;
        kill();
        return;
      }
      schedule(
        Math.max(
          1,
          Math.min(idleMs - silent, turboWatch?.remaining(now) ?? idleMs),
        ),
        now,
      );
    }
    const heard = (now: number): void => {
      lastOutputAt = now;
      if (turboWatch === null) return;
      const remaining = turboWatch.remaining(now);
      if (now + remaining < dueAt) schedule(Math.max(1, remaining), now);
    };
    const settle = (ok: boolean): void => {
      if (idle) clearTimeout(idle);
      if (confirm) clearImmediate(confirm);
      if (turboWatch) {
        output += turboWatch.flush();
        // Turbo en échec sous `CI` : la fin de son journal détaillé dit où.
        if (!frozen && !ok && turboWatch.logTail.length > 0) {
          output += `\n[turbo] fin du journal détaillé :\n${turboWatch.logTail.slice(-20).join("\n")}\n`;
        }
      }
      // Figé : le BILAN dit le verdict — un échec annoncé ne devient jamais un vert.
      if (frozen) resolve({ ok: frozen.code === 0, output });
      else resolve({ ok: ok && !stalled, output });
    };
    schedule(idleMs, lastOutputAt);
    // Décodage par flux : un caractère multi-octets (`✓`, `─` de rolldown) coupé
    // entre deux morceaux se recolle, au lieu de devenir U+FFFD.
    p.stdout.setEncoding("utf8");
    p.stderr.setEncoding("utf8");
    p.stdout.on("data", (text: string) => {
      const now = Date.now();
      output += text;
      turboWatch?.stdout(text, now);
      heard(now);
    });
    p.stderr.on("data", (text: string) => {
      const now = Date.now();
      // Le journal détaillé de turbo est gardé à part, jamais mêlé à la sortie.
      output += turboWatch ? turboWatch.stderr(text, now) : text;
      heard(now);
    });
    p.once("exit", (code) => settle(code === 0));
    p.once("error", () => settle(false));
  });
}

/** Ce que l'aiguillage des messages du serveur sait atteindre — injecté, donc éprouvable. */
export interface IServerMessageRoutes {
  /** Le serveur émetteur est-il encore le serveur COURANT ? */
  isCurrent: () => boolean;
  /** Applique un plan de services portés et rend son acquittement. */
  applyHeldPlan: (plan: IDevHeldPlan) => IDevHeldPlanAck;
  /**
   * Arrête les services portés de tout propriétaire absent de `owners`
   * (`held-owners`, une fois par démarrage du serveur).
   */
  retainHeldOwners: (owners: readonly string[]) => void;
  /** Renvoie l'acquittement au serveur ÉMETTEUR. */
  reply: (ack: IDevHeldPlanAck) => void;
  /** Remet une trame JSON-RPC au pair du serveur ÉMETTEUR (voie en direct). */
  receiveRpc: (frame: object) => void;
  /** Le terminal en rendu humain, `null` ailleurs (`plain`, `json`, `--debug`). */
  terminal: Pick<
    DevTerminal,
    "setStatus" | "setRuntime" | "setActivity"
  > | null;
}

/**
 * Aiguille les messages d'UN serveur enfant : le plan de services portés est
 * appliqué et acquitté dans TOUS les rendus — il n'a rien à voir avec le
 * terminal, et le serveur attend son acquittement — ; le reste nourrit la
 * barre d'état quand il y en a une. Un serveur remplacé n'est plus écouté :
 * son plan arriverait après celui de son successeur et le défairait.
 *
 * @param routes - ce que l'aiguillage peut atteindre.
 * @returns le gestionnaire à brancher sur le canal du serveur.
 */
export function routeServerMessages(
  routes: IServerMessageRoutes,
): (message: DevChannelMessage) => void {
  return (message) => {
    if (!routes.isCurrent()) return;
    if (message.type === "held-plan") {
      routes.reply(routes.applyHeldPlan(message));
      return;
    }
    if (message.type === "held-owners") {
      routes.retainHeldOwners(message.owners);
      return;
    }
    if (message.type === "rpc") {
      routes.receiveRpc(message.frame);
      return;
    }
    const terminal = routes.terminal;
    if (terminal === null) return;
    if (message.type === "status-view") {
      terminal.setStatus(message.view, message.context, "ready");
    } else if (message.type === "runtime") {
      terminal.setRuntime({
        rssBytes: message.rssBytes,
        cpuPercent: message.cpuPercent,
        eluPercent: message.eluPercent,
      });
    } else if (message.type === "boot-step") {
      // Le cycle du noyau, suivi en direct dans la barre.
      terminal.setActivity(message.step, {
        done: message.done,
        total: message.total,
      });
    }
  };
}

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
  /** Gestionnaire de paquets du projet, résolu au premier build. */
  #packageManager: PackageManagerName | null = null;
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
   * Ports imposés à la construction (`options.ports` / `NF_DEV_PORTS`). `null`
   * = on APPREND les ports réels de l'enfant (cf {@link DevSupervisor.ports}) —
   * indispensable depuis `servers.portPolicy: "auto"` : l'enfant peut écouter
   * ailleurs que sur 5151/5152, et le superviseur doit suivre, pas supposer.
   */
  readonly #portsOverride: readonly number[] | null;
  /** Source des commandes intégrées (cf {@link DevSupervisorOptions.builtinManifest}). */
  readonly #builtinSource: (() => ICliManifest) | null;
  /** Commandes intégrées, bâties au premier besoin de l'invite puis retenues. */
  #builtins: ICliManifest | null = null;
  /**
   * Derniers ports EFFECTIVEMENT publiés par l'enfant (state file). Mémorisés tant
   * que le superviseur vit : au restart, l'enfant est mort et son state file purgé,
   * mais il faut quand même attendre que SES ports se libèrent — sinon il en
   * prendrait de nouveaux à chaque reload et l'onglet du navigateur casserait.
   */
  #observedPorts: readonly number[] = [];
  /**
   * Ports tenus par un AUTRE projet Nodefony, constatés au démarrage. Deux usages,
   * tous deux vitaux depuis que le port peut glisser :
   * - ne pas ATTENDRE leur libération (elle ne viendra pas) ;
   * - ne pas les prendre pour une readiness (sonder « ça écoute » sur le serveur
   *   du voisin dirait OUI alors que notre enfant n'est même pas booté).
   */
  readonly #foreignHeldPorts = new Set<number>();
  /**
   * Ports DÉJÀ occupés à l'instant du lancement — par n'importe qui, pas seulement
   * par un autre projet Nodefony (un service quelconque, un banc, un conteneur).
   *
   * Notre enfant n'existe pas encore quand ce relevé est pris : ce qui écoute là
   * appartient donc forcément à quelqu'un d'autre, et « ça écoute » ne peut pas
   * valoir « notre serveur est prêt ». Sans cette distinction, le superviseur
   * annonçait un démarrage réussi 1,5 s après le lancement — en voyant le socket
   * du voisin — pendant que l'application bootait encore, et finissait par servir
   * un tout autre port (vécu, mesuré : « ✓ serveur prêt — ports 5371 » quand le
   * serveur écoutait sur 5372).
   *
   * Recomposé à CHAQUE attente de ports (donc à chaque démarrage et à chaque
   * rechargement) : un port libéré entre-temps ne doit pas rester suspect à vie.
   */
  readonly #preHeldPorts = new Set<number>();
  /** Fichier verrou single-instance (PID du superviseur courant). */
  readonly #pidFile: string;
  /**
   * App STANDALONE (générée par `create app`) vs monorepo du framework — signal :
   * `turbo.json` (l'orchestrateur multi-workspace n'existe que dans le repo).
   * En standalone, TOUT passage turbo serait un échec bruyant hors sujet
   * (« Could not resolve workspace », vécu dans une app générée) : le seul
   * build est celui de l'app (`rolldown -c`, le même que `npm run build`).
   */
  readonly #standalone: boolean;

  #child: ChildProcess | null = null;
  /**
   * L'enfant que {@link #killChild} est en train d'arrêter : `#child` est
   * remis à `null` dès l'ordre donné, et l'arrêt forcé doit encore l'atteindre.
   */
  #dyingChild: ChildProcess | null = null;
  #childSpawnedAt = 0;
  #spawnRetries = 0;
  #watcher: ISourceWatcher | null = null;
  /** Anti-rebond, puis build → remplacement du serveur, un cycle à la fois. */
  readonly #cycle: RestartCycle;
  /**
   * Raison de la suspension en cours du rechargement (verrou posé par le serveur), ou
   * `null`. Sert aussi à ne l.annoncer QU.UNE fois, et à dire quand elle se lève.
   */
  #suspendedBy: string | null = null;
  /**
   * Les commandes lancées depuis l'invite qui tournent encore (une entrée par
   * lancement, son nom) : tant qu'il en reste, le rechargement est DIFFÉRÉ —
   * le lancement est l'enfant du superviseur, une relance ne le tue pas, mais
   * un build sous une commande qui écrit sous `src/` lirait un état à moitié
   * écrit. `/restart` passe outre.
   */
  readonly #launches: string[] = [];
  /** La voie en direct des commandes de l'invite (`liveRoute.ts`). */
  readonly #live = new LiveCommandRoute(() => this.#cliManifest());
  /** Le report en cours (noms des lancements), pour ne l'annoncer qu'une fois. */
  #deferredBy: string | null = null;
  /**
   * Problèmes du build INITIAL (verdict + tail de sortie), rejoués APRÈS le
   * boot de l'enfant : le splash ASCII + les logs de boot noient le verdict
   * émis AVANT le spawn — en scrollant, le dev ne le retrouvait plus (vécu).
   * `null` = build initial sain, rien à rejouer.
   */
  #bootBuildIssues: { verdict: string; tail: string[] } | null = null;
  // Spinner de la phase de build initial (`#ensureBuilt`) — anime une ligne
  // unique sur stdout en TTY (sinon logs statiques). `null` = inactif.
  #spinTimer: ReturnType<typeof setInterval> | null = null;
  #spinFrame = 0;
  #spinLabel = "";
  #stopping = false;
  /** Signaux d'arrêt branchés : le superviseur tue lui-même l'arbre du build. */
  #supervising = false;
  /** Le build en cours (turbo, rolldown), tant qu'il vit. */
  #buildChild: ChildProcess | null = null;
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
  /** Cache dossier → workspace qui le contient (`null` = app racine). */
  readonly #pkgCache = new Map<string, IWorkspaceInfo | null>();
  /** Binaires locaux résolus, par dossier d'exécution (`null` = introuvable). */
  #localBins: Map<string, string | null> | null = null;

  constructor(options: DevSupervisorOptions) {
    this.#cwd = options.cwd;
    this.#cycle = new RestartCycle(
      {
        isStopping: () => this.#isStopping(),
        isSuspended: () => this.#isSuspended(),
        isDeferred: () => this.#isDeferred(),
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
    this.#portsOverride = options.ports ?? null;
    this.#builtinSource = options.builtinManifest ?? null;
    this.#pidFile = devSupervisorPidFile(this.#cwd);
    this.#standalone = !existsSync(path.resolve(this.#cwd, "turbo.json"));
  }

  /**
   * Ports que le superviseur surveille — **résolus à chaque lecture**, jamais figés
   * au constructeur.
   *
   * Avant `portPolicy: "auto"`, `[5151, 5152]` était une certitude. Ce n'en est plus
   * une : si un autre projet tient 5151, l'enfant écoute ailleurs et le PUBLIE
   * (state file). Un superviseur qui aurait mémorisé les ports au démarrage
   * attendrait ensuite la libération de ports que personne ne tient, et déclarerait
   * « boot bloqué » sur un serveur qui répond très bien.
   */
  get #ports(): readonly number[] {
    if (this.#portsOverride) return this.#portsOverride;
    const live = defaultDevPorts(this.#cwd);
    if (this.#observedPorts.length === 0) return live;
    // Union : les ports que l'enfant tenait (à attendre libres au restart) ET ceux
    // qu'il tient / prendra. Set → pas de doublon si rien n'a bougé.
    return [...new Set([...live, ...this.#observedPorts])];
  }

  /** Mémorise les ports réellement pris par l'enfant (lus dans son state file). */
  #observePorts(): void {
    const state = readRuntimeState(this.#cwd);
    if (state && state.ports.length > 0) {
      this.#observedPorts = [...state.ports];
    }
  }

  /**
   * Prend le terminal, en rendu humain seulement : un seul écrivain, le
   * superviseur. Les deux flux ne passent par lui que s'ils aboutissent au
   * même terminal — c'est la condition de la barre de #533. Le plein écran
   * (#537) s'y ajoute s'il est demandé ET que le terminal répond à la sonde.
   */
  /**
   * Le manifeste que lit l'invite : les commandes intégrées EN MÉMOIRE, plus
   * celles des modules que seul le disque connaît — la fusion du TAB du shell
   * (`mergeManifests`), une seule règle.
   */
  #cliManifest(): ICliManifest | null {
    if (this.#builtins === null && this.#builtinSource !== null) {
      this.#builtins = this.#builtinSource();
    }
    const cached = readCliManifest(this.#cwd);
    return this.#builtins === null
      ? cached
      : mergeManifests(this.#builtins, cached);
  }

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
    const charset = resolveBrandCharset(process.platform, process.env);
    const fullscreen = await this.#fullscreenOptions();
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
    // L'invite (#538) : les verbes du superviseur, `/nodefony <commande>`,
    // la bande qui les propose, l'historique du projet.
    terminal.attachPrompt({
      root: this.#cwd,
      cliManifest: () => this.#cliManifest(),
      menu: () =>
        buildPromptMenu({
          manifest: this.#cliManifest(),
          inspectSubjects: INSPECT_SUBJECTS,
        }),
      actions: [
        ...supervisorActions({
          restart: () => this.#restartFromPrompt(),
          clear: () => terminal.clearView(),
          close: () => terminal.closeView(),
          help: () => terminal.showHelp(),
          // Le rapport de `nodefony status`, tel quel (D10) ; le superviseur se
          // compte lui-même, comme le data plane compte le serveur.
          status: async (signal) => {
            const report = await collectDevStatus(this.#cwd, {
              includeSelf: true,
            });
            if (!signal.aborted) terminal.openPanel(buildStatusPanel(report));
          },
          quit: () => void this.#shutdown(),
        }),
        cliCommandAction(
          () => this.#cliManifest(),
          this.#promptLauncher(),
          this.#live.completer(),
        ),
        shellLineAction(this.#shellLauncher()),
        terminalLineAction(this.#terminalLauncher()),
      ],
    });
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
   * Le plein écran, s'il est demandé (`--ui`, `NF_DEV_UI=1`) et CONSTATÉ :
   * un clavier qui est un terminal, et une réponse à la sonde. Sinon la
   * surface `inline`, en le disant — jamais une déduction de la plateforme.
   */
  async #fullscreenOptions(): Promise<IDevFullscreenOptions | null> {
    const mouse = readDevMouseRequest(
      process.argv,
      process.env,
      process.platform,
    );
    if (mouse.invalid !== null) {
      this.#out.write(
        `[dev] NF_DEV_MOUSE=${mouse.invalid} ignorée : 1 demande la capture de la souris, 0 l'interdit\n`,
      );
    }
    const options = await this.#negotiateFullscreen();
    if (options === null) {
      if (mouse.capture && !mouse.byDefault) {
        this.#out.write(
          "[dev] souris non captée : elle ne se capte qu'en plein écran (--ui)\n",
        );
      }
      return null;
    }
    return { ...options, mouse: mouse.capture && this.#mouseAllowed() };
  }

  /**
   * Le plein écran sans la souris : voulu (demandé, ou défaut de la
   * plateforme), clavier en terminal, sonde répondue — ou `null`. Le repli
   * n'est DIT que s'il contredit une demande : par défaut, l'affichage en
   * ligne est la conduite normale d'un terminal qui ne répond pas.
   */
  async #negotiateFullscreen(): Promise<IDevFullscreenOptions | null> {
    const request = readDevUiRequest(
      process.argv,
      process.env,
      process.platform,
    );
    if (request.invalid !== null) {
      this.#out.write(
        `[dev] NF_DEV_UI=${request.invalid} ignorée : 1 demande le plein écran, 0 l'interdit\n`,
      );
    }
    if (!request.fullscreen) return null;
    const stdin = process.stdin;
    if (!isTerminal(stdin) || typeof stdin.setRawMode !== "function") {
      if (!request.byDefault) {
        this.#out.write(
          "[dev] plein écran demandé, mais le clavier n'est pas un terminal — affichage en ligne\n",
        );
      }
      return null;
    }
    const probe = await probeTerminal(stdin, process.stdout);
    if (!probe.fullscreen) {
      if (!request.byDefault) {
        this.#out.write(
          "[dev] plein écran demandé, mais le terminal n'a pas répondu à la sonde — affichage en ligne\n",
        );
      }
      return null;
    }
    const paint = readDevPaint(process.env, process.platform);
    if (paint.invalid !== null) {
      this.#out.write(
        `[dev] NF_DEV_PAINT=${paint.invalid} ignorée : scroll, diff ou full\n`,
      );
    }
    if (paint.reason !== null) this.#out.write(`[dev] ${paint.reason}\n`);
    return {
      input: stdin,
      synchronized: probe.synchronized,
      tabPalette: tabPalette(probe.background, process.stdout.getColorDepth()),
      paint: paint.paint,
      onQuit: () => void this.#shutdown(),
      // La séquence OSC 52 part sur NOTRE terminal, par `DevTerminal` : une
      // copie qui finit après la sortie du plein écran n'écrit plus rien.
      copy: async (text) =>
        describeCopy(
          await copyToClipboard(
            text,
            chooseClipboardRoutes(process.env, process.platform),
            {
              writeTerminal: (sequence) =>
                this.#terminal?.writeRaw(sequence) ?? false,
            },
          ),
        ),
    };
  }

  /**
   * La plateforme permet-elle la capture de la souris ? Un refus est dit,
   * jamais tu.
   */
  #mouseAllowed(): boolean {
    const blocker = mouseCaptureBlocker(
      process.platform,
      process.versions.node,
    );
    if (blocker === null) return true;
    this.#out.write(
      `[dev] souris laissée au terminal : ${blocker} — molette et PgUp défilent\n`,
    );
    return false;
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

  // ── Spinner de build (TTY) ─────────────────────────────────────────────────

  /** Démarre le spinner `[dev] ⠋ <label>…` (TTY) ou une ligne statique (non-TTY). */
  #startSpin(label: string): void {
    this.#spinLabel = label;
    // La barre d'état dit la même étape que l'indicateur du journal.
    this.#terminal?.setActivity(label);
    if (!isTerminal(this.#out)) {
      this.#log(`⚙ ${label}…`, "yellow");
      return;
    }
    this.#renderSpin();
    this.#spinTimer = setInterval(() => this.#renderSpin(), 80);
    this.#spinTimer.unref();
  }

  /** Réécrit la ligne du spinner avec la frame suivante (TTY animé). */
  #renderSpin(): void {
    this.#spinFrame = (this.#spinFrame + 1) % SPIN.length;
    // `\r` + effacement de ligne, en UNE écriture : la ligne se réécrit,
    // l'historique n'en garde que la dernière image.
    this.#write(
      `${ERASE_LINE}${ANSI.dim}[dev]${ANSI.reset} ${ANSI.cyan}${SPIN[this.#spinFrame]}${ANSI.reset} ` +
        `${this.#spinLabel}${ANSI.dim}…${ANSI.reset}`,
    );
  }

  /** Efface le spinner sans rien laisser — l'étape a réussi, le verdict suit. */
  #clearSpin(): void {
    if (this.#spinTimer) {
      clearInterval(this.#spinTimer);
      this.#spinTimer = null;
    }
    if (isTerminal(this.#out)) this.#write(ERASE_LINE);
  }

  /** Fige le spinner sur `[dev] <mark> <msg>` (verdict de la phase de build). */
  #stopSpin(mark: string, msg: string, color: keyof typeof ANSI): void {
    if (this.#spinTimer) {
      clearInterval(this.#spinTimer);
      this.#spinTimer = null;
    }
    this.#write(
      `${isTerminal(this.#out) ? ERASE_LINE : ""}${ANSI.dim}[dev]${ANSI.reset} ${mark} ${ANSI[color]}${msg}${ANSI.reset}\n`,
    );
  }

  /**
   * {@link runCapturedCommand} dans le répertoire de l'application.
   *
   * Superviseur en marche : le build est chef de son groupe et retenu, pour
   * que l'arrêt l'emporte (`#killBuild`) — en plein écran, Ctrl+C est une
   * touche, et un SIGTERM (second démarrage, `nodefony stop`) n'atteint que
   * le superviseur. Sans superviseur (`--no-watch`), le build reste dans le
   * groupe du terminal : c'est le Ctrl+C du terminal qui l'atteint.
   */
  #runCaptured(
    cmd: string,
    args: readonly string[],
    idleMs?: number,
    cwd: string = this.#cwd,
    turbo = false,
  ): Promise<{ ok: boolean; output: string }> {
    if (!this.#supervising) {
      return runCapturedCommand(cmd, args, cwd, idleMs, { turbo });
    }
    // L'étape suivante d'un build tué par l'arrêt ne part pas : lancée après
    // `#killBuild`, personne ne la tuerait plus.
    if (this.#stopping) return Promise.resolve({ ok: false, output: "" });
    return runCapturedCommand(cmd, args, cwd, idleMs, {
      turbo,
      detached: true,
      onSpawn: (child) => {
        this.#buildChild = child;
        child.once("exit", () => {
          if (this.#buildChild === child) this.#buildChild = null;
        });
      },
    });
  }

  /**
   * Commande qui lance un BINAIRE du projet (`turbo`, `rolldown`) par son
   * gestionnaire de paquets, résolu une fois : `npx` n'existe pas chez bun,
   * et sous pnpm il irait chercher hors de l'arbre que le verrou décrit.
   */
  #binCommand(
    bin: string,
    args: readonly string[],
  ): [cmd: string, args: string[]] {
    this.#packageManager ??= resolvePackageManager({ dir: this.#cwd }).name;
    return [
      this.#packageManager,
      packageManagerExecArgs(this.#packageManager, bin, args),
    ];
  }

  /** {@link resolveLocalBin}, résolu une fois par dossier d'exécution. */
  #localBin(dir: string, pkg: string, bin: string): string | null {
    this.#localBins ??= new Map();
    const key = `${dir}\0${bin}`;
    let cli = this.#localBins.get(key);
    if (cli === undefined) {
      cli = resolveLocalBin(dir, pkg, bin);
      this.#localBins.set(key, cli);
    }
    return cli;
  }

  /**
   * {@link #runCaptured} sur un binaire du projet (cf {@link #binCommand}).
   *
   * @param cwd - dossier d'exécution : la racine de l'application par défaut,
   *   celui d'un module local pour bâtir ce module avec SA config.
   */
  #runBin(
    bin: string,
    args: readonly string[],
    idleMs?: number,
    cwd?: string,
  ): Promise<{ ok: boolean; output: string }> {
    // Par son fichier, sans le lanceur du gestionnaire (~0,5 à 0,9 s par
    // appel) : même résolution, même version. Introuvable → le lanceur.
    const plan = planBinInvocation(
      bin,
      args,
      (pkg, name) => this.#localBin(cwd ?? this.#cwd, pkg, name),
      process.env.CI,
    );
    if (plan.file !== null) {
      return this.#runCaptured(
        process.execPath,
        [plan.file, ...plan.args],
        idleMs,
        cwd,
        plan.turbo,
      );
    }
    return this.#runCaptured(
      ...this.#binCommand(bin, plan.args),
      idleMs,
      cwd,
      plan.turbo,
    );
  }

  /** Déverse la sortie d'un build qui a échoué (après avoir figé le spinner). */
  #dumpBuild(output: string): void {
    const txt = failedTaskOutput(output).trim();
    if (txt) this.#write(`${txt}\n`);
  }

  /** Mémorise le verdict + les dernières lignes utiles pour le rejeu post-boot. */
  #rememberBuildIssues(verdict: string, outputs: readonly string[]): void {
    const tail = outputs
      .join("\n")
      .split("\n")
      .map((l) => l.trimEnd())
      .filter((l) => l.trim().length > 0)
      .slice(-15);
    this.#bootBuildIssues = { verdict, tail };
  }

  /**
   * Rejoue le verdict de build APRÈS le boot (appelé par {@link #reportReady}) —
   * le splash ASCII et les logs de boot de l'enfant ont défilé depuis : sans ce
   * rappel, un build en échec au démarrage disparaissait dans le scroll.
   */
  #replayBuildIssues(): void {
    if (!this.#bootBuildIssues) return;
    const { verdict, tail } = this.#bootBuildIssues;
    this.#bootBuildIssues = null;
    this.#log("── rappel : le BUILD de démarrage avait un problème ──", "red");
    this.#log(verdict, "red");
    for (const line of tail) this.#write(`${line}\n`);
    this.#log("── fin du rappel build (corrige puis sauvegarde) ──", "red");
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
    await this.#claimSingleInstance();
    this.#installSignals();
    // Garantit un dist FRAIS avant le premier spawn (anti « vert mais cassé » :
    // booter sur un dist périmé = routes manquantes en 404 silencieux).
    await this.#ensureBuilt();
    // Un ancien enfant peut encore tenir les ports le temps de mourir.
    await this.#waitPortsFree();
    this.#spawnChild();
    this.#startWatch();
    this.#log(
      `superviseur actif (pid ${process.pid}) — recharge le backend à chaque ` +
        `modif de ${this.#paths.join(", ")} (frontend exclu → HMR Vite)`,
      "green",
    );
  }

  /**
   * Garantit un `dist/` à jour AVANT le premier `spawn` — `turbo` (cache par
   * hash de contenu) décide ce qui doit réellement être reconstruit, l'app racine
   * (`rolldown`, sans cache) n'est rebuildée que si ses sources sont plus récentes
   * que son `dist`.
   *
   * Pourquoi : `start()` spawnait l'enfant sur le `dist/` existant **sans le
   * vérifier**. Si une source avait changé hors d'une session du superviseur
   * (`git pull`, `npm run clean` partiel, build oublié), le serveur bootait sur
   * du vieux code → routes/providers manquants en **404 silencieux** (« vert mais
   * cassé »). On corrige + on **annonce** (fail-loud sur la dégradation) ; un échec
   * d'outillage ne BLOQUE pas le boot (fail-soft sur la disponibilité) mais est
   * signalé bruyamment.
   */
  /**
   * Bâtit ce qui est périmé, SANS superviser — le démarrage de `--no-watch`.
   *
   * Même garantie que l'enfant supervisé (pas de boot sur un `dist` périmé ou sans
   * maps), par la même implémentation. Un échec n'interrompt pas le démarrage : il
   * est annoncé avec sa sortie, et le serveur part sur le `dist` existant.
   */
  ensureBuilt(): Promise<void> {
    return this.#ensureBuilt();
  }

  async #ensureBuilt(): Promise<void> {
    if (this.#standalone) {
      return this.#ensureBuiltStandalone();
    }
    const t0 = Date.now();
    const errors: string[] = [];
    // Info que le dev veut voir : ce qui MANQUE avant le build (le label le dit).
    const missingBefore = missingWorkspaceDists(this.#cwd);
    // Le build de démarrage EST une construction : la barre le dit, au lieu
    // de « démarrage… » pendant toute sa durée.
    this.#terminal?.setPhase("building");
    this.#startSpin(
      missingBefore.length
        ? `Build du framework — ${missingBefore.length} dist manquant(s) : ${missingBefore.join(", ")}`
        : "Vérification du framework (turbo)",
    );

    const ws = await this.#runBin("turbo", ["run", "build"]);
    if (!ws.ok) errors.push(ws.output);

    let rootOk = true;
    if (this.#rootDistStale()) {
      this.#spinLabel = "Build de l'app (rolldown)";
      const root = await this.#runBin("rolldown", APP_DEV_BUILD_ARGS);
      rootOk = root.ok;
      if (!root.ok) errors.push(root.output);
    }

    // POST-CONDITION (la confiance n'exclut pas le contrôle) : `turbo run build` peut
    // renvoyer 0 en « cache hit » SANS restaurer un dist supprimé (gitignored, clean
    // partiel, checkout de branche). On vérifie sur le DISQUE que chaque workspace à
    // build a bien son dist — sinon il tombe en fail-soft au boot et cascade en
    // silence (« vert mais cassé », vécu : security absent → test → 404 OAuth).
    let missing = missingWorkspaceDists(this.#cwd);
    if (missing.length > 0) {
      this.#spinLabel = `Rebuild forcé : ${missing.join(", ")}`;
      const filters = missing.flatMap((n) => ["--filter", n]);
      const forced = await this.#runBin("turbo", [
        "run",
        "build",
        "--force",
        ...filters,
      ]);
      if (!forced.ok) errors.push(forced.output);
      missing = missingWorkspaceDists(this.#cwd);
    }

    // Arrêt demandé pendant le build : il a été tué exprès, rien à annoncer.
    if (this.#isStopping()) return;
    const ms = Date.now() - t0;
    if (missing.length > 0) {
      // fail-LOUD : ces modules NE se chargeront PAS → app DÉGRADÉE. On le CRIE
      // (jamais « vert mais cassé » en silence) ; le boot continue (fail-soft dispo).
      const verdict =
        `dist TOUJOURS absent : ${missing.join(", ")} — ces modules ne se ` +
        "chargeront pas (app DÉGRADÉE). Corrige puis `npm run build`.";
      this.#stopSpin(`${ANSI.red}✗${ANSI.reset}`, verdict, "red");
      this.#rememberBuildIssues(verdict, errors);
    } else if (ws.ok && rootOk) {
      const built = missingBefore.length
        ? ` — (re)construits : ${missingBefore.join(", ")}`
        : "";
      this.#stopSpin(
        `${ANSI.green}✓${ANSI.reset}`,
        `Framework prêt${built} (${ms}ms)`,
        "green",
      );
    } else {
      const verdict =
        "build INCOMPLET — démarrage sur le dist EXISTANT (possiblement périmé)";
      this.#stopSpin(`${ANSI.yellow}⚠${ANSI.reset}`, verdict, "red");
      this.#rememberBuildIssues(verdict, errors);
    }
    // Sur ÉCHEC seulement : déverser la sortie capturée APRÈS le verdict (spinner
    // figé) → le dev voit l'erreur de build sans le mur de logs en cas de succès.
    for (const e of errors) this.#dumpBuild(e);
  }

  /**
   * Variante STANDALONE de {@link #ensureBuilt} — même contrat de résilience :
   * fail-soft sur la DISPONIBILITÉ (un dist existant démarre quand même),
   * fail-loud sur la DÉGRADATION (échec de build ANNONCÉ avec sa sortie et la
   * marche à suivre — le dev ne doit jamais rester devant un « qu'est-ce que
   * je fais ? »).
   */
  async #ensureBuiltStandalone(): Promise<void> {
    // Les modules locaux d'abord : l'application les importe par leur `dist/`.
    for (const dir of this.#staleLocalModules()) {
      const t0 = Date.now();
      this.#startSpin(`Build du module ${dir} (rolldown)`);
      const res = await this.#runBin(
        "rolldown",
        APP_DEV_BUILD_ARGS,
        undefined,
        path.join(this.#cwd, dir),
      );
      if (res.ok) {
        this.#stopSpin(
          `${ANSI.green}✓${ANSI.reset}`,
          `${dir} construit (${Date.now() - t0}ms)`,
          "green",
        );
        continue;
      }
      const verdict =
        `build de ${dir} en ÉCHEC — le serveur chargera son dist EXISTANT, s'il y en a un. ` +
        "Corrige l'erreur ci-dessous puis sauvegarde (rebuild automatique).";
      this.#stopSpin(`${ANSI.red}✗${ANSI.reset}`, verdict, "red");
      this.#rememberBuildIssues(verdict, [res.output]);
      this.#dumpBuild(res.output);
    }
    const dist = path.join(this.#cwd, "dist", "index.js");
    if (!this.#rootDistStale()) {
      this.#log("app déjà construite (dist à jour)", "green");
      return;
    }
    const t0 = Date.now();
    this.#startSpin(
      existsSync(dist)
        ? "Rebuild de l'app (rolldown)"
        : "Premier build de l'app (rolldown)",
    );
    const res = await this.#runBin("rolldown", APP_DEV_BUILD_ARGS);
    if (res.ok) {
      this.#stopSpin(
        `${ANSI.green}✓${ANSI.reset}`,
        `app construite (${Date.now() - t0}ms)`,
        "green",
      );
      return;
    }
    const verdict = existsSync(dist)
      ? "build en ÉCHEC — démarrage sur le dist EXISTANT (possiblement périmé). " +
        "Corrige l'erreur ci-dessous puis sauvegarde (rebuild automatique)."
      : "build en ÉCHEC et AUCUN dist — le serveur ne peut pas démarrer. " +
        "Corrige l'erreur ci-dessous puis sauvegarde (rebuild automatique).";
    this.#stopSpin(
      existsSync(dist)
        ? `${ANSI.yellow}⚠${ANSI.reset}`
        : `${ANSI.red}✗${ANSI.reset}`,
      verdict,
      "red",
    );
    this.#rememberBuildIssues(verdict, [res.output]);
    this.#dumpBuild(res.output);
  }

  /** `true` si le `dist/` de l'app racine doit être rebâti (cf {@link isRootDistStale}). */
  #rootDistStale(): boolean {
    return isRootDistStale(this.#cwd);
  }

  /**
   * Modules locaux (`modules/<nom>`, dotés d'un `package.json`) dont le
   * `dist/index.js` est absent, sans sourcemaps (bâti pour la production), ou
   * plus ancien qu'une de leurs sources serveur — mêmes exclusions que la
   * surveillance (`frontend/`, `tests/`…, cf {@link shouldIgnoreWatchEntry}).
   */
  #staleLocalModules(): string[] {
    const root = path.join(this.#cwd, APP_MODULES_DIR);
    if (!existsSync(root)) return [];
    const stale: string[] = [];
    let names: string[];
    try {
      names = readdirSync(root).sort();
    } catch {
      return [];
    }
    for (const name of names) {
      const dir = path.join(root, name);
      if (!existsSync(path.join(dir, "package.json"))) continue;
      const rel = `${APP_MODULES_DIR}/${name}`;
      const dist = path.join(dir, "dist", "index.js");
      if (!existsSync(dist) || !existsSync(`${dist}.map`)) {
        stale.push(rel);
        continue;
      }
      try {
        if (hasWatchedSourceNewerThan(this.#cwd, dir, statSync(dist).mtimeMs))
          stale.push(rel);
      } catch {
        // dossier illisible → ne bloque pas le démarrage
      }
    }
    return stale;
  }

  /**
   * Garde **single-instance** : empêche l'empilement de superviseurs.
   *
   * Le superviseur est de type CONSOLE — il ne bind **aucun** port serveur, donc
   * rien (pas d'`EADDRINUSE`) n'empêche d'en lancer plusieurs. Lancé `detached`,
   * il survit à la fermeture du terminal. Sans ce verrou, chaque
   * `nodefony development` ajoutait un superviseur orphelin de plus, et **tous**
   * rebuildaient (turbo + rolldown) au moindre changement → machine saturée.
   *
   * Deux gardes complémentaires :
   *
   * 1. **Balayage `ps` (vérité terrain)** : single-instance ⇒ au démarrage AUCUN autre
   *    process dev ne doit subsister (notre enfant n'est pas encore spawné). On découvre
   *    et on tue tout résiduel — superviseur empilé MAIS aussi **orphelins** (serveur/Vite
   *    sans superviseur parent, laissés par un `kill -9` brutal que le pidfile périmé ne
   *    référence plus → cause de l'empilement). `discoverDevProcesses` s'auto-exclut, on
   *    ne se tue donc pas (notre `process.title` est déjà posé).
   * 2. **Fallback pidfile** : si `ps` est indisponible (Windows, sandbox) le balayage rend
   *    une liste vide → on retombe sur la garde historique par PID lu dans le pidfile.
   *
   * Puis on écrit notre propre PID.
   */
  async #claimSingleInstance(): Promise<void> {
    // 1. Vérité terrain (`ps`) : séparer les RÉSIDUELS DEV (jetables → kill auto) d'un
    //    runtime d'un AUTRE mode (prod/cluster) occupant les mêmes ports.
    try {
      const all = discoverDevProcesses(); // s'auto-exclut (notre pid)

      // MULTI-PROJET : plusieurs apps Nodefony sur le même poste = normal. Le
      // balayage `ps` est GLOBAL — sans scoping par cwd, l'app 2 « nettoyait »
      // le runtime de l'app 1 (destructeur). Règle : on ne touche JAMAIS un
      // process d'un autre dossier ; seule la collision de PORTS le concerne.
      // UN relevé des répertoires courants pour les trois rattachements qui suivent.
      const getCwd = readCwdsOf(all);
      const conflict = findRuntimeConflict(all, "dev");
      const conflictHere = splitByProject(conflict, this.#cwd, getCwd);
      const devHere = splitByProject(
        all.filter((p) => p.mode === "dev"),
        this.#cwd,
        getCwd,
      );

      // 1a. Conflit cross-mode de CE projet → REFUS fail-loud. On ne tue JAMAIS
      //     un prod/cluster automatiquement (il est intentionnel — bench, démo).
      const first = conflictHere.mine[0];
      if (first !== undefined) {
        const otherMode = first.mode === "cluster" ? "cluster" : "production";
        const pids = conflictHere.mine.map((p) => p.pid).join(", ");
        this.#log(
          `⛔ un runtime Nodefony ${otherMode} de CE projet tourne déjà (pid ${pids}) ` +
            `sur les ports ${this.#ports.join("/")} — le mode dev ne peut pas démarrer par-dessus`,
          "red",
        );
        this.#log("arrête-le d'abord : `nodefony stop`", "red");
        process.exit(SysExit.UNAVAILABLE);
      }
      // 1a-bis. Runtime d'un AUTRE projet : non touché. S'il tient NOS ports, on
      //     refuse en NOMMANT l'occupant (le dev sait immédiatement quoi faire :
      //     l'arrêter depuis SON dossier, ou changer les ports de cette app) —
      //     jamais d'attente muette ni de kill trans-projet.
      const others = [...conflictHere.foreign, ...devHere.foreign];
      if (others.length > 0) {
        const busy = await probePorts(this.#ports);
        const taken = busy.filter((p) => p.listening).map((p) => p.port);
        const who = others
          .map((p) => `pid ${p.pid} (${p.cwd ?? "dossier inconnu"})`)
          .join(", ");
        if (taken.length > 0) {
          // Un AUTRE projet tient nos ports. Ce n'était un refus que tant que le
          // port était une fatalité : l'enfant sait maintenant glisser sur le
          // premier port libre (`servers.portPolicy: "auto"`, défaut en dev) et
          // publie ce qu'il a pris. On informe donc, on ne barre plus la route.
          // (En `portPolicy: "strict"`, c'est l'enfant qui refusera — bruyamment,
          // au bind : le seul endroit qui SAIT vraiment.)
          for (const p of taken) this.#foreignHeldPorts.add(p);
          this.#log(
            `ports ${taken.join(", ")} occupés par un AUTRE projet Nodefony ` +
              `(${who}) — non touchés ; cette app prendra les premiers ports libres`,
            "yellow",
          );
          for (const line of formatForeignRuntimes(others)) {
            this.#write(`${line}\n`);
          }
          this.#log(
            "figer les ports de CETTE app : nodefony.config.ts servers.*.port · " +
              'échouer plutôt que glisser : servers.portPolicy = "strict"',
            "yellow",
          );
        } else {
          this.#log(
            `${others.length} runtime(s) Nodefony d'un autre projet détecté(s) (${who}) — non touchés`,
            "yellow",
          );
        }
      }

      // 1b. Résiduels DEV de CE projet (empilés OU orphelins) → nettoyage auto.
      const stale = devHere.mine;
      if (stale.length > 0) {
        this.#log(
          `${stale.length} process dev résiduel(s) de ce projet — nettoyage avant démarrage`,
          "yellow",
        );
        const survivors = await terminateDevProcesses(stale, {
          termWaitMs: 1500,
        });
        if (survivors.length > 0)
          this.#log(
            `⚠ ${survivors.length} process résiduel(s) survivent (pid ${survivors.join(", ")}) — ` +
              "lance `nodefony stop` si le démarrage échoue",
            "red",
          );
      }
    } catch {
      /* best-effort : le fallback pidfile + l'attente des ports prennent le relais */
    }

    // 2. Fallback pidfile (ps indisponible → liste vide ci-dessus).
    try {
      if (existsSync(this.#pidFile)) {
        const prev = Number.parseInt(
          readFileSync(this.#pidFile, "utf8").trim(),
          10,
        );
        if (Number.isInteger(prev) && prev > 0 && prev !== process.pid) {
          if (this.#isNodefonySupervisor(prev)) {
            this.#log(
              `superviseur précédent encore actif (pid ${prev}) — arrêt avant démarrage`,
              "yellow",
            );
            await this.#killSupervisor(prev);
          } else if (isPidAlive(prev)) {
            // Vivant, mais rien ne le rattache à Nodefony : on ÉPARGNE (même
            // doctrine que `scopeAllToNodefonyProjects`) et on le dit, sinon le
            // superviseur d'à côté continue de rebuilder sans que personne
            // comprenne pourquoi la machine chauffe.
            this.#log(
              `pid ${prev} du pidfile encore vivant mais non confirmé Nodefony — épargné ; ` +
                "s'il s'agit d'un superviseur résiduel : `nodefony stop`",
              "yellow",
            );
          }
        }
      }
    } catch {
      /* pidfile illisible / périmé → on l'écrase */
    }
    try {
      mkdirSync(path.dirname(this.#pidFile), { recursive: true });
      writeFileSync(this.#pidFile, String(process.pid), "utf8");
    } catch {
      /* best-effort : pas de verrou possible, on démarre quand même */
    }
  }

  /**
   * `true` si `pid` est vivant ET qu'on a la PREUVE qu'il s'agit d'un superviseur
   * Nodefony — sinon on n'y touche pas.
   *
   * Ce prédicat autorise un `kill`, il doit donc se taire quand il ne sait pas. Il
   * répondait `true` sur toute absence d'observation (Windows, `ps` introuvable),
   * c'est-à-dire qu'il tuait un PID **recyclé** par un process tiers dès que le
   * moyen de regarder manquait — alors que `scopeAllToNodefonyProjects` épargne, à
   * dix fichiers d'ici, tout process dont l'appartenance n'est pas prouvée. Deux
   * doctrines opposées pour la même question ; celle qui épargne l'emporte.
   *
   * Trois faits concordants sont exigés, et le troisième existe partout
   * ({@link identifyProcess}) :
   *
   * 1. le pidfile qui nomme ce PID vit dans **ce** projet (acquis par construction) ;
   * 2. le process est vivant ;
   * 3. l'observation le rattache à Nodefony — la ligne de commande porte le titre
   *    (POSIX), ou l'image est un runtime Node (Windows, où `tasklist` ne donne pas
   *    mieux : plus faible seule, décisive corroborée par (1)).
   *
   * Sans observation possible, le superviseur résiduel survit — c'est le prix, et il
   * est ANNONCÉ par l'appelant, avec la commande qui le règle.
   */
  #isNodefonySupervisor(pid: number): boolean {
    try {
      process.kill(pid, 0); // throw si le process n'existe plus
    } catch {
      return false;
    }
    const { observed, command } = identifyProcess(pid);
    if (!observed || command === null) return false; // rien vu → on ne tue pas
    const c = command.toLowerCase();
    return (
      c.includes("nodefony") ||
      (process.platform === "win32" && c.startsWith("node"))
    );
  }

  /**
   * Tue le superviseur précédent et **son arbre** (enfant serveur + Vite) : SIGTERM
   * (arrêt propre là où il existe), puis SIGKILL si toujours vivant après 1,5 s.
   */
  async #killSupervisor(pid: number): Promise<void> {
    // Un seul « tuer un arbre de process dev » dans le dépôt : `signalProcessGroup`
    // (groupe POSIX / `taskkill /T` Windows). La copie locale qui vivait ici ne
    // connaissait que les groupes POSIX — sous Windows elle laissait tout l'arbre.
    signalProcessGroup(pid, "SIGTERM");
    const deadline = Date.now() + 1500;
    while (Date.now() < deadline) {
      await delay(100);
      try {
        process.kill(pid, 0);
      } catch {
        return; // mort proprement
      }
    }
    signalProcessGroup(pid, "SIGKILL");
    await delay(200);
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

  /**
   * L'environnement d'un lancement de l'invite — commande du CLI ou ligne du
   * shell : celui du superviseur, plus le verdict de terminal relayé (largeur
   * de l'onglet, couleurs) que reçoit aussi le serveur.
   *
   * @param columns - la largeur de l'onglet.
   */
  #promptEnv(columns: number): IPromptLaunch["env"] {
    return {
      ...process.env,
      ...relayedTerminalEnv(
        process.env,
        { columns, rows: process.stdout.rows },
        process.stdout.getColorDepth(),
      ),
    };
  }

  /**
   * Le lanceur des lignes `!` (#538) : la ligne au shell de l'utilisateur
   * (`promptLaunch.ts#promptShell`), dans le projet, le terminal relayé.
   *
   * Au contraire d'une commande du CLI, une ligne du shell ne diffère PAS le
   * rechargement (`#launches`) : la commande lit le `dist` qu'un rechargement
   * réécrit, la ligne non — et une ligne longue (`!tail -f`) gèlerait sinon
   * tout rechargement jusqu'à sa fin.
   */
  /**
   * Le lanceur des lignes `/term` (#538) : la ligne au shell de l'utilisateur,
   * terminal PRÊTÉ (`promptLaunch.ts#launchInTerminal`) — environnement du
   * superviseur tel quel, le programme parle au vrai terminal. Comme une ligne
   * `!`, il ne diffère pas le rechargement.
   *
   * `SIGQUIT` (Ctrl+\) est absorbé le temps du programme : le groupe de
   * premier plan le livre aussi au superviseur, que l'action par défaut
   * tuerait. Sous Windows, il n'existe pas.
   */
  #terminalLauncher(): PromptTerminalLauncher {
    const shell = promptShell(process.platform, process.env);
    return async (line, io, signal) => {
      const absorb = (): void => {};
      const quits = process.platform !== "win32";
      if (quits) process.on("SIGQUIT", absorb);
      try {
        return await launchInTerminal(
          { line, cwd: this.#cwd, env: process.env, shell },
          io,
          signal,
        );
      } finally {
        if (quits) process.removeListener("SIGQUIT", absorb);
      }
    };
  }

  #shellLauncher(): PromptShellLauncher {
    const shell = promptShell(process.platform, process.env);
    return (line, io, signal) =>
      launchPromptCommand(
        {
          file: line,
          args: [],
          cwd: this.#cwd,
          env: this.#promptEnv(io.columns),
          shell,
        },
        io,
        signal,
      );
  }

  /**
   * Le lanceur des commandes de l'invite (#538, lot 2a) : le MÊME bin que
   * celui par lequel on est entré — le lanceur a déjà tranché entre CLI
   * global et CLI local —, les mêmes drapeaux `node` que le serveur, et le
   * verdict de terminal relayé (largeur, couleurs) que le serveur reçoit.
   * Sans bin connu : aucun lanceur, l'invite donne la ligne à taper. Le
   * serveur vivant est interrogé d'abord (`liveRoute.ts`) : ce sous-processus
   * n'est que le repli.
   */
  #promptLauncher(): PromptCommandLauncher | undefined {
    const bin = process.argv[1];
    if (bin === undefined) return undefined;
    return this.#live.launcher(async (argv, io, signal) => {
      const name = argv[0] ?? "";
      this.#launches.push(name);
      try {
        return await launchPromptCommand(
          {
            file: process.execPath,
            args: [...childExecArgv(process.execArgv), bin, ...argv],
            cwd: this.#cwd,
            env: this.#promptEnv(io.columns),
          },
          io,
          signal,
        );
      } finally {
        this.#launches.splice(this.#launches.indexOf(name), 1);
      }
    });
  }

  /** (Re)lance le serveur enfant — même commande + flag enfant, en leader de groupe. */
  #spawnChild(reload = false): void {
    this.#childSpawnedAt = Date.now();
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
      [...childExecArgv(process.execArgv), ...process.argv.slice(1)],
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
          [DEV_BUILD_ISSUE_ENV]: this.#bootBuildIssues?.verdict,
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
    const peer = this.#live.connect(child, (context, err) =>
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
      this.#live.crashed();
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
   * 100 % OBSERVATION EXTERNE (sonde TCP loopback, cf {@link #isPortFree}) — aucun
   * IPC avec l'enfant (choix d'architecture). La sonde s'efface dès qu'un restart
   * remplace l'enfant ({@link #child} change) ou que le superviseur s'arrête.
   */
  async #reportReady(child: ChildProcess): Promise<void> {
    const t0 = Date.now();
    const deadline = t0 + READY_TIMEOUT_MS;
    for (;;) {
      if (this.#child !== child || this.#stopping) return; // restart/stop → abandon
      if (await this.#anyPortListening()) {
        // Ports à l'écoute ≠ boot SAIN : un module peut être tombé en fail-soft
        // (cascade silencieuse « vert mais cassé »). On interroge `livez` (HTTP
        // loopback, observation externe) pour le dire HAUT (fail-loud DX). MAIS les
        // ports TCP acceptent avant la fin du boot → on attend le verdict STABLE
        // (`booted:true`, `#probeDegraded` renvoie null tant qu'il est en cours) par
        // re-sonde brève, pour ne pas crier « dégradé » sur la race port-up/boot.
        const degraded = await waitBootVerdict(
          this.#ports[0],
          DEGRADED_SETTLE_MS,
          { aborted: () => this.#child !== child || this.#stopping },
        );
        // Où ce serveur-ci sert, lu de ce qu'il a PUBLIÉ — jamais des ports que
        // le superviseur surveille, qui ne sont qu'une convention : quand l'un
        // d'eux est déjà pris, l'écoute a glissé et c'est le voisin qui répond là.
        const served = readyAnnouncement(
          readRuntimeState(this.#cwd),
          this.#ports,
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
        this.#replayBuildIssues();
        this.#refreshSymbols();
        return;
      }
      if (Date.now() >= deadline) {
        if (this.#child === child && !this.#isStopping()) {
          this.#log(
            `⚠ serveur toujours pas à l'écoute après ${Math.round(READY_TIMEOUT_MS / 1000)}s ` +
              `(ports ${this.#ports.join(", ")}) — boot bloqué ? voir les logs ci-dessus`,
            "yellow",
          );
          this.#replayBuildIssues();
          this.#refreshSymbols();
        }
        return;
      }
      await delay(READY_POLL_MS);
    }
  }

  /**
   * `true` si AU MOINS UN port surveillé accepte une connexion. « Au moins un »
   * et pas « tous » : la liste est une CONVENTION du superviseur (5151/5152),
   * pas la topologie réelle — une app `https: false` n'ouvre JAMAIS 5152 et un
   * « tous » criait « boot bloqué ? » à 30 s sur un serveur qui répondait très
   * bien (même règle que la readiness de `launchDetached`, vécu 2×).
   */
  async #anyPortListening(): Promise<boolean> {
    // 1. La vérité, quand elle existe : l'enfant a PUBLIÉ ses ports (state file).
    //    On vérifie que c'est bien LUI (pid) — un state file d'un autre run ne
    //    doit jamais signer notre readiness.
    const state = readRuntimeState(this.#cwd);
    if (state && this.#child && state.pid === this.#child.pid) {
      this.#observePorts();
      const states = await Promise.all(
        state.ports.map((p) => this.#isPortFree(p)),
      );
      return states.some((free) => !free);
    }
    // 2. Un AUTRE projet tient les ports par défaut : sonder « un port écoute »
    //    répondrait OUI… en voyant SON serveur. Faux READY (l'enfant, lui, n'est
    //    peut-être même pas booté). Tant que notre enfant n'a rien publié, on
    //    considère qu'il n'est pas prêt — jamais on ne s'attribue le voisin.
    if (this.#foreignHeldPorts.size > 0) return false;
    // 3. Aucun conflit connu : sonde classique (couvre un enfant qui ne publie
    //    pas — app console, dist antérieur au state file). Les ports qu'un tiers
    //    tenait DÉJÀ au lancement en sont retirés : ils répondraient OUI sans
    //    rien devoir à notre enfant, et le démarrage s'annoncerait fini avant
    //    d'avoir commencé — sur l'adresse de quelqu'un d'autre, qui plus est.
    // UNE lecture : le getter relit le state file à chaque appel.
    const ports = this.#ports;
    if (ports.length === 0) return true;
    const mine = ports.filter((p) => !this.#preHeldPorts.has(p));
    if (mine.length === 0) return false;
    const states = await Promise.all(mine.map((p) => this.#isPortFree(p)));
    return states.some((free) => !free);
  }

  /**
   * Sortie **non sollicitée** de l'enfant. Crash rapide (< {@link FAST_CRASH_MS})
   * → probable port pas encore libre : retry borné après attente des ports. Crash
   * tardif ou exit propre → on attend une sauvegarde (workflow nodemon).
   */
  #onChildCrash(code: number | null, signal: NodeJS.Signals | null): void {
    const uptime = Date.now() - this.#childSpawnedAt;
    const killed = signal === "SIGTERM" || signal === "SIGKILL";
    // Boot raté SÉMANTIQUE (canal = code de sortie, pas d'IPC) : le Kernel enfant
    // s'est arrêté « sans jamais démarrer » — soit aucun serveur en écoute
    // (EX_UNAVAILABLE, garde-fou 0-serveur), soit config invalide (EX_CONFIG).
    // Ce n'est NI un crash runtime à retry, NI un arrêt propre : message honnête
    // + on attend une correction (le watch relancera à la prochaine sauvegarde).
    // Le « pourquoi » détaillé a déjà été imprimé par l'enfant (stdout hérité).
    if (!killed && (code === SysExit.UNAVAILABLE || code === SysExit.CONFIG)) {
      const why =
        code === SysExit.CONFIG
          ? "configuration invalide"
          : "aucun serveur démarré";
      this.#log(
        `le serveur ne démarre pas (${why}, code ${code}) — ` +
          `corrige puis sauvegarde (voir le diagnostic ci-dessus)`,
        "red",
      );
      this.#spawnRetries = 0;
      return;
    }
    if (killed || !code) {
      // Signal EXTERNE (on est dans le chemin « non sollicité » : ce superviseur
      // n'a rien demandé) — un autre process a tué le serveur, typiquement un
      // kill de port d'un AUTRE lancement dev (vécu : app imbriquée tmp/<app>
      // SIGKILLée par le start.sh du repo). Le dire, sinon le message est une
      // énigme (« SIGKILL ?? ») et ce superviseur relancera au prochain save →
      // guerre de ports silencieuse.
      if (killed) {
        this.#log(
          `serveur tué par un signal EXTERNE (${signal}) — un autre process a ` +
            `pris les ports (autre lancement dev, kill de port ?). Sauvegarde un ` +
            `fichier pour relancer ICI, ou arrête ce superviseur (Ctrl+C) si ` +
            `l'autre runtime est légitime`,
          "yellow",
        );
      } else {
        this.#log(
          `serveur arrêté (code ${code}) — en attente d'un changement`,
          "yellow",
        );
      }
      this.#spawnRetries = 0;
      return;
    }
    if (uptime > FAST_CRASH_MS) {
      this.#log(
        `serveur arrêté (code ${code}) — en attente d'un changement`,
        "red",
      );
      this.#spawnRetries = 0;
      return;
    }
    if (this.#spawnRetries >= MAX_SPAWN_RETRIES) {
      this.#log(
        `crash rapide ×${this.#spawnRetries} — abandon ; corrige puis sauvegarde`,
        "red",
      );
      this.#spawnRetries = 0;
      return;
    }
    this.#spawnRetries += 1;
    this.#log(
      `crash rapide (${uptime}ms) — retry ${this.#spawnRetries}/${MAX_SPAWN_RETRIES}`,
      "yellow",
    );
    void this.#respawnAfterPorts();
  }

  /** Attend les ports libres puis relance (sauf arrêt en cours). */
  async #respawnAfterPorts(): Promise<void> {
    await delay(RETRY_DELAY_MS);
    if (this.#stopping) return;
    await this.#waitPortsFree();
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
    const ok = await this.#build(files);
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
   * Une commande lancée depuis l'invite tourne encore : le cycle attend sa fin
   * (cf {@link DevSupervisor.#launches}). On DIT pourquoi, une fois, et quand
   * le report se lève — comme pour une suspension.
   */
  #isDeferred(): boolean {
    if (this.#launches.length > 0) {
      if (this.#deferredBy === null) {
        this.#deferredBy = [...new Set(this.#launches)]
          .map((n) => `nodefony ${n}`)
          .join(", ");
        this.#log(
          `⏸ ${this.#deferredBy} lancée depuis l'invite — rechargement différé (/restart le force)`,
          "yellow",
        );
      }
      return true;
    }
    if (this.#deferredBy !== null) {
      this.#log(`▶ ${this.#deferredBy} terminée — rechargement`, "green");
      this.#deferredBy = null;
    }
    return false;
  }

  /**
   * Le verbe `restart` de l'invite : relance le serveur — et force le
   * rechargement que diffère un lancement en cours (`#isDeferred`),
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
      if (restarted) this.#deferredBy = null;
    } finally {
      // Refusé ou en échec : la barre ne reste pas sur « redémarrage ».
      if (!restarted && before !== null) this.#terminal?.setPhase(before);
    }
    return restarted;
  }

  /** Étape « remplacement » du cycle : tue le groupe de l'enfant, attend les ports, relance. */
  async #swapChild(): Promise<void> {
    this.#terminal?.setActivity("arrêt du serveur");
    await this.#killChild();
    this.#terminal?.setActivity("libération des ports");
    await this.#waitPortsFree();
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
      if (await this.#anyPortListening()) return;
      await delay(READY_POLL_MS);
    }
  }

  /**
   * Rebuild **ciblé** : ne reconstruit que les workspaces touchés (turbo
   * `--filter=pkg...` = le paquet ET ses DÉPENDANCES, jamais ses dépendants —
   * ceux-ci laissent `@nodefony/*` hors de leur bundle et lisent le nouveau
   * `dist/` au redémarrage) et l'app racine (`rolldown -c`) si un fichier
   * racine a changé. Évite de rebuilder les 17 workspaces pour un seul
   * fichier (le `npm run build` complet coûtait > 80 s).
   */
  async #build(dirty: readonly string[]): Promise<boolean> {
    const steps: Array<[label: string, bin: string, args: readonly string[]]> =
      [];
    // Standalone : jamais turbo (pas d'orchestrateur). Un module local
    // (`modules/<x>`) est un workspace que l'app charge par son `dist/` et
    // laisse HORS de son bundle : il se bâtit avec SA config, dans SON dossier
    // — rebâtir l'app seule relançait le serveur sur l'ancien module.
    const moduleSteps: Array<
      [label: string, cwd: string, bin: string, args: readonly string[]]
    > = [];
    if (this.#standalone) {
      const plan = planStandaloneRebuild(dirty);
      for (const dir of plan.modules) {
        moduleSteps.push([
          `rebuild ${dir} (rolldown)`,
          dir,
          "rolldown",
          APP_DEV_BUILD_ARGS,
        ]);
      }
      if (plan.app) {
        steps.push(["rebuild app (rolldown)", "rolldown", APP_DEV_BUILD_ARGS]);
      }
    } else {
      const touched = new Map<string, IWorkspaceInfo>();
      let rootTouched = false;
      for (const f of dirty) {
        const workspace = this.#resolvePackage(f);
        if (workspace === null) rootTouched = true;
        else touched.set(workspace.name, workspace);
      }
      // 1. Workspaces hors gabarit standard : turbo (avec leurs dépendances).
      //    Cache turbo → no-op si inchangé.
      const viaTurbo = [...touched.values()].filter(
        (w) => directBuildPlan(w.buildScript) === null,
      );
      if (viaTurbo.length > 0) {
        steps.push([
          `rebuild ${viaTurbo.map((w) => w.name).join(", ")}`,
          "turbo",
          [
            "run",
            "build",
            ...viaTurbo.flatMap((w) => ["--filter", `${w.name}...`]),
          ],
        ]);
      }
      // 2. Workspaces au gabarit standard : leur script, étape par étape, sans
      //    turbo ni lanceur — rolldown PUIS tsgo, dans leur dossier, aux mêmes
      //    arguments. Même sortie, même verdict : une erreur de types garde
      //    l'ancien serveur, comme sous turbo. Ils laissent `@nodefony/*` hors
      //    de leur bundle : l'ordre entre eux est indifférent.
      for (const w of touched.values()) {
        const plan = directBuildPlan(w.buildScript);
        if (plan === null) continue;
        moduleSteps.push([
          `rebuild ${w.name} (rolldown)`,
          w.dir,
          "rolldown",
          PACKAGE_DEV_BUILD_ARGS,
        ]);
        if (plan.declarations) {
          moduleSteps.push([
            `rebuild ${w.name} (types)`,
            w.dir,
            "tsgo",
            PACKAGE_DECLARATIONS_ARGS,
          ]);
        }
      }
      // 3. App racine (l'app dépend des workspaces → après eux).
      if (rootTouched || touched.size === 0) {
        steps.push([
          "rebuild app racine (rolldown)",
          "rolldown",
          APP_DEV_BUILD_ARGS,
        ]);
      }
    }
    // Sortie CAPTURÉE, comme au premier démarrage : un spinner pendant le
    // build, sa sortie seulement s'il échoue. Héritée, elle déversait des
    // centaines de lignes turbo/rolldown à chaque sauvegarde, par-dessus la
    // ligne « ↻ rechargé » qui est tout ce que le développeur veut lire.
    // Les modules d'abord : l'application les importe.
    const all: Array<
      [label: string, bin: string, args: readonly string[], cwd?: string]
    > = [
      ...moduleSteps.map(
        ([label, dir, bin, args]): [
          string,
          string,
          readonly string[],
          string,
        ] => [
          label,
          bin,
          args,
          // `resolve`, pas `join` : un workspace du dépôt arrive en ABSOLU.
          path.resolve(this.#cwd, dir),
        ],
      ),
      ...steps,
    ];
    for (const [label, bin, args, cwd] of all) {
      this.#startSpin(label);
      const result = await this.#runBin(bin, args, undefined, cwd);
      if (this.#isStopping()) return false;
      if (!result.ok) {
        this.#stopSpin(`${ANSI.red}✗${ANSI.reset}`, `${label} en échec`, "red");
        this.#dumpBuild(result.output);
        return false;
      }
      this.#clearSpin();
    }
    return true;
  }

  /**
   * Remonte de `file` jusqu'au `package.json` le plus proche et renvoie son
   * workspace (nom, dossier, script `build`), ou `null` si c'est le
   * `package.json` racine (= app, buildée par `rolldown -c`). Résultat caché
   * par dossier.
   */
  #resolvePackage(file: string): IWorkspaceInfo | null {
    const root = path.resolve(this.#cwd);
    let dir = path.dirname(path.resolve(this.#cwd, file));
    // Dossiers traversés sans `package.json` : ils reçoivent le même verdict,
    // sinon chaque fichier d'un dossier profond refait un `stat` par niveau.
    let crossed: string[] | null = null;
    let workspace: IWorkspaceInfo | null = null;
    for (;;) {
      const cached = this.#pkgCache.get(dir);
      if (cached !== undefined) {
        workspace = cached;
        break;
      }
      const pj = path.join(dir, "package.json");
      if (existsSync(pj)) {
        workspace = dir === root ? null : readWorkspaceInfo(pj, dir);
        this.#pkgCache.set(dir, workspace);
        break;
      }
      if (dir === root) break;
      const parent = path.dirname(dir);
      if (parent === dir) break;
      (crossed ??= []).push(dir);
      dir = parent;
    }
    if (crossed !== null)
      for (const d of crossed) this.#pkgCache.set(d, workspace);
    return workspace;
  }

  /**
   * Envoie un signal à l'**arbre** de l'enfant — Vite et tout descendant compris —
   * via l'unique implémentation du dépôt ({@link signalProcessGroup}).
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
    const outcome = signalProcessGroup(c.pid, signal);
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

  /**
   * Tue l'arbre du build en cours (SIGTERM, SIGKILL après 2 s) et attend sa
   * fin : laissé vivant, turbo/rolldown écrirait `dist/` pendant que le
   * développeur relance.
   */
  async #killBuild(): Promise<void> {
    const b = this.#buildChild;
    if (b === null) return;
    // Pas de raccourci sur la sortie du CHEF : l'enveloppe `npm exec` meurt
    // au SIGTERM en premier, turbo et rolldown quelques millisecondes après —
    // c'est la mort de tout le GROUPE qu'on attend (axiome 7), sinon l'arrêt
    // rend la main pendant qu'ils écrivent encore `dist/`.
    this.#signalGroup(b, "SIGTERM");
    if (typeof b.pid !== "number") return;
    if (await waitGroupDead(b.pid, 2000)) return;
    this.#signalGroup(b, "SIGKILL");
    await waitGroupDead(b.pid, 1000);
  }

  /**
   * `true` si rien n'écoute sur `port` en loopback — le contraire de
   * {@link isPortListening}, dont il hérite la garde « boucle bloquée ».
   */
  async #isPortFree(port: number): Promise<boolean> {
    return !(await isPortListening(port));
  }

  /** Attend que tous les ports surveillés soient libres (ou expire). */
  async #waitPortsFree(timeoutMs = PORTS_FREE_TIMEOUT_MS): Promise<void> {
    // Les ports tenus par un AUTRE projet ne se libéreront pas — les attendre,
    // c'est brûler le timeout entier à chaque démarrage dès qu'une seconde app
    // tourne. On n'attend que ce qui NOUS revient : l'enfant glissera sur le reste.
    // Nouveau relevé : un port libéré depuis la dernière attente redevient NÔTRE.
    this.#preHeldPorts.clear();
    const mine = this.#ports.filter((p) => !this.#foreignHeldPorts.has(p));
    if (mine.length === 0) return;
    const busy: number[] = [];
    for (const s of await waitPortsFree(mine, timeoutMs)) {
      if (s.listening) busy.push(s.port);
    }
    if (busy.length === 0) return;
    // Ce qui écoute ici n'est PAS notre enfant : il n'est pas encore lancé.
    for (const p of busy) this.#preHeldPorts.add(p);
    this.#log(
      `ports encore occupés après ${timeoutMs}ms : ${busy.join(", ")} — relance quand même`,
      "yellow",
    );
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
    await this.#killBuild();
    // Le serveur et les services portés s'arrêtent ensemble : ce sont des
    // arbres distincts, et chacun attend la mort effective du sien.
    await Promise.all([
      this.#killChild(),
      heldStopped,
      // La dernière saisie de l'invite est écrite avant de quitter.
      this.#terminal?.flushPrompt(),
    ]);
    this.#terminal?.close();
    this.#releaseLock();
    process.exit(0);
  }

  /** Supprime le pidfile s'il nous appartient encore (idempotent, best-effort). */
  #releaseLock(): void {
    try {
      if (
        existsSync(this.#pidFile) &&
        readFileSync(this.#pidFile, "utf8").trim() === String(process.pid)
      ) {
        rmSync(this.#pidFile, { force: true });
      }
    } catch {
      /* best-effort */
    }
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
    if (this.#buildChild !== null) {
      this.#signalGroup(this.#buildChild, "SIGKILL");
    }
    this.#held?.killAll();
    this.#terminal?.close();
    this.#releaseLock();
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
    this.#supervising = true;
    installShutdownSignals({
      graceful: () => void this.#shutdown(),
      force: () => this.#forceShutdown(),
      // Terminal prêté (`/term`) : le Ctrl+C est pour le programme. `SIGTERM`
      // (`nodefony stop`) et `SIGHUP` (terminal fermé) arrêtent toujours.
      absorb: (signal) => signal === "SIGINT" && this.#terminal?.lent === true,
    });
    process.once("exit", () => this.#releaseLock());
  }
}

export default DevSupervisor;
