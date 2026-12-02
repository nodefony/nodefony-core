import type {
  INotificationChannel,
  INotificationChannelRegistry,
  ISendOptions,
  NotificationChannelName,
  RoutedMessageIds,
  RoutedNotification,
} from "./INotificationChannel";

/**
 * API publique de `NotificationService` (injectable, nom `notification`) :
 * joindre un utilisateur par un canal, ou par plusieurs d'un coup.
 */
export interface INotificationService {
  /**
   * Inscrit un canal. À faire avant `onReady` : la reprise des messages rangés
   * ne relit que les canaux inscrits.
   *
   * @throws NotificationError `NOTIFICATION_CHANNEL_TAKEN` si le nom est pris.
   */
  registerChannel<K extends NotificationChannelName>(
    channel: INotificationChannel<INotificationChannelRegistry[K]> & {
      readonly name: K;
    },
  ): void;

  /**
   * Envoi DIRECT : un canal, un message. Rien n'est attendu au-delà du dépôt —
   * le rangement en base quand l'application en a une.
   *
   * @returns l'identifiant stable du message, le même à chaque essai et dans
   *   chaque ligne de journal.
   * @throws NotificationError avant tout dépôt : canal inconnu, délai invalide,
   *   transaction sans `afterCommit`, notifications non démarrées.
   */
  send<K extends NotificationChannelName>(
    channel: K,
    message: INotificationChannelRegistry[K],
    options?: ISendOptions,
  ): Promise<string>;

  /**
   * Notification ROUTÉE : un message par canal, chacun déposé par l'envoi
   * direct — même file, mêmes réessais, mêmes options (délai, transaction).
   *
   * @returns l'identifiant du message déposé sur chaque canal.
   */
  notify(
    notification: RoutedNotification,
    options?: ISendOptions,
  ): Promise<RoutedMessageIds>;

  /** Instantané : mode (base ou mémoire), canaux, compteurs. */
  status(): {
    readonly enabled: boolean;
    readonly durable: boolean;
    readonly channels: readonly string[];
    readonly sentTotal: number;
    readonly failedTotal: number;
    readonly droppedTotal: number;
    readonly pending: number;
    readonly inFlight: number;
  };
}
