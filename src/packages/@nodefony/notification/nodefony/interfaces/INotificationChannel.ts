import type { DeliveryOutcome } from "nodefony";
import type { IMailMessage } from "./IMailMessage";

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
   * @throws NotificationError nommant le champ fautif.
   */
  validate?(message: TMessage): void;
  /**
   * Rend la forme RANGÉE du message, appelée une fois au dépôt, après
   * `validate` et avant la file comme la base : ce qui ne traverse pas JSON
   * (des octets) s'y encode une seule fois, si bien que le premier essai, servi
   * par la file en mémoire, et le réessai relu en base reçoivent la même chose
   * (ADR-0031 N13-D3). Synchrone, sans effet de bord. Facultatif : absent, le
   * message attend tel quel.
   */
  prepare?(message: TMessage): TStored;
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
// apporte un canal y ajoute son entrée. `mail` est livré par ce module.
export interface INotificationChannelRegistry {
  mail: IMailMessage;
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
}
