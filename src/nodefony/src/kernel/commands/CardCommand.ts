import Command, { OptionsCommandInterface } from "../../command/Command";
import CliKernel from "../CliKernel";
import { runCardCommand, parseCardArgv, CARD_USAGE } from "../../cli/card";
import { renderCard, type ICard } from "../../cli/cardReport";
import type { ICommandResult } from "../../command/readState";
import { version } from "../../../package.json";
import { usageExamples } from "../../cli/usageReport";

/**
 * Ce que le serveur vivant sait de lui-même : la carte composée depuis son
 * noyau (`DevkitService.getCard`, module `policy: "dev"`). Lue par son nom
 * — le cœur n'importe pas `@nodefony/devkit`.
 */
interface ICardSource {
  getCard(): ICard;
}

/** Le service porte-t-il une carte vivante ? */
function isCardSource(value: unknown): value is ICardSource {
  return (
    typeof value === "object" &&
    value !== null &&
    "getCard" in value &&
    typeof value.getCard === "function"
  );
}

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
      "Carte de visite de l'application : son identité, les modules " +
      "chargés, où trouver la documentation, et les commandes à lancer. À " +
      "utiliser en ARRIVANT sur une application inconnue, avant toute autre " +
      "exploration — elle dit en un appel ce qu'il y a et où aller ensuite.",
    scopes: [],
    // Viser un autre projet n'est pas lire celui qui répond.
    omit: ["cwd"],
    withoutServer: true,
  },
};

/**
 * Commande `nodefony card` — la carte de visite de l'application : qui répond,
 * où aller ensuite, quoi lancer.
 *
 * C'est la PREMIÈRE commande d'un agent (ou d'un humain) qui arrive dans une
 * application qu'il ne connaît pas — donc la seule qui ne peut se permettre
 * aucune condition d'accès.
 *
 * **Exécutée en « standalone » (zéro boot).** L'enregistrement ici sert au help
 * (`nodefony --help`) ; l'exécution réelle est interceptée par le fast-path de
 * {@link CliKernel.start}. Délibéré, et pour deux raisons mesurées : une
 * application fraîchement générée n'est pas encore CONSTRUITE (tout ce qui exige
 * un Kernel répond alors « lance npm run build »), et un terminal sans
 * `NODE_ENV` faisait disparaître la carte avec le module `policy: "dev"` qui la
 * portait (`unknown command`, sans piste).
 *
 * Servie EN DIRECT à l'invite de `nodefony development`
 * ({@link Card.readState}) : la carte de l'application qui TOURNE — modules
 * chargés, gating appliqué —, là où la CLI ne connaît que les modules installés.
 *
 * L'alias `devkit:card` reste reconnu — c'est le nom sous lequel la carte a
 * d'abord existé, et il est écrit dans les `AGENTS.md` déjà générés.
 *
 * @example
 * ```bash
 * nodefony card           # la carte, pour un humain ou un agent qui lit un terminal
 * nodefony card --json    # la même, pour un programme
 * ```
 */
class Card extends Command {
  constructor(cli: CliKernel) {
    super("card", "carte de visite : où l'on est, quoi lancer", cli, {
      ...options,
      examples: () => usageExamples(CARD_USAGE),
    });
    this.alias("devkit:card");
    this.addOption("-j, --json", "sortie JSON (scriptable)");
    this.addOption(
      "--cwd <path>",
      "Point de départ (la racine de l'app est résolue en remontant)",
    );
  }

  override async generate(opts?: { json?: boolean }): Promise<this> {
    const code = runCardCommand(
      opts?.json ? ["card", "--json"] : ["card"],
      version,
    );
    await this.terminate(code);
    return this;
  }

  /**
   * La carte de l'application qui TOURNE (`source: "runtime"`), composée par
   * le service `devkit` depuis le noyau du serveur — le même `buildCard` que
   * la CLI, nourri de ce qui est chargé plutôt que de ce qui est installé.
   * `null` — la commande part en sous-processus — pour l'aide, une option
   * inconnue, `--cwd` (un autre projet) ou sans service `devkit`.
   */
  override async readState(
    args: readonly string[],
  ): Promise<ICommandResult | null> {
    if (args.includes("--cwd")) return null;
    const parsed = parseCardArgv(["card", ...args]);
    if ("error" in parsed || parsed.help) return null;
    const source: unknown = this.kernel?.container?.get("devkit");
    if (!isCardSource(source)) return null;
    const card = source.getCard();
    return {
      code: 0,
      parts: [
        parsed.json
          ? {
              text: `${JSON.stringify(card, null, 2)}\n`,
              mediaType: "application/json",
            }
          : { text: renderCard(card) },
      ],
    };
  }
}

export default Card;
