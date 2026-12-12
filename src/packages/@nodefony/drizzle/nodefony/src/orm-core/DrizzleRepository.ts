import {
  and,
  asc,
  count,
  countDistinct,
  desc,
  eq,
  getTableColumns,
  getTableName,
  gt,
  gte,
  inArray,
  isNotNull,
  isNull,
  lt,
  lte,
  ne,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import type { Column, SQL, SQLWrapper } from "drizzle-orm";
import type { BetterSQLite3Database } from "drizzle-orm/better-sqlite3";
import type { SQLiteColumn, SQLiteTable } from "drizzle-orm/sqlite-core";
import type { PgTable } from "drizzle-orm/pg-core";
import type { MySqlTable } from "drizzle-orm/mysql-core";
import { RequestContext, redactSecrets } from "nodefony";
import {
  assertOrderOption,
  assertSelectOption,
  isFieldOperators,
  isUpdateOperators,
  queryFlowMonitor,
  UnknownCriteriaField,
} from "@nodefony/orm-core";
import type { SqlDialect } from "../../interfaces/IDrizzleConfig";
import { likeCond } from "../likeSql";
import { dialectCore, isDialectTable, isPgSelect } from "./dialectCore";
import { isStalePlanError } from "./stalePlan";
import { decimalDelta, decimalShapeOf } from "../../entity/colKit.shared";
import type { IDecimalShape } from "../../entity/colKit.shared";
import {
  isTextDecimal,
  numericOperand,
  textDecimalExtreme,
  textDecimalIncrement,
} from "../../entity/colKit.sqlite";
import type {
  Criteria,
  FieldOperators,
  IRepository,
  ITransaction,
  RepositoryReadOptions,
  RepositorySelectOptions,
  UpdateData,
} from "@nodefony/orm-core";

/**
 * Options de lecture telles que l'adapter les reçoit : la lecture entière, ou la
 * projection du contrat ({@link RepositorySelectOptions}).
 */
type ReadOptions = RepositoryReadOptions & {
  readonly select?: readonly string[] | undefined;
};

/**
 * Handle Drizzle (instance racine ou transaction) — schéma résolu côté adapter.
 *
 * Typage = **vue d'exécution CANONIQUE** (surface better-sqlite3) quel que soit
 * le dialecte : `NodePgDatabase` expose la même surface builder pour les verbes
 * du repository (`select`/`insert`/`update`/`delete`), et l'exactitude runtime
 * est prouvée par les e2e PG (session/token/user/webauthn/totp/audit/webhook).
 * La surface d'exécution native qui DIVERGE (`db.all` vs `db.execute().rows`)
 * est routée par le `queryKit` — jamais ici.
 */
export type DrizzleDb = BetterSQLite3Database;

/** Table Drizzle multi-dialecte (l'union honnête des variantes colKit). */
export type DrizzleTable = SQLiteTable | PgTable | MySqlTable;

/** Colonne Drizzle dialecte-agnostique (classe de base — acceptée par les
 *  opérateurs `eq`/`lt`/`asc`… et les fragments `sql`). */
export type DrizzleColumn = Column;

/** Vue colonnes d'une table Drizzle (accès par nom logique). */
type TableColumns = Partial<Record<string, DrizzleColumn>>;

/**
 * Vue d'exécution canonique (typage sqlite) d'une table multi-dialecte —
 * **LE point unique** de conversion vers les builders (cf {@link DrizzleDb} :
 * la surface builder est structurellement identique sqlite/pg, prouvée e2e).
 * Consommé aussi par les stores à requêtes builder (`DrizzleAuditStore`).
 */
export function execTable(table: DrizzleTable): SQLiteTable {
  return table as SQLiteTable;
}

/**
 * Combine une liste NON vide de clauses : la clause seule telle quelle, sinon
 * jointes par `op` (`and` ou `or`).
 *
 * `and`/`or` ne rendent `undefined` que privés de toute clause : `first`
 * l’exclut, le repli n’est donc jamais pris — il dispense d’une conversion.
 *
 * @param op - `and` ou `or` de Drizzle.
 * @param first - première clause.
 * @param rest - clauses suivantes.
 * @returns la clause combinée.
 */
function combine(
  op: typeof and | typeof or,
  first: SQL,
  rest: readonly SQL[],
): SQL {
  return rest.length === 0 ? first : (op(first, ...rest) ?? first);
}

/**
 * Colonne d'une table multi-dialecte, lue par NOM sur la vue d'exécution — sans
 * conversion, et refusée en la nommant si la table ne la porte pas (une vue
 * `as unknown as` rendait `undefined` au premier `eq()`).
 *
 * @param table - table du dialecte du connecteur.
 * @param name - nom de la colonne.
 * @returns la colonne, utilisable par `eq()`, `asc()`, `lt()`…
 * @throws Quand la table n'a pas de colonne de ce nom.
 */
export function tableColumn(table: DrizzleTable, name: string): SQLiteColumn {
  const columns = getTableColumns(execTable(table));
  const column = Object.hasOwn(columns, name) ? columns[name] : undefined;
  if (column === undefined) {
    throw new Error(
      `[@nodefony/drizzle] table "${getTableName(table)}" has no column "${name}".`,
    );
  }
  return column;
}

/** Builder Drizzle exécutable ET introspectable (`toSQL()`) — cible du tap profiler. */
type ProfiledQuery<R> = PromiseLike<R> & { toSQL: () => { sql: string } };

/**
 * Borne du cache de formes préparées d'un repository — au-delà, les formes
 * excédentaires s'exécutent par le chemin non préparé (repli, jamais d'éviction :
 * une entrée retient un statement natif, l'éviction re-préparerait en boucle).
 */
const PREPARED_CACHE_MAX = 128;

/**
 * Un fragment SQL remis à `limit()`, qui n'est typé que `number | Placeholder`
 * alors que Drizzle émet tel quel ce qu'il reçoit. Deux usages : le `-1` de
 * l'OFFSET-sans-LIMIT SQLite, et le `LIMIT` lié de SQLite (cf {@link sqliteLimit}).
 */
function limitFragment(fragment: SQL): number {
  // Conversion ASSUMÉE (#572) — seule porte d'un fragment vers `limit()` :
  // Drizzle le rend dans le SQL sans le lire comme un nombre.
  return fragment as unknown as number;
}

/**
 * `LIMIT` lié, pour SQLite : `CAST(? AS INTEGER)` et jamais un `?` nu.
 *
 * SQLite RECOMPILE à chaque exécution une requête dont un paramètre peut
 * changer le plan, et un `LIMIT ?` nu en fait partie : +11 µs par exécution,
 * mesuré (`micro-me-sql` : 19,5 µs contre 8,4 µs). `findOne` passe par là —
 * lecture de session et rechargement de l'utilisateur payaient ce surcoût sur
 * CHAQUE requête authentifiée. Le `CAST` masque la valeur au planificateur ;
 * pour un entier, le résultat est identique. PostgreSQL et MySQL n'ont pas ce
 * défaut (et MySQL ne connaît pas `CAST … AS INTEGER`) : ils gardent le `?`.
 *
 * @param value - placeholder (chemin préparé) ou valeur (chemin direct)
 * @returns le fragment, typé pour `limit()`
 */
function sqliteLimit(value: unknown): number {
  return limitFragment(sql`cast(${value} as integer)`);
}

/**
 * Bornes des formes préparées qui portent un `$in`. Le texte SQL d'un `$in`
 * suit le NOMBRE de valeurs (`IN (?, ?, …)`) : chaque cardinalité est une
 * forme. Sans budget dédié, une liste de taille variable (venue d'un filtre)
 * occuperait le cache commun, et toute forme nouvelle retomberait ensuite sur
 * le chemin direct — sans que rien ne le dise. Au-delà : chemin direct, comme
 * avant (correct, seulement non préparé).
 */
const PREPARED_IN_MAX_VALUES = 32;
const PREPARED_IN_SHAPES_MAX = 32;

/** Type MySQL d'un décimal du kit — constantes de la SPEC, jamais une entrée appelante. */
function mysqlDecimalType(shape: IDecimalShape): SQL {
  return sql.raw(`DECIMAL(${shape.precision}, ${shape.scale})`);
}

/** Séquence des noms de prepared statements (PG les exige uniques par process). */
let preparedNameSeq = 0;

/**
 * Comparaison scalaire d'un critère : opérateur portable → prédicat Drizzle,
 * et s'il compare un ORDRE (lu en nombre sur un décimal SQLite, cf
 * `DrizzleRepository.#compare`).
 */
type Comparison = readonly [
  "$eq" | "$ne" | "$gt" | "$gte" | "$lt" | "$lte",
  (left: DrizzleColumn | SQL, right: unknown) => SQL,
  boolean,
];

/**
 * Les comparaisons scalaires, dans l'ordre où elles entrent dans le `WHERE`.
 *
 * UNE table pour le chemin direct (`#pushOperators`) ET le chemin préparé
 * (`#buildPreparedSelect`) : deux listes recopiées finiraient par traduire le
 * même critère en deux SQL différents, selon que la forme est en cache ou non.
 * Leur texte SQL ne dépend que de l'opérateur, jamais de la valeur — c'est ce
 * qui les rend préparables (≠ `$in`/`$nin`, dont le SQL suit la cardinalité).
 */
const COMPARISONS: readonly Comparison[] = [
  ["$eq", eq, false],
  ["$ne", ne, false],
  ["$gt", gt, true],
  ["$gte", gte, true],
  ["$lt", lt, true],
  ["$lte", lte, true],
];

/**
 * Opérateurs qu'une forme préparée sait rendre : les comparaisons, `$null`, et
 * `$in` non vide sous {@link PREPARED_IN_MAX_VALUES} (sa cardinalité entre
 * dans la forme).
 */
const PREPARABLE_OPERATORS: ReadonlySet<string> = new Set([
  "$in",
  ...COMPARISONS.map(([op]) => op),
  "$null",
]);

/**
 * Surface d'exécution d'un SELECT préparé — commune aux trois dialectes :
 * `execute(placeholderValues)` résout les `sql.placeholder()` via
 * `fillPlaceholders`, qui applique le `mapToDriverValue` de la colonne aux
 * valeurs bindées (le mapping json/bool/date du chemin non préparé est donc
 * conservé à l'identique). Une `Promise` en PostgreSQL et MySQL, un thenable
 * en SQLite (`ExecuteResultSync`, exécuté à l'`await`).
 */
interface IPreparedSelect {
  execute(
    placeholderValues: Record<string, unknown>,
  ): PromiseLike<Record<string, unknown>[]>;
}

/** Entrée du cache de formes : requête préparée + SQL paramétré déjà redacté. */
interface IPreparedSelectEntry {
  prepared: IPreparedSelect;
  sqlSafe: string;
}

/**
 * Relation résolue au boot de l'ORM, prête pour l'eager-load manuel (sans la
 * couche `relations()` de Drizzle, pour rester générique cross-entités).
 */
export interface DrizzleResolvedRelation {
  /** Cardinalité. */
  type: "one-to-many" | "many-to-one" | "one-to-one";
  /** Table cible Drizzle (variante du dialecte du connecteur). */
  targetTable: DrizzleTable;
  /** Colonne clé étrangère (sur la cible pour 1-N, sur la source pour N-1). */
  foreignKey: string;
  /** Clé primaire de l'entité courante (côté parent du 1-N). */
  localKey: string;
  /** Clé primaire de la cible (côté lookup du N-1). */
  targetKey: string;
  /**
   * Colonnes LUES sur la cible : toutes, sauf ses champs privés
   * (`IEntity.privateFields`) — calculées une fois à la connexion. `null` quand
   * la cible n'en déclare aucun : la lecture reste `select()` nu.
   */
  selection: Record<string, SQLiteColumn> | null;
}

/**
 * Repository portable (contrat {@link IRepository}) au-dessus d'une table Drizzle
 * + driver `better-sqlite3`.
 *
 * 3ᵉ adapter du banc orm-core (ADR-0003) : valide le contrat sur un ORM
 * **type-safe-first** dont le `WHERE` est un *builder* d'expressions (pas un objet
 * plat). Spécificités traduites ici :
 * - critère portable → expressions Drizzle (`eq`/`and`/`gt`/`inArray`/`like`...),
 *   opérateurs riches inclus (résolution ADR-0003 risque #3) ;
 * - **eager-load manuel** (`options.relations`) : une requête `IN (...)` par
 *   relation déclarée, puis regroupement en mémoire — portable sans déclarer la
 *   couche `relations()` de Drizzle ;
 * - liaison transactionnelle via {@link DrizzleRepository.withTransaction} (le
 *   handle de transaction *est* un db Drizzle → réutilisé tel quel).
 *
 * @typeParam T - forme plate de l'entité gérée.
 */
export class DrizzleRepository<T = unknown> implements IRepository<T> {
  readonly #db: DrizzleDb;
  readonly #table: DrizzleTable;
  readonly #relations: Record<string, DrizzleResolvedRelation>;
  /** Connecteur ORM (clé du registre) — tag des métriques de flux. */
  readonly #connector: string;
  /** Dialecte SQL du connecteur — route les rares divergences syntaxiques
   *  (OFFSET-sans-LIMIT, introspection PK composite). */
  readonly #dialect: SqlDialect;
  /**
   * Colonnes de la clé primaire (lazy — résolu au premier `*One`) : `null` =
   * aucune PK déclarée (fallback `rowid`, SQLite-only) ; `undefined` = pas
   * encore résolu. Rien d'alloué au constructeur (règle perf).
   */
  #pk: DrizzleColumn[] | null | undefined;
  /**
   * Cache des `SELECT` préparés, indexé par FORME de requête (lazy — alloué au
   * premier `find` mémoïsable, règle perf). Vit aussi longtemps que le
   * repository — que `DrizzleOrm.getRepository` mémoïse et jette au
   * `disconnect()` avec les statements qu'il retient.
   */
  #preparedSelects: Map<string, IPreparedSelectEntry> | null = null;
  /** Formes préparées portant un `$in` — budget {@link PREPARED_IN_SHAPES_MAX}. */
  #preparedInShapes = 0;
  /** `true` = repository lié à une transaction : mémoïsation coupée (cf ctor). */
  readonly #transactional: boolean;

  /**
   * @param db - handle Drizzle (instance racine ou transaction).
   * @param table - table Drizzle de l'entité (variante du dialecte).
   * @param relations - relations résolues (eager-load), indexées par champ.
   * @param connector - nom de la connexion (clé du registre) — défaut `"default"`.
   * @param dialect - dialecte SQL du connecteur — défaut `"sqlite"`.
   * @param transactional - `true` quand `db` est un handle de transaction :
   *   l'instance est jetable (une par `withTransaction`) et, en pg, sa connexion
   *   dédiée est rendue au commit — préparer dessus coûterait sans jamais
   *   s'amortir. Les transactions gardent le chemin non préparé.
   */
  constructor(
    db: DrizzleDb,
    table: DrizzleTable,
    relations: Record<string, DrizzleResolvedRelation>,
    connector = "default",
    dialect: SqlDialect = "sqlite",
    transactional = false,
  ) {
    this.#db = db;
    this.#table = table;
    this.#relations = relations;
    this.#connector = connector;
    this.#dialect = dialect;
    this.#transactional = transactional;
  }

  /**
   * Colonne Drizzle d'une table par nom logique ; `undefined` si elle n'existe pas.
   *
   * 🔴 `Object.hasOwn` sur l'objet des COLONNES, jamais `table[name]` : le nom
   * vient souvent de la requête (`?sort=`), et une clé héritée du prototype
   * (`constructor`, `__proto__`, `toString`) ne vaut pas `undefined` — elle
   * franchissait la liste blanche et cassait plus loin dans le pilote.
   * `getTableColumns` rend l'objet tel quel, sans copie.
   */
  #col(table: DrizzleTable, name: string): DrizzleColumn | undefined {
    const columns = getTableColumns(table) as unknown as TableColumns;
    return Object.hasOwn(columns, name) ? columns[name] : undefined;
  }

  /**
   * Colonne EXIGÉE : un nom inconnu lève au lieu de partir dans le SQL.
   *
   * Strict (B2) : champ inconnu = erreur, pas un skip silencieux (qui ferait
   * disparaître la condition → fuite « renvoie tout »), ni un `undefined` glissé
   * dans un `ORDER BY` (rendu `no such column: asc`). Même contrat que Mongoose.
   * Requêtes natives → `getNativeConnection()`.
   *
   * @param name - nom logique du champ (critère, tri, clé étrangère).
   * @param table - table qui doit le porter (défaut : celle du repository).
   * @throws UnknownCriteriaField si la table ne porte pas ce champ.
   */
  #requireCol(name: string, table: DrizzleTable = this.#table): DrizzleColumn {
    const col = this.#col(table, name);
    if (col === undefined) {
      throw new UnknownCriteriaField(
        name,
        getTableName(table),
        Object.keys(getTableColumns(table)),
      );
    }
    return col;
  }

  /**
   * Colonnes de la PK de la table (mémoïsées) : colonnes inline `.primaryKey()`
   * d'abord (introspection core, valide sur tous les dialectes — couvre toutes
   * les entités framework), sinon PK composite déclarée via `primaryKey({
   * columns })` (extraConfig du dialecte, best-effort), sinon `null`.
   */
  #pkColumns(): DrizzleColumn[] | null {
    if (this.#pk !== undefined) {
      return this.#pk;
    }
    let cols: DrizzleColumn[] = Object.values(
      getTableColumns(this.#table),
    ).filter((col) => col.primary);
    if (cols.length === 0) {
      try {
        cols = isDialectTable(this.#table, "postgres")
          ? [
              ...(dialectCore("postgres").getTableConfig(this.#table)
                .primaryKeys[0]?.columns ?? []),
            ]
          : isDialectTable(this.#table, "mysql")
            ? [
                ...(dialectCore("mysql").getTableConfig(this.#table)
                  .primaryKeys[0]?.columns ?? []),
              ]
            : isDialectTable(this.#table, "sqlite")
              ? [
                  ...(dialectCore("sqlite").getTableConfig(this.#table)
                    .primaryKeys[0]?.columns ?? []),
                ]
              : [];
      } catch {
        cols = [];
      }
    }
    this.#pk = cols.length > 0 ? cols : null;
    return this.#pk;
  }

  /**
   * Prédicat `WHERE` qui borne un UPDATE/DELETE à **au plus une** ligne :
   * `pk IN (SELECT pk FROM (SELECT pk FROM t WHERE … LIMIT 1) AS picked)`.
   *
   * POURQUOI cette forme (et pas `rowid` / `LIMIT` direct) :
   * - `rowid` est SQLite-only — c'était le SQL dialect-spécifique n°1 du
   *   repository (audit comparatif ORM 2026-07, garde-fou G3) ;
   * - `UPDATE … LIMIT 1` n'est pas du SQL standard (PG le rejette) ;
   * - la **table dérivée** intermédiaire est requise par MySQL, qui interdit à
   *   la fois `LIMIT` dans une sous-requête `IN` directe ET la re-lecture de
   *   la table cible d'un UPDATE/DELETE en sous-requête (ERROR 1093) — la
   *   dérivée force la matérialisation. SQLite et PG l'acceptent telle quelle
   *   → une seule forme pour les trois dialectes ;
   * - PK composite : row-values `(a, b) IN (…)` (SQLite ≥ 3.15 / PG / MySQL).
   *
   * Fallback sans PK déclarée : `rowid` (SQLite-only — toutes les entités
   * framework ont une PK ; une table d'app sans PK est un cas sqlite assumé).
   *
   * Court-circuit : un critère qui fixe TOUTES les colonnes de la PK par une
   * égalité désigne déjà au plus une ligne — le `WHERE` nu suffit, et la
   * sous-requête n'est plus payée. Elle coûtait ~60 µs par UPDATE en SQLite
   * (recompilation d'un SQL plus long + table dérivée matérialisée, mesuré par
   * `scripts/micro/micro-update-pick.mjs` du skill `nodefony-load-test`), soit
   * l'essentiel de l'écart du banc ORM face à NestJS (#510).
   *
   * @param criteria - critère portable de la mutation.
   * @returns le prédicat qui borne la mutation à au plus une ligne.
   */
  #pickOne(criteria?: Criteria<T>): SQL {
    const where = this.#where(criteria);
    const pk = this.#pkColumns();
    if (where && pk && this.#pinsPrimaryKey(pk, criteria)) {
      return where;
    }
    if (!pk) {
      return where
        ? sql`rowid in (select rowid from ${this.#table} where ${where} limit 1)`
        : sql`rowid in (select rowid from ${this.#table} limit 1)`;
    }
    const qualified = sql.join(pk, sql.raw(", "));
    const inner = where
      ? sql`select ${qualified} from ${this.#table} where ${where} limit 1`
      : sql`select ${qualified} from ${this.#table} limit 1`;
    const output = sql.join(
      pk.map((col) => sql.identifier(col.name)),
      sql.raw(", "),
    );
    const first = pk.at(0);
    const target =
      pk.length === 1 && first ? sql`${first}` : sql`(${qualified})`;
    return sql`${target} in (select ${output} from (${inner}) as picked)`;
  }

  /**
   * Vrai si le critère fixe chaque colonne de la PK par une égalité à une
   * valeur (ni `null`, ni opérateur, ni branche de `$or`) — l'unicité de la
   * PK garantit alors « au plus une ligne » sans sous-requête.
   *
   * @param pk - colonnes de la PK (au plus 31 : masque de bits).
   * @param criteria - critère portable de la mutation.
   */
  #pinsPrimaryKey(pk: DrizzleColumn[], criteria?: Criteria<T>): boolean {
    if (criteria === undefined || pk.length > 31) {
      return false;
    }
    // `Object.entries`, comme `#where` : une clé HÉRITÉE ne doit pas compter
    // comme fixée alors que le WHERE ne la porte pas — l'UPDATE toucherait
    // alors plusieurs lignes.
    let pinned = 0;
    for (const [field, value] of Object.entries(criteria)) {
      if (
        field === "$or" ||
        value === null ||
        value === undefined ||
        isFieldOperators(value)
      ) {
        continue;
      }
      const col = this.#col(this.#table, field);
      const i = col === undefined ? -1 : pk.indexOf(col);
      if (i !== -1) {
        pinned |= 1 << i;
      }
    }
    return pinned === (1 << pk.length) - 1;
  }

  /**
   * Lignes affectées, normalisé par driver : better-sqlite3 `{changes}` /
   * pg `{rowCount}` / mysql2 tuple `[ResultSetHeader{affectedRows}, fields]`.
   */
  #affected(
    result: { changes?: number; rowCount?: number | null } | readonly unknown[],
  ): number {
    if (Array.isArray(result)) {
      const header = result[0] as { affectedRows?: number } | undefined;
      return header?.affectedRows ?? 0;
    }
    const r = result as { changes?: number; rowCount?: number | null };
    return r.changes ?? r.rowCount ?? 0;
  }

  /** Tronque + redacte un SQL paramétré pour l'affichage (jamais de valeur). */
  #safeSql(builder: ProfiledQuery<unknown>): string {
    // `statement`, pas `sql` : ce fichier importe le constructeur de fragments
    // `sql` de drizzle (utilisé par `#firstRowPredicate`) — un `sql` local le
    // masquerait, et un futur `sql`…` écrit ici échouerait sans raison lisible.
    let statement: string;
    try {
      statement = builder.toSQL().sql;
    } catch {
      statement = "<drizzle query>";
    }
    return redactSecrets(
      statement.length > 2000 ? `${statement.slice(0, 2000)}…` : statement,
    );
  }

  /**
   * Tap dev-only : exécute le builder en mesurant la durée, alimente **deux**
   * sondes complémentaires (sans surcoût quand les deux sont inactives) :
   *  1. **profiler par-requête** (buffer de scope ALS, debug bar) — capture le
   *     SQL paramétré de CHAQUE requête tracée ;
   *  2. **flux ORM agrégé** ({@link queryFlowMonitor}, process-wide) — compte le
   *     débit + la latence ; n'extrait le SQL que sur le chemin **lent** (rare).
   *
   * POURQUOI lecture directe de l'ALS (≠ tap par-requête d'un autre ORM) :
   * `better-sqlite3` est **synchrone**, sans pool → l'ALS reste valide pendant
   * `await builder`. Les deux drapeaux sont lus **avant toute allocation** →
   * coût nul quand rien n'observe (prod, bancs de charge hors kernel).
   *
   * Sécurité : `toSQL()` renvoie le SQL **paramétré** (placeholders `?`, jamais
   * les valeurs) → credentials hors texte ; `redactSecrets` en défense en profondeur.
   *
   * @param builder - requête Drizzle (thenable + `toSQL()`).
   * @returns le résultat de la requête.
   */
  async #prof<R>(builder: ProfiledQuery<R>): Promise<R> {
    if (!RequestContext.get()?.queries && !queryFlowMonitor.enabled) {
      return builder;
    }
    // Les closures ne sont allouées QUE sur le chemin observé (dev) — et
    // `#safeSql` (toSQL) n'est payé que si une sonde consomme le texte.
    return this.#measure(
      () => builder,
      () => this.#safeSql(builder),
    );
  }

  /**
   * Tap des `SELECT` préparés — même contrat que {@link DrizzleRepository.#prof}
   * (mêmes deux sondes, mêmes drapeaux), le SQL redacté étant ici précalculé à
   * la construction de l'entrée (zéro `toSQL()` par requête).
   */
  async #profPrepared(
    entry: IPreparedSelectEntry,
    params: Record<string, unknown>,
  ): Promise<Record<string, unknown>[]> {
    if (!RequestContext.get()?.queries && !queryFlowMonitor.enabled) {
      return entry.prepared.execute(params);
    }
    return this.#measure(
      () => entry.prepared.execute(params),
      () => entry.sqlSafe,
    );
  }

  /**
   * Cœur de mesure partagé des deux taps : exécute, chronomètre, alimente le
   * flux agrégé ({@link queryFlowMonitor} — texte SQL sur le chemin lent
   * seulement) et le buffer par-requête (ALS, debug bar). N'est appelé QUE
   * quand une sonde est active — il peut donc relire les deux drapeaux sans
   * coût pour le chemin nominal.
   */
  async #measure<R>(
    run: () => PromiseLike<R>,
    sqlSafe: () => string,
  ): Promise<R> {
    const buf = RequestContext.get()?.queries;
    const flow = queryFlowMonitor.enabled;
    const start = performance.now();
    const result = await run();
    const durationMs = performance.now() - start;
    if (flow) {
      const statement =
        durationMs >= queryFlowMonitor.slowMs ? sqlSafe() : undefined;
      queryFlowMonitor.record(this.#connector, durationMs, statement);
    }
    if (buf) {
      buf.push({
        sql: sqlSafe(),
        startMs: start,
        durationMs,
        rows: Array.isArray(result) ? result.length : undefined,
        connector: "drizzle",
      });
    }
    return result;
  }

  /** Vrai pour un décimal que SQLite range en TEXT (ordre à lire en nombre). */
  #textDecimal(col: DrizzleColumn): boolean {
    return this.#dialect === "sqlite" && isTextDecimal(col);
  }

  /**
   * Prédicat d'une comparaison — UNE traduction pour le chemin direct et le
   * chemin préparé. Une comparaison d'ORDRE sur un décimal SQLite compare des
   * nombres : en texte, `"9.5" > "50"` et `"100" < "50"`.
   */
  #compare(
    [, compare, ordering]: Comparison,
    col: DrizzleColumn,
    right: SQLWrapper,
  ): SQL {
    return ordering && this.#textDecimal(col)
      ? compare(numericOperand(col), numericOperand(right))
      : compare(col, right);
  }

  /** Terme d'`ORDER BY` — numérique sur un décimal SQLite, comme `#compare`. */
  #orderTerm([field, dir]: [string, "ASC" | "DESC"]): SQL {
    const col = this.#requireCol(field);
    const term = this.#textDecimal(col) ? numericOperand(col) : col;
    return dir === "DESC" ? desc(term) : asc(term);
  }

  /** Empile les conditions d'un objet d'opérateurs riches sur une colonne. */
  #pushOperators(
    conds: SQL[],
    col: DrizzleColumn,
    ops: FieldOperators<unknown>,
  ): void {
    for (const comparison of COMPARISONS) {
      const value = ops[comparison[0]];
      if (value !== undefined) {
        conds.push(this.#compare(comparison, col, sql.param(value, col)));
      }
    }
    if (ops.$in !== undefined) conds.push(inArray(col, [...ops.$in]));
    if (ops.$nin !== undefined) conds.push(notInArray(col, [...ops.$nin]));
    // `LIKE … ESCAPE '\'` plutôt que le `like()` de Drizzle, qui n'émet aucune
    // clause : sans elle, un motif portant un antislash se comporte de trois
    // façons selon le moteur (cf `likeCond`).
    if (ops.$like !== undefined) {
      conds.push(likeCond(this.#dialect, sql`${col}`, ops.$like));
    }
    // `!== undefined` et pas de test de vérité : `$null: false` = IS NOT NULL.
    if (ops.$null !== undefined) {
      conds.push(ops.$null ? isNull(col) : isNotNull(col));
    }
  }

  /** Traduit un critère portable en expression `WHERE` Drizzle (ou `undefined`). */
  #where(criteria?: Criteria<T>): SQL | undefined {
    if (!criteria) {
      return undefined;
    }
    const conds: SQL[] = [];
    for (const [field, value] of Object.entries(criteria)) {
      // Disjonction : chaque branche est un critère complet, traduit par la même
      // fonction (donc les opérateurs riches et le `IS NULL` y valent aussi).
      // 🔴 Logique booléenne, pas commodité : une disjonction VIDE est FAUSSE
      // (aucune ligne) — un `$or` bâti sur une liste d'appartenance vide
      // (équipes, droits) rendait jusqu'ici TOUTE la table. Une branche vide
      // est VRAIE : la disjonction entière l'est, elle ne pose rien.
      if (field === "$or") {
        if (!Array.isArray(value)) {
          throw new Error(
            `DrizzleRepository(${getTableName(this.#table)}): $or attend un tableau de critères.`,
          );
        }
        if (value.length === 0) {
          conds.push(sql`1 = 0`);
          continue;
        }
        // Une branche vide (`undefined`) rend la disjonction VRAIE : on cesse
        // de traduire les suivantes, rien n'est posé.
        const branches: SQL[] = [];
        let alwaysTrue = false;
        for (const branch of value) {
          const clause = this.#where(branch as Criteria<T>);
          if (clause === undefined) {
            alwaysTrue = true;
            break;
          }
          branches.push(clause);
        }
        const [first, ...rest] = branches;
        if (!alwaysTrue && first !== undefined) {
          conds.push(combine(or, first, rest));
        }
        continue;
      }
      const col = this.#requireCol(field);
      if (isFieldOperators(value)) {
        this.#pushOperators(conds, col, value);
      } else if (value === null) {
        // `IS NULL`, jamais `eq(col, null)` : en SQL une égalité à NULL est
        // toujours FAUSSE → le filtre disparaissait en silence (0 ligne, sans
        // erreur), au lieu de matcher les colonnes vides. Même contrat que
        // Mongoose. Équivaut à `{ champ: { $null: true } }`.
        conds.push(isNull(col));
      } else {
        conds.push(eq(col, value));
      }
    }
    if (conds.length === 0) {
      return undefined;
    }
    return conds.length === 1 ? conds[0] : and(...conds);
  }

  /**
   * FORME d'un `SELECT` mémoïsable + valeurs à binder, ou `null` si la requête
   * doit rester sur le chemin non préparé.
   *
   * La forme = ce qui décide du TEXTE SQL : champs du critère dans l'ordre
   * (un `null` y est marqué à part — `IS NULL` n'est pas paramétrable), tri,
   * présence de limit/offset. Les VALEURS n'en font jamais partie : elles
   * deviennent des placeholders (`p<i>`, `lim`, `off`) bindés à l'exécution.
   *
   * Les comparaisons scalaires ({@link COMPARISONS}) et `$null` entrent dans la
   * forme : la COMBINAISON d'opérateurs d'un champ fait partie de la clé, leurs
   * valeurs deviennent des placeholders `p<i>$<op>`. C'est le chemin des
   * lectures bornées dans le temps (`expiresAt: { $gt: now }` — la révocation
   * des jetons, lue à chaque requête authentifiée).
   *
   * `$in` y entre aussi quand sa liste est non vide et courte : sa CARDINALITÉ
   * fait partie de la clé (`$in<n>`), ses valeurs deviennent `p<i>$in<k>`.
   * C'est le chemin de la relecture d'une page par identifiants (liste des
   * utilisateurs : ~320 µs reconstruits à chaque requête, ~100 µs préparée).
   *
   * Repli (`null`) par construction : `$or`, `$nin`, `$in` vide ou long (le
   * SQL suit la cardinalité), `$like` (clause d'échappement propre au dialecte), valeur
   * `undefined` (le chemin actuel la rejette, même contrat), transaction
   * (cf ctor), cache plein ({@link PREPARED_CACHE_MAX}).
   */
  #selectShape(
    criteria?: Criteria<T>,
    options?: ReadOptions,
  ): { key: string; params: Record<string, unknown>; hasIn: boolean } | null {
    let key = "";
    let hasIn = false;
    const params: Record<string, unknown> = {};
    if (criteria) {
      let i = 0;
      for (const [field, value] of Object.entries(criteria)) {
        if (field === "$or" || value === undefined) {
          return null;
        }
        if (isFieldOperators(value)) {
          // Les comparaisons et `$null` entrent dans la forme ; `$in`/`$nin`/
          // `$like` restent sur le chemin direct (repli `null`).
          let ops = "";
          for (const op in value) {
            if (!PREPARABLE_OPERATORS.has(op)) {
              return null;
            }
          }
          for (const [op] of COMPARISONS) {
            const operand = value[op];
            if (operand !== undefined) {
              ops += op;
              params[`p${i}${op}`] = operand;
            }
          }
          const list = value.$in;
          if (list !== undefined) {
            if (list.length === 0 || list.length > PREPARED_IN_MAX_VALUES) {
              return null;
            }
            ops += `$in${list.length}`;
            for (let k = 0; k < list.length; k++) {
              params[`p${i}$in${k}`] = list[k];
            }
            hasIn = true;
          }
          // La VALEUR de `$null` décide du texte (IS NULL / IS NOT NULL) :
          // elle appartient à la forme, jamais aux paramètres.
          if (value.$null !== undefined) {
            ops += value.$null ? "$null1" : "$null0";
          }
          key += `${field}\x04${ops}\x00`;
          i++;
          continue;
        }
        if (value === null) {
          key += `${field}\x01\x00`;
        } else {
          key += `${field}\x00`;
          params[`p${i}`] = value;
        }
        i++;
      }
    }
    if (options?.order?.length) {
      key += "\x02";
      for (const [field, dir] of options.order) {
        key += `${field}\x03${dir}\x00`;
      }
    }
    // La projection décide des colonnes du texte SQL : elle appartient à la
    // forme, sinon deux lectures du même critère partageraient une requête.
    if (options?.select !== undefined) {
      key += "\x05";
      for (const field of options.select) {
        key += `${field}\x00`;
      }
    }
    if (options?.limit !== undefined) {
      key += "L";
      params["lim"] = options.limit;
    }
    if (options?.offset !== undefined) {
      key += "O";
      params["off"] = options.offset;
    }
    return { key, params, hasIn };
  }

  /**
   * Début du `SELECT` : toutes les colonnes, ou celles de la projection.
   * Chemin préparé et chemin direct passent tous deux par ici — une projection
   * honorée par l'un et pas par l'autre ne se verrait qu'en transaction.
   *
   * @throws UnknownCriteriaField si un champ projeté est inconnu de la table.
   */
  #selectFrom(select: readonly string[] | undefined) {
    if (select === undefined) {
      return this.#db.select().from(execTable(this.#table)).$dynamic();
    }
    const columns: Record<string, SQLiteColumn> = {};
    for (const field of select) {
      // `#requireCol` nomme le champ inconnu comme un critère ou un tri le
      // ferait ; `tableColumn` rend la colonne sous le type que `select` exige.
      this.#requireCol(field);
      columns[field] = tableColumn(this.#table, field);
    }
    return this.#db.select(columns).from(execTable(this.#table)).$dynamic();
  }

  /**
   * Construit puis PRÉPARE le `SELECT` d'une forme — même composition que le
   * chemin non préparé de {@link DrizzleRepository.#runSelect}, les valeurs
   * remplacées par `sql.placeholder()`. Payé UNE fois par forme :
   * - sqlite : le statement natif better-sqlite3 est compilé ici et réutilisé
   *   (`client.prepare` dans le `prepareQuery` du driver) ;
   * - postgres : requête NOMMÉE node-postgres → plan caché par connexion du
   *   pool (le nom, unique par process, est exigé par `prepare(name)`) ;
   * - mysql : drizzle passe par `client.query()` (jamais de prepare protocole)
   *   → le gain se limite à ne plus refaire `sqlToQuery` à chaque requête.
   */
  #buildPreparedSelect(
    criteria?: Criteria<T>,
    options?: ReadOptions,
  ): IPreparedSelectEntry {
    let query = this.#selectFrom(options?.select);
    if (criteria) {
      const conds: SQL[] = [];
      let i = 0;
      for (const [field, value] of Object.entries(criteria)) {
        const col = this.#requireCol(field);
        if (isFieldOperators(value)) {
          // Même table et même ordre que `#pushOperators` — la forme a déjà
          // écarté tout opérateur hors de `PREPARABLE_OPERATORS`.
          for (const comparison of COMPARISONS) {
            const op = comparison[0];
            if (value[op] !== undefined) {
              conds.push(
                this.#compare(
                  comparison,
                  col,
                  sql.param(sql.placeholder(`p${i}${op}`), col),
                ),
              );
            }
          }
          // Même place que dans `#pushOperators` (après les comparaisons) ;
          // chaque valeur encodée par la colonne, comme `inArray` le fait.
          const list = value.$in;
          if (list !== undefined) {
            conds.push(
              inArray(
                col,
                list.map((_, k) =>
                  sql.param(sql.placeholder(`p${i}$in${k}`), col),
                ),
              ),
            );
          }
          if (value.$null !== undefined) {
            conds.push(value.$null ? isNull(col) : isNotNull(col));
          }
          i++;
          continue;
        }
        // `sql.param(placeholder, col)` et JAMAIS `eq(col, placeholder)` nu :
        // `bindIfParam` EXCLUT les Placeholder du wrapping Param, donc le nu
        // serait résolu SANS le `mapToDriverValue` de la colonne (un array json
        // partirait brut au driver — RangeError better-sqlite3, vu rouge). Le
        // Param enveloppant force la branche encodée de `fillPlaceholders`.
        conds.push(
          value === null
            ? isNull(col)
            : eq(col, sql.param(sql.placeholder(`p${i}`), col)),
        );
        i++;
      }
      if (conds.length > 0) {
        query = query.where(conds.length === 1 ? conds[0] : and(...conds));
      }
    }
    if (options?.order?.length) {
      query = query.orderBy(
        ...options.order.map((entry) => this.#orderTerm(entry)),
      );
    }
    if (options?.limit !== undefined) {
      query = query.limit(
        this.#dialect === "sqlite"
          ? sqliteLimit(sql.placeholder("lim"))
          : sql.placeholder("lim"),
      );
    } else if (options?.offset !== undefined && this.#dialect === "sqlite") {
      // Mêmes hacks OFFSET-sans-LIMIT que le chemin non préparé (cf #runSelect).
      query = query.limit(limitFragment(sql`-1`));
    } else if (options?.offset !== undefined && this.#dialect === "mysql") {
      query = query.limit(Number.MAX_SAFE_INTEGER);
    }
    if (options?.offset !== undefined) {
      query = query.offset(sql.placeholder("off"));
    }
    const sqlSafe = this.#safeSql(query);
    // `prepare()` diverge selon le moteur : PostgreSQL NOMME la requête (préparée
    // une fois par connexion, côté serveur), SQLite et MySQL ne prennent rien.
    // Le builder se reconnaît à sa classe — un fait constaté, pas une
    // conversion : `tsc` vérifie chaque branche contre la signature réelle.
    // Vue élargie à `object` : le type SQLite et le type PG ne se croisent pas.
    const name = `nf_ps_${++preparedNameSeq}`;
    const builder: object = query;
    const prepared: IPreparedSelect = isPgSelect(builder)
      ? builder.prepare(name)
      : query.prepare();
    return { prepared, sqlSafe };
  }

  /**
   * Entrée préparée d'un `SELECT` + valeurs à binder, ou `null` (repli chemin
   * non préparé). C'est LE remède au goulot mesuré du cycle ORM : drizzle
   * refabriquait (`build` ~39 % du CPU du chemin read) et re-préparait (~9 %)
   * la MÊME requête à chaque requête HTTP — la forme ne changeait jamais, seules
   * les valeurs bindées changeaient.
   */
  #preparedSelect(
    criteria?: Criteria<T>,
    options?: ReadOptions,
  ): {
    key: string;
    entry: IPreparedSelectEntry;
    params: Record<string, unknown>;
  } | null {
    if (this.#transactional) {
      return null;
    }
    const shape = this.#selectShape(criteria, options);
    if (shape === null) {
      return null;
    }
    let cache = this.#preparedSelects;
    cache ??= this.#preparedSelects = new Map();
    let entry = cache.get(shape.key);
    if (entry === undefined) {
      if (cache.size >= PREPARED_CACHE_MAX) {
        return null;
      }
      if (shape.hasIn) {
        if (this.#preparedInShapes >= PREPARED_IN_SHAPES_MAX) {
          return null;
        }
        this.#preparedInShapes++;
      }
      entry = this.#buildPreparedSelect(criteria, options);
      cache.set(shape.key, entry);
    }
    return { key: shape.key, entry, params: shape.params };
  }

  /**
   * Exécute le `SELECT` (critère + pagination + tri), retourne des objets plats.
   *
   * Point de passage UNIQUE des options de lecture pour cet adapter (`find` y mène,
   * `findOne` passe par `find`) : la garde sur `order` s'y pose donc une seule fois,
   * en amont des trois endroits qui construisent un `ORDER BY` — chemin préparé,
   * forme mémoïsée et chemin direct.
   *
   * @throws InvalidOrderOption si `options.order` n'est pas un tableau de couples.
   */
  async #runSelect(
    criteria?: Criteria<T>,
    options?: ReadOptions,
  ): Promise<Record<string, unknown>[]> {
    assertOrderOption(options?.order, getTableName(this.#table));
    assertSelectOption(
      options?.select,
      options?.relations,
      getTableName(this.#table),
    );
    const memo = this.#preparedSelect(criteria, options);
    if (memo !== null) {
      // Le plan périmé n'existe qu'en PostgreSQL, seul moteur qui NOMME ses
      // requêtes préparées côté serveur : SQLite les recompile seul, MySQL n'en
      // prépare aucune. Eux gardent le chemin nu — aucun `try`, aucun `await`
      // de plus sur une lecture qui se compte en microsecondes. En PostgreSQL,
      // la lecture paie déjà un aller-retour réseau.
      if (this.#dialect !== "postgres") {
        return this.#profPrepared(memo.entry, memo.params);
      }
      try {
        return await this.#profPrepared(memo.entry, memo.params);
      } catch (error) {
        if (!isStalePlanError(error)) throw error;
        // Une migration lancée à côté du serveur a changé le type d'une colonne
        // lue : PostgreSQL refuse le plan appris, sur chaque connexion du pool
        // qui l'avait. Reprise sous un NOM neuf — chaque connexion la réapprend
        // — et UNE seule nouvelle tentative : un second refus remonte.
        const fresh = this.#buildPreparedSelect(criteria, options);
        this.#preparedSelects?.set(memo.key, fresh);
        return this.#profPrepared(fresh, memo.params);
      }
    }
    let query = this.#selectFrom(options?.select);
    const where = this.#where(criteria);
    if (where) {
      query = query.where(where);
    }
    if (options?.order?.length) {
      query = query.orderBy(
        ...options.order.map((entry) => this.#orderTerm(entry)),
      );
    }
    if (options?.limit !== undefined) {
      query = query.limit(
        this.#dialect === "sqlite" ? sqliteLimit(options.limit) : options.limit,
      );
    } else if (options?.offset !== undefined && this.#dialect === "sqlite") {
      // SQLite : OFFSET exige un LIMIT → `-1` = illimité quand seul l'offset
      // est posé. PG accepte OFFSET seul (et REJETTE `LIMIT -1`) → rien à poser.
      // ⚠️ En FRAGMENT SQL : drizzle 0.45 IGNORE silencieusement un `limit(-1)`
      // NUMÉRIQUE (émet `OFFSET` seul → SqliteError) — bug attrapé par le banc
      // de contrat 3-dialectes, jamais vu avant car ce chemin n'était couvert
      // qu'en PG (où rien n'est posé).
      query = query.limit(limitFragment(sql`-1`));
    } else if (options?.offset !== undefined && this.#dialect === "mysql") {
      // MySQL : OFFSET exige aussi un LIMIT ; le sentinel documenté (2^64-1)
      // n'est pas représentable en double JS → MAX_SAFE_INTEGER (2^53-1),
      // illimité en pratique et transmis exact par le paramètre bindé.
      query = query.limit(Number.MAX_SAFE_INTEGER);
    }
    if (options?.offset !== undefined) {
      query = query.offset(options.offset);
    }
    return this.#prof(query);
  }

  /**
   * Lit les lignes d'une table CIBLE d'eager-load, sans ses champs privés.
   *
   * La colonne privée n'est pas retirée après coup : elle n'est jamais LUE, si
   * bien qu'aucun chemin (sérialisation, journal, profiler) ne peut la porter.
   */
  #targetRows(
    rel: DrizzleResolvedRelation,
    where: SQL,
  ): Promise<Record<string, unknown>[]> {
    const target = execTable(rel.targetTable);
    return rel.selection === null
      ? this.#prof(this.#db.select().from(target).where(where))
      : this.#prof(this.#db.select(rel.selection).from(target).where(where));
  }

  /** Eager-load manuel des relations déclarées (1 requête `IN (...)` par relation). */
  async #populate(
    rows: Record<string, unknown>[],
    relations: string[],
  ): Promise<void> {
    if (rows.length === 0) {
      return;
    }
    for (const name of relations) {
      const rel = this.#relations[name];
      if (!rel) {
        throw new Error(
          `DrizzleRepository(${name}): relation "${name}" non déclarée.`,
        );
      }
      if (rel.type === "one-to-many") {
        const parentIds = rows.map((row) => row[rel.localKey]);
        const fkCol = this.#requireCol(rel.foreignKey, rel.targetTable);
        const children = await this.#targetRows(rel, inArray(fkCol, parentIds));
        const byParent = new Map<unknown, Record<string, unknown>[]>();
        for (const child of children) {
          // Ligne d'une table résolue au runtime : la valeur n'a pas de type
          // statique, elle ne sert que de clé de regroupement.
          const key: unknown = child[rel.foreignKey];
          const bucket = byParent.get(key);
          if (bucket) {
            bucket.push(child);
          } else {
            byParent.set(key, [child]);
          }
        }
        for (const row of rows) {
          row[name] = byParent.get(row[rel.localKey]) ?? [];
        }
      } else {
        // many-to-one / one-to-one : FK sur la source, lookup par PK de la cible.
        const fkValues = rows
          .map((row) => row[rel.foreignKey])
          .filter((value) => value !== null && value !== undefined);
        const idCol = this.#requireCol(rel.targetKey, rel.targetTable);
        const parents =
          fkValues.length > 0
            ? await this.#targetRows(rel, inArray(idCol, fkValues))
            : [];
        const byId = new Map(parents.map((p) => [p[rel.targetKey], p]));
        for (const row of rows) {
          row[name] = byId.get(row[rel.foreignKey]) ?? null;
        }
      }
    }
  }

  find<K extends keyof T & string>(
    criteria: Criteria<T> | undefined,
    options: RepositorySelectOptions<K>,
  ): Promise<Pick<T, K>[]>;
  find(criteria?: Criteria<T>, options?: RepositoryReadOptions): Promise<T[]>;
  async find(criteria?: Criteria<T>, options?: ReadOptions): Promise<T[]> {
    const rows = await this.#runSelect(criteria, options);
    if (options?.relations?.length) {
      await this.#populate(rows, options.relations);
    }
    return rows as T[];
  }

  async findOne(
    criteria: Criteria<T>,
    options?: RepositoryReadOptions,
  ): Promise<T | null> {
    const rows = await this.find(criteria, { ...options, limit: 1 });
    return rows[0] ?? null;
  }

  async create(data: Partial<T>): Promise<T> {
    if (this.#dialect === "mysql") {
      const rows = await this.#mysqlInsertReturning([data]);
      return rows[0] as T;
    }
    const rows = await this.#prof(
      this.#db
        .insert(execTable(this.#table))
        .values(data as Record<string, unknown>)
        .returning(),
    );
    return rows[0] as T;
  }

  async createMany(data: Partial<T>[]): Promise<T[]> {
    if (data.length === 0) {
      return []; // no-op : pas d'INSERT à 0 ligne (drizzle/SQL le rejetteraient).
    }
    if (this.#dialect === "mysql") {
      return (await this.#mysqlInsertReturning(data)) as T[];
    }
    const rows = await this.#prof(
      this.#db
        .insert(execTable(this.#table))
        .values(data as Record<string, unknown>[])
        .returning(),
    );
    return rows as T[];
  }

  async updateOne(criteria: Criteria<T>, data: Partial<T>): Promise<T | null> {
    if (this.#dialect === "mysql") {
      return this.#mysqlUpdateOneReturning(data, criteria);
    }
    // Atomique : UPDATE … WHERE <pickOne> RETURNING.
    // - une SEULE requête → pas de relecture (qui renverrait null à tort si le
    //   critère porte sur un champ modifié — bug B1) ;
    // - `#pickOne` garantit « au plus une » ligne via la PK découverte (forme
    //   portable sqlite/pg/mysql — cf. sa doc) ;
    // - RETURNING rend la ligne réellement persistée.
    const pick = this.#pickOne(criteria);
    const rows = await this.#prof(
      this.#db
        .update(execTable(this.#table))
        .set(data as Record<string, unknown>)
        .where(pick)
        .returning(),
    );
    return (rows[0] as T) ?? null;
  }

  /**
   * Traduit le `update` d'un upsert en deux vues : ce qu'on ÉCRIT à l'insertion
   * (valeurs brutes) et ce qu'on ré-applique au conflit (`SET`), où les
   * {@link UpdateOperators} deviennent une expression du dialecte.
   *
   * `$max`/`$min` → `MAX(col, ?)` en sqlite, `GREATEST/LEAST(col, ?)` en
   * postgres/mysql : `col` y désigne la valeur EXISTANTE, et la valeur proposée
   * est bindée — PAR LA COLONNE, comme une comparaison : elle prend la forme
   * que la colonne écrit (décimal canonique, instant encodé). Un décimal SQLite
   * est du TEXT : il se compare en nombre (`textDecimalExtreme`), jamais en
   * alphabet. À l'insertion il n'y a rien à comparer → valeur brute.
   */
  #writeSet(update: UpdateData<T>): {
    set: Record<string, unknown>;
    values: Record<string, unknown>;
  } {
    const set: Record<string, unknown> = {};
    const values: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(update)) {
      if (!isUpdateOperators(value)) {
        set[field] = value;
        values[field] = value;
        continue;
      }
      const col = this.#requireCol(field);
      // `sql.raw` sur une constante INTERNE (jamais une entrée appelante) : le
      // nom de fonction n'est pas paramétrable en SQL. La valeur, elle, est bindée.
      const apply = (keep: "max" | "min", v: unknown): void => {
        // MySQL compare `GREATEST(décimal, chaîne)` en CHAÎNES (MariaDB en
        // nombres) : la valeur liée y reprend le type de la colonne.
        const shape = this.#dialect === "mysql" ? decimalShapeOf(col) : null;
        const proposed =
          shape === null
            ? sql.param(v, col)
            : sql`CAST(${sql.param(v, col)} AS ${mysqlDecimalType(shape)})`;
        if (this.#textDecimal(col)) {
          set[field] = textDecimalExtreme(col, proposed, keep);
        } else {
          const sqlite = this.#dialect === "sqlite";
          const fn =
            keep === "max"
              ? sqlite
                ? "MAX"
                : "GREATEST"
              : sqlite
                ? "MIN"
                : "LEAST";
          set[field] = sql`${sql.raw(fn)}(${col}, ${proposed})`;
        }
        values[field] = v;
      };
      if (value.$max !== undefined) apply("max", value.$max);
      if (value.$min !== undefined) apply("min", value.$min);
    }
    return { set, values };
  }

  async upsert(
    criteria: Criteria<T>,
    update: UpdateData<T>,
    insertOnly?: Partial<T>,
  ): Promise<T> {
    // Une SEULE requête : INSERT … ON CONFLICT(<criteria>) DO UPDATE SET <update>
    // RETURNING. Remplace le findOne+(update|create) = 2 round-trips + une race
    // insert/update. `target` = colonnes de conflit (clé unique) ; `set` ne
    // ré-applique QUE `update` → les champs insert-only (ex. createdAt) ne sont
    // pas écrasés en cas de conflit. Le DO UPDATE est inconditionnel (MySQL
    // n'accepte pas de WHERE dessus) → une valeur qui ne doit pas régresser
    // passe par `$max`/`$min` (cf `#writeSet`), et ça reste 1 instruction.
    const target = Object.keys(criteria).map((field) => {
      const col = this.#requireCol(field);
      return col;
    });
    const write = this.#writeSet(update);
    const values = {
      ...(criteria as Record<string, unknown>),
      ...((insertOnly ?? {}) as Record<string, unknown>),
      ...write.values,
    };
    if (this.#dialect === "mysql") {
      // `ON DUPLICATE KEY UPDATE` (pas de `target` : MySQL arbitre sur TOUTES
      // les contraintes uniques) + relecture par les valeurs FINALES des
      // colonnes du critère (post-merge : `values[field]`) — pas de RETURNING.
      await this.#prof(
        (
          this.#db.insert(execTable(this.#table)).values(values) as unknown as {
            onDuplicateKeyUpdate(cfg: {
              set: Record<string, unknown>;
            }): ProfiledQuery<unknown>;
          }
        ).onDuplicateKeyUpdate({ set: write.set }),
      );
      const conds = target.map((col) => eq(col, values[col.name]));
      const rows = await this.#prof(
        this.#db
          .select()
          .from(execTable(this.#table))
          .where(conds.length === 1 ? conds[0] : and(...conds))
          .limit(1),
      );
      return rows[0] as T;
    }
    const rows = await this.#prof(
      this.#db
        .insert(execTable(this.#table))
        .values(values)
        .onConflictDoUpdate({
          // Vue d'exécution canonique (cf `execTable`) : le builder sqlite
          // exige ses colonnes ; les PgColumn y passent structurellement.
          target: target as SQLiteColumn[],
          set: write.set,
        })
        .returning(),
    );
    return rows[0] as T;
  }

  async updateMany(criteria: Criteria<T>, data: Partial<T>): Promise<number> {
    const where = this.#where(criteria);
    const builder = this.#db.update(execTable(this.#table)).set(data);
    const result = await this.#prof(where ? builder.where(where) : builder);
    return this.#affected(result);
  }

  /**
   * Terme `SET` d'un `increment` : `col + ?`, sauf pour un décimal du kit,
   * dont le delta est ramené à l'échelle (`decimalDelta`) puis ajouté
   * EXACTEMENT — en SQLite par `textDecimalIncrement` (le décimal y est du
   * TEXT), ailleurs par un `CAST` qui empêche le `number` lié de faire de la
   * somme un flottant (MySQL lie un DOUBLE).
   */
  #incrementTerm(col: DrizzleColumn, delta: number): SQL {
    const shape = decimalShapeOf(col);
    if (shape === null) return sql`${col} + ${delta}`;
    const exact = decimalDelta(shape, delta);
    switch (this.#dialect) {
      case "sqlite":
        return textDecimalIncrement(col, shape, exact);
      case "postgres":
        return sql`${col} + CAST(${exact} AS numeric)`;
      case "mysql":
        return sql`${col} + CAST(${exact} AS ${mysqlDecimalType(shape)})`;
    }
  }

  async increment(
    criteria: Criteria<T>,
    changes: Partial<Record<keyof T, number>>,
  ): Promise<T | null> {
    // Atomique : UPDATE … SET f = f + ? WHERE <pickOne> RETURNING.
    // Le delta est calculé côté SQL → pas de read-modify-write, donc pas de race
    // sur le compteur. Même garantie « au plus une + 0 relecture » qu'updateOne.
    const setObj: Record<string, SQL> = {};
    for (const [field, delta] of Object.entries(changes)) {
      // Un champ posé à `undefined` n'est pas un delta (le type n'admet que `number`).
      if (typeof delta !== "number") continue;
      setObj[field] = this.#incrementTerm(this.#requireCol(field), delta);
    }
    if (this.#dialect === "mysql") {
      return this.#mysqlUpdateOneReturning(setObj, criteria);
    }
    const pick = this.#pickOne(criteria);
    const rows = await this.#prof(
      this.#db
        .update(execTable(this.#table))
        .set(setObj)
        .where(pick)
        .returning(),
    );
    return (rows[0] as T) ?? null;
  }

  async delete(criteria: Criteria<T>): Promise<number> {
    const where = this.#where(criteria);
    const builder = this.#db.delete(execTable(this.#table));
    const result = await this.#prof(where ? builder.where(where) : builder);
    return this.#affected(result);
  }

  async deleteOne(criteria: Criteria<T>): Promise<boolean> {
    if (this.#dialect === "mysql") {
      return (await this.#mysqlDeleteOneReturning(criteria)) !== null;
    }
    const rows = await this.#deleteOneReturning(criteria);
    return rows.length > 0;
  }

  async findOneAndDelete(criteria: Criteria<T>): Promise<T | null> {
    if (this.#dialect === "mysql") {
      return this.#mysqlDeleteOneReturning(criteria);
    }
    const rows = await this.#deleteOneReturning(criteria);
    return (rows[0] as T) ?? null;
  }

  /** DELETE atomique d'AU PLUS une ligne (PK via `#pickOne`), RETURNING la ligne. */
  async #deleteOneReturning(
    criteria: Criteria<T>,
  ): Promise<Record<string, unknown>[]> {
    const pick = this.#pickOne(criteria);
    return this.#prof(
      this.#db.delete(execTable(this.#table)).where(pick).returning(),
    );
  }

  // ── Chemins MySQL (pas de RETURNING) ──────────────────────────────────────
  // MySQL ne renvoie jamais les lignes d'un INSERT/UPDATE/DELETE : les verbes
  // « qui rendent la ligne » se décomposent en (SELECT cible par critère) →
  // (mutation bornée par PK, critère RE-VÉRIFIÉ dans le WHERE — une course
  // perdue rend 0 ligne affectée → null, jamais une mutation d'une ligne qui ne
  // matche plus) → (relecture par PK). 2-3 round-trips au lieu d'1 : le prix du
  // dialecte, payé UNIQUEMENT en mysql (sqlite/pg gardent le chemin RETURNING).

  /** PK obligatoire en mysql (les verbes re-SELECTent par PK). Fail-loud sinon. */
  #requirePk(verb: string): DrizzleColumn[] {
    const pk = this.#pkColumns();
    if (!pk) {
      throw new Error(
        `DrizzleRepository(${getTableName(this.#table)}): "${verb}" on mysql ` +
          `requires a declared primary key (no RETURNING → rows are re-read by PK).`,
      );
    }
    return pk;
  }

  /** WHERE d'égalité sur la PK (valeurs plates lues par nom de colonne). */
  #pkWhere(pk: DrizzleColumn[], values: Record<string, unknown>): SQL {
    const [first, ...rest] = pk.map((col) => eq(col, values[col.name]));
    if (first === undefined) {
      throw new Error(
        `DrizzleRepository(${getTableName(this.#table)}): no primary key to target.`,
      );
    }
    return combine(and, first, rest);
  }

  /** SELECT d'UNE ligne par valeurs de PK (relecture post-mutation mysql). */
  async #selectByPk(
    pk: DrizzleColumn[],
    values: Record<string, unknown>,
  ): Promise<Record<string, unknown> | null> {
    const rows = await this.#prof(
      this.#db
        .select()
        .from(execTable(this.#table))
        .where(this.#pkWhere(pk, values))
        .limit(1),
    );
    return rows[0] ?? null;
  }

  /** Valeurs de PK d'une ligne cible, après application d'un `set` éventuel
   *  (un set qui réécrit une colonne PK avec une VALEUR plate est honoré ;
   *  les fragments SQL — increment — retombent sur la valeur d'origine). */
  #finalPkValues(
    pk: DrizzleColumn[],
    target: Record<string, unknown>,
    set?: Record<string, unknown>,
  ): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const col of pk) {
      const v = set?.[col.name];
      out[col.name] =
        v !== undefined && (typeof v !== "object" || v === null)
          ? v
          : target[col.name];
    }
    return out;
  }

  /** UPDATE mysql « au plus une, ligne rendue » : cible par critère → UPDATE
   *  borné PK + critère re-vérifié → relecture par PK. */
  async #mysqlUpdateOneReturning(
    set: Record<string, unknown>,
    criteria: Criteria<T>,
  ): Promise<T | null> {
    const pk = this.#requirePk("updateOne");
    const where = this.#where(criteria);
    const target = (await this.#runSelect(criteria, { limit: 1 })).at(0);
    if (!target) {
      return null;
    }
    const pkCond = this.#pkWhere(pk, target);
    const result = await this.#prof(
      this.#db
        .update(execTable(this.#table))
        .set(set)
        .where(where ? and(pkCond, where) : pkCond) as unknown as ProfiledQuery<
        readonly unknown[]
      >,
    );
    if (this.#affected(result) === 0) {
      return null; // course perdue : la cible ne matchait plus le critère.
    }
    return (await this.#selectByPk(
      pk,
      this.#finalPkValues(pk, target, set),
    )) as T | null;
  }

  /** DELETE mysql « au plus une, ligne rendue » : cible par critère → DELETE
   *  borné PK + critère re-vérifié → ligne lue rendue. */
  async #mysqlDeleteOneReturning(criteria: Criteria<T>): Promise<T | null> {
    const pk = this.#requirePk("deleteOne");
    const where = this.#where(criteria);
    const target = (await this.#runSelect(criteria, { limit: 1 })).at(0);
    if (!target) {
      return null;
    }
    const pkCond = this.#pkWhere(pk, target);
    const result = await this.#prof(
      this.#db
        .delete(execTable(this.#table))
        .where(where ? and(pkCond, where) : pkCond) as unknown as ProfiledQuery<
        readonly unknown[]
      >,
    );
    return this.#affected(result) > 0 ? (target as T) : null;
  }

  /** INSERT mysql, ligne(s) rendue(s) : `$returningId()` (PK générées côté JS
   *  par `$defaultFn` ou auto-increment) complété par les PK passées dans les
   *  données, puis relecture par PK (ordre d'insertion préservé). */
  async #mysqlInsertReturning(
    data: Record<string, unknown>[],
  ): Promise<Record<string, unknown>[]> {
    const pk = this.#requirePk("create");
    const ids = await this.#prof(
      (
        this.#db.insert(execTable(this.#table)).values(data) as unknown as {
          $returningId(): ProfiledQuery<Record<string, unknown>[]>;
        }
      ).$returningId(),
    );
    const out: Record<string, unknown>[] = [];
    for (let i = 0; i < data.length; i++) {
      const values: Record<string, unknown> = {};
      for (const col of pk) {
        values[col.name] = data[i]?.[col.name] ?? ids[i]?.[col.name];
      }
      const row = await this.#selectByPk(pk, values);
      if (!row) {
        throw new Error(
          `DrizzleRepository(${getTableName(this.#table)}): mysql insert ` +
            `succeeded but the row could not be re-read by primary key.`,
        );
      }
      out.push(row);
    }
    return out;
  }

  async count(criteria?: Criteria<T>): Promise<number> {
    const where = this.#where(criteria);
    const builder = this.#db
      .select({ value: count() })
      .from(execTable(this.#table))
      .$dynamic();
    const rows = (await this.#prof(
      where ? builder.where(where) : builder,
    )) as Array<{ value: unknown }>; // COUNT : chaîne possible (BIGINT)
    return Number(rows[0]?.value ?? 0);
  }

  /**
   * `COUNT(DISTINCT col)` natif — la déduplication reste dans le moteur, aucune
   * ligne n'est rapatriée. `COUNT(DISTINCT …)` ignore les `NULL` sur les trois
   * dialectes, ce qui donne au contrat sa sémantique sans clause supplémentaire.
   */
  async countDistinct(
    field: keyof T & string,
    criteria?: Criteria<T>,
  ): Promise<number> {
    const where = this.#where(criteria);
    const builder = this.#db
      .select({ value: countDistinct(this.#requireCol(field)) })
      .from(execTable(this.#table))
      .$dynamic();
    const rows = (await this.#prof(
      where ? builder.where(where) : builder,
    )) as Array<{ value: unknown }>; // COUNT : chaîne possible (BIGINT)
    return Number(rows[0]?.value ?? 0);
  }

  async exists(criteria: Criteria<T>): Promise<boolean> {
    const where = this.#where(criteria);
    let query = this.#db
      .select({ one: sql`1` })
      .from(execTable(this.#table))
      .$dynamic();
    if (where) {
      query = query.where(where);
    }
    query = query.limit(1);
    const rows = await this.#prof(query);
    return rows.length > 0;
  }

  withTransaction(tx: ITransaction): IRepository<T> {
    return new DrizzleRepository<T>(
      tx.getNative<DrizzleDb>(),
      this.#table,
      this.#relations,
      this.#connector,
      this.#dialect,
      true,
    );
  }
}
