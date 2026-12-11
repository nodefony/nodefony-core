import type { IService } from "./IService";
import type { IModule } from "./IModule";
import type {
  IBootReport,
  IBootNotice,
  IBootLinkDeclaration,
} from "../kernel/bootReport";
import type { IReadinessContributor } from "../kernel/readinessRegistry";
import type { IRunProfile } from "../kernel/runProfile";
import type { KernelNetworkResult } from "../kernel/kernelNetwork";
import type FileClass from "../FileClass";
import type { EnvironmentType, DebugType } from "./globals";
import type { ICliKernel } from "./ICliKernel";
import type { IInfra, IStoreResolution } from "../config/infra";
import type { ICommand } from "./ICommand";
import type { IHeldServicesClient } from "./IHeldServicesClient";

// Redéfini localement — import circulaire impossible (Kernel.ts → Service.ts → IService.ts → IKernel.ts).
// Le profil d'exécution, lui, vient de `kernel/runProfile.ts` (module feuille : aucun cycle).
type EventsType = Record<string, number>;
// Redéfini depuis Kernel.ts (trunkType)
type TrunkType = "javascript" | "typescript" | null;

// Résultat de Kernel.getNetwork() — défini par le module feuille `kernel/kernelNetwork.ts`.
export type { KernelNetworkResult } from "../kernel/kernelNetwork";

/**
 * Contrat public du Kernel nodefony.
 * Utilisé comme type de IService.kernel pour éviter l'import circulaire
 * Kernel.ts → Service.ts → IService.ts → IKernel.ts → Kernel.ts.
 *
 * IModule sera ajouté quand IModule sera défini (getModule/modules typés object pour l'instant).
 * command/commandArgs typés object/unknown[] — ICommand session dédiée.
 */
export interface IKernel extends IService {
  // ─── Identité & environnement ───────────────────────────────────────────────
  runProfile: IRunProfile;
  readonly version: string;
  readonly environment: EnvironmentType;
  readonly debug: DebugType;
  readonly projectName: string;
  readonly path: string;
  /**
   * Répertoire des données runtime PERSISTÉES (`<path>/var`) — base commune des
   * stores fichier (passkeys, TOTP, sessions) et bases SQLite. Gitignoré ; garanti
   * créé au boot (comme `tmpDir`, éphémère). Absent tant que le Kernel n'a pas booté.
   */
  readonly varDir?: FileClass;
  readonly isDev: boolean;
  readonly isProd: boolean;
  /**
   * Infra déclarée (`database`/`cache`/`logs`) résolue depuis l'environnement
   * (URLs `NF_DATABASE_URL`/`NF_REDIS_URL`/…). Mémoïsée — consommée par les
   * briques dont le store vaut `"auto"` (`resolveAutoStore`).
   */
  readonly infra: IInfra;
  /**
   * Résolutions EFFECTIVES des stores de persistance, capturées au boot par
   * chaque brique (`registerStoreResolution`) — la vérité vécue (replis inclus),
   * alimente l'écran Studio « Stores ». Vide tant qu'aucune brique n'a résolu.
   */
  readonly storeResolutions: IStoreResolution[];
  /**
   * Enregistre la résolution effective d'une brique de persistance (idempotent
   * par `brick` — la dernière résolution gagne). La provenance est dérivée de
   * `configured` (`"auto"` → `"infra"`, sinon `"explicit"`). Appelé au boot,
   * après le `log()` de résolution du consommateur.
   */
  registerStoreResolution(
    resolution: Omit<IStoreResolution, "provenance">,
  ): void;
  /**
   * L'environnement FOURNIT-il un vrai terminal ? Résolu une fois au boot
   * (`process.stdout.isTTY`, surchargeable `NF_NO_TTY`). Volet « environnement » qui
   * complète `runProfile.interactive` (besoin déclaré) : un prompt n'a de sens que si
   * `runProfile.interactive && kernel.isTTY`. Cloud-native (pod/CI) → toujours `false`.
   */
  readonly isTTY: boolean;

  // ─── Processus ─────────────────────────────────────────────────────────────
  readonly pid: number;
  readonly platform: NodeJS.Platform;

  // ─── Système de fichiers ─────────────────────────────────────────────────────
  /** Répertoire temporaire du projet (`<cwd>/tmp`), initialisé au boot. */
  tmpDir?: FileClass;

  // ─── Lifecycle flags ───────────────────────────────────────────────────────
  readonly started: boolean;
  readonly booted: boolean;
  readonly ready: boolean;
  readonly postReady: boolean;
  /** Supprime les bannières serveurs sous l'écran de boot animé (dev). */
  readonly suppressBootBanners: boolean;

  // ─── Events kernel ─────────────────────────────────────────────────────────
  readonly Events: Readonly<EventsType>;
  readonly progress: number;

  // ─── Trunk ─────────────────────────────────────────────────────────────────
  readonly trunk: TrunkType;

  // ─── Commande CLI ──────────────────────────────────────────────────────────
  command: ICommand | null;
  commandArgs: unknown[];

  // ─── Réseau ────────────────────────────────────────────────────────────────
  domain: string;

  // ─── CLI ───────────────────────────────────────────────────────────────────
  cli: ICliKernel | null;

  // ─── Modules ───────────────────────────────────────────────────────────────
  readonly modules: Record<string, IModule>;

  // ─── Méthodes publiques ────────────────────────────────────────────────────
  start(): Promise<this>;
  /** `quiet` muselle l'affichage (log « terminate : N ») — jamais le drain. */
  terminate(code?: number, quiet?: boolean): Promise<this>;
  /**
   * Vrai dès le premier `terminate()`, avant toute phase d'arrêt (ADR-0027) :
   * la sonde de disponibilité y lit qu'elle doit répondre 503.
   */
  readonly isTerminating: boolean;
  isTrunk(): Promise<TrunkType>;
  isModule(subclass: unknown): boolean;
  addModule(Mod: unknown, ...args: unknown[]): Promise<IModule>;
  loadModule(nameOrPath: string): Promise<IModule>;
  getModule(name: string): IModule | undefined;
  getModules(): Record<string, IModule>;
  /**
   * Remplace la configuration FIGÉE d'un module (édition à chaud en
   * développement) : `mod.options` et le registre lu par `useConfig`.
   */
  replaceModuleOptions(mod: IModule, options: Record<string, unknown>): void;
  getNetwork(): KernelNetworkResult;
  checkPath(myPath: string): string | null;
  isCommandComplete(progress: number): boolean;

  // ─── Diagnostic de boot (BootReport + canal de détails par phase) ────────────
  /** Verdict agrégé du dernier boot (modules, serveurs, santé) — vérité unique. */
  getBootReport(): IBootReport;
  /**
   * Ce module a-t-il été écarté à dessein de ce run — `policy`, `when(config)`
   * ou run allégé d'une commande de module (ADR-0032) ? Pour le code qui dépend
   * d'un autre module et doit alors se taire plutôt qu'écrire une `ERROR`.
   *
   * @param name - le nom d'entrée du manifeste (`"@nodefony/frontend"`).
   */
  isModuleGated(name: string): boolean;
  /** AJOUTE une ligne de détail à afficher sous une phase de boot (canal neutre). */
  reportBootLine(phase: string, line: string): void;
  /** REMPLACE les lignes de détail d'une phase (producteur idempotent). */
  setBootLines(phase: string, lines: string[]): void;
  /** Lignes de détail déclarées pour une phase de boot. */
  getBootLines(phase: string): string[];
  /** Déclare un point d'attention du démarrage (constat + geste), rendu au bilan. */
  reportBootNotice(notice: IBootNotice): void;
  /** Déclare une adresse à ouvrir, par son chemin sur l'application. */
  reportBootLink(link: IBootLinkDeclaration): void;

  // ─── Disponibilité (ce qui retient la mise en service — `/readyz`) ───────────
  /**
   * Nombre de composants qui retiennent la mise en service — `0` = disponible.
   * Verdict DÉJÀ calculé : le lire ne déclenche aucune vérification.
   */
  readonly readinessBlocked: number;
  /**
   * Ce processus a-t-il le droit de recevoir du trafic ?
   *
   * La règle de mise en service, en UN point : cycle de démarrage TERMINÉ
   * (`postReady`) et aucun composant qui retienne. Lue telle quelle par la
   * sonde `/readyz` et par le champ `ready` du plan d'administration — les
   * recomposer chacun de son côté les a déjà fait diverger.
   */
  readonly servable: boolean;
  /**
   * Pose le verdict de disponibilité d'un composant nommé (schéma en retard,
   * cache froid…). Un seul `false` suffit à faire rendre 503 à `/readyz` ;
   * `/livez` reste 200 — un état externe ne se répare pas par un redémarrage.
   *
   * `blocking: false` publie l'état SANS retenir le trafic ; `action` porte le
   * geste qui lèverait le verdict, prêt à taper — le démarrage l'affiche à côté
   * de la cause, parce qu'une cause sans geste laisse chercher.
   */
  setReadiness(
    name: string,
    ready: boolean,
    reason?: string,
    blocking?: boolean,
    action?: string,
  ): void;
  /** Retire un contributeur : sa voix ne retient plus rien. */
  clearReadiness(name: string): void;
  /** État de chaque contributeur — pour un diagnostic, jamais pour la sonde. */
  readinessReport(): IReadinessContributor[];
  /**
   * Le client des services PORTÉS par le superviseur de développement pour
   * `owner` (ADR-0030), ou `null` sans superviseur — le module tient alors
   * ses services lui-même. L'appel vaut déclaration du propriétaire : à faire
   * avant `onPostReady`, sinon ses services sont balayés puis relancés.
   */
  heldServices(owner: string): IHeldServicesClient | null;
}
