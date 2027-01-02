import Command, { OptionsCommandInterface } from "../../command/Command";
import CliKernel from "../CliKernel";
import {
  runEnvCommand,
  readEnvState,
  completeEnvState,
  ENV_USAGE,
} from "../../cli/env";
import type {
  ICommandResult,
  ICompletionItem,
  IReadStateContext,
} from "../../command/readState";
import { usageExamples } from "../../cli/usageReport";

const options: OptionsCommandInterface = {
  helpGroup: "COMPRENDRE",
  // Lancée depuis le menu, cette commande BOOTE (le fast-path standalone ne
  // vaut que pour une invocation directe) : sa sortie serait noyée sous le
  // journal de cycle de vie.
  quietBoot: true,
  showBanner: false,
  kernelEvent: "onRegister",
  agentTool: {
    description:
      "L'environnement que l'application a LU : chaque variable déclarée, sa " +
      "valeur effective (secrets masqués), d'où elle vient, ce qu'elle masque, " +
      "les variables NF_ que personne ne lit, et les requises manquantes. À " +
      "utiliser quand un réglage « ne prend pas » ou avant de dire qu'une " +
      "variable est posée — jamais en ouvrant le fichier .env.",
    // `--cwd` vise un autre projet, `--example`/`--check` portent sur un fichier.
    omit: ["cwd", "example", "check"],
    withoutServer: true,
  },
};

/**
 * Commande `nodefony env` — l'environnement de l'application, en entier.
 *
 * Elle répond aux quatre questions qu'on se pose toujours ensemble, et dont
 * aucune n'avait de réponse ailleurs que dans le code du framework : **quels
 * fichiers `.env` sont lus et dans quel ORDRE**, **quelles variables
 * l'application déclare**, **quelle valeur est effective et d'où elle vient**,
 * et **ce qui est ignoré** — une valeur masquée par un fichier plus prioritaire,
 * ou une variable `NF_` mal orthographiée, qui n'a aucun effet et ne le dit
 * jamais.
 *
 * **Exécutée en « standalone » (zéro boot).** L'enregistrement ici sert au help
 * (`nodefony --help`) ; l'exécution réelle est interceptée par le fast-path de
 * {@link CliKernel.start}. C'est délibéré : on cherche une variable
 * d'environnement précisément quand l'application NE démarre pas. Une commande
 * de diagnostic qui exige un boot réussi est muette au seul moment où elle sert.
 *
 * Sort en 78 (`EX_CONFIG`) si une variable REQUISE manque — un script s'arrête
 * là plutôt que de lancer un démarrage voué à l'échec.
 *
 * @example
 * ```bash
 * nodefony env               # cascade, variables, provenance, ce qui est ignoré
 * nodefony env NF_LOG_LEVEL  # la même chose, pour cette seule variable
 * nodefony env --json        # même rapport, pour un script ou un agent
 * ```
 */
class Env extends Command {
  constructor(cli: CliKernel) {
    super("env", "les variables d'environnement et leur provenance", cli, {
      ...options,
      examples: () => usageExamples(ENV_USAGE),
    });
    this.addArgument(
      "[name]",
      "une seule variable (NF_LOG_LEVEL) — Tab les propose dans l'invite de développement",
    );
    this.addOption("-j, --json", "sortie JSON (scriptable)");
    this.addOption(
      "--example",
      "Dérive .env.example du catalogue env.ts (ADR-0006)",
    );
    this.addOption(
      "--check",
      "Avec --example : vérifie sans écrire, sort en erreur si le fichier diverge",
    );
    this.addOption(
      "--env <name>",
      "Évalue les exigences sous CET environnement (ex. production), depuis ce poste",
    );
    this.addOption(
      "--cwd <path>",
      "Point de départ (la racine de l'app est résolue en remontant)",
    );
  }

  override async generate(
    name?: string,
    opts?: { json?: boolean },
  ): Promise<this> {
    const argv = ["env"];
    if (typeof name === "string") argv.push(name);
    if (opts?.json) argv.push("--json");
    const code = await runEnvCommand(argv);
    await this.terminate(code);
    return this;
  }

  /**
   * Servie EN DIRECT à l'invite du superviseur : l'environnement que le
   * SERVEUR a lu au démarrage — même producteur que la CLI
   * (`cli/env.ts#readEnvState`). `null` pour l'aide, une erreur d'usage,
   * `--example` ou `--cwd` : la commande part alors en sous-processus.
   */
  override async readState(
    args: readonly string[],
    ctx: IReadStateContext,
  ): Promise<ICommandResult | null> {
    const out = await readEnvState(args, ctx.columns);
    if (out === null) return null;
    return {
      code: out.code,
      parts: [
        out.json
          ? { text: out.text, mediaType: "application/json" }
          : { text: out.text },
      ],
    };
  }

  /**
   * Tab après `env` dans l'invite du superviseur : les variables que
   * l'application déclare et que le SERVEUR a lues, posée ou absente, jamais
   * leur valeur — même producteur que le rapport
   * (`cli/env.ts#completeEnvState`).
   */
  override async complete(
    args: readonly string[],
  ): Promise<readonly ICompletionItem[] | null> {
    return completeEnvState(args);
  }
}

export default Env;
