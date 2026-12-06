import { UNSUBSCRIBE_ALL_TOPICS } from "nodefony";
import type { INotificationUnsubscribes } from "../../interfaces/INotificationUnsubscribes";
import { MAIL_CHANNEL } from "../channels/MailChannel";
import { NotificationError } from "../errors/NotificationError";
import type { Notifier } from "../Notifier";
import {
  DEFAULT_UNSUBSCRIBE_TOPIC,
  assertTopic,
  normalizeMailAddress,
} from "./UnsubscribeLinks";

/**
 * Les refus du canal courriel, ouverts à l'application (`notifications.unsubscribes`).
 * L'adresse est normalisée comme au dépôt d'un message promotionnel
 * (`normalizeMailAddress`) : un refus posé ici est celui que l'envoi consulte.
 */
export class NotificationUnsubscribes implements INotificationUnsubscribes {
  readonly #notifier: Notifier;

  constructor(notifier: Notifier) {
    this.#notifier = notifier;
  }

  /** {@inheritDoc INotificationUnsubscribes.add} */
  async add(
    address: string,
    topic: string = DEFAULT_UNSUBSCRIBE_TOPIC,
  ): Promise<boolean> {
    return this.#notifier.addUnsubscribe(
      MAIL_CHANNEL,
      readRecipient(address),
      readTopic(topic),
      "api",
      null,
    );
  }

  /** {@inheritDoc INotificationUnsubscribes.remove} */
  async remove(
    address: string,
    topic: string = DEFAULT_UNSUBSCRIBE_TOPIC,
  ): Promise<boolean> {
    return this.#notifier.removeUnsubscribe(
      MAIL_CHANNEL,
      readRecipient(address),
      readTopic(topic),
    );
  }

  /** {@inheritDoc INotificationUnsubscribes.has} */
  async has(
    address: string,
    topic: string = DEFAULT_UNSUBSCRIBE_TOPIC,
  ): Promise<boolean> {
    return this.#notifier.isUnsubscribed(
      MAIL_CHANNEL,
      readRecipient(address),
      readTopic(topic),
    );
  }
}

/** UNE adresse, sous la forme qui sert de clé ; sinon un refus nommé. */
function readRecipient(address: string): string {
  const recipient = normalizeMailAddress(address);
  if (recipient === null) {
    throw new NotificationError(
      "unsubscribes : UNE adresse attendue (adresse@domaine ou Nom <adresse@domaine>)",
      "NOTIFICATION_PROMOTIONAL_RECIPIENT",
      { field: "address" },
    );
  }
  return recipient;
}

/** Un sujet de l'alphabet des sujets, ou `*` (tous les sujets du canal). */
function readTopic(topic: string): string {
  if (topic !== UNSUBSCRIBE_ALL_TOPICS) assertTopic(topic);
  return topic;
}
