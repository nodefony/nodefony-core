import { Service, Module, injectable } from "nodefony";
import type { IMcpCaller } from "nodefony";
import { collectMcpTools } from "@nodefony/ai";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { BaseCheckpointSaver } from "@langchain/langgraph";
import type { ILangchainService } from "../interfaces/ILangchainService";
import type { IAgentAnswer, IAgentEventSink } from "../interfaces/IAgentEvent";
import type { ILangchainConfig } from "../config/config";
import { defineLangchainConfig } from "../config/defineModuleConfig";

/** Le moteur de l'agent, chargé au premier appel. */
interface IAgentEngine {
  model: BaseChatModel;
  /** La mémoire des conversations — le checkpointer LangGraph, en mémoire vive. */
  checkpointer: BaseCheckpointSaver;
  runAgent: typeof import("../src/runAgent").runAgent;
}

/**
 * Fils de conversation gardés en mémoire au plus : au-delà, le plus ancien
 * est oublié. Une connexion fermée n'efface pas son fil (la socket n'en
 * prévient pas l'action) — c'est cette borne qui empêche la mémoire de croître
 * sans fin.
 */
const THREADS_MAX = 100;

/**
 * Héberge l'agent LangChain : il répond aux questions avec les outils MCP de
 * l'application, ceux que l'appelant a le droit d'appeler.
 *
 * - `@injectable()` nomme la CLASSE (`@Inject("LangchainService")`) ;
 *   `super("langchain", …)` nomme l'INSTANCE (`container.get("langchain")`).
 * - LangChain et le client Ollama ne sont chargés qu'à la PREMIÈRE question :
 *   une application qui démarre sans que personne ne parle à l'agent ne paie
 *   ni leur import ni leur mémoire.
 */
@injectable()
class LangchainService extends Service implements ILangchainService {
  module: Module;
  private readonly cfg: ILangchainConfig;
  #engine: Promise<IAgentEngine> | null = null;
  /** Fils connus, du plus ancien au plus récent (un `Set` garde l'ordre). */
  #threads: Set<string> | null = null;

  constructor(module: Module) {
    // La config que le module a VALIDÉE à `onKernelRegister` — relue par le
    // même builder, jamais affirmée : un `as` ferait taire le typage sans rien
    // vérifier.
    const merged = defineLangchainConfig(module.options);
    super(
      "langchain",
      module.container ?? undefined,
      module.notificationsCenter,
      merged,
    );
    this.module = module;
    this.cfg = merged;
  }

  /**
   * Démarrage, appelé UNE fois après la construction. ⚠️ `init`, pas
   * `initialize` : un `initialize` sur un service n'est jamais appelé.
   */
  async init(): Promise<this> {
    this.log(`agent langchain prêt — modèle ${this.#modelLabel()}`, "DEBUG");
    return this;
  }

  status(): { ready: boolean; model: string } {
    return { ready: this.cfg.enabled, model: this.#modelLabel() };
  }

  /** Le modèle en service, tel qu'on le montre : `ollama:llama3.2:latest`… */
  #modelLabel(): string {
    return this.cfg.provider === "claude-code"
      ? `claude-code:${this.cfg.claudeModel}`
      : `ollama:${this.cfg.model}`;
  }

  /** Construit le modèle du `provider` configuré — seul son client est chargé. */
  async #createModel(): Promise<BaseChatModel> {
    if (this.cfg.provider === "claude-code") {
      const { ClaudeCodeChatModel } =
        await import("../src/ClaudeCodeChatModel");
      return new ClaudeCodeChatModel({
        model: this.cfg.claudeModel,
        command: this.cfg.claudeCommand,
      });
    }
    const { ChatOllama } = await import("@langchain/ollama");
    return new ChatOllama({
      model: this.cfg.model,
      baseUrl: this.cfg.ollamaUrl,
      temperature: this.cfg.temperature,
    });
  }

  /** Charge LangChain et construit le modèle — une fois, au premier appel. */
  #loadEngine(): Promise<IAgentEngine> {
    this.#engine ??= (async () => {
      const [model, { runAgent }, { MemorySaver }] = await Promise.all([
        this.#createModel(),
        import("../src/runAgent"),
        import("@langchain/langgraph"),
      ]);
      return { model, checkpointer: new MemorySaver(), runAgent };
    })().catch((error: unknown) => {
      // Un échec de chargement ne se met pas en cache : la question suivante
      // retente, au lieu de relire la même promesse rejetée jusqu'au redémarrage.
      this.#engine = null;
      throw error;
    });
    return this.#engine;
  }

  /**
   * Pose une question à l'agent.
   *
   * ⭐ Les outils sont ramassés POUR CET APPELANT, à chaque question, par
   * `collectMcpTools` — la règle d'accès de la porte MCP, appelée et non
   * recopiée. Un outil retenu n'est même pas montré au modèle : il ne peut ni
   * le choisir, ni en deviner l'existence.
   *
   * ⚠️ Ceux de CE module seulement — ce qu'il CHOISIT, comme sa porte `/mcp`.
   * Ramasser ceux de tous les modules chargés donnait, en développement,
   * 13 outils et ~3 500 jetons de définitions (`test_crash` compris, servi à un
   * anonyme) : un modèle local au contexte de 4 096 jetons ne répondait plus.
   * Un outil d'un autre module s'ajoute par choix explicite, jamais en bloc.
   */
  async ask(
    question: string,
    caller: IMcpCaller,
    onEvent: IAgentEventSink,
    signal?: AbortSignal,
    threadId?: string,
  ): Promise<IAgentAnswer> {
    const tools = this.#collect(caller);
    const { model, checkpointer, runAgent } = await this.#loadEngine();
    if (threadId !== undefined) await this.#touch(threadId, checkpointer);
    return runAgent({
      model,
      tools,
      caller,
      systemPrompt: this.cfg.systemPrompt,
      question,
      memory: threadId === undefined ? undefined : { checkpointer, threadId },
      onEvent,
      signal,
    });
  }

  toolsFor(caller: IMcpCaller): string[] {
    return this.#collect(caller).map((tool) => tool.name);
  }

  /** Les outils de CE module servis à cet appelant (règle de la porte MCP). */
  #collect(caller: IMcpCaller) {
    return collectMcpTools({
      modules: { [this.module.name]: this.module },
      caller,
      onSkip: (why) => this.log(`outil MCP écarté — ${why}`, "WARNING"),
    });
  }

  /** Oublie un fil — « Nouvelle conversation ». */
  async forget(threadId: string): Promise<void> {
    this.#threads?.delete(threadId);
    if (this.#engine === null) return;
    const { checkpointer } = await this.#engine;
    await checkpointer.deleteThread(threadId);
  }

  /**
   * Marque un fil comme le plus récent ; au-delà de {@link THREADS_MAX}, le plus
   * ancien est effacé du checkpointer.
   */
  async #touch(
    threadId: string,
    checkpointer: BaseCheckpointSaver,
  ): Promise<void> {
    this.#threads ??= new Set();
    this.#threads.delete(threadId);
    this.#threads.add(threadId);
    if (this.#threads.size <= THREADS_MAX) return;
    const oldest = this.#threads.values().next().value;
    if (oldest === undefined) return;
    this.#threads.delete(oldest);
    await checkpointer.deleteThread(oldest);
  }
}

export default LangchainService;
