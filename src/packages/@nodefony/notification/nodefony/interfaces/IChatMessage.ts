/**
 * Message du canal `chat` : un `POST` JSON vers le webhook entrant d'une
 * messagerie d'équipe (astreinte, canal d'équipe).
 *
 * Le corps envoyé est `body` s'il est donné, tel quel ; sinon `{ "text": text }`,
 * que Slack, Mattermost, Rocket.Chat et Google Chat acceptent. Discord attend
 * `{ "content": … }` et Teams une carte : passer alors `body`.
 *
 * L'adresse est `url`, ou à défaut `notification.chat.url` de la
 * configuration. Elle contient un JETON : elle n'entre dans aucun journal, mais
 * elle est rangée en base avec le message — préférer l'adresse de configuration,
 * qui ne l'est jamais.
 *
 * @example
 * ```ts
 * await notifications.send("chat", { text: "Sonde 12 : seuil dépassé (92 °C)" });
 * ```
 */
export interface IChatMessage {
  /** Texte du message — exigé sans `body`. */
  readonly text?: string;
  /** Corps JSON envoyé tel quel (objet simple, 64 Kio sérialisé au plus). */
  readonly body?: Readonly<Record<string, unknown>>;
  /**
   * Adresse du webhook entrant, en `https:`. Une adresse interne (réseau privé,
   * `169.254.169.254`…) est refusée à l'envoi. Absente : `notification.chat.url`.
   */
  readonly url?: string;
}
