/**
 * Ce que l'agent donne à voir pendant qu'il travaille — un événement par étape.
 *
 * C'est ce qui part sur la socket, vers la page : du texte au fil de l'eau, et
 * chaque outil appelé avec son résultat. Une page qui n'affiche que la réponse
 * finale cache précisément ce que la démonstration veut montrer — que l'agent
 * s'est servi d'un outil de l'application.
 */
export type IAgentEvent =
  /** Un morceau du texte que le modèle est en train d'écrire. */
  | { type: "token"; text: string }
  /** Le modèle demande un outil, avec ces arguments. */
  | { type: "tool-call"; name: string; args: Record<string, unknown> }
  /** L'outil a rendu ce texte ; `isError` = échec métier dit au modèle. */
  | { type: "tool-result"; name: string; text: string; isError: boolean };

/**
 * Reçoit les événements de l'agent, dans l'ordre où ils se produisent.
 *
 * Synchrone à dessein : l'émetteur pousse sur une socket, il n'attend rien.
 */
export type IAgentEventSink = (event: IAgentEvent) => void;

/**
 * La taille du contexte que l'agent porte, mesurée à son DERNIER appel au
 * modèle — ce que le modèle a reçu : consigne, définitions d'outils et tout le
 * fil gardé par la mémoire.
 */
export interface IAgentContext {
  /** Messages du fil : questions, appels d'outils, résultats, réponses. */
  messages: number;
  /**
   * Jetons d'ENTRÉE du dernier appel au modèle, cache compris. Compté par le
   * fournisseur quand il le dit (Claude Code, Ollama) ; sinon ESTIMÉ sur les
   * seuls messages (`estimated`).
   */
  tokens: number;
  /** `true` quand `tokens` est une estimation, pas un compte du fournisseur. */
  estimated: boolean;
  /** Taille de la fenêtre du modèle, quand il la déclare (Claude Code). */
  window: number | null;
}

/** Ce que rend une question posée à l'agent, une fois la boucle terminée. */
export interface IAgentAnswer {
  /** Le dernier message du modèle — la réponse. */
  text: string;
  /** Noms des outils appelés, dans l'ordre, doublons compris. */
  tools: string[];
  /** La taille du contexte au dernier tour. */
  context: IAgentContext;
}
