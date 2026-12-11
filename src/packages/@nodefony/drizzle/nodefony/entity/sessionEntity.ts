import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import { entityRegistry } from "@nodefony/orm-core";
import type { IEntity } from "@nodefony/orm-core";
import type { SqlDialect } from "../interfaces/IDrizzleConfig";
import { defineTable } from "./colKit";

/** ORM cible du stockage de session (connecteur par défaut du module). */
export const SESSION_CONNECTOR = "default";

/** Nom logique de l'entité (clé de lookup `getRepository` / `entityRegistry`). */
export const SESSION_ENTITY_NAME = "session";

/**
 * Spec logique de la table de session — première entité déclinée via le
 * `colKit` (S1 du chantier multi-dialecte) : mêmes champs logiques que
 * l'entité session legacy (`session_id` PK, sacs `Attributes`/`flashBag`/
 * `metaBag` en JSON, `user`, horodatages epoch ms). Le kit traduit les types
 * par dialecte (JSON = `text mode:"json"` SQLite / `jsonb` PG ; epoch ms =
 * `integer` SQLite / `bigint` PG) en garantissant les MÊMES noms de colonnes —
 * le `SessionStorage` reste dialect-agnostique.
 */
const SESSION_TABLE = defineTable({
  name: "session",
  columns: {
    session_id: { kind: "text", primaryKey: true },
    Attributes: { kind: "json" },
    flashBag: { kind: "json" },
    metaBag: { kind: "json" },
    user: { kind: "text" },
    createdAt: { kind: "int64", notNull: true },
    updatedAt: { kind: "int64", notNull: true },
  },
  // `user` est la SEULE colonne sur laquelle on filtre (`listSessions` /
  // `countSessions` du data plane, et la révocation des sessions d'un compte).
  // Son TSDoc promettait déjà un « WHERE indexable côté SQL » — que le schéma ne
  // tenait pas : chaque appel balayait la table entière des sessions, c'est-à-dire
  // la table la plus volumineuse d'une application vivante.
  indexes: [{ name: "session_user_idx", on: ["user"] }],
});

/**
 * Factory de la table de session pour un dialecte donné (mémoïsée — une
 * instance par dialecte). `sqlite` (défaut) et `postgres` sont portés ;
 * `mysql` jette (S4).
 */
export const createSessionTable = SESSION_TABLE.table;

/**
 * Variante SQLite de la table de session (dialecte par défaut) — export
 * conservé pour l'usage direct/banc-test.
 *
 * @deprecated Bâtie à l'import du paquet, elle charge le dialecte SQLite même
 * quand l'application tourne sur PostgreSQL ou MySQL. Utiliser
 * `createSessionTable("sqlite")` (ou le dialecte voulu). Retrait en 11.0.
 */
export const sessionTable: SQLiteTable = createSessionTable("sqlite");

/** Forme plate d'une ligne de session telle que renvoyée par le repository. */
export interface SessionRow {
  session_id: string;
  Attributes: unknown;
  flashBag: unknown;
  metaBag: unknown;
  user: string | null;
  createdAt: number;
  updatedAt: number;
}

/**
 * Construit le descripteur d'entité session pour un ORM nommé.
 *
 * Le `connector` est **dynamique** (nom du connecteur de l'app, ex. `"default"`) et la
 * variante de table suit le dialecte du connecteur → l'enregistrement est fait
 * par `registerStores.ts` à `onKernelRegister` (plus de décorateur `@entity`
 * figé au chargement du fichier, qui imposait la variante sqlite quel que soit
 * le dialecte configuré). À enregistrer **avant** `orm.connect()`.
 *
 * @param orm - clé de l'ORM cible dans le `ormRegistry`.
 * @param dialect - dialecte SQL du connecteur (sélectionne la variante de table).
 * @returns le descripteur {@link IEntity} de la table de session.
 */
export function createSessionEntity(
  connector: string,
  dialect: SqlDialect = "sqlite",
): IEntity[] {
  return [
    {
      connector,
      name: SESSION_ENTITY_NAME,
      // `module: "http"` → la table est regroupée sous @nodefony/http dans
      // l'ERD Studio (la session est une feature http, hébergée par l'ORM).
      module: "http",
      schema: createSessionTable(dialect),
    },
  ];
}

/**
 * Enregistre l'entité session dans le `entityRegistry` pour un ORM donné.
 * À appeler **avant** `orm.connect()` (l'adapter crée la table au connect).
 *
 * @param connector - nom de la connexion cible (clé du registre).
 * @param dialect - dialecte SQL du connecteur (variante de table — défaut `sqlite`).
 */
export function registerSessionEntity(
  connector: string,
  dialect: SqlDialect = "sqlite",
): void {
  for (const entity of createSessionEntity(connector, dialect)) {
    entityRegistry.register(entity);
  }
}
