import type {
  IDeliveryOutbox,
  IDeliveryRecord,
  IDeliveryStore,
} from "nodefony";

/**
 * Rangement de la file d'envoi dans la boîte d'envoi durable : traduit les
 * crochets SYNCHRONES de {@link IDeliveryStore} (`put` à chaque réessai, `remove`
 * au règlement) en écritures asynchrones, faites une à une dans l'ordre reçu —
 * un `remove` ne double jamais le `put` qui le précède.
 *
 * Une replanification refusée dit que le bail a été repris par une autre
 * instance (la nôtre ne l'a pas prolongé à temps) : le message est alors marqué
 * PERDU, et son prochain essai s'annule ici au lieu de doubler celui de
 * l'instance qui le tient désormais. Son règlement ne retire pas la ligne :
 * elle n'est plus à nous.
 *
 * Une écriture qui échoue est rapportée, jamais propagée : la file n'attend
 * personne.
 */
export class OutboxWriter implements IDeliveryStore<unknown, string> {
  readonly #outbox: IDeliveryOutbox<unknown>;
  readonly #owner: string;
  readonly #onError: (error: unknown, messageId: string) => void;
  #tail: Promise<void> = Promise.resolve();
  /** Messages dont le bail a été repris (alloué au premier). */
  #lost: Set<string> | null = null;

  /**
   * @param outbox - la boîte d'envoi durable.
   * @param owner - identifiant de l'instance, détentrice des baux.
   * @param onError - reçoit toute écriture en échec, avec son message.
   */
  constructor(
    outbox: IDeliveryOutbox<unknown>,
    owner: string,
    onError: (error: unknown, messageId: string) => void,
  ) {
    this.#outbox = outbox;
    this.#owner = owner;
    this.#onError = onError;
  }

  /** Replanifie un réessai, sous notre bail. */
  put(record: IDeliveryRecord<unknown, string>): void {
    const { messageId, attempt, dueAt } = record;
    this.#chain(messageId, async () => {
      const held = await this.#outbox.reschedule(
        messageId,
        this.#owner,
        attempt,
        dueAt,
      );
      if (!held) (this.#lost ??= new Set()).add(messageId);
    });
  }

  /** Retire un message réglé — sauf s'il n'est plus à nous. */
  remove(messageId: string): void {
    if (this.#lost?.delete(messageId) === true) return;
    this.#chain(messageId, async () => {
      await this.#outbox.remove(messageId);
    });
  }

  /** Rend le bail d'un message rangé que la file n'a pas pu prendre. */
  releaseOne(messageId: string): void {
    this.#chain(messageId, async () => {
      await this.#outbox.releaseOne(messageId, this.#owner);
    });
  }

  /** Vrai si le bail de ce message a été repris par une autre instance. */
  isLost(messageId: string): boolean {
    return this.#lost?.has(messageId) === true;
  }

  /** Se résout quand toutes les écritures déjà demandées sont faites. */
  flush(): Promise<void> {
    return this.#tail;
  }

  #chain(messageId: string, op: () => Promise<void>): void {
    this.#tail = this.#tail.then(op).catch((error: unknown) => {
      this.#onError(error, messageId);
    });
  }
}
