import type { IMcpCaller } from "nodefony";
import type { IAgentAnswer, IAgentEventSink } from "./IAgentEvent";
import type { IModelCatalog } from "../src/modelCatalog";

/** Ce qui accompagne une question, au-delà d'elle-même. */
export interface IAskOptions {
  /** Abattu quand le client s'en va : la boucle s'arrête. */
  signal?: AbortSignal | undefined;
  /** Le fil de conversation : même fil, même mémoire. */
  threadId?: string | undefined;
  /** Le modèle choisi (`claude-code:haiku`) — doit figurer au catalogue. */
  model?: string | undefined;
}

/**
 * API publique de `LangchainService` (injectable, nom `langchain`).
 *
 * L'interface est le CONTRAT : ce que les autres modules (et Studio) peuvent
 * appeler. Tout ce qui n'est pas ici est un détail d'implémentation, libre de
 * changer.
 */
export interface ILangchainService {
  /** Snapshot de lecture — état courant du service et modèle par défaut. */
  status(): { ready: boolean; model: string };

  /**
   * Les modèles qu'un client peut choisir, et celui par défaut : Claude Code
   * permis par la config, Ollama installés et capables d'appeler un outil.
   */
  models(): Promise<IModelCatalog>;

  /**
   * Pose une question à l'agent, qui se sert des outils MCP de l'application.
   *
   * Les outils sont ramassés POUR CET APPELANT, à chaque question : un outil
   * qu'il n'a pas le droit d'appeler n'est même pas montré au modèle.
   *
   * @param question - la question, en langage naturel
   * @param caller - ce que la connexion a établi de l'appelant
   * @param onEvent - reçoit le texte et les appels d'outils au fil de l'eau
   * @param options - annulation, fil de conversation, modèle choisi
   * @returns la réponse finale et les outils appelés
   * @throws LangchainError `UNKNOWN_MODEL` si le modèle n'est pas au catalogue
   */
  ask(
    question: string,
    caller: IMcpCaller,
    onEvent: IAgentEventSink,
    options?: IAskOptions,
  ): Promise<IAgentAnswer>;

  /**
   * Oublie un fil de conversation — « Nouvelle conversation ».
   *
   * @param threadId - le fil à effacer de la mémoire de l'agent
   */
  forget(threadId: string): Promise<void>;

  /**
   * Les outils que cet appelant verrait — ce que la gouvernance laisse passer.
   *
   * @param caller - ce que la connexion a établi de l'appelant
   * @returns les noms des outils servis
   */
  toolsFor(caller: IMcpCaller): string[];
}
