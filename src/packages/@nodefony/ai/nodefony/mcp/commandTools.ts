import { stripVTControlCharacters } from "node:util";
import {
  ADMIN_SCOPE_READ,
  adminCallerFromMcp,
  describeCommandInput,
  type CommandInput,
  type ICommandResult,
  type ILiveCommand,
  type IAdminCaller,
  type IMcpCaller,
  type IMcpTool,
  type IMcpToolAnnotations,
  type IMcpToolResult,
  type IMcpToolRun,
  type IReadStateContext,
} from "nodefony";
import {
  MCP_RESERVED_PREFIX,
  MCP_TEXT_MAX_CHARS,
  markProjected,
  mcpText,
  ownsReservedPrefix,
} from "./tools";

/**
 * Les commandes qui lisent l'application, servies en outils MCP.
 *
 * ⭐ **Aucun outil n'est écrit ici** : chacun se DÉDUIT d'une commande qui porte
 * `readState()` — son nom, sa description, ses arguments. `security:user:list`
 * devient `nodefony_security_user_list` sans qu'une ligne le nomme, et la
 * commande qu'une application génère (`nodefony create command … --read-state`)
 * devient un outil sans autre geste. La réponse est celle de la commande : un
 * producteur, deux portes.
 */

/** Largeur du rendu texte d'une commande sans `--json` : aucun terminal ici. */
const TEXT_COLUMNS = 100;

/** Borne d'un message d'échec : au-delà, c'est une donnée déguisée en erreur. */
const ERROR_MAX_CHARS = 4_000;

/** Longueur maximale d'un nom d'outil (forme admise par `declareMcpTools`). */
const NAME_MAX = 64;

/** Une commande servie ici ne fait que lire, et ne sort pas de l'application. */
const READ_ONLY_CLOSED: IMcpToolAnnotations = Object.freeze({
  readOnlyHint: true,
  openWorldHint: false,
});

/** La même lecture, quand sa réponse vient d'un service extérieur. */
const READ_ONLY_OPEN: IMcpToolAnnotations = Object.freeze({
  readOnlyHint: true,
  openWorldHint: true,
});

/** Signal d'un appel sans porte : jamais abattu, donc partagé. */
const NEVER_ABORTED = new AbortController().signal;

/** Ce qu'il faut pour servir des commandes en outils. */
export interface ICommandMcpToolsOptions {
  /** Les commandes qui savent lire (`CliKernel.liveCommands()`). */
  commands: readonly ILiveCommand[];
  /** Retient une commande par son nom (`boutique:stock`) ; absente : toutes. */
  allow?: ((name: string) => boolean) | undefined;
  /**
   * Ce process sert-il des requêtes ? `false` (transport stdio) : une commande
   * qui n'a pas déclaré `withoutServer` refuse en le disant. Absente : oui.
   */
  servesTraffic?: (() => boolean) | undefined;
  /** Reçoit la raison de chaque commande écartée — jamais un silence. */
  onSkip?: ((reason: string) => void) | undefined;
}

/** Le contexte d'un `readState()` appelé par un agent. */
class McpReadStateContext implements IReadStateContext {
  readonly columns = TEXT_COLUMNS;
  readonly caller: IAdminCaller;
  readonly #run: IMcpToolRun | undefined;
  #step = 0;

  constructor(caller: IMcpCaller, run: IMcpToolRun | undefined) {
    this.caller = adminCallerFromMcp(caller);
    this.#run = run;
  }

  get signal(): AbortSignal {
    return this.#run?.signal ?? NEVER_ABORTED;
  }

  progress(update: Parameters<IReadStateContext["progress"]>[0]): boolean {
    if (this.#run === undefined) return false;
    this.#step = update.progress ?? this.#step + 1;
    this.#run.progress(this.#step, update.total, update.message);
    return true;
  }
}

/**
 * Le nom d'outil d'une commande. Le préfixe `nodefony_` dit que la réponse
 * vient du framework : seules les intégrées et les modules `@nodefony/*` le
 * portent, une commande d'application garde son nom (`boutique_stock`).
 */
function toolName(entry: ILiveCommand): string {
  const base = entry.command.name.replace(/[^a-zA-Z0-9_-]/gu, "_");
  return isFramework(entry) ? `${MCP_RESERVED_PREFIX}${base}` : base;
}

/** La commande vient-elle du framework ? */
function isFramework(entry: ILiveCommand): boolean {
  return entry.module === null || ownsReservedPrefix(entry.module);
}

/** Un texte borné, et qui le dit : une coupe muette se lirait comme la fin. */
function bounded(text: string, max: number): string {
  return text.length <= max
    ? text
    : `${text.slice(0, max)}\n… tronqué (${text.length} caractères)`;
}

/**
 * Traduit le résultat d'une commande : sa DONNÉE d'abord (JSON compact, résumée
 * au-delà de la borne commune), puis ce qu'elle raconte autour (contexte,
 * message d'erreur) — un agent qui lit le premier bloc lit la donnée.
 */
function renderResult(result: ICommandResult): IMcpToolResult {
  const failed = result.code !== 0;
  const content: IMcpToolResult["content"] = [];
  const texts: string[] = [];
  for (const part of result.parts) {
    if ("data" in part) {
      content.push(...mcpText(part.data).content);
    } else if ("text" in part) {
      const data =
        part.mediaType === "application/json" ? parseJson(part.text) : null;
      if (data !== null) content.push(...mcpText(data.value).content);
      else texts.push(stripVTControlCharacters(part.text).trimEnd());
    } else if ("url" in part) {
      texts.push(part.url);
    } else {
      texts.push(`(contenu ${part.mediaType} non rendu ici)`);
    }
  }
  const hasData = content.length > 0;
  // Un échec qui PORTE une donnée (une variable requise manque : le rapport est
  // la réponse) garde la borne des données ; un message d'erreur est court.
  if (failed && hasData) texts.push(`code de sortie : ${result.code}`);
  const text = texts.filter((line) => line !== "").join("\n");
  if (text !== "" || !hasData) {
    content.push({
      type: "text",
      text: bounded(
        text === "" ? `code de sortie : ${result.code}` : text,
        failed ? ERROR_MAX_CHARS : MCP_TEXT_MAX_CHARS,
      ),
    });
  }
  return failed ? { content, isError: true } : { content };
}

/** La valeur d'un texte JSON, ou `null` si ce n'en est pas — rendu alors en texte. */
function parseJson(text: string): { value: unknown } | null {
  try {
    const value: unknown = JSON.parse(text);
    return { value };
  } catch {
    return null;
  }
}

/** Construit l'outil d'une commande. */
function commandTool(
  name: string,
  { command }: ILiveCommand,
  input: Extract<CommandInput, { ok: true }>,
  servesTraffic: (() => boolean) | undefined,
): IMcpTool {
  const tool = command.options.agentTool || {};
  const description =
    typeof tool.description === "function"
      ? tool.description()
      : (tool.description ??
        `\`nodefony ${command.name}\` — ${command.command.description()}. ` +
          "Lecture seule : la réponse vient de l'application qui tourne, pas " +
          "d'une lecture des sources.");
  return {
    name,
    annotations: tool.openWorld === true ? READ_ONLY_OPEN : READ_ONLY_CLOSED,
    description,
    inputSchema: { ...input.schema },
    scopes: tool.scopes ?? [ADMIN_SCOPE_READ],
    handler: async (args, caller, run) => {
      if (tool.withoutServer !== true && servesTraffic?.() === false) {
        return mcpText(
          `« ${command.name} » exige l'application démarrée : ce process ne ` +
            "sert aucune requête et n'ouvre pas ses connexions. Lance " +
            "`npx nodefony development`, puis passe par sa porte HTTP.",
          true,
        );
      }
      const argv = input.toArgv(args);
      if (!argv.ok) return mcpText(argv.reason, true);
      const result = await command.readState?.(
        argv.argv,
        new McpReadStateContext(caller, run),
      );
      if (result === null || result === undefined) {
        return mcpText(
          `« ${command.name} » ne se lit pas en direct ici (arguments refusés, ` +
            "ou service absent de cette application) — la commande le dit dans " +
            `un terminal : \`npx nodefony ${[command.name, ...argv.argv].join(" ")}\``,
          true,
        );
      }
      return renderResult(result);
    },
  };
}

/**
 * Les outils MCP des commandes qui lisent l'application.
 *
 * La porte de développement (`@nodefony/devkit`) les sert d'office. En
 * production, rien n'est servi tant qu'une application ne l'écrit pas dans le
 * `getMcpTools()` d'un de ses modules — en ne retenant que SES commandes, le
 * préfixe `nodefony_` étant réservé aux modules du framework.
 *
 * Écartées, avec leur raison : `agentTool: false`, une commande dont les
 * arguments ne se traduisent pas ({@link describeCommandInput}), un nom trop
 * long, réservé ou déjà pris (`a:b` et `a_b`).
 *
 * @example
 * ```ts
 * override getMcpTools(): IMcpTool[] {
 *   return commandMcpTools({
 *     commands: cli.liveCommands(),
 *     allow: (name) => name === "boutique:stock",
 *   });
 * }
 * ```
 *
 * @param options - les commandes, et ce qui en retient une partie.
 * @returns un outil par commande retenue, dans l'ordre reçu.
 */
export function commandMcpTools(options: ICommandMcpToolsOptions): IMcpTool[] {
  const tools: IMcpTool[] = [];
  const owners = new Map<string, string>();
  for (const entry of options.commands) {
    const { command } = entry;
    const declared = command.options.agentTool;
    // Un refus DÉCLARÉ n'est pas une anomalie : il ne s'annonce pas.
    if (declared === false) continue;
    if (options.allow?.(command.name) === false) continue;
    const skip = (reason: string): void =>
      options.onSkip?.(
        `commande « ${command.name} » non servie aux agents : ${reason}`,
      );
    const name = toolName(entry);
    if (name.length > NAME_MAX) {
      skip(`« ${name} » dépasse ${NAME_MAX} caractères`);
      continue;
    }
    if (!isFramework(entry) && name.startsWith(MCP_RESERVED_PREFIX)) {
      skip(`« ${MCP_RESERVED_PREFIX} » est réservé aux modules @nodefony/*`);
      continue;
    }
    const owner = owners.get(name);
    if (owner !== undefined) {
      skip(`« ${name} » est déjà le nom d'outil de « ${owner} »`);
      continue;
    }
    const input = describeCommandInput(command.command, declared);
    if (!input.ok) {
      skip(input.reason);
      continue;
    }
    let tool: IMcpTool;
    try {
      tool = commandTool(name, entry, input, options.servesTraffic);
    } catch (error) {
      // La description est du code d'application : sa faute n'emporte que SA
      // commande, jamais le catalogue entier du module qui projette.
      skip(
        `sa description a levé : ${error instanceof Error ? error.message : String(error)}`,
      );
      continue;
    }
    owners.set(name, command.name);
    tools.push(markProjected(tool));
  }
  return tools;
}
