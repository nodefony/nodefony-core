/**
 * Les refus de messages promotionnels, vus par l'application : enregistrer un
 * refus venu d'ailleurs (préférences du compte, administration), constater un
 * nouveau consentement, ou demander si un destinataire refuse un sujet
 * (ADR-0031 N8, #989). Canal courriel ; le sujet `*` désigne tous les sujets.
 *
 * Le module garde une liste de SUPPRESSION, pas un historique : la preuve du
 * consentement appartient au registre d'inscription de l'application.
 *
 * @example
 * ```ts
 * // La personne coche de nouveau « recevoir la lettre » dans son compte :
 * await this.notifications.unsubscribes.remove(user.email, "newsletter");
 * ```
 */
export interface INotificationUnsubscribes {
  /**
   * Enregistre un refus, d'origine `api`. Idempotent : un refus déjà rangé
   * garde sa date et son origine.
   *
   * @param address - `ada@example.org` ou `Ada <ada@example.org>`.
   * @param topic - sujet refusé, `*` pour tous ; défaut `default`.
   * @returns `true` si le refus est nouveau.
   * @throws NotificationError `NOTIFICATION_PROMOTIONAL_RECIPIENT` (pas UNE
   *   adresse), `NOTIFICATION_INVALID_TOPIC`, `NOTIFICATION_NOT_STARTED`
   *   (avant le démarrage du Kernel), `NOTIFICATION_UNSUBSCRIBE_UNAVAILABLE`
   *   (aucune base pour garder les refus).
   */
  add(address: string, topic?: string): Promise<boolean>;

  /**
   * Retire le refus de CE sujet : le destinataire consent de nouveau. Un refus
   * de tous les sujets (`*`) reste en place — le retirer aussi si la personne
   * consent à tout.
   *
   * @returns `true` si un refus a été retiré.
   * @throws NotificationError comme {@link INotificationUnsubscribes.add}.
   */
  remove(address: string, topic?: string): Promise<boolean>;

  /**
   * `true` si ce destinataire refuse ce sujet — ce sujet, ou tous. C'est la
   * question que le module pose avant chaque envoi promotionnel.
   *
   * @throws NotificationError comme {@link INotificationUnsubscribes.add}.
   */
  has(address: string, topic?: string): Promise<boolean>;
}
