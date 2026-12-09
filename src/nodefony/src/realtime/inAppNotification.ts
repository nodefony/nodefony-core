/**
 * Discriminant de la charge qu'envoie le canal de notification `inApp` sur un
 * canal personnel `user:<id>` — préfixé `nodefony.` parce que ce canal est
 * PARTAGÉ avec l'application, qui y publie déjà ses propres messages.
 */
export const IN_APP_NOTIFICATION_KIND = "nodefony.notification";

/**
 * Notification livrée dans l'application ouverte : ce que reçoit chaque onglet
 * connecté du destinataire, sur son canal personnel `user:<id>`.
 *
 * Isomorphe : le serveur la publie, le navigateur la reçoit. Une application
 * qui écoute son canal personnel l'ajoute à l'union de sa clé
 * `` [k: `user:${string}`]: … `` (carte `serverToClient`) et la reconnaît par
 * {@link IN_APP_NOTIFICATION_KIND}.
 *
 * @example
 * ```ts
 * socket.on(userChannel(me.id), (payload: IInAppNotification | IMyNotice) => {
 *   if (payload.kind === IN_APP_NOTIFICATION_KIND) toast(payload.title ?? "", payload.body);
 * });
 * ```
 */
export interface IInAppNotification {
  readonly kind: typeof IN_APP_NOTIFICATION_KIND;
  /**
   * Identifiant stable du message : le même d'un essai à l'autre — un onglet
   * qui l'a déjà affiché ignore un doublon.
   */
  readonly messageId: string;
  /** Titre court, `null` s'il n'y en a pas. */
  readonly title: string | null;
  /** Texte de la notification. */
  readonly body: string;
  /** Données libres de l'application (lien, identifiant d'objet…), `null` sinon. */
  readonly data: Readonly<Record<string, unknown>> | null;
}
