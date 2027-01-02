/**
 * Ce qu'une commande attend, lu sur sa DÉCLARATION (`addArgument`, `addOption`) :
 * le schéma JSON de ses arguments, et la traduction d'un objet d'arguments en
 * mots de ligne de commande.
 *
 * Une commande servie à un agent ne redéclare donc rien : ce que l'aide rend et
 * ce que l'agent reçoit viennent du même objet, et une option ajoutée apparaît
 * des deux côtés.
 */
import type { Argument, Command as Cmd, Option } from "commander";

/**
 * Ce qu'une commande dit d'elle-même à un agent — tout est facultatif, une
 * commande qui n'écrit rien est servie avec sa description et ses arguments.
 */
export interface ICommandAgentTool {
  /**
   * Ce que l'agent lit pour décider d'appeler : ce que la commande REND et
   * QUAND s'en servir. Absente : la description de la commande. En FONCTION
   * quand elle se dérive — le constructeur tourne à chaque lancement du CLI.
   */
  description?: string | (() => string);
  /**
   * Scopes exigés du jeton, tous. Absents : `admin:read`. `[]` ouvre la
   * lecture à qui atteint la porte — seulement si rien n'y est sensible.
   */
  scopes?: readonly string[];
  /** Arguments facultatifs au terminal (on les demande) mais exigés d'un agent. */
  required?: readonly string[];
  /**
   * Arguments et options jamais proposés à un agent : ceux que `readState()` ne
   * sert pas (viser un autre dossier, écrire un fichier).
   */
  omit?: readonly string[];
  /**
   * `true` : la réponse est juste même dans un process qui ne sert aucune
   * requête (transport stdio). Par défaut, l'agent reçoit « exige
   * l'application démarrée » plutôt qu'une réponse vide qu'il croirait.
   */
  withoutServer?: boolean;
  /**
   * `true` : la lecture interroge un service EXTÉRIEUR (une API tierce).
   * L'agent le sait alors avant d'appeler (`openWorldHint`). Absent : tout
   * vient de l'application.
   */
  openWorld?: boolean;
}

/** Une propriété du schéma d'une commande. */
export interface ICommandInputProperty {
  readonly type: "string" | "boolean";
  readonly description?: string;
  readonly enum?: readonly string[];
}

/** Le schéma JSON des arguments d'une commande. */
export interface ICommandInputSchema {
  readonly type: "object";
  readonly properties: Readonly<Record<string, ICommandInputProperty>>;
  readonly required?: readonly string[];
}

/** Les mots de ligne de commande, ou pourquoi ces arguments sont refusés. */
export type CommandArgv =
  | { readonly ok: true; readonly argv: readonly string[] }
  | { readonly ok: false; readonly reason: string };

/** L'entrée d'une commande, ou pourquoi sa forme ne se traduit pas. */
export type CommandInput =
  | {
      readonly ok: true;
      readonly schema: ICommandInputSchema;
      /** Traduit les arguments d'un appel ; `--json` est ajouté si la commande le porte. */
      toArgv(args: Readonly<Record<string, unknown>>): CommandArgv;
    }
  | { readonly ok: false; readonly reason: string };

/** Option rendue par la machine, jamais demandée à l'appelant. */
const JSON_OPTION = "json";

/** Un argument ou une option retenus, et le mot qui les introduit (`null` : positionnel). */
interface IInputEntry {
  readonly key: string;
  readonly flag: string | null;
  readonly property: ICommandInputProperty;
  readonly required: boolean;
  /** Option à valeur FACULTATIVE (`--tri [champ]`) : elle s'écrit aussi seule. */
  readonly bare: boolean;
}

/**
 * Mémoire par commande : une porte énumère ses outils à chaque requête, et la
 * déclaration d'une commande ne change plus après son constructeur.
 */
const INPUTS = new WeakMap<Cmd, CommandInput>();

/** La propriété JSON d'un argument ou d'une option. */
function property(
  type: ICommandInputProperty["type"],
  description: string,
  choices: readonly string[] | undefined,
): ICommandInputProperty {
  return {
    type,
    ...(description === "" ? {} : { description }),
    ...(choices?.length ? { enum: choices } : {}),
  };
}

/** L'entrée d'un argument positionnel. */
function argumentEntry(arg: Argument, forced: readonly string[]): IInputEntry {
  const key = arg.name();
  return {
    key,
    flag: null,
    property: property("string", arg.description, arg.argChoices),
    required: arg.required || forced.includes(key),
    bare: false,
  };
}

/** L'entrée d'une option. */
function optionEntry(
  opt: Option,
  flag: string,
  forced: readonly string[],
): IInputEntry {
  const key = opt.attributeName();
  return {
    key,
    flag,
    property: property(
      opt.required || opt.optional ? "string" : "boolean",
      opt.optional
        ? `${opt.description} (« true » : l'option seule, sans valeur)`.trimStart()
        : opt.description,
      opt.optional && opt.argChoices
        ? [...opt.argChoices, "true"]
        : opt.argChoices,
    ),
    required: opt.mandatory || forced.includes(key),
    bare: opt.optional,
  };
}

/**
 * Le texte d'une valeur reçue, ou pourquoi elle est refusée. Un nombre ou un
 * booléen se convertit : une ligne de commande ne transporte que du texte.
 *
 * 🔴 Une valeur qui commence par `-` est REFUSÉE : posée en mot de ligne de
 * commande, elle deviendrait une option que l'appelant n'a pas le droit de
 * passer (`target: "--cwd=/"`).
 */
function valueText(
  entry: IInputEntry,
  value: unknown,
): { ok: true; text: string } | { ok: false; reason: string } {
  if (
    typeof value !== "string" &&
    typeof value !== "number" &&
    typeof value !== "boolean"
  ) {
    return { ok: false, reason: `« ${entry.key} » attend un texte` };
  }
  const text = String(value);
  if (text.startsWith("-")) {
    return {
      ok: false,
      reason: `« ${entry.key} » ne peut pas commencer par « - »`,
    };
  }
  const choices = entry.property.enum;
  if (choices !== undefined && !choices.includes(text)) {
    return {
      ok: false,
      reason: `« ${entry.key} » : « ${text} » inconnu — attendu : ${choices.join(" | ")}`,
    };
  }
  return { ok: true, text };
}

/** Traduit un appel en mots de ligne de commande. */
function buildArgv(
  entries: readonly IInputEntry[],
  json: string | null,
  args: Readonly<Record<string, unknown>>,
): CommandArgv {
  const argv: string[] = [];
  let skipped: string | null = null;
  for (const entry of entries) {
    const value = args[entry.key];
    if (value === undefined || value === null) {
      if (entry.required) {
        return { ok: false, reason: `« ${entry.key} » est requis` };
      }
      if (entry.flag === null) skipped ??= entry.key;
      continue;
    }
    if (
      entry.flag !== null &&
      (entry.bare || entry.property.type === "boolean")
    ) {
      if (value === false) continue;
      if (value === true || (entry.bare && value === "true")) {
        argv.push(entry.flag);
        continue;
      }
      if (entry.property.type === "boolean") {
        return { ok: false, reason: `« ${entry.key} » attend true ou false` };
      }
    }
    if (entry.flag === null && skipped !== null) {
      // Un positionnel n'a que son RANG : sauter le premier donnerait au
      // second la place — donc le sens — du premier.
      return {
        ok: false,
        reason: `« ${entry.key} » exige aussi « ${skipped} »`,
      };
    }
    const text = valueText(entry, value);
    if (!text.ok) return text;
    if (entry.flag !== null) argv.push(entry.flag);
    argv.push(text.text);
  }
  if (json !== null) argv.push(json);
  return { ok: true, argv };
}

/** Lit la déclaration d'une commande (cf {@link describeCommandInput}). */
function readInput(cmd: Cmd, tool: ICommandAgentTool): CommandInput {
  if (cmd.commands.length > 0) {
    return { ok: false, reason: "elle porte des sous-commandes" };
  }
  const omit = tool.omit ?? [];
  const forced = tool.required ?? [];
  const entries: IInputEntry[] = [];
  let omitted: string | null = null;
  for (const arg of cmd.registeredArguments) {
    if (omit.includes(arg.name())) {
      omitted ??= arg.name();
      continue;
    }
    if (omitted !== null) {
      // Un positionnel n'a que son RANG : celui-ci prendrait celui de l'omis.
      return {
        ok: false,
        reason: `« ${omitted} » est omis alors que « ${arg.name()} » le suit`,
      };
    }
    if (arg.variadic) {
      return {
        ok: false,
        reason: `l'argument « ${arg.name()} » est répétable`,
      };
    }
    entries.push(argumentEntry(arg, forced));
  }
  let json: string | null = null;
  for (const opt of cmd.options) {
    const key = opt.attributeName();
    if (opt.hidden || omit.includes(key)) continue;
    const flag = opt.long ?? opt.short;
    if (!flag) continue;
    if (key === JSON_OPTION && opt.isBoolean()) {
      json = flag;
      continue;
    }
    if (opt.variadic || opt.negate) {
      return {
        ok: false,
        reason: `l'option « ${opt.flags} » est ${opt.negate ? "une négation" : "répétable"}`,
      };
    }
    entries.push(optionEntry(opt, flag, forced));
  }
  const properties: Record<string, ICommandInputProperty> = {};
  const required: string[] = [];
  for (const entry of entries) {
    if (Object.hasOwn(properties, entry.key)) {
      return {
        ok: false,
        reason: `« ${entry.key} » nomme un argument ET une option`,
      };
    }
    properties[entry.key] = entry.property;
    if (entry.required) required.push(entry.key);
  }
  return {
    ok: true,
    schema: {
      type: "object",
      properties,
      ...(required.length > 0 ? { required } : {}),
    },
    toArgv: (args) => buildArgv(entries, json, args),
  };
}

/**
 * L'entrée d'une commande telle qu'un programme peut la remplir : un schéma
 * JSON, et de quoi le traduire en mots de ligne de commande.
 *
 * Ne se traduisent pas, et le DISENT : les sous-commandes, un argument ou une
 * option répétables, une option `--no-…`. Les nommer dans `omit` les écarte.
 * Calculée une fois par commande.
 *
 * @param cmd - l'objet commander de la commande (`Command.command`).
 * @param tool - ce que la commande déclare pour un agent.
 * @returns le schéma et sa traduction, ou la raison du refus.
 */
export function describeCommandInput(
  cmd: Cmd,
  tool: ICommandAgentTool = {},
): CommandInput {
  const known = INPUTS.get(cmd);
  if (known !== undefined) return known;
  const input = readInput(cmd, tool);
  INPUTS.set(cmd, input);
  return input;
}
