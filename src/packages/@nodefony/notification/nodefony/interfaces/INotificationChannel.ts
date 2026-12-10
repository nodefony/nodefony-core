import type { DeliveryOutcome, DeliverySettlement } from "nodefony";
import type { IMailMessage } from "./IMailMessage";
import type { IInAppMessage } from "./IInAppMessage";
import type { IChatMessage } from "./IChatMessage";
import type { IWebPushMessage } from "./IWebPushMessage";
import type { ISmsMessage } from "./ISmsMessage";
import type { IMobilePushMessage } from "./IMobilePushMessage";

/**
 * Ce qu'un canal reçoit avec le message, à chaque essai : de quoi dédoublonner
 * chez le fournisseur et décider d'un dernier recours.
 */
export interface IChannelDelivery {
  /** Identifiant stable du message — le même à chaque essai (ADR-0031 N4). */
  readonly messageId: string;
  /** Numéro de l'essai : 0 pour le premier. */
  readonly attempt: number;
  /** Vrai si un verdict `retry` ne sera plus réessayé. */
  readonly lastAttempt: boolean;
}

/**
 * Nature d'un envoi (#989 D1). `transactional` : le message que le destinataire
 * attend de son usage du service (mot de passe oublié, facture) — il part
 * toujours. `promotional` : la publicité, la lettre d'information — il exige un
 * destinataire unique et porte une désinscription en un clic. Noms de la loi
 * (CAN-SPAM, 15 U.S.C. 7702) et d'AWS SNS, valables pour tous les canaux.
 */
export type NotificationPurpose = "transactional" | "promotional";

/** Désinscription attachée à un message promotionnel, fabriquée au dépôt. */
export interface IUnsubscribeLink {
  /** Lien HTTPS à jeton chiffré (RFC 8058) : `POST` y désinscrit, `GET` y confirme. */
  readonly url: string;
  /** Début commun de tout lien de désinscription (`https://…/chemin/`). */
  readonly prefix: string;
  /** Sujet refusé si le destinataire clique. */
  readonly topic: string;
}

/**
 * Ce que le dépôt sait d'un message au-delà de son contenu, passé au canal qui
 * le vérifie (`validate`) puis le range (`prepare`).
 */
export interface IDepositContext {
  readonly purpose: NotificationPurpose;
  /** Présent pour un message promotionnel, `null` sinon. */
  readonly unsubscribe: IUnsubscribeLink | null;
}

/**
 * Un canal de notification : il sait remettre UN message par son protocole
 * (SMTP, Web Push, webhook entrant…) et rend un verdict. Les réessais, la file,
 * le rangement en base et les compteurs ne sont pas à lui : le module les porte
 * pour tous les canaux.
 *
 * @typeParam TMessage - le message que ce canal accepte.
 * @typeParam TStored - la forme sous laquelle il attend (file, boîte d'envoi)
 *   et que `deliver` reçoit : celle que rend `prepare`, sinon le message même.
 */
export interface INotificationChannel<TMessage, TStored = TMessage> {
  /** Nom du canal, clé du registre {@link INotificationChannelRegistry}. */
  readonly name: string;
  /**
   * Refuse un message malformé AU DÉPÔT, avant tout rangement : la faute
   * remonte à l'appelant au lieu de devenir un échec en arrière-plan. Facultatif.
   *
   * @param context - nature du message, et sa désinscription s'il est promotionnel.
   * @throws NotificationError nommant le champ fautif.
   */
  validate?(message: TMessage, context: IDepositContext): void;
  /**
   * Destinataire UNIQUE d'un message promotionnel, sous la forme qui sert de
   * clé de désinscription (adresse en minuscules, numéro E.164…) : le lien
   * désigne une personne, pas une liste (RFC 8058 §3.1). Appelé avant
   * `validate`, sur un message encore non vérifié. Absent : le canal ne porte
   * pas de message promotionnel, refusé au dépôt. Un canal qui le fournit doit
   * aussi fournir `prepare`, seul moyen de ranger la désinscription.
   *
   * @throws NotificationError si le message a plusieurs destinataires.
   */
  recipientOf?(message: unknown): string;
  /**
   * Rend la forme RANGÉE du message, appelée une fois au dépôt, après
   * `validate` et avant la file comme la base : ce qui ne traverse pas JSON
   * (des octets) s'y encode une seule fois, si bien que le premier essai, servi
   * par la file en mémoire, et le réessai relu en base reçoivent la même chose
   * (ADR-0031 N13-D3). La désinscription d'un message promotionnel s'y range
   * aussi. Synchrone, sans effet de bord. Facultatif : absent, le message
   * attend tel quel.
   */
  prepare?(message: TMessage, context: IDepositContext): TStored;
  /**
   * Remet le message. Une exception — levée ou rejetée — compte comme un échec
   * définitif et part dans le journal, avec l'identifiant du message.
   *
   * @param message - la forme rangée ; relue de la base, elle peut venir d'une
   *   autre version : le canal la revérifie.
   * @returns `sent`, `retry` (passager), `failed` (définitif) ou `cancelled`.
   */
  deliver(
    message: TStored,
    delivery: IChannelDelivery,
  ): Promise<DeliveryOutcome>;
}

/**
 * Registre des canaux, augmenté par qui en apporte un — chaque entrée associe
 * le NOM du canal au type de son message, si bien que `send("mail", …)` refuse
 * à la compilation un message qui n'est pas un courriel :
 *
 * ```ts
 * declare module "@nodefony/notification" {
 *   interface INotificationChannelRegistry {
 *     mail: IMailMessage;
 *   }
 * }
 * ```
 */
// L'interface EST le point d'extension (declaration merging) : un module qui
// apporte un canal y ajoute son entrée. `mail`, `inApp`, `chat` et `webPush`
// sont livrés par ce module ; `sms` et `mobilePush` sont DÉCLARÉS par lui (le
// type du message est commun), leur fournisseur vit dans un autre paquet.
export interface INotificationChannelRegistry {
  mail: IMailMessage;
  inApp: IInAppMessage;
  chat: IChatMessage;
  webPush: IWebPushMessage;
  sms: ISmsMessage;
  mobilePush: IMobilePushMessage;
}

/** Nom d'un canal déclaré au registre. */
export type NotificationChannelName = Extract<
  keyof INotificationChannelRegistry,
  string
>;

/**
 * Notification ROUTÉE : un message par canal visé, décrite une fois. Chaque
 * canal présent reçoit le sien par l'envoi direct (ADR-0031 N2).
 */
export type RoutedNotification = {
  readonly [K in NotificationChannelName]?: INotificationChannelRegistry[K];
};

/** Identifiant de chaque message déposé par une notification routée. */
export type RoutedMessageIds = {
  [K in NotificationChannelName]?: string;
};

/**
 * Transaction de l'appelant, vue par ce module : il n'en lit que
 * `afterCommit`. Une `ITransaction` de `@nodefony/orm-core` s'y range telle
 * quelle — le module ne dépend pas d'orm-core pour autant.
 */
export interface INotificationTransaction {
  /** Rappel exécuté une fois la transaction VALIDÉE, jamais après une annulation. */
  afterCommit?(callback: () => void): void;
}

/** Ce qu'un appelant peut demander en déposant un message. */
export interface ISendOptions {
  /**
   * Transaction de l'écriture qui déclenche l'envoi : avec une base, le message
   * y est rangé ; dans tous les cas, il ne part qu'après validation, et une
   * annulation n'envoie rien (ADR-0031 N3).
   */
  readonly transaction?: INotificationTransaction;
  /** Attendre ce délai avant le premier essai (millisecondes finies, ≥ 0). */
  readonly delayMs?: number;
  /**
   * Nature du message (#989 D1) ; défaut `transactional`. Un message
   * `promotional` n'a qu'un destinataire et part avec une désinscription en
   * un clic — refusé, en nommant la cause, si l'application ne peut pas en
   * fabriquer (clé ou adresse publique HTTPS absente).
   */
  readonly purpose?: NotificationPurpose;
  /**
   * Sujet de la désinscription d'un message promotionnel (#989 D2) : le
   * destinataire refuse CE sujet, pas tous. Défaut `default`. Refusé sur un
   * message transactionnel, qu'on ne refuse pas.
   */
  readonly topic?: string;
}

/**
 * Ce qu'un appelant peut demander à un envoi dont il ATTEND l'issue
 * ({@link INotificationService.sendAndWait}) : les options d'un dépôt, plus
 * la durée de l'attente.
 */
export interface IWaitOptions extends ISendOptions {
  /**
   * Attente maximale de l'issue finale, en millisecondes (nombre fini > 0) ;
   * défaut 30 000. Échue, l'issue vaut `pending` : le message continue sa
   * route, l'appelant cesse seulement de l'attendre.
   */
  readonly timeoutMs?: number;
}

/**
 * Issue d'un envoi attendu : l'issue FINALE de la file (`sent`, `failed`,
 * `cancelled`, `dropped`), ou `pending` — encore en route quand l'attente a
 * pris fin (délai échu, notifications arrêtées).
 */
export type WaitOutcome = DeliverySettlement | "pending";

/** Ce que rend {@link INotificationService.sendAndWait}. */
export interface IWaitedMessage {
  /** Identifiant stable du message, le même que rendrait `send`. */
  readonly messageId: string;
  /** Issue constatée au moment où l'attente a pris fin. */
  readonly outcome: WaitOutcome;
}
