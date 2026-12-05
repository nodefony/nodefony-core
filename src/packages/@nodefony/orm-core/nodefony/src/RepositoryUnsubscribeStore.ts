import { createHash } from "node:crypto";
import {
  type IUnsubscribeRecord,
  type IUnsubscribeStore,
  UNSUBSCRIBE_ALL_TOPICS,
  UNSUBSCRIBE_SOURCES,
  type UnsubscribeSource,
} from "nodefony";
import type { IRepository } from "../interfaces/IRepository";

/**
 * Nom logique de l'entité du registre des désinscriptions — le même pour
 * Drizzle et Mongoose, qui en déclarent chacun la table ou la collection.
 */
export const UNSUBSCRIBE_ENTITY = "delivery_unsubscribe";

/** Longueur de la clé dérivée : une empreinte SHA-256 en hexadécimal. */
export const UNSUBSCRIBE_KEY_LENGTH = 64;

/** Ligne du registre des désinscriptions telle que l'ORM la range et la rend. */
export interface IUnsubscribeRow {
  /** Clé dérivée de `(channel, recipient, topic)` — voir {@link unsubscribeKey}. */
  key: string;
  channel: string;
  recipient: string;
  topic: string;
  source: string;
  messageId: string | null;
  createdAt: number;
}

/**
 * Clé d'un refus : l'empreinte SHA-256, en hexadécimal minuscule, du triplet
 * `(channel, recipient, topic)` sérialisé sans ambiguïté.
 *
 * Elle porte la comparaison EXACTE exigée par le contrat sur tous les moteurs :
 * MySQL et MariaDB comparent les chaînes sans tenir compte de la casse ni des
 * accents par défaut, quand SQLite, PostgreSQL et MongoDB comparent octet par
 * octet. Deux triplets distincts donnent deux empreintes distinctes, et une
 * empreinte hexadécimale ne dépend d'aucun interclassement — la règle tient en
 * un seul endroit, sans colonne propre à un moteur. Elle sert aussi de clé
 * primaire : l'unicité qui départage deux refus concurrents est celle que
 * chaque moteur garantit le mieux.
 *
 * @param channel - canal du refus.
 * @param recipient - destinataire normalisé par le canal.
 * @param topic - sujet, ou `*` pour tous.
 * @returns 64 caractères hexadécimaux.
 */
export function unsubscribeKey(
  channel: string,
  recipient: string,
  topic: string,
): string {
  // Un tableau JSON sépare les trois champs sans ambiguïté, quels que soient
  // les caractères qu'ils portent (le contrat ne restreint pas le destinataire).
  return createHash("sha256")
    .update(JSON.stringify([channel, recipient, topic]))
    .digest("hex");
}

/**
 * Registre des désinscriptions écrit UNE fois sur le contrat
 * {@link IRepository} : la même implémentation sert Drizzle (sqlite, postgres,
 * mysql/mariadb) et Mongoose, qui ne fournissent que leur entité
 * `delivery_unsubscribe`. Le banc de contrat du cœur la prouve sur chaque moteur.
 *
 * Chaque opération est une lecture ou une écriture par clé primaire
 * ({@link unsubscribeKey}) : `has` interroge au plus deux clés en une requête,
 * celle du sujet et celle de « tous les sujets ».
 */
export class RepositoryUnsubscribeStore implements IUnsubscribeStore {
  readonly #repo: IRepository<IUnsubscribeRow>;
  readonly #connector: string | undefined;
  readonly #location: string | undefined;

  /**
   * @param repo - dépôt de l'entité `delivery_unsubscribe`, sur le connecteur visé.
   * @param where - connecteur ORM porteur et emplacement physique (fichier
   *   SQLite), publiés au registre des stores (Studio, `inspect stores`).
   */
  constructor(
    repo: IRepository<IUnsubscribeRow>,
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

  /**
   * {@inheritDoc IUnsubscribeStore.add}
   *
   * Lecture puis insertion. Deux insertions concurrentes de la même clé se
   * heurtent à la clé primaire : la perdante échoue, et la relecture qui suit
   * constate que le refus existe — elle rend alors `false` plutôt que l'erreur.
   * Aucun code d'erreur de pilote n'est interprété : c'est l'état de la base,
   * relu, qui tranche, de la même façon sur tous les moteurs.
   */
  async add(record: IUnsubscribeRecord): Promise<boolean> {
    const key = unsubscribeKey(record.channel, record.recipient, record.topic);
    if (await this.#repo.exists({ key })) return false;
    try {
      await this.#repo.create({
        key,
        channel: record.channel,
        recipient: record.recipient,
        topic: record.topic,
        source: record.source,
        messageId: record.messageId,
        createdAt: record.createdAt,
      });
      return true;
    } catch (error) {
      if (await this.#repo.exists({ key })) return false;
      throw error;
    }
  }

  /** {@inheritDoc IUnsubscribeStore.has} */
  has(channel: string, recipient: string, topic: string): Promise<boolean> {
    const own = unsubscribeKey(channel, recipient, topic);
    if (topic === UNSUBSCRIBE_ALL_TOPICS) {
      return this.#repo.exists({ key: own });
    }
    const all = unsubscribeKey(channel, recipient, UNSUBSCRIBE_ALL_TOPICS);
    return this.#repo.exists({ key: { $in: [own, all] } });
  }

  /** {@inheritDoc IUnsubscribeStore.get} */
  async get(
    channel: string,
    recipient: string,
    topic: string,
  ): Promise<IUnsubscribeRecord | null> {
    const row = await this.#repo.findOne({
      key: unsubscribeKey(channel, recipient, topic),
    });
    return row === null ? null : toRecord(row);
  }

  /** {@inheritDoc IUnsubscribeStore.remove} */
  async remove(
    channel: string,
    recipient: string,
    topic: string,
  ): Promise<boolean> {
    const removed = await this.#repo.delete({
      key: unsubscribeKey(channel, recipient, topic),
    });
    return removed > 0;
  }

  /** {@inheritDoc IUnsubscribeStore.count} */
  count(): Promise<number> {
    return this.#repo.count({});
  }
}

/** `true` si `value` est une origine du contrat. */
function isUnsubscribeSource(value: string): value is UnsubscribeSource {
  return UNSUBSCRIBE_SOURCES.some((source) => source === value);
}

/**
 * Ligne rendue par l'ORM → refus du contrat. Une origine inconnue (ligne écrite
 * à la main, version future) lève plutôt que de se faire passer pour une autre.
 */
function toRecord(row: IUnsubscribeRow): IUnsubscribeRecord {
  if (!isUnsubscribeSource(row.source)) {
    throw new Error(
      `${UNSUBSCRIBE_ENTITY} : origine de refus inconnue « ${row.source} »`,
    );
  }
  return {
    channel: row.channel,
    recipient: row.recipient,
    topic: row.topic,
    source: row.source,
    messageId: row.messageId ?? null,
    createdAt: row.createdAt,
  };
}
