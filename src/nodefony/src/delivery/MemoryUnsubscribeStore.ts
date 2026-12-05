import type {
  IUnsubscribeRecord,
  IUnsubscribeStore,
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
  /** Sujet → destinataire → date du refus : la recherche n'alloue rien. */
  readonly #byTopic = new Map<string, Map<string, number>>();

  add(record: IUnsubscribeRecord): Promise<boolean> {
    let recipients = this.#byTopic.get(record.topic);
    if (recipients === undefined) {
      recipients = new Map();
      this.#byTopic.set(record.topic, recipients);
    } else if (recipients.has(record.recipient)) {
      return Promise.resolve(false);
    }
    recipients.set(record.recipient, record.createdAt);
    return Promise.resolve(true);
  }

  has(recipient: string, topic: string): Promise<boolean> {
    return Promise.resolve(this.#byTopic.get(topic)?.has(recipient) === true);
  }

  remove(recipient: string, topic: string): Promise<boolean> {
    const recipients = this.#byTopic.get(topic);
    if (recipients === undefined || !recipients.delete(recipient)) {
      return Promise.resolve(false);
    }
    if (recipients.size === 0) this.#byTopic.delete(topic);
    return Promise.resolve(true);
  }

  count(): Promise<number> {
    let total = 0;
    for (const recipients of this.#byTopic.values()) total += recipients.size;
    return Promise.resolve(total);
  }
}
