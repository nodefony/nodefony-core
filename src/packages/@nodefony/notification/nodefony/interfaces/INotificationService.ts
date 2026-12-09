import type { INotificationUnsubscribes } from "./INotificationUnsubscribes";
import type { IWebPushExpiry } from "./IWebPushMessage";
import type {
  IComposedMessage,
  IComposeOptions,
  ISendTemplateOptions,
  TemplateMessage,
} from "./IComposedMessage";
import type {
  INotificationChannel,
  INotificationChannelRegistry,
  ISendOptions,
  IWaitedMessage,
  IWaitOptions,
  NotificationChannelName,
  RoutedMessageIds,
  RoutedNotification,
} from "./INotificationChannel";
import type {
  AttachmentSourceName,
  IAttachmentSource,
} from "./IAttachmentSource";

/**
 * API publique de `NotificationService` (injectable, nom `notification`) :
 * joindre un utilisateur par un canal, ou par plusieurs d'un coup.
 */
export interface INotificationService {
  /**
   * Inscrit un canal. À faire avant `onReady` : la reprise des messages rangés
   * ne relit que les canaux inscrits.
   *
   * @throws NotificationError `NOTIFICATION_CHANNEL_TAKEN` si le nom est pris,
   *   `NOTIFICATION_INVALID_CHANNEL` s'il sort de 1 à 32 caractères parmi
   *   lettres, chiffres, « . _ : - » (il entre dans la clé des désinscriptions).
   */
  registerChannel<K extends NotificationChannelName>(
    channel: INotificationChannel<INotificationChannelRegistry[K], unknown> & {
      readonly name: K;
    },
  ): void;

  /**
   * Inscrit un lecteur de pièces jointes : les pièces `{ source: nom, key }`
   * d'un courriel se relisent par lui, au moment de l'envoi (ADR-0031 N13-D1).
   * Le nom se déclare au registre `IAttachmentSourceRegistry` ; `disk`
   * est inscrit par le module quand `notification.mail.attachments.root` est
   * posé. À faire au démarrage, avant le premier envoi.
   *
   * @throws NotificationError `NOTIFICATION_ATTACHMENT_SOURCE_TAKEN` si le nom
   *   est pris.
   */
  registerAttachmentSource(
    source: IAttachmentSource & { readonly name: AttachmentSourceName },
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
   * Envoi direct dont on ATTEND l'issue — pour un script, une commande, un
   * test : le même dépôt que {@link INotificationService.send} (même file,
   * mêmes gardes, mêmes réessais), puis l'attente de son issue finale.
   *
   * L'attente ne change rien au message : échue, il continue sa route (rangé
   * en base, une instance de l'application le remettra) et l'issue vaut
   * `pending`. Une application qui sert du trafic n'en a pas besoin — elle
   * dépose et passe à la suite.
   *
   * @example
   * ```ts
   * const { messageId, outcome } = await notifications.sendAndWait("mail", {
   *   to: "ada@example.org",
   *   subject: "Essai de configuration",
   *   text: "Le fournisseur répond.",
   * }, { timeoutMs: 10_000 });
   * ```
   * @returns l'identifiant du message et l'issue constatée.
   * @throws NotificationError avant tout dépôt, comme `send` ;
   *   `NOTIFICATION_INVALID_TIMEOUT` si `timeoutMs` n'est pas un nombre fini > 0.
   */
  sendAndWait<K extends NotificationChannelName>(
    channel: K,
    message: INotificationChannelRegistry[K],
    options?: IWaitOptions,
  ): Promise<IWaitedMessage>;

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

  /**
   * Compose un message depuis un gabarit, dans la langue du DESTINATAIRE
   * (ADR-0031 N11). `"welcome"` est un gabarit de l'application
   * (`nodefony/notifications/welcome/`) ; `"security:password-reset"` un
   * gabarit du module `security`, que l'application remplace langue par langue
   * en posant `nodefony/notifications/security/password-reset/<langue>.*.eta`.
   *
   * @returns sujet, texte et HTML rendus — à répandre dans le message du canal.
   * @throws NotificationError `NOTIFICATION_TEMPLATE_NOT_FOUND` (aucune version
   *   ni dans la langue demandée ni dans celle de l'application),
   *   `NOTIFICATION_TEMPLATE_INVALID` (fichier mal nommé, HTML sans texte, sujet
   *   sur plusieurs lignes, nom réservé dans `data`),
   *   `NOTIFICATION_PUBLIC_URL_MISSING` / `NOTIFICATION_LINK_INVALID` (lien).
   */
  compose(
    template: string,
    options?: IComposeOptions,
  ): Promise<IComposedMessage>;

  /**
   * Compose ET dépose, en une ligne : le gabarit fournit sujet, texte et HTML,
   * l'appelant le reste du message (destinataires…). Mêmes règles que
   * {@link INotificationService.compose} puis {@link INotificationService.send}.
   *
   * @example
   * ```ts
   * await notifications.sendTemplate("mail", "welcome", { to: user.email }, {
   *   locale: profile.locale,
   *   data: { name: user.name },
   * });
   * ```
   * @returns l'identifiant stable du message déposé.
   */
  sendTemplate<K extends NotificationChannelName>(
    channel: K,
    template: string,
    message: TemplateMessage<K>,
    options?: ISendTemplateOptions,
  ): Promise<string>;

  /**
   * Lien de désinscription en un clic d'une adresse pour un sujet (RFC 8058,
   * #989 D9) — à placer VISIBLE dans le corps d'un courriel promotionnel
   * envoyé sans gabarit (`sendTemplate` l'offre déjà au gabarit, sous
   * `unsubscribeUrl`). Le jeton est chiffré : l'adresse n'apparaît pas dans le
   * lien, et il ne se forge pas.
   *
   * @example
   * ```ts
   * const link = notifications.unsubscribeUrl(user.email, "newsletter");
   * await notifications.send("mail", {
   *   to: user.email,
   *   subject: "Les nouveautés de décembre",
   *   text: `…\n\nNe plus recevoir cette lettre : ${link}`,
   * }, { purpose: "promotional", topic: "newsletter" });
   * ```
   * @param address - `ada@example.org` ou `Ada <ada@example.org>`.
   * @param topic - sujet refusé ; défaut `default`.
   * @throws NotificationError `NOTIFICATION_UNSUBSCRIBE_UNAVAILABLE` (clé ou
   *   adresse publique HTTPS absente), `NOTIFICATION_PROMOTIONAL_RECIPIENT`
   *   (pas UNE adresse), `NOTIFICATION_INVALID_TOPIC`.
   */
  unsubscribeUrl(address: string, topic?: string): string;

  /**
   * Les refus de messages promotionnels du canal courriel : en enregistrer un
   * venu d'ailleurs, constater un nouveau consentement, ou demander si un
   * destinataire refuse un sujet.
   */
  readonly unsubscribes: INotificationUnsubscribes;

  /**
   * Clé publique VAPID de l'application (base64url), à passer au navigateur
   * qui s'abonne : `pushManager.subscribe({ userVisibleOnly: true,
   * applicationServerKey })`. `null` tant que le canal `webPush` n'est pas
   * inscrit (clé absente ou illisible, `@nodefony/security` absent).
   */
  readonly webPushPublicKey: string | null;

  /**
   * Écoute les abonnements Web Push que leur service de poussée déclare
   * expirés (404, 410) : l'application les retire de ses abonnements. Appelé
   * dans le processus qui a tenté la remise — chaque instance s'y inscrit au
   * démarrage. Une erreur de l'écouteur est journalisée, jamais propagée.
   *
   * @returns de quoi retirer l'écouteur.
   */
  onWebPushExpired(
    listener: (expiry: IWebPushExpiry) => void | Promise<void>,
  ): () => void;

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
