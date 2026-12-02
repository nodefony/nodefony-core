import type { DeliveryOutcome } from "nodefony";
import type {
  IChannelDelivery,
  INotificationChannel,
} from "../../interfaces/INotificationChannel";

/** Une remise reçue par un {@link MemoryChannel}. */
export interface IMemoryDelivery<TMessage> {
  readonly message: TMessage;
  readonly messageId: string;
  readonly attempt: number;
  readonly outcome: DeliveryOutcome;
}

/**
 * Faux canal EN MÉMOIRE, pour les tests d'une application (ADR-0031 N11) : il
 * garde chaque remise et rend le verdict qu'on lui dicte — `sent` par défaut,
 * ou celui de `respond`, pour éprouver réessais et échecs sans réseau.
 *
 * @example
 * ```ts
 * const mail = new MemoryChannel<IMailMessage>("mail");
 * notifications.registerChannel(mail);
 * await notifications.send("mail", { to: "a@example.org", subject: "Bienvenue" });
 * // … après l'envoi : mail.deliveries[0].messageId
 * ```
 *
 * @typeParam TMessage - le message que ce canal accepte.
 */
export class MemoryChannel<TMessage> implements INotificationChannel<TMessage> {
  readonly name: string;
  /** Remises reçues, dans l'ordre, réessais compris. */
  readonly deliveries: IMemoryDelivery<TMessage>[] = [];
  readonly #respond:
    ((message: TMessage, delivery: IChannelDelivery) => DeliveryOutcome) | null;

  /**
   * @param name - nom du canal.
   * @param respond - verdict de chaque essai ; absent = toujours `sent`.
   */
  constructor(
    name: string,
    respond?: (
      message: TMessage,
      delivery: IChannelDelivery,
    ) => DeliveryOutcome,
  ) {
    this.name = name;
    this.#respond = respond ?? null;
  }

  deliver(
    message: TMessage,
    delivery: IChannelDelivery,
  ): Promise<DeliveryOutcome> {
    const outcome =
      this.#respond === null ? "sent" : this.#respond(message, delivery);
    this.deliveries.push({
      message,
      messageId: delivery.messageId,
      attempt: delivery.attempt,
      outcome,
    });
    return Promise.resolve(outcome);
  }
}
