import type { IMcpCaller } from "nodefony";
import type { IAgentAnswer, IAgentEventSink } from "./IAgentEvent";

/**
 * API publique de `LangchainService` (injectable, nom `langchain`).
 *
 * L'interface est le CONTRAT : ce que les autres modules (et Studio) peuvent
 * appeler. Tout ce qui n'est pas ici est un détail d'implémentation, libre de
 * changer.
 */
export interface ILangchainService {
  /** Snapshot de lecture — état courant du service. */
  status(): { ready: boolean; model: string };

  /**
   * Pose une question à l'agent, qui se sert des outils MCP de l'application.
   *
   * Les outils sont ramassés POUR CET APPELANT, à chaque question : un outil
   * qu'il n'a pas le droit d'appeler n'est même pas montré au modèle.
   *
   * @param question - la question, en langage naturel
   * @param caller - ce que la connexion a établi de l'appelant
   * @param onEvent - reçoit le texte et les appels d'outils au fil de l'eau
   * @param signal - abattu quand le client s'en va : la boucle s'arrête
   * @param threadId - le fil de conversation : même fil, même mémoire
   * @returns la réponse finale et les outils appelés
   */
  ask(
    question: string,
    caller: IMcpCaller,
    onEvent: IAgentEventSink,
    signal?: AbortSignal,
    threadId?: string,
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
