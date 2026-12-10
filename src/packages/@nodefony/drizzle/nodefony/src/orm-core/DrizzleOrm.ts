import path from "node:path";
import fs from "node:fs";
import { createRequire } from "node:module";
// `import type` UNIQUEMENT : le pilote SQLite est chargé en LAZY dans
// `#connectSqlite`, au même titre que `pg` et `mysql2`. Un import de VALEUR ici
// ferait de `better-sqlite3` — un binaire natif compilé par node-gyp — une
// dépendance DURE de toute application, y compris une application PostgreSQL
// qui ne l'ouvrira jamais.
import type BetterSqlite3 from "better-sqlite3";
import type { Container } from "nodefony";
import {
  getTableColumns,
  getTableName,
  type SQL,
  type Table,
} from "drizzle-orm";
import type { SQLiteColumn, SQLiteTable } from "drizzle-orm/sqlite-core";
import type { PgTable } from "drizzle-orm/pg-core";
import type { MySqlTable } from "drizzle-orm/mysql-core";
// `import type` UNIQUEMENT (effacé à la compilation) → @types/pg et les types
// embarqués de mysql2 servent au typage, les drivers runtime sont des
// `optionalDependencies` chargées en LAZY (`await import`) dans `#connectPostgres`
// / `#connectMysql` (jamais au top-level : un déploiement SQLite n'a ni pg ni mysql2).
import type { Pool, PoolClient } from "pg";
import type {
  Pool as MysqlPool,
  PoolConnection as MysqlPoolConnection,
} from "mysql2/promise";
import {
  Orm,
  entityRegistry,
  parseConnectionTarget,
  CONNECT_TIMEOUT_MS,
  withConnectDeadline,
} from "@nodefony/orm-core";
import type {
  IOrmMigrationApplyReply,
  IOrmMigrationPlanReply,
  IOrmMigrationReply,
} from "@nodefony/orm-core";
import { entityPrivateFields } from "@nodefony/user";
import { notConfigured } from "../migrator/refusals";
import { failureFrom } from "../migrator/status";
import { schemaReader, toDollarParams } from "../migrator/catalog";
import {
  additiveSql,
  compareSchema,
  hasGap,
  type ISchemaComparison,
} from "../migrator/schemaDiff";
import type {
  IColumnInfo,
  IColumnReference,
  IConnectionInfo,
  IEntity,
  IEntityRelation,
  IOrmProbe,
  IRepository,
  ITransaction,
} from "@nodefony/orm-core";
import {
  DrizzleRepository,
  execTable,
  type DrizzleDb,
  type DrizzleTable,
  type DrizzleResolvedRelation,
} from "./DrizzleRepository";
import { describeTargetSafely } from "../safeTarget";
import { DrizzleTransaction } from "./DrizzleTransaction";
import { dialectCore } from "./dialectCore";
import { dialectTableOf } from "./entityTable";
import { planTableCreation, explainOmittedForeignKeys } from "./ddlPlan";
import type { IResolvedForeignKey } from "./ddlPlan";
import type { SqlDialect } from "../../interfaces/IDrizzleConfig";
import { MEMORY_DATABASE } from "../memoryDatabase";
import { enableWriteAheadLog } from "../sqliteJournal";

/**
 * Une entité n'est pas portée sur le dialecte du connecteur : son schéma est une
 * table NATIVE d'un autre moteur, ni une description `defineTable`.
 *
 * Classe à part parce que ce refus est une faute de CONFIGURATION de l'entité,
 * pas un échec de connexion : rangé avec les erreurs du pilote, il ouvrait le
 * message de démarrage par « n'a pas pu se connecter — vérifier qu'elle est
 * démarrée » devant une base qui répondait, et la vraie cause arrivait en fin
 * de ligne (banc de portabilité, #683).
 */
export class EntityNotPortedError extends Error {
  override readonly name = "EntityNotPortedError";
  /** Nom de l'entité refusée. */
  readonly entity: string;
  /** Dialecte du connecteur. */
  readonly dialect: SqlDialect;

  /**
   * @param connector - nom du connecteur.
   * @param entity - nom de l'entité refusée.
   * @param dialect - dialecte du connecteur.
   */
  constructor(connector: string, entity: string, dialect: SqlDialect) {
    super(
      `DrizzleOrm "${connector}" (${dialect}): entity "${entity}" is not ` +
        `ported to this dialect (its schema is not a ${dialect} table). Declare ` +
        `it with defineTable() — one description, a table per dialect — or keep ` +
        `this connector on the dialect the entity was written for.`,
    );
    this.entity = entity;
    this.dialect = dialect;
  }
}

/**
 * État interne du pool `mysql2` (INTERNE, best-effort) — ce que le driver ne
 * publie pas mais que la sonde du data plane a besoin de lire.
 *
 * `mysql2/promise` enveloppe le pool callback (`promisePool.pool`), dont les
 * compteurs sont des champs `_`-préfixés (des `Denque`, d'où `length`). Contrat
 * non garanti par le driver : tout est optionnel ici, la sonde narrowe champ par
 * champ (cf {@link DrizzleOrm.probe}). Le jour où `mysql2` renomme, la sonde
 * devient partielle et le banc de contrat le signale — pas de crash, pas de
 * silence.
 */
interface MysqlPoolInternals {
  pool?: {
    config?: { connectionLimit?: number };
    /** Connexions ouvertes (libres + empruntées). */
    _allConnections?: { length?: number };
    /** Connexions disponibles. */
    _freeConnections?: { length?: number };
    /** Demandes en attente d'une connexion. */
    _connectionQueue?: { length?: number };
  };
}

/** Options de connexion de l'adapter Drizzle (driver selon `dialect`). */
export interface DrizzleOrmOptions {
  /**
   * Dialecte SQL : `sqlite` (défaut, driver better-sqlite3) · `postgres` (driver
   * `pg`, lazy) · `mysql` (driver `mysql2`, lazy). Sélectionne le client ET la
   * variante de table que les entités enregistrent.
   */
  dialect?: SqlDialect;
  /** Fichier SQLite (`":memory:"` par défaut) — dialecte `sqlite` uniquement. */
  filename?: string | undefined;
  /**
   * Chaîne de connexion (`postgres://…`, `mysql://…`) — dialectes `postgres`/
   * `mysql`. Requise pour ces dialectes.
   */
  url?: string | undefined;
  /**
   * Container du service qui construit l'ORM — il porte le `syslog` du kernel.
   *
   * Sans lui, l'ORM se fabrique un container et un journal à lui, que rien ne
   * relie à la sortie du serveur : « connexion perdue » et « connexion
   * rétablie » partaient dans le vide, et l'exploitant ne voyait que les
   * échecs des sondes, jamais le diagnostic de la reprise. Omis en usage
   * direct (bancs de test) : l'ORM reste alors autonome, comme avant.
   */
  container?: Container | undefined;
  /**
   * Le schéma doit-il être DÉRIVÉ du code à la connexion ?
   *
   * `true` (défaut) : `CREATE TABLE IF NOT EXISTS` et les index déclarés sont
   * émis à chaque connexion — c'est le confort du développement et l'usage
   * direct en banc de test.
   *
   * `false` : la connexion ne touche PAS au schéma. C'est ce que veulent les
   * modes `migrate` et `none` : le schéma y appartient aux migrations, et une
   * création dérivée qui passerait par-dessus créerait précisément la
   * divergence que les migrations existent pour empêcher — une table posée par
   * le démarrage n'a aucune trace dans l'historique, donc plus personne ne sait
   * d'où elle vient.
   */
  deriveSchema?: boolean;

  /**
   * Qui sait lire l'état des migrations de CE connecteur.
   *
   * Injecté par le service du module, seul à détenir la configuration (fichiers
   * de migration, mode `ddl`, coordonnées) — l'ORM, lui, ne connaît que sa
   * connexion. Sans lui, {@link DrizzleOrm.migrationStatus} répond que le
   * connecteur n'est pas déclaré dans la configuration, ce qui est le cas d'un
   * ORM construit à la main dans un banc.
   */
  migrationStatus?: () => Promise<IOrmMigrationReply>;

  /** Qui sait dire ce qui S'APPLIQUERAIT — même origine que `migrationStatus`. */
  migrationPlan?: () => Promise<IOrmMigrationPlanReply>;

  /** Qui sait APPLIQUER — refuse hors développement, en le disant. */
  applyMigrations?: () => Promise<IOrmMigrationApplyReply>;
}

/**
 * Sous-ensemble structural d'une colonne Drizzle utilisé pour dériver le DDL
 * (dev/test) — satisfait par `SQLiteColumn` ET `PgColumn` → générateur de
 * `CREATE TABLE` partagé entre dialectes ({@link DrizzleOrm.buildCreateTable}).
 */
/**
 * Ce que le graphe lit d'une clé étrangère Drizzle, commun aux trois dialectes
 * (`SQLiteForeignKey`, `PgForeignKey`, `MySqlForeignKey`).
 */
interface IForeignKeyShape {
  reference(): {
    columns: readonly { name: string }[];
    foreignColumns: readonly { name: string }[];
    foreignTable: Table;
  };
}

interface DDLColumn {
  name: string;
  primary: boolean;
  notNull: boolean;
  isUnique?: boolean;
  /** Clé auto-incrémentée (`integer` SQLite, `int` MySQL) — `serial` PG la porte dans son type. */
  autoIncrement?: boolean;
  getSQLType(): string;
}

/**
 * Sous-ensemble structural d'un index Drizzle, tel que le rendent les trois
 * `getTableConfig` (`.indexes[].config`).
 */
interface DDLIndex {
  config: {
    name: string;
    unique: boolean;
    columns: readonly { name?: string }[];
  };
}

/**
 * Sous-ensemble structural d'une contrainte `CHECK`, tel que le rendent les
 * trois `getTableConfig` (`.checks[]`).
 */
interface DDLCheck {
  name: string;
  value: SQL;
}

/**
 * Sous-ensemble structural d'une clé étrangère, tel que le rendent les trois
 * `getTableConfig` (`.foreignKeys[]`).
 *
 * `reference()` est une FONCTION chez Drizzle, et c'est ce qui permet à deux
 * entités de se désigner l'une l'autre : la cible n'est lue qu'à l'appel, donc
 * après que les deux modules ont fini de s'évaluer.
 */
interface DDLForeignKey {
  onDelete?: string | undefined;
  onUpdate?: string | undefined;
  getName(): string;
  reference(): {
    columns: readonly { name: string }[];
    foreignColumns: readonly { name: string }[];
    foreignTable: unknown;
  };
}

/**
 * Traduit les clés étrangères d'une table Drizzle en noms SQL émettables.
 *
 * @param foreignKeys - contraintes lues sur la table (`getTableConfig`).
 * @param nameOf - comment lire le nom SQL d'une table du dialecte courant.
 * @param skip - tables visées dont la contrainte doit être ABANDONNÉE (cycle ou
 *   cible absente de cette base) ; l'appelant les a déjà journalisées.
 * @returns les contraintes à écrire dans le `CREATE TABLE`.
 */
function resolveForeignKeys(
  foreignKeys: readonly DDLForeignKey[],
  nameOf: (table: unknown) => string,
  skip?: ReadonlySet<string>,
): IResolvedForeignKey[] {
  const resolved: IResolvedForeignKey[] = [];
  for (const fk of foreignKeys) {
    const reference = fk.reference();
    const foreignTable = nameOf(reference.foreignTable);
    if (skip?.has(foreignTable)) {
      continue;
    }
    resolved.push({
      name: fk.getName(),
      columns: reference.columns.map((column) => column.name),
      foreignTable,
      foreignColumns: reference.foreignColumns.map((column) => column.name),
      onDelete: fk.onDelete,
      onUpdate: fk.onUpdate,
    });
  }
  return resolved;
}

/**
 * Rend le prédicat d'une contrainte `CHECK` en SQL littéral, avec la grammaire
 * du dialecte demandé.
 *
 * Un `CHECK` ne peut porter **aucun paramètre lié** : une définition de table
 * n'a pas de place où en fournir la valeur. Le prédicat qui en produirait un
 * est donc écarté plutôt qu'émis avec un `?` que le serveur refuserait — le
 * colKit, seul producteur de contraintes du framework, compose exclusivement en
 * `sql.raw`.
 *
 * @param check - contrainte lue sur la table Drizzle.
 * @param dialect - dialecte SQL cible (grammaire de citation et de paramètre).
 * @returns le prédicat littéral, ou `null` s'il porte un paramètre lié.
 */
function renderCheck(check: DDLCheck, dialect: SqlDialect): string | null {
  const query =
    dialect === "postgres"
      ? new (dialectCore("postgres").PgDialect)().sqlToQuery(check.value)
      : dialect === "mysql"
        ? new (dialectCore("mysql").MySqlDialect)().sqlToQuery(check.value)
        : new (dialectCore("sqlite").SQLiteSyncDialect)().sqlToQuery(
            check.value,
          );
  return query.params.length === 0 ? query.sql : null;
}

/**
 * Adapter Drizzle (driver `better-sqlite3`) **branché sur `@nodefony/orm-core`**
 * — 3ᵉ adapter du banc multi-ORM (P7.4), choix SQL #1 moderne.
 *
 * Particularité vs les autres ORM : Drizzle est **schema-as-code** — il n'y
 * a pas de « compilation » de modèle. `entity.schema` *est* déjà une table
 * Drizzle (`sqliteTable(...)`). L'adapter :
 * - dérive le DDL de chaque table via `getTableConfig()` et le crée (dev/test ;
 *   la prod passera par `drizzle-kit`) — pas de `sync()` natif côté Drizzle ;
 * - résout les relations déclaratives ({@link IEntityRelation}) en métadonnées
 *   d'**eager-load manuel** (cf {@link DrizzleRepository}), pour rester générique
 *   sans imposer la couche `relations()` de Drizzle ;
 * - pilote les transactions à la main (`BEGIN`/`COMMIT`/`ROLLBACK`) car
 *   `better-sqlite3` est synchrone (cf {@link DrizzleTransaction}).
 *
 * Trappe SQL brut : {@link DrizzleOrm.getNativeConnection} expose le db Drizzle
 * (tag `sql`) pour les jointures arbitraires (ADR-0003 risque #1).
 */
/**
 * L'adresse visée, écrite pour un humain et SANS son secret.
 *
 * Une URL de connexion porte le mot de passe : la recopier telle quelle dans
 * un message d'erreur le publie dans les journaux. `parseConnectionTarget` ne
 * rend que l'hôte et le port — c'est tout ce dont on a besoin pour aller voir
 * qui écoute.
 *
 * @param url - l'URL du connecteur, si elle existe.
 * @returns `hôte:port`, ou une désignation neutre quand l'URL ne dit rien.
 */
function describeTarget(url?: string): string {
  const { host, port } = parseConnectionTarget(url);
  if (host && port !== null) return `${host}:${port}`;
  return host ?? "configuré";
}

export class DrizzleOrm extends Orm {
  #client: BetterSqlite3.Database | null = null;
  /**
   * Détacheurs des listeners de cycle de vie posés sur le pool natif.
   * `null` tant qu'aucun pool réseau n'est ouvert (SQLite n'en a pas) — lazy,
   * et surtout : un `disconnect()`/`connect()` répété empilerait sinon un jeu
   * de listeners par cycle.
   */
  #unwire: Array<() => void> | null = null;

  /**
   * Ce que cet adapter sait de l'état de sa connexion, **par dialecte**.
   *
   * `postgres`/`mysql` traduisent les signaux de leur pool → `"events"`.
   * `sqlite` est une base EMBARQUÉE : il n'y a ni serveur à perdre ni socket
   * à surveiller, donc rien à constater — dire `"assumed"` n'est pas un aveu
   * de faiblesse, c'est la description exacte de la situation.
   */
  override get liveness(): "events" | "assumed" {
    return this.#dialect === "sqlite" ? "assumed" : "events";
  }

  /** Pool `pg` (dialecte postgres) — `null` hors postgres ou non connecté. */
  #pgPool: Pool | null = null;
  /** Pool `mysql2/promise` (dialecte mysql) — `null` hors mysql ou non connecté. */
  #mysqlPool: MysqlPool | null = null;
  #db: DrizzleDb | null = null;
  /**
   * Ouvre une transaction sur le driver du connecteur — posée par le
   * `#connectX` du dialecte, `null` hors connexion.
   *
   * **Pourquoi une fabrique par dialecte plutôt qu'un `switch` dans
   * {@link DrizzleOrm.transaction}** : une transaction postgres/mysql exige une
   * connexion DÉDIÉE empruntée au pool (le `BEGIN` et les écritures doivent
   * tomber sur la MÊME connexion, sinon aucune atomicité) et le db Drizzle qui
   * lui est lié — donc la factory `drizzle` du driver, importée en LAZY au
   * connect. La closure capture ce que seul le connect connaît, et
   * `transaction()` reste un chemin unique, sans réimport ni branche.
   */
  #beginTx: (() => Promise<DrizzleTransaction>) | null = null;
  /**
   * File d'attente des transactions **sqlite** (lazy, `null` au repos) — dernier
   * maillon de la chaîne : chaque transaction attend le précédent, et libère le
   * suivant en se terminant.
   *
   * **Pourquoi** : la connexion `better-sqlite3` est UNIQUE → c'est un pool de
   * taille 1. Sans file, deux transactions concurrentes (= deux requêtes HTTP
   * simultanées) émettent deux `BEGIN` sur la même connexion et la seconde
   * échoue (`cannot start a transaction within a transaction`) — un framework
   * qui assume sqlite en prod mono-nœud doit encaisser ça. postgres/mysql n'en
   * ont pas besoin : leur pool EST la file d'attente (prouvé au banc — 15
   * transactions simultanées sur un pool de 10 passent).
   */
  #sqliteTxGate: Promise<void> | null = null;
  /**
   * Tables Drizzle indexées par nom logique d'entité (lazy) — union
   * multi-dialecte {@link DrizzleTable} (variante sqlite OU pg selon le
   * connecteur), consommée telle quelle par le `DrizzleRepository` porté.
   */
  #tables: Record<string, DrizzleTable> | null = null;
  /**
   * Index inverse table → nom d'entité, bâti au premier `describeEntity` qui
   * suit une clé étrangère ; remis à `null` partout où `#tables` change.
   */
  #entityNames: Map<object, string> | null = null;
  /** Relations résolues : entité → champ → relation eager-load (lazy). */
  #relations: Record<string, Record<string, DrizzleResolvedRelation>> | null =
    null;
  /** Repositories mémoïsés par nom d'entité (lazy). */
  #repositories: Record<string, IRepository> | null = null;
  readonly #dialect: SqlDialect;
  /**
   * Le schéma est-il dérivé du code à la connexion ? (cf `deriveSchema`)
   *
   * Fixé au constructeur : changer d'avis en cours de vie ferait qu'une
   * reconnexion poserait des tables qu'un exploitant croyait sous contrôle des
   * migrations.
   */
  readonly #deriveSchema: boolean;
  /**
   * Écart CONSTATÉ entre le schéma déclaré et la base — `null` tant qu'il n'y
   * en a pas, ce qui est le cas courant : rien n'est alloué pour un état sain.
   */
  #drift: ISchemaComparison | null = null;
  readonly #filename: string;
  readonly #url: string | undefined;

  /** Injecté par le service — cf {@link DrizzleOrmOptions.migrationStatus}. */
  readonly #migrationStatus: (() => Promise<IOrmMigrationReply>) | undefined;

  /** Injecté par le service — cf {@link DrizzleOrmOptions.migrationPlan}. */
  readonly #migrationPlan: (() => Promise<IOrmMigrationPlanReply>) | undefined;

  /** Injecté par le service — cf {@link DrizzleOrmOptions.applyMigrations}. */
  readonly #applyMigrations:
    (() => Promise<IOrmMigrationApplyReply>) | undefined;

  /**
   * @param name - clé unique de l'ORM dans le `ormRegistry` (ex. `"db_test"`).
   * @param options - options de connexion (`dialect`, `filename` sqlite, `url` pg).
   */
  constructor(name: string, options: DrizzleOrmOptions = {}) {
    super(name, options.container);
    this.#dialect = options.dialect ?? "sqlite";
    this.#deriveSchema = options.deriveSchema !== false;
    this.#filename = options.filename ?? MEMORY_DATABASE;
    this.#url = options.url;
    this.#migrationStatus = options.migrationStatus;
    this.#migrationPlan = options.migrationPlan;
    this.#applyMigrations = options.applyMigrations;
  }

  /**
   * Le schéma est-il dérivé du code à la connexion, ou appartient-il aux
   * migrations ?
   *
   * Se lire de l'extérieur a un usage précis : une brique qui s'apprête à
   * interroger une table doit pouvoir dire si quelqu'un la crée. Quand la
   * réponse est « non » et que la table ne figure dans aucune migration, un refus
   * au démarrage vaut infiniment mieux qu'une erreur de colonne inconnue à la
   * première requête d'un utilisateur.
   *
   * @returns `true` en mode `auto` (développement, test), `false` sinon.
   */
  get derivesSchema(): boolean {
    return this.#deriveSchema;
  }

  /** Dialecte SQL de ce connecteur. */
  get dialect(): SqlDialect {
    return this.#dialect;
  }

  /**
   * Écart constaté entre le schéma déclaré par le code et la base — `null`
   * quand la base est conforme.
   *
   * Publié pour que trois surfaces disent la MÊME chose : le corps d'erreur
   * rendu au client, la sonde de disponibilité, et l'écran d'administration.
   * En mode dérivé il est renseigné au démarrage, après rattrapage de ce qui se
   * rattrapait ; ailleurs il ne l'est que sur demande explicite
   * ({@link DrizzleOrm.compareToDeclared}).
   */
  get schemaDrift(): ISchemaComparison | null {
    return this.#drift;
  }

  /**
   * Compare la base à ce que le code déclare — sans jamais rien modifier.
   *
   * C'est la **troisième source** : les outils de migration croisent les
   * fichiers et l'historique, et concluent « tout est appliqué » sans avoir
   * regardé la base. Croiser le schéma réel rend visible l'incident qu'aucun
   * d'eux ne voit — historique complet, rien en attente, et pourtant la base ne
   * correspond pas au code (un `ALTER` passé à la main, un correctif jamais
   * reporté, deux environnements qui ont divergé).
   *
   * La lecture passe par la connexion DÉJÀ ouverte de ce connecteur : en
   * ouvrir une seconde sur `:memory:` désignerait une base vide et rendrait un
   * verdict faux.
   *
   * @returns les écarts, séparés selon qu'ils se rattrapent ou non.
   */
  compareToDeclared(): Promise<ISchemaComparison> {
    return compareSchema(
      schemaReader(this.#dialect, this.#rawQuery),
      this.describeTables(),
    );
  }

  /**
   * Emplacement PHYSIQUE lisible de la base, pour l'écran Studio « Stores »
   * (« où sont écrites mes données ? »). Fichier SQLite **relativisé** au cwd
   * (anti info-leak, cf {@link DrizzleOrm.#safeTarget}) — `undefined` pour
   * `:memory:` (volatil) et pour un backend RÉSEAU (postgres/mysql), dont
   * l'emplacement EST l'infra déclarée, déjà surfacée à part (le Studio dérive
   * alors « backend réseau — voir l'infra »). Stable dès la construction
   * (`#filename` fixé au ctor, indépendant du connect).
   */
  get location(): string | undefined {
    if (this.#dialect !== "sqlite" || this.#filename === MEMORY_DATABASE) {
      return undefined;
    }
    return this.#safeTarget();
  }

  /** Entités enregistrées dans `entityRegistry` ciblant cet ORM. */
  #ownEntities(): IEntity[] {
    return entityRegistry
      .list()
      .filter((entity) => entity.connector === this.name);
  }

  /** FK déterministe camelCase `<entité>Id` (parité avec Mongoose). */
  #foreignKey(entityName: string): string {
    return `${entityName.charAt(0).toLowerCase()}${entityName.slice(1)}Id`;
  }

  /**
   * Générateur de `CREATE TABLE IF NOT EXISTS` partagé entre dialectes (dev/test).
   * Émet uniquement les contraintes colonne (PK / NOT NULL / UNIQUE) à partir du
   * type SQL natif de chaque colonne (`getSQLType()` rend `text`/`integer` en
   * SQLite, `text`/`bigint`/`jsonb` en Postgres, `varchar(512)`/`json` en MySQL
   * → DDL adapté sans code spécifique). Le quoting d'identifiants diverge :
   * `"…"` (SQL standard, SQLite/PG) vs backtick MySQL (qui ne lit `"…"` qu'en
   * mode ANSI_QUOTES, jamais garanti). La prod reste pilotée par drizzle-kit.
   */
  #buildCreateTable(
    name: string,
    columns: DDLColumn[],
    quote = '"',
    checks: readonly DDLCheck[] = [],
    dialect: SqlDialect = "sqlite",
    foreignKeys: readonly IResolvedForeignKey[] = [],
  ): string {
    const defs = columns.map((col) => {
      const parts = [`${quote}${col.name}${quote}`, col.getSQLType()];
      // Sans `AUTO_INCREMENT`, MySQL refuse l'insertion d'une clé `serial`
      // (« Field 'id' doesn't have a default value ») ; en SQLite,
      // `AUTOINCREMENT` interdit le réemploi d'une clé supprimée — ce que la
      // migration de drizzle-kit émet, le développement l'émet aussi.
      const autoIncrement = col.autoIncrement === true;
      if (col.primary) {
        parts.push(
          autoIncrement && dialect === "sqlite"
            ? "PRIMARY KEY AUTOINCREMENT"
            : "PRIMARY KEY",
        );
      }
      if (autoIncrement && dialect === "mysql") {
        parts.push("AUTO_INCREMENT");
      }
      if (col.notNull) {
        parts.push("NOT NULL");
      }
      if (col.isUnique) {
        parts.push("UNIQUE");
      }
      return parts.join(" ");
    });
    // Les `CHECK` sont émis ICI, contrairement aux index : une contrainte de
    // table ne s'ajoute pas après coup de façon portable (SQLite ne sait pas
    // l'attacher à une table existante). Le prix est connu et assumé — une base
    // de développement déjà créée ne la reçoit pas, comme pour toute évolution
    // de colonne sous `CREATE TABLE IF NOT EXISTS`. Le gain est qu'en
    // développement le serveur refuse exactement ce qu'il refusera en
    // production : la contrainte de la migration `0000` et celle du DDL dérivé
    // sortent de la MÊME déclaration colKit.
    for (const check of checks) {
      const predicate = renderCheck(check, dialect);
      if (predicate === null) {
        continue;
      }
      defs.push(
        `CONSTRAINT ${quote}${check.name}${quote} CHECK (${predicate})`,
      );
    }
    // Les clés étrangères, comme les `CHECK`, vivent DANS le `CREATE TABLE` :
    // aucun des trois moteurs ne sait les attacher à une table existante de
    // façon portable (SQLite n'a pas d'`ADD CONSTRAINT` du tout). Le prix est le
    // même qu'ailleurs, et il est dit : une base de développement DÉJÀ créée ne
    // les reçoit pas — c'est une migration qui s'en charge.
    //
    // La contrainte porte un NOM explicite : en MySQL il est unique pour la
    // BASE entière, pas pour la table, et deux tables qui laisseraient le
    // serveur nommer leurs contraintes finiraient par se heurter.
    for (const fk of foreignKeys) {
      const source = fk.columns.map((c) => `${quote}${c}${quote}`).join(", ");
      const target = fk.foreignColumns
        .map((c) => `${quote}${c}${quote}`)
        .join(", ");
      const actions = [
        fk.onDelete ? ` ON DELETE ${fk.onDelete.toUpperCase()}` : "",
        fk.onUpdate ? ` ON UPDATE ${fk.onUpdate.toUpperCase()}` : "",
      ].join("");
      defs.push(
        `CONSTRAINT ${quote}${fk.name}${quote} FOREIGN KEY (${source}) ` +
          `REFERENCES ${quote}${fk.foreignTable}${quote} (${target})${actions}`,
      );
    }
    return `CREATE TABLE IF NOT EXISTS ${quote}${name}${quote} (${defs.join(", ")})`;
  }

  /**
   * Dérive les `CREATE INDEX` des index déclarés sur la table (dev/test).
   *
   * Les index étaient construits sur la table Drizzle mais jamais émis : une
   * colonne déclarée indexée ne l'était nulle part, et rien ne le disait. La
   * requête restait correcte, seulement lente — le pire genre d'écart, celui qui
   * ne se voit qu'en charge.
   *
   * Pourquoi ici et pas dans `#buildCreateTable` : un index est un objet SÉPARÉ
   * de la table en SQL standard, et `CREATE TABLE IF NOT EXISTS` ne le porterait
   * pas. Émis à part, il arrive AUSSI sur une base de développement déjà créée —
   * ce qu'aucune clause de table ne permettrait.
   *
   * Les clés étrangères, elles, ne peuvent PAS être émises à part : elles se
   * déclarent DANS le `CREATE TABLE` (cf `#buildCreateTable`), donc elles
   * n'atteignent jamais une base déjà créée — c'est le prix assumé, le même que
   * pour les `CHECK`. Et elles imposent de créer les tables dans l'ordre de
   * leurs dépendances : cf `#planCreation`, qui porte aussi le cas du cycle.
   *
   * @param table - nom de la table portant les index.
   * @param indexes - index déclarés (`getTableConfig(...).indexes`).
   * @param quote - caractère de citation des identifiants du dialecte.
   * @returns une instruction par index (vide s'il n'y en a aucun).
   */
  #buildCreateIndexes(
    table: string,
    indexes: readonly DDLIndex[],
    quote = '"',
  ): string[] {
    const statements: string[] = [];
    for (const entry of indexes) {
      const { name, unique, columns } = entry.config;
      const names = columns
        .map((column) => column.name)
        .filter((column): column is string => typeof column === "string");
      // Un index sur une expression (et non sur des colonnes nommées) n'est pas
      // portable entre moteurs : on le laisse au DDL de production plutôt que
      // d'en produire une traduction approximative.
      if (names.length === 0 || names.length !== columns.length) continue;
      const cols = names
        .map((column) => `${quote}${column}${quote}`)
        .join(", ");
      statements.push(
        `CREATE ${unique ? "UNIQUE " : ""}INDEX IF NOT EXISTS ` +
          `${quote}${name}${quote} ON ${quote}${table}${quote} (${cols})`,
      );
    }
    return statements;
  }

  /**
   * Ordonne les tables pour que chaque cible naisse avant qui la désigne, et dit
   * ce qu'il a fallu abandonner.
   *
   * Le tri lui-même vit à part ({@link planTableCreation}, module pur) ; cette
   * méthode ne fait que lire les tables du dialecte courant et JOURNALISER.
   * L'avertissement compte autant que le tri : une contrainte d'intégrité qui
   * n'est pas posée est une garantie qu'on croit avoir.
   *
   * @param entities - les entités de ce connecteur.
   * @param describe - comment lire le nom d'une table et ses cibles.
   * @returns les entités dans l'ordre de création, et les cibles à ignorer par table.
   */
  #planCreation(
    entities: readonly IEntity[],
    describe: (entity: IEntity) => { name: string; references: string[] },
  ): { ordered: IEntity[]; skip: Map<string, Set<string>> } {
    const described = entities.map((entity) => ({
      entity,
      ...describe(entity),
    }));
    const plan = planTableCreation(described);
    const skip = new Map<string, Set<string>>();
    for (const entry of plan.omitted) {
      const targets = skip.get(entry.table) ?? new Set<string>();
      targets.add(entry.target);
      skip.set(entry.table, targets);
    }
    const message = explainOmittedForeignKeys(plan.omitted);
    if (message) {
      this.log(message, "WARNING");
    }
    const rank = new Map(plan.order.map((name, index) => [name, index]));
    const ordered = [...described]
      .sort((a, b) => (rank.get(a.name) ?? 0) - (rank.get(b.name) ?? 0))
      .map((entry) => entry.entity);
    return { ordered, skip };
  }

  /**
   * Crée TOUTES les tables du plan, et nomme chaque table refusée.
   *
   * S'arrêter à la première table refusée cachait les suivantes : sur un schéma
   * de centaines d'entités, chaque démarrage n'en révélait qu'une. L'erreur
   * levée reste celle du PILOTE — classe et code intacts, que lit le diagnostic
   * de connexion — et seul son message est complété de la liste entière. Une
   * table qui désigne une table refusée échoue à son tour : elle est nommée
   * aussi, c'est un fait.
   *
   * @param steps - pour chaque table, dans l'ordre de création, son nom et sa création.
   * @throws La première erreur du pilote, son message portant tous les échecs.
   */
  async #createAll(
    steps: readonly { name: string; run: () => unknown }[],
  ): Promise<void> {
    let first: unknown = null;
    let failures: string[] | null = null;
    for (const step of steps) {
      try {
        await step.run();
      } catch (error) {
        if (failures === null) {
          first = error;
          failures = [];
        }
        failures.push(
          `${step.name} : ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    if (failures === null) {
      return;
    }
    if (first instanceof Error) {
      first.message =
        `${failures.length} table(s) refusée(s) par la base à la création du ` +
        `schéma dérivé :\n- ${failures.join("\n- ")}`;
    }
    throw first;
  }

  /** Dérive le `CREATE TABLE` SQLite depuis la table Drizzle (dev/test). */
  #createTableSQL(table: SQLiteTable, skip?: ReadonlySet<string>): string {
    const { name, columns, checks, foreignKeys } =
      dialectCore("sqlite").getTableConfig(table);
    return this.#buildCreateTable(
      name,
      columns,
      '"',
      checks,
      "sqlite",
      resolveForeignKeys(
        foreignKeys,
        (target) =>
          dialectCore("sqlite").getTableConfig(target as SQLiteTable).name,
        skip,
      ),
    );
  }

  /** Dérive les `CREATE INDEX` SQLite depuis la table Drizzle (dev/test). */
  #createIndexesSQL(table: SQLiteTable): string[] {
    const { name, indexes } = dialectCore("sqlite").getTableConfig(table);
    return this.#buildCreateIndexes(name, indexes as unknown as DDLIndex[]);
  }

  /** Dérive le `CREATE TABLE` Postgres depuis la table Drizzle (dev/test). */
  #createTablePgSQL(table: PgTable, skip?: ReadonlySet<string>): string {
    const { name, columns, checks, foreignKeys } =
      dialectCore("postgres").getTableConfig(table);
    return this.#buildCreateTable(
      name,
      columns,
      '"',
      checks,
      "postgres",
      resolveForeignKeys(
        foreignKeys,
        (target) =>
          dialectCore("postgres").getTableConfig(target as PgTable).name,
        skip,
      ),
    );
  }

  /** Dérive les `CREATE INDEX` Postgres depuis la table Drizzle (dev/test). */
  #createIndexesPgSQL(table: PgTable): string[] {
    const { name, indexes } = dialectCore("postgres").getTableConfig(table);
    return this.#buildCreateIndexes(name, indexes as unknown as DDLIndex[]);
  }

  /** Dérive le `CREATE TABLE` MySQL depuis la table Drizzle (dev/test). */
  #createTableMysqlSQL(table: MySqlTable, skip?: ReadonlySet<string>): string {
    const { name, columns, checks, foreignKeys } =
      dialectCore("mysql").getTableConfig(table);
    return this.#buildCreateTable(
      name,
      columns,
      "`",
      checks,
      "mysql",
      resolveForeignKeys(
        foreignKeys,
        (target) =>
          dialectCore("mysql").getTableConfig(target as MySqlTable).name,
        skip,
      ),
    );
  }

  /**
   * Dérive les `CREATE INDEX` MySQL depuis la table Drizzle (dev/test).
   *
   * MySQL ne connaît pas `CREATE INDEX IF NOT EXISTS` : la clause est retirée, et
   * l'exécution tolère l'erreur « index déjà existant » (le seul cas où rejouer
   * le DDL de développement doit rester silencieux).
   */
  #createIndexesMysqlSQL(table: MySqlTable): string[] {
    const { name, indexes } = dialectCore("mysql").getTableConfig(table);
    return this.#buildCreateIndexes(
      name,
      indexes as unknown as DDLIndex[],
      "`",
    ).map((statement) => statement.replace(" IF NOT EXISTS", ""));
  }

  /** Résout les relations déclaratives d'une entité en métadonnées eager-load. */
  #resolveRelations(
    entity: IEntity,
    tables: Partial<Record<string, DrizzleTable>>,
    entities: readonly IEntity[],
  ): Record<string, DrizzleResolvedRelation> {
    const resolved: Record<string, DrizzleResolvedRelation> = {};
    for (const relation of entity.relations ?? []) {
      const target = tables[relation.target];
      if (!target) {
        throw new Error(
          `DrizzleOrm "${this.name}": relation target "${relation.target}" ` +
            `(from "${entity.name}.${relation.field}") not registered for this ORM.`,
        );
      }
      resolved[relation.field] = this.#resolveOne(
        entity,
        relation,
        target,
        this.#selectionOf(
          entities.find((candidate) => candidate.name === relation.target),
          target,
        ),
      );
    }
    return resolved;
  }

  /**
   * Colonnes qu'un eager-load lit sur une cible : toutes sauf ses champs privés
   * (règle unique : `entityPrivateFields`, @nodefony/user).
   *
   * @returns la sélection, ou `null` quand la cible n'a rien à taire.
   * @throws BootConfigurationError si la cible déclare un champ privé absent.
   */
  #selectionOf(
    target: IEntity | undefined,
    table: DrizzleTable,
  ): Record<string, SQLiteColumn> | null {
    if (target === undefined) {
      return null;
    }
    const columns = getTableColumns(execTable(table));
    const hidden = entityPrivateFields(target, (field) =>
      Object.hasOwn(columns, field),
    );
    if (hidden === null) {
      return null;
    }
    const selection: Record<string, SQLiteColumn> = {};
    for (const [field, column] of Object.entries(columns)) {
      if (!hidden.includes(field)) {
        selection[field] = column;
      }
    }
    return selection;
  }

  /** Construit une relation résolue (FK déterministe selon la cardinalité). */
  #resolveOne(
    entity: IEntity,
    relation: IEntityRelation,
    target: DrizzleTable,
    selection: Record<string, SQLiteColumn> | null,
  ): DrizzleResolvedRelation {
    switch (relation.type) {
      case "one-to-many":
        // FK sur la cible, nommée d'après la source (`userId` sur Room).
        return {
          type: "one-to-many",
          targetTable: target,
          foreignKey: relation.foreignKey ?? this.#foreignKey(entity.name),
          localKey: "id",
          targetKey: "id",
          selection,
        };
      case "many-to-one":
      case "one-to-one":
        // FK sur la source, nommée d'après la cible.
        return {
          type: relation.type,
          targetTable: target,
          foreignKey: relation.foreignKey ?? this.#foreignKey(relation.target),
          localKey: "id",
          targetKey: "id",
          selection,
        };
      case "many-to-many":
        throw new Error(
          `DrizzleOrm "${this.name}": many-to-many ("${entity.name}.${relation.field}") ` +
            `non portable — déclarer via getNativeConnection().`,
        );
    }
  }

  protected async onConnect(): Promise<void> {
    // Un `connect()` rejoué (DDL de développement relancé) ne doit pas
    // empiler : sans cette reprise, l'ancien pool restait ouvert — sockets
    // fuités — et ses écoutes continuaient de parler au nom d'un ORM dont la
    // connexion courante est ailleurs.
    await this.#releasePrevious();
    const tables = Object.create(null) as Record<string, DrizzleTable>;
    this.#tables = tables;
    this.#entityNames = null;
    this.#relations = Object.create(null) as Record<
      string,
      Record<string, DrizzleResolvedRelation>
    >;
    const entities = this.#ownEntities();

    // 1) Connexion + DDL dérivé (schema-as-code) selon le dialecte.
    switch (this.#dialect) {
      case "sqlite":
        await this.#connectSqlite(entities, tables);
        break;
      case "postgres":
        await this.#connectPostgres(entities, tables);
        break;
      case "mysql":
        await this.#connectMysql(entities, tables);
        break;
    }

    // 2) Le schéma dérivé se HEURTE à une base préexistante : rattraper ce qui
    //    se rattrape, constater le reste — AVANT les index, qui portent sur des
    //    colonnes et meurent quand l'une manque.
    if (this.#deriveSchema) {
      await this.#reconcileSchema();
      await this.#createIndexes(entities);
    }

    // 3) Résolution des relations déclaratives (eager-load manuel) — commun.
    for (const entity of entities) {
      this.#relations[entity.name] = this.#resolveRelations(
        entity,
        this.#tables,
        entities,
      );
    }
  }

  /**
   * Connexion SQLite + création des tables (dev/test).
   *
   * Le pilote est chargé en LAZY, même patron que `#connectPostgres` et
   * `#connectMysql` : les trois dialectes sont symétriques, et une application
   * n'embarque que celui qu'elle ouvre. `better-sqlite3` est un binaire natif
   * compilé à l'installation — l'imposer à une application PostgreSQL coûtait
   * un `node-gyp` et des mégaoctets pour rien.
   *
   * La méthode devient asynchrone pour cette seule raison ; le pilote, lui,
   * reste synchrone une fois chargé (`client.exec`, `client.pragma`).
   */
  async #connectSqlite(
    entities: IEntity[],
    tables: Record<string, DrizzleTable>,
  ): Promise<void> {
    let Sqlite: new (filename: string) => BetterSqlite3.Database;
    let sqliteDrizzle: (client: BetterSqlite3.Database) => DrizzleDb;
    try {
      // Interop CJS/ESM : `better-sqlite3` expose son constructeur sur
      // `default` (CJS) — la forme named n'existe pas, mais on lit les deux
      // plutôt que de parier sur l'empaquetage d'une version.
      const ns = (await import("better-sqlite3")) as unknown as {
        default?: typeof Sqlite;
      };
      const resolved = ns.default ?? (ns as unknown as typeof Sqlite);
      if (typeof resolved !== "function") {
        throw new Error("`better-sqlite3` did not expose a constructor");
      }
      Sqlite = resolved;
      sqliteDrizzle = (await import("drizzle-orm/better-sqlite3")).drizzle;
    } catch (e) {
      throw new Error(
        `DrizzleOrm "${this.name}": the sqlite dialect needs the optional ` +
          `driver \`better-sqlite3\` (run \`npm i better-sqlite3\`). ` +
          (e as Error).message,
        { cause: e },
      );
    }
    const client = new Sqlite(this.#filename);
    // WAL : lectures concurrentes des écritures + meilleure durabilité — indispensable
    // dès qu'on assume sqlite en prod mono-nœud (défaut « sqlite partout », cf Rails 8).
    // `synchronous=NORMAL` = compromis sûr+rapide recommandé AVEC WAL. Sans objet sur
    // `:memory:` (pas de fichier journal) → gaté sur un fichier réel.
    if (this.#filename !== MEMORY_DATABASE) {
      // Tolère les ouvertures concurrentes d'une base neuve (app + migration,
      // workers d'un cluster) — cf `enableWriteAheadLog`.
      try {
        await enableWriteAheadLog(client);
      } catch (e) {
        client.close();
        throw e;
      }
    }
    // 🔴 Sans ce réglage, les clés étrangères sont DÉCORATIVES : SQLite les
    // écrit dans le schéma, les relit, et n'empêche rien. Le réglage porte sur la
    // CONNEXION, jamais sur le fichier — il se repose à chaque ouverture.
    //
    // ⚠️ Il est REDONDANT avec le pilote actuel, et posé quand même :
    // `better-sqlite3` compile SQLite avec `SQLITE_DEFAULT_FOREIGN_KEYS=1`
    // (constaté : `db.pragma("foreign_keys")` rend `1` sur une base neuve), là
    // où SQLite lui-même est à OFF depuis toujours, pour les bases d'avant 2006.
    // On ne fait donc pas reposer une garantie d'intégrité sur le défaut d'un
    // pilote tiers : le jour où il change, ou le jour où une application ouvre
    // sa base autrement (`node:sqlite`, où le défaut est OFF), la garantie doit
    // tenir sans que personne n'ait à y penser.
    //
    // Hors du `if` ci-dessus, et c'est voulu : une base en mémoire n'a pas de
    // journal, mais elle a des contraintes — et c'est sur elle que tournent les
    // tests, donc c'est là qu'on veut les voir mordre.
    client.pragma("foreign_keys = ON");
    this.#client = client;
    const db = sqliteDrizzle(client);
    this.#db = db;
    // Connexion unique et synchrone : la transaction encadre le db du connecteur
    // lui-même (rien à emprunter) — mais elle attend son TOUR (cf #sqliteTxGate).
    this.#beginTx = async (): Promise<DrizzleTransaction> => {
      const previous = this.#sqliteTxGate;
      let release!: () => void;
      const mine = new Promise<void>((resolve) => {
        release = resolve;
      });
      this.#sqliteTxGate = mine;
      // Prendre sa place dans la file AVANT d'attendre : deux appels simultanés
      // se chaînent (`mine` de l'un est le `previous` de l'autre) au lieu de
      // partir tous les deux sur un `BEGIN`.
      if (previous) {
        await previous;
      }
      client.exec("BEGIN");
      return new DrizzleTransaction(db, {
        exec: (sql: string): Promise<void> => {
          client.exec(sql);
          return Promise.resolve();
        },
        quoteIdent: (name: string): string => `"${name}"`,
        release: (): void => {
          // Dernière de la file → on la rend au repos (lazy).
          if (this.#sqliteTxGate === mine) {
            this.#sqliteTxGate = null;
          }
          release(); // libère la suivante
        },
      });
    };
    for (const entity of entities) {
      const table = this.#dialectTable(entity, "sqlite");
      tables[entity.name] = table;
      entity.model = table;
    }
    if (!this.#deriveSchema) {
      return;
    }
    // Deux passes, et la séparation n'est pas cosmétique : l'enregistrement vaut
    // pour TOUTES les entités (même sans DDL dérivé), la création suit l'ordre
    // des dépendances — qu'on ne connaît qu'après les avoir toutes lues.
    const plan = this.#planCreation(entities, (entity) => {
      const config = dialectCore("sqlite").getTableConfig(
        this.#dialectTable(entity, "sqlite"),
      );
      return {
        name: config.name,
        references: config.foreignKeys.map(
          (fk) =>
            dialectCore("sqlite").getTableConfig(fk.reference().foreignTable)
              .name,
        ),
      };
    });
    await this.#createAll(
      plan.ordered.map((entity) => {
        const table = this.#dialectTable(entity, "sqlite");
        const name = dialectCore("sqlite").getTableConfig(table).name;
        return {
          name,
          run: () =>
            client.exec(this.#createTableSQL(table, plan.skip.get(name))),
        };
      }),
    );
  }

  /**
   * Exécute une requête paramétrée sur la connexion COURANTE du connecteur.
   *
   * Réservé à la lecture du catalogue et au rattrapage de schéma, au démarrage.
   * Ce n'est pas une trappe publique : `getNativeConnection()` reste le chemin
   * documenté pour du SQL applicatif.
   *
   * @param sql - requête, paramètres écrits `?` (traduits pour PostgreSQL).
   * @param params - valeurs bindées.
   * @returns les lignes rendues.
   */
  readonly #rawQuery = async <T extends Record<string, unknown>>(
    sql: string,
    params: readonly unknown[] = [],
  ): Promise<T[]> => {
    switch (this.#dialect) {
      case "sqlite": {
        const statement = this.#sqliteClient().prepare(sql);
        return statement.reader
          ? (statement.all(...(params as unknown[])) as T[])
          : [];
      }
      case "postgres": {
        const result = await this.#pgClient().query(
          toDollarParams(sql),
          params as unknown[],
        );
        return result.rows as T[];
      }
      case "mysql": {
        const [rows] = await this.#mysqlClient().query(
          sql,
          params as unknown[],
        );
        return Array.isArray(rows) ? (rows as T[]) : [];
      }
    }
  };

  /**
   * Exécute une instruction sans résultat sur la connexion courante.
   *
   * @param sql - instruction DDL.
   */
  async #rawExec(sql: string): Promise<void> {
    switch (this.#dialect) {
      case "sqlite":
        this.#sqliteClient().exec(sql);
        return;
      case "postgres":
        await this.#pgClient().query(sql);
        return;
      case "mysql":
        await this.#mysqlClient().query(sql);
        return;
    }
  }

  /**
   * Confronte le schéma DÉCLARÉ par le code à celui que la base porte
   * vraiment, répare ce qui se répare, et publie le reste.
   *
   * **Le cas fréquent se répare tout seul** : le back ajoute un champ qui
   * accepte le vide, la table existe déjà, la colonne manque — elle est ajoutée
   * et journalisée en clair. Le développeur front tire la branche, le serveur
   * redémarre, ça marche : il n'a rien à taper, et n'a pas eu à comprendre un
   * domaine qui n'est pas le sien.
   *
   * **Ce qui ne se répare pas est ÉNONCÉ, jamais deviné** : une colonne
   * obligatoire exigerait d'inventer une valeur pour les lignes existantes, et
   * c'est une décision métier. Une table absente relève des migrations. Dans
   * les deux cas l'écart est publié ({@link DrizzleOrm.schemaDrift}), journalisé
   * avec le geste exact, et **le démarrage continue** : un serveur qui refuse de
   * démarrer n'apprend rien de plus à celui qui le lance, et lui retire le seul
   * outil qui pourrait le renseigner.
   *
   * ⚠️ Ne tourne QUE lorsque le schéma est dérivé du code (développement). En
   * `migrate`/`none`, le même calcul est demandé explicitement par
   * {@link DrizzleOrm.compareToDeclared} — il constate, il ne répare jamais.
   */
  async #reconcileSchema(): Promise<void> {
    const comparison = await this.compareToDeclared();
    if (!hasGap(comparison)) {
      // Rien à signaler : on ne garde pas d'objet vide en mémoire pour la
      // durée de vie du connecteur.
      this.#drift = null;
      return;
    }
    for (const gap of comparison.additive) {
      await this.#rawExec(additiveSql(gap, this.#dialect));
      this.log(
        `schéma rattrapé : colonne « ${gap.column} » (${gap.type}) ajoutée à ` +
          `la table « ${gap.table} » — le code la déclarait, la base ne l'avait pas.`,
        "INFO",
      );
    }
    const remaining: ISchemaComparison = {
      additive: [],
      blocking: comparison.blocking,
      missingTables: comparison.missingTables,
    };
    this.#drift = hasGap(remaining) ? remaining : null;
    if (this.#drift) {
      this.log(this.#explainDrift(this.#drift), "CRITIC");
    }
  }

  /**
   * Met en mots un écart que le démarrage ne sait pas réparer.
   *
   * @param drift - l'écart restant après rattrapage.
   * @returns le texte à journaliser, geste compris.
   */
  #explainDrift(drift: ISchemaComparison): string {
    const lines: string[] = [
      `La base du connecteur « ${this.name} » ne correspond pas au code, et ` +
        `l'écart ne se rattrape pas tout seul :`,
    ];
    for (const table of drift.missingTables) {
      lines.push(`  · table « ${table} » absente`);
    }
    for (const gap of drift.blocking) {
      lines.push(
        `  · colonne « ${gap.table}.${gap.column} » (${gap.type}) absente et ` +
          `OBLIGATOIRE — la poser exigerait d'inventer une valeur pour les ` +
          `lignes déjà présentes`,
      );
    }
    lines.push(
      `  Les index et les requêtes qui portent sur ces colonnes échoueront.`,
      `  En développement, le geste est : nodefony orm:reset --connector ${this.name}`,
      `  (il SUPPRIME et recrée la base — jamais hors développement).`,
      `  Sur une base qui porte des données, c'est une migration qu'il faut : ` +
        `nodefony orm:migrate:status --connector ${this.name}`,
    );
    return lines.join("\n");
  }

  /**
   * Crée les index déclarés, table par table.
   *
   * **Séparé de la création des tables, et joué APRÈS le rattrapage** : un
   * index porte sur des colonnes, et le poser sur une table à laquelle il en
   * manque une échoue. C'était le mode de défaillance réel avant ce
   * découpage — le serveur de développement ne démarrait plus du tout, sur une
   * erreur de pilote (`no such column`) qui ne nommait ni le connecteur, ni le
   * geste.
   *
   * @param entities - entités du connecteur.
   */
  async #createIndexes(entities: IEntity[]): Promise<void> {
    // Une table encore en écart bloquant n'aura pas ses index : les poser
    // échouerait, et cet échec-là est déjà DIT (cf `#explainDrift`).
    const empechees = new Set<string>(this.#drift?.missingTables ?? []);
    for (const gap of this.#drift?.blocking ?? []) {
      empechees.add(gap.table);
    }
    for (const entity of entities) {
      const table = this.#tables?.[entity.name];
      if (!table) {
        continue;
      }
      switch (this.#dialect) {
        case "sqlite": {
          const t = table as SQLiteTable;
          if (empechees.has(dialectCore("sqlite").getTableConfig(t).name)) {
            continue;
          }
          for (const statement of this.#createIndexesSQL(t)) {
            this.#sqliteClient().exec(statement);
          }
          break;
        }
        case "postgres": {
          const t = table as PgTable;
          if (empechees.has(dialectCore("postgres").getTableConfig(t).name)) {
            continue;
          }
          for (const statement of this.#createIndexesPgSQL(t)) {
            await this.#pgClient().query(statement);
          }
          break;
        }
        case "mysql": {
          const t = table as MySqlTable;
          if (empechees.has(dialectCore("mysql").getTableConfig(t).name)) {
            continue;
          }
          for (const statement of this.#createIndexesMysqlSQL(t)) {
            try {
              await this.#mysqlClient().query(statement);
            } catch (error) {
              // MySQL n'a pas de `CREATE INDEX IF NOT EXISTS` : rejouer le DDL
              // de développement sur une base existante lève `ER_DUP_KEYNAME`.
              // C'est le SEUL cas toléré — toute autre erreur remonte, une
              // table sans son index se paierait en requêtes lentes que rien
              // n'expliquerait.
              const code = (error as { code?: string }).code;
              if (code !== "ER_DUP_KEYNAME") throw error;
            }
          }
          break;
        }
      }
    }
  }

  /**
   * La table de l'entité pour le dialecte du connecteur — une table PORTABLE
   * (`defineTable`) y est déclinée, une table native doit en être.
   *
   * Garde fail-loud : une table native d'un AUTRE dialecte (variante sqlite
   * posée sur un connecteur postgres) échoue avec un message ACTIONNABLE — pas
   * le `TypeError: Cannot convert undefined or null to object` cryptique de
   * `getTableConfig`. Rappelée à chaque étape du démarrage plutôt que retenue :
   * une table portable est mémoïsée par sa fabrique, une native n'est qu'un
   * test de classe.
   */
  #dialectTable(entity: IEntity, dialect: "sqlite"): SQLiteTable;
  #dialectTable(entity: IEntity, dialect: "postgres"): PgTable;
  #dialectTable(entity: IEntity, dialect: "mysql"): MySqlTable;
  #dialectTable(
    entity: IEntity,
    dialect: SqlDialect,
  ): SQLiteTable | PgTable | MySqlTable {
    const table = dialectTableOf(entity.schema, dialect);
    if (table === null) {
      throw new EntityNotPortedError(this.name, entity.name, dialect);
    }
    return table;
  }

  /**
   * Connexion **Postgres** : le driver `pg` (optionalDependency) et l'adapter
   * `drizzle-orm/node-postgres` sont chargés en LAZY (`await import`) — un
   * déploiement SQLite ne les tire jamais. Pool partagé ; DDL dérivé pour dev/test
   * (prod = drizzle-kit). Échec d'import → message actionnable (`npm i pg`).
   */
  async #connectPostgres(
    entities: IEntity[],
    tables: Record<string, DrizzleTable>,
  ): Promise<void> {
    if (!this.#url) {
      throw new Error(
        `DrizzleOrm "${this.name}": dialect "postgres" requires a connection \`url\`.`,
      );
    }
    let PoolCtor: new (config: {
      connectionString?: string;
      keepAlive?: boolean;
      keepAliveInitialDelayMillis?: number;
      /** Borne l'ATTENTE d'une connexion du pool — 0 chez `pg` veut dire « sans fin ». */
      connectionTimeoutMillis?: number;
      /** Borne l'attente d'une RÉPONSE : accepter la connexion n'est pas répondre. */
      query_timeout?: number;
    }) => Pool;
    // `Pool | PoolClient` : le MÊME `drizzle` sert le pool (requêtes ordinaires)
    // et une connexion empruntée (transaction) — l'adapter node-postgres accepte
    // les deux, c'est ce qui rend la transaction portable sans second import.
    let pgDrizzle: (client: Pool | PoolClient) => unknown;
    try {
      // Interop CJS/ESM : `pg` expose son API sur `default` (CJS) ou en named.
      const pgNs = (await import("pg")) as unknown as {
        default?: { Pool: typeof PoolCtor };
        Pool?: typeof PoolCtor;
      };
      const resolved = pgNs.Pool ?? pgNs.default?.Pool;
      if (!resolved) {
        throw new Error("`pg` did not expose a `Pool` constructor");
      }
      PoolCtor = resolved;
      pgDrizzle = (await import("drizzle-orm/node-postgres")).drizzle;
    } catch (e) {
      throw new Error(
        `DrizzleOrm "${this.name}": the postgres dialect needs the optional ` +
          `driver \`pg\` (run \`npm i pg\`). ${(e as Error).message}`,
        { cause: e },
      );
    }
    // `keepAlive` : `pg` le laisse à FAUX par défaut, et rien ne le posait.
    // Sans lui, une coupure RÉSEAU silencieuse — NAT qui expire, règle de
    // pare-feu, câble — laisse un socket zombie que rien ne réveille : ni le
    // client ni le serveur n'a fermé quoi que ce soit, aucun événement n'est
    // émis, et la première requête à s'y aventurer attend son timeout TCP.
    // Le keepalive fait mourir ces sockets, donc émettre l'erreur, donc
    // constater la perte. Coût : un paquet toutes les 10 s par connexion.
    // `connectionTimeoutMillis` : `pg-pool` le laisse à 0, ce qui veut dire
    // ATTENDRE SANS FIN. Un serveur qui accepte le socket sans jamais répondre
    // laissait alors la commande pendue — vécu sur `nodefony inspect config`,
    // qui restait suspendu sans un mot. `query_timeout` borne le même risque
    // une fois la connexion établie : accepter n'est pas répondre.
    const pool = new PoolCtor({
      connectionString: this.#url,
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
      connectionTimeoutMillis: CONNECT_TIMEOUT_MS,
      query_timeout: CONNECT_TIMEOUT_MS,
    });
    // AVANT le ping, pas après : le `SELECT 1` ci-dessous ouvre la PREMIÈRE
    // connexion, et c'est déjà une connexion qui peut tomber. Câbler ensuite
    // laissait un trou au moment le plus fragile — l'établissement.
    this.#wirePgLifecycle(pool);
    // Ping RÉEL au connect : le pool pg est LAZY (aucune I/O tant qu'aucune
    // requête) → sans ce SELECT 1, une base injoignable « connecterait » en
    // silence et n'échouerait qu'à la première requête métier (session read)
    // — l'échec doit sortir AU BOOT (cf BootConfigurationError côté service).
    try {
      // La borne est posée DEUX fois, et ce n'est pas une redondance : les
      // options du driver couvrent ce que le driver contrôle, l'échéance
      // couvre le reste — un `pg` qui n'appelle jamais son rappel laisserait
      // l'attente pendue malgré ses propres réglages.
      await withConnectDeadline(
        pool.query("SELECT 1"),
        `la réponse de postgres ${describeTarget(this.#url)}`,
      );
    } catch (e) {
      this.#unwireAll(); // le ping a échoué : pas de listener orphelin
      await pool.end().catch(() => undefined); // pas de handle fuité
      throw e;
    }
    this.#pgPool = pool;
    this.#db = pgDrizzle(pool) as DrizzleDb;
    // Tout ce qui suit peut encore échouer (DDL, relations). `connect()`
    // doit être ATOMIQUE : un échec tardif laissait jusqu'ici un pool ouvert
    // et des écoutes câblées sur un ORM que l'appelant croit mort.
    try {
      await this.#finishPostgres(entities, tables, pool, pgDrizzle);
    } catch (e) {
      this.#unwireAll();
      await pool.end().catch(() => undefined);
      this.#pgPool = null;
      this.#db = null;
      this.#beginTx = null;
      throw e;
    }
  }

  /** Suite de la connexion postgres — isolée pour rendre `connect()` atomique. */
  async #finishPostgres(
    entities: IEntity[],
    tables: Record<string, DrizzleTable>,
    pool: Pool,
    pgDrizzle: (client: Pool | PoolClient) => unknown,
  ): Promise<void> {
    // Transaction = UNE connexion empruntée au pool, rendue au commit/rollback.
    // Sans cet emprunt, `BEGIN` et les écritures partiraient sur des connexions
    // différentes du pool : aucune atomicité, et un `BEGIN` orphelin recyclé.
    this.#beginTx = async (): Promise<DrizzleTransaction> => {
      const cx = await pool.connect();
      // 🔴 MÊME défaut que celui fermé sur le pool, par le chemin resté
      // ouvert. `pg-pool` RETIRE son auditeur `error` du client tant qu'il
      // sert (`pg-pool/index.js:344`, réattaché en tête de `_release`) : le
      // temps d'une transaction, la connexion n'en a donc AUCUN. Si le serveur
      // tombe pendant, `pg` émet `error` dessus (`client.js:210`) — un
      // `EventEmitter` qui émet `error` sans auditeur LÈVE, et rien n'installe
      // de `uncaughtException` dans le framework : le pod meurt, en pleine
      // transaction, là même où l'application avait le plus à perdre.
      // Constaté au banc de coupure réelle, qui rendait « 6 tests passés,
      // 1 erreur non capturée » — un vert qui portait un crash.
      const puitsTx = (err: unknown): void => {
        this.connectionLost(
          `pg (transaction) : ${err instanceof Error ? err.message : String(err)}`,
        );
      };
      cx.on("error", puitsTx);
      /** Rend la connexion, en retirant d'abord NOTRE puits. */
      const giveBack = (err?: unknown): void => {
        // Synchrone jusqu'au `release`, donc aucune fenêtre sans auditeur :
        // `_release` réattache celui du pool avant toute autre chose.
        cx.removeListener("error", puitsTx);
        // `release(err)` DÉTRUIT la connexion au lieu de la recycler. Un rejet
        // non-`Error` (une string jetée) doit détruire aussi → `true`, jamais
        // `undefined` (qui recyclerait une connexion à l'état inconnu).
        cx.release(
          err === undefined ? undefined : err instanceof Error ? err : true,
        );
      };
      try {
        await cx.query("BEGIN");
      } catch (e) {
        giveBack(e); // BEGIN raté → connexion suspecte, pas de recyclage
        throw e;
      }
      return new DrizzleTransaction(pgDrizzle(cx) as DrizzleDb, {
        exec: async (sql: string): Promise<void> => {
          await cx.query(sql);
        },
        quoteIdent: (name: string): string => `"${name}"`,
        release: giveBack,
      });
    };
    for (const entity of entities) {
      const table = this.#dialectTable(entity, "postgres");
      tables[entity.name] = table;
      entity.model = table;
    }
    if (!this.#deriveSchema) {
      return;
    }
    const plan = this.#planCreation(entities, (entity) => {
      const config = dialectCore("postgres").getTableConfig(
        this.#dialectTable(entity, "postgres"),
      );
      return {
        name: config.name,
        references: config.foreignKeys.map(
          (fk) =>
            dialectCore("postgres").getTableConfig(fk.reference().foreignTable)
              .name,
        ),
      };
    });
    await this.#createAll(
      plan.ordered.map((entity) => {
        const table = this.#dialectTable(entity, "postgres");
        const name = dialectCore("postgres").getTableConfig(table).name;
        return {
          name,
          run: () =>
            pool.query(this.#createTablePgSQL(table, plan.skip.get(name))),
        };
      }),
    );
  }

  /**
   * Referme ce qu'un établissement précédent avait ouvert, s'il y en a eu un.
   * Silencieux et idempotent : au premier `connect()` il n'y a rien à faire.
   */
  async #releasePrevious(): Promise<void> {
    if (!this.#pgPool && !this.#mysqlPool && !this.#client) {
      return;
    }
    this.#unwireAll();
    const sink = (): void => undefined;
    this.#pgPool?.on("error", sink);
    try {
      this.#client?.close();
      await this.#pgPool?.end();
      await this.#mysqlPool?.end();
    } catch {
      /* fermeture au mieux : on va rouvrir juste après */
    }
    this.#client = null;
    this.#pgPool = null;
    this.#mysqlPool = null;
  }

  /** Détache tous les listeners de cycle de vie posés sur les pools natifs. */
  #unwireAll(): void {
    if (!this.#unwire) {
      return;
    }
    for (const off of this.#unwire) {
      off();
    }
    this.#unwire = null;
  }

  /**
   * Traduit le cycle de vie du pool **`pg`** en signaux du contrat `orm-core`.
   *
   * 🔴 Ce listener n'est pas du confort, il empêche un CRASH. `pg-pool` fait
   * `pool.emit("error", …)` quand un client **inactif** tombe (serveur
   * redémarré, coupure réseau, `pg_terminate_backend`) ; un `EventEmitter` qui
   * émet `error` sans auditeur **lève**, et rien n'installe de
   * `uncaughtException` dans le framework — le pod tombait. Constaté au banc :
   * `docker stop` du serveur PostgreSQL ⇒ process mort, code 1.
   *
   * Le RETOUR se lit sur `connect` **et** `acquire`. `connect` seul ne suffit
   * pas : `pg` ne recrée un client que si aucun n'est disponible, donc après
   * une coupure brève le pool peut reprendre du service en réutilisant un
   * client sain — sans jamais émettre `connect`, laissant l'ORM marqué tombé
   * alors que la base répond. `acquire` couvre les deux cas.
   * `connectionRestored()` étant idempotent, les acquisitions d'un pool en
   * bonne santé ne comptent rien.
   */
  #wirePgLifecycle(pool: Pool): void {
    const onError = (err: unknown): void => {
      this.connectionLost(
        `pg: ${err instanceof Error ? err.message : String(err)}`,
      );
    };
    const onConnect = (): void => {
      this.connectionRestored();
    };
    pool.on("error", onError);
    pool.on("connect", onConnect);
    pool.on("acquire", onConnect);
    (this.#unwire ??= []).push(() => {
      pool.removeListener("error", onError);
      pool.removeListener("connect", onConnect);
      pool.removeListener("acquire", onConnect);
    });
  }

  /**
   * Traduit le cycle de vie du pool **`mysql2`** en signaux du contrat.
   *
   * `mysql2` n'expose PAS d'événement `error` sur le pool : ce sont les
   * `PoolConnection` qui émettent (elles posent d'ailleurs leur propre
   * `once("error")` pour se retirer du pool — c'est la seule raison pour
   * laquelle MySQL ne fait pas tomber le process là où `pg` le fait). On
   * s'abonne donc à chaque connexion créée ; `connection` sert aussi de
   * signal de RETOUR, le pool en ouvrant une neuve dès que le serveur répond.
   *
   * 🔴 **Mais cet `error` n'arrive PAS quand le serveur tombe.** Mesuré, un
   * `docker stop` sous une connexion établie : le socket rend `end` puis
   * `close`, la requête en vol est rejetée en `PROTOCOL_CONNECTION_LOST`
   * (`fatal: true`) — et la connexion n'émet rien, `mysql2` délivrant l'erreur
   * fatale au demandeur plutôt qu'à l'émetteur. L'écoute ci-dessus ne couvre
   * donc que les erreurs survenues connexion INACTIVE ; s'y fier seul laissait
   * l'ORM marqué connecté jusqu'au battement suivant, quand `pg` bascule
   * aussitôt par `pool.on("error")`.
   *
   * D'où la seconde écoute, sur le **socket** — le seul à parler dans ce cas.
   * Sa fermeture n'est pas une preuve (une connexion inactive recyclée en
   * ferme un aussi), donc elle ne conclut rien : elle déclenche un battement
   * ANTICIPÉ, qui tranche par une requête. Cleanup : `once` se retire en
   * partant, et le socket meurt avec la connexion qui le porte.
   */
  #wireMysqlLifecycle(pool: MysqlPool): void {
    const onConnection = (cx: {
      on: (e: string, f: (x: Error) => void) => void;
      stream?: { once: (e: string, f: () => void) => void };
    }): void => {
      this.connectionRestored();
      cx.on("error", (err: Error) => {
        // Une connexion attardée peut émettre APRÈS `disconnect()` — voire
        // après qu'un autre pool a pris sa place. Sans cette vérification,
        // elle inscrirait une erreur au compte d'un ORM déjà fermé.
        if (this.#mysqlPool !== pool) {
          return;
        }
        this.connectionLost(
          `mysql: ${err instanceof Error ? err.message : String(err)}`,
        );
      });
      cx.stream?.once("close", () => {
        if (this.#mysqlPool !== pool) {
          return;
        }
        this.beatNow();
      });
    };
    const emitter = pool as unknown as {
      on: (e: string, f: (c: never) => void) => void;
      removeListener: (e: string, f: (c: never) => void) => void;
    };
    emitter.on("connection", onConnection);
    (this.#unwire ??= []).push(() => {
      emitter.removeListener("connection", onConnection);
    });
  }

  /**
   * Connexion **MySQL** : le driver `mysql2` (optionalDependency) et l'adapter
   * `drizzle-orm/mysql2` sont chargés en LAZY (`await import`) — même patron que
   * `#connectPostgres`. Pool promise ouvert en `timezone: "Z"` : les colonnes
   * `datetime(3)` (genre `datetime` du colKit) sont écrites/relues en UTC — mêmes
   * instants que `timestamptz` PG, sans dépendre de la timezone du serveur.
   */
  async #connectMysql(
    entities: IEntity[],
    tables: Record<string, DrizzleTable>,
  ): Promise<void> {
    if (!this.#url) {
      throw new Error(
        `DrizzleOrm "${this.name}": dialect "mysql" requires a connection \`url\`.`,
      );
    }
    let pool: MysqlPool;
    // `MysqlPool | MysqlPoolConnection` : même raison qu'en postgres — le pool
    // pour les requêtes ordinaires, une connexion empruntée pour la transaction.
    let mysqlDrizzle: (client: MysqlPool | MysqlPoolConnection) => unknown;
    try {
      const mysqlNs = (await import("mysql2/promise")) as unknown as {
        default?: { createPool: (opts: unknown) => MysqlPool };
        createPool?: (opts: unknown) => MysqlPool;
      };
      const createPool = mysqlNs.createPool ?? mysqlNs.default?.createPool;
      if (!createPool) {
        throw new Error("`mysql2/promise` did not expose `createPool`");
      }
      mysqlDrizzle = (await import("drizzle-orm/mysql2")).drizzle;
      // `enableKeepAlive` — même raison qu'en postgres (socket zombie après
      // une coupure réseau silencieuse). `mysql2` l'expose au niveau de la
      // connexion, le pool le propage à chacune de celles qu'il crée.
      // `connectTimeout` — même raison qu'en postgres : sans borne, un serveur
      // qui accepte sans répondre suspend l'appelant indéfiniment.
      pool = createPool({
        uri: this.#url,
        timezone: "Z",
        enableKeepAlive: true,
        keepAliveInitialDelay: 10_000,
        connectTimeout: CONNECT_TIMEOUT_MS,
      });
      // Câblé AVANT le ping — même raison qu'en postgres, et une de plus ici :
      // `mysql2` ne signale ses connexions qu'à leur CRÉATION. Une connexion
      // ouverte avant l'abonnement n'aurait jamais d'auditeur d'erreur, et sa
      // chute passerait inaperçue jusqu'au prochain renouvellement du pool.
      this.#wireMysqlLifecycle(pool);
    } catch (e) {
      throw new Error(
        `DrizzleOrm "${this.name}": the mysql dialect needs the optional ` +
          `driver \`mysql2\` (run \`npm i mysql2\`). ${(e as Error).message}`,
        { cause: e },
      );
    }
    // Ping RÉEL au connect (même raison que #connectPostgres : pool lazy), et
    // borné pour la même raison — `connectTimeout` couvre l'établissement, pas
    // le silence d'un serveur qui a pourtant accepté.
    try {
      await withConnectDeadline(
        pool.query("SELECT 1"),
        `la réponse de mysql ${describeTarget(this.#url)}`,
      );
    } catch (e) {
      this.#unwireAll();
      await pool.end().catch(() => undefined); // pas de handle fuité
      throw e;
    }
    this.#mysqlPool = pool;
    this.#db = mysqlDrizzle(pool) as DrizzleDb;
    // Atomicité — même raison quen postgres : un DDL qui lève ne doit pas
    // laisser un pool ouvert derrière un connect() qui a rejeté.
    try {
      await this.#finishMysql(entities, tables, pool, mysqlDrizzle);
    } catch (e) {
      this.#unwireAll();
      await pool.end().catch(() => undefined);
      this.#mysqlPool = null;
      this.#db = null;
      this.#beginTx = null;
      throw e;
    }
  }

  /** Suite de la connexion mysql — isolée pour rendre `connect()` atomique. */
  async #finishMysql(
    entities: IEntity[],
    tables: Record<string, DrizzleTable>,
    pool: MysqlPool,
    mysqlDrizzle: (client: MysqlPool | MysqlPoolConnection) => unknown,
  ): Promise<void> {
    // Transaction = UNE connexion empruntée au pool (même raison qu'en postgres).
    // mysql2 n'a pas de `release(err)` : rendre une connexion à l'état inconnu
    // est impossible à exprimer → `destroy()` explicite (le pool en rouvrira une).
    this.#beginTx = async (): Promise<DrizzleTransaction> => {
      const cx = await pool.getConnection();
      try {
        await cx.query("BEGIN");
      } catch (e) {
        cx.destroy();
        throw e;
      }
      return new DrizzleTransaction(mysqlDrizzle(cx) as DrizzleDb, {
        exec: async (sql: string): Promise<void> => {
          await cx.query(sql);
        },
        // Backticks : `"x"` est une CHAÎNE en mysql/mariadb (hors ANSI_QUOTES),
        // pas un identifiant → `SAVEPOINT "sp"` est une erreur de syntaxe.
        quoteIdent: (name: string): string => `\`${name}\``,
        release: (err?: unknown): void => {
          if (err === undefined) {
            cx.release();
          } else {
            cx.destroy();
          }
        },
      });
    };
    for (const entity of entities) {
      const table = this.#dialectTable(entity, "mysql");
      tables[entity.name] = table;
      entity.model = table;
    }
    if (!this.#deriveSchema) {
      return;
    }
    const plan = this.#planCreation(entities, (entity) => {
      const config = dialectCore("mysql").getTableConfig(
        this.#dialectTable(entity, "mysql"),
      );
      return {
        name: config.name,
        references: config.foreignKeys.map(
          (fk) =>
            dialectCore("mysql").getTableConfig(fk.reference().foreignTable)
              .name,
        ),
      };
    });
    await this.#createAll(
      plan.ordered.map((entity) => {
        const table = this.#dialectTable(entity, "mysql");
        const name = dialectCore("mysql").getTableConfig(table).name;
        return {
          name,
          run: () =>
            pool.query(this.#createTableMysqlSQL(table, plan.skip.get(name))),
        };
      }),
    );
  }

  async disconnect(): Promise<void> {
    // L'ordre compte, et il se lit à l'envers de l'intuition.
    //
    // 1. `alive = false` d'ABORD : un arrêt VOLONTAIRE n'est pas une perte de
    //    connexion. Le drainage d'un pool émet des événements, et sans cette
    //    ligne un `error` arrivé pendant `end()` inscrirait un incident — et
    //    un `onOrmLost` — pour chaque arrêt propre de l'application.
    // 2. Détacher nos écoutes, qui n'ont plus rien à traduire.
    // 3. Mais poser un PUITS `error` avant de fermer : détacher sans lui
    //    rouvrirait le défaut que ce câblage existe pour fermer — un pool `pg`
    //    qui émet `error` sans le moindre auditeur fait tomber le process, et
    //    la fenêtre de fermeture est précisément un moment où il en émet.
    this.alive = false;
    this.stopHeartbeat();
    this.#unwireAll();
    const sink = (): void => undefined;
    this.#pgPool?.on("error", sink);
    if (this.#client) {
      this.#client.close();
    }
    if (this.#pgPool) {
      await this.#pgPool.end();
    }
    if (this.#mysqlPool) {
      await this.#mysqlPool.end();
    }
    this.#client = null;
    this.#pgPool = null;
    this.#mysqlPool = null;
    this.#db = null;
    this.#beginTx = null; // la closure capture le pool fermé → `not connected`
    this.#sqliteTxGate = null;
    this.#tables = null;
    this.#entityNames = null;
    this.#relations = null;
    this.#repositories = null;
  }

  getRepository<T = unknown>(name: string): IRepository<T> {
    const table = this.#tables?.[name];
    // 🔴 DEUX causes, DEUX messages. Les confondre sous « no entity table »
    // envoie chercher une entité manquante alors que la table est peut-être
    // parfaitement déclarée — elle n'est simplement pas encore résolue, parce
    // que `#tables` n'est peuplé qu'à la connexion. Vécu : une commande en
    // ligne annonçait « no entity table registered under "User" » avec l'entité
    // sous les yeux, et l'on a cherché du côté du schéma pendant que la cause
    // était le profil du run.
    if (!this.#db) {
      throw new Error(
        `DrizzleOrm "${this.name}": non connecté — impossible de rendre un ` +
          `dépôt pour "${name}". Les tables ne sont résolues qu'à la connexion. ` +
          `Si ce run est une commande en ligne, elle n'a pas déclaré ` +
          `\`externalServices\` (CONSOLE_DATA_RUN_PROFILE).`,
      );
    }
    if (!table) {
      throw new Error(
        `DrizzleOrm "${this.name}": no entity table registered under "${name}".`,
      );
    }
    this.#repositories ??= Object.create(null) as Record<string, IRepository>;
    let repository = this.#repositories[name];
    if (repository === undefined) {
      repository = new DrizzleRepository(
        this.#db,
        table,
        this.#relations?.[name] ?? {},
        this.name,
        this.#dialect,
      );
      this.#repositories[name] = repository;
    }
    return repository as IRepository<T>;
  }

  /**
   * Exécute `work` dans une transaction, sur les TROIS dialectes : commit si la
   * closure résout, rollback si elle rejette (cf {@link DrizzleTransaction}).
   *
   * Un repository n'entre dans la transaction que lié par `withTransaction(tx)` :
   * en postgres/mysql, la transaction tient une connexion dédiée du pool, tandis
   * que `getRepository()` écrit via le pool — donc hors transaction.
   *
   * @param work - travail transactionnel ; reçoit la transaction à lier aux repositories.
   * @returns la valeur rendue par `work`.
   * @throws `not connected` hors connexion ; sinon l'erreur de `work`, après rollback.
   */
  async transaction<R>(work: (tx: ITransaction) => Promise<R>): Promise<R> {
    const begin = this.#beginTx;
    if (!begin) {
      throw new Error(`DrizzleOrm "${this.name}": not connected.`);
    }
    const tx = await begin();
    try {
      const result = await work(tx);
      await tx.commit(); // no-op si la closure a déjà commit/rollback
      return result;
    } catch (error) {
      // Un rollback en échec (connexion morte) ne doit JAMAIS masquer l'erreur
      // d'origine — c'est elle qui explique l'abandon. La connexion est de toute
      // façon détruite par le driver, pas recyclée.
      await tx.rollback().catch(() => undefined); // no-op si déjà terminée
      throw error;
    }
  }

  /**
   * Connexion SQLite courante — lève si le connecteur n'est pas ouvert. Les
   * appelants ne passent ici qu'une fois `onConnect` engagé : la levée ne sert
   * qu'à typer, et à dire la cause si l'ordre était un jour rompu.
   */
  #sqliteClient(): BetterSqlite3.Database {
    if (this.#client === null) {
      throw new Error(`DrizzleOrm "${this.name}": not connected.`);
    }
    return this.#client;
  }

  /** Pool PostgreSQL courant — même contrat que {@link #sqliteClient}. */
  #pgClient(): Pool {
    if (this.#pgPool === null) {
      throw new Error(`DrizzleOrm "${this.name}": not connected.`);
    }
    return this.#pgPool;
  }

  /** Pool MySQL courant — même contrat que {@link #sqliteClient}. */
  #mysqlClient(): MysqlPool {
    if (this.#mysqlPool === null) {
      throw new Error(`DrizzleOrm "${this.name}": not connected.`);
    }
    return this.#mysqlPool;
  }

  // Trappe typée par l'appelant, par construction (contrat `IOrm`) : retirer
  // `C` casserait `getNativeConnection<DrizzleDb>()` — rupture d'API publique.
  // oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- trappe typée par l'appelant : retirer le paramètre de type casserait l'API publique
  getNativeConnection<C = unknown>(): C {
    if (!this.#db) {
      throw new Error(`DrizzleOrm "${this.name}": not connected.`);
    }
    return this.#db as C;
  }

  /**
   * État des migrations de ce connecteur — la MÊME charge utile que
   * `orm:migrate:status --json`, jamais un second calcul.
   *
   * Le travail est fait par le lecteur injecté à la construction : lui seul
   * détient la configuration (fichiers, mode `ddl`, coordonnées), quand cet
   * objet ne connaît que sa connexion. Sans lecteur — un ORM construit à la
   * main dans un banc —, la réponse dit exactement cela, et surtout PAS « ne
   * porte pas de migrations » : ce serait faux d'un connecteur SQL, et un
   * message faux publié est appris par les scripts qui le lisent.
   *
   * @returns l'état, ou l'empêchement qui explique pourquoi il n'y en a pas.
   */
  async migrationStatus(): Promise<IOrmMigrationReply> {
    if (this.#migrationStatus) {
      return this.#migrationStatus();
    }
    return failureFrom(this.name, notConfigured(this.name, this.#dialect));
  }

  /**
   * Ce qui S'APPLIQUERAIT, avec son SQL — lecture seule.
   *
   * @returns le plan, ou l'empêchement.
   */
  async migrationPlan(): Promise<IOrmMigrationPlanReply> {
    if (this.#migrationPlan) {
      return this.#migrationPlan();
    }
    return failureFrom(this.name, notConfigured(this.name, this.#dialect));
  }

  /**
   * Applique les migrations en attente — **développement seulement**, le
   * lecteur injecté refuse ailleurs en le disant.
   *
   * @returns ce qui a été appliqué, ou l'empêchement.
   */
  async applyMigrations(): Promise<IOrmMigrationApplyReply> {
    if (this.#applyMigrations) {
      return this.#applyMigrations();
    }
    return failureFrom(this.name, notConfigured(this.name, this.#dialect));
  }

  /**
   * Ping bas-coût : `SELECT 1` — round-trip RÉEL vers la base, routé par
   * dialecte (pool pg/mysql, client better-sqlite3 synchrone).
   *
   * @throws si le connecteur n'est pas connecté.
   */
  async ping(): Promise<void> {
    if (this.#pgPool) {
      await this.#pgPool.query("SELECT 1");
      return;
    }
    if (this.#mysqlPool) {
      await this.#mysqlPool.query("SELECT 1");
      return;
    }
    if (!this.#client) {
      throw new Error(`DrizzleOrm "${this.name}": not connected.`);
    }
    this.#client.prepare("SELECT 1").get();
  }

  /**
   * Sonde driver-spécifique, **routée par dialecte** — alimente le data plane
   * admin (panneau Studio ORM) :
   * - **sqlite** : stockage via PRAGMA (synchrone, bon marché) — taille
   *   (`page_count × page_size`), mode de journal (WAL ?), pages libres ;
   * - **postgres / mysql** : état du **pool**, la métrique qui compte sur une
   *   base serveur (sa saturation est une falaise de débit) — lu sur des
   *   compteurs EN MÉMOIRE, donc sans requête réseau.
   *
   * Le stockage d'une base serveur n'est PAS sondé : il coûterait une requête
   * (`pg_database_size`…) à chaque appel, pour une donnée que l'admin du SGBD
   * expose déjà. Mieux vaut ne rien promettre que promettre en silence.
   *
   * Best-effort — `{}` seulement si le connecteur n'est pas connecté.
   *
   * @returns sonde `storage` (sqlite) ou `pool` (serveur), `{}` hors connexion.
   */
  async probe(): Promise<IOrmProbe> {
    if (this.#pgPool) {
      return this.#probePgPool(this.#pgPool);
    }
    if (this.#mysqlPool) {
      return this.#probeMysqlPool(this.#mysqlPool);
    }
    const client = this.#client;
    if (!client) return {};
    try {
      const num = (sql: string, key: string): number | undefined => {
        const row = client.prepare(sql).get() as
          Record<string, unknown> | undefined;
        const v = row?.[key];
        return typeof v === "number" ? v : undefined;
      };
      const str = (sql: string, key: string): string | undefined => {
        const row = client.prepare(sql).get() as
          Record<string, unknown> | undefined;
        const v = row?.[key];
        return typeof v === "string" ? v : undefined;
      };
      const pages = num("PRAGMA page_count", "page_count");
      const pageSize = num("PRAGMA page_size", "page_size");
      return {
        storage: {
          pages,
          pageSize,
          sizeBytes:
            pages !== undefined && pageSize !== undefined
              ? pages * pageSize
              : undefined,
          journalMode: str("PRAGMA journal_mode", "journal_mode"),
          freePages: num("PRAGMA freelist_count", "freelist_count"),
        },
        extra: { connections: 1 },
      };
    } catch {
      return {};
    }
  }

  /**
   * Sonde du pool **postgres** — compteurs publics du driver `pg`, lus en
   * mémoire (aucune requête).
   *
   * @param pool - pool `pg` du connecteur.
   * @returns sonde `pool` (taille max, idle, empruntées, en attente).
   */
  #probePgPool(pool: Pool): IOrmProbe {
    // `options.max` = plafond configuré ; `pg` applique 10 par défaut quand il
    // n'est pas posé — l'annoncer explicitement plutôt que laisser un trou (la
    // saturation à 10 est justement ce qu'on cherche à voir venir).
    const max = pool.options.max;
    return {
      pool: {
        size: typeof max === "number" ? max : 10,
        available: pool.idleCount,
        borrowed: pool.totalCount - pool.idleCount,
        pending: pool.waitingCount,
      },
    };
  }

  /**
   * Sonde du pool **mysql** — `mysql2` ne publie AUCUN compteur (contrairement
   * à `pg`) : seuls des champs internes portent l'état, sous le pool callback
   * (`promisePool.pool`). Accès défensif (chaque champ narrowé, jamais de cast
   * aveugle) → un renommage chez `mysql2` rend une sonde PARTIELLE, jamais une
   * exception ; et le banc de contrat, qui exige ces champs sur les dialectes
   * serveur, vire au rouge pour le dire.
   *
   * @param pool - pool `mysql2/promise` du connecteur.
   * @returns sonde `pool` (champs omis si le driver ne les expose plus).
   */
  #probeMysqlPool(pool: MysqlPool): IOrmProbe {
    const internals = (pool as unknown as MysqlPoolInternals).pool;
    const len = (q: { length?: number } | undefined): number | undefined =>
      typeof q?.length === "number" ? q.length : undefined;
    const all = len(internals?._allConnections);
    const free = len(internals?._freeConnections);
    return {
      pool: {
        size: internals?.config?.connectionLimit,
        available: free,
        // « Empruntées » n'est pas publié : c'est ouvertes − libres.
        borrowed:
          all !== undefined && free !== undefined ? all - free : undefined,
        pending: len(internals?._connectionQueue),
      },
    };
  }

  /**
   * Colonnes normalisées d'une entité, dérivées du DDL Drizzle
   * (`getTableConfig`) — alimente le graphe canonique / ERD / contexte IA.
   *
   * Une colonne qui porte une clé étrangère d'UNE colonne en rend la cible
   * (`references`) : c'est la contrainte que la base reçoit, donc la vérité,
   * que l'entité répète ou non le lien dans `relations`. Une clé composite
   * n'est pas un lien de colonne et n'en rend aucune.
   *
   * @param name - nom logique de l'entité.
   * @returns colonnes (`[]` si l'entité n'est pas connue de cet ORM).
   */
  override describeEntity(name: string): IColumnInfo[] {
    const table = this.#describedTable(name);
    if (!table) {
      return [];
    }
    const config: { columns: DDLColumn[]; foreignKeys: IForeignKeyShape[] } =
      this.#dialect === "postgres"
        ? dialectCore("postgres").getTableConfig(table as PgTable)
        : this.#dialect === "mysql"
          ? dialectCore("mysql").getTableConfig(table as MySqlTable)
          : dialectCore("sqlite").getTableConfig(table as SQLiteTable);
    let references: Map<string, IColumnReference> | null = null;
    for (const fk of config.foreignKeys) {
      const { columns, foreignColumns, foreignTable } = fk.reference();
      const [from] = columns;
      const [to] = foreignColumns;
      if (columns.length !== 1 || from === undefined || to === undefined) {
        continue;
      }
      references ??= new Map();
      references.set(from.name, {
        entity: this.#entityNameOf(foreignTable),
        column: to.name,
      });
    }
    return config.columns.map((col) => {
      const info: IColumnInfo = {
        name: col.name,
        type: col.getSQLType(),
        primaryKey: col.primary,
        nullable: !col.notNull,
        unique: col.isUnique ?? false,
      };
      const target = references?.get(col.name);
      if (target) info.references = target;
      return info;
    });
  }

  /**
   * Nom d'entité d'une table de cet ORM — retrouvée par IDENTITÉ, pas par nom :
   * deux entités peuvent nommer leur table pareil sur deux connecteurs. Une
   * table qu'aucune entité ne porte garde son nom de table.
   */
  #entityNameOf(table: Table): string {
    if (this.#entityNames === null) {
      this.#entityNames = new Map();
      if (this.#tables) {
        for (const [entity, t] of Object.entries(this.#tables)) {
          this.#entityNames.set(t, entity);
        }
      } else {
        for (const entity of this.#ownEntities()) {
          const t = dialectTableOf(entity.schema, this.#dialect);
          if (t) this.#entityNames.set(t, entity.name);
        }
      }
    }
    return this.#entityNames.get(table) ?? getTableName(table);
  }

  /**
   * Table d'une entité pour la DÉCRIRE : celle résolue à la connexion, sinon
   * celle que sa description donne pour le dialecte du connecteur — sans base.
   *
   * Une commande en ligne (`nodefony inspect graph`) démarre sans connecter
   * l'ORM : lue sur les seules tables de la connexion, chaque entité y sortait
   * sans une colonne ni une clé étrangère, et le graphe sans aucune arête.
   *
   * @param name - nom logique de l'entité.
   * @returns la table, ou `null` si aucune entité de cet ORM ne porte ce nom.
   */
  #describedTable(name: string): DrizzleTable | null {
    const resolved = this.#tables?.[name];
    if (resolved) return resolved;
    if (this.#tables) return null;
    const entity = this.#ownEntities().find((e) => e.name === name);
    return entity ? dialectTableOf(entity.schema, this.#dialect) : null;
  }

  /**
   * Décrit le schéma ENTIER attendu par le code : une entrée par table.
   *
   * Même calcul que {@link DrizzleOrm.describeEntity}, à l'échelle du
   * connecteur — et c'est le point : le rattrapage de colonnes au démarrage, le
   * constat de divergence et l'écran d'administration comparent tous « ce que
   * le code déclare » à « ce que la base contient ». Trois lecteurs, un seul
   * producteur ; recopier ce parcours ailleurs le ferait diverger du jour où
   * un dialecte s'ajoute.
   *
   * @returns une entrée par table, avec son NOM EN BASE (≠ nom d'entité).
   */
  describeTables(): {
    entity: string;
    table: string;
    columns: IColumnInfo[];
  }[] {
    const out: { entity: string; table: string; columns: IColumnInfo[] }[] = [];
    for (const entity of this.#ownEntities()) {
      const table = this.#tables?.[entity.name];
      if (!table) {
        continue;
      }
      const name =
        this.#dialect === "postgres"
          ? dialectCore("postgres").getTableConfig(table as PgTable).name
          : this.#dialect === "mysql"
            ? dialectCore("mysql").getTableConfig(table as MySqlTable).name
            : dialectCore("sqlite").getTableConfig(table as SQLiteTable).name;
      out.push({
        entity: entity.name,
        table: name,
        columns: this.describeEntity(entity.name),
      });
    }
    return out;
  }

  /**
   * Décrit la connexion : driver `sqlite` (better-sqlite3) + cible (chemin du
   * fichier, `:memory:` pour les tests). Aucun credential (SQLite = fichier local).
   * Le chemin est **relativisé** à la racine du process : on ne fuite jamais
   * l'arborescence absolue du serveur (home, structure FS) dans le data plane.
   *
   * @returns driver + cible (chemin relatif, basename si hors projet, ou `:memory:`).
   */
  override describeConnection(): IConnectionInfo {
    if (this.#dialect === "postgres" || this.#dialect === "mysql") {
      // Cible réseau sans credentials (jamais l'user/password de l'`url` dans
      // le data plane).
      return {
        driver: this.#dialect,
        target: this.#safeUrlTarget(),
        ormVersion: DrizzleOrm.#ormVersion(),
      };
    }
    return {
      driver: "sqlite",
      target: this.#safeTarget(),
      version: this.#sqliteVersion(),
      ormVersion: DrizzleOrm.#ormVersion(),
    };
  }

  /** Cible réseau affichable : `host:port/db`, **sans** user/password (anti-leak). */
  #safeUrlTarget(): string {
    return describeTargetSafely({
      dialect: this.#dialect,
      url: this.#url,
    });
  }

  /** Version de la lib `drizzle-orm` (résolue + cachée une seule fois). */
  static #cachedOrmVersion: string | null | undefined;
  static #ormVersion(): string | undefined {
    if (DrizzleOrm.#cachedOrmVersion === undefined) {
      DrizzleOrm.#cachedOrmVersion =
        DrizzleOrm.#resolvePkgVersion("drizzle-orm") ?? null;
    }
    return DrizzleOrm.#cachedOrmVersion ?? undefined;
  }

  /**
   * Version d'un package npm via son `package.json` — `createRequire` +
   * remontée FS. (`require("<pkg>/package.json")` direct échoue souvent :
   * `exports` ne publie pas toujours `./package.json`.)
   */
  static #resolvePkgVersion(name: string): string | undefined {
    try {
      const req = createRequire(import.meta.url);
      let dir = path.dirname(req.resolve(name));
      for (let i = 0; i < 8; i++) {
        const pkgPath = path.join(dir, "package.json");
        if (fs.existsSync(pkgPath)) {
          const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8")) as {
            name?: string;
            version?: string;
          };
          if (pkg.name === name) return pkg.version;
        }
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
      }
    } catch {
      /* package introuvable / illisible → version inconnue */
    }
    return undefined;
  }

  /** Cible affichable : `:memory:` tel quel, sinon chemin relatif au cwd
   *  (basename si hors projet) — jamais d'absolu (anti info-leak). */
  #safeTarget(): string {
    return describeTargetSafely({
      dialect: "sqlite",
      filename: this.#filename,
    });
  }

  /** Version du moteur SQLite (`SELECT sqlite_version()`), si connecté. */
  #sqliteVersion(): string | undefined {
    if (!this.#client) return undefined;
    try {
      const row = this.#client.prepare("SELECT sqlite_version() AS v").get() as
        { v?: string } | undefined;
      return row?.v;
    } catch {
      return undefined;
    }
  }
}
