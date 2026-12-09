/**
 * Message du canal `inApp` : une notification affichée dans l'application
 * OUVERTE du destinataire, livrée sur son canal personnel `user:<id>`.
 *
 * Livré veut dire DIFFUSÉ, pas lu : un destinataire sans onglet ouvert ne le
 * reçoit jamais. Choisir ce canal sur la présence (ADR-0025) — en ligne,
 * `inApp` ; absent, un courriel.
 *
 * @example
 * ```ts
 * await notifications.send("inApp", {
 *   to: user.id,
 *   title: "Nouveau message",
 *   body: "Bob vous a écrit",
 *   data: { conversation: "c42" },
 * });
 * ```
 */
export interface IInAppMessage {
  /** `id` STABLE du compte destinataire (`RealtimeIdentity.id`), jamais le login. */
  readonly to: string;
  /** Texte de la notification. */
  readonly body: string;
  /** Titre court. */
  readonly title?: string;
  /**
   * Données libres pour l'application qui la reçoit (lien, identifiant
   * d'objet) : objet JSON simple, 16 Kio sérialisé au plus.
   */
  readonly data?: Readonly<Record<string, unknown>>;
}
