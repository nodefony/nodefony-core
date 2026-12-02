import { DELIVERY_OUTBOX_ENTITY, entityRegistry } from "@nodefony/orm-core";
import type { IEntity } from "@nodefony/orm-core";
import type { SqlDialect } from "../interfaces/IDrizzleConfig";
import { defineTable } from "./colKit";

/**
 * Table de la **boîte d'envoi durable** (ADR-0031 N3) : les messages sortants
 * (notifications, webhooks) rangés avant leur envoi, pour survivre à un
 * redémarrage. Le store est écrit une fois sur `IRepository`
 * (`RepositoryDeliveryOutbox`, orm-core) ; cette table en est la forme SQL,
 * déclinée sur les trois dialectes par le colKit.
 *
 * ⚠️ **Heures en epoch ms (`int64`)** : `dueAt` et `leaseUntil` dépassent 2³²
 * ms — une colonne 32 bits tronquerait en silence.
 *
 * L'index `(queue, leaseUntil)` sert le balayage de reprise (« baux expirés de
 * cette file »), seule requête qui parcourt la table.
 */
const DELIVERY_OUTBOX_TABLE = defineTable({
  name: DELIVERY_OUTBOX_ENTITY,
  columns: {
    /** Identifiant stable du message (N4), le même à chaque essai. */
    messageId: { kind: "text", primaryKey: true },
    /** File propriétaire : une table, plusieurs files. */
    queue: { kind: "text", notNull: true },
    /** Version du format de `body`, choisie par le consommateur. */
    formatVersion: { kind: "int", notNull: true },
    /** Essais déjà faits. */
    attempt: { kind: "int", notNull: true },
    /** Échéance du prochain essai (epoch ms). */
    dueAt: { kind: "int64", notNull: true },
    /** Date de dépôt (epoch ms). */
    createdAt: { kind: "int64", notNull: true },
    /** Contenu du message, en JSON. */
    body: { kind: "json" },
    /** Instance qui tient le bail ; `null` si personne ne l'a jamais pris. */
    claimedBy: { kind: "text" },
    /** Fin du bail (epoch ms) ; `0` = bail rendu. */
    leaseUntil: { kind: "int64", notNull: true },
  },
  indexes: [
    { name: "delivery_outbox_queue_lease_idx", on: ["queue", "leaseUntil"] },
  ],
});

/** Factory de la table de la boîte d'envoi (mémoïsée — une instance par dialecte). */
export const createDeliveryOutboxTable = DELIVERY_OUTBOX_TABLE.table;

/**
 * Construit le descripteur d'entité de la boîte d'envoi pour un connecteur.
 * À enregistrer **avant** `orm.connect()`.
 *
 * @param connector - nom du connecteur cible (clé du `ormRegistry`).
 * @param dialect - dialecte SQL du connecteur (variante de table).
 */
export function createDeliveryOutboxEntity(
  connector: string,
  dialect: SqlDialect = "sqlite",
): IEntity {
  return {
    connector,
    name: DELIVERY_OUTBOX_ENTITY,
    module: "nodefony",
    schema: createDeliveryOutboxTable(dialect),
  };
}

/**
 * Enregistre l'entité de la boîte d'envoi dans le `entityRegistry`. À appeler
 * **avant** `orm.connect()` (l'adapter crée la table au connect).
 *
 * @param connector - nom du connecteur cible.
 * @param dialect - dialecte SQL du connecteur (défaut `sqlite`).
 */
export function registerDeliveryOutboxEntity(
  connector: string,
  dialect: SqlDialect = "sqlite",
): void {
  entityRegistry.register(createDeliveryOutboxEntity(connector, dialect));
}
