import { randomUUID } from "node:crypto";
import { route, controller } from "@nodefony/framework";
import { RealtimeController, RealtimeAction } from "@nodefony/realtime";
import type { ContextType } from "@nodefony/http";
import {
  Inject,
  JsonRpcError,
  JsonRpcServerError,
  RpcError,
  type IMcpCaller,
  type IRpcCall,
} from "nodefony";
import type { ILangchainService } from "../interfaces/ILangchainService";
import type { IModelCatalog } from "../src/modelCatalog";
import { LangchainError } from "../src/errors/LangchainError";
import type { IAgentAnswer, IAgentEvent } from "../interfaces/IAgentEvent";

/** Longueur maximale d'une question — au-delà, c'est un document, pas une question. */
const QUESTION_MAX_CHARS = 2000;

/** Longueur maximale d'un identifiant de modèle reçu du client. */
const MODEL_ID_MAX_CHARS = 120;

/**
 * LangchainController — la socket de l'agent (JSON-RPC 2.0).
 *
 * Une question part par l'action `langchain:ask` ; pendant que l'agent
 * travaille, chaque étape (texte, outil appelé, résultat) revient à CETTE
 * connexion seule par la notification `langchain:agent` ; la réponse finale
 * est le résultat de l'action.
 *
 * Côté client :
 * ```ts
 * import { NodefonySocket } from "nodefony/client";
 * const socket = NodefonySocket.shared({ url: "/api/langchain/realtime" });
 * socket.on("langchain:agent", (event) => console.log(event));
 * await socket.connect();
 * const answer = await socket.request("langchain:ask", { question: "Météo à Lyon ?" });
 * ```
 */
@controller("/api/langchain")
class LangchainController extends RealtimeController {
  /** Une question à la fois par connexion : un modèle local occupe le processeur. */
  #asking = false;
  /**
   * Le fil de conversation de CETTE connexion (`thread_id` du checkpointer
   * LangGraph). Tiré ici, jamais reçu du client : un client ne peut ni lire
   * ni prolonger la conversation d'un autre. `null` tant qu'aucune question
   * n'a été posée (allocation paresseuse).
   */
  #threadId: string | null = null;
  /** La connexion est fermée : plus aucun fil ne doit lui survivre. */
  #closed = false;

  constructor(
    context: ContextType,
    @Inject("LangchainService") private readonly agent: ILangchainService,
  ) {
    super("langchain", context);
    // La conversation vit aussi longtemps que sa connexion : son fil n'est connu
    // de personne d'autre, il serait gardé pour rien. `once` : le contexte
    // détache l'écouteur en le tirant, et meurt avec la connexion.
    context.once("onFinish", () => {
      this.#closed = true;
      this.#forgetThread().catch((error: unknown) => {
        this.log(error, "ERROR");
      });
    });
  }

  /** Handshake de la socket Nodefony — toutes les frames passent par ici. */
  @route("langchain-realtime", {
    path: "/realtime",
    requirements: { methods: ["WEBSOCKET"] },
  })
  async realtime(message: string | Buffer | null): Promise<void> {
    this.handleRealtime(message);
  }

  /**
   * Action RPC (requête→réponse) — liveness + round-trip mesurable client.
   * Lecture pure, donc ouverte à l'anonyme, et on l'ÉCRIT pour que
   * l'ouverture soit un choix visible.
   */
  @RealtimeAction("langchain:ping", { authenticated: false })
  ping() {
    return { pong: true, ts: Date.now(), pid: process.pid };
  }

  /**
   * Le modèle en service (`claude-code:haiku`, `ollama:llama3.2:latest`) — ce
   * que le schéma de la page affiche sur le nœud du modèle. Lecture pure,
   * ouverte à l'anonyme : un nom de modèle n'est pas un secret.
   */
  @RealtimeAction("langchain:status", { authenticated: false })
  status(): { ready: boolean; model: string; tools: string[] } {
    return {
      ...this.agent.status(),
      tools: this.agent.toolsFor(this.#caller()),
    };
  }

  /**
   * Les modèles que la page peut proposer, et celui par défaut. Lecture pure,
   * ouverte à l'anonyme : la liste est celle que le serveur PERMET.
   */
  @RealtimeAction("langchain:models", { authenticated: false })
  models(): Promise<IModelCatalog> {
    return this.agent.models();
  }

  /** Nouvelle conversation : l'agent oublie ce qui a été dit sur cette connexion. */
  @RealtimeAction("langchain:reset", { authenticated: false })
  async reset(): Promise<{ reset: true }> {
    await this.#forgetThread();
    return { reset: true };
  }

  /** Détache le fil de la connexion, puis l'efface de la mémoire de l'agent. */
  async #forgetThread(): Promise<void> {
    const threadId = this.#threadId;
    this.#threadId = null;
    if (threadId !== null) await this.agent.forget(threadId);
  }

  /**
   * Pose une question à l'agent ; son travail revient au fil de l'eau.
   *
   * Ouverte à l'anonyme À DESSEIN : la gouvernance ne se joue pas à la porte
   * de l'action mais à la collecte des outils — un anonyme parle à l'agent,
   * l'agent ne lui sert que les outils publics. C'est ce que la démonstration
   * montre.
   *
   * `params` vient du réseau : la question est bornée, et tout le reste ignoré.
   *
   * L'appel en cours (`call`) porte le signal de la plateforme : le client
   * abandonne sa question ou ferme la socket, la boucle de l'agent s'arrête.
   */
  @RealtimeAction("langchain:ask", { authenticated: false })
  async ask(params: unknown, call: IRpcCall): Promise<IAgentAnswer> {
    const raw: unknown =
      typeof params === "object" && params !== null && "question" in params
        ? params.question
        : undefined;
    const question = typeof raw === "string" ? raw.trim() : "";
    const rawModel: unknown =
      typeof params === "object" && params !== null && "model" in params
        ? params.model
        : undefined;
    if (
      rawModel !== undefined &&
      (typeof rawModel !== "string" || rawModel.length > MODEL_ID_MAX_CHARS)
    ) {
      throw new RpcError(
        "langchain:ask — « model » : un identifiant du catalogue",
        JsonRpcError.INVALID_PARAMS,
      );
    }
    if (question === "" || question.length > QUESTION_MAX_CHARS) {
      throw new RpcError(
        `langchain:ask — « question » : texte de 1 à ${QUESTION_MAX_CHARS} caractères`,
        JsonRpcError.INVALID_PARAMS,
      );
    }
    if (this.#asking) {
      throw new RpcError(
        "langchain:ask — une question est déjà en cours sur cette connexion",
        JsonRpcServerError.DEFAULT,
        { status: 409 },
      );
    }
    this.#asking = true;
    const threadId = (this.#threadId ??= randomUUID());
    try {
      return await this.agent.ask(
        question,
        this.#caller(),
        (event: IAgentEvent) => this.notifyClient("langchain:agent", event),
        { threadId, model: rawModel, signal: call.signal },
      );
    } catch (error) {
      // Un modèle hors catalogue est une faute de l'appelant, dite comme telle
      // — pas une panne opaque.
      if (error instanceof LangchainError && error.code === "UNKNOWN_MODEL") {
        throw new RpcError(
          "langchain:ask — modèle hors catalogue (voir langchain:models)",
          JsonRpcError.INVALID_PARAMS,
        );
      }
      throw error;
    } finally {
      this.#asking = false;
      // Fil abandonné PENDANT la question (fermeture, « Nouvelle conversation ») :
      // la boucle a pu l'écrire après son effacement — on l'efface de nouveau.
      if (this.#closed || this.#threadId !== threadId) {
        await this.agent.forget(threadId);
      }
    }
  }

  /**
   * L'appelant tel que la connexion l'a ÉTABLI — jamais ce qu'il prétend.
   *
   * Aucun scope : il n'y a pas de jeton délégué ici, seulement l'identité de
   * la session. Un outil qui exige des scopes reste donc retenu pour tous —
   * fermé par défaut, en attendant que la démonstration tranche comment un
   * agent hébergé hérite des droits de l'utilisateur qui lui parle.
   */
  #caller(): IMcpCaller {
    const user = this.user;
    return user === null
      ? { authenticated: false, scopes: [], roles: [] }
      : {
          authenticated: true,
          scopes: [],
          roles: user.roles,
          subject: user.identifier,
        };
  }
}

export default LangchainController;
