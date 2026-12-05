import {
  entityRegistry,
  UNSUBSCRIBE_ENTITY,
  UNSUBSCRIBE_KEY_LENGTH,
} from "@nodefony/orm-core";
import type { IEntity } from "@nodefony/orm-core";
import { UNSUBSCRIBE_FIELD_LENGTHS } from "nodefony";
import type { SqlDialect } from "../interfaces/IDrizzleConfig";
import { defineTable } from "./colKit";

/**
 * Table du **registre des désinscriptions** (ADR-0031 N8, #989) : qui refuse
 * quel sujet, par quel canal. Le store est écrit une fois sur `IRepository`
 * (`RepositoryUnsubscribeStore`, orm-core) ; cette table en est la forme SQL,
 * déclinée sur les trois dialectes par le colKit.
 *
 * ⚠️ **La clé primaire est une EMPREINTE** (`unsubscribeKey`, SHA-256 en
 * hexadécimal) du triplet `(channel, recipient, topic)`, pas le triplet
 * lui-même : MySQL et MariaDB comparent les chaînes sans tenir compte de la
 * casse ni des accents par défaut, et le contrat exige une comparaison exacte.
 * L'empreinte la porte sur les trois dialectes sans interclassement propre à
 * l'un d'eux. Les trois colonnes lisibles restent rangées pour l'administration.
 *
 * Longueurs taillées sur `UNSUBSCRIBE_FIELD_LENGTHS` (cœur), seule source.
 * ⚠️ **`createdAt` en epoch ms (`int64`)** : une colonne 32 bits tronquerait.
 */
const UNSUBSCRIBE_TABLE = defineTable({
  name: UNSUBSCRIBE_ENTITY,
  columns: {
    /** Empreinte de `(channel, recipient, topic)`. */
    key: { kind: "char", length: UNSUBSCRIBE_KEY_LENGTH, primaryKey: true },
    /** Canal refusé (`mail`…). */
    channel: {
      kind: "string",
      length: UNSUBSCRIBE_FIELD_LENGTHS.channel,
      notNull: true,
    },
    /** Destinataire normalisé par le canal. */
    recipient: {
      kind: "string",
      length: UNSUBSCRIBE_FIELD_LENGTHS.recipient,
      notNull: true,
    },
    /** Sujet refusé, ou `*` pour tous. */
    topic: {
      kind: "string",
      length: UNSUBSCRIBE_FIELD_LENGTHS.topic,
      notNull: true,
    },
    /** Origine du refus (`one-click`, `page`, `mailto`, `api`). */
    source: {
      kind: "string",
      length: UNSUBSCRIBE_FIELD_LENGTHS.source,
      notNull: true,
    },
    /** Message dont le lien a été suivi, ou `null`. */
    messageId: { kind: "string", length: UNSUBSCRIBE_FIELD_LENGTHS.messageId },
    /** Date du refus (epoch ms). */
    createdAt: { kind: "int64", notNull: true },
  },
});

/** Factory de la table du registre des désinscriptions (mémoïsée par dialecte). */
export const createUnsubscribeTable = UNSUBSCRIBE_TABLE.table;

/**
 * Construit le descripteur d'entité du registre des désinscriptions pour un
 * connecteur. À enregistrer **avant** `orm.connect()`.
 *
 * @param connector - nom du connecteur cible (clé du `ormRegistry`).
 * @param dialect - dialecte SQL du connecteur (variante de table).
 */
export function createUnsubscribeEntity(
  connector: string,
  dialect: SqlDialect = "sqlite",
): IEntity {
  return {
    connector,
    name: UNSUBSCRIBE_ENTITY,
    module: "nodefony",
    schema: createUnsubscribeTable(dialect),
  };
}

/**
 * Enregistre l'entité du registre des désinscriptions dans le `entityRegistry`.
 * À appeler **avant** `orm.connect()` (l'adapter crée la table au connect).
 *
 * @param connector - nom du connecteur cible.
 * @param dialect - dialecte SQL du connecteur (défaut `sqlite`).
 */
export function registerUnsubscribeEntity(
  connector: string,
  dialect: SqlDialect = "sqlite",
): void {
  entityRegistry.register(createUnsubscribeEntity(connector, dialect));
}
