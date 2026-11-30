import {
  createAgent,
  AIMessageChunk,
  HumanMessage,
  countTokensApproximately,
  type BaseMessage,
} from "langchain";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { BaseCheckpointSaver } from "@langchain/langgraph";
import type { IMcpCaller, IMcpTool, IMcpToolRun } from "nodefony";
import type {
  IAgentAnswer,
  IAgentContext,
  IAgentEventSink,
} from "../interfaces/IAgentEvent";
import { toLangchainTool } from "./toLangchainTool";

/** Ce qu'il faut pour faire répondre l'agent à UNE question. */
export interface IRunAgentOptions {
  /** Le modèle de chat — Ollama en démo, `fakeModel()` en test. */
  model: BaseChatModel;
  /** Les outils servis à cet appelant (`collectMcpTools`). */
  tools: readonly IMcpTool[];
  /** L'appelant établi par la connexion. */
  caller: IMcpCaller;
  /** La consigne permanente donnée au modèle. */
  systemPrompt: string;
  /** La question posée. */
  question: string;
  /**
   * La mémoire de l'agent (checkpointer LangGraph) et le fil de conversation :
   * même `threadId`, même mémoire — appels d'outils et résultats compris.
   * Absents, chaque question repart de zéro.
   */
  memory?: { checkpointer: BaseCheckpointSaver; threadId: string } | undefined;
  /** Reçoit le texte et les appels d'outils au fil de l'eau. */
  onEvent: IAgentEventSink;
  /** Abattu quand le client s'en va : la boucle s'arrête. */
  signal?: AbortSignal | undefined;
}

/** Signal jamais abattu — pour une question qu'on ne peut pas annuler. */
const NEVER_ABORTED = new AbortController().signal;

/** Ignore la progression : l'agent n'en relaie pas encore au navigateur. */
function ignoreProgress(): void {}

/** Texte d'un message de modèle — `content` est une chaîne ou des blocs. */
function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  // `Array.isArray` rend un `any[]` : on le relit en `unknown[]`, et chaque
  // bloc se prouve avant d'être lu.
  const blocks: readonly unknown[] = content;
  let text = "";
  for (const block of blocks) {
    if (
      typeof block === "object" &&
      block !== null &&
      "text" in block &&
      typeof block.text === "string"
    ) {
      text += block.text;
    }
  }
  return text;
}

/**
 * Fait répondre un agent LangChain à une question, avec les outils MCP de
 * l'application, en diffusant son travail au fil de l'eau.
 *
 * Fonction PURE vis-à-vis de Nodefony : ni kernel, ni socket, ni config. Le
 * service lui passe un modèle et des outils, un test lui passe `fakeModel()` —
 * c'est ce qui rend la boucle testable sans réseau ni clé.
 *
 * Le texte part par morceaux (`streamMode: "messages"`) ; la réponse finale est
 * le dernier message du modèle, lu sur l'état final (`"values"`), et non la
 * concaténation des morceaux — un modèle qui ne diffuse pas (le modèle factice)
 * rendrait sinon une réponse vide.
 *
 * @param options - modèle, outils, appelant, question, sink, annulation
 * @returns la réponse finale et les outils appelés
 */
export async function runAgent(
  options: IRunAgentOptions,
): Promise<IAgentAnswer> {
  const signal = options.signal ?? NEVER_ABORTED;
  const called: string[] = [];
  const onEvent: IAgentEventSink = (event) => {
    if (event.type === "tool-call") called.push(event.name);
    options.onEvent(event);
  };
  const run: IMcpToolRun = { signal, progress: ignoreProgress };
  const bridge = {
    served: options.tools,
    caller: options.caller,
    onEvent,
    run,
  };
  const agent = createAgent({
    model: options.model,
    tools: options.tools.map((mcp) => toLangchainTool(mcp, bridge)),
    systemPrompt: options.systemPrompt,
    ...(options.memory === undefined
      ? {}
      : { checkpointer: options.memory.checkpointer }),
  });

  let text = "";
  let context: IAgentContext = {
    messages: 0,
    tokens: 0,
    estimated: true,
    window: null,
  };
  const stream = await agent.stream(
    // Seule la NOUVELLE question part : le checkpointer rejoue le reste du fil.
    { messages: [new HumanMessage(options.question)] },
    {
      streamMode: ["messages", "values"],
      signal,
      ...(options.memory === undefined
        ? {}
        : { configurable: { thread_id: options.memory.threadId } }),
    },
  );
  for await (const [mode, chunk] of stream) {
    if (mode === "messages") {
      const [message] = chunk;
      if (message instanceof AIMessageChunk) {
        const piece = textOf(message.content);
        if (piece !== "") onEvent({ type: "token", text: piece });
      }
    } else {
      const last = chunk.messages.at(-1);
      if (last !== undefined) text = textOf(last.content);
      context = measureContext(chunk.messages);
    }
  }
  return { text, tools: called, context };
}

/**
 * Les jetons d'entrée comptés par le fournisseur, lus défensivement : sous
 * `exactOptionalPropertyTypes`, le rétrécissement par `AIMessage.isInstance`
 * rend `never` — on lit donc le champ comme une donnée reçue.
 *
 * @returns le compte, ou `null` si le fournisseur n'en a rendu aucun
 */
function inputTokens(message: BaseMessage): number | null {
  if (!("usage_metadata" in message)) return null;
  const usage: unknown = message.usage_metadata;
  if (typeof usage !== "object" || usage === null) return null;
  if (!("input_tokens" in usage)) return null;
  const counted = usage.input_tokens;
  return typeof counted === "number" && counted > 0 ? counted : null;
}

/**
 * La taille du contexte, lue sur l'état du fil : le compte de jetons que le
 * fournisseur a rendu à son DERNIER appel (porté par le dernier message du
 * modèle), sinon une estimation sur les messages seuls.
 *
 * @param messages - les messages du fil, mémoire comprise
 */
export function measureContext(
  messages: readonly BaseMessage[],
): IAgentContext {
  // Le DERNIER message du modèle porte le compte de son dernier appel.
  const last = messages.findLast((message) => message.type === "ai");
  const counted = last === undefined ? null : inputTokens(last);
  if (last !== undefined && counted !== null) {
    const meta: unknown = last.response_metadata;
    const window =
      typeof meta === "object" && meta !== null && "context_window" in meta
        ? meta.context_window
        : undefined;
    return {
      messages: messages.length,
      tokens: counted,
      estimated: false,
      window: typeof window === "number" ? window : null,
    };
  }
  return {
    messages: messages.length,
    tokens: countTokensApproximately([...messages]),
    estimated: true,
    window: null,
  };
}
