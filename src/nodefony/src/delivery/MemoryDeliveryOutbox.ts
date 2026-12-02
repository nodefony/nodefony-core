import type { IDeliveryOutbox, IOutboxRecord } from "./IDeliveryOutbox";

/** Ligne mutable de la boîte mémoire — forme fixe, mise à jour en place. */
class OutboxRow {
  constructor(
    readonly messageId: string,
    readonly queue: string,
    readonly formatVersion: number,
    public attempt: number,
    public dueAt: number,
    readonly createdAt: number,
    /** Corps gardé SÉRIALISÉ : la relecture rend ce qu'une base rendrait. */
    readonly bodyJson: string,
    public claimedBy: string | null,
    public leaseUntil: number,
  ) {}

  toRecord(): IOutboxRecord {
    const body: unknown = JSON.parse(this.bodyJson);
    return {
      messageId: this.messageId,
      queue: this.queue,
      formatVersion: this.formatVersion,
      attempt: this.attempt,
      dueAt: this.dueAt,
      createdAt: this.createdAt,
      body,
      claimedBy: this.claimedBy,
      leaseUntil: this.leaseUntil,
    };
  }
}

/** Ordre de reprise : échéance, puis identifiant (stable à échéance égale). */
function byDueAt(a: OutboxRow, b: OutboxRow): number {
  if (a.dueAt !== b.dueAt) return a.dueAt - b.dueAt;
  return a.messageId < b.messageId ? -1 : a.messageId > b.messageId ? 1 : 0;
}

/**
 * Boîte d'envoi en MÉMOIRE : l'implémentation de référence du contrat
 * {@link IDeliveryOutbox}, contre laquelle le banc partagé est d'abord éprouvé.
 *
 * Elle ne survit pas à l'arrêt du process et ne se partage pas entre instances :
 * elle sert aux tests et à une application sans base, jamais de garantie N3.
 * Le corps est gardé sérialisé en JSON, comme une base le ferait — un objet
 * modifié après le dépôt ne change pas ce qui est rangé.
 */
export class MemoryDeliveryOutbox implements IDeliveryOutbox {
  readonly #rows = new Map<string, OutboxRow>();

  insert(record: IOutboxRecord): Promise<void> {
    if (this.#rows.has(record.messageId)) {
      return Promise.reject(
        new Error(
          `delivery outbox: message "${record.messageId}" already stored`,
        ),
      );
    }
    this.#rows.set(
      record.messageId,
      new OutboxRow(
        record.messageId,
        record.queue,
        record.formatVersion,
        record.attempt,
        record.dueAt,
        record.createdAt,
        JSON.stringify(record.body),
        record.claimedBy,
        record.leaseUntil,
      ),
    );
    return Promise.resolve();
  }

  reschedule(
    messageId: string,
    owner: string,
    attempt: number,
    dueAt: number,
  ): Promise<boolean> {
    const row = this.#rows.get(messageId);
    if (row === undefined || row.claimedBy !== owner) {
      return Promise.resolve(false);
    }
    row.attempt = attempt;
    row.dueAt = dueAt;
    return Promise.resolve(true);
  }

  remove(messageId: string): Promise<boolean> {
    return Promise.resolve(this.#rows.delete(messageId));
  }

  renew(queue: string, owner: string, leaseUntil: number): Promise<number> {
    let renewed = 0;
    for (const row of this.#rows.values()) {
      if (row.queue === queue && row.claimedBy === owner) {
        row.leaseUntil = leaseUntil;
        renewed++;
      }
    }
    return Promise.resolve(renewed);
  }

  claimExpired(
    queue: string,
    owner: string,
    now: number,
    leaseUntil: number,
    limit: number,
  ): Promise<IOutboxRecord[]> {
    const expired: OutboxRow[] = [];
    for (const row of this.#rows.values()) {
      if (row.queue === queue && row.leaseUntil <= now) expired.push(row);
    }
    expired.sort(byDueAt);
    const max = Math.max(0, Math.trunc(limit));
    const claimed: IOutboxRecord[] = [];
    for (const row of expired) {
      if (claimed.length >= max) break;
      row.claimedBy = owner;
      row.leaseUntil = leaseUntil;
      claimed.push(row.toRecord());
    }
    return Promise.resolve(claimed);
  }

  release(queue: string, owner: string): Promise<number> {
    let released = 0;
    for (const row of this.#rows.values()) {
      if (row.queue === queue && row.claimedBy === owner) {
        row.leaseUntil = 0;
        released++;
      }
    }
    return Promise.resolve(released);
  }

  releaseOne(messageId: string, owner: string): Promise<boolean> {
    const row = this.#rows.get(messageId);
    if (row === undefined || row.claimedBy !== owner) {
      return Promise.resolve(false);
    }
    row.claimedBy = null;
    row.leaseUntil = 0;
    return Promise.resolve(true);
  }

  count(queue: string): Promise<number> {
    let total = 0;
    for (const row of this.#rows.values()) if (row.queue === queue) total++;
    return Promise.resolve(total);
  }
}
