import { Service, Module, injectable } from "nodefony";
import type { IMcpCaller } from "nodefony";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import type { BaseCheckpointSaver } from "@langchain/langgraph";
import type {
  IAskOptions,
  ILangchainService,
} from "../interfaces/ILangchainService";
import type { IAgentAnswer, IAgentEventSink } from "../interfaces/IAgentEvent";
import type { ILangchainConfig } from "../config/config";
import { defineLangchainConfig } from "../config/defineModuleConfig";
import {
  claudeChoices,
  discoverOllamaChoices,
  parseModelId,
  type IModelCatalog,
  type IModelChoice,
} from "../src/modelCatalog";
import { LangchainError } from "../src/errors/LangchainError";
import { selectAgentTools, undeclaredAgentTools } from "../src/agentTools";

/** Le moteur de l'agent, chargé au premier appel. */
interface IAgentEngine {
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
 * Durée de vie du catalogue des modèles : Ollama n'est interrogé qu'une fois
 * par minute, quel que soit le nombre de pages ouvertes.
 */
const CATALOG_TTL_MS = 60_000;

/**
 * Héberge l'agent LangChain : il répond aux questions avec les outils MCP de
 * l'application, ceux que l'appelant a le droit d'appeler, avec le modèle
 * choisi dans le catalogue.
 *
 * - `@injectable()` nomme la CLASSE (`@Inject("LangchainService")`) ;
 *   `super("langchain", …)` nomme l'INSTANCE (`container.get("langchain")`).
 * - LangChain, LangGraph et les clients de modèle ne sont chargés qu'à la
 *   PREMIÈRE question : une application qui démarre sans que personne ne
 *   parle à l'agent ne paie ni leur import ni leur mémoire.
 */
@injectable()
class LangchainService extends Service implements ILangchainService {
  module: Module;
  private readonly cfg: ILangchainConfig;
  #engine: Promise<IAgentEngine> | null = null;
  /** Fils connus, du plus ancien au plus récent (un `Set` garde l'ordre). */
  #threads: Set<string> | null = null;
  /** Modèles déjà construits, par identifiant (`claude-code:haiku`). */
  #models: Map<string, Promise<BaseChatModel>> | null = null;
  /** Le catalogue, et l'instant où il a été établi. */
  #catalog: { at: number; value: Promise<IModelCatalog> } | null = null;
  /** Les noms de la config `tools` ont-ils été confrontés aux modules chargés ? */
  #toolsChecked = false;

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
    this.log(`agent langchain prêt — modèle ${this.#defaultId()}`, "DEBUG");
    return this;
  }

  status(): { ready: boolean; model: string } {
    return { ready: this.cfg.enabled, model: this.#defaultId() };
  }

  /** Le modèle par défaut, celui de la configuration. */
  #defaultId(): string {
    return this.cfg.provider === "claude-code"
      ? `claude-code:${this.cfg.claudeModel}`
      : `ollama:${this.cfg.model}`;
  }

  /**
   * Les modèles que la page peut choisir : ceux de Claude Code permis par la
   * configuration, et ceux d'Ollama installés ET capables d'appeler un outil.
   * Établi au plus une fois par minute.
   */
  models(): Promise<IModelCatalog> {
    const now = Date.now();
    if (this.#catalog === null || now - this.#catalog.at > CATALOG_TTL_MS) {
      this.#catalog = { at: now, value: this.#buildCatalog() };
    }
    return this.#catalog.value;
  }

  async #buildCatalog(): Promise<IModelCatalog> {
    const ollama: IModelChoice[] = this.cfg.ollamaDiscovery
      ? await discoverOllamaChoices(this.cfg.ollamaUrl, fetch)
      : [
          {
            id: `ollama:${this.cfg.model}`,
            provider: "ollama",
            name: this.cfg.model,
            label: `Ollama · ${this.cfg.model}`,
          },
        ];
    const models = [...claudeChoices(this.cfg.claudeModels), ...ollama];
    const preferred = this.#defaultId();
    const current = models.some((model) => model.id === preferred)
      ? preferred
      : (models[0]?.id ?? preferred);
    return { models, current };
  }

  /**
   * Le modèle d'un identifiant — construit une fois, gardé ensuite. Seul le
   * client de son fournisseur est chargé.
   */
  #modelFor(id: string): Promise<BaseChatModel> {
    this.#models ??= new Map();
    let model = this.#models.get(id);
    if (model === undefined) {
      model = this.#createModel(id).catch((error: unknown) => {
        // Un échec ne se met pas en cache : la question suivante retente.
        this.#models?.delete(id);
        throw error;
      });
      this.#models.set(id, model);
    }
    return model;
  }

  async #createModel(id: string): Promise<BaseChatModel> {
    const parsed = parseModelId(id);
    if (parsed === null) {
      throw new LangchainError(`modèle mal nommé : ${id}`, "UNKNOWN_MODEL");
    }
    if (parsed.provider === "claude-code") {
      const { ClaudeCodeChatModel } =
        await import("../src/ClaudeCodeChatModel");
      return new ClaudeCodeChatModel({
        model: parsed.name,
        command: this.cfg.claudeCommand,
      });
    }
    const { ChatOllama } = await import("@langchain/ollama");
    return new ChatOllama({
      model: parsed.name,
      baseUrl: this.cfg.ollamaUrl,
      temperature: this.cfg.temperature,
    });
  }

  /** Charge LangGraph et la boucle — une fois, au premier appel. */
  #loadEngine(): Promise<IAgentEngine> {
    this.#engine ??= (async () => {
      const [{ runAgent }, { MemorySaver }] = await Promise.all([
        import("../src/runAgent"),
        import("@langchain/langgraph"),
      ]);
      return { checkpointer: new MemorySaver(), runAgent };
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
   * ⚠️ Ceux de CE module, plus ceux d'autres modules NOMMÉS dans la config
   * `tools` — ce qu'il CHOISIT, comme sa porte `/langchain/mcp`.
   * Ramasser ceux de tous les modules chargés donnait, en développement,
   * 13 outils et ~3 500 jetons de définitions (`test_crash` compris, servi à un
   * anonyme) : un modèle local au contexte de 4 096 jetons ne répondait plus.
   * Un outil d'un autre module s'ajoute par choix explicite, jamais en bloc.
   *
   * 🔒 Le modèle demandé doit figurer au CATALOGUE : un client ne choisit
   * jamais un modèle hors de la liste que le serveur propose.
   *
   * @throws LangchainError `UNKNOWN_MODEL` si le modèle n'est pas au catalogue
   */
  async ask(
    question: string,
    caller: IMcpCaller,
    onEvent: IAgentEventSink,
    options: IAskOptions = {},
  ): Promise<IAgentAnswer> {
    let modelId = this.#defaultId();
    if (options.model !== undefined) {
      const catalog = await this.models();
      if (!catalog.models.some((model) => model.id === options.model)) {
        throw new LangchainError(
          `modèle hors catalogue : ${options.model}`,
          "UNKNOWN_MODEL",
        );
      }
      modelId = options.model;
    }
    const tools = this.#collect(caller);
    const [model, { checkpointer, runAgent }] = await Promise.all([
      this.#modelFor(modelId),
      this.#loadEngine(),
    ]);
    const { threadId } = options;
    if (threadId !== undefined) await this.#touch(threadId, checkpointer);
    return runAgent({
      model,
      tools,
      caller,
      systemPrompt: this.cfg.systemPrompt,
      question,
      memory: threadId === undefined ? undefined : { checkpointer, threadId },
      onEvent,
      signal: options.signal,
    });
  }

  toolsFor(caller: IMcpCaller): string[] {
    return this.#collect(caller).map((tool) => tool.name);
  }

  /**
   * Les outils servis à cet appelant (règle de la porte MCP) : ceux de CE
   * module, et ceux d'autres modules nommés dans la config `tools`.
   */
  #collect(caller: IMcpCaller) {
    const modules = this.module.kernel?.modules;
    // Au premier ramassage, pas au démarrage du service : les autres modules
    // ne sont pas forcément tous chargés quand celui-ci s'initialise.
    if (!this.#toolsChecked) {
      this.#toolsChecked = true;
      for (const name of undeclaredAgentTools(this.cfg.tools, modules)) {
        this.log(
          `outil « ${name} » (config tools) : aucun module chargé ne le déclare — ignoré`,
          "WARNING",
        );
      }
    }
    return selectAgentTools({
      ownName: this.module.name,
      own: this.module,
      modules,
      named: this.cfg.tools,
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
