/**
 * L'invite du superviseur de développement (#538), composée sur le terminal
 * qu'il possède (`PromptSession`) : les verbes du superviseur,
 * `/nodefony <commande>` — par la voie en direct du serveur, sinon par un
 * sous-processus —, les lignes `!` et `/term`, et le REPORT du rechargement
 * tant qu'une commande lancée d'ici tourne encore.
 *
 * Seule propriétaire des lancements en cours, du report annoncé, de la voie
 * en direct et du manifeste des commandes. Le superviseur (`DevSupervisor.ts`)
 * la détient et ne lui donne que `IPromptHost` : relancer, quitter, écrire.
 * Elle est séparée du cycle de vie du serveur : une conversation menée depuis
 * l'invite survit au redémarrage qu'elle provoque.
 */
import { INSPECT_SUBJECTS } from "../../kernel/inspect/adminSubjects";
import {
  mergeManifests,
  readCliManifest,
  type ICliManifest,
} from "../../cli/completion";
import { childExecArgv } from "./detachedStart";
import { buildPromptMenu } from "./devMenuBand";
import { buildStatusPanel } from "./devStatusPanel";
import { collectDevStatus } from "./devStatusReport";
import type { DevTerminal } from "./DevTerminal";
import { LiveCommandRoute } from "./liveRoute";
import {
  cliCommandAction,
  shellLineAction,
  supervisorActions,
  terminalLineAction,
  type PromptCommandLauncher,
  type PromptShellLauncher,
  type PromptTerminalLauncher,
} from "./promptAction";
import {
  launchInTerminal,
  launchPromptCommand,
  promptShell,
  type IPromptLaunch,
} from "./promptLaunch";
import { relayedTerminalEnv } from "./serverMessages";

/** Ce que l'invite emploie du terminal possédé — et rien d'autre. */
export type IPromptTerminal = Pick<
  DevTerminal,
  "attachPrompt" | "clearView" | "closeView" | "showHelp" | "openPanel"
>;

/** Ce que l'invite demande au superviseur — rien de son cycle de vie. */
export interface IPromptHost {
  /** Relancer le serveur (`/restart`) ; `false` si rien n'a été lancé. */
  readonly restart: () => Promise<boolean>;
  /** Basculer le mode débogage et relancer (`/debug`) ; `null` si rien n'a basculé. */
  readonly debug: () => Promise<"on" | "off" | null>;
  /** Arrêter le superviseur. */
  readonly quit: () => void;
  /** Une ligne `[dev]` du superviseur. */
  readonly log: (msg: string, color: "yellow" | "green") => void;
}

/** L'invite du superviseur, et le report du rechargement qu'elle commande. */
export class PromptSession {
  /** Source des commandes intégrées (cf {@link DevSupervisorOptions.builtinManifest}). */
  readonly #builtinSource: (() => ICliManifest) | null;
  /** Commandes intégrées, bâties au premier besoin de l'invite puis retenues. */
  #builtins: ICliManifest | null = null;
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
  readonly #cwd: string;
  /** Le bin par lequel on est entré (`process.argv[1]`) ; absent : aucun lanceur. */
  readonly #bin: string | undefined;
  readonly #restart: IPromptHost["restart"];
  readonly #debug: IPromptHost["debug"];
  readonly #quit: IPromptHost["quit"];
  readonly #log: IPromptHost["log"];

  /**
   * @param cwd - racine du projet.
   * @param builtinSource - source des commandes intégrées, ou `null`.
   * @param bin - le bin par lequel on est entré (`process.argv[1]`).
   * @param host - ce que l'invite demande au superviseur.
   */
  constructor(
    cwd: string,
    builtinSource: (() => ICliManifest) | null,
    bin: string | undefined,
    host: IPromptHost,
  ) {
    this.#cwd = cwd;
    this.#builtinSource = builtinSource;
    this.#bin = bin;
    this.#restart = host.restart;
    this.#debug = host.debug;
    this.#quit = host.quit;
    this.#log = host.log;
  }

  /** La voie en direct des commandes de l'invite, que le superviseur branche sur chaque serveur. */
  get live(): LiveCommandRoute {
    return this.#live;
  }

  /**
   * Compose l'invite sur le terminal possédé : les verbes du superviseur,
   * `/nodefony <commande>`, les lignes `!` et `/term`.
   *
   * @param terminal - le terminal du superviseur.
   */
  attach(terminal: IPromptTerminal): void {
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
          restart: () => this.#restart(),
          debug: () => this.#debug(),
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
          quit: () => this.#quit(),
        }),
        cliCommandAction(
          () => this.#cliManifest(),
          this.promptLauncher(),
          this.#live.completer(),
        ),
        shellLineAction(this.#shellLauncher()),
        terminalLineAction(this.#terminalLauncher()),
      ],
    });
  }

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

  /**
   * Le lanceur des lignes `!` (#538) : la ligne au shell de l'utilisateur
   * (`promptLaunch.ts#promptShell`), dans le projet, le terminal relayé.
   *
   * Au contraire d'une commande du CLI, une ligne du shell ne diffère PAS le
   * rechargement (`#launches`) : la commande lit le `dist` qu'un rechargement
   * réécrit, la ligne non — et une ligne longue (`!tail -f`) gèlerait sinon
   * tout rechargement jusqu'à sa fin.
   */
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
  promptLauncher(): PromptCommandLauncher | undefined {
    const bin = this.#bin;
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

  /**
   * Une commande lancée depuis l'invite tourne encore : le cycle attend sa fin
   * (cf `#launches`). On DIT pourquoi, une fois, et quand
   * le report se lève — comme pour une suspension.
   */
  isDeferred(): boolean {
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

  /** `/restart` a forcé le rechargement : le report annoncé est levé. */
  clearDeferral(): void {
    this.#deferredBy = null;
  }
}
