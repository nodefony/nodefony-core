import { logColor } from "../syslog/logColor";
import cluster, { type Worker } from "node:cluster";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { inspect } from "node:util";
import type { SendHandle } from "node:child_process";
import Container, { Scope } from "../Container";
import FileClass from "../FileClass";
import { Nodefony } from "../Nodefony";
import {
  DEFAULT_ENGINE_ENVIRONMENT,
  engineModeOf,
} from "../runtime/engineEnvironment";
import Service, { DefaultOptionsService } from "../Service";
import type { EventListener } from "../types/IService";
import { extend, isSubclassOf } from "../Tools";
import Command, { CommandArgs } from "../command/Command";
import { Severity } from "../syslog/Pdu";
import type Pdu from "../syslog/Pdu";
import {
  getActiveLogDriver,
  type ILogConfigLike,
} from "../syslog/drivers/logDriverRegistry";
import {
  isInKubernetes,
  shouldWarnPerPodView,
} from "../service/cluster/podEnvironment";
import { DebugType, EnvironmentType } from "../types/globals";
import CliKernel from "./CliKernel";
import type { PackageManagerName } from "../Cli";
import Module from "./Module";
import { BOOT_CONFIG_ERROR_LABEL } from "./bootErrorLabels";
import { alignRootWithLoader } from "./pathForm";
import { resolveModuleEntry, toImportSpecifier } from "./resolveModuleEntry";
import {
  devModulesLoaded,
  gateLightRun,
  gateModuleManifest,
  lightRunRefusal,
  parseRunManifest,
  type IModuleEntry,
} from "./moduleGating";
import {
  writeLastBoot,
  type ILastBoot,
  type LastBootProfile,
} from "./checks/lastBoot";
//import Fetch from "../service/fetchService";
// Contrat défini PAR le cœur (lecteur) et étendu par `IHttpKernel` : le cœur ne
// nomme aucun type de `@nodefony/http`, qui dépend de lui.
import type { IServerKernel, IStartedServer } from "../types/IServerKernel";
import Injector from "./injector/injector";
import type { IKernel } from "../types/IKernel";
import type { IModuleManifest } from "../types/IModuleManifest";
import {
  isConfigDescriptor,
  readAppEnvOverrideReport,
} from "../config/defineConfig";
import { defaultAppConfig } from "../config/defaults";
import { setRunServesTraffic } from "../config/defineEnv";
import { applyEnvShortcuts, envShortcutsBehind } from "../config/envShortcuts";
import {
  envModuleSegment,
  isAddressableModuleSegment,
  parseNfEnvOverrides,
  applyResolvedPath,
  readResolvedPath,
  pathLooksSecret,
  closestMatch,
  resolveFailureHint,
} from "../config/envOverride";
import type { ConfigContext, LogConfig } from "../config/types";
import type { IInfra, IStoreResolution } from "../config/infra";
import { KernelNetwork } from "./kernelNetwork";
import type {
  NetworkInterface,
  FamilyType,
  FilterInterface,
} from "./kernelNetwork";
import { KernelStores } from "./kernelStores";
import type { IRunProfile } from "./runProfile";
import {
  CONSOLE_RUN_PROFILE,
  runIsLongLived,
  runWillServeTraffic,
  undeclaredDaemonError,
} from "./runProfile";
import { findSetReservedKeys } from "../config/configProvenance";
import nodefonyError from "../Error";
import { SysExit } from "../cli/sysexits";
import { createAppCommand } from "../cli/installCommand";
import type { IGuardedEmitResult, IGuardedListenerInfo } from "../Event";
import { isTerminal } from "../runtime/isTerminal";
import { redactUrlCredentials } from "../runtime/redact";
import { withTimeout, TimeoutError } from "../runtime/withTimeout";
import { isCommandAction, readListenerTags } from "./lifecycleTags";
import { BootConfigurationError } from "./BootConfigurationError";
import { freezeConfigTree, type IModuleConfigEntry } from "./moduleConfig";
import {
  findStoreOrderFault,
  parseStoreManifest,
  readModulePackage,
  storeOrderFaultMessage,
} from "./storeManifest";

/** Une entrée du manifeste et son `package.json`, lu une fois avant l'import. */
interface IManifestPackage {
  entry: IModuleEntry;
  /** Le `package.json` analysé, `null` si introuvable (le chargement le dira). */
  pkg: unknown;
}
import {
  isPackageDuplicated,
  listPackageInstances,
  packageDualityReport,
} from "../runtime/packageInstances";
import {
  diagnoseEmptyManifest,
  diagnoseMissingImport,
  isForeignDescriptor,
  foreignPackageWarning,
  type AppConfigOrigin,
} from "./bootConfigDiagnosis";
import type {
  IBootReport,
  IBootFailure,
  IBootServerInfo,
  IBootModuleGated,
  IBootNotice,
  IBootLinkDeclaration,
} from "./bootReport";
import { collectBootNotices, resolveBootLinks } from "./bootReport";
import type { StartupOutputMode } from "../service/dev/outputMode";
import { liveCommandExecutor } from "./liveCommand";
import { ReadinessRegistry } from "./readinessRegistry";
import type { IReadinessContributor } from "./readinessRegistry";
import { KernelReadinessPublisher } from "./kernelReadiness";
import { KernelLogSetup } from "./kernelLog";
import { SupervisorLink } from "./supervisorLink";
import type { IHeldServicesClient } from "./heldServicesClient";
import { KernelCluster, type ClusterType } from "./kernelCluster";

// Tag d'event — couleur gatée au boot (gratuit hors TTY ; logs DEBUG only).
const colorLogEvent = (): string => logColor.cyanBgBlue("EVENT KERNEL");

export interface TypeKernelOptions extends DefaultOptionsService {
  node_start?: NodefonyStartType;
  /** Domaine public du kernel ; `"selectAuto"` = première interface externe. */
  domain?: string;
  /** Gestionnaire de paquets des commandes d'installation. */
  packageManager?: PackageManagerName;
  /**
   * Manifeste déclaratif des modules de l'app (liste ordonnée, gatable par
   * `policy`/`when`/environnement). Lu et orchestré par le Kernel à
   * `onPreRegister`. Remplace l'usage du décorateur `@modules` côté app.
   * Cf `project_module_loading_architecture` (mémoire IA).
   */
  modules?: IModuleManifest;
  /**
   * Deadline GLOBALE du shutdown (ms) — cf `AppConfigInput.shutdownDeadline`
   * (config/types.ts). Au-delà, {@link Kernel.terminate} force la sortie code 1
   * même si un listener `onTerminate` pend. `0` = filet désactivé.
   */
  shutdownDeadline?: number;
  log?: {
    active?: boolean;
    /**
     * Répertoire des fichiers de log (relatif au cwd, défaut `"logs"`) — où sont
     * écrits le sink texte `nodefony-<pid>.log` (LB.W) ET le JSONL queryable
     * `nodefony-<pid>.jsonl` (LB.2/5). Source UNIQUE : le Kernel y écrit, et le
     * viewer de fichiers Studio (`/nodefony/syslog/api/files`) y lit → cohérent.
     * Remplace l'ancien pointage sur `tmpDir`. Un chemin absolu dans `file.path`/
     * `queryFile.path` reste prioritaire (override par fichier).
     */
    dir?: string;
    debug?: DebugType;
    /** Format de la ligne de fin de requête HTTP — même type que la config d’app. */
    requestFormat?: LogConfig["requestFormat"];
    /** Réglage fin du journal d’audit JSON — même type que la config d’app. */
    requestLogger?: LogConfig["requestLogger"];
    /** Coalescing des writes stdout par tick : "auto" (hors TTY) | true | false. */
    buffered?: boolean | "auto";
    /** Driver de sink (LB.W) : "stdout" (défaut) | "file" (fd async/worker) | "null" (bench). */
    driver?: "stdout" | "file" | "null";
    /** Forme des lignes du sink : "text" (défaut) | "json" (un enregistrement par ligne, pour un collecteur). */
    format?: "text" | "json";
    /** Options du driver "file" (chemin du log ; défaut logs/nodefony-<pid>.log ; sync=write direct). */
    file?: { path?: string; sync?: boolean };
    /**
     * Driver du **Log Backplane** (axe DESTINATION queryable, LB.0+) — où l'on
     * RELIT les logs : "memory" (défaut, ring buffer ; dev) | "file" (LB.2, JSONL
     * du worker courant) | "cluster-file" (LB.5, agrège les `nodefony-*.jsonl` de
     * TOUS les workers = vue cluster) | "elastic"/"loki" (LB.4, si enregistré).
     * Orthogonal à `driver` (sink write texte) et au bus temps réel `nodefony:syslog`.
     * En prod = figé ici/env (12-factor) ; le switch à la volée est une action de
     * contrôle dev-only.
     */
    queryDriver?: string;
    /**
     * Taille du **ring buffer** de logs en mémoire (nombre de Pdu conservés pour
     * la relecture par le driver `memory` + le snapshot Studio). Défaut **100**
     * (prod-safe) ; **2000 en développement** si non précisé → assez profond pour
     * tracer une requête complète (appel DB inclus) sans que le bruit de fond ne
     * l'évince. Borné en RAM : c'est une fenêtre glissante, pas une persistance.
     */
    maxStack?: number;
    /**
     * Options du driver de relecture `file` (LB.2) / `cluster-file` (LB.5) — actif
     * UNIQUEMENT si `queryDriver` vaut l'un des deux. `path` = fichier JSONL ÉCRIT
     * par ce worker (défaut `logs/nodefony-<pid>.jsonl`) ; `maxScanBytes` = plafond
     * d'octets relus depuis la FIN à chaque query (anti-OOM, défaut 8 MiB, appliqué
     * PAR fichier en mode cluster). Quand actif, un transport file `format:"json"`
     * est branché pour ÉCRIRE ce JSONL (cohérence write↔read). En `cluster-file`,
     * la lecture agrège le DOSSIER de `path` (tous les `nodefony-*.jsonl`).
     */
    queryFile?: { path?: string; maxScanBytes?: number };
    /**
     * Options du driver de relecture `loki` (LB.4) — actif UNIQUEMENT si
     * `queryDriver === "loki"`. `url` = base Loki (ex. `http://127.0.0.1:3100`).
     * Quand actif, un {@link LokiTransport} batché est branché pour POUSSER les logs
     * (`/loki/api/v1/push`) et le driver les RELIT en LogQL (write↔read cohérents).
     * `write: false` = relecture seule (un collecteur pousse, rien ne part d'ici).
     * Opt-in strict (jamais en dev « au cas où ») ; figé par config/env en prod.
     */
    loki?: NonNullable<ILogConfigLike["loki"]>;
    /**
     * Options du driver de relecture `opensearch` (LB.4) — actif UNIQUEMENT si
     * `queryDriver === "opensearch"`. `url` = base OpenSearch (ex. `http://127.0.0.1:9200`),
     * `index` (défaut `nodefony-logs`), `username`/`password` (auth basic prod). Write
     * via `/_bulk`, read via `/_search`. Opt-in strict ; figé par config/env en prod.
     */
    opensearch?: NonNullable<ILogConfigLike["opensearch"]>;
  };
}

interface MemoryStats {
  rss: number; // Resident Set Size
  heapTotal: number; // Total size of the heap
  heapUsed: number; // Heap actually used
  external: number; // Memory used by external C++ objects
}

interface Stats {
  memory: MemoryStats;
  // Ajoutez d'autres propriétés avec les types appropriés ici
}

const kernelDefaultOptions: TypeKernelOptions = {
  events: {
    nbListeners: 60,
    //captureRejections: true,
  },
};

// Deadline globale du shutdown (fallback si la config app n'est pas passée —
// tests unitaires, kernels embarqués). Le défaut nominal vit dans
// `config/defaults.ts` (`shutdownDeadline`), aligné sur cette valeur.
const DEFAULT_SHUTDOWN_DEADLINE = 15_000;
// Sentinelles du Promise.race de terminate() (identité stricte, jamais égales
// à une valeur de listener).
const SHUTDOWN_DEADLINE = Symbol("shutdown-deadline");

/** Phase d'arrêt en cours (ADR-0027) — nommée par la ligne de dépassement. */
type ShutdownPhase = "onDrain" | "onTerminate";

/**
 * Suivi d'un arrêt : la phase en cours et l'échec d'un écouteur. Forme fixe,
 * une instance par arrêt.
 */
class ShutdownRun {
  phase: ShutdownPhase = "onDrain";
  failed = false;
}
/**
 * Dérogation au gating `policy:"dev"` en production — posée à `1`, les modules de
 * développement sont chargés malgré le mode.
 *
 * Existe pour éprouver un runtime de production AVEC les briques de banc (une suite
 * d'intégration interroge des routes qu'un module `policy:"dev"` porte, et qui
 * n'existent donc pas là-bas : tout répond 404). Réservée aux bancs et au
 * diagnostic — chaque module chargé par dérogation est journalisé en WARNING, et
 * la variable n'a **aucun effet** hors production.
 */
export const FORCE_DEV_MODULES_ENV = "NF_WITH_DEV_MODULES";
/**
 * Durée de vie d'un runtime de production qui a dérogé au gating des modules dev.
 *
 * La variable seule ne protège de rien : elle s'oublie, dans une image, un manifeste
 * de déploiement, un fichier d'environnement recopié — et le jour où elle survit à
 * une mise en production, plus rien ne le dit. Un runtime en dérogation **s'arrête
 * donc tout seul** : l'oubli devient un incident immédiat et lisible plutôt qu'une
 * surface offerte pour des mois. Large devant toute suite de tests (les tâches
 * d'intégration continue du dépôt expirent à 20 minutes), dérisoire devant la durée
 * de vie d'un déploiement.
 */
export const FORCE_DEV_MODULES_TTL_MS = 30 * 60_000;
/**
 * Plafond DUR de cette durée de vie. Un banc de charge légitime dure plus qu'une
 * suite d'intégration, d'où le réglage ci-dessous — mais aucune valeur ne désarme
 * la minuterie : une protection qu'on peut annuler par la même variable que celle
 * qu'elle protège n'en est pas une.
 */
export const FORCE_DEV_MODULES_TTL_MAX_MS = 4 * 60 * 60_000;
/** Variable de réglage de la durée de vie, en MINUTES (bornée par le plafond dur). */
export const FORCE_DEV_MODULES_TTL_ENV = "NF_WITH_DEV_MODULES_TTL_MIN";

/**
 * Durée de vie effective d'un runtime en dérogation — fonction PURE.
 *
 * @param env - environnement à lire (injecté : la règle s'éprouve sans toucher au process).
 * @returns la durée en millisecondes, toujours comprise entre le défaut et le plafond.
 */
export function resolveDevModulesTtlMs(
  env: Record<string, string | undefined>,
): number {
  const raw = Number.parseInt(env[FORCE_DEV_MODULES_TTL_ENV] ?? "", 10);
  if (!Number.isFinite(raw) || raw <= 0) return FORCE_DEV_MODULES_TTL_MS;
  return Math.min(
    Math.max(raw * 60_000, FORCE_DEV_MODULES_TTL_MS),
    FORCE_DEV_MODULES_TTL_MAX_MS,
  );
}

type NodefonyStartType = "CONSOLE" | "NODEFONY" | "NODEFONY_CONSOLE";

// type EventsType = {
//   [key: string]: number;
// };

type EventsType = Record<string, number>;

// Clés LITTÉRALES : `Events.onBoot` est un `number`, jamais `undefined`. Le champ
// public `kernel.Events` reste lisible par nom dynamique (`EventsType`).
const Events = Object.freeze({
  onInit: 1 << 0,
  onPreStart: 1 << 1,
  onStart: 1 << 2,
  onPreRegister: 1 << 3,
  onRegister: 1 << 4,
  onPreBoot: 1 << 5,
  onBoot: 1 << 6,
  onReady: 1 << 7,
  onServersReady: 1 << 8,
  onPostReady: 1 << 9,
  // Insérée AVANT `onTerminate` : `lastReachedPhase` lit l'ordre des clés.
  onDrain: 1 << 11,
  onTerminate: 1 << 10,
});

export type KernelEventsType = keyof EventsType;

// Profil d'exécution d'un run : la déclaration vit dans `./runProfile` (module
// feuille, sans état du Kernel — `types/IKernel.ts` et consorts l'importent sans
// cycle). Ré-exporté ICI pour que la surface de `Kernel.ts` — ses `.d.ts`, le
// `export *` de `types/nodefony.d.ts`, les importeurs directs — reste identique.
export {
  CONSOLE_RUN_PROFILE,
  CONSOLE_DATA_RUN_PROFILE,
  CONSOLE_SCHEMA_RUN_PROFILE,
  runWorksOnSchema,
  storeConnectivity,
  runNeedsExternalServices,
  mayOpenConnections,
  runWillServeTraffic,
} from "./runProfile";
export type { IRunProfile, RunLifetime } from "./runProfile";

interface AppEnvironmentType {
  // `string & {}` : garde la complétion des modes moteur sans refuser un
  // environnement libre (le `| string` nu les absorbait).
  environment: EnvironmentType | (string & {});
}

// Interfaces réseau : types et filtres vivent dans `./kernelNetwork` (module
// feuille, composé par le Kernel). Ré-exportés ICI pour que la surface de
// `Kernel.ts` — ses `.d.ts`, les importeurs directs — reste identique.
export type {
  NetworkInterface,
  FamilyType,
  FilterInterface,
} from "./kernelNetwork";

/**
 * Interface-marqueur du **hook de cycle de vie async de boot** (pattern NestJS
 * `OnModuleInit`). Un service qui implémente `init` est initialisé une fois
 * au démarrage — par {@link Kernel.addKernelService} (service kernel) ou
 * {@link Module.addService} (service de module) — sous garde de boot
 * ({@link Kernel.guardInitialize} : timeout + politique de criticité).
 *
 * C'est LE hook standard : ne pas réinventer `boot()`/`connect()`/`onConnect()`.
 * Hook **optionnel** (pas de méthode no-op forcée sur {@link Service} : éviterait
 * une microtask par service sans init — règle perf). Distinct du hook de
 * création des controllers (`ControllerWithInitialize.initialize`, non gardé) :
 * les deux noms restent volontairement disjoints (`init` = boot une fois ;
 * `initialize` = création du contrôleur, par requête sous `@Scope("request")`)
 * — pas de collision sur un
 * Controller qui est aussi un Service.
 *
 * @remarks `owner` = le {@link Module} (service de module) ou le {@link Kernel}
 *   (service kernel) propriétaire. Retour `Promise<this>` — l'implémenteur renvoie
 *   son instance typée.
 */
export interface ServiceWithInit extends Service {
  init?(owner?: Module<unknown> | Kernel): Promise<this>;
}

export interface ServiceConstructor {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  new (...args: any[]): ServiceWithInit;
  _inject?: { [key: number]: string };
}

export interface ModuleConstructor {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  new (kernel: Kernel, ...args: any[]): Module;
}

type trunkType = "javascript" | "typescript" | null;

/**
 * Combien de messages CRITIC un bilan de démarrage retient.
 *
 * Trois : au-delà, ce sont presque toujours des conséquences du premier, et un
 * bilan qu'on ne lit pas ne vaut pas mieux qu'un bilan muet.
 */
const MAX_BOOT_CRITICALS = 3;

/** Longueur d'un message retenu — au-delà, la ligne déborde tout rendu. */
const MAX_BOOT_CRITICAL_LENGTH = 200;

/**
 * Orchestrateur central de Nodefony — gère le boot, les modules, le DI Container racine,
 * et expose les events lifecycle auxquels services/modules se branchent.
 *
 * Hérite de {@link Service} → bénéficie DI, EventEmitter, Syslog. Pollue le singleton
 * `Nodefony.#kernel` au constructor (`Nodefony.setKernel(this)`) — isoler les tests avec
 * un mock minimal.
 *
 * **Lifecycle phases** (chronologiques, jamais régressives) :
 * `started → preRegistered → registered → booted → ready → postReady`
 *
 * **Events bitmask** (`progress` = OR cumulatif) :
 * - `onInit=1`, `onPreStart=2`, `onStart=4`
 * - `onPreRegister=8`, `onRegister=16`
 * - `onPreBoot=32`, `onBoot=64`
 * - `onReady=128`, `onServersReady=256`, `onPostReady=512`
 * - `onTerminate=1024`
 *
 * **Chaîne async** (chaque maillon appelle le suivant si `!setCommandComplete`) :
 * `start() → preRegister() → boot() → onReady() → initServers()`
 *
 * @example
 * ```ts
 * import { CliKernel } from "nodefony";
 * const cli = new CliKernel("development");
 * await cli.start();   // → new Kernel(env, cli) → kernel.start() → boot complet
 * ```
 */
class Kernel extends Service implements IKernel {
  /** Options du kernel — le type précis du champ hérité de `Service`. */
  declare public options: TypeKernelOptions;
  Events: Readonly<EventsType> = Events;
  // Assigné dans le constructor (pas d'initializer) pour préserver la valeur figée de
  // `console` (ci-dessous) : `isConsole()` retourne `false` tant que `runProfile` est
  // indéfini, comme l'ancien `type` undefined au moment de l'init des fields.
  runProfile!: IRunProfile;
  version: string = "1.0.0";
  started: boolean = false;
  booted: boolean = false;
  ready: boolean = false;
  postReady: boolean = false;
  /**
   * Composants qui RETIENNENT la mise en service (cf `readinessRegistry.ts`).
   *
   * `null` tant que personne ne s'inscrit — et de nouveau `null` quand le
   * dernier contributeur se retire : la sonde `/readyz` est sur le chemin le
   * plus chaud du framework, elle ne doit rien payer pour un mécanisme dont
   * aucune application ne se sert. Lire {@link Kernel.readinessBlocked}.
   */
  private readiness: ReadinessRegistry | null = null;

  /**
   * Services qui ont renoncé à ouvrir leurs connexions au boot, faute de
   * `externalServices` déclaré (posé par {@link mayOpenConnections}). `null` tant
   * qu'aucun n'a renoncé — lazy. Lu par {@link finishOrPark} avant de parquer un démon.
   */
  declinedConnections: string[] | null = null;
  /**
   * Publication sur disque et journal de bascule de la mise en service
   * ({@link KernelReadinessPublisher}) — famille READY, par composition.
   * Allouée au premier {@link Kernel.setReadiness}, JAMAIS libérée ensuite : elle
   * porte la signature du dernier état publié, qui doit survivre au
   * `readiness = null` de {@link Kernel.clearReadiness}.
   */
  private readinessPublisher: KernelReadinessPublisher | null = null;
  /**
   * Lien avec le superviseur de développement et le terminal
   * ({@link SupervisorLink}) — famille « terminal & superviseur », par
   * composition. Alloué au constructeur dans TOUS les modes (objet inerte sans
   * superviseur) : c'est la SEULE porte typée `DevChannelMessage` côté noyau,
   * lue par `BootReporter` et `DevCommand`. Interne au framework, hors de la
   * surface publiée : la couture doit pouvoir évoluer avec l'invite et
   * l'assistant du terminal — la rendre publique plus tard sera additif.
   *
   * @internal
   */
  readonly supervisorLink: SupervisorLink = new SupervisorLink(this);
  /** Supprime les bannières serveurs sous l'écran de boot animé — détenu par {@link SupervisorLink}, lu et écrit ici comme un champ. */
  get suppressBootBanners(): boolean {
    return this.supervisorLink.suppressBootBanners;
  }
  set suppressBootBanners(value: boolean) {
    this.supervisorLink.suppressBootBanners = value;
  }
  trunk: trunkType = null;
  // Entrée app résolue par resolveAppEntry() — undefined = pas encore résolue.
  private _appEntry: string | null | undefined = undefined;
  /**
   * Nom du paquet de l'application, lu par {@link resolveAppEntry} dans la même
   * lecture de `package.json` — connu dès `loadApp`, avant que le module app ne
   * charge le sien (`onPreBoot`). `undefined` hors projet ou sans `name`.
   */
  appName: string | undefined = undefined;
  core: boolean = false;
  command: Command | null = null;
  commandArgs: CommandArgs = [];
  preRegistered: boolean = false;
  registered: boolean = false;
  app: Module | null = null;
  cli: CliKernel | null = null;
  /**
   * Mode MOTEUR par défaut, quand RIEN ne le dit.
   *
   * 🔴 `development`, et c'est un choix de sûreté — pas de confort. Le défaut
   * ne s'applique que si `NODE_ENV` est absent ET que la commande n'exprime
   * aucune intention. Or cette information ne manque JAMAIS en production : le
   * `Dockerfile` généré pose `ENV NODE_ENV=production`, tout orchestrateur pose
   * la variable, et les trois lanceurs posent leur mode eux-mêmes
   * (`ProdCommand`, `DevCommand`, `ClusterCommand`). Elle ne manque que sur un
   * poste de développement — le défaut doit donc protéger CE cas.
   *
   * L'ancien défaut `production` a produit trois défauts constatés : un jeton
   * émis contre la mauvaise configuration, une inspection qui montrait les
   * modules de production sur une machine de développement, et un contrôle de
   * banc qui comparait deux applications différentes. Aucun n'a levé d'erreur :
   * deviner « production » là où l'on est manifestement en développement est
   * une dégradation SILENCIEUSE, ce que ce framework s'interdit.
   *
   * Il était de surcroît incohérent avec lui-même : le lanceur rendait alors
   * `undefined`, si bien que l'application se déclarait en production sans en
   * avoir la configuration.
   */
  environment: EnvironmentType = DEFAULT_ENGINE_ENVIRONMENT;
  debug: DebugType = false;
  appEnvironment: AppEnvironmentType = {
    environment: process.env.NODE_ENV as string,
  };
  /**
   * Racine de l'application : le répertoire courant, écrit comme le chemin
   * d'où vient ce paquet — sinon, sous Windows (nom court 8.3), le build de
   * l'application s'importerait sous une autre URL et chargerait une seconde
   * copie de `nodefony` (cf {@link alignRootWithLoader}).
   */
  path: string = alignRootWithLoader(
    process.cwd(),
    fileURLToPath(import.meta.url),
  );
  /**
   * Le noyau dans sa topologie de processus ({@link KernelCluster}) — famille
   * CLUSTER, par composition. Alloué au constructeur : le rôle est lu dès
   * `setCli`. Seul propriétaire de `typeCluster`, `pid`, `workerId`, `worker`.
   */
  private readonly clusterLink: KernelCluster = new KernelCluster(this);
  /** Rôle dans la topologie — détenu par {@link KernelCluster}, lu et écrit ici comme un champ. */
  get typeCluster(): ClusterType {
    return this.clusterLink.typeCluster;
  }
  set typeCluster(value: ClusterType) {
    this.clusterLink.typeCluster = value;
  }
  /** PID de ce processus — détenu par {@link KernelCluster}. */
  get pid(): number {
    return this.clusterLink.pid;
  }
  set pid(value: number) {
    this.clusterLink.pid = value;
  }
  /** Identifiant du worker (`undefined` dans le primaire) — détenu par {@link KernelCluster}. */
  get workerId(): number | undefined {
    return this.clusterLink.workerId;
  }
  set workerId(value: number | undefined) {
    this.clusterLink.workerId = value;
  }
  /** Le worker courant (`undefined` dans le primaire) — détenu par {@link KernelCluster}. */
  get worker(): Worker | undefined {
    return this.clusterLink.worker;
  }
  set worker(value: Worker | undefined) {
    this.clusterLink.worker = value;
  }
  console: boolean = this.isConsole();
  /**
   * Vrai terminal disponible ? Résolu UNE fois dans le constructor (volet
   * « environnement », cf {@link IKernel.isTTY}). Surchargeable via `NF_NO_TTY` (test/CI).
   */
  // `isTTY` vaut `undefined` hors terminal (malgré son type `boolean`).
  isTTY: boolean = process.env.NF_NO_TTY ? false : isTerminal(process.stdout);
  /**
   * Timer no-op ref'd gardant l'event loop vivant pendant un {@link park} `keepAlive`
   * (daemon CONSOLE sans socket). `null` tant qu'aucun park alive — lazy. Nettoyé par
   * {@link terminate}.
   */
  private parkTimer: NodeJS.Timeout | null = null;
  /**
   * Le noyau POSSÈDE-t-il son process ? `true` par défaut : {@link terminate}
   * démonte tout puis sort du process — c'est la fin normale d'une commande ou
   * d'un serveur.
   *
   * `false` pour un noyau EMBARQUÉ dans un process qui ne lui appartient pas,
   * le harnais de test HTTP (`@nodefony/framework/testing`) : `terminate`
   * déroule le même arrêt (`onDrain` puis `onTerminate`, sous la même
   * échéance) et rend la main sans sortir — le process est celui du lanceur de
   * tests, et il a d'autres fichiers à jouer. Le code de sortie n'est alors
   * posé nulle part : il n'y a pas de process à faire sortir.
   */
  ownsProcess: boolean = true;

  /**
   * Le shutdown en cours, s'il y en a un — garde de ré-entrance de
   * {@link terminate}. `null` par défaut : aucune allocation tant qu'on ne
   * termine pas, et un kernel ne termine qu'une fois.
   */
  private terminating: Promise<this> | null = null;
  /** Vrai dès le premier `terminate()` — lu par {@link Kernel.isTerminating}. */
  private terminationRequested = false;
  /** Minuterie d'auto-arrêt d'un runtime en dérogation de modules dev (`null` = aucune). */
  private devModulesStopTimer: NodeJS.Timeout | null = null;
  // Valeur d'environnement NON validée : elle est reprise telle quelle.
  node_start: NodefonyStartType | undefined =
    (process.env.NF_START as NodefonyStartType | undefined) ||
    // Posé par le constructeur de `Service` (le champ n'est que re-typé ici) :
    // le détour par le cast évite le faux TS2729 du champ `declare`.
    (this as { options: TypeKernelOptions }).options.node_start;
  platform: NodeJS.Platform = process.platform;
  projectName: string = "NODEFONY";
  uptime: number = new Date().getTime();
  numberCpu: number = os.cpus().length;
  modules: Record<string, Module> = {};
  /**
   * Configuration de chaque module, indexée par nom de paquet, figée à la fin
   * de `onReady` — `null` avant. Lue par {@link getModuleConfigEntry}.
   */
  private configRegistry: Record<string, IModuleConfigEntry> | null = null;
  tmpDir?: FileClass;
  /**
   * Répertoire des données runtime **persistées** (`<path>/var`) — base commune des
   * stores fichier (passkeys, TOTP, sessions) et bases SQLite. Gitignoré comme
   * `tmpDir` → garanti créé au boot. Distinct de `tmpDir` (éphémère).
   */
  varDir?: FileClass;
  /**
   * Famille RÉSEAU du noyau, par composition : instantané des interfaces et
   * filtres ({@link KernelNetwork}). Construite au constructeur, à l'instant où
   * l'instantané était relevé — un seul appel système, inchangé.
   */
  private readonly network: KernelNetwork;
  /** Instantané des interfaces réseau de la machine — détenu par {@link KernelNetwork}, lu et écrit ici comme un champ. */
  get interfaces(): NetworkInterface {
    return this.network.interfaces;
  }
  set interfaces(interfaces: NetworkInterface) {
    this.network.interfaces = interfaces;
  }
  domain: string = "localhost";
  progress: number = Events.onInit;
  injector: Injector;
  /**
   * Montage du journal ({@link KernelLogSetup}) — famille LOG, par composition.
   * Alloué au premier {@link Kernel.initializeLog}, puis CONSERVÉ : il porte les
   * transports montés au passage précédent, que la ré-entrée doit retrouver pour
   * les démonter (sinon chaque log serait écrit N fois dans le JSONL). Lazy
   * (`null` tant que le journal n'a pas été monté).
   */
  private logSetup: KernelLogSetup | null = null;
  isDev: boolean = false;
  isProd: boolean = true;
  /** Le BootReporter possède l'en-tête de boot (dev) — détenu par {@link SupervisorLink}, lu et écrit ici comme un champ. */
  get reporterOwnsHeader(): boolean {
    return this.supervisorLink.reporterOwnsHeader;
  }
  set reporterOwnsHeader(value: boolean) {
    this.supervisorLink.reporterOwnsHeader = value;
  }
  /** Bandeau de démarrage différé au BootReporter (dev) — détenu par {@link SupervisorLink}, lu et écrit ici comme un champ. */
  get devHeaderDeferred(): boolean {
    return this.supervisorLink.devHeaderDeferred;
  }
  set devHeaderDeferred(value: boolean) {
    this.supervisorLink.devHeaderDeferred = value;
  }
  // Buffer FIFO des `MODULE ADD` émis avant l'en-tête `SERVER` (logEnv) —
  // flushé par `initCluster()` après le banner. Tant qu'il n'est pas null
  // les logs sont différés ; passé à `null`, addModule() log immédiatement.
  private pendingModuleAddLogs: string[] | null = [];
  /**
   * Échecs de boot non fatals (fail-soft) agrégés pour le {@link IBootReport}.
   * **Lazy** : reste `null` tant qu'aucun module/hook n'échoue → 0 allocation sur
   * un boot nominal (règle perf core).
   */
  private bootFailures: IBootFailure[] | null = null;
  /**
   * Modules du manifeste volontairement NON chargés (gating `policy`/`when` de
   * {@link resolveModuleEntries}), avec leur raison — un gating silencieux se lit
   * comme un module perdu. **Lazy** : `null` si rien n'est gaté (cas nominal).
   */
  private modulesGated: IBootModuleGated[] | null = null;

  /**
   * La commande de MODULE demandée sur la ligne de commande — posée par
   * `CliKernel` avant le démarrage, `null` pour un serveur, une commande
   * intégrée ou l'aide. Non nulle, elle allège le run : les modules déclarés
   * `servesTraffic` ne sont pas chargés (ADR-0032).
   */
  private requestedModuleCommand: string | null = null;

  /**
   * Les modules écartés par le run allégé — lus par la garde
   * {@link assertLightRunFits} et par l'indice d'une commande introuvable.
   * **Lazy** : `null` tant que rien n'est écarté (tout run de serveur).
   */
  private lightRunGated: string[] | null = null;
  /**
   * Compteurs WARNING/ERROR du journal de boot, **figés** quand `postReady` passe
   * true (après, le ring syslog mélange boot et runtime). `null` = boot en cours
   * → {@link getBootReport} compte à la volée.
   */
  private bootLogCounts: {
    warnings: number;
    errors: number;
    criticals: string[] | null;
  } | null = null;
  /**
   * Serveurs réellement en écoute, figés à `onPostReady`. `null` tant que le boot
   * n'a pas atteint cette phase ; `[]` si profil serveur mais rien n'écoute (cas
   * du garde-fou 0-serveur).
   */
  private bootServers: IBootServerInfo[] | null = null;
  /** Horodatage (`Date.now()`) du début de `start()` — base de `durationMs`. */
  private bootStartedAt: number = 0;
  /**
   * Provenance de la configuration d'application effectivement lue au boot.
   *
   * Retenue UNIQUEMENT pour le diagnostic : un manifeste vide a trois causes
   * distinctes — aucun export (`dist/` vide ou en construction), un objet sans
   * la marque `defineConfig`, ou un `modules: []` assumé — et rien d'autre ne
   * permet de les séparer une fois la config résolue.
   */
  private appConfigOrigin: AppConfigOrigin = "descriptor";
  /**
   * Nombre de copies du paquet déjà SIGNALÉES. La garde de dualité est
   * consultée à deux instants du boot (import de l'app, puis chargement des
   * modules) : sans ce compteur, une même dualité serait annoncée deux fois en
   * développement — et un avertissement qui se répète cesse d'être lu.
   */
  private reportedPackageInstances = 1;
  /**
   * Lignes de détail de boot par phase (canal NEUTRE) : un module pousse via
   * {@link reportBootLine} ce qu'il veut voir RACONTÉ sous sa phase (ex. un
   * adapter ORM : « drizzle → sqlite »). Le core reste agnostique du contenu.
   * Lazy : `null` tant qu'aucune ligne (dev-only en pratique).
   */
  private bootLines: Map<string, string[]> | null = null;
  /**
   * Points d'attention déclarés par les modules ({@link reportBootNotice}).
   * Lazy : `null` tant qu'aucun module n'a rien à signaler (cas sain).
   */
  private bootNotices: IBootNotice[] | null = null;
  /** Liens à ouvrir déclarés par les modules ({@link reportBootLink}). Lazy. */
  private bootLinks: IBootLinkDeclaration[] | null = null;
  /**
   * `true` une fois `var/last-boot.json` écrit pour CE démarrage serveur : un
   * point d'attention déclaré ensuite (compilation d'assets qui finit après
   * `onPostReady`) le fait réécrire, sinon le fichier mentirait par omission.
   */
  private bootSummaryWritten = false;
  /**
   * Durée du démarrage figée à la première écriture du bilan — une réécriture
   * tardive ne doit pas la faire croître du temps écoulé depuis.
   */
  private bootDurationMs: number | null = null;
  /**
   * Construit le Kernel. **Side effect critique** : appelle `Nodefony.setKernel(this)` →
   * écrase le singleton global. Isoler les tests avec un mock minimal pour éviter de
   * polluer les autres tests qui dépendent de `Nodefony.getKernel()`.
   *
   * Récupère le container du CLI si présent, sinon en crée un nouveau. Initialise les
   * interfaces réseau OS pour `setDomain()`. Fire `"onInit"` à la fin.
   *
   * @param environment - mode MOTEUR (`"development"` / `"production"`, ou leurs
   *   abrégés `"dev"` / `"prod"`). ⚠️ Ni `"test"` ni `"staging"` : `test` est une valeur
   *   de `NODE_ENV` normalisée en `runtimeEnv` (→ `ConfigContext.isTest`), et un staging
   *   tourne EN mode `production` — il se distingue par `APP_ENV`, pas par son moteur.
   * @param cli - kernel CLI parent (fournit container, packageManager, commander). Peut être null.
   * @param options - options surchargées (events.nbListeners, log, etc.).
   */
  constructor(
    environment: EnvironmentType,
    cli?: CliKernel | null,
    options?: TypeKernelOptions,
  ) {
    const container: Container | Scope | null | undefined = cli?.container;
    const mergedOptions = extend(
      {},
      kernelDefaultOptions,
      options,
    ) as TypeKernelOptions;
    super(
      "KERNEL",
      container as Container,
      undefined, //cli.notificationsCenter as Event,
      mergedOptions,
    );
    this.environment = environment;
    // Trace boot-count diagnostique : 1 ligne par `new Kernel()`. Gardée par une env
    // absente en prod → 0 coût (cohérent avec NF_BOOT_TIMEOUT_MS/WARN_MS). Sert au
    // filet d'intégration CLI à prouver l'invariant « 1 seul Kernel par process »
    // (avant refacto registry : prod/cluster en créaient 2). Boot-only, hors hot path.
    if (process.env.NF_KERNEL_TRACE_FILE) {
      try {
        fs.appendFileSync(
          process.env.NF_KERNEL_TRACE_FILE,
          `${process.pid}:${environment}\n`,
        );
      } catch {
        /* diagnostic best-effort — ne jamais faire échouer le boot */
      }
    }
    // Limite de listeners alignée sur la config (`events.nbListeners`, défaut 60) :
    // chaque module/service attache ≥1 listener lifecycle (onBoot/onTerminate/…),
    // un `30` en dur sautait dès ~15 modules (MaxListenersExceededWarning au boot).
    this.setMaxListeners(mergedOptions.events?.nbListeners ?? 60);
    Nodefony.setKernel(this);
    this.kernel = this;
    this.set("kernel", this);
    this.runProfile = { ...CONSOLE_RUN_PROFILE };
    this.cli = this.setCli(cli);
    this.network = new KernelNetwork();
    this.injector = new Injector(this);
    this.set("injector", this.injector);
    this.fire("onInit", this);
  }

  /**
   * Point d'entrée du boot — et POINT DE PASSAGE UNIQUE de l'échec de démarrage.
   *
   * Le déroulé vit dans {@link startBoot} ; cette enveloppe ne fait qu'une
   * chose : figer le bilan (`var/last-boot.json`) quand le démarrage est
   * abandonné, puis relancer l'erreur inchangée. Le bilan d'un démarrage
   * ABOUTI est écrit ailleurs — au moment où il est complet (cf
   * {@link captureBootServers} / `onPostReady`), pas ici.
   *
   * Pourquoi l'échec ICI et pas dans les `catch` du pipeline : ils sont une
   * douzaine, et chacun relance. Y répartir l'écriture donnerait autant
   * d'implémentations d'une même règle — dont certaines seraient oubliées au
   * premier ajout de phase, sans que rien ne le signale. Un seul point ne peut
   * pas diverger de lui-même.
   *
   * Et pourquoi RIEN n'est effacé sur un succès : une commande console
   * (`inspect`, une commande de module) démarre et réussit sans jamais monter
   * de serveur. Effacer ici ferait disparaître le bilan d'un échec applicatif
   * au premier `nodefony inspect` lancé pour le diagnostiquer — l'outil de
   * diagnostic détruirait la preuve qu'il vient chercher.
   *
   * @returns `this` après boot complet.
   * @throws Toute exception du pipeline est loggée CRITIC puis re-throw — le
   *         bilan n'en absorbe aucune.
   */
  async start(): Promise<this> {
    try {
      return await this.startBoot();
    } catch (e) {
      this.traceFatalBootFailure(e);
      throw e;
    }
  }

  /**
   * Traduit le bitmask {@link progress} en NOM de la dernière phase atteinte.
   *
   * C'est l'information la plus discriminante d'une trace d'échec : elle situe
   * le défaut dans le cycle de vie (« mort à `onBoot` » désigne les modules,
   * « mort à `onReady` » désigne les serveurs) sans qu'on ait à lire une pile.
   *
   * @returns le nom de la phase la plus avancée, `"onInit"` par défaut.
   */
  private lastReachedPhase(): string {
    let reached = "onInit";
    for (const [name, bit] of Object.entries(Events)) {
      if (this.progress & bit) reached = name;
    }
    return reached;
  }

  /**
   * Socle commun des deux bilans (abouti et abandonné) — ce qui est vrai dans
   * les deux cas se remplit ICI, une seule fois.
   *
   * @param status - issue du démarrage.
   * @returns le bilan, prêt à être complété par l'appelant.
   */
  private baseLastBoot(status: ILastBoot["status"]): ILastBoot {
    return {
      status,
      timestamp: new Date().toISOString(),
      profile: this.lastBootProfile(),
      command: this.command?.name,
      environment: this.environment,
      pid: process.pid,
      node: process.version,
      phase: this.lastReachedPhase(),
    };
  }

  /**
   * QUI démarre — la distinction qui empêche `doctor` de désigner le mauvais
   * coupable.
   *
   * Un `nodefony inspect` ou un `orm:migrate` boote en console et échoue
   * souvent pour une raison qui ne concerne pas le serveur : un environnement
   * absent du terminal où l'on tape. Sans ce champ, son bilan s'écrivait
   * par-dessus celui du serveur, et le diagnostic envoyait chercher là où il
   * n'y a rien.
   *
   * `cluster` est distingué de `server` parce que le maître ne sert AUCUNE
   * requête lui-même : ses workers le font. Le critère se CONSTATE — la
   * commande `cluster` dans le process primaire ; un worker forké, lui, porte
   * `cluster.isWorker` et sert bien des requêtes, donc c'est un `server`.
   *
   * @returns le profil de ce démarrage.
   */
  private lastBootProfile(): LastBootProfile {
    if (!this.runProfile.servers) return "console";
    if (this.command?.name === "cluster" && cluster.isPrimary) return "cluster";
    return "server";
  }

  /**
   * Fige le bilan d'un démarrage ABOUTI.
   *
   * Ce n'est pas une redondance avec le journal : le bilan retient ce que le
   * terminal a montré une fois puis perdu — les briques ignorées AVEC leur
   * raison, celles que le gating a écartées, les comptes d'avertissements. Une
   * application qui démarre amputée ne se signale plus après sa première
   * seconde de vie ; c'est justement le cas que personne ne diagnostique.
   *
   * @param report - bilan de boot figé (serveurs capturés).
   */
  private writeBootSummary(report: IBootReport): void {
    const entry = this.baseLastBoot("ok");
    entry.durationMs = report.durationMs;
    entry.healthy = report.healthy;
    entry.modulesLoaded = report.modulesLoaded;
    entry.warnings = report.warnings;
    entry.errors = report.errors;
    // Un compte seul ne diagnostique rien : un firewall invalide au boot pose
    // son erreur, loggue CRITIC, et laisse le boot continuer.
    entry.criticals = report.criticals ?? undefined;
    entry.remediation = report.remediation ?? undefined;
    if (report.modulesSkipped.length) {
      entry.bricksSkipped = report.modulesSkipped.map((f) => ({
        module: f.module,
        reason: f.reason,
        phase: f.phase,
      }));
    }
    if (report.modulesGated.length) {
      entry.bricksGated = report.modulesGated.map((g) => ({
        module: g.module,
        reason: g.reason,
      }));
    }
    if (report.serversListening.length) {
      entry.serversListening = report.serversListening.map(
        (s) => `${s.type}${s.port ? `:${s.port}` : ""}`,
      );
    }
    if (report.open.length) entry.open = report.open;
    if (report.notices.length) entry.notices = report.notices;
    writeLastBoot(this.path, entry);
    this.bootSummaryWritten = true;
    this.bootDurationMs ??= report.durationMs;
  }

  /**
   * Consigne le démarrage ABANDONNÉ, sans jamais pouvoir aggraver la panne.
   *
   * À ne pas confondre avec {@link recordBootFailure}, qui collecte les échecs
   * **non fatals** (fail-soft) d'un boot qui, lui, continue. Les deux se
   * complètent, et c'est pourquoi le bilan embarque le second : quand le boot
   * meurt, savoir quelles briques avaient DÉJÀ été ignorées avant désigne
   * souvent la cause réelle — un module optionnel tombé emporte plus loin celle
   * qui en dépendait, et seul le premier incident l'explique.
   *
   * @param e - l'erreur qui a fait abandonner le boot.
   */
  private traceFatalBootFailure(e: unknown): void {
    const err = e instanceof Error ? e : new Error(String(e));
    const entry = this.baseLastBoot("failed");
    entry.error = {
      message: err.message,
      name: err.name,
      exitCode: (err as { exitCode?: number }).exitCode,
      stack: err.stack,
    };
    if (this.bootFailures?.length) {
      entry.bricksSkipped = this.bootFailures.map((f) => ({
        module: f.module,
        reason: f.reason,
        phase: f.phase,
      }));
    }
    // Ce qui a crié AVANT l'abandon : le message fatal ne dit pas toujours la
    // cause première, et c'est presque toujours elle qu'on cherche.
    const { criticals } = this.countBootLogIssues();
    if (criticals) entry.criticals = criticals;
    writeLastBoot(this.path, entry);
  }

  /**
   * Déroulé du boot. Fire `"onPreStart"` puis `"onStart"`, charge l'application
   * (`loadApp()`), instancie services kernel (Rollup), puis enchaîne sur
   * `preRegister()` → `boot()` → `onReady()` → `initServers()`.
   *
   * Si `command.kernelEvent` matche la phase atteinte → {@link finishOrPark} immédiat
   * (la command a fini son boulot : terminate one-shot OU park daemon long-running) —
   * même sémantique de sortie à TOUTES les phases d'arrêt.
   *
   * Appelé UNIQUEMENT par {@link start}, qui porte la trace d'échec.
   *
   * @returns `this` après boot complet.
   * @throws Toute exception du pipeline est loggée CRITIC puis re-throw.
   */
  private async startBoot(): Promise<this> {
    if (this.bootStartedAt === 0) {
      this.bootStartedAt = Date.now();
    }
    this.debug = Boolean(this.cli?.commander?.opts().debug) || false;
    this.trunk = await this.isTrunk();
    this.initializeLog();
    if (!this.trunk && this.cli) {
      // PROJET Nodefony présent mais pas bootable (deps non installées / non
      // construit) → message ACTIONNABLE + exit 1, TTY ou pas. Ouvrir le wizard
      // de création dans un projet existant serait un contresens (vécu : app
      // générée, `nodefony dev` avant `npm install` → « il ne détecte pas »).
      const hint = this.diagnoseUnbootableProject();
      if (hint) {
        this.log(hint, "CRITIC");
        return this.terminate(1);
      }
      // Hors projet Nodefony (aucune entrée d'app résolue depuis package.json).
      // Le wizard de création est un outil INTERACTIF : sans TTY (container,
      // CI, orchestrateur), prompter est absurde (le prompt crashe « User
      // force closed ») → erreur claire + exit 1, diagnosticable en logs.
      if (!this.isTTY) {
        // Les trois causes sont NOMMÉES, parce qu'une seule d'entre elles
        // envoyait chercher au bon endroit : un agent a passé six minutes sur
        // ce message, dans un worktree où il ne manquait qu'une installation.
        // Un message qui n'énonce qu'une cause est cru — et fait chercher là
        // où il n'y a rien.
        this.log(
          `Pas de projet Nodefony ici (${this.path}) : aucune entrée d'app ` +
            `résolue (package.json \`main\`, dist/index.js ou index.js).\n` +
            `Trois causes possibles :\n` +
            `  · ce dossier n'est pas une application Nodefony — vérifie le ` +
            `répertoire de travail, ou crée-en une : ${createAppCommand("<nom>")}\n` +
            `  · c'est une application, mais son package.json ne déclare pas ` +
            `la dépendance \`nodefony\`\n` +
            `  · elle n'est pas CONSTRUITE : npm install puis npm run build`,
          "CRITIC",
        );
        return this.terminate(1);
      }
      return this.cli
        .runCommandAsync("menu", ["-i"])
        .then(() => {
          if (this.command) {
            return this.command.action(...this.commandArgs).then(() => {
              return this;
            });
          }
          return this;
        })
        .catch((e: unknown) => {
          this.log(e, "ERROR");
          throw e;
        });
    }

    // Écran de démarrage (splash en TÊTE du boot, page propre, bandeau différé,
    // propriété de l'en-tête) — dev interactif seulement, dans l'enfant du
    // superviseur : cf {@link SupervisorLink.prepareDevScreen}.
    this.supervisorLink.prepareDevScreen();
    // Enfant du superviseur : sa mort (même tué net) arrête le serveur, qui
    // garderait sinon ses ports pour personne — cf SupervisorLink.stopOnSupervisorLoss.
    this.supervisorLink.stopOnSupervisorLoss(this);
    // Un signal d'arrêt venu d'AILLEURS que du superviseur : le serveur sort
    // en 0, le superviseur doit savoir pourquoi (#1273).
    this.supervisorLink.announceStopSignal(this.cli);

    // `tmp/` est gitignored (jamais commité) → absent sur un checkout frais (CI),
    // un container/pod neuf ou un premier boot. `FileClass` fait un `lstatSync()`
    // synchrone qui throw ENOENT si le dossier manque → `start()` rejette à
    // progress=1 (terminate:0, jamais de "Server Listen"). On garantit donc le
    // dossier ici (idempotent, un seul syscall au boot — hors hot path).
    const tmpPath = path.resolve(process.cwd(), "tmp");
    fs.mkdirSync(tmpPath, { recursive: true });
    this.tmpDir = new FileClass(tmpPath);

    // `var/` = données runtime PERSISTÉES (stores fichier passkeys/TOTP/sessions,
    // bases SQLite). Gitignoré comme `tmp/` → absent sur checkout frais/pod neuf. On
    // garantit le dossier ici (idempotent, 1 syscall au boot, hors hot path) pour que
    // les fabriques de stores fichier disposent d'une base commune (`kernel.varDir`).
    const varPath = path.resolve(this.path, "var");
    fs.mkdirSync(varPath, { recursive: true });
    this.varDir = new FileClass(varPath);

    if (!this.started) {
      await this.fireAsync("onPreStart", this).catch((e: unknown) => {
        this.log(e, "CRITIC");
        throw e;
      });
      if (this.setCommandComplete(Events.onPreStart)) {
        return this.finishOrPark(0);
      }

      // load application
      await this.loadApp().catch((e: unknown) => {
        // Erreur de config déjà présentée (bootConfigError) → ne pas re-logger une
        // stack brute. Toute autre erreur de boot → log CRITIC complet.
        if (!(e as { presented?: boolean }).presented) {
          this.log(e, "CRITIC");
        }
        throw e;
      });
      this.domain = this.setDomain();
      if (this.app) {
        this.projectName = this.app.getModuleName() as string;
      }
      //parse command
      // if (this.cli && !this.command) {
      //   this.cli.clear();
      //   this.cli.showBanner();
      //   await this.cli.parseCommandAsync().catch((e) => {
      //     this.log(e, "ERROR");
      //     throw e;
      //   });
      // }
      return this.fireAsync("onStart", this)
        .then(async () => {
          // if (this.app) {
          //   this.projectName = this.app.getModuleName();
          // }
          this.started = true;
          if (this.cli) this.runProfile = this.cli.runProfile;
          if (this.setCommandComplete(Events.onStart)) {
            return this.finishOrPark(0);
          }
          return this.preRegister();
        })
        .catch((e: unknown) => {
          // Déjà PRÉSENTÉE — erreur de configuration journalisée par le cycle
          // de vie, ou par `bootConfigError` : pas de stack par-dessus.
          const err = e as { message?: unknown; presented?: boolean };
          if (err.message !== "(outputHelp)" && !err.presented) {
            this.log(e, "CRITIC");
          }
          throw e;
        });
    }
    return this;
  }

  /**
   * Phase pré-registration — fire `"onPreRegister"` puis `"onRegister"`. Le manifeste
   * `config.modules` est consommé ici (chargement via {@link loadModulesFromManifest}).
   *
   * @returns `this` ou chaîne sur `boot()`.
   */
  async preRegister(): Promise<this> {
    // GARDÉ (Phase 3) : un module qui throw/se fige en pré-registration ne gèle
    // plus le boot ; fireLifecycle logge + propage selon criticité (prod).
    await this.fireLifecycle("onPreRegister", this);

    // SECOND point de contrôle de la dualité de paquet. Les modules du manifeste
    // sont chargés par un écouteur `once("onPreRegister")` posé dans `loadApp`
    // (cf `loadModulesFromManifest`) : une copie apportée par un MODULE — deux
    // versions dans l'arbre npm, monorepo, résolution imbriquée — n'existe donc
    // pas encore au premier contrôle. Sans cette ligne, le refus ne couvrait que
    // la copie apportée par l'application, soit une cause sur les trois que le
    // message nomme. Idempotent sur le nombre de copies vues.
    this.assertSinglePackageInstance();

    // Manifest de complétion shell : ICI (et pas avant) les commandes de MODULE sont
    // posées dans commander → dump complet pour le fast-path `__complete` (0 boot au
    // TAB) ET pour le menu, qui s'ouvre trop tôt (`onStart`) pour les connaître.
    // Fire-and-forget best-effort → coût boot nul, un échec d'écriture n'impacte
    // JAMAIS le boot.
    //
    // La condition n'est PAS l'environnement mais le PROFIL. Gaté sur
    // `development`, ce fichier n'était écrit que par `nodefony dev` : toutes les
    // autres portes qui connaissent pourtant l'état complet — `--help`, `check`,
    // `inspect` — bootent en `production` par défaut et repartaient sans rien
    // écrire. Sur un dépôt neuf, après un `npm ci` ou un `node_modules` nettoyé,
    // le menu perdait donc TOUTES les commandes de module, en silence.
    // `!runProfile.servers` = une commande CLI ponctuelle, lancée par un humain
    // qui explore ; un pod de production (`servers: true`) n'écrit toujours rien,
    // ce qui préserve le motif d'origine (FS possiblement read-only, aucune
    // complétion dans un container).
    const env = this.resolveRuntimeEnv(this.cli?.environment);
    if (env === "development" || !this.runProfile.servers) {
      void this.cli?.writeCompletionManifest().catch(() => {});
    }

    if (this.setCommandComplete(Events.onPreRegister)) {
      return this.finishOrPark(0);
    }
    this.preRegistered = true;
    if (this.cli) {
      // showBanner est désormais émis en TÊTE de `start()`.
      // On garde ici seulement la résolution debug/env/processTitle qui
      // dépend de l'instance CLI rattachée au kernel.
      this.debug = Boolean(this.cli.commander?.opts().debug) || false;
      this.setEnv(this.cli.environment);
      this.cli.setProcessTitle(this.projectName.toLowerCase());
    }
    this.setNodeEnv(this.environment);
    // Clusters
    this.initCluster();
    // Overrides `Module-<name>` APRÈS l'enregistrement de tous les modules, AVANT
    // la validation Zod (`onKernelRegister`) → l'override est pris en compte
    // (fix dette d'ordering config, cf applyModuleConfigOverrides + Module.setEvents).
    this.applyModuleConfigOverrides();
    return this.fireLifecycle("onRegister", this)
      .then(() => {
        this.registered = true;
        // Config validée + gelée pour tous les modules → filet « clé réservée » :
        // avertir si l'app a posé une clé INERTE (le pendant, au boot, du drapeau
        // `reserved` que Studio grise). Après onRegister (options post-Zod), 0 hot path.
        this.warnReservedConfigKeys();
        if (this.setCommandComplete(Events.onRegister)) {
          return this.finishOrPark(0);
        }
        return this.boot().catch((e: unknown) => {
          throw e;
        });
      })
      .catch((e: unknown) => {
        throw e;
      });
  }

  // fix workaround commander twice call options
  private fixCommanderCli(version = true, debug = false): void {
    if (this.cli?.commander?.options.length) {
      // fix workaround commander twice call options
      if (version) {
        const optionVersionExists = this.cli.commander.options.some(
          (opt) => opt.short === "-v" || opt.long === "--version",
        );
        if (optionVersionExists) {
          const index = this.cli.commander.options.findIndex(
            (value) => value.flags === "-v, --version",
          );
          if (index >= 0) {
            // `commander.options` est typé `readonly Option[]` → cast vers un
            // tableau mutable pour le splice (commander n'expose pas d'API de
            // suppression publique). commander non-null garanti par le guard l.608.
            (this.cli.commander.options as unknown as unknown[]).splice(
              index,
              1,
            );
          }
        }
      }
      if (debug) {
        const optionDebugExists = this.cli.commander.options.some(
          (opt) => opt.short === "-d" || opt.long === "--debug",
        );
        if (optionDebugExists) {
          const index = this.cli.commander.options.findIndex(
            (value) => value.flags === "-d, --debug",
          );
          if (index >= 0) {
            // `commander.options` est typé `readonly Option[]` → cast vers un
            // tableau mutable pour le splice (commander n'expose pas d'API de
            // suppression publique). commander non-null garanti par le guard l.608.
            (this.cli.commander.options as unknown as unknown[]).splice(
              index,
              1,
            );
          }
        }
      }
    }
  }

  /**
   * Phase boot — fire `"onPreBoot"` puis `"onBoot"`. Les services kernel (router, certificats,
   * sessions, http-kernel) sont créés ici via les décorateurs `@services`.
   *
   * @returns `this` ou chaîne sur `onReady()`.
   */
  async boot(): Promise<this> {
    // GARDÉ (Phase 3) — c'est ICI que bootent les @services + les hooks
    // onKernelBoot (ex. realtime/redis) : le cas vécu « backplane qui pend gèle
    // le boot » est borné par le timeout par-listener de fireLifecycle.
    this.app?.moveServicesLast();
    await this.fireLifecycle("onPreBoot", this);
    if (this.setCommandComplete(Events.onPreBoot)) {
      return this.finishOrPark(0);
    }
    //return;
    return this.fireLifecycle("onBoot", this)
      .then(() => {
        this.booted = true;
        if (this.setCommandComplete(Events.onBoot)) {
          return this.finishOrPark(0);
        }
        return this.onReady().catch((e: unknown) => {
          throw e;
        });
      })
      .catch((e: unknown) => {
        throw e;
      });
  }

  /**
   * Phase ready — fire `"onReady"`, démarre les serveurs HTTP/WS via `initServers()`, log
   * memoryUsage, puis fire `"onPostReady"`. C'est ici que les Server Listen apparaissent.
   *
   * @returns `this` après tout le pipeline post-ready.
   */
  async onReady(): Promise<this> {
    return this.fireLifecycle("onReady", this)
      .then(async () => {
        this.ready = true;
        // La configuration est complète : figer celle de chaque module AVANT
        // que le premier serveur n'écoute. `module.options` est partagé par
        // toutes les requêtes ; une écriture y lève désormais au lieu de
        // changer en silence la config des requêtes concurrentes (#491, #493).
        // Une commande console s'arrêtant ici est couverte aussi.
        // Et l'indexer par nom de paquet : `useConfig` la lit en O(1) sur le
        // chemin de requête, sans parcourir les modules.
        const registry = Object.create(null) as Record<
          string,
          IModuleConfigEntry
        >;
        for (const mod of Object.values(this.modules)) {
          freezeConfigTree(mod.options);
          const packageName = mod.getModuleName();
          if (packageName) {
            registry[packageName] = {
              options: mod.options,
              overlaySchema: mod.overlaySchema,
            };
          }
        }
        this.configRegistry = registry;
        if (this.setCommandComplete(Events.onReady)) {
          // Phase cible atteinte sans serveur : terminate (one-shot) OU park (daemon
          // long-running). C'est la phase de readiness d'un daemon CONSOLE.
          return this.finishOrPark(0);
        }
        return this.initServers().then(async (servers) => {
          // Fige la vérité « serveurs en écoute » + verdict AVANT `onPostReady` :
          // le BootReporter (listener de `onPostReady`) doit lire un report complet.
          this.captureBootServers(servers);
          const report = this.getBootReport();
          this.logBootVerdict(report);
          // Le journal dit ce bilan une fois, au terminal de celui qui lance.
          // Le fichier le rend lisible ensuite — par un agent, une tâche
          // d'intégration continue, ou quiconque arrive après coup.
          this.writeBootSummary(report);
          if (global.gc) {
            this.memoryUsage("MEMORY POST READY ");
            setTimeout(() => {
              if (global.gc) global.gc();
              this.memoryUsage("EXPOSE GARBADGE COLLECTOR ON START");
            }, 20000);
          } else {
            this.memoryUsage("MEMORY POST READY ");
          }
          // Les propriétaires de services portés se sont déclarés pendant
          // `onServersReady` : le superviseur balaie maintenant ceux des
          // autres (ADR-0030 §D3). Sans superviseur, rien ne part.
          this.supervisorLink.reportHeldOwners();
          return this.fireLifecycle("onPostReady", this)
            .then(() => {
              this.postReady = true;
              // Fige le journal de boot : après cette ligne le ring syslog
              // mélange boot et runtime — les lectures tardives (Studio,
              // BootReporter différé par Vite) gardent le compte du BOOT.
              this.bootLogCounts = this.countBootLogIssues();
              // Bannières « Server Listen on… » : sautées sous l'écran de boot
              // animé (le bloc « ✓ Prêt » liste déjà les URLs). Affichées sinon
              // (prod / CI / --debug).
              if (!this.suppressBootBanners) {
                for (const server of servers) server.showBanner();
              }
              // GARDE-FOU 0-serveur : profil serveur attendu mais rien n'écoute →
              // boot raté. On NE laisse PAS le process s'éteindre en exit 0
              // trompeur : `terminate(EX_UNAVAILABLE)` porte un code SÉMANTIQUE,
              // lu par l'orchestrateur (k8s → pod failed) ET le DevSupervisor
              // (message honnête + pas de retry). Cf BootReport.healthy.
              if (!report.healthy && report.serversExpected) {
                return this.terminate(SysExit.UNAVAILABLE);
              }
              // Voie en direct de l'invite (ADR-0013 §6), ouverte sur un noyau
              // démarré. Aucune commande ne se lit encore en mémoire : toutes
              // répondent `live: false` et partent en sous-processus. Sans
              // superviseur, rien n'est posé.
              this.supervisorLink.serveCommands(
                liveCommandExecutor(this.cli),
                (context, err) =>
                  this.log(
                    `live command (${context}): ${String(err)}`,
                    "ERROR",
                  ),
              );
              if (this.setCommandComplete(Events.onPostReady)) {
                // Profil SERVEUR : les serveurs tiennent le process — ne JAMAIS
                // finir ici (un finishOrPark nu ferait terminate → tuerait le
                // runtime dev/prod fraîchement prêt).
                // Profil CONSOLE arrêté à onPostReady (ex. `security:user:add`,
                // qui attend le service "users" posé à onReady) : one-shot →
                // terminate, daemon → park. SANS ça le process ne finissait
                // JAMAIS (handles du boot vivants — commande faite, process
                // fantôme, vécu). `process.exitCode` posé par la commande
                // (erreur métier) est préservé — terminate(0) l'écraserait.
                if (!this.runProfile.servers) {
                  return this.finishOrPark(
                    typeof process.exitCode === "number" ? process.exitCode : 0,
                  );
                }
                this.log(`Live cycle terminate`, "DEBUG");
                return this;
              } else {
                return this;
              }
            })
            .catch((e: unknown) => {
              throw e;
            });
        });
      })
      .catch((e: unknown) => {
        throw e;
      });
  }

  /**
   * Démarre les serveurs HTTP/HTTPS/HTTP2/WS/WSS via le `HttpKernel` (@nodefony/http).
   *
   * Si le HttpKernel n'est pas dans le container (mode CONSOLE pur) → retourne tableau vide.
   * Sinon → délègue à `httpKernel.initServers()`, fire `"onServersReady"` après succès.
   *
   * **Le profil d'exécution fait foi** : une commande qui déclare ne pas vouloir
   * de serveur (`runProfile.servers === false`, le défaut console) n'en obtient
   * pas, même si le `HttpKernel` est chargé. Sans cette garde, toute commande
   * poussée jusqu'à `onPostReady` ouvrait les ports par effet de bord — elle
   * échouait alors si un serveur tournait déjà, et refusait le service à celui
   * qui tournait pendant sa brève existence. `onServersReady` n'est pas émis :
   * annoncer des serveurs prêts quand il n'y en a aucun rendrait l'événement
   * inexploitable pour ceux qui l'écoutent.
   *
   * @returns array d'instances de serveurs démarrés (ou `[]`).
   */
  async initServers(): Promise<IStartedServer[]> {
    // Seul un `false` EXPLICITE coupe les serveurs : un profil qui n'en dit
    // rien (`servers` absent d'un profil écrit en JavaScript) les garde.
    // oxlint-disable-next-line typescript/no-unnecessary-boolean-literal-compare
    if (this.runProfile.servers === false) return [];
    const httpKernel = this.get<IServerKernel>("HttpKernel");
    if (httpKernel)
      return httpKernel
        .initServers()
        .then(async (servers) => {
          // ATTENDRE la diffusion `onServersReady` (vs fire-and-forget) garantit
          // que ses listeners (report ORM du BootReporter, sondes cluster…) ont
          // FINI avant d'enchaîner sur `onPostReady`/le récap. Boot-only : le
          // surcoût = la durée (faible) de ces listeners.
          await this.fireAsync("onServersReady");
          return servers;
        })
        .catch((e: unknown) => {
          //this.log(e, "CRITIC");
          throw e;
        });
    return [];
  }

  /**
   * Parke le flow : retourne une Promise qui ne se résout JAMAIS (met en pause le
   * pipeline async appelant). **Source UNIQUE** du « rester vivant jusqu'à un signal »
   * — remplace les `new Promise(() => {})` inline disséminés (DevSupervisor parent,
   * master cluster, daemon).
   *
   * ⚠️ Une Promise pending ne garde PAS Node en vie (le process sort dès l'event loop
   * vide). Pour un daemon CONSOLE qui n'a aucun socket/handle → `keepAlive: true` ref un
   * timer no-op (réveil ~tous les 12 j, coût nul). Les superviseurs ont DÉJÀ leurs propres
   * handles (watchers fs du DevSupervisor / canaux IPC workers + timers de sonde du
   * master) → `keepAlive` défaut `false` : aucun handle en trop qui empêcherait leur
   * sortie naturelle au shutdown. Le timer alive est nettoyé par {@link terminate}.
   *
   * Signal handling : déjà fourni globalement par `Cli.handleSignals` → `terminate()`.
   *
   * @param opts.keepAlive - ref un timer no-op pour garder l'event loop vivant.
   * @returns Promise jamais résolue.
   */
  park(opts: { keepAlive?: boolean } = {}): Promise<never> {
    if (opts.keepAlive && this.parkTimer === null) {
      this.parkTimer = setInterval(() => {}, 1 << 30);
    }
    return new Promise<never>(() => {});
  }

  /**
   * Fin de cycle d'une commande ayant atteint sa phase cible : `terminate(code)` pour un
   * run one-shot (build, install, batch, help), MAIS **park** pour un run long-running
   * sans serveur (daemon CONSOLE : worker de queue, consumer, agent IA, cron daemon).
   *
   * C'est ICI que `lifetime` devient effectif : avant, chaque commande daemon inlinait
   * son propre park ; désormais le Kernel décide à partir de la `lifetime` DÉCLARÉE par
   * la commande (`command.lifetime`, fallback `runProfile.lifetime`) croisée avec
   * `runProfile.servers` (les serveurs gardent déjà le process vivant → jamais de park).
   *
   * @param code - exit code si run one-shot.
   * @returns Promise du terminate (one-shot) ou park (daemon, jamais résolue).
   */
  private finishOrPark(code: number): Promise<this> {
    const longrunning = runIsLongLived(this.runProfile, this.command);
    if (longrunning && !this.runProfile.servers) {
      const undeclared = undeclaredDaemonError(
        this.command,
        this.declinedConnections,
      );
      if (undeclared !== null) this.log(undeclared, "ERROR");
      this.log(
        "CONSOLE long-running — park (no server, until signal)",
        "DEBUG",
      );
      return this.park({ keepAlive: true });
    }
    // 🔴 Un ÉCHEC posé par la commande l'emporte sur le `0` de l'appelant.
    //
    // Neuf points de sortie appelaient `finishOrPark(0)` en dur — le `0` y
    // signifie « rien à signaler de la part du CYCLE DE VIE », pas « la commande
    // a réussi ». Une commande qui écrit son erreur et pose `process.exitCode`
    // (la façon normale en Node) voyait donc « terminate : 0 » et le process
    // sortait en 0 : ni un script, ni un `&&`, ni une CI ne voyaient l'échec.
    // Un seul de ces neuf points prenait la précaution ; huit l'oubliaient.
    // La règle vit ici, au point de passage commun.
    const failure =
      typeof process.exitCode === "number" && process.exitCode !== 0
        ? process.exitCode
        : null;
    return this.terminate(failure ?? code);
  }

  override clean() {
    this.removeAllListeners();
    this.modules = {};
  }

  setCommand(command: Command): void {
    this.command = command;
  }

  setDomain(): string {
    if (this.options.domain === "selectAuto") {
      return this.getFirstExternalInterface()?.address || "localhost";
    } else {
      return this.options.domain || "localhost";
    }
  }

  readConfig(config?: TypeKernelOptions): TypeKernelOptions {
    if (!config) {
      return this.options;
    }
    return extend(this.options, config) as TypeKernelOptions;
  }

  async addService(
    service: ServiceConstructor,
    module: Module,
    ...args: unknown[]
  ): Promise<Service> {
    return module.addService(service, module, ...args);
  }

  /**
   * Instancie un service au niveau kernel (vs niveau module via `Module.addService`).
   *
   * Utilisé pour les services partagés essentiels au boot (Rollup, HttpKernel).
   * Stocke directement dans le container kernel.
   *
   * @param ctor - constructeur du service (typiquement décoré `@injectable`).
   * @param args - args additionnels après les `@Inject` resolved.
   * @returns instance du service prête à l'usage.
   */
  async addKernelService(
    service: ServiceConstructor,
    ...args: unknown[]
  ): Promise<Service | null> {
    const scope = Injector.scopeOf(service);
    if (scope !== "singleton") {
      // Même refus que `Module.addService` : un service `request` ou
      // `transient` n'a pas d'exemplaire au démarrage, et un exemplaire posé
      // ici serait un singleton de fait.
      throw new BootConfigurationError(
        `Service « ${service.name} » (portée ${scope}) ajouté par ` +
          `addKernelService() : il n'a pas d'exemplaire au démarrage, chaque ` +
          `résolution crée le sien.`,
      );
    }
    const inst: Service = Injector.instantiate(service, this, ...args);
    if (this.get(inst.name)) {
      this.log(
        `SERVICE ALREADY EXIST  override old service  : ${inst.name}`,
        "WARNING",
      );
    }
    this.log(`SERVICE ADD : ${inst.name}`, "DEBUG");
    const serviceInit: ServiceWithInit = inst;
    // Service kernel = critique (true) : un `init` figé/échoué ne gèle
    // plus le boot — borné par timeout, fatal en prod, fail-soft en dev.
    await this.guardServiceInitialize(serviceInit, this, true);
    // Apprend le couple (classe, clé container) — cf. `Module.addService`.
    Injector.rememberContainerKey(service, inst.name);
    this.set(inst.name, inst);
    return this.get<Service>(inst.name);
  }

  async loadService(
    service: string,
    module: Module | null = this.app,
    ...args: unknown[]
  ): Promise<Service> {
    if (!module) {
      throw new Error(`Applcation not ready`);
    }
    // Forme du module chargé SUPPOSÉE (export par défaut = le service) :
    // `addService` échoue franchement sinon.
    const res = (await import(toImportSpecifier(service))) as {
      default: ServiceConstructor;
    };
    return this.addService(res.default, module, ...args);
  }

  /**
   * Charge un module du manifeste. La résolution part de l'APPLICATION
   * ({@link resolveModuleEntry}) et non du paquet `nodefony` : sans cela, un
   * module local de l'app (workspace `modules/*`) est introuvable dès que le core
   * vit hors de l'arbre `node_modules` de l'app (`--link`, monorepo, pnpm).
   */
  async loadModule(moduleName: string): Promise<Module> {
    // Forme SUPPOSÉE (export par défaut = la classe du module) : `addModule`
    // échoue franchement sinon.
    const moduleClass = (await import(
      resolveModuleEntry(this.path, moduleName)
    )) as { default: ModuleConstructor };
    return this.addModule(moduleClass.default);
  }

  /**
   * Résout la liste ORDONNÉE des entrées de modules à charger depuis le manifeste
   * `config.modules`, AVEC leur config colocalisée (`use(name, config)`). L'ordre
   * du tableau est conservé (= priorité de chargement) ; `policy`/`when` ne font
   * que FILTRER, jamais réordonner.
   *
   * - `policy:"dev"` → ignoré en production (gain mémoire = non-chargement ; en
   *   ESM un module importé n'est jamais déchargé).
   * - `when(config)` faux → ignoré (sa config colocalisée l'est aussi → pas de
   *   warning « module absent » sur un module volontairement gaté).
   * - string nue → policy `optional`, toujours chargée, sans config.
   *
   * @returns entrées `{ name, config? }` à charger, dans l'ordre.
   */
  private resolveModuleEntries(): {
    name: string;
    config?: Record<string, unknown> | undefined;
  }[] {
    // Gating `policy:"dev"` sur le MODE RUNTIME (NODE_ENV-aware) — un conteneur
    // staging (NODE_ENV=production) droppe bien les modules dev. Le gating fin par
    // environnement de déploiement passe par `when(config)` (axe appEnvironment).
    const isProd = this.isProductionRuntime();
    // Dérogation explicite au gating `policy:"dev"` — pour éprouver un runtime de
    // production AVEC les modules de banc (suite d'intégration, diagnostic « pourquoi
    // ce module manque »). Lue ici et nulle part ailleurs ; jamais silencieuse (cf
    // le WARNING par module ci-dessous) ; sans effet hors production.
    const devModulesForced =
      isProd && devModulesLoaded(isProd, process.env[FORCE_DEV_MODULES_ENV]);
    // 🔴 La DÉCISION vit dans `gateModuleManifest`, pas ici : `nodefony doctor
    // --env production` la rejoue à froid pour dire ce qui disparaîtra là-bas.
    // Deux copies de la règle divergeraient, et le diagnostic cesserait de
    // décrire le boot qu'il prétend prédire.
    const outcome = gateModuleManifest(this.options.modules, {
      isProduction: isProd,
      forceDevModules: devModulesForced,
      config: this.options,
    });
    // Reset (défensif si rappelée) : les skips motivés sont re-collectés à chaque
    // résolution — sinon un double appel dupliquerait les entrées du bilan.
    this.modulesGated = null;
    for (const gated of outcome.gated) {
      this.recordModuleGated(gated.module, gated.reason);
    }
    for (const name of outcome.derogated) {
      // Dérogation DEMANDÉE : on charge, on le CRIE, et on arme l'auto-arrêt.
      // Un module de banc dans un runtime de production est une surface
      // offerte — que personne ne doit découvrir en lisant les routes.
      this.log(
        `module "${name}" (policy "dev") chargé en PRODUCTION sur ` +
          `${FORCE_DEV_MODULES_ENV}=1 — dérogation explicite, à ne jamais poser sur un déploiement réel`,
        "WARNING",
        "KERNEL",
      );
      this.armDevModulesSelfStop();
    }
    return outcome.entries;
  }

  /**
   * Enregistre un module volontairement non chargé (gating `policy`/`when`) avec
   * sa raison — surfacé par le bilan de boot ({@link getBootReport}). Lazy : 0
   * allocation si rien n'est gaté.
   *
   * @param module - nom d'entrée du manifeste.
   * @param reason - raison lisible du non-chargement.
   */
  private recordModuleGated(module: string, reason: string): void {
    (this.modulesGated ??= []).push({ module, reason });
    this.log(`MODULE GATED : ${module} — ${reason}`, "DEBUG");
  }

  /**
   * Arme l'auto-arrêt d'un runtime de production ayant dérogé au gating des modules
   * de développement (cf {@link FORCE_DEV_MODULES_ENV}). Idempotent : une seule
   * minuterie, quel que soit le nombre de modules concernés.
   *
   * **L'échéance est ANNONCÉE, deux fois.** Un arrêt temporisé qui surprend est pire
   * que pas de garde-fou : il coupe un banc de charge au milieu d'une mesure, et le
   * journal qu'on relira ensuite accusera le code. On dit donc l'échéance au
   * démarrage — avec le moyen de l'allonger — puis on prévient avant de tomber, et
   * l'arrêt lui-même en donne la raison. Les minuteries sont `unref` : elles
   * n'empêchent jamais une sortie naturelle.
   */
  private armDevModulesSelfStop(): void {
    if (this.devModulesStopTimer) return;
    const ttl = resolveDevModulesTtlMs(process.env);
    const minutes = Math.round(ttl / 60_000);
    this.log(
      `runtime en DÉROGATION (modules dev en production) — arrêt automatique dans ` +
        `${minutes} min. Allonger : ${FORCE_DEV_MODULES_TTL_ENV}=<minutes> ` +
        `(plafond ${Math.round(FORCE_DEV_MODULES_TTL_MAX_MS / 60_000)} min, jamais désarmé)`,
      "WARNING",
      "KERNEL",
    );
    const notice = ttl - 5 * 60_000;
    if (notice > 0) {
      setTimeout(() => {
        this.log(
          `arrêt automatique dans 5 min (dérogation ${FORCE_DEV_MODULES_ENV}) — ` +
            `termine ta mesure ou relance avec ${FORCE_DEV_MODULES_TTL_ENV} plus haut`,
          "WARNING",
          "KERNEL",
        );
      }, notice).unref();
    }
    this.devModulesStopTimer = setTimeout(() => {
      this.log(
        `arrêt automatique : ce runtime tournait en production avec des modules ` +
          `"policy: dev" (${FORCE_DEV_MODULES_ENV}=1). Ce n'est pas une panne — c'est la ` +
          `garde qui empêche une dérogation de banc de survivre à un déploiement`,
        "CRITIC",
        "KERNEL",
      );
      void this.terminate(0);
    }, ttl);
    this.devModulesStopTimer.unref();
  }

  /**
   * Charge en série les modules résolus par {@link resolveModuleEntries} via
   * `loadModule` (import dynamique → lazy : un module hors liste n'est jamais
   * importé), puis applique la config colocalisée (`use(name, config)`) de
   * chaque entrée. Branché à `onPreRegister` par {@link loadApp} si un manifeste
   * `config.modules` est présent. Seul orchestrateur du chargement de modules.
   *
   * Avant le premier `import()`, le `package.json` de chaque entrée est lu UNE
   * fois ({@link readManifestPackages}) et sert deux gardes : le run allégé
   * d'une commande de module ({@link applyLightRun}, ADR-0032) puis l'ordre des
   * fournisseurs de magasins ({@link assertStoreProvidersFirst}).
   */
  private async loadModulesFromManifest(): Promise<void> {
    let entries = this.resolveModuleEntries();
    const packages = await this.readManifestPackages(entries);
    if (packages !== null) {
      const kept = this.applyLightRun(packages);
      this.assertStoreProvidersFirst(kept);
      if (kept !== packages) entries = kept.map((p) => p.entry);
    }
    for (const entry of entries) {
      try {
        const mod = await this.loadModule(entry.name);
        if (entry.config) {
          // Config colocalisée (`use(name, config)`) : deep-merge sous la config
          // DEFAULT du module fraîchement chargé, AVANT sa validation Zod
          // (`onKernelRegister`), et RETENUE — c'est elle qu'un `module-<nom>`
          // d'un autre module ne doit pas contredire en silence (#291).
          mod.applyAppConfig(entry.config);
          this.log(`MODULE CONFIG (use) : ${entry.name}`, "DEBUG");
        }
      } catch (error) {
        // Résilience PAR-ENTRÉE : un module du manifeste introuvable/périmé
        // (`import()` qui throw « Cannot find package », typiquement un dist
        // racine périmé après pull/merge) ne doit PAS interrompre le chargement
        // des modules SUIVANTS (sinon 1 module masque N autres en silence). On
        // collecte l'échec (verdict de boot) et on continue. La vraie criticité
        // est tranchée en aval par le garde-fou 0-serveur (`onPostReady`) : si un
        // module manquant casse les serveurs → boot `unhealthy` → exit non-zéro.
        const msg = error instanceof Error ? error.message : String(error);
        this.log(
          `MODULE LOAD: échec non bloquant (fail-soft) de "${entry.name}" — ${msg}`,
          "WARNING",
        );
        this.recordBootFailure({
          module: entry.name,
          reason: msg,
          phase: "load",
        });
      }
    }
  }

  /**
   * Lit le `package.json` de chaque entrée retenue, en parallèle, sans rien
   * importer — l'objet brut, que deux gardes analysent.
   *
   * Rien n'est lu quand aucune garde n'a de question à poser : un manifeste à
   * moins de deux entrées n'a pas d'ordre à contrôler, et seul le run d'une
   * commande de module a des modules à écarter. Coût MESURÉ de la lecture :
   * **1,97 ms** (médiane de 7 passes) pour les 17 modules de ce dépôt, **une
   * fois au boot** — zéro coût par requête, rien de retenu après le chargement.
   *
   * @param entries - entrées résolues, dans l'ordre de chargement.
   * @returns chaque entrée avec son `package.json` (`null` s'il est introuvable),
   *   au même rang — ou `null` si aucune garde n'a besoin de lire.
   */
  private async readManifestPackages(
    entries: IModuleEntry[],
  ): Promise<IManifestPackage[] | null> {
    if (entries.length < 2 && this.requestedModuleCommand === null) {
      return null;
    }
    return Promise.all(
      entries.map(async (entry) => ({
        entry,
        pkg: await readModulePackage(this.path, entry.name),
      })),
    );
  }

  /**
   * Applique le run allégé d'une commande de module (ADR-0032) : les modules
   * déclarés `servesTraffic` ne sont pas chargés, sauf si un module retenu
   * déclare la commande demandée dans son `nodefony.loadAllModulesFor`. La décision vit
   * dans `moduleGating.ts#gateLightRun` ; ici, on l'applique et on la consigne
   * au bilan de démarrage, comme un module `policy: "dev"`.
   *
   * @param packages - entrées retenues et leur `package.json`, dans l'ordre.
   * @returns les entrées à charger — le MÊME tableau si rien n'est écarté.
   */
  private applyLightRun(packages: IManifestPackage[]): IManifestPackage[] {
    this.lightRunGated = null;
    const command = this.requestedModuleCommand;
    if (command === null) return packages;
    const outcome = gateLightRun(
      packages.map((p) => p.entry),
      packages.map((p) => parseRunManifest(p.pkg)),
      command,
    );
    if (outcome.gated.length === 0) return packages;
    this.lightRunGated = [];
    for (const gated of outcome.gated) {
      this.recordModuleGated(gated.module, gated.reason);
      this.lightRunGated.push(gated.module);
    }
    const kept = new Set(outcome.entries);
    return packages.filter((p) => kept.has(p.entry));
  }

  /**
   * Refuse un manifeste où un fournisseur de magasins **durables** (un ORM) est
   * déclaré APRÈS le module qui les consomme.
   *
   * Contrôlé AVANT le premier `import()` : une fois `@nodefony/security` démarré
   * sans son ORM, il est trop tard — ses magasins sont déjà retombés en mémoire,
   * le serveur écoute, et il sert du trafic sans jetons, sans passkeys, sans
   * audit ni second facteur, pour la seule trace d'un `WARNING` au boot.
   *
   * Pourquoi c'est fatal partout, et pas seulement en production : l'ordre du
   * manifeste ne dépend d'aucun environnement. Ce n'est pas une infra absente
   * qu'on tolère en développement, c'est une ligne écrite au mauvais rang, que
   * déplacer répare. Continuer ferait perdre la demi-heure qu'on passe à
   * chercher pourquoi une session ne survit pas à un redémarrage.
   *
   * Contrôlé APRÈS le run allégé : un module écarté ne fournit ni ne consomme
   * rien dans ce run.
   *
   * @param packages - entrées qui seront chargées et leur `package.json`, dans
   *   l'ordre de chargement.
   * @throws {BootConfigurationError} quand l'ordre condamne les magasins durables.
   */
  private assertStoreProvidersFirst(
    packages: readonly IManifestPackage[],
  ): void {
    if (packages.length < 2) return;
    const fault = findStoreOrderFault(
      packages.map((p) => ({
        name: p.entry.name,
        manifest: parseStoreManifest(p.pkg),
      })),
    );
    if (!fault) return;
    throw new BootConfigurationError(
      `Démarrage refusé — manifeste "modules" : ${storeOrderFaultMessage(fault)}`,
    );
  }

  /**
   * Déclare la commande de MODULE demandée sur la ligne de commande, avant le
   * démarrage : son run sera allégé des modules déclarés `servesTraffic`
   * (ADR-0032). Appelée par `CliKernel` sur le seul NOM lu dans `argv` — le
   * profil de la commande n'est connu qu'après le chargement, d'où la garde
   * {@link assertLightRunFits}.
   *
   * @param command - le nom demandé (`app:worker`, `orm:migrate`…).
   */
  setRequestedModuleCommand(command: string): void {
    this.requestedModuleCommand = command;
  }

  /**
   * Ce module a-t-il été écarté à dessein de ce run — par sa politique, sa
   * condition `when(config)` ou le run allégé d'une commande de module ?
   *
   * Pour le code qui dépend d'un autre module et doit alors SE TAIRE : le
   * recenseur d'une page front, appelé au démarrage d'un worker, n'a rien à
   * enregistrer quand `@nodefony/frontend` n'est pas chargé — ce n'est pas une
   * panne. Fiable une fois les modules chargés (`onPreRegister` passé) ; avant,
   * rien n'est encore écarté.
   *
   * @param name - le nom d'entrée du manifeste (`"@nodefony/frontend"`).
   * @returns `true` si le module a été écarté, `false` s'il est chargé, absent
   *   du manifeste, ou en échec de chargement (`getBootReport().modulesSkipped`).
   */
  isModuleGated(name: string): boolean {
    return this.modulesGated?.some((g) => g.module === name) ?? false;
  }

  /**
   * Les modules écartés par le run allégé de la commande demandée, ou `null`
   * si le run charge tout.
   *
   * @returns les noms d'entrée écartés (`servesTraffic`), dans l'ordre.
   */
  getLightRunGated(): readonly string[] | null {
    return this.lightRunGated;
  }

  /**
   * Refuse un run allégé dont la commande résolue sert du trafic (ADR-0032, D2).
   *
   * Le run a été allégé sur le NOM de la commande, avant le chargement ; son
   * profil, appliqué à sa résolution, dit qu'elle servira du trafic — sans les
   * modules écartés. Démarrer livrerait un serveur amputé. Appelée par
   * `CliKernel` juste après la résolution, avant toute phase que la commande
   * attend.
   *
   * @throws {BootConfigurationError} (code 78) en nommant la commande, les
   *   modules écartés et le `package.json` qui doit la déclarer.
   */
  assertLightRunFits(): void {
    const gated = this.lightRunGated;
    const command = this.command;
    if (gated === null || command === null) return;
    if (!runWillServeTraffic(this.runProfile, command)) return;
    let packageJson: string | null = null;
    for (const mod of Object.values(this.modules)) {
      if (mod.commands[command.name] === command) {
        packageJson = path.join(mod.path, "package.json");
        break;
      }
    }
    throw new BootConfigurationError(
      lightRunRefusal(command.name, gated, packageJson),
    );
  }

  /**
   * Configuration figée d'un module et sa liste blanche de surcharge, par nom
   * de paquet (`"@nodefony/http"`).
   *
   * @param packageName - nom du paquet du module
   * @returns l'entrée, ou `undefined` si le module est inconnu ou si le kernel
   *   n'a pas encore atteint la fin de `onReady`
   */
  getModuleConfigEntry(packageName: string): IModuleConfigEntry | undefined {
    return this.configRegistry?.[packageName];
  }

  /**
   * Remplace la configuration FIGÉE d'un module par une nouvelle, déjà gelée —
   * la seule façon de la changer après `onReady` (édition à chaud en
   * développement). Les requêtes suivantes la voient ; une requête en cours
   * garde celle qu'elle a lue.
   *
   * @param mod - le module dont la configuration change
   * @param options - la nouvelle configuration (cf. `withResolvedPath`)
   */
  replaceModuleOptions(mod: Module, options: Record<string, unknown>): void {
    mod.options = options;
    const packageName = mod.getModuleName();
    if (this.configRegistry !== null && packageName) {
      this.configRegistry[packageName] = {
        options,
        overlaySchema: mod.overlaySchema,
      };
    }
  }

  /**
   * Instancie un module et l'enregistre dans `kernel.modules[name]`. Appelle `initialize(this)`
   * sur le module si défini (équivalent constructeur async).
   *
   * @param Mod - constructeur du module (extends `Module`).
   * @param args - arguments additionnels (après `kernel, path, options` par défaut).
   * @returns instance du module enregistrée.
   */
  async addModule(Mod: ModuleConstructor, ...args: unknown[]): Promise<Module> {
    const mod = new Mod(this, ...args);
    this.modules[mod.name] = mod;
    if (this.pendingModuleAddLogs) {
      this.pendingModuleAddLogs.push(mod.name);
    } else {
      this.log(`MODULE ADD : ${mod.name}`, "INFO");
    }
    if (mod.init) {
      this.log(`MODULE INITIALIZE : ${mod.name}`, "DEBUG");
      // Garde de boot : timeout + politique selon la criticité du module.
      const init = mod.init.bind(mod);
      await this.guardInitialize(
        () => init(this),
        mod.name,
        (mod.constructor as typeof Module).critical,
      );
      //await this.fireAsync("onInitialize", mod);
    }

    return mod;
  }

  /**
   * Module enregistré sous ce nom.
   *
   * @param name - clé du module (`kernel.modules`)
   * @returns le module, ou `undefined` s'il n'est pas enregistré.
   */
  getModule(name: string): Module | undefined {
    return this.modules[name];
  }
  getModules(): Record<string, Module> {
    return this.modules;
  }

  /**
   * Applique les overrides de config inter-modules (clés `Module-<name>` /
   * `module-<name>` dans les options d'un module — typiquement l'app qui
   * reconfigure un autre module) en itérant TOUS les modules enregistrés.
   *
   * Appelé par {@link preRegister} ENTRE `onPreRegister` (tous les modules sont
   * alors enregistrés via `@modules`/`loadApp`) et `onRegister` (où les modules
   * valident + gèlent leur config Zod dans `onKernelRegister`). Corrige la dette
   * d'ordering : l'override était auparavant posé à `onPreBoot` (après la
   * validation) → silencieusement ignoré par tout module qui fige sa config tôt
   * (redis, realtime…). Désormais il précède la validation, qui le voit.
   *
   * Ordre d'application = ordre d'insertion dans `this.modules` (app chargée en
   * premier → configure les modules avant qu'ils ne se valident). Idempotent.
   */
  private applyModuleConfigOverrides(): void {
    for (const mod of Object.values(this.modules)) {
      mod.readOverrideModuleConfig();
    }
    // Override env générique `NF__<MODULE>__<CHEMIN>` APRÈS le merge de l'app
    // (précédence ADR-0006 D5 : env > app) et AVANT la validation Zod du module.
    this.applyEnvConfigOverrides();
  }

  /**
   * Applique les overrides de config par variable d'environnement générique
   * `NF__<MODULE>__<CHEMIN…>` (ADR-0006 D3) sur la config de chaque module ciblé.
   *
   * Résolu 1× au boot (hors hot path). La surcharge est déposée sur
   * `module.options` → elle sera validée par le schéma Zod du module à
   * `onKernelRegister` (fail-closed si invalide). Un module ou un chemin
   * introuvable est SIGNALÉ (WARNING) sans bloquer le boot — jamais de clé
   * fantôme silencieuse. Les valeurs de chemins « secrets » sont rédigées au log.
   */
  private applyEnvConfigOverrides(): void {
    const schemaDe = (m: Module): unknown => this.bootSchemaOf(m);
    // Raccourcis déclarés DANS le schéma (`.meta({ env: "NF_REDIS_HOST" })`)
    // d'abord, `NF__…` ensuite. Même pose (conversion guidée par le schéma),
    // même validation Zod du module : une valeur fausse arrête le démarrage.
    // Les deux visant le MÊME champ, c'est une ambiguïté (cf plus bas).
    const shortcutTargets = new Map<string, string>();
    for (const mod of Object.values(this.modules)) {
      const applied = applyEnvShortcuts(
        mod.options,
        schemaDe(mod),
        process.env,
      );
      for (const s of applied) {
        shortcutTargets.set(
          `${mod.name}\u0000${s.path.join(".").toLowerCase()}`,
          s.env,
        );
        this.log(
          `Env ${s.env} → ${mod.name}.${s.path.join(".")} = ` +
            (s.secret
              ? "«***»"
              : JSON.stringify(readResolvedPath(mod.options, s.path))),
          "INFO",
        );
      }
    }
    const overrides = parseNfEnvOverrides(process.env);
    for (const ov of overrides) {
      const matches = this.findModulesBySegment(ov.moduleSeg);
      if (matches.length > 1) {
        // Deux modules s'écrivent pareil (`foo-bar` et `foo_bar`, `@a/http` et
        // `@b/http`) : poser la valeur sur le premier venu, c'est deviner — et
        // l'ordre de chargement déciderait en silence quel module est réglé.
        this.log(
          `Override env ignoré : ${ov.envKey} désigne ${matches.length} modules ` +
            `(${matches.map((m) => m.name).join(", ")}) — régler celui voulu par sa config`,
          "WARNING",
        );
        continue;
      }
      const mod = matches[0];
      if (!mod) {
        const suggestion = closestMatch(ov.moduleSeg, this.moduleSegments());
        this.log(
          `Override env ignoré : module "${ov.moduleSeg}" introuvable (${ov.envKey})` +
            (suggestion ? ` — vouliez-vous dire « ${suggestion} » ?` : ""),
          "WARNING",
        );
        continue;
      }
      // Le même champ réglé par un nom court ET par `NF__…` : deux valeurs
      // pour un réglage. En production, on ne devine pas laquelle l'exploitant
      // voulait — refus. En développement, c'est le geste d'un banc (le `.env`
      // pose le nom court, la mesure fait varier le réglage en `NF__…`) :
      // `NF__…` gagne, et on le DIT fort.
      const shortcut = shortcutTargets.get(
        `${mod.name}\u0000${ov.path.join(".").toLowerCase()}`,
      );
      if (shortcut !== undefined) {
        const both = `${shortcut} et ${ov.envKey} règlent tous deux ${mod.name}.${ov.path.join(".")}`;
        if (this.environment === "production") {
          throw new BootConfigurationError(
            `${both} — n'en poser qu'une (le nom court est le contrat de production).`,
          );
        }
        this.log(
          `⚠ ${both} — ${ov.envKey} l'emporte en développement ; en production, le démarrage serait REFUSÉ.`,
          "WARNING",
          "CONFIG",
        );
      }
      // La chaîne BRUTE voyage jusqu'ici : c'est au moment de poser la valeur
      // qu'on découvre le type attendu (le défaut du schéma, déjà en place), et
      // la devinette de `coerceEnvValue` s'y corrige — `TRUSTPROXY=1` doit
      // devenir `true`, pas `Number(1)` que le Zod refuse.
      // Le SCHÉMA du module accompagne la valeur : une clé déclarée mais sans
      // défaut n'existe pas dans `options`, et la résolution par les seules clés
      // présentes la refusait — pour un réglage pourtant déclaré, documenté et
      // lu. Un module qui ne publie pas de schéma retrouve exactement le
      // comportement d'avant (`configSchema()` rend `null`).
      const applied = applyResolvedPath(
        mod.options,
        ov.path,
        ov.value,
        ov.raw,
        schemaDe(mod),
      );
      if (applied) {
        // Journaliser la valeur RÉELLEMENT posée, jamais la devinette : un
        // journal qui affiche autre chose que ce que porte la config est le
        // genre de piste qu'on suit une heure.
        const appliedValue = readResolvedPath(mod.options, ov.path);
        const shown = pathLooksSecret(ov.path)
          ? "«***»"
          : redactUrlCredentials(JSON.stringify(appliedValue));
        this.log(
          `Override env: ${mod.name}.${ov.path.join(".")} = ${shown}`,
          "INFO",
        );
      } else {
        this.log(
          `Override env ignoré : chemin "${ov.path.join(".")}" inconnu sur ${mod.name} (${ov.envKey})` +
            resolveFailureHint(mod.options, ov.path, schemaDe(mod)),
          "WARNING",
        );
      }
    }
  }

  /**
   * Schémas de configuration des modules, calculés UNE fois pour tout le
   * démarrage — `null` hors de cette fenêtre (lazy, libéré après
   * {@link warnReservedConfigKeys}).
   *
   * `configSchema()` rend `z.toJSONSchema(…)` : zod ne garde rien entre deux
   * appels, et le démarrage le demandait déjà plusieurs fois par module
   * (raccourcis, chaque `NF__…`, clés réservées) — ~10 ms et ~140 Ko jetés
   * par passe sur les modules du framework.
   */
  private bootSchemas: Map<Module, unknown> | null = null;

  /**
   * Le schéma d'un module, quand il en publie un — jamais une hypothèse.
   *
   * `configSchema()` est une méthode de `Module`, mais rien ne garantit qu'un
   * module l'ait : un paquet tiers, un module ancien ou un objet de banc
   * peuvent n'être que compatibles de forme. Appeler à l'aveugle ferait tomber
   * le BOOT sur une amélioration de confort — le pire échange possible.
   *
   * @param m - le module.
   * @returns son JSON Schema, ou `undefined`.
   */
  private bootSchemaOf(m: Module): unknown {
    this.bootSchemas ??= new Map();
    if (this.bootSchemas.has(m)) return this.bootSchemas.get(m);
    const f = (m as unknown as { configSchema?: unknown }).configSchema;
    const schema =
      typeof f === "function"
        ? ((f as () => unknown).call(m) ?? undefined)
        : undefined;
    this.bootSchemas.set(m, schema);
    return schema;
  }

  /**
   * Filet « clé réservée » : avertit au BOOT quand une application a posé une clé de
   * config marquée `reserved` (inerte — son levier vit ailleurs) à une valeur
   * non-défaut. C'est le pendant runtime du drapeau que Studio se contente de griser :
   * sans lui, une clé réservée écrite reste un silence total (l'app croit régler un
   * comportement, rien ne se produit, rien ne le dit). Symétrique du signalement des
   * chemins env inconnus ({@link applyEnvConfigOverrides}).
   *
   * Générique — 0 `if` par module : le JSON Schema (`Module.configSchema()`, avec les
   * flags `.meta()`) et la config résolue suffisent. Un module non migré (schéma
   * `null`) est ignoré. Appelé 1× après `onRegister` (options validées) → hors hot
   * path ; le message inclut la `description` du champ, qui nomme la remplaçante.
   */
  private warnReservedConfigKeys(): void {
    for (const mod of Object.values(this.modules)) {
      const schema = this.bootSchemaOf(mod);
      if (!schema) continue;
      const hits = findSetReservedKeys(schema, mod.options);
      for (const hit of hits) {
        this.log(
          `Clé de config RÉSERVÉE posée sans effet : ${mod.name}.${hit.path} ` +
            `est inerte.${hit.description ? " " + hit.description : ""}`,
          "WARNING",
          "CONFIG",
        );
      }
    }
    // Fin de la fenêtre de démarrage : les schémas ne servent plus, on les rend.
    this.bootSchemas = null;
  }

  /**
   * Résout un segment de nom de module (minuscule, issu d'un `NF__<MODULE>__…`)
   * vers son instance, par {@link envModuleSegment} (`security` →
   * `@nodefony/security`, `sms_free_mobile` → `sms-free-mobile`).
   *
   * @param seg - segment module normalisé (minuscule).
   * @returns les modules correspondants — plus d'un est une ambiguïté.
   */
  private findModulesBySegment(seg: string): Module[] {
    const out: Module[] = [];
    for (const name in this.modules) {
      const mod = this.modules[name];
      if (mod !== undefined && envModuleSegment(name) === seg) out.push(mod);
    }
    return out;
  }

  /**
   * Segments de tous les modules chargés, tels qu'un `NF__<MODULE>__…` les
   * écrit. Sert au « vouliez-vous dire » quand le segment d'un override ne
   * résout pas — un nom qu'on peut réellement poser.
   *
   * @returns la liste des segments (ex. `security`, `sms_free_mobile`).
   */
  private moduleSegments(): string[] {
    const out: string[] = [];
    for (const name in this.modules) {
      const seg = envModuleSegment(name);
      if (isAddressableModuleSegment(seg)) out.push(seg);
    }
    return out;
  }

  /**
   * Valide la config de l'app au boot via le schéma fourni par l'app, si présent.
   *
   * Convention générique (le core ne dépend PAS de Zod) : si l'entrée de l'app
   * (`dist/index.js`) exporte une fonction `validateConfig`, le Kernel l'exécute sur
   * la config résolue de l'app (`app.options`) — l'app porte le schéma + la dépendance
   * Zod. Absent → étape sautée (rétro-compatible avec une app sans schéma). L'import
   * est déjà résolu par `loadModule` (cache ESM) → coût négligeable, hors hot path.
   *
   * @throws si le validateur de l'app rejette la config (message agrégé).
   */
  private async validateAppConfig(): Promise<void> {
    const entry = this.resolveAppEntry();
    if (entry === null) {
      return;
    }
    const mod = (await import(toImportSpecifier(entry))) as {
      validateConfig?: (options: unknown) => void;
    };
    mod.validateConfig?.(this.app?.options);
  }

  /**
   * Construit le contexte d'environnement (`ctx`) passé au descripteur
   * {@link defineConfig} d'une app moderne. `runtimeEnv` = `NODE_ENV` normalisé
   * (`dev`→`development`, conserve `test`/`production`) — granularité que le ctx
   * expose (`isTest`), DISTINCTE du collapse dev/prod de {@link resolveRuntimeEnv}
   * (gating moteur : un staging tourne « comme prod »). `appEnv` = axe déploiement
   * libre (`APP_ENV`/`NF_ENV`). `process.env` est déjà peuplé par `loadEnv`
   * (bin/nodefony) avant le boot → lecture sûre ici.
   *
   * @param env - catalogue env typé exposé par l'app (`export const env = defineEnv(…)`) ;
   *   `undefined` (app legacy / pas de catalogue) → `process.env` brut.
   * @returns contexte d'environnement pour `descriptor.resolve(ctx)`.
   */
  private buildConfigContext(env?: unknown): ConfigContext {
    // ⚠️ MÊME défaut que le moteur, obligatoirement : ce contexte est celui que
    // reçoit la config de l'application (`defineConfig((ctx) => …)`). S'il
    // désignait un autre mode que le kernel, l'application serait configurée
    // pour un environnement et exécutée dans un autre — sans qu'aucune erreur
    // ne le dise. C'est précisément la divergence que la source unique ferme.
    const raw =
      process.env.NODE_ENV ||
      this.cli?.environment ||
      DEFAULT_ENGINE_ENVIRONMENT;
    const runtimeEnv = raw === "dev" ? "development" : raw;
    const appEnv = process.env.APP_ENV || process.env.NF_ENV || runtimeEnv;
    return {
      env: (env ?? process.env) as ConfigContext["env"],
      infra: this.infra,
      appEnv,
      runtimeEnv,
      isProd: runtimeEnv === "production",
      isDev: runtimeEnv === "development",
      isTest: runtimeEnv === "test",
      // La MÊME entrée que le gating (`isProductionRuntime`) : comparer
      // `runtimeEnv` brut déclarait, sous `NODE_ENV=staging`, le connecteur
      // d'un module que le gating écartait.
      devModules: devModulesLoaded(
        this.isProductionRuntime(),
        process.env[FORCE_DEV_MODULES_ENV],
      ),
    };
  }

  /**
   * Famille STORE du noyau, par composition : infra déclarée mémoïsée et registre
   * des résolutions ({@link KernelStores}). Allouée au constructeur — deux
   * emplacements `null` tant que personne ne lit.
   */
  private readonly stores = new KernelStores();

  /**
   * Infra déclarée (`database`/`cache`/`logs`) résolue depuis
   * `process.env` (modèle « infra déclarée »). Calcul 1 fois, mémoïsé —
   * consommé par le ctx `defineConfig` (`ctx.infra`) et par les briques dont
   * le store vaut `"auto"` (`resolveAutoStore`). Délégué à {@link KernelStores.infra}.
   *
   * @throws Error au premier accès si `NF_DATABASE_URL` a un scheme non
   *   supporté (fail-loud : jamais de repli sqlite silencieux).
   */
  get infra(): IInfra {
    return this.stores.infra;
  }

  /**
   * Résolutions EFFECTIVES des stores de persistance capturées au boot — la
   * vérité vécue (replis annoncés inclus). Alimente `/nodefony/kernel/api/stores`
   * et l'écran Studio « Stores ». Vide si aucune brique n'a encore résolu.
   */
  get storeResolutions(): IStoreResolution[] {
    return this.stores.storeResolutions;
  }

  /**
   * Enregistre la résolution effective d'une brique (idempotent par `brick`).
   * La provenance est dérivée de `configured` : la sentinelle `"auto"` ⇒
   * `"infra"` (résolu depuis l'infra déclarée), un backend nommé ⇒ `"explicit"`.
   *
   * @param resolution - triplet brique/configuré/résolu + raison + nature
   *   ({@link IStoreResolution} sans `provenance`, dérivée ici).
   */
  registerStoreResolution(
    resolution: Omit<IStoreResolution, "provenance">,
  ): void {
    this.stores.registerStoreResolution(resolution);
  }

  /**
   * Tranche le cas « deux paquets `nodefony` dans ce process » : AVERTIT en
   * développement, REFUSE de démarrer PARTOUT AILLEURS — `production`, mais
   * aussi `test` et `staging`, que {@link resolveRuntimeEnv} collapse sur le
   * même mode moteur.
   *
   * Appelée à DEUX instants, parce qu'une copie surnuméraire peut arriver par
   * deux chemins distincts : l'APPLICATION l'apporte à son import
   * ({@link loadApp}), ou un MODULE du manifeste l'apporte au sien
   * (`onPreRegister`, plus tard) — ce second cas couvre « deux versions dans
   * l'arbre npm » et « monorepo », soit deux des trois causes que le message
   * nomme. Un seul point de contrôle les laissait passer. L'appel est
   * idempotent sur le NOMBRE de copies vues : le second passage ne réémet rien
   * si rien n'a changé.
   *
   * 🔴 POURQUOI CE N'EST PAS LE MÊME ARBITRAGE DES DEUX CÔTÉS. La règle du
   * dépôt est fail-soft sur la DISPONIBILITÉ, fail-loud sur la DÉGRADATION —
   * et sous dualité c'est la dégradation qui l'emporte, silencieusement. Chaque
   * copie a ses classes, son contexte de requête ({@link RequestContext}) et
   * ses registres d'injection ; {@link Service} teste `container instanceof
   * Container`, test qui échoue d'une copie à l'autre, si bien qu'un service
   * construit à la frontière JETTE le container reçu et s'en fabrique un vide.
   * Mesuré sur ce dépôt : 11 modules sur 17 chargés, 5 écartés en fail-soft
   * — dont `@nodefony/http` (aucun serveur ne monte) et `@nodefony/security`
   * (l'application sert alors SANS pare-feu, et rien ne le dit).
   *
   * En développement, celui qui lance lit son journal et a besoin de son
   * serveur : on démarre, en nommant les deux chemins. En production, personne
   * ne lit les avertissements et ce qui tombe est la sécurité : démarrer
   * reviendrait à servir du trafic sur une application amputée en silence.
   *
   * Ce que ce refus ne fait PAS : recoller les deux copies. Partager le kernel
   * par le registre global ferait démarrer une application dont l'identité de
   * requête reste invisible à la moitié des modules — une dégradation plus
   * difficile à voir que celle qu'on aurait corrigée. On détecte et on dit.
   *
   * @throws {BootConfigurationError} hors développement (`test` et `staging`
   *   compris), quand le process porte plus d'une copie du paquet.
   */
  private assertSinglePackageInstance(): void {
    // Chemin normal (une seule copie) : un test de longueur, rien d'alloué.
    const seen = listPackageInstances().length;
    if (seen <= this.reportedPackageInstances) return;
    this.reportedPackageInstances = seen;
    const report = packageDualityReport();
    if (!report) return;
    this.packageDualityVerdict(report);
  }

  /**
   * Applique le verdict de dualité à un constat déjà établi : AVERTIR en
   * développement, REFUSER partout ailleurs.
   *
   * Extrait de {@link assertSinglePackageInstance} parce que la dualité se
   * constate par DEUX voies qui ne se recouvrent pas. Le registre d'instances
   * compte les copies — mais une copie ANTÉRIEURE à son introduction ne s'y
   * inscrit pas, et reste donc invisible. Pour celle-là, le seul signal est un
   * descripteur de configuration portant une marque étrangère
   * ({@link isForeignDescriptor}). Les deux constats méritent le même verdict :
   * sans cela, une copie ancienne côté application démarrerait en production
   * quand une copie récente y serait refusée — l'arbitrage dépendrait de la
   * version de ce qui casse, ce qui n'a aucun sens.
   *
   * @param report - le constat, destiné à un humain, à faire porter au verdict.
   * @throws {BootConfigurationError} hors développement.
   */
  private packageDualityVerdict(report: string): void {
    const mode = this.resolveRuntimeEnv(this.cli?.environment);
    if (mode === "development") {
      this.log(report, "WARNING");
      return;
    }
    // Le mode nommé DOIT être celui qu'on a constaté, pas « production » écrit
    // d'avance : `resolveRuntimeEnv` fait un COLLAPSE (tout ce qui n'est pas
    // « dev » tourne comme la production — `staging`, et `test` aussi). Un
    // message qui annonce « en production » à qui lançait sa suite de tests
    // envoie chercher un déploiement qui n'existe pas.
    const nodeEnv = process.env.NODE_ENV;
    const finding = nodeEnv
      ? `mode runtime \`${mode}\` (NODE_ENV=${nodeEnv})`
      : `mode runtime \`${mode}\``;
    throw new BootConfigurationError(
      `Démarrage refusé — ${finding} — ${report}\n` +
        "En développement l'application démarrerait avec un avertissement. " +
        "Ici elle servirait du trafic — ou rendrait des tests verts — en ayant " +
        "silencieusement écarté des modules, le pare-feu compris. Corriger le " +
        "décor, pas le message.",
    );
  }

  /**
   * Résout les options brutes de l'app. App moderne (`export default defineConfig(…)`)
   * → `raw` est un descripteur {@link AppConfigDescriptor} (le symbole de marque
   * survit au spread d'options de `Service`) → résolu avec `ctx` (deep-merge des
   * défauts framework + validation Zod intégrée à `resolve`). App legacy → objet de
   * config retourné tel quel (validé séparément par son export `validateConfig`).
   *
   * @param raw - export par défaut de l'app (descripteur ou objet de config).
   * @param ctx - contexte d'environnement ({@link buildConfigContext}).
   * @returns options résolues + `wasDescriptor` (pilote le fallback de validation).
   */
  private resolveAppOptions(
    raw: unknown,
    ctx: ConfigContext,
  ): {
    options: TypeKernelOptions;
    wasDescriptor: boolean;
    origin: AppConfigOrigin;
  } {
    if (isConfigDescriptor(raw)) {
      // Descripteur : merge défauts framework + validation Zod DANS resolve (Lot 1).
      const options = raw.resolve(ctx) as TypeKernelOptions;
      this.surfaceAppEnvOverrides(options);
      return { options, wasDescriptor: true, origin: "descriptor" };
    }

    // 🔴 DESCRIPTEUR ÉTRANGER — on DÉMARRE, on ne refuse pas.
    //
    // Deux paquets `nodefony` dans le process : la marque posée par l'un est
    // illisible à l'autre. Mais l'objet EST un descripteur — il porte son
    // `resolve(ctx)` —, et la seule chose qui manquait était de le reconnaître.
    // Le refuser reviendrait à empêcher une application parfaitement valide de
    // démarrer pour un détail d'identité de symbole : c'est la panne que ce code
    // existe pour éviter, pas à reproduire poliment.
    //
    // Ce qu'on perd en l'acceptant, et pourquoi c'est tolérable : `resolve` vient
    // de l'AUTRE copie, donc ses défauts et son schéma Zod sont ceux de SA
    // version. Entre deux versions proches c'est sans effet ; entre deux versions
    // éloignées, un champ peut manquer ou être validé autrement. D'où
    // l'AVERTISSEMENT à l'appelant (jamais un silence) — la règle du dépôt est
    // fail-soft sur la disponibilité, fail-loud sur la dégradation.
    if (isForeignDescriptor(raw) && typeof raw === "object" && raw !== null) {
      const foreignResolve = (raw as { resolve?: unknown }).resolve;
      if (typeof foreignResolve === "function") {
        const options = (
          raw as { resolve: (c: ConfigContext) => unknown }
        ).resolve(ctx) as TypeKernelOptions;
        this.surfaceAppEnvOverrides(options);
        return {
          options,
          wasDescriptor: true,
          origin: "foreign-descriptor",
        };
      }
    }
    // App legacy / config absente : merge SOUS les défauts framework (RÉSILIENCE — la
    // config reste complète ; tout champ omis prend son défaut EXPLICITE) via la même
    // recette `extend(true,{},…)` que le descripteur. La validation reste celle de
    // l'app (export `validateConfig`). Une app vide boote ainsi sur defaultAppConfig.
    //
    // 🔴 La RÉSILIENCE ci-dessus est voulue, mais elle RECOUVRE un cas qui n'a rien
    // d'une app legacy : l'export par défaut ABSENT. Un `dist/nodefony.config.js`
    // vide ou en cours d'écriture est du JavaScript VALIDE — `import()` réussit et
    // `default` vaut `undefined` —, si bien que le manifeste tombe à `[]` sans
    // qu'une seule erreur ne soit levée. On RETIENT donc la provenance ici : c'est
    // la seule information qui permette, plus tard, de nommer la vraie cause au
    // lieu d'accuser `nodefony.config` (cf `diagnoseEmptyManifest`).
    // Un descripteur étranger EXPLOITABLE a déjà été traité plus haut (on démarre
    // avec). Ne reste ici qu'un objet qui porte la marque sans `resolve` — cassé,
    // donc traité comme legacy, mais nommé pour ce qu'il est.
    const foreign = isForeignDescriptor(raw);
    const absent =
      !foreign &&
      (raw === null ||
        raw === undefined ||
        (typeof raw === "object" && Object.keys(raw).length === 0));
    const options = extend(
      true,
      {},
      defaultAppConfig,
      raw ?? {},
    ) as TypeKernelOptions;
    return {
      options,
      wasDescriptor: false,
      origin: foreign
        ? "foreign-descriptor"
        : absent
          ? "empty"
          : "legacy-object",
    };
  }

  /**
   * Émet au log le rapport des overrides `NF__APP__*` appliqués à la config app
   * (INFO par override, secret rédigé) + les warnings « did you mean » des chemins
   * non résolus. Appelé APRÈS `resolve()` : le logger kernel est prêt (le merge,
   * lui, tourne dans `resolve()` AVANT le logger → rapport différé, cf defineConfig).
   *
   * @param options - config app résolue (porte le rapport en clé non-énumérable).
   */
  private surfaceAppEnvOverrides(options: unknown): void {
    const report = readAppEnvOverrideReport(options);
    if (!report) return;
    for (const ov of report.applied) {
      this.log(
        `Override env app: ${ov.path.join(".")} = ${ov.secret ? "«***»" : "(env)"}`,
        "INFO",
      );
    }
    for (const w of report.warnings) {
      this.log(w, "WARNING");
    }
    for (const e of report.errors) {
      this.log(e, "ERROR");
    }
  }

  /**
   * Construit + PRÉSENTE une erreur de configuration de boot de façon
   * EXCEPTIONNELLEMENT claire, et EXPLICITE sur la config PAR DÉFAUT du framework
   * (ce qui s'applique pour tout champ omis). Une config cassée n'est pas
   * récupérable (le framework ne peut pas deviner ports/modules) → fail-fast PROPRE :
   * log lisible SANS stack brute (faute de config, pas bug framework), erreur marquée
   * `presented` (le catch de boot ne re-loggue pas) + `exitCode` `EX_CONFIG`
   * (l'orchestrateur distingue « mauvaise config » d'un crash logiciel).
   *
   * @param title - titre court de l'erreur.
   * @param detail - phrase de contexte.
   * @param cause - erreur d'origine (Zod, import, fonction de config).
   * @param hints - correctifs actionnables.
   * @returns nodefonyError marquée (`exitCode`/`presented`), à `throw`.
   */
  private bootConfigError(
    title: string,
    detail: string,
    cause: unknown,
    hints: string[],
  ): nodefonyError {
    const causeMsg = cause instanceof Error ? cause.message : String(cause);
    const lines = [
      "",
      `  ✖ ${title}`,
      `    ${detail}`,
      `    Cause : ${causeMsg}`,
      "",
      "    Configuration PAR DÉFAUT du framework (appliquée à tout champ omis) :",
      this.formatDefaults(),
      "",
      "    Pour corriger :",
      ...hints.map((h) => `      → ${h}`),
      "",
    ];
    this.log(lines.join("\n"), "CRITIC");
    const err = new nodefonyError(`${title} : ${causeMsg}`);
    err.exitCode = SysExit.CONFIG;
    err.presented = true;
    return err;
  }

  /** Rendu lisible (1 ligne/clé top-level) des valeurs par défaut du framework. */
  private formatDefaults(): string {
    return Object.entries(defaultAppConfig)
      .map(([k, v]) => {
        const val =
          v !== null && typeof v === "object" ? JSON.stringify(v) : String(v);
        return `      • ${k} = ${val}`;
      })
      .join("\n");
  }

  private async loadApp(config?: TypeKernelOptions): Promise<Module> {
    // ── Chargement + résolution de config = phase la plus fragile du boot →
    //    blindée : toute défaillance produit un diagnostic clair + fail-fast propre
    //    (cf bootConfigError), jamais une stack opaque.
    // Entrée résolue depuis le package.json de l'app (main, fallback legacy) —
    // même résolution que isTrunk (mémoïsée), ICI a lieu l'unique import réel.
    const appEntry = this.resolveAppEntry() ?? `${this.path}/dist/index.js`;
    // Le `env.ts` de l'application s'évalue À L'IMPORT, et sa garde `requiredIn`
    // exige les secrets de service. Elle ne doit mordre que pour un run qui SERT
    // — sinon `assets:publish`, `proxy:generate` ou `inspect` réclament dans une
    // image un secret que l'image n'a pas le droit de porter. On lui donne donc
    // le fait, juste le temps de l'import.
    //
    // DEUX sources, et la seconde n'est pas un doublon :
    //  · le PROFIL, lu sur le CLI et non sur `this` (le kernel ne recopie
    //    `cli.runProfile` qu'à `onStart`, APRÈS ce chargement) — c'est lui que
    //    porte une commande au profil serveur STATIQUE ;
    //  · l'INTENTION de la commande (`servesTraffic`). Les commandes de
    //    lancement — `production`, `cluster`, `development` — ne posent leur
    //    profil serveur qu'à `onKernelStart`, donc APRÈS cet import : lu sur le
    //    seul profil, le fait valait « console » pour elles, et un secret
    //    « requis en production » n'était JAMAIS exigé d'un `nodefony
    //    production` (vécu : NF_CSRF_SECRET, garde morte depuis l'introduction
    //    de ce fait). Le master d'un cluster en hérite aussi : il refuse AVANT
    //    de lancer ses workers, une erreur au lieu de N.
    // `?? false` et non une lecture nue : le profil peut être encore INDÉFINI.
    const profile = (this.cli?.runProfile ?? this.runProfile) as
      IRunProfile | undefined;
    const serves = runWillServeTraffic(profile, this.command);
    setRunServesTraffic(serves);
    try {
      this.app = await this.loadModule(appEntry);
    } catch (e) {
      // Le module de l'APPLICATION est construit ici, donc À LA FRONTIÈRE entre
      // les deux copies, AVANT que le registre n'ait pu être consulté. Si son
      // constructeur touche au kernel — ce que `nodefony create command` câble
      // par défaut (`this.addCommand(…)` juste après le `super()`, cf
      // `cli/scaffold/engine.ts`) —, il tombe ICI avec « Kernel not ready »,
      // parce que `Service` a jeté le container venu de l'autre copie. Sans le
      // contrôle ci-dessous, le diagnostic accuserait le build : ce serait la
      // QUATRIÈME fois que ce même incident se fait raconter de travers.
      this.assertSinglePackageInstance();
      // Une faute de CONFIGURATION levée à l'import (variable d'environnement
      // requise absente, valeur invalide, `X` et `X_FILE` ensemble) se nomme
      // elle-même dans la cause : lui opposer « build périmé » envoyait sur une
      // fausse piste (vécu : `NF_CSRF_SECRET` manquante en production).
      const hints = BootConfigurationError.is(e)
        ? [
            "Faute de CONFIGURATION, nommée dans la cause ci-dessus : la corriger suffit — ni le build ni le code de l'application ne sont en cause.",
            "Variable d'environnement : la poser dans l'environnement du déploiement (ou dans `.env` sur le poste) — `.env.example` décrit chacune.",
          ]
        : [
            "Build périmé ou absent → `npm run clean && npm run build`.",
            "Un fichier de config déréférence le kernel au top-level (résolu à l'import) → différer en getter/lazy.",
          ];
      throw this.bootConfigError(
        "Chargement de l'application impossible",
        `Le point d'entrée \`${appEntry}\` n'a pas pu être importé/évalué.`,
        e,
        [
          ...(isPackageDuplicated()
            ? [
                "DEUX paquets `nodefony` dans ce process (avertissement ci-dessus) : le module de l'application a été construit avec les classes de l'autre copie, donc sans container ni kernel. Régler la dualité AVANT de suspecter le build.",
              ]
            : []),
          ...hints,
        ],
      );
    } finally {
      // Le fait ne vaut QUE pour cet import. Le laisser posé désarmerait la
      // garde pour tout `defineEnv` appelé ensuite — un module, un rechargement.
      setRunServesTraffic(null);
    }
    // L'application vient d'importer SON `nodefony` : premier instant où une
    // seconde copie, s'il y en a une, est inscrite. On tranche ici — avant les
    // modules du MANIFESTE, qui sont chargés plus tard (`onPreRegister`, second
    // point de contrôle). Le module de l'application, lui, a déjà été construit
    // juste au-dessus : s'il est tombé à la frontière, c'est le `catch` de son
    // import qui a rendu le verdict.
    this.assertSinglePackageInstance();
    this.app.isApp = true;
    // Catalogue env optionnel exposé par l'app (`export const env = defineEnv(…)`)
    // → alimente `ctx.env` ; absent (app legacy) → `process.env`. Import en cache
    // ESM (déjà résolu ci-dessus → ne peut plus échouer) → coût négligeable.
    const appModule = (await import(toImportSpecifier(appEntry))) as {
      env?: unknown;
    };
    const ctx = this.buildConfigContext(appModule.env);
    // App moderne (`export default defineConfig(…)`) : descripteur résolu avec `ctx`
    // (merge défauts + validation Zod). App legacy / vide : merge sous les défauts
    // framework (config toujours complète). Échec ici = config invalide → diagnostic
    // explicite (incluant les valeurs par défaut) + fail-fast propre.
    let wasDescriptor: boolean;
    try {
      const resolved = this.resolveAppOptions(this.app.options, ctx);
      this.app.options = resolved.options;
      wasDescriptor = resolved.wasDescriptor;
      // Retenu pour le diagnostic de boot : un manifeste vide recouvre plusieurs
      // causes sans rapport, et seule la provenance permet de les séparer.
      this.appConfigOrigin = resolved.origin;
    } catch (e) {
      throw this.bootConfigError(
        "Configuration de l'application invalide",
        "La résolution de la configuration (`defineConfig`) a échoué.",
        e,
        [
          "Vérifie les types/valeurs des champs signalés dans `nodefony.config.ts`.",
          "Une fonction `defineConfig((ctx) => …)` qui lève → corrige la logique par-env.",
        ],
      );
    }
    // Descripteur marqué par une AUTRE copie : c'est une dualité que le registre
    // ne peut PAS voir — la copie productrice est antérieure au registre, donc
    // elle ne s'y inscrit pas. Même constat, donc même verdict, hors du `try`
    // ci-dessus dont le `catch` réécrirait le message en « configuration
    // invalide » et masquerait la vraie cause.
    if (this.appConfigOrigin === "foreign-descriptor") {
      this.packageDualityVerdict(foreignPackageWarning());
    }
    this.options = this.readConfig(
      extend(this.app.options, config) as TypeKernelOptions,
    );
    // Validation fail-fast AVANT initializeLog. Inutile pour une app moderne (le
    // descripteur valide déjà au resolve) → seulement pour le fallback legacy.
    // Convention `validateConfig` retirée au Lot 5 (migration app self-hosted).
    if (!wasDescriptor) {
      try {
        await this.validateAppConfig();
      } catch (e) {
        throw this.bootConfigError(
          "Configuration de l'application invalide",
          "Le schéma de validation de l'app a rejeté la configuration.",
          e,
          [
            "Corrige les champs signalés ci-dessus.",
            "Les valeurs par défaut du framework listées s'appliquent aux champs omis.",
          ],
        );
      }
    }
    // Chargement de modules piloté par CONFIG (manifeste `config.modules`). Branché
    // au MÊME instant que l'ancien décorateur @modules (listener `onPreRegister`)
    // → comportement identique, mais la liste est une DONNÉE gatable et le Kernel
    // en est le seul orchestrateur. Compat : sans manifeste, le décorateur @modules
    // (s'il est encore utilisé par une app/test) garde la main.
    // Cf project_module_loading_architecture (mémoire IA).
    if (Array.isArray(this.options.modules) && this.options.modules.length) {
      this.once("onPreRegister", async () => {
        await this.loadModulesFromManifest();
      });
    }
    this.initializeLog();
    this.cli?.setPackageManager(this.options.packageManager, this.path);
    this.core = await this.isCore();

    this.app.package = await this.app.getPackageJson();
    this.version = this.app.getModuleVersion() as string;
    this.fixCommanderCli();
    this.cli?.setCommandVersion(this.version);
    await this.fireAsync("onAppLoad", this.app).catch((e: unknown) => {
      throw e;
    });
    return this.app;
  }

  /**
   * Résout le point d'entrée de l'application depuis SON `package.json`
   * (champ `main` — la source de vérité Node), fallback legacy `dist/index.js`
   * puis `index.js`. Vérifie l'EXISTENCE du fichier, sans jamais l'importer :
   * l'exécution (side effects top-level, cache ESM) et la validation du module
   * (export default = `Module`) appartiennent à {@link loadApp}, une seule
   * fois, avec son diagnostic `bootConfigError`. Mémoïsé (stable pour le boot).
   *
   * Anti faux-positif : un projet Node QUELCONQUE (Express…) a aussi un
   * `package.json` + `main` → on exige le signal d'identité Nodefony, sans
   * import : `nodefony` déclaré dans les dépendances, OU installé
   * (`node_modules/nodefony` — couvre le monorepo self-hosted où la racine ne
   * le déclare pas mais où le workspace le symlinke).
   *
   * En production (image Docker), seuls `package.json` + `dist/` +
   * `node_modules` sont déployés : la détection ne dépend d'AUCUN source.
   *
   * @returns chemin absolu de l'entrée, ou `null` (cwd hors projet Nodefony).
   */
  resolveAppEntry(): string | null {
    if (this._appEntry !== undefined) {
      return this._appEntry;
    }
    let pkg: {
      name?: unknown;
      main?: string;
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };
    try {
      pkg = JSON.parse(
        fs.readFileSync(path.resolve(this.path, "package.json"), "utf8"),
      ) as typeof pkg;
    } catch {
      // Pas de package.json lisible = pas un projet Node.
      this._appEntry = null;
      return null;
    }
    if (typeof pkg.name === "string" && pkg.name !== "")
      this.appName = pkg.name;
    const declaresNodefony = Boolean(
      pkg.dependencies?.nodefony ??
      pkg.devDependencies?.nodefony ??
      pkg.peerDependencies?.nodefony,
    );
    if (
      !declaresNodefony &&
      !fs.existsSync(path.resolve(this.path, "node_modules", "nodefony"))
    ) {
      this._appEntry = null;
      return null;
    }
    for (const candidate of pkg.main
      ? [pkg.main]
      : ["dist/index.js", "index.js"]) {
      const abs = path.resolve(this.path, candidate);
      if (fs.existsSync(abs)) {
        this._appEntry = abs;
        return abs;
      }
    }
    this._appEntry = null;
    return null;
  }

  async isTrunk(): Promise<trunkType> {
    const entry = this.resolveAppEntry();
    if (entry === null) {
      return null;
    }
    // Distinction purement informative (aucune logique ne la consomme) :
    // entrée compilée sous dist/ vs entrée JS à la racine.
    return entry.includes(`${path.sep}dist${path.sep}`)
      ? "typescript"
      : "javascript";
  }

  /**
   * Diagnostic fail-loud d'un PROJET Nodefony non bootable — différencie les
   * trois raisons qu'un `resolveAppEntry()` nul confond : « vraiment pas un
   * projet » (→ `null`, wizard/message générique), « dépendances non
   * installées » et « non construit ». Sans lui, un `nodefony dev` dans une
   * app fraîchement générée tombait sur le wizard de création — déroutant
   * alors qu'il ne manque que `npm install` / `npm run build` (vécu).
   *
   * @returns le message actionnable à logger CRITIC, ou `null` si ce dossier
   *   n'est pas un projet Nodefony (le flux hors-projet reste inchangé)
   */
  /**
   * Racine du dépôt PRINCIPAL quand ce dossier est un worktree git — sinon `null`.
   *
   * Se CONSTATE sur le disque, sans lancer `git` : dans un worktree, `.git` est
   * un FICHIER qui porte `gitdir: <dépôt>/.git/worktrees/<nom>`. Remonter de
   * deux niveaux depuis ce dossier rend le `.git` du dépôt principal, dont le
   * parent est sa racine de travail.
   *
   * Lancer `git` aurait fait dépendre un message d'erreur de la présence d'un
   * binaire et d'un sous-processus, au moment précis où l'on cherche pourquoi
   * rien ne marche.
   *
   * @returns la racine du dépôt principal, ou `null` (pas un worktree, ou
   *   pointeur illisible — dans le doute on ne dit rien).
   */
  mainWorktreeRoot(): string | null {
    const dotGit = path.resolve(this.path, ".git");
    let pointer: string;
    try {
      // UN seul accès, pas deux. Contrôler le type puis lire laisse une fenêtre
      // pendant laquelle le fichier peut changer — et sur un `.git` qui est un
      // DOSSIER dans le cas courant (dépôt normal, pas un worktree), la lecture
      // lève `EISDIR` : le type se CONSTATE donc par l'échec de la lecture,
      // au lieu d'être vérifié séparément.
      pointer = fs.readFileSync(dotGit, "utf8");
    } catch {
      return null;
    }
    const gitDir = /^gitdir:\s*(.+)$/mu.exec(pointer)?.[1]?.trim();
    if (!gitDir) return null;
    // `<dépôt>/.git/worktrees/<nom>` → `<dépôt>`. Toute autre forme (un
    // sous-module, par exemple) ne remonte à rien qu'on sache nommer.
    const parts = path.resolve(this.path, gitDir).split(path.sep);
    const at = parts.lastIndexOf("worktrees");
    if (at < 2 || parts[at - 1] !== ".git") return null;
    const root = parts.slice(0, at - 1).join(path.sep);
    return root === "" ? null : root;
  }

  diagnoseUnbootableProject(): string | null {
    let pkg: {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
      peerDependencies?: Record<string, string>;
    };
    try {
      pkg = JSON.parse(
        fs.readFileSync(path.resolve(this.path, "package.json"), "utf8"),
      ) as typeof pkg;
    } catch {
      return null;
    }
    const declaresNodefony = Boolean(
      pkg.dependencies?.nodefony ??
      pkg.devDependencies?.nodefony ??
      pkg.peerDependencies?.nodefony,
    );
    if (!declaresNodefony) {
      return null;
    }
    if (!fs.existsSync(path.resolve(this.path, "node_modules"))) {
      // Le cas qui a coûté six minutes et une intervention humaine : un agent
      // travaillait dans un WORKTREE git créé par son propre outil, où rien
      // n'est installé — et toutes ses commandes échouaient sur un message qui
      // parlait d'autre chose. Un worktree n'est pas un projet à moitié cassé,
      // c'est une copie de travail qui n'a jamais eu de `node_modules` : le
      // dire évite de chercher une panne là où il n'y en a pas.
      const main = this.mainWorktreeRoot();
      if (main !== null && fs.existsSync(path.resolve(main, "node_modules"))) {
        return (
          `Projet Nodefony détecté (${this.path}) mais dépendances NON INSTALLÉES ` +
          `— ce dossier est un WORKTREE git.\n` +
          `Le dépôt principal (${main}) est installé, lui : un worktree ne partage ` +
          `PAS son node_modules.\n` +
          `Lance ICI :\n` +
          `  npm install\n` +
          `  npm run build\n` +
          `puis relance ta commande.`
        );
      }
      return (
        `Projet Nodefony détecté (${this.path}) mais dépendances NON INSTALLÉES.\n` +
        `Lance :\n` +
        `  npm install\n` +
        `  npm run build\n` +
        `puis relance ta commande.`
      );
    }
    return (
      `Projet Nodefony détecté (${this.path}) mais NON CONSTRUIT ` +
      `(aucune entrée d'app : package.json \`main\`, dist/index.js ou index.js).\n` +
      `Lance :\n` +
      `  npm run build\n` +
      `puis relance ta commande.`
    );
  }

  async isCore(): Promise<boolean> {
    return false;
  }

  isModule(subclass: unknown): boolean {
    return isSubclassOf(subclass, Module);
  }

  getEventName(event: number): string | undefined {
    return Object.entries(Events).find(([, value]) => value === event)?.[0];
  }

  setCommandComplete(progress: number): boolean {
    const index = this.getEventName(progress);
    this.progress |= index === undefined ? 0 : progress;
    return this.isCommandComplete(progress);
  }

  isCommandComplete(progress: number): boolean {
    const index = this.getEventName(progress);
    if (this.command) {
      const int: number = Events[this.command.kernelEvent];
      const res = !!(this.progress & int);
      this.log(
        `Check Command event : ${String(this.getEventName(int))}   Progress:  ${String(index)}  :  Complete : ${res}`,
        "DEBUG",
        `COMMAND ${this.command.name}`,
      );
      return res;
    }
    return false;
  }

  /**
   * Monte le journal du noyau : sink, drivers du Log Backplane, transports
   * d'écriture, seuils de sévérité, puis démarre la sortie console du Syslog.
   *
   * Ré-entrant : appelé tôt dans `start()` puis de nouveau avec la config de
   * l'application dans `loadApp()`. Chaque passage démonte d'abord les transports
   * que le précédent a montés. Le travail vit dans {@link KernelLogSetup}.
   *
   * @returns le résultat de `initSyslog` (CLI si attachée, noyau sinon) ;
   *   `undefined` si la section `log` existe sans `active` vrai (absent compris).
   */
  initializeLog(): void | null {
    return (this.logSetup ??= new KernelLogSetup(this)).initialize();
  }

  setCli(cli?: CliKernel | null): CliKernel | null {
    if (cli) {
      this.runProfile = cli.runProfile;
      this.debug = Boolean(cli.commander?.opts().debug) || false;
      if (this.typeCluster === "worker") {
        cli.setPid();
      }
      this.set("cli", cli);
      return cli;
    }
    return null;
  }

  isConsole(): boolean {
    // Défensif : `runProfile` peut être indéfini au moment de l'init du field `console`
    // (avant le constructor) → `false`, préservant la valeur figée historique.
    const profile = this.runProfile as IRunProfile | undefined;
    return profile ? !profile.servers : false;
  }

  setNodeEnv(environment: EnvironmentType): void {
    // Garde d'entrée publique : un appelant JavaScript peut l'omettre.
    // oxlint-disable-next-line typescript/no-unnecessary-condition
    if (environment) {
      switch (environment) {
        case "dev":
        case "development":
          process.env.NODE_ENV = "development";
          process.env.BABEL_ENV = "development";
          this.isDev = true;
          this.isProd = false;
          break;
        case "prod":
        case "production":
        default:
          process.env.NODE_ENV = "production";
          process.env.BABEL_ENV = "production";
          this.isProd = true;
          this.isDev = false;
      }
    }
    process.env.NODE_DEBUG = this.debug ? "true" : "false";
  }

  /**
   * Le runtime visé est-il un runtime de production ? — au sens du GATING des
   * modules (`resolveRuntimeEnv` replie `staging`/`test` sur production).
   *
   * Une seule méthode pour deux lecteurs : le gating des modules `policy:"dev"`
   * et `ctx.devModules` publié à la configuration. Calculé deux fois, ils
   * divergeaient sur `NODE_ENV=staging`.
   */
  private isProductionRuntime(): boolean {
    return this.resolveRuntimeEnv(this.cli?.environment) === "production";
  }

  /**
   * Résout le **mode runtime** (dev/prod) : `NODE_ENV`
   * (ambient, posé par l'orchestrateur en cloud) PRIME sur l'intention de la
   * commande locale, qui prime sur la valeur courante. Normalise en
   * `"development" | "production"`. Pur (lit `process.env`, n'écrit rien) → sûr à
   * appeler avant que `setNodeEnv` n'ait posé `NODE_ENV` (ex. gating de modules à
   * `onPreRegister`). Cf project_app_config_refonte_chantier (deux axes d'env).
   */
  resolveRuntimeEnv(
    fromCommand?: EnvironmentType,
  ): "development" | "production" {
    // Le dernier terme est le défaut quand RIEN ne parle — même raison que
    // `Kernel.environment` : l'information ne manque qu'en développement.
    // ⚠️ Ce qui suit n'est PAS un défaut mais un COLLAPSE volontaire : tout ce
    // qui n'est pas « dev » tourne comme la production (un `staging` est
    // optimisé comme elle). Ne pas confondre les deux.
    const raw =
      process.env.NODE_ENV ||
      fromCommand ||
      this.environment ||
      DEFAULT_ENGINE_ENVIRONMENT;
    // La règle du collapse vit dans `engineEnvironment` : `doctor --env` la
    // REJOUE pour prédire un déploiement, et deux copies divergeraient.
    return engineModeOf(raw);
  }

  setEnv(environment?: EnvironmentType) {
    // MODE RUNTIME (dev/prod) — précédence : NODE_ENV > commande > courant.
    // ⚠️ Ne pas rattacher cette précédence au « 12-factor » : sa section Config
    // rejette les groupes d'environnement (« never grouped together as
    // "environments" »), donc `NODE_ENV` lui-même. Seule la précédence — la
    // configuration ambiante l'emporte — est de cet esprit.
    const runtime = this.resolveRuntimeEnv(environment);
    this.environment = runtime;
    // ENVIRONNEMENT DE DÉPLOIEMENT (axe DISTINCT du mode runtime) — string libre
    // via APP_ENV / NF_ENV (staging/preprod/prod/canary/prod-eu…) ; pilote la
    // config/secrets, PAS le moteur. Défaut = le mode runtime si non posé →
    // comportement inchangé hors cloud. Un staging tourne en mode `production`
    // (optimisé) mais reste l'env `staging`. Cf project_app_config_refonte_chantier.
    this.appEnvironment.environment =
      process.env.APP_ENV || process.env.NF_ENV || runtime;
  }

  /** Rendu du démarrage demandé (`--output`, `NF_OUTPUT`, sinon le terminal) — délégué à {@link SupervisorLink.startupOutputMode}. */
  startupOutputMode(): StartupOutputMode {
    return this.supervisorLink.startupOutputMode();
  }

  /** Version du paquet `nodefony` qui tourne, jamais celle de l'application — délégué à {@link SupervisorLink.frameworkVersion}. */
  frameworkVersion(): string {
    return this.supervisorLink.frameworkVersion();
  }

  /** Bannière de développement, rendue pour la largeur actuelle du terminal — délégué à {@link SupervisorLink.devHeader}. */
  devHeader(): string {
    return this.supervisorLink.devHeader();
  }

  /** Imprime la bannière de développement ({@link devHeader}) en tête du boot. */
  printDevHeader(): void {
    this.supervisorLink.printDevHeader();
  }

  /**
   * Le client des services portés par le superviseur pour `owner`, ou `null`
   * sans superviseur — délégué au lien ({@link SupervisorLink.heldServices}).
   *
   * @param owner - le propriétaire (`frontend`, `ai`).
   * @returns le client, ou `null`.
   */
  heldServices(owner: string): IHeldServicesClient | null {
    return this.supervisorLink.heldServices(owner);
  }

  /**
   * Bannière `SERVER` (profil, rôle cluster, environnements, debug) — délégué à
   * {@link KernelCluster.logEnv}. ⚠️ Avec une CLI attachée, RECOPIE
   * `cli.runProfile` dans `runProfile` (piège d'origine, conservé).
   */
  logEnv(): string {
    return this.clusterLink.logEnv();
  }

  /** `true` dans le processus primaire du cluster — délégué à {@link KernelCluster.clusterIsMaster}. */
  clusterIsMaster(): boolean {
    return this.clusterLink.clusterIsMaster();
  }

  /**
   * Vide le buffer des `MODULE ADD` accumulés pendant `loadApp()` et bascule
   * `addModule()` en mode log immédiat. Appelé par `initCluster()` juste
   * après l'en-tête SERVER, pour que les modules apparaissent SOUS le banner.
   */
  private flushPendingModuleAddLogs(): void {
    if (!this.pendingModuleAddLogs) return;
    const pending = this.pendingModuleAddLogs;
    this.pendingModuleAddLogs = null;
    for (const name of pending) {
      this.log(`MODULE ADD : ${name}`, "INFO");
    }
  }

  /**
   * Entrée dans le cluster, à `preRegister` : pid, bannière `SERVER`,
   * `MODULE ADD` différés (SOUS la bannière), `onCluster`, puis — worker —
   * écoute des messages de contrôle du primaire. Corps dans
   * {@link KernelCluster} (`announceRole` / `join`) ; le vidage des
   * `MODULE ADD` reste ici (tampon du noyau).
   */
  initCluster(): void {
    const role = this.clusterLink.announceRole();
    if (role === null) return;
    this.flushPendingModuleAddLogs();
    this.clusterLink.join(role);
  }

  override fire(event: KernelEventsType, ...args: unknown[]): boolean {
    this.log(`${colorLogEvent()} ${event}`, "DEBUG");
    return super.fire(event, ...args);
  }

  override emit(event: KernelEventsType, ...args: unknown[]): boolean {
    this.log(`${colorLogEvent()} ${event}`, "DEBUG");
    return super.emit(event, ...args);
  }

  override emitAsync(
    event: KernelEventsType,
    ...args: unknown[]
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ): Promise<any> {
    this.log(`${colorLogEvent()} ${event}`, "DEBUG");
    return super.emitAsync(event, ...args);
  }

  override fireAsync(
    event: KernelEventsType,
    ...args: unknown[]
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
  ): Promise<any> {
    this.log(`${colorLogEvent()} ${event}`, "DEBUG");
    return super.emitAsync(event, ...args);
  }

  /**
   * Timeout par listener appliqué au boot (résilience Phase 3). Précédence :
   * `NF_BOOT_TIMEOUT_MS` (env, orchestrateur) > défaut par env (dev 20 s,
   * prod 60 s). Large à dessein : il borne la PENDAISON infinie (ex. file Redis
   * offline qui ne rejette jamais), pas la lenteur normale d'un hook.
   */
  private bootTimeoutMs(): number {
    const env = Number(process.env.NF_BOOT_TIMEOUT_MS);
    if (Number.isFinite(env) && env > 0) {
      return env;
    }
    return this.environment === "production" ? 60_000 : 20_000;
  }

  /**
   * Seuil d'alerte de lenteur d'un hook de boot (NOTICE, sans le tuer). Précédence :
   * `NF_BOOT_WARN_MS` (env) > défaut 5 s. `0` désactive la mesure.
   */
  private bootWarnMs(): number {
    const env = Number(process.env.NF_BOOT_WARN_MS);
    if (Number.isFinite(env) && env >= 0) {
      return env;
    }
    return 5_000;
  }

  /**
   * Politique d'échec de boot commune (lifecycle + `initialize`). Log + verdict
   * de propagation. **Fatal** = module critique (tag `critical !== false`) ET
   * (`production` OU erreur de **configuration** {@link BootConfigurationError})
   * → on interrompt le boot (le pod crashe, l'orchestrateur le redémarre —
   * cloud-native). Sinon **fail-soft** : WARNING, le boot continue.
   *
   * **Pourquoi la config est fatale même en dev** : le fail-soft protège la DX
   * d'un module optionnel cassé — mais une configuration EXPLICITE non
   * honorable (infra déclarée injoignable, entité non portée sur le dialecte
   * demandé) ne se répare pas en continuant : le serveur « vivant » qui en
   * résulte est un piège (briques durables mortes, login impossible, cause
   * noyée dans un WARNING — vécu). Cf {@link BootConfigurationError}.
   *
   * @param error - erreur/timeout capturé.
   * @param owner - module propriétaire (tag), ou `undefined` (listener interne).
   * @param critical - criticité (tag) ; `undefined` → traité comme critique.
   * @param timedOut - `true` si l'échec est un dépassement de timeout.
   * @returns `true` si l'échec doit interrompre le boot.
   */
  /**
   * Ajoute au message d'une erreur de configuration la variable
   * d'environnement qui a posé le champ refusé (`NF_REALTIME_BACKPLANE_SECRET`
   * plutôt que le seul `backplane.secret`, que l'exploitant n'a jamais écrit).
   *
   * Chemin d'ÉCHEC seulement : les anomalies viennent de la cause zod que
   * `parseModuleConfig` attache, le nom court du schéma du module.
   *
   * @param error - l'erreur de configuration, dont le message est complété.
   * @param owner - le module qui l'a levée.
   */
  #nameEnvBehind(error: Error, owner: string): void {
    const mod = this.modules[owner];
    if (mod === undefined) return;
    // Lecture STRUCTURELLE : la cause vient de la copie de zod du module.
    const field = (o: unknown, key: string): unknown =>
      typeof o === "object" && o !== null ? Reflect.get(o, key) : undefined;
    const issues = field(error.cause, "issues");
    if (!Array.isArray(issues)) return;
    const paths: (string | number)[][] = [];
    for (const issue of issues) {
      const p = field(issue, "path");
      if (Array.isArray(p)) {
        paths.push(
          p.filter(
            (seg): seg is string | number =>
              typeof seg === "string" || typeof seg === "number",
          ),
        );
      }
    }
    const names = envShortcutsBehind(
      this.bootSchemaOf(mod),
      paths,
      process.env,
    );
    if (names.length > 0) {
      error.message += ` — valeur posée par ${names.join(", ")}`;
    }
  }

  private isBootErrorFatal(
    error: unknown,
    owner: string | undefined,
    critical: boolean | undefined,
    timedOut: boolean,
    phase: "lifecycle" | "init",
  ): boolean {
    const who = owner ?? "(anonyme)";
    const configError = BootConfigurationError.is(error);
    // 🔴 Un exemplaire dont la mise en service est DÉJÀ RETENUE ne doit pas
    // mourir. Il ne sert rien à personne — `/readyz` rend 503, l'orchestrateur
    // ne lui envoie aucun trafic — donc le tuer n'évite aucun dégât ; ça produit
    // seulement une boucle de redémarrage, et ça rend INATTEIGNABLE la commande
    // même qui lèverait la rétention (`orm:migrate` boote un kernel : sur une
    // base pas encore migrée, le cycle applicatif tape une table absente et la
    // commande meurt avant de s'exécuter — pour migrer il faudrait avoir migré).
    // La sonde de disponibilité n'a de sens que sur un exemplaire VIVANT.
    //
    // Une erreur de CONFIGURATION reste fatale : elle ne se répare pas en
    // attendant, et un exemplaire qui l'attendrait attendrait pour toujours.
    //
    // 🔴 LA LIGNE PASSE ENTRE UNE FAUTE DE CONFIG ET UNE PANNE D'INFRA — pas
    // entre développement et production. Une panne d'infra (Redis éteint, base
    // injoignable) est TRANSITOIRE : elle se répare en démarrant le service, pas
    // en éditant du code. Elle arrive ici en `Error` ordinaire, et reste donc
    // fail-soft en développement : c'est la résilience qui rend le dev
    // praticable, et elle est intacte. Une erreur de configuration, elle, ne se
    // répare qu'en la corrigeant.
    //
    // 🔴 Et elle l'est INDÉPENDAMMENT du tag `critical`. Les deux répondent à des
    // questions différentes, que ce calcul confondait : `critical = false` dit
    // « cette application peut tourner SANS ce module » — une affirmation sur sa
    // DISPONIBILITÉ ; une erreur de configuration dit « ce que l'utilisateur a
    // écrit ne peut pas être honoré » — une affirmation sur son INTENTION. Un
    // module optionnel mal configuré démarrait donc en ignorant ce qu'on lui
    // avait demandé, avec pour seule trace un avertissement : exactement le
    // silence que le refus des clés inconnues visait à supprimer.
    //
    // Ce que cela NE change PAS, et c'est ce qui rend l'arbitrage sûr : un module
    // optionnel dont l'INFRA est absente (Redis éteint) ne lève pas cette
    // erreur-là — il propage une `Error` ordinaire, qui reste fail-soft en
    // développement. Vérifié au moment de la décision : dans les cinq modules
    // `critical = false` du dépôt, la seule source de `BootConfigurationError`
    // est la validation de config (`parseModuleConfig`).
    if (configError && owner !== undefined && error instanceof Error) {
      this.#nameEnvBehind(error, owner);
    }
    const heldBy = this.#readinessHold();
    const fatal =
      configError ||
      (critical !== false &&
        this.environment === "production" &&
        heldBy === null);
    const msg = error instanceof Error ? error.message : String(error);
    const tag = timedOut ? " [timeout]" : "";
    this.log(
      `boot lifecycle: ${
        fatal
          ? configError
            ? BOOT_CONFIG_ERROR_LABEL
            : "échec critique"
          : "échec non bloquant (fail-soft)"
      } de "${who}"${tag} — ${msg}`,
      fatal ? "ERROR" : "WARNING",
    );
    if (this.debug && error instanceof Error && error.stack) {
      this.log(error.stack, "DEBUG");
    }
    // 🔴 Journalisée ICI, une fois — avec le module, la phase et la sanction.
    // L'erreur remonte ensuite jusqu'au `catch` de `start()` puis à celui de
    // la CLI : marquée `presented`, ils ne la re-journalisent pas (même
    // marqueur que `bootConfigError`). Vécu sous `security:mcp:token` : la même
    // BootConfigurationError imprimée TROIS fois, dont deux avec sa stack —
    // par le service, par ce handler, puis en CRITIC.
    if (fatal && error instanceof Error) {
      (error as { presented?: boolean }).presented = true;
    }
    // Le développement ANNONCE la sanction de production. Sans cela, le même
    // code a deux comportements — toléré ici, boot interrompu là-bas — et
    // l'écart ne se découvre qu'au déploiement. On n'assouplit PAS la
    // production (un pod à moitié booté est pire qu'un pod qui redémarre) : on
    // rend la conséquence visible AU MOMENT où le code est écrit.
    // `critical === false` est une décision assumée → silence (un avertissement
    // qu'on apprend à ignorer ne protège plus personne).
    if (!fatal && critical !== false) {
      this.log(
        `boot lifecycle: en production, cet échec de "${who}" INTERROMPRAIT le boot` +
          (critical === undefined
            ? ` — ce hook ne porte aucun tag de criticité, et un hook non tagué est` +
              ` traité comme CRITIQUE. S'il vient d'un module (ou d'un de ses` +
              ` services), le poser avec \`module.hookKernel("<event>", …)\` plutôt` +
              ` que \`kernel.once(…)\` : il héritera du nom et de la criticité du` +
              ` module. \`static critical = false\` ne couvre QUE les hooks de` +
              ` classe — un hook posé à la main y échappe.`
            : `.`),
        "WARNING",
      );
    }
    // Le fail-soft dû à une RÉTENTION s'énonce, et il nomme qui retient : sans
    // cela, on lit un exemplaire « démarré » en production là où le même code
    // aurait crashé la veille, sans savoir pourquoi.
    if (!fatal && heldBy !== null) {
      this.log(
        `boot lifecycle: l'échec de "${who}" n'interrompt PAS le boot — la mise ` +
          `en service est retenue par ${heldBy}. Cet exemplaire reste vivant ` +
          `et ne reçoit aucun trafic (/readyz rend 503) ; il attend le geste qui ` +
          `lèvera la rétention.`,
        "WARNING",
      );
    }
    // Fail-soft → agrégé dans le BootReport (le boot continue, mais on garde la
    // trace pour le verdict final : « N modules ignorés (raison) »).
    if (!fatal) {
      this.recordBootFailure({ module: who, reason: msg, phase, timedOut });
    }
    return fatal;
  }

  /**
   * Qui retient la mise en service, en clair — ou `null` si rien ne la retient.
   *
   * Lu au moment d'un échec de boot pour décider si l'exemplaire doit mourir.
   * Ne consulte que l'état DÉJÀ calculé par le registre : aucun appel réseau,
   * aucune sonde déclenchée ici.
   *
   * @returns les contributeurs qui retiennent, séparés par « ; », ou `null`.
   */
  #readinessHold(): string | null {
    const bloquants = this.readinessReport().filter((c) => !c.ready);
    if (bloquants.length === 0) {
      return null;
    }
    return bloquants
      .map((c) => (c.reason ? `${c.name} (${c.reason})` : c.name))
      .join(" ; ");
  }

  /**
   * Enregistre un échec de boot **non fatal** (fail-soft) dans le buffer agrégé,
   * alloué paresseusement au premier échec (0 allocation si le boot est nominal).
   *
   * @param failure - module en échec + raison + étape.
   */
  private recordBootFailure(failure: IBootFailure): void {
    (this.bootFailures ??= []).push(failure);
  }

  /**
   * Fige la liste des serveurs **réellement en écoute** à `onPostReady`
   * (`initServers()` ne retourne un serveur qu'une fois son `listen()` résolu).
   * Source de vérité de {@link getBootReport}.
   *
   * @param servers - instances de serveurs retournées par `initServers()`.
   */
  private captureBootServers(servers: readonly unknown[]): void {
    if (!servers.length) {
      this.bootServers = [];
      return;
    }
    this.bootServers = servers.map((server) => {
      // Lecture défensive : le serveur est un objet du transport, dont seuls
      // `type`/`port`/`address` sont lus.
      const s = server as
        | { type?: unknown; port?: unknown; address?: unknown }
        | null
        | undefined;
      const type = typeof s?.type === "string" ? s.type : "server";
      const port = Number(s?.port ?? 0);
      const address = typeof s?.address === "string" ? s.address : undefined;
      // L'identité d'un serveur EST son schéma d'URI (`http`, `https`, `ws`, `wss`).
      const scheme = type;
      // host : adresse de bind résolue (IPv6 entre crochets pour une URL valide).
      const host = address
        ? address.includes(":")
          ? `[${address}]`
          : address
        : "127.0.0.1";
      return {
        type,
        scheme,
        port,
        address,
        url: `${scheme}://${host}:${port}`,
      };
    });
  }

  /**
   * Verdict agrégé du dernier boot (vérité unique, recalculable à la demande pour
   * l'introspection Studio/IA). `healthy=false` ⇒ un profil serveur a fini sans
   * aucun serveur en écoute (garde-fou 0-serveur). Les modules ignorés seuls
   * laissent le boot `healthy` (dégradé mais vivant).
   *
   * @returns le {@link IBootReport}.
   */
  getBootReport(): IBootReport {
    // `bootServers === null` = serveurs PAS ENCORE capturés (boot en cours, `captureBootServers`
    // n'a pas tourné) — à NE PAS confondre avec `[]` = capturés, AUCUN serveur (vrai échec
    // 0-serveur). `booted` passe true dès `onBoot`, AVANT `initServers`/`captureBootServers`
    // (onReady) → sans cette distinction, `healthy` valait false pendant toute la montée des
    // serveurs et `livez.degraded` criait « dégradé » à tort (race vécue sonde DevSupervisor).
    const measured = this.bootServers !== null;
    const serversListening = this.bootServers ?? [];
    // `?? false` : le profil peut être encore INDÉFINI (champ `!`).
    const serversExpected = this.runProfile.servers;
    const modulesSkipped = this.bootFailures ?? [];
    // Journal de boot : compte figé à `postReady` (après, le ring mélange boot et
    // runtime) ; à la volée tant que le boot est en cours.
    const { warnings, errors, criticals } =
      this.bootLogCounts ?? this.countBootLogIssues();
    const manifestEntries = Array.isArray(this.options.modules)
      ? this.options.modules.length
      : 0;
    const remediation =
      this.bootRemediationHint(
        modulesSkipped,
        manifestEntries,
        serversExpected,
      ) ?? undefined;
    return {
      durationMs:
        this.bootDurationMs ??
        (this.bootStartedAt > 0 ? Date.now() - this.bootStartedAt : 0),
      modulesLoaded: Object.keys(this.modules),
      manifestEntries,
      modulesSkipped,
      modulesGated: this.modulesGated ?? [],
      warnings,
      errors,
      criticals,
      serversExpected,
      serversListening,
      // Échec 0-serveur jugé UNIQUEMENT une fois la mesure faite (`measured`) : avant, on
      // n'a pas constaté d'absence → pas encore « unhealthy » (le garde-fou de `onReady`
      // lit le report APRÈS `captureBootServers`, donc `measured` y est vrai → inchangé).
      healthy: !(serversExpected && measured && serversListening.length === 0),
      remediation,
      open: resolveBootLinks(serversListening, this.bootLinks ?? []),
      notices: collectBootNotices(
        modulesSkipped,
        remediation,
        this.readinessReport(),
        this.bootNotices ?? [],
      ),
    };
  }

  /**
   * Nombre de composants qui retiennent la mise en service — `0` = disponible.
   *
   * C'est ce que lit la sonde `/readyz`, et c'est pour elle que ce membre est un
   * ENTIER déjà calculé : une comparaison, aucune allocation, aucun `await`,
   * aucune vérification déclenchée. Une sonde qui interrogerait la base tomberait
   * avec elle ; celle-ci lit un verdict que le contributeur a posé lui-même.
   *
   * @returns le nombre de contributeurs non prêts (`0` quand personne n'est inscrit)
   */
  get readinessBlocked(): number {
    return this.readiness === null ? 0 : this.readiness.blocked;
  }

  /**
   * Ce processus a-t-il le droit de recevoir du trafic ?
   *
   * **La règle de mise en service, en UN seul endroit.** Elle est lue par la
   * sonde `/readyz` (que le kubelet interroge) ET par le champ `ready` du plan
   * d'administration (que lit un exploitant) : deux vérités sur la
   * disponibilité, c'en est une de trop — quelqu'un qui voit `ready: true` d'un
   * côté pendant que l'orchestrateur reçoit 503 de l'autre cherche au mauvais
   * endroit. Les deux ont divergé (`booted` contre `postReady`), et l'écart ne
   * s'est vu qu'en production, où la fin du cycle de démarrage arrive assez tard
   * pour ouvrir une fenêtre de plusieurs secondes.
   *
   * Deux conditions, et rien d'autre :
   *
   * - **le cycle de démarrage est TERMINÉ** (`postReady`) — `booted` ne suffit
   *   pas : les écouteurs de `onPostReady` montent encore des choses dont une
   *   requête a besoin ;
   * - **aucun composant ne retient la mise en service** — un entier déjà
   *   calculé par eux ({@link Kernel.setReadiness}), jamais une vérification
   *   déclenchée ici : une sonde ne doit tomber avec RIEN.
   *
   * Ce que ce getter ne connaît pas, volontairement : l'ARRÊT. Le drain
   * appartient au transport, qui bascule sa propre sonde à 503 avant même de
   * commencer à drainer — et `/livez`, lui, doit rester vert pendant ce
   * temps, sans quoi un redémarrage casserait l'arrêt gracieux en cours.
   *
   * @returns `true` si le processus peut servir du trafic.
   */
  get servable(): boolean {
    return this.postReady && this.readinessBlocked === 0;
  }

  /**
   * Pose le verdict de disponibilité d'un composant nommé — un schéma de base en
   * retard, un cache froid, un service tiers muet. Tant qu'un seul contributeur
   * répond `false`, `/readyz` rend **503** et l'orchestrateur n'envoie pas de
   * trafic ; le processus reste VIVANT (`/livez` inchangé), car un état externe
   * ne se répare pas en redémarrant le processus.
   *
   * Le verdict doit être DÉJÀ CALCULÉ : ce n'est pas une vérification que la
   * sonde déclenchera, c'est un booléen que le composant met à jour à son propre
   * rythme. Dès qu'il repose `true`, le processus redevient disponible tout seul
   * — sans redéploiement, ce qui est toute la raison d'être du mécanisme.
   *
   * **`blocking: false` publie l'état SANS retenir le trafic.** Un composant
   * réglé pour tolérer sa propre panne (« journalise et sers quand même ») doit
   * pouvoir le dire sans disparaître du registre : c'est sa présence, et non la
   * rétention, qui apprend au noyau qu'un état EXTERNE est en cours et qu'un
   * échec de démarrage ne doit donc pas être fatal
   * ({@link Kernel.isBootErrorFatal}). Sans cette distinction, affaiblir la
   * sonde faisait perdre la tolérance du démarrage — au moment précis où l'on
   * cherchait de l'air.
   *
   * Idempotent par nom : réenregistrer le même nom remplace son verdict.
   *
   * @param name - nom du contributeur, qui apparaîtra au journal (`"drizzle:schema"`)
   * @param ready - `false` retient la mise en service, `true` la libère
   * @param reason - ce qui retient, en clair (journalisé ; ignoré si `ready`)
   * @param blocking - `false` publie l'état sans retenir le trafic
   * @param action - le geste qui lèverait ce verdict, prêt à taper
   *   (`"nodefony orm:migrate"`) — affiché au démarrage à côté de la cause.
   *   Une cause sans geste laisse chercher, et c'est ainsi qu'on détruit une
   *   base en croyant la réparer.
   */
  setReadiness(
    name: string,
    ready: boolean,
    reason?: string,
    blocking: boolean = true,
    action?: string,
  ): void {
    // Personne ne s'était inscrit : le registre naît ICI, jamais au boot — y
    // compris quand le premier verdict est « prêt », car c'est ce même
    // contributeur qui dira plus tard « plus prêt ».
    this.readiness ??= new ReadinessRegistry();
    const flipped = this.readiness.set(name, ready, reason, blocking, action);
    const publisher = (this.readinessPublisher ??= new KernelReadinessPublisher(
      this,
    ));
    if (flipped) {
      publisher.logFlip(this.readinessReport());
    }
    publisher.publish(this.readinessReport());
  }

  /**
   * Retire un contributeur du registre — sa voix ne compte plus. Geste d'un
   * module qui s'arrête ; le registre est LIBÉRÉ quand le dernier part, pour que
   * la sonde retrouve exactement le coût qu'elle avait avant toute inscription.
   *
   * @param name - nom du contributeur, tel que passé à {@link Kernel.setReadiness}
   */
  clearReadiness(name: string): void {
    if (this.readiness === null) {
      return;
    }
    const flipped = this.readiness.clear(name);
    if (this.readiness.size === 0) {
      this.readiness = null;
    }
    // Le publieur existe déjà (un registre non nul vient d'un `setReadiness`) ;
    // le `??=` ne sert qu'à le dire au compilateur, il n'alloue jamais ici.
    const publisher = (this.readinessPublisher ??= new KernelReadinessPublisher(
      this,
    ));
    if (flipped) {
      publisher.logFlip(this.readinessReport());
    }
    publisher.publish(this.readinessReport());
  }

  /**
   * Restitue l'état de chaque contributeur — pour un diagnostic (journal,
   * `status`, console d'administration), jamais pour la sonde.
   *
   * @returns un contributeur par inscription, triés par nom ; vide si aucun
   */
  readinessReport(): IReadinessContributor[] {
    return this.readiness === null ? [] : this.readiness.report();
  }

  /**
   * Compte les WARNING (severity 4) et les ERROR-et-pire (severity 0-3 :
   * EMERGENCY/ALERT/CRITIC/ERROR) présents dans le ring buffer syslog. Pendant le
   * boot, le ring ne contient QUE des logs de boot → le compte est le « journal
   * du boot ». Borné par la capacité du ring (compte plancher, jamais gonflé).
   *
   * @returns compteurs `{ warnings, errors }`.
   */
  private countBootLogIssues(): {
    warnings: number;
    errors: number;
    criticals: string[] | null;
  } {
    let warnings = 0;
    let errors = 0;
    // Lazy : la très grande majorité des boots n'a rien à mettre dedans, et un
    // tableau alloué « au cas où » est exactement ce que ce dépôt interdit.
    let criticals: string[] | null = null;
    const ring = this.syslog?.ringStack;
    if (ring) {
      for (const pdu of ring) {
        if (pdu.severity === 4) {
          warnings++;
        } else if (pdu.severity >= 0 && pdu.severity <= 3) {
          errors++;
          // Un COMPTE ne diagnostique rien. On garde les premiers messages —
          // les suivants sont presque toujours la conséquence du premier, et
          // un bilan illisible ne se lit pas plus qu'un bilan muet.
          criticals ??= [];
          if (criticals.length < MAX_BOOT_CRITICALS) {
            criticals.push(this.condenseBootMessage(pdu));
          }
        }
      }
    }
    return { warnings, errors, criticals };
  }

  /**
   * Une entrée de journal ramenée à ce qui tient dans un bilan.
   *
   * Le message brut porte parfois une pile entière : la première ligne dit ce
   * qui s'est passé, le reste appartient au journal. Le module émetteur est
   * conservé — c'est lui qui répond à « QUI a crié ? », la question qu'un
   * compte seul laissait entière.
   *
   * @param pdu - l'entrée du journal.
   * @returns une ligne, bornée.
   */
  private condenseBootMessage(pdu: Pdu): string {
    const raw = pdu.payload;
    // Formatage EXPLICITE : un objet rendait « [object Object] ». Une erreur
    // garde sa première ligne (`Nom: message`, en tête de sa pile).
    const brut =
      typeof raw === "string"
        ? raw
        : raw === undefined || raw === null
          ? ""
          : inspect(raw, { breakLength: Infinity });
    const premiere = (brut.split("\n")[0] ?? "").trim();
    const message =
      premiere.length > MAX_BOOT_CRITICAL_LENGTH
        ? `${premiere.slice(0, MAX_BOOT_CRITICAL_LENGTH - 1)}…`
        : premiere;
    const qui = pdu.moduleName ? `${pdu.moduleName} : ` : "";
    return `${qui}${message}`;
  }

  /**
   * Déclare une ligne de détail à afficher SOUS une phase de boot (canal NEUTRE
   * dev-only : le `BootReporter` la rend ; le core ne connaît pas son contenu).
   * Un adapter ORM/frontend/… l'appelle à son hook de phase pour que le boot
   * RACONTE ce qu'il met en place — sans coupler le core au domaine du module.
   *
   * @param phase - libellé de la phase (cf `BootReporter` PHASES, ex. « Services & ORM »).
   * @param line - ligne lisible (ex. « drizzle → sqlite (./var/app.db) »).
   */
  reportBootLine(phase: string, line: string): void {
    const map = (this.bootLines ??= new Map<string, string[]>());
    const lines = map.get(phase);
    if (lines) {
      lines.push(line);
    } else {
      map.set(phase, [line]);
    }
  }

  /**
   * Déclare un point d'attention du démarrage — ce qui manque ou s'est dégradé,
   * dit par le module qui le CONSTATE, avec le geste qui le corrige.
   *
   * Canal NEUTRE : le noyau ne connaît ni la base, ni le pare-feu, ni les
   * assets ; il range, trie et restitue (écran, rendu machine,
   * `var/last-boot.json`). Idempotent : un même point (code + message) déclaré
   * deux fois n'apparaît qu'une fois. Déclaré après l'écriture du bilan, il le
   * fait réécrire — hors de tout chemin de requête.
   *
   * @param notice - le point (code stable, gravité, constat, geste).
   */
  reportBootNotice(notice: IBootNotice): void {
    const notices = (this.bootNotices ??= []);
    if (
      notices.some(
        (n) => n.code === notice.code && n.message === notice.message,
      )
    ) {
      return;
    }
    notices.push(notice);
    if (this.bootSummaryWritten) this.writeBootSummary(this.getBootReport());
  }

  /**
   * Déclare une adresse à ouvrir, par son CHEMIN : le noyau la résout contre
   * l'origine de l'application (hôte et port viennent de la configuration, que
   * le module n'a pas à connaître). Idempotent sur l'identifiant ; déclarée
   * après l'écriture du bilan, elle le fait réécrire.
   *
   * @param link - identifiant stable, libellé, chemin (`/nodefony`).
   */
  reportBootLink(link: IBootLinkDeclaration): void {
    const links = (this.bootLinks ??= []);
    if (links.some((l) => l.id === link.id)) return;
    links.push(link);
    if (this.bootSummaryWritten) this.writeBootSummary(this.getBootReport());
  }

  /**
   * REMPLACE les lignes de détail d'une phase (vs {@link reportBootLine} qui
   * AJOUTE). Pour un producteur idempotent invoqué plusieurs fois qui reconstruit
   * la liste complète à chaque appel (ex. le wiring ORM, déclenché par N drivers,
   * itère tout le registre → « dernier gagne »).
   *
   * @param phase - libellé de la phase.
   * @param lines - liste complète des lignes (remplace l'existant ; vide = efface).
   */
  setBootLines(phase: string, lines: string[]): void {
    if (!lines.length) {
      this.bootLines?.delete(phase);
      return;
    }
    (this.bootLines ??= new Map()).set(phase, [...lines]);
  }

  /**
   * Lignes de détail déclarées pour une phase de boot (vide si aucune).
   *
   * @param phase - libellé de la phase.
   * @returns lignes dans l'ordre de déclaration.
   */
  getBootLines(phase: string): string[] {
    return this.bootLines?.get(phase) ?? [];
  }

  /**
   * Action corrective suggérée d'après les raisons d'échec — surfacée dans le
   * verdict (écran + log). Un `import()` qui échoue se lit par
   * {@link diagnoseMissingImport} : pair absent ⇒ `npm i`, module absent ⇒
   * `npm install`, fichier absent ⇒
   * `dist/` périmé.
   *
   * Le manifeste VIDE est traité en premier parce qu'il ne produit aucune raison
   * d'échec : rien n'ayant été tenté, `skipped` est vide et l'heuristique
   * suivante n'a rien à lire. C'est précisément l'état qui laissait le diagnostic
   * muet — il faut donc le nommer ici, à défaut de pouvoir le déduire.
   *
   * Le manifeste vide n'est signalé que sous un profil SERVEUR : une commande
   * batch ou un test qui boote sans manifeste est un cas nominal, et une
   * remédiation posée là serait un faux diagnostic recopié partout où le rapport
   * est lu.
   *
   * @param skipped - modules ignorés.
   * @param manifestEntries - entrées déclarées au manifeste `config.modules`.
   * @param serversExpected - le profil d'exécution attendait-il des serveurs.
   * @returns une phrase d'action, ou `null`.
   */
  private bootRemediationHint(
    skipped: IBootFailure[],
    manifestEntries: number,
    serversExpected: boolean,
  ): string | null {
    const emptyManifest = diagnoseEmptyManifest({
      serversExpected,
      manifestEntries,
      origin: this.appConfigOrigin,
    });
    if (emptyManifest) return emptyManifest;
    return diagnoseMissingImport(skipped);
  }

  /**
   * Log structuré du verdict de boot — émis **toujours** (prod incluse), donc
   * indépendant du `BootReporter` (qui n'existe qu'en dev). En non-TTY/prod c'est
   * la seule trace écran ; en dev TTY animé le sink est muté → va au backplane,
   * et le `BootReporter` rend le verdict joli (✓/⚠/⛔).
   *
   * @param report - verdict à logger.
   */
  private logBootVerdict(report: IBootReport): void {
    const skipped = report.modulesSkipped;
    if (!report.healthy) {
      const reasons = skipped
        .map((f) => `${f.module}: ${f.reason}`)
        .join(" · ");
      // Ce que la config DEMANDAIT, toujours — pas seulement ce qui a raté. Un
      // boot où rien n'a été tenté ne remplit aucune des listes d'échec : sans ce
      // décompte, le verdict décrit une absence de serveurs sans jamais dire que
      // le manifeste était vide, et l'enquête part vers les serveurs.
      this.log(
        `BOOT ÉCHEC — profil serveur mais aucun serveur en écoute` +
          ` · manifeste : ${report.manifestEntries} module(s) déclaré(s), ` +
          `${report.modulesLoaded.length} chargé(s)` +
          (skipped.length
            ? ` · ${skipped.length} module(s) en échec : ${reasons}`
            : "") +
          (report.remediation ? ` — ${report.remediation}` : ""),
        "CRITIC",
      );
      return;
    }
    if (skipped.length) {
      this.log(
        `BOOT dégradé — ${report.modulesLoaded.length} module(s) chargé(s), ` +
          `${skipped.length} en échec (fail-soft) : ` +
          skipped.map((f) => `${f.module} (${f.reason})`).join(" · "),
        "WARNING",
      );
      return;
    }
    const urls = report.serversListening.map((s) => s.url).join(", ");
    const gated = report.modulesGated.length
      ? `, ${report.modulesGated.length} ignoré(s) (policy/when/servesTraffic)`
      : "";
    const journal =
      report.warnings || report.errors
        ? ` · journal : ${report.errors} ERROR, ${report.warnings} WARNING`
        : "";
    this.log(
      `BOOT ok — ${report.modulesLoaded.length} module(s)${gated}, ` +
        `${report.serversListening.length} serveur(s) en écoute` +
        (urls ? ` (${urls})` : "") +
        journal,
      "NOTICE",
    );
    // Garde-fou observabilité MULTI-POD (honnêteté, pas de magie) — émis ICI (boot
    // complet, logging pleinement opérationnel), pas dans initializeLog (trop tôt).
    // En Kubernetes, un driver de vue LOCAL (memory/file/cluster-file) ne relit que
    // CE pod ; le nombre de replicas n'est pas connu du process et la destination
    // d'agrégation (Loki/OpenSearch) est un secret d'infra (12-factor) → on AVERTIT,
    // on ne choisit pas. NOTICE (pas WARNING) car mono-pod = faux positif toléré.
    const logCfg = this.options.log;
    if (
      shouldWarnPerPodView(
        isInKubernetes(),
        getActiveLogDriver()?.name,
        Boolean(logCfg?.loki?.url || logCfg?.opensearch?.url),
      )
    ) {
      this.log(
        `Kubernetes détecté + log.queryDriver="${getActiveLogDriver()?.name}" ` +
          `(vue PAR POD) : la relecture des logs ne couvre que CE pod. En multi-pod ` +
          `(replicas > 1), configure log.queryDriver="loki"|"opensearch" (+ URL) ` +
          `pour une vue globale.`,
        "NOTICE",
        "SYSLOG",
      );
    }
  }

  /**
   * Émet une phase de **lifecycle de boot** de façon GARDÉE (cf
   * `Event.emitAsyncGuarded`) : chaque hook de module est isolé par try/catch +
   * timeout ; un module qui throw ou se fige ne gèle/ne tue plus tout le boot. La
   * politique (propager vs fail-soft) est tranchée par {@link isBootErrorFatal}
   * d'après les tags `owner`/`critical` posés par `Module.setEvents()`.
   *
   * Remplace `fireAsync` **uniquement** dans la chaîne boot (`onPreRegister` →
   * `onPostReady`). Le hot path HTTP/WS garde `emitAsync` nu (aucun timer/alloc).
   *
   * @param event - phase lifecycle à émettre.
   * @param args - arguments passés aux hooks (typiquement `this`).
   * @returns le {@link IGuardedEmitResult} (results / errors / stopped).
   * @throws l'erreur d'un module critique en production (interrompt le boot).
   */
  async fireLifecycle(
    event: KernelEventsType,
    ...args: unknown[]
  ): Promise<IGuardedEmitResult> {
    this.log(`${colorLogEvent()} ${event} [guarded]`, "DEBUG");
    const warnMs = this.bootWarnMs();
    let fatalError: unknown = null;
    let hasFatal = false as boolean;
    const bootTimeout = this.bootTimeoutMs();
    const result = await super.emitAsyncGuarded(
      event,
      {
        // 🔴 Décidé PAR écouteur, et pas une fois pour toutes : l'action d'une
        // commande est câblée sur une phase du cycle de vie (`Command.setEvents`)
        // alors qu'elle n'est pas un hook de boot — c'est le travail demandé. La
        // borner faisait sortir le processus en **0 au milieu du travail** dès
        // qu'une commande dépassait vingt secondes : `doctor --deep` s'arrêtait
        // en plein `npm run test`, sans rapport et sans erreur.
        timeoutMs: (listener) => (isCommandAction(listener) ? 0 : bootTimeout),
        warnMs,
        onListenerError: (error: unknown, info: IGuardedListenerInfo) => {
          const { owner, critical, name } = readListenerTags(info.listener);
          // 🔴 L'échec de l'action d'une COMMANDE est toujours fatal — le
          // fail-soft ne la concerne pas, pour la même raison que la borne de
          // temps : elle n'est pas un module optionnel, elle est le programme.
          // Traitée comme un hook, une exception la faisait sortir en 0 sans
          // rien produire (`proxy:generate` muet chez l'utilisateur, sur un
          // simple `domains.filter is not a function`). Cf {@link tagCommandAction}.
          if (isCommandAction(info.listener)) {
            // Le nom vient de la commande COURANTE : le tag du listener ne
            // rendrait que « bound action », le nom que `Function.prototype.bind`
            // fabrique — il ne désigne personne pour qui lit le message.
            this.log(
              `commande "${this.command?.name ?? name ?? owner ?? "(anonyme)"}"${
                info.timedOut ? " [timeout]" : ""
              } — ${error instanceof Error ? error.message : String(error)}`,
              "ERROR",
            );
            if (this.debug && error instanceof Error && error.stack) {
              this.log(error.stack, "DEBUG");
            }
            if (error instanceof Error) {
              (error as { presented?: boolean }).presented = true;
            }
            fatalError = error;
            hasFatal = true;
            return true;
          }
          if (
            this.isBootErrorFatal(
              error,
              // `owner` (le module) d'abord ; à défaut le nom de la fonction —
              // un hook posé à la main n'a pas de propriétaire, mais il a
              // souvent un nom, et c'est tout ce qui permettra de le retrouver.
              owner ?? name,
              critical,
              info.timedOut,
              "lifecycle",
            )
          ) {
            fatalError = error;
            hasFatal = true;
            return true; // stoppe la chaîne lifecycle (le reste ne boote pas)
          }
          return; // fail-soft : on continue les autres modules
        },
        onListenerSlow: (info: IGuardedListenerInfo) => {
          const { owner, name } = readListenerTags(info.listener);
          this.log(
            `boot lifecycle: hook "${owner ?? name ?? "(anonyme)"}" lent ` +
              `(${Math.round(info.durationMs)}ms ≥ ${warnMs}ms) sur ${event}`,
            "NOTICE",
          );
        },
      },
      ...args,
    );
    if (hasFatal) {
      throw fatalError instanceof Error
        ? fatalError
        : new Error(String(fatalError));
    }
    return result;
  }

  /**
   * Initialise un service **sous garde de boot** (timeout + politique de criticité
   * via {@link guardInitialize}) si le service expose le hook `init`. Point
   * d'entrée commun à {@link addKernelService} (service kernel, `critical=true`) et
   * à {@link Module.addService} (service de module, criticité = celle du module
   * porteur), pour que les deux chemins d'init partagent la même résilience.
   *
   * @remarks Avant 2026-05-29 les services de module passaient par un `await` NU
   *   (aucun timeout) : un `init` qui pend (ex. `redis` = connexion réseau)
   *   gelait le boot indéfiniment. Désormais borné comme les services kernel.
   *
   * @param serviceInit - instance du service ; ne fait rien si `init` absent.
   * @param owner - propriétaire passé au hook : le {@link Module} ou ce {@link Kernel}.
   * @param critical - criticité transmise à {@link isBootErrorFatal}.
   */
  async guardServiceInitialize(
    serviceInit: ServiceWithInit,
    owner: Module<unknown> | Kernel,
    critical: boolean,
  ): Promise<void> {
    if (!serviceInit.init) {
      return;
    }
    this.log(`SERVICE INITIALIZE : ${serviceInit.name}`, "DEBUG");
    const init = serviceInit.init.bind(serviceInit);
    await this.guardInitialize(() => init(owner), serviceInit.name, critical);
  }

  /**
   * Applique la politique de criticité du boot à l'échec d'un service déclaré via
   * `@services([...])` — **construction (`new`) comprise**, pas seulement `init`.
   * Pendant symétrique de {@link guardServiceInitialize} pour le chemin décorateur.
   *
   * @remarks Le `catch` du décorateur `@services` avalait auparavant TOUT échec
   *   (`log(e, "ERROR")` et rien d'autre) : il n'atteignait ni cette politique —
   *   donc jamais fatal, **même en production** — ni le {@link getBootReport}, si
   *   bien qu'un boot amputé d'un service critique se déclarait « UP ». Un service
   *   qu'on ne peut pas CONSTRUIRE doit suivre exactement la règle de celui qu'on
   *   ne peut pas INITIALISER.
   *
   * @param error - l'échec remonté par `addService`/`loadService`.
   * @param serviceName - nom lisible (pour le log + le BootReport).
   * @param critical - criticité du module porteur ({@link Module.critical}).
   * @returns `true` si l'échec est fatal → l'appelant **doit** propager.
   */
  serviceBootErrorFatal(
    error: unknown,
    serviceName: string,
    critical: boolean,
  ): boolean {
    return this.isBootErrorFatal(error, serviceName, critical, false, "init");
  }

  /**
   * Exécute un `initialize()` (module ou service kernel) sous garde de boot :
   * borné par {@link bootTimeoutMs} et soumis à {@link isBootErrorFatal}. Un
   * `initialize` qui se fige (connexion réseau qui pend) ne gèle plus le boot.
   *
   * @param run - thunk qui lance l'`initialize` (déjà lié à son instance).
   * @param owner - nom du module/service (pour le log).
   * @param critical - criticité (module → `Module.critical` ; service kernel → `true`).
   */
  private async guardInitialize(
    run: () => Promise<unknown>,
    owner: string,
    critical: boolean,
  ): Promise<void> {
    try {
      await withTimeout(
        Promise.resolve(run()),
        this.bootTimeoutMs(),
        `initialize ${owner}`,
      );
    } catch (error) {
      const timedOut = error instanceof TimeoutError;
      if (this.isBootErrorFatal(error, owner, critical, timedOut, "init")) {
        throw error;
      }
    }
  }

  checkPath(myPath: string): string | null {
    if (!myPath) {
      return null;
    }
    const abs = path.isAbsolute(myPath);
    if (abs) {
      return myPath;
    }
    return path.resolve(this.path, myPath);
  }

  /**
   * Enveloppe IPC héritée (`type: "process:msg"`) vers le processus parent —
   * délégué à {@link KernelCluster.sendMessage} (hors du canal `nf-dev`).
   */
  sendMessage(
    message: unknown,
    handle?: SendHandle,
    options?: { swallowErrors?: boolean; keepOpen?: boolean | undefined },
    callback?: (error: Error | null) => void,
  ): boolean {
    return this.clusterLink.sendMessage(message, handle, options, callback);
  }

  memoryUsage(message?: string, severity: Severity = "DEBUG") {
    const { memory } = this.stats();
    for (const ele in memory) {
      switch (ele) {
        case "rss":
          this.log(
            `${message || ele} ( Resident Set Size ) PID ( ${
              this.pid
            } ) : ${CliKernel.niceBytes(memory[ele])}`,
            severity,
            `MEMORY ${ele}`,
          );
          break;
        case "heapTotal":
          this.log(
            `${message || ele} ( Total Size of the Heap ) PID ( ${
              this.pid
            } ) : ${CliKernel.niceBytes(memory[ele])}`,
            severity,
            `MEMORY ${ele}`,
          );
          break;
        case "heapUsed":
          this.log(
            `${message || ele} ( Heap actually Used ) PID ( ${
              this.pid
            } ) : ${CliKernel.niceBytes(memory[ele])}`,
            severity,
            `MEMORY ${ele}`,
          );
          break;
        case "external":
          this.log(
            `${message || ele} PID ( ${
              this.pid
            } ) : ${CliKernel.niceBytes(memory[ele])}`,
            severity,
            `MEMORY ${ele}`,
          );
          break;
      }
    }
  }

  stats(): Stats {
    const stat: Stats = {
      memory: process.memoryUsage(),
    };
    return stat;
  }

  /** Filtre l'instantané des interfaces — délégué à {@link KernelNetwork.interfacesFilter} (contrat et piège d'origine inclus). */
  interfacesFilter(filters?: FilterInterface): NetworkInterface {
    return this.network.interfacesFilter(filters);
  }

  getNetworkInterfaces(): { [name: string]: os.NetworkInterfaceInfo[] } {
    return this.network.getNetworkInterfaces();
  }

  getNetwork() {
    return this.network.getNetwork();
  }

  getFirstExternalInterface(
    family?: FamilyType,
  ): os.NetworkInterfaceInfo | undefined {
    return this.network.getFirstExternalInterface(family);
  }

  // async getProjectName(): Promise<string> {
  //   const res = await this.loadJson("package.json");
  //   return res.name as string;
  // }

  // async getProjectVersion(): Promise<string> {
  //   const res = await this.loadJson("package.json");
  //   return res.version as string;
  // }

  /**
   * Shutdown propre du kernel — fire `"onTerminate"` puis `CliKernel.quit(code)` sur next tick.
   *
   * Le drain complet (`fireAsync("onTerminate")` : bascule readiness → close WS
   * 1001 → drain HTTP → cleanup services) est borné par la deadline GLOBALE
   * `shutdownDeadline` (défaut 15 s, < grace period orchestrateur) : un listener
   * qui pend (SSE ouvert, store bloqué, module tiers) force la sortie code 1 —
   * jamais un process zombie qui attend le SIGKILL externe. `0` = filet désactivé.
   *
   * @param code - exit code Unix (0 = succès, 1+ = erreur).
   * @param quiet - muselle l'AFFICHAGE (le log « terminate : N ») — jamais le
   *   drain : une sortie voulue par l'utilisateur (Ctrl+C d'un menu) n'a pas à
   *   ressembler à un événement système.
   * @returns Promise résolue avec `this` (ou rejected si `quit()` throw).
   */
  /**
   * Vrai dès le premier {@link terminate} : l'application s'arrête.
   *
   * Posé AVANT la moindre phase d'arrêt (ADR-0027 D2), donc avant `onDrain` :
   * la sonde de disponibilité y lit qu'elle doit répondre 503, y compris pour
   * un arrêt reçu pendant le démarrage.
   */
  get isTerminating(): boolean {
    return this.terminationRequested;
  }

  async terminate(code?: number, quiet?: boolean): Promise<this> {
    // Aucun code demandé : on prend celui que le process porte DÉJÀ.
    // `process.exitCode` est la façon normale, en Node, de signaler un échec
    // sans sortir tout de suite — et c'est ce que font les commandes qui
    // écrivent une erreur puis rendent la main. Forcer 0 ici affichait
    // « terminate : 0 » sur un échec et faisait sortir le process en 0 : un
    // script, un `&&`, une CI ne voyaient rien.
    code ??= typeof process.exitCode === "number" ? process.exitCode : 0;
    // 🔴 **Un shutdown ne se rejoue pas.** Sans cette garde, deux appels
    // rejouaient TOUT : le log « terminate : N » (symptôme visible — deux
    // lignes, même PID, même milliseconde) mais surtout `fireAsync
    // ("onTerminate")`, donc la bascule de readiness, la fermeture des sockets
    // et le cleanup des services, une seconde fois sur un kernel déjà démonté.
    // La fenêtre est large : la sortie réelle n'a lieu qu'au `nextTick`, si
    // bien que tout appelant qui termine puis rend la main à un cadre qui
    // termine aussi (le menu et son geste choisi) passait deux fois.
    // On rend la promesse EN COURS plutôt qu'une erreur : un `await terminate()`
    // qui rejetterait au milieu d'un shutdown transformerait une redondance
    // bénigne en panne. Le premier appelant garde la main sur le code de sortie.
    if (this.terminating) {
      return this.terminating;
    }
    // AVANT l'appel : `doTerminate` lance les écouteurs `onDrain` sans attendre,
    // avant même que `this.terminating` ne reçoive sa promesse.
    this.terminationRequested = true;
    this.terminating = this.doTerminate(code, quiet);
    return this.terminating;
  }

  /**
   * Les deux phases de l'arrêt (ADR-0027), dans l'ordre : `onDrain` puis
   * `onTerminate`.
   *
   * - `onDrain` — cesser de servir : écouteurs lancés ENSEMBLE, le noyau attend
   *   le dernier. Chaque module draine son propre trafic ; un ordre interne
   *   (1001 avant le drain HTTP) appartient au module qui le porte.
   * - `onTerminate` — libérer : du DERNIER inscrit au premier, un à la fois.
   *   Ce dont un écouteur dépend a été mis en place avant lui, donc s'arrête
   *   après lui (systemd, POSIX `exit()`). Une inscription faite pendant la
   *   phase est appelée avant celles qui restent ; un écouteur retiré pendant
   *   la phase ne l'est pas.
   *
   * Un écouteur qui lève ou rejette est journalisé, marque l'arrêt en échec et
   * n'interrompt pas sa phase.
   *
   * @param run - suivi de l'arrêt (phase en cours, échec)
   * @param code - code de sortie demandé, transmis aux écouteurs
   */
  private async runShutdown(run: ShutdownRun, code: number): Promise<void> {
    if (this.listenerCount("onDrain") > 0) {
      this.log(`${colorLogEvent()} onDrain`, "DEBUG");
      const settled = await Promise.allSettled(
        this.rawListeners("onDrain").map((listener) =>
          this.callShutdownListener(listener, code),
        ),
      );
      for (const outcome of settled) {
        if (outcome.status === "rejected") {
          this.failShutdownListener(run, outcome.reason);
        }
      }
    }
    run.phase = "onTerminate";
    this.log(`${colorLogEvent()} onTerminate`, "DEBUG");
    // Relu à chaque tour : c'est ce qui honore une inscription ou un retrait
    // faits pendant la phase. Une trentaine d'écouteurs, une fois par arrêt.
    const called = new Set<EventListener>();
    for (;;) {
      const listeners = this.rawListeners("onTerminate");
      let next: EventListener | null = null;
      for (let i = listeners.length - 1; i >= 0; i--) {
        const candidate = listeners[i];
        if (candidate !== undefined && !called.has(candidate)) {
          next = candidate;
          break;
        }
      }
      if (next === null) return;
      called.add(next);
      try {
        await this.callShutdownListener(next, code);
      } catch (e) {
        this.failShutdownListener(run, e);
      }
    }
  }

  /**
   * Appelle un écouteur d'arrêt comme le ferait le bus (`this` = le bus,
   * arguments `(kernel, code)`) ; une exception synchrone devient un rejet.
   */
  private async callShutdownListener(
    listener: EventListener,
    code: number,
  ): Promise<unknown> {
    return Reflect.apply(listener, this.notificationsCenter, [this, code]);
  }

  /** Journalise l'échec d'un écouteur d'arrêt, avec sa phase. */
  private failShutdownListener(run: ShutdownRun, error: unknown): void {
    run.failed = true;
    this.log(`${run.phase} listener failed`, "ERROR");
    this.log(error, "ERROR");
  }

  /** Le shutdown lui-même — protégé de la ré-entrance par {@link terminate}. */
  private async doTerminate(code: number, quiet?: boolean): Promise<this> {
    // Libère le timer de park (daemon) : sinon il garderait l'event loop vivant après
    // le shutdown. Idempotent (no-op si jamais parké).
    if (this.parkTimer) {
      clearInterval(this.parkTimer);
      this.parkTimer = null;
    }
    if (!quiet) {
      this.log(`terminate : ${code}`);
    }
    // Les deux phases d'ADR-0027 sous UNE échéance. Chaque écouteur est isolé
    // (D4), donc `runShutdown` ne rejette pas ; le `catch` reste un filet : si
    // la deadline gagne, un rejet ultérieur serait un unhandledRejection.
    const run = new ShutdownRun();
    const drain = this.runShutdown(run, code).catch((e: unknown) => {
      this.log(e, "ERROR");
      run.failed = true;
    });
    const deadlineMs =
      this.options.shutdownDeadline ?? DEFAULT_SHUTDOWN_DEADLINE;
    let raced: unknown = null;
    if (deadlineMs > 0) {
      let deadlineTimer = null as NodeJS.Timeout | null;
      raced = await Promise.race([
        drain,
        new Promise((resolve) => {
          deadlineTimer = setTimeout(
            () => resolve(SHUTDOWN_DEADLINE),
            deadlineMs,
          );
          // Ne retient pas l'event-loop si le drain finit avant (clearTimeout
          // en défense, mais un one-shot CONSOLE ne doit pas rester vivant).
          deadlineTimer.unref();
        }),
      ]);
      if (deadlineTimer !== null) {
        clearTimeout(deadlineTimer);
      }
    } else {
      await drain;
    }
    if (raced === SHUTDOWN_DEADLINE) {
      this.log(
        `shutdown deadline exceeded (${deadlineMs} ms) — forcing exit, ${run.phase} listeners still pending`,
        "CRITIC",
      );
      code = 1;
    } else if (run.failed) {
      code = 1;
    }
    return new Promise((resolve, reject) => {
      process.nextTick(() => {
        this.log(
          `NODEFONY Kernel Life Cycle Terminate CODE : ${code}`,
          "DEBUG",
        );
        try {
          if (this.ownsProcess) CliKernel.quit(code);
          resolve(this);
        } catch (e) {
          this.log(e, "ERROR");
          reject(e instanceof Error ? e : new Error(String(e)));
        }
      });
    });
  }
}

export default Kernel;

export { Events };
