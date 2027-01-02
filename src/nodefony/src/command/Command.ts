/* eslint-disable @typescript-eslint/no-explicit-any */
import { chargePrompts } from "../cli/prompts";
import Service, { DefaultOptionsService } from "../Service";
import Container, { Scope } from "../Container";
//import Event from "../Event";
import { Severity, Msgid, Message } from "../syslog/Pdu";
import Cli from "../Cli";
import CliKernel from "../kernel/CliKernel";
import {
  Command as Cmd,
  program,
  Option,
  Argument,
  ParseOptions,
} from "commander";
import Builder from "./Builder";
import { extend } from "../Tools";
import type { KernelEventKey, RunLifetime } from "../types/ICommand";
import type { IRunProfile } from "../kernel/runProfile";
import type {
  ICommandResult,
  ICompleteContext,
  ICompletionItem,
  IReadStateContext,
} from "./readState";
import type { ICommandAgentTool } from "./commandInput";
import { tagCommandAction } from "../kernel/lifecycleTags";
import { usageHint } from "../cli/usageHint";
import {
  ask,
  canAsk,
  QUESTION_CANCELLED_EXIT_CODE,
  QuestionCancelledError,
  QuestionRefusedError,
  type IAskOptions,
} from "../cli/ask";
import type { IQuestionFooterOptions } from "../cli/questionFooter";
import type {
  ICheckboxQuestion,
  IConfirmQuestion,
  IInputQuestion,
  IListQuestion,
  IQuestion,
  ISecretQuestion,
  ISelectQuestion,
  QuestionValue,
} from "../cli/question";

interface OptionsCommandInterface extends DefaultOptionsService {
  showBanner?: boolean;
  kernelEvent?: KernelEventKey;
  /**
   * Durée de vie du run (capability déclarative). `"oneshot"` (défaut) = terminate une
   * fois `kernelEvent` atteint ; `"longrunning"` = daemon CONSOLE → le Kernel parke au
   * lieu de terminer (cf `Kernel.finishOrPark`). Les serveurs n'ont pas besoin de ce flag
   * (leurs sockets gardent le process vivant) ; il vise les daemons sans serveur.
   */
  lifetime?: RunLifetime;
  /**
   * Profil d'exécution DÉCLARÉ (capability statique, cf `IRunProfile`). Appliqué par
   * `CliKernel.resolveCommand()` au moment où la commande est résolue — quel que soit
   * l'instant du match (built-in avant boot, commande de module à `onPreRegister`).
   * C'est ce qui permet à une commande de MODULE d'être serveur (`servers: true` +
   * `kernelEvent: "onPostReady"`). Les profils DYNAMIQUES (dev parent/enfant,
   * master/worker cluster) restent posés par `setRunProfile()` dans `onKernelStart`.
   */
  runProfile?: IRunProfile;
  /**
   * La commande, une fois lancée, SERT du trafic — dans ce process ou dans ceux
   * qu'elle démarre (workers d'un cluster, enfant d'un superviseur).
   *
   * 🔴 Ce n'est PAS `runProfile.servers`, et la différence est le sujet. Le
   * profil serveur d'une commande de lancement est posé DYNAMIQUEMENT dans
   * `onKernelStart` (master console, worker serveur) — APRÈS l'import de
   * l'`env.ts` de l'application, où la garde `requiredIn` a déjà rendu son
   * verdict. Lu sur le profil, ce verdict valait « console » pour tout
   * `nodefony production` : un secret « requis en production » n'y était
   * JAMAIS exigé. Déclarer l'INTENTION ici la rend lisible dès le choix de la
   * commande, sans rien monter : un profil `servers: true` statique ouvrirait
   * les serveurs du master à `onReady`, avant que `onKernelStart` ne le repasse
   * en console.
   */
  servesTraffic?: boolean;
  /**
   * Boot SILENCIEUX pour CETTE commande (capability déclarative).
   *
   * 🔴 Le journal de cycle de vie n'est pas la SORTIE d'une commande. Vécu :
   * `nodefony inspect modules` rendait trente lignes de `MODULE ADD`, de stores
   * résolus et d'avertissements TLS avant son tableau — la réponse à la
   * question posée arrivait en dernier, sous un mur que personne n'a demandé.
   *
   * Déclaré ICI plutôt que posé par chaque commande : le constructeur d'une
   * commande s'exécute pour TOUTES les invocations du CLI, si bien qu'un
   * `cli.quietBoot = true` écrit dans un constructeur rendrait muet le serveur
   * de développement. Le CLI ne l'applique qu'à la commande RÉELLEMENT demandée.
   *
   * Ne cache jamais une erreur : seuls NOTICE et INFO tombent, `EMERGENCY..ERROR`
   * restent, et `-d/--debug` rétablit tout.
   */
  quietBoot?: boolean;
  /**
   * Le groupe d'INTENTION sous lequel l'aide range cette commande.
   *
   * 🔴 Déclaré par la commande elle-même, jamais déduit de son propriétaire.
   * L'aide groupait par ORIGINE du code (« Commands: », « Module drizzle »),
   * seul axe qu'un programme sache dériver seul — et le seul que personne ne
   * cherche : on ne demande pas « qu'offre le module http ? », on demande
   * comment lancer, ce qui cloche, comment faire évoluer. Une table tenue à
   * part par le CLI aurait le défaut inverse : elle ne connaît pas les
   * commandes des modules, qui n'existent pas encore quand elle s'écrit.
   *
   * Les valeurs vivent dans `HELP_GROUPS` (`cli/helpReport.ts`) : un groupe
   * inconnu n'est pas une erreur — la commande tombe sous le module qui la
   * porte, ce qui reste vrai pour un module tiers.
   */
  helpGroup?: string;
  /**
   * Des invocations COMPLÈTES qui marchent, telles qu'on les tape
   * (`"nodefony orm:generate --name ajout_du_titre"`).
   *
   * 🔴 C'est ce qui remet sur la voie après un refus d'usage. Vécu (banc
   * devkit) : sur 36 tours, 4 gestes perdus sur un refus qui disait ce qui
   * était faux sans dire la bonne forme — et le seul refus qui nommait le
   * geste exact a remis l'agent sur la voie en un tour. Les deux premiers
   * sont écrits sous toute erreur d'usage (`cli/usageHint.ts`), tous sous
   * `--help`. Une seule source : aucun texte n'est recopié ailleurs.
   *
   * Chaque commande du dépôt en déclare au moins un, qui commence par
   * `nodefony <nom>` — gate `tests/commandDescriptions.test.ts`.
   *
   * ⚡ Une liste DÉRIVÉE (d'une page d'usage, d'un catalogue) se passe en
   * FONCTION : le constructeur de chaque commande tourne à CHAQUE lancement du
   * CLI, et les exemples ne servent que sous un refus ou un `--help`.
   */
  examples?: readonly string[] | (() => readonly string[]);
  /**
   * Ce que l'invite du serveur de développement fait de cette commande.
   * `"refuse"` : elle ne s'y lance jamais, la bande et Tab ne la proposent
   * pas, et une saisie qui la nomme est refusée en le disant.
   *
   * 🔴 À DÉCLARER par toute commande qui démarre, arrête ou supervise un
   * runtime (`servesTraffic`, `lifetime: "longrunning"`), ou qui prend le
   * terminal : lancée depuis l'invite, elle tuerait le superviseur qui la
   * lance, ou lui disputerait ses ports. Une liste tenue à part par l'invite
   * oubliait les commandes des modules, qui n'existent pas quand elle
   * s'écrit — la déclaration voyage avec la commande, jusqu'au manifeste.
   * Gate : `tests/promptRefusal.test.ts`.
   *
   * `"requires-app"` : la commande se lance, mais ne se relance pas sur un
   * serveur en crash (cf {@link PromptPolicy}).
   */
  prompt?: PromptPolicy;
  /**
   * Ce que cette commande dit d'elle-même à un AGENT. Toute commande qui porte
   * {@link Command.readState} devient un outil de la porte MCP de
   * développement, sans rien écrire ici ; cette clé précise la description, les
   * scopes, les arguments — ou refuse.
   *
   * 🔴 `false` : jamais servie à un agent. À poser sur une commande dont la
   * sortie porte un secret (une clé émise, un jeton) : ce qu'un agent lit part
   * dans le contexte d'un modèle.
   */
  agentTool?: false | ICommandAgentTool;
}

/**
 * Ce que l'invite du serveur de développement fait d'une commande.
 *
 * - `"refuse"` : elle ne s'y lance jamais (runtime, arrêt, terminal pris).
 * - `"requires-app"` : elle n'a de sens que sur l'application DÉMARRÉE — son
 *   sous-processus la boote. Serveur en crash, l'invite répond « l'application
 *   ne démarre pas — essayez doctor » au lieu de relancer un boot qui
 *   échouerait de la même façon (`service/dev/liveRoute.ts#LiveCommandRoute`).
 */
export type PromptPolicy = "refuse" | "requires-app";

export type CommandArgs = unknown[];

/** Les exemples tels que déclarés : liste, ou fonction pas encore appelée. */
type ExamplesSource = readonly string[] | (() => readonly string[]);

/**
 * Les exemples déclarés, rangés par commande Commander — le seul objet que
 * le CLI tient en main quand l'analyse refuse une invocation. Une commande de
 * module n'est rangée dans aucun registre du CLI (`Module.commands`) : c'est
 * par Commander qu'on la retrouve.
 */
const EXAMPLES = new WeakMap<Cmd, ExamplesSource>();

/**
 * Les politiques d'invite déclarées, rangées par commande Commander — même
 * raison que {@link EXAMPLES} : le manifeste se bâtit depuis Commander, où les
 * commandes des modules sont les seules à se retrouver.
 */
const PROMPT_POLICIES = new WeakMap<Cmd, PromptPolicy>();

/**
 * La politique d'invite qu'une commande Commander a déclarée (`prompt`).
 *
 * @param cmd - la commande telle que Commander la tient.
 * @returns sa politique, ou `undefined` si elle n'en déclare pas.
 */
export function commandPromptPolicy(cmd: Cmd): PromptPolicy | undefined {
  return PROMPT_POLICIES.get(cmd);
}

/**
 * L'extrait de doc d'une commande Commander après un refus d'usage — usage,
 * options, deux exemples, chemin de l'aide (`cli/usageHint.ts`). La SEULE
 * composition : sous une erreur de Commander comme sous un argument
 * qu'aucun terminal ne peut demander ({@link Command.refuseMissingArgument}).
 *
 * @param cmd - la commande telle que Commander la tient.
 * @param code - le code du refus (`commander.missingArgument`…).
 * @param message - la ligne du refus.
 * @returns les lignes à écrire sur la sortie d'erreur, ou `null` si le code
 *   n'est pas un mauvais usage.
 */
export function commandUsageHint(
  cmd: Cmd,
  code: string,
  message: string,
): string | null {
  return usageHint(code, message, {
    name: cmd.name(),
    usage: cmd.usage(),
    flags: cmd.options.filter((o) => !o.hidden).map((o) => o.flags),
    examples: commandExamples(cmd),
  });
}

/**
 * Les exemples qu'une commande Commander a déclarés (`examples`).
 *
 * Une déclaration en fonction n'est appelée qu'ici, au premier besoin, puis
 * retenue.
 *
 * @param cmd - la commande telle que Commander la tient.
 * @returns ses exemples, ou une liste vide si elle n'en déclare pas (commande
 *   d'un module tiers, ou posée hors de `Command`).
 */
export function commandExamples(cmd: Cmd): readonly string[] {
  const source = EXAMPLES.get(cmd);
  if (source === undefined) return [];
  if (typeof source !== "function") return source;
  const resolved = source();
  EXAMPLES.set(cmd, resolved);
  return resolved;
}

const defaultCommandOptions: OptionsCommandInterface = {
  showBanner: true,
  kernelEvent: "onRegister",
  lifetime: "oneshot",
};

/**
 * Classe Command représente une commande dans l'application.
 *
 * @class
 * @extends Service
 */

/**
 * Les valeurs SUGGÉRÉES d'une option, pour la complétion du shell.
 *
 * Un registre à part plutôt qu'un champ posé sur l'objet de commander : ce sont
 * ses objets, et les muter ferait dépendre le produit d'un détail non
 * documenté. `WeakMap` parce qu'une option morte ne doit rien retenir.
 */
export const OPTION_SUGGESTIONS = new WeakMap<Option, readonly string[]>();

class Command extends Service {
  public cli: Cli | CliKernel;
  public command: Cmd;
  public program: typeof program;
  public json: boolean = false;
  public debug: boolean = false;
  public interactive: boolean = false;
  private forceInteractive: boolean = false;
  public builder: Builder | null = null;
  /**
   * Namespace `@inquirer/prompts` — chargé LAZY via {@link loadPrompts} (import
   * dynamique) uniquement pour les commandes interactives. Évite ~39 ms + ~7 MB
   * d'import eager sur CHAQUE boot non-interactif (la quasi-totalité). Peuplé par
   * `action()` pour une commande interactive.
   *
   * @deprecated Depuis 10.1, retiré en 11.0 : poser la question par
   * `Command.ask()` (moteur unique, réponse par drapeau, refus sans terminal,
   * annulation en 130). Le champ reste peuplé à l'identique toute la série 10.
   */
  public prompts!: typeof import("@inquirer/prompts");
  /** Options de la commande — le type précis du champ hérité de `Service`. */
  declare public options: OptionsCommandInterface;
  public response: Record<string, any> = {};
  public kernelEvent: KernelEventKey = "onRegister";
  /** Durée de vie déclarée (cf {@link OptionsCommandInterface.lifetime}). */
  public lifetime: RunLifetime = "oneshot";
  /** Profil d'exécution déclaré (cf {@link OptionsCommandInterface.runProfile}) — `null` si non déclaré. */
  public runProfile: IRunProfile | null = null;
  /** Boot silencieux déclaré (cf {@link OptionsCommandInterface.quietBoot}). */
  public quietBoot: boolean = false;
  /** Intention de servir du trafic (cf {@link OptionsCommandInterface.servesTraffic}). */
  public servesTraffic: boolean = false;
  // Hooks lifecycle optionnels — un par phase du Kernel (cf Events bitmask). Câblés
  // LAZY dans setEvents() : un `kernel.once(...)` n'est posé QUE si la commande définit
  // le hook → 0 listener / 0 coût pour les commandes qui ne l'utilisent pas (règle perf).
  // Disponibles pour TOUS les modes (serveur / batch one-shot / daemon CONSOLE). `onInit`
  // n'est pas exposé : il fire dans le constructeur du Kernel, avant que la commande y soit liée.
  public onKernelPreStart?(...args: unknown[]): Promise<void>;
  public onKernelStart?(...args: unknown[]): Promise<void>;
  public onKernelPreRegister?(...args: unknown[]): Promise<void>;
  public onKernelRegister?(...args: unknown[]): Promise<void>;
  public onKernelPreBoot?(...args: unknown[]): Promise<void>;
  public onKernelBoot?(...args: unknown[]): Promise<void>;
  public onKernelReady?(...args: unknown[]): Promise<void>;
  public onKernelServersReady?(...args: unknown[]): Promise<void>;
  public onKernelPostReady?(...args: unknown[]): Promise<void>;
  /** Cleanup / graceful shutdown — fire à `terminate()` (reçoit le code en dernier arg). */
  public onKernelTerminate?(...args: unknown[]): Promise<void>;
  /**
   * LIT l'état de l'application et le rend en parts, sans sortie standard,
   * sans `terminate`, sans toucher `process.exitCode` ni `kernel.command` —
   * c'est ce qui permet au serveur vivant de l'appeler pour l'invite du
   * superviseur (ADR-0013, amendement #538 lot 3). FACULTATIF : absente, la
   * commande part en sous-processus.
   *
   * **Lecture seule** : une convention, que rien ne prouve — écrire, générer
   * ou changer le cycle de vie depuis ici agirait dans le serveur vivant.
   * `generate()` appelle le même producteur : la CLI et l'invite ne peuvent
   * pas rendre deux verdicts pour la même donnée.
   *
   * **Rend la main vite** : elle tourne sur la boucle du serveur, que les
   * requêtes, le flux d'un modèle et les outils d'un agent partagent. Tout
   * travail SYNCHRONE y bloque tout le reste — pas de parcours de l'arbre des
   * sources, pas de calcul long d'un tenant ; ce qui attend une E/S l'attend en
   * asynchrone. Repère mesuré sur l'application du dépôt : `env` ~12 ms,
   * `inspect config --json` ~27 ms. Une lecture plus lourde se découpe
   * (`ctx.progress`) ou reste en sous-processus (`null`).
   *
   * @param args - les arguments après le nom de la commande (`["--json"]`).
   * @param ctx - largeur, abandon, étapes.
   * @returns le résultat, ou `null` : pas en direct pour CES arguments.
   */
  public readState?(
    args: readonly string[],
    ctx: IReadStateContext,
  ): Promise<ICommandResult | null>;

  /**
   * Propose les mots qui peuvent suivre — Tab dans l'invite du superviseur,
   * servi par le serveur vivant (`command.complete`, forme LSP). Ce que le
   * manifeste ne connaît pas : les VALEURS que seule l'application qui tourne
   * sait nommer (`env NF_<Tab>` → les variables qu'elle déclare et lit).
   * FACULTATIVE : absente, Tab ne propose que le manifeste — options et
   * sous-commandes.
   *
   * Même contrat que {@link Command.readState} : lecture seule, et elle rend
   * la main vite — Tab doit rester imperceptible, l'invite n'attend pas plus
   * d'une seconde. Un `detail` ne porte jamais une valeur : la bande
   * s'affiche à l'écran.
   *
   * @param args - les mots après le nom de la commande, le dernier étant le
   *   mot en cours (vide après un blanc) : `["--json", "NF_"]`.
   * @param ctx - l'abandon.
   * @returns les propositions qui prolongent le dernier mot, ou `null` : rien
   *   à proposer ici (le manifeste suffit).
   */
  public complete?(
    args: readonly string[],
    ctx: ICompleteContext,
  ): Promise<readonly ICompletionItem[] | null>;
  public currentCommand?: Cmd | undefined;
  private eventsRegistered: boolean = false;
  /**
   * Crée une instance de Command.
   *
   * @constructor
   * @param {string} name - Nom de la commande.
   * @param {string} [description] - Description de la commande.
   * @param {Cli} cli - Instance de la classe Cli.
   * @param {OptionsCommandInterface} [options] - Options spécifiques à la commande.
   */
  constructor(
    name: string,
    description: string = "",
    cli: Cli | CliKernel,
    options?: OptionsCommandInterface,
  ) {
    const container: Scope | Container | null | undefined = cli.container;
    //const notificationsCenter = cli?.notificationsCenter;
    const myoptions = extend(
      {},
      defaultCommandOptions,
      options,
    ) as OptionsCommandInterface;
    super(
      name,
      <Container>container,
      null, //<Event>notificationsCenter,
      myoptions,
    );
    this.cli = cli;
    // Une Cli construite avec `commander: false` n'en a pas : l'annoncer ici,
    // plutôt qu'une TypeError sur `addCommand` quelques lignes plus bas.
    if (!cli.commander) {
      throw new Error(`Command ${name} : la Cli n'a pas de commander`);
    }
    this.program = cli.commander;
    this.kernelEvent = this.options.kernelEvent ?? this.kernelEvent;
    this.lifetime = this.options.lifetime ?? "oneshot";
    this.runProfile = this.options.runProfile ?? null;
    this.quietBoot = this.options.quietBoot === true;
    this.servesTraffic = this.options.servesTraffic === true;
    this.command = this.createCommand(name, description);
    this.command.action(async (...args: unknown[]) => {
      if (this.kernel) {
        // Parse PUR : le match commander ne fait que SIGNALER la commande résolue.
        // Tout le câblage lifecycle (mutation kernel, runProfile déclaré, hooks) est
        // centralisé dans CliKernel.resolveCommand — point unique de résolution.
        (this.cli as CliKernel).resolveCommand(this, args);
        return;
      }
      // ATTENDRE l'action : sans ça, un `generate()` qui rejette produit une
      // « unhandled rejection » flottante (commander ne peut pas l'attendre via
      // `parseAsync`). La propager rend l'erreur capturable.
      await this.action(...args);
    });
  }
  setEvents(...args: unknown[]): void {
    if (this.kernel && !this.eventsRegistered) {
      this.eventsRegistered = true;
      // Câblage LAZY phase par phase (ordre chronologique du boot) : un listener
      // n'est posé que si le hook est défini → aucun coût pour les commandes qui ne
      // l'utilisent pas. Couvre tous les modes (serveur / batch / daemon).
      if (this.onKernelPreStart) {
        this.kernel.once(
          "onPreStart",
          this.onKernelPreStart.bind(this, ...args),
        );
      }
      if (this.onKernelStart) {
        this.kernel.once("onStart", this.onKernelStart.bind(this, ...args));
      }
      if (this.onKernelPreRegister) {
        this.kernel.once(
          "onPreRegister",
          this.onKernelPreRegister.bind(this, ...args),
        );
      }
      if (this.onKernelRegister) {
        this.kernel.once(
          "onRegister",
          this.onKernelRegister.bind(this, ...args),
        );
      }
      if (this.onKernelPreBoot) {
        this.kernel.once("onPreBoot", this.onKernelPreBoot.bind(this, ...args));
      }
      if (this.onKernelBoot) {
        this.kernel.once("onBoot", this.onKernelBoot.bind(this, ...args));
      }
      if (this.onKernelReady) {
        this.kernel.once("onReady", this.onKernelReady.bind(this, ...args));
      }
      if (this.onKernelServersReady) {
        this.kernel.once(
          "onServersReady",
          this.onKernelServersReady.bind(this, ...args),
        );
      }
      if (this.onKernelPostReady) {
        this.kernel.once(
          "onPostReady",
          this.onKernelPostReady.bind(this, ...args),
        );
      }
      if (this.onKernelTerminate) {
        // onTerminate fire avec (kernel, code) → le hook les reçoit après ...args.
        this.kernel.once(
          "onTerminate",
          this.onKernelTerminate.bind(this, ...args),
        );
      }
      // 🔴 MARQUÉE comme action de commande : c'est le TRAVAIL demandé, pas un
      // hook de boot — donc ni bornée par le délai de démarrage, ni soumise au
      // fail-soft de la résilience de boot. Sans ce marquage, `fireLifecycle`
      // traitait la commande comme un module optionnel cassé : elle sortait en
      // **0 sans avoir rien fait**, timeout comme exception. Le raisonnement
      // complet vit sur {@link tagCommandAction}.
      this.kernel.once(
        this.kernelEvent,
        tagCommandAction(this.action.bind(this, ...args)),
      );
    }
  }

  isComplete(): boolean {
    if (this.kernel) {
      return this.kernel.isCommandComplete(
        this.kernel.Events[this.kernelEvent] ?? 0,
      );
    }
    throw new Error(`Kernel not found`);
  }

  description(): string {
    return this.command.description();
  }

  /**
   * Charge `@inquirer/prompts` à la demande (import dynamique, idempotent) et le pose
   * sur {@link prompts}. Appelé pour les commandes interactives — garde l'import lourd
   * (~39 ms / ~7 MB) HORS du boot des commandes non-interactives.
   *
   * @deprecated Depuis 10.1, retiré en 11.0 : `Command.ask()` ne demande
   * aucun chargement. Comportement inchangé toute la série 10.
   */
  public async loadPrompts(): Promise<void> {
    // Champ `!` : `undefined` jusqu'au premier appel, et c'est un comportement
    // observable (un appelant peut tester `cmd.prompts`). Le type le dit
    // toujours présent ; ce test est ce qui le rend vrai.
    // oxlint-disable-next-line typescript/no-unnecessary-condition, typescript/no-deprecated -- l'API dépréciée elle-même
    if (!this.prompts) {
      // ⭐ Par la porte UNIQUE, jamais par un import direct : les questions en
      // sortent ANCRÉES sur l'event loop. Attendre une frappe est une promesse
      // en attente, et Node ne compte que les HANDLES — une commande qui ne
      // démarre rien s'arrête donc AU MILIEU de sa question, sans erreur et
      // avec un code de sortie nul. Cf `cli/prompts.ts`.
      // oxlint-disable-next-line typescript/no-deprecated -- l'API dépréciée elle-même
      this.prompts = (await chargePrompts()) as unknown as typeof this.prompts;
    }
  }
  /**
   * Refuse, sans terminal, un argument qu'{@link Command.askArgument} n'a pas
   * pu demander : la ligne du refus, puis l'extrait de doc de la commande —
   * le même que sous une option inconnue —, sortie 1.
   *
   * 🔴 Une seule implémentation pour les commandes qui demandent : chacune
   * recopiait « log + `exitCode = 1` », et aucune ne montrait l'aide, là où
   * le refus d'une option inconnue la montre (vécu dans l'invite du serveur de
   * développement, où une commande n'a jamais de terminal).
   *
   * @param error - ce qu'`askArgument` a levé.
   */
  public refuseMissingArgument(error: unknown): void {
    const message = error instanceof Error ? error.message : String(error);
    this.log(message, "ERROR");
    const hint = commandUsageHint(
      this.command,
      "commander.missingArgument",
      message,
    );
    if (hint) process.stderr.write(`${hint}\n`);
    process.exitCode = 1;
  }

  /**
   * Rend un argument : celui qu'on a reçu, ou celui qu'on DEMANDE.
   *
   * 🔴 Une commande qui exige un argument positionnel (`<identifier>`) refuse
   * avant même d'exister : commander répond « error: missing required argument
   * 'identifier' » et le kernel sort en 1. C'est juste quand on TAPE la ligne
   * et qu'on a oublié un mot ; c'est absurde quand on a CHOISI la commande dans
   * le menu — on n'a rien oublié, on ne savait pas. Vécu sur
   * `security:user:add` : le menu propose le geste, la commande le refuse.
   *
   * La règle vit ICI et pas dans chaque commande : quatre commandes du dépôt
   * attendent un argument, et quatre copies d'une même règle divergent. Pour en
   * profiter, une commande déclare son argument OPTIONNEL (`[identifier]` —
   * sinon commander refuse avant nous) puis passe ce qu'elle a reçu.
   *
   * **Hors terminal, on ne demande RIEN** : un pipeline sans TTY resterait
   * suspendu sur une question que personne ne lit, jusqu'au timeout du job.
   * L'échec reste un échec — mais il montre la ligne exacte à taper. La
   * question, elle, passe par la porte unique ({@link Command.ask}).
   *
   * @param value - ce que la ligne de commande a fourni (souvent `undefined`)
   * @param spec - nom de l'argument, question posée, choix éventuels ; `isTTY`
   *               est INJECTABLE pour que la règle s'éprouve sans terminal,
   *               `io` (clavier, terminal) aussi
   * @returns la valeur, taillée
   * @throws Si l'argument manque et qu'aucun terminal ne peut le demander —
   *   à rendre par {@link Command.refuseMissingArgument}.
   * @throws {QuestionCancelledError} si la personne annule la question.
   */
  public async askArgument(
    value: string | undefined,
    spec: {
      name: string;
      message: string;
      choices?: readonly string[];
      isTTY?: boolean;
      io?: IQuestionFooterOptions;
    },
  ): Promise<string> {
    const trimmed = typeof value === "string" ? value.trim() : "";
    if (trimmed.length > 0) return trimmed;

    if (!(spec.isTTY ?? canAsk())) {
      const example = spec.choices?.length
        ? `<${spec.choices.join("|")}>`
        : `<${spec.name}>`;
      throw new Error(
        `${spec.name} est requis — aucun terminal pour le demander : ` +
          `nodefony ${this.name} ${example}`,
      );
    }

    const answer = spec.choices?.length
      ? await ask(
          {
            kind: "select",
            key: spec.name,
            message: spec.message,
            choices: spec.choices.map((c) => ({ value: c, label: c })),
          },
          { terminal: true, ...spec.io },
        )
      : await ask(
          {
            kind: "input",
            key: spec.name,
            message: spec.message,
            required: true,
          },
          { terminal: true, ...spec.io },
        );
    return answer.trim();
  }

  /**
   * Pose une question par la porte UNIQUE (`cli/ask.ts`) : la réponse déjà
   * fournie (`options.answer`, un drapeau) est validée et rendue ; sinon le
   * pied du terminal la demande ; sans terminal, la question refuse en
   * nommant son drapeau.
   *
   * Une commande n'a rien à rattraper : {@link Command.action} rend une
   * annulation en sortie 130, et un refus en sortie 1 avec l'aide de la
   * commande.
   *
   * @example
   * ```ts
   * const go = await this.ask(
   *   { kind: "confirm", key: "yes", message: "Supprimer les tables ?" },
   *   { answer: opts.yes },
   * );
   * ```
   *
   * @param question - la question (une des six formes de `IQuestion`).
   * @param options - réponse déjà fournie, droit de demander (`prompt: false`
   *   sous `--json`).
   * @returns la réponse, validée par la question.
   * @throws {QuestionRefusedError} sans terminal.
   * @throws {QuestionCancelledError} si la personne annule.
   */
  public ask(
    question: IConfirmQuestion,
    options?: IAskOptions,
  ): Promise<boolean>;
  public ask(
    question: ICheckboxQuestion | IListQuestion,
    options?: IAskOptions,
  ): Promise<string[]>;
  public ask(
    question: IInputQuestion | ISecretQuestion | ISelectQuestion,
    options?: IAskOptions,
  ): Promise<string>;
  public ask(
    question: IQuestion,
    options?: IAskOptions,
  ): Promise<QuestionValue>;
  public ask(
    question: IQuestion,
    options?: IAskOptions,
  ): Promise<QuestionValue> {
    return ask(question, options);
  }

  /**
   * Méthode d'action de la commande.
   *
   * @private
   * @param {...any} args - Arguments passés à la commande.
   * @returns {Promise<any>} Promise résolue avec le résultat de l'action.
   */
  public async action(...args: unknown[]): Promise<unknown> {
    const current = args[args.length - 1] as Cmd | undefined;
    this.getCliOptions();
    // Charge les prompts AVANT builder + interaction (qui les consomment), seulement
    // si interactif → 0 import @inquirer pour les commandes non-interactives.
    if (this.interactive || this.forceInteractive) {
      // oxlint-disable-next-line typescript/no-deprecated -- `this.prompts` reste peuplé à l'identique toute la série 10
      await this.loadPrompts();
    }
    if (this.options.showBanner) {
      await this.showBanner();
    }
    if (this.builder) {
      await this.builder.run(...args);
    }
    let res: unknown;
    try {
      res = await this.run(...args);
    } catch (error) {
      // Une question annulée est un CHOIX, pas une panne : le résumé
      // « ✗ … (annulé) » est déjà à l'écran, la sortie dit 130, sans pile.
      if (error instanceof QuestionCancelledError) {
        process.exitCode = QUESTION_CANCELLED_EXIT_CODE;
        return undefined;
      }
      // Sans terminal : le drapeau à passer, puis l'aide de la commande.
      if (error instanceof QuestionRefusedError) {
        this.refuseMissingArgument(error);
        return undefined;
      }
      throw error;
    }
    this.currentCommand = current;
    return res;
  }
  /**
   * Méthode principale pour exécuter la commande.
   *
   * @public
   * @param {...any} args - Arguments passés à la commande.
   * @returns {Promise<any>} Promise résolue avec le résultat de l'exécution.
   */
  public async run(...args: unknown[]): Promise<unknown> {
    if (this.kernel) this.kernel.command = this;
    if (this.interactive || this.forceInteractive) {
      // 🔴 `.then((...response) => …)` ne recevait qu'UNE valeur — le callback
      // d'une promesse n'est jamais variadique. `interaction()` rendant ses
      // arguments (`[a, b, c]` par défaut), `generate` recevait UN argument :
      // le tableau. Toute commande passée en interactif sans surcharger
      // `interaction()` voyait donc son premier paramètre devenir un tableau —
      // c'est ce qui interdisait de propager le mode interactif depuis le menu.
      // Le menu, lui, ne le voyait pas : son `interaction()` rend une chaîne.
      const response = await this.interaction(...args);
      // Un tableau = plusieurs arguments (le cas par défaut) ; une valeur seule
      // = un argument, et surtout pas ses éléments étalés.
      if (Array.isArray(response)) {
        const list: unknown[] = response;
        return this.generate(...list);
      }
      return this.generate(response);
    }
    return this.generate(...args);
  }
  public forceInteractiveMode(): void {
    this.forceInteractive = true;
  }
  /**
   * Méthode pour l'interaction avec l'utilisateur.
   *
   * @public
   * @param {...any} args - Arguments passés à la commande.
   * @returns {Promise<any>} Promise résolue avec le résultat de l'interaction.
   */

  public async interaction(...args: unknown[]): Promise<unknown> {
    return Promise.resolve(args);
  }
  /**
   * Méthode pour générer le résultat de la commande.
   *
   * @public
   * @param {...any} args - Arguments passés à la commande.
   * @returns {Promise<any>} Promise résolue avec le résultat généré.
   */
  async generate(...args: unknown[]): Promise<unknown> {
    return Promise.resolve(args);
  }
  private getCliOptions(): void {
    const opts = this.cli.commander?.opts<{
      debug?: boolean;
      interactive?: boolean;
    }>();
    this.debug = opts?.debug || false;
    this.interactive = opts?.interactive || false;
  }
  private createCommand(name: string, description?: string): Cmd {
    const cmd = new Cmd(name);
    if (description) {
      cmd.description(description);
    }
    // Le groupe voyage avec la commande, DANS commander : c'est le seul endroit
    // que le rendu de l'aide sait interroger pour les intégrées comme pour
    // celles des modules — ces dernières ne sont pas dans `cli.commands`.
    if (this.options.helpGroup) {
      cmd.helpGroup(this.options.helpGroup);
    }
    if (this.options.prompt !== undefined) {
      PROMPT_POLICIES.set(cmd, this.options.prompt);
    }
    const examples = this.options.examples;
    if (examples !== undefined) {
      EXAMPLES.set(cmd, examples);
      // Rendu à l'affichage de l'aide seulement — jamais au lancement.
      cmd.addHelpText("after", () => {
        const lines = commandExamples(cmd);
        return lines.length === 0
          ? ""
          : `\nExemples :\n${lines.map((e) => `  ${e}`).join("\n")}\n`;
      });
    }
    this.program.addCommand(cmd);
    return cmd;
  }
  public alias(name: string): Cmd | undefined {
    return this.command.alias(name);
  }
  public addBuilder(builder: typeof Builder): Builder {
    return (this.builder = new builder(this));
  }
  /**
   * Méthode pour analyser les arguments de la commande.
   *
   * @public
   * @param {string[]} [argv] - Tableau d'arguments à analyser.
   * @param {commander.ParseOptions|undefined} [options] - Options de l'analyseur.
   * @returns {Cmd} Instance de la classe Commander.
   */
  public parse(argv?: string[], options?: ParseOptions): Cmd {
    return this.program.parse(argv, options);
  }
  public parseAsync(argv?: string[], options?: ParseOptions): Promise<Cmd> {
    return this.program.parseAsync(argv, options);
  }

  /**
   * Méthode pour effacer la commande actuelle.
   *
   * @private
   */
  private clearCommand(): void {
    this.cli.clearCommand();
  }
  /**
   * Méthode pour exécuter une commande avec des arguments spécifiques.
   *
   * @public
   * @param cmd - Commande à exécuter.
   * @param args - Arguments de la commande, aucun par défaut.
   * @returns Instance de la classe Commander.
   */
  runCommand(cmd: string, args: readonly string[] = []): Cmd {
    this.clearCommand();
    if (cmd) {
      process.argv.push(cmd);
    }
    return this.parse(process.argv.concat(args));
  }
  async runCommandAsync(cmd: string, args: any[] = []) {
    this.clearCommand();
    if (cmd) {
      process.argv.push(cmd);
    }
    return this.parseAsync(process.argv.concat(args));
  }
  /**
   * Méthode pour ajouter une option à la commande.
   *
   * @public
   * @param {string} flags - Drapeaux de l'option.
   * @param {string|undefined} [description] - Description de l'option.
   * @returns {Option} Instance de la classe Option.
   */
  addOption(
    flags: string,
    description?: string,
    suggestions?: readonly string[],
  ): Option {
    const opt = new Option(flags, description);
    // 🔴 Des SUGGESTIONS, pas des `choices()` : `Option.choices()` VALIDE, et
    // une option dont les valeurs sont ouvertes par nature (un environnement
    // de déploiement est une chaîne libre) deviendrait inutilisable là où
    // elle sert. Ce registre n'est consulté que par la complétion.
    if (suggestions?.length) OPTION_SUGGESTIONS.set(opt, suggestions);
    this.command.addOption(opt);
    return opt;
  }
  /**
   * Méthode pour ajouter un argument à la commande.
   *
   * @public
   * @param {string} arg - Argument de la commande.
   * @param {string|undefined} [description] - Description de l'argument.
   * @returns {Argument} Instance de la classe Argument.
   */
  addArgument(arg: string, description?: string): Argument {
    const Arg = new Argument(arg, description);
    this.command.addArgument(Arg);
    return Arg;
  }
  /**
   * Affiche le nom de la commande en tête de sa sortie, en texte coloré.
   *
   * @public
   * @returns Le nom affiché — ou l'erreur de l'affichage, RENDUE et non levée
   *   (une bannière ne doit pas faire échouer la commande). En mode JSON, rien
   *   n'est écrit : le nom est seulement rendu.
   */
  async showBanner(): Promise<string | Error> {
    const data = this.name;
    if (this.json) {
      return data;
    }
    try {
      if (this.cli.options.clear) {
        this.cli.clear();
      }
      console.log(this.cli.clc.blueBright.bold(data));
      this.cli.blankLine();
      return data;
    } catch (e) {
      return e instanceof Error ? e : new Error(String(e), { cause: e });
    }
  }
  /**
   * Méthode pour gérer la journalisation de la commande.
   *
   * @public
   * @param {any} pci - Informations du client.
   * @param {Severity} severity - Sévérité du message.
   * @param {Msgid} msgid - Identifiant du message.
   * @param {Message} msg - Contenu du message.
   */
  override logger(pci: any, severity?: Severity, msgid?: Msgid, msg?: Message) {
    try {
      if (!msgid) {
        msgid = `COMMAND ${this.name}`;
      }
      super.logger(pci, severity, msgid, msg);
    } catch (e) {
      console.log(e, "\n", pci);
    }
  }
  async terminate(code?: number): Promise<void> {
    // 🔴 `code || 0` traduisait `undefined` en 0 — et effaçait l'échec.
    //
    // Une commande signale son échec par `process.exitCode = 1`, la façon
    // normale en Node ; puis le cadre appelle `terminate()` SANS argument pour
    // clore le kernel. Le `|| 0` en faisait un succès : « terminate : 0 »,
    // process sorti en 0, et ni un script, ni un `&&` en shell, ni une CI ne
    // voyaient quoi que ce soit. Signalé sur `security:mcp:token`, présent sur cinq
    // commandes. `undefined` doit VOYAGER : c'est le Kernel qui résout alors le
    // code réel (`process.exitCode`, sinon 0).
    //
    // ⚠️ `|| 0` était doublement faux : il transformait aussi un `terminate(0)`
    // explicite en… 0, par chance — mais tout code falsy y passait.
    return this.cli.terminate(code);
  }
}

export default Command;
export type { OptionsCommandInterface };
