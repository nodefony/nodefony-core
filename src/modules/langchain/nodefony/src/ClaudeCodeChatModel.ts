import { spawn } from "node:child_process";
import os from "node:os";
import {
  BaseChatModel,
  type BindToolsInput,
} from "@langchain/core/language_models/chat_models";
import {
  AIMessage,
  SystemMessage,
  ToolMessage,
  type BaseMessage,
} from "@langchain/core/messages";
import type { ChatResult } from "@langchain/core/outputs";
import { convertToOpenAITool } from "@langchain/core/utils/function_calling";

/** Un outil tel que le modèle le lit : nom, description, schéma d'arguments. */
interface IToolSpec {
  name: string;
  description: string;
  parameters: unknown;
}

/**
 * Lance `claude` et rend sa sortie standard. Injectable : un test passe le
 * sien et éprouve le modèle sans que Claude Code soit installé.
 *
 * @param command - l'exécutable (`claude`)
 * @param args - les options de la ligne de commande
 * @param prompt - le texte envoyé sur l'entrée standard
 * @param signal - abattu quand l'agent abandonne : le processus est tué
 */
export type ClaudeRunner = (
  command: string,
  args: readonly string[],
  prompt: string,
  signal?: AbortSignal,
) => Promise<string>;

/** Réglages du modèle. */
export interface IClaudeCodeChatModelFields {
  /** Alias ou nom du modèle Claude (`haiku`, `sonnet`…). */
  model: string;
  /** L'exécutable Claude Code — `claude` s'il est dans le `PATH`. */
  command?: string | undefined;
  /** Délai maximal d'UN tour, en millisecondes. */
  timeoutMs?: number | undefined;
  /** Remplace le lancement réel (tests). */
  runner?: ClaudeRunner | undefined;
}

/**
 * Le schéma que `claude -p --json-schema` impose à la réponse : soit des
 * demandes de fonctions, soit la réponse finale. C'est lui qui remplace l'appel
 * d'outil natif de l'API — Claude Code ne rend pas de `tool_use` à son
 * appelant, il les exécuterait lui-même.
 *
 * Les noms permis sont ÉNUMÉRÉS : sans fonction, seule la réponse est
 * possible. Mesuré : avec un nom libre et des outils présentés comme tels, le
 * modèle tentait 2 fois sur 8 d'appeler l'outil EN NATIF (« No such tool
 * available ») au lieu de le demander.
 *
 * @param names - les fonctions que le modèle peut demander
 */
function turnSchema(names: readonly string[]): string {
  if (names.length === 0) {
    return JSON.stringify({
      type: "object",
      properties: {
        kind: { type: "string", enum: ["answer"] },
        text: { type: "string" },
      },
      required: ["kind", "text"],
    });
  }
  return JSON.stringify({
    type: "object",
    properties: {
      kind: { type: "string", enum: ["tool_calls", "answer"] },
      text: { type: "string" },
      calls: {
        type: "array",
        items: {
          type: "object",
          properties: {
            name: { type: "string", enum: names },
            args: { type: "object" },
          },
          required: ["name", "args"],
        },
      },
    },
    required: ["kind"],
  });
}

/** Ce qu'on demande au modèle, en plus de la consigne de l'application. */
const PROTOCOL =
  "Tu es le cerveau d'un agent, et tu n'exécutes RIEN toi-même : tu n'as " +
  "aucun outil, n'en appelle aucun. L'agent, lui, peut exécuter les fonctions " +
  "de l'application listées dans le message. À chaque tour, rends UNIQUEMENT " +
  "ta décision dans la sortie structurée : pour que l'agent exécute des " +
  'fonctions, kind="tool_calls" et calls (nom exact, arguments selon leur ' +
  'schéma) ; pour répondre à l\'utilisateur, kind="answer" et text. Ne ' +
  "demande une fonction que si la question l'exige.";

/** Lancement réel : `claude` dans le dossier temporaire, prompt sur l'entrée. */
const spawnClaude: ClaudeRunner = (command, args, prompt, signal) =>
  new Promise((resolve, reject) => {
    // Hors du dépôt : `claude` lit le CLAUDE.md et les réglages du dossier
    // où il démarre — ceux d'un projet n'ont rien à faire dans ce modèle.
    const child = spawn(command, args, {
      cwd: os.tmpdir(),
      stdio: ["pipe", "pipe", "pipe"],
      signal,
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on("data", (chunk: Buffer) => out.push(chunk));
    child.stderr.on("data", (chunk: Buffer) => err.push(chunk));
    child.once("error", (error: NodeJS.ErrnoException) => {
      reject(
        error.code === "ENOENT"
          ? new Error(
              `« ${command} » introuvable : Claude Code doit être installé et connecté (config claudeCommand)`,
            )
          : error,
      );
    });
    child.once("close", (code) => {
      if (code === 0) resolve(Buffer.concat(out).toString("utf8"));
      else
        reject(
          new Error(
            `« ${command} » a rendu ${String(code)} : ${Buffer.concat(err).toString("utf8").trim().slice(0, 500)}`,
          ),
        );
    });
    child.stdin.end(prompt);
  });

/** Une valeur reçue est-elle un objet (et non un tableau) ? */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Une ligne de conversation, telle que le modèle la relit. */
function describe(message: BaseMessage): string {
  if (ToolMessage.isInstance(message)) {
    return `L'agent a exécuté ${message.name ?? "?"} (${message.tool_call_id}), résultat : ${message.text}`;
  }
  if (AIMessage.isInstance(message)) {
    const calls = message.tool_calls ?? [];
    if (calls.length > 0) {
      return calls
        .map(
          (call) =>
            `Tu as demandé ${call.name} (${call.id ?? "?"}) avec ${JSON.stringify(call.args)}`,
        )
        .join("\n");
    }
    return `Assistant : ${message.text}`;
  }
  return `Utilisateur : ${message.text}`;
}

/** Un nombre lu dans un objet reçu, `0` s'il manque. */
function count(record: Record<string, unknown>, key: string): number {
  const value = record[key];
  return typeof value === "number" && Number.isFinite(value) ? value : 0;
}

/**
 * Le compte de jetons d'un tour, au format de LangChain, et la fenêtre du
 * modèle. L'ENTRÉE additionne les jetons lus et écrits en cache : c'est tout
 * ce que le modèle a reçu, donc la taille réelle du contexte.
 */
function readUsage(parsed: Record<string, unknown>): {
  usage_metadata?: {
    input_tokens: number;
    output_tokens: number;
    total_tokens: number;
  };
  response_metadata: { context_window?: number };
} {
  const response_metadata: { context_window?: number } = {};
  if (isRecord(parsed.modelUsage)) {
    const first: unknown = Object.values(parsed.modelUsage)[0];
    if (isRecord(first) && count(first, "contextWindow") > 0) {
      response_metadata.context_window = count(first, "contextWindow");
    }
  }
  if (!isRecord(parsed.usage)) return { response_metadata };
  const usage = parsed.usage;
  const input =
    count(usage, "input_tokens") +
    count(usage, "cache_creation_input_tokens") +
    count(usage, "cache_read_input_tokens");
  const output = count(usage, "output_tokens");
  return {
    usage_metadata: {
      input_tokens: input,
      output_tokens: output,
      total_tokens: input + output,
    },
    response_metadata,
  };
}

/**
 * Lit la réponse de `claude -p --output-format json` et la traduit en message
 * LangChain : des `tool_calls`, ou un texte.
 *
 * @param stdout - la sortie complète de `claude`
 * @param turn - rang du tour, pour des identifiants d'appel uniques
 * @throws si Claude Code signale une erreur ou rend une forme inattendue
 */
export function parseClaudeTurn(stdout: string, turn: number): AIMessage {
  const parsed: unknown = JSON.parse(stdout);
  if (!isRecord(parsed) || parsed.is_error === true) {
    const why = isRecord(parsed) ? String(parsed.result) : "sortie illisible";
    throw new Error(`Claude Code : ${why}`);
  }
  const output = parsed.structured_output;
  if (!isRecord(output)) {
    throw new Error("Claude Code : aucune sortie structurée");
  }
  if (output.kind === "tool_calls" && Array.isArray(output.calls)) {
    const toolCalls = output.calls.filter(isRecord).map((call, index) => ({
      name: typeof call.name === "string" ? call.name : "",
      args: isRecord(call.args) ? call.args : {},
      id: `cc_${turn}_${index}`,
      type: "tool_call" as const,
    }));
    return withUsage(
      new AIMessage({ content: "", tool_calls: toolCalls }),
      parsed,
    );
  }
  return withUsage(
    new AIMessage(typeof output.text === "string" ? output.text : ""),
    parsed,
  );
}

/**
 * Pose sur le message le compte de jetons et la fenêtre lus dans la sortie.
 *
 * ⚠️ `Object.assign`, pas une affectation : le type de `usage_metadata` dépend
 * d'une « structure » générique de message, qui le réduit à `undefined` sous
 * `exactOptionalPropertyTypes` (config de l'application racine). À
 * l'exécution, LangChain lit bien ce champ — Ollama le remplit de même.
 */
function withUsage(
  message: AIMessage,
  parsed: Record<string, unknown>,
): AIMessage {
  const { usage_metadata, response_metadata } = readUsage(parsed);
  if (usage_metadata !== undefined) Object.assign(message, { usage_metadata });
  Object.assign(message.response_metadata, response_metadata);
  return message;
}

/**
 * Un modèle de chat LangChain servi par **Claude Code** (`claude -p`).
 *
 * Chaque tour de l'agent lance un `claude -p` : la conversation part sur
 * l'entrée standard, les outils et la consigne en texte, et `--json-schema`
 * impose la forme de la décision (appels d'outils ou réponse). Les outils de
 * Claude Code sont COUPÉS (`--tools ""`, aucun MCP) : c'est LangChain qui
 * exécute les outils de l'application, exactement comme avec Ollama — seul le
 * cerveau change.
 *
 * Mode de DÉVELOPPEMENT : il suppose `claude` installé et connecté sur le
 * poste, consomme l'abonnement de son utilisateur, et ne diffuse pas le texte
 * au fil de l'eau (la réponse arrive d'un bloc).
 *
 * ⚠️ **Jamais en production, ni pour servir d'autres personnes.** Les
 * conditions d'Anthropic interdisent à une application de faire passer les
 * demandes de ses utilisateurs par un abonnement claude.ai (Free, Pro, Max) :
 * un produit s'authentifie par une clé d'API de la Claude Console
 * (https://code.claude.com/docs/en/legal-and-compliance). Ce modèle sert la
 * démonstration et le développement sur SON poste, avec SON compte. Claude
 * Code (et le Claude Agent SDK) sont de plus sous licence propriétaire :
 * Nodefony ne les embarque pas, il lance l'exécutable que l'utilisateur a
 * installé.
 */
export class ClaudeCodeChatModel extends BaseChatModel {
  readonly #fields: IClaudeCodeChatModelFields;
  readonly #tools: readonly IToolSpec[];
  #turn = 0;

  constructor(
    fields: IClaudeCodeChatModelFields,
    tools: readonly IToolSpec[] = [],
  ) {
    super({});
    this.#fields = fields;
    this.#tools = tools;
  }

  _llmType(): string {
    return "claude-code";
  }

  /**
   * Rend un modèle qui connaît ces outils — le patron des modèles LangChain :
   * une nouvelle instance, jamais une mutation de celle-ci.
   */
  override bindTools(tools: BindToolsInput[]) {
    const specs = tools.map((input): IToolSpec => {
      const { function: fn } = convertToOpenAITool(input);
      return {
        name: fn.name,
        description: fn.description ?? "",
        parameters: fn.parameters,
      };
    });
    return new ClaudeCodeChatModel(this.#fields, [
      ...this.#tools,
      ...specs,
    ]).withConfig({});
  }

  /** Un tour : la conversation part à `claude -p`, sa décision revient. */
  async _generate(
    messages: BaseMessage[],
    options: this["ParsedCallOptions"],
  ): Promise<ChatResult> {
    const system = messages
      .filter((message) => SystemMessage.isInstance(message))
      .map((message) => message.text)
      .join("\n");
    const conversation = messages
      .filter((message) => !SystemMessage.isInstance(message))
      .map(describe)
      .join("\n");
    const prompt =
      (this.#tools.length === 0
        ? ""
        : `Fonctions que l'agent peut exécuter POUR toi (demande-les dans calls) : ${JSON.stringify(this.#tools)}\n\n`) +
      `Conversation :\n${conversation}\n\nDécide la prochaine étape.`;
    const args = [
      "-p",
      "--output-format",
      "json",
      "--json-schema",
      turnSchema(this.#tools.map((tool) => tool.name)),
      "--system-prompt",
      system === "" ? PROTOCOL : `${system}\n\n${PROTOCOL}`,
      "--tools",
      "",
      "--strict-mcp-config",
      "--disable-slash-commands",
      "--no-session-persistence",
      "--model",
      this.#fields.model,
    ];
    const timeout = AbortSignal.timeout(this.#fields.timeoutMs ?? 120_000);
    const signal =
      options.signal === undefined
        ? timeout
        : AbortSignal.any([options.signal, timeout]);
    const run = this.#fields.runner ?? spawnClaude;
    this.#turn += 1;
    const stdout = await run(
      this.#fields.command ?? "claude",
      args,
      prompt,
      signal,
    );
    const message = parseClaudeTurn(stdout, this.#turn);
    return { generations: [{ text: message.text, message }] };
  }
}
