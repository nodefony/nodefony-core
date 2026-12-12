import type { IDeliveryOutbox, IOutboxRecord } from "nodefony";
import type { IRepository } from "../interfaces/IRepository";
import type { ITransaction } from "../interfaces/ITransaction";

/**
 * Nom logique de l'entité de la boîte d'envoi — le même pour Drizzle et Mongoose,
 * qui en déclarent chacun la table ou la collection.
 */
export const DELIVERY_OUTBOX_ENTITY = "delivery_outbox";

/** Ligne de la boîte d'envoi telle que l'ORM la range et la rend. */
export interface IDeliveryOutboxRow {
  messageId: string;
  queue: string;
  formatVersion: number;
  attempt: number;
  dueAt: number;
  createdAt: number;
  body: unknown;
  claimedBy: string | null;
  leaseUntil: number;
}

/**
 * Boîte d'envoi durable écrite UNE fois sur le contrat {@link IRepository} : la
 * même implémentation sert Drizzle (sqlite, postgres, mysql/mariadb) et Mongoose,
 * qui ne fournissent que leur entité `delivery_outbox`. Deux copies d'une reprise
 * par compare-and-set divergeraient en silence ; une seule se prouve une fois,
 * sur tous les moteurs, par le banc partagé du cœur.
 *
 * La reprise gagne chaque ligne par un `UPDATE … WHERE messageId = ? AND
 * leaseUntil = <valeur lue>` : la valeur du bail ne revient jamais en arrière
 * (un bail neuf vaut toujours plus que l'instant de lecture), donc deux
 * instances qui ont lu la même ligne ne la gagnent pas toutes les deux. Une
 * requête par ligne reprise, au rythme lent du balayage (D4), encadrée par
 * deux lectures : les candidats sur leurs seules clés, puis les corps des
 * seules lignes gagnées.
 */
export class RepositoryDeliveryOutbox implements IDeliveryOutbox<ITransaction> {
  readonly #repo: IRepository<IDeliveryOutboxRow>;

  /** @param repo - repository de l'entité {@link DELIVERY_OUTBOX_ENTITY}. */
  readonly #connector: string | undefined;
  readonly #location: string | undefined;

  /**
   * @param repo - dépôt de l'entité `delivery_outbox`, sur le connecteur visé.
   * @param where - connecteur ORM porteur et emplacement physique (fichier
   *   SQLite), publiés au registre des stores (Studio, `inspect stores`).
   */
  constructor(
    repo: IRepository<IDeliveryOutboxRow>,
    where?: { readonly connector?: string; readonly location?: string },
  ) {
    this.#repo = repo;
    this.#connector = where?.connector;
    this.#location = where?.location;
  }

  /** Connecteur ORM porteur — lu par `readStoreConnector`. */
  get connector(): string | undefined {
    return this.#connector;
  }

  /** Emplacement physique de la base, ou `undefined` (réseau, mémoire). */
  get location(): string | undefined {
    return this.#location;
  }

  /** {@inheritDoc IDeliveryOutbox.insert} */
  async insert(
    record: IOutboxRecord,
    transaction?: ITransaction,
  ): Promise<void> {
    const repo =
      transaction === undefined
        ? this.#repo
        : this.#repo.withTransaction(transaction);
    await repo.create({
      messageId: record.messageId,
      queue: record.queue,
      formatVersion: record.formatVersion,
      attempt: record.attempt,
      dueAt: record.dueAt,
      createdAt: record.createdAt,
      body: record.body ?? null,
      claimedBy: record.claimedBy,
      leaseUntil: record.leaseUntil,
    });
  }

  /** {@inheritDoc IDeliveryOutbox.reschedule} */
  async reschedule(
    messageId: string,
    owner: string,
    attempt: number,
    dueAt: number,
  ): Promise<boolean> {
    const changed = await this.#repo.updateMany(
      { messageId, claimedBy: owner },
      { attempt, dueAt },
    );
    return changed > 0;
  }

  /** {@inheritDoc IDeliveryOutbox.remove} */
  async remove(messageId: string): Promise<boolean> {
    return (await this.#repo.delete({ messageId })) > 0;
  }

  /** {@inheritDoc IDeliveryOutbox.renew} */
  renew(queue: string, owner: string, leaseUntil: number): Promise<number> {
    return this.#repo.updateMany({ queue, claimedBy: owner }, { leaseUntil });
  }

  /** {@inheritDoc IDeliveryOutbox.claimExpired} */
  async claimExpired(
    queue: string,
    owner: string,
    now: number,
    leaseUntil: number,
    limit: number,
  ): Promise<IOutboxRecord[]> {
    const max = Math.max(0, Math.trunc(limit));
    if (max === 0) return [];
    // 1. Les candidats, sur leurs CLÉS seules : le tri ne porte jamais les
    // corps. MySQL refuse un `ORDER BY` dont une ligne dépasse son tampon de
    // tri (`ER_OUT_OF_SORTMEMORY`, ~256 Kio par défaut) — un courriel avec
    // pièce jointe arrêtait toute la reprise de la file (#1249).
    const candidates = await this.#repo.find(
      { queue, leaseUntil: { $lte: now } },
      {
        select: ["messageId", "leaseUntil"],
        order: [
          ["dueAt", "ASC"],
          ["messageId", "ASC"],
        ],
        limit: max,
      },
    );
    // 2. Chaque ligne se gagne par compare-and-set sur son bail.
    const won: string[] = [];
    for (const row of candidates) {
      const changed = await this.#repo.updateMany(
        { messageId: row.messageId, leaseUntil: row.leaseUntil },
        { claimedBy: owner, leaseUntil },
      );
      if (changed === 1) won.push(row.messageId);
    }
    if (won.length === 0) return [];
    // 3. Les corps des SEULES lignes gagnées, sans tri : une instance qui perd
    // la course ne lit plus aucun corps. L'ordre d'échéance est celui de `won`.
    const rows = await this.#repo.find({
      messageId: { $in: won },
      claimedBy: owner,
      leaseUntil,
    });
    const byId = new Map<string, IDeliveryOutboxRow>();
    for (const row of rows) byId.set(row.messageId, row);
    const claimed: IOutboxRecord[] = [];
    for (const messageId of won) {
      const row = byId.get(messageId);
      if (row !== undefined) claimed.push(toRecord(row, owner, leaseUntil));
    }
    return claimed;
  }

  /** {@inheritDoc IDeliveryOutbox.release} */
  release(queue: string, owner: string): Promise<number> {
    return this.#repo.updateMany(
      { queue, claimedBy: owner },
      { leaseUntil: 0 },
    );
  }

  /** {@inheritDoc IDeliveryOutbox.releaseOne} */
  async releaseOne(messageId: string, owner: string): Promise<boolean> {
    const released = await this.#repo.updateMany(
      { messageId, claimedBy: owner },
      { claimedBy: null, leaseUntil: 0 },
    );
    return released > 0;
  }

  /** {@inheritDoc IDeliveryOutbox.count} */
  count(queue: string): Promise<number> {
    return this.#repo.count({ queue });
  }
}

/** Ligne rendue par l'ORM → enregistrement du contrat, bail gagné appliqué. */
function toRecord(
  row: IDeliveryOutboxRow,
  claimedBy: string,
  leaseUntil: number,
): IOutboxRecord {
  return {
    messageId: row.messageId,
    queue: row.queue,
    formatVersion: row.formatVersion,
    attempt: row.attempt,
    dueAt: row.dueAt,
    createdAt: row.createdAt,
    body: row.body,
    claimedBy,
    leaseUntil,
  };
}
