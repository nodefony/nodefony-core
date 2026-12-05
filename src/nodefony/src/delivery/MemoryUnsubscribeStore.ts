import {
  type IUnsubscribeRecord,
  type IUnsubscribeStore,
  UNSUBSCRIBE_ALL_TOPICS,
} from "./IUnsubscribeStore";

/**
 * Registre des désinscriptions en MÉMOIRE : l'implémentation de référence du
 * contrat {@link IUnsubscribeStore}, contre laquelle le banc partagé est
 * d'abord éprouvé.
 *
 * Il ne survit pas à l'arrêt du process : il sert aux tests, JAMAIS à une
 * application — un refus effacé au redémarrage, c'est écrire de nouveau à qui
 * l'a refusé (ADR-0031 N8). C'est pourquoi il n'est pas enregistré au
 * registre des rangements.
 */
export class MemoryUnsubscribeStore implements IUnsubscribeStore {
  /**
   * Canal → destinataire → sujet → refus : `has` trouve la table des sujets
   * d'un destinataire, puis y lit le sujet et `*` — sans rien allouer.
   */
  readonly #byChannel = new Map<
    string,
    Map<string, Map<string, IUnsubscribeRecord>>
  >();

  add(record: IUnsubscribeRecord): Promise<boolean> {
    let recipients = this.#byChannel.get(record.channel);
    if (recipients === undefined) {
      recipients = new Map();
      this.#byChannel.set(record.channel, recipients);
    }
    let topics = recipients.get(record.recipient);
    if (topics === undefined) {
      topics = new Map();
      recipients.set(record.recipient, topics);
    } else if (topics.has(record.topic)) {
      return Promise.resolve(false);
    }
    // Copie à forme fixe : l'appelant peut réutiliser son objet.
    topics.set(record.topic, {
      channel: record.channel,
      recipient: record.recipient,
      topic: record.topic,
      source: record.source,
      messageId: record.messageId,
      createdAt: record.createdAt,
    });
    return Promise.resolve(true);
  }

  has(channel: string, recipient: string, topic: string): Promise<boolean> {
    const topics = this.#byChannel.get(channel)?.get(recipient);
    return Promise.resolve(
      topics !== undefined &&
        (topics.has(topic) || topics.has(UNSUBSCRIBE_ALL_TOPICS)),
    );
  }

  get(
    channel: string,
    recipient: string,
    topic: string,
  ): Promise<IUnsubscribeRecord | null> {
    return Promise.resolve(
      this.#byChannel.get(channel)?.get(recipient)?.get(topic) ?? null,
    );
  }

  remove(channel: string, recipient: string, topic: string): Promise<boolean> {
    const recipients = this.#byChannel.get(channel);
    const topics = recipients?.get(recipient);
    if (
      recipients === undefined ||
      topics === undefined ||
      !topics.delete(topic)
    ) {
      return Promise.resolve(false);
    }
    if (topics.size === 0) recipients.delete(recipient);
    if (recipients.size === 0) this.#byChannel.delete(channel);
    return Promise.resolve(true);
  }

  count(): Promise<number> {
    let total = 0;
    for (const recipients of this.#byChannel.values()) {
      for (const topics of recipients.values()) total += topics.size;
    }
    return Promise.resolve(total);
  }
}
