import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { entityKind } from "drizzle-orm";
import type * as MySqlCore from "drizzle-orm/mysql-core";
import type { MySqlTable } from "drizzle-orm/mysql-core";
import type * as PgCore from "drizzle-orm/pg-core";
import type { PgSelectBase, PgTable } from "drizzle-orm/pg-core";
import type * as SqliteCore from "drizzle-orm/sqlite-core";
import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import type { SqlDialect } from "../../interfaces/IDrizzleConfig";

/**
 * Le module `drizzle-orm/<dialecte>-core` de chaque dialecte, tel que
 * {@link dialectCore} le rend.
 */
export interface IDialectCores {
  readonly sqlite: typeof SqliteCore;
  readonly postgres: typeof PgCore;
  readonly mysql: typeof MySqlCore;
}

const SPECIFIERS = {
  sqlite: "drizzle-orm/sqlite-core",
  postgres: "drizzle-orm/pg-core",
  mysql: "drizzle-orm/mysql-core",
} as const satisfies Record<SqlDialect, string>;

/** `entityKind` de la classe de table de chaque dialecte. */
const TABLE_KINDS = {
  sqlite: "SQLiteTable",
  postgres: "PgTable",
  mysql: "MySqlTable",
} as const satisfies Record<SqlDialect, string>;

/**
 * Genres que le module reconnaît SANS la classe, au-delà de la table : chacun
 * est CONSTATÉ au chargement du dialecte (export → `entityKind` attendu). Un
 * genre renommé par une version de drizzle-orm arrête ainsi le chargement en le
 * nommant, au lieu de rendre `isPgSelect` faux en silence.
 */
const PG_SELECT_KIND = "PgSelect";
const OTHER_KINDS: Readonly<
  Record<SqlDialect, Readonly<Record<string, string>>>
> = {
  sqlite: {},
  postgres: { PgSelectBase: PG_SELECT_KIND },
  mysql: {},
};

let requireModule: NodeJS.Require | null = null;
let sqliteCore: typeof SqliteCore | null = null;
let pgCore: typeof PgCore | null = null;
let mysqlCore: typeof MySqlCore | null = null;

/**
 * Charge à la première demande, puis rend, le module `drizzle-orm/<dialecte>-core`
 * d'UN dialecte — jamais les deux autres.
 *
 * **Pourquoi** : importer les trois dialectes coûte, sous Node 24, environ
 * 340 Mo de mémoire résidente et 1,7 s au démarrage de tout process qui monte
 * le module (Node relit le `package.json` de 179 Ko de drizzle-orm pour chaque
 * fichier chargé — corrigé par nodejs/node#66982 en 26.14). Une application
 * n'en emploie qu'un : celui de sa base.
 *
 * **Pourquoi synchrone** : `defineTable(spec).table(dialect)` est une API
 * publique synchrone, appelée n'importe quand par le code d'une application.
 * `require` d'un module ESM (Node ≥ 22.12) charge SANS attente et dans le MÊME
 * cache que `import` — la classe rendue est celle qu'importerait une entité de
 * l'application, ce que `is()` de Drizzle exige pour rester sur son chemin
 * rapide. Le spécificateur est résolu par `import.meta.resolve`, donc avec les
 * conditions ESM : jamais la copie CommonJS du paquet.
 *
 * @param dialect - dialecte du connecteur.
 * @returns le module du dialecte, mémoïsé.
 */
export function dialectCore(dialect: "sqlite"): typeof SqliteCore;
export function dialectCore(dialect: "postgres"): typeof PgCore;
export function dialectCore(dialect: "mysql"): typeof MySqlCore;
export function dialectCore(
  dialect: SqlDialect,
): typeof SqliteCore | typeof PgCore | typeof MySqlCore;
export function dialectCore(
  dialect: SqlDialect,
): typeof SqliteCore | typeof PgCore | typeof MySqlCore {
  switch (dialect) {
    case "sqlite":
      sqliteCore ??= loadCore("sqlite");
      return sqliteCore;
    case "postgres":
      pgCore ??= loadCore("postgres");
      return pgCore;
    case "mysql":
      mysqlCore ??= loadCore("mysql");
      return mysqlCore;
  }
}

/**
 * Charge un module ESM de façon synchrone, dans le cache de `import`.
 *
 * Deux mondes, un seul fichier :
 * - **ESM** (l'application) : `require` d'un chemin résolu par
 *   `import.meta.resolve`, donc la copie ESM du paquet, dans le cache de
 *   `import` ;
 * - **CommonJS** : `drizzle-kit` relit les fichiers d'entité par son propre
 *   esbuild, qui les transpile en CommonJS et VIDE `import.meta`. Le `require`
 *   du fichier y existe : il résout depuis le même endroit qu'un `import` et
 *   rend la copie CommonJS — celle que les entités relues reçoivent aussi.
 *
 * @param dialect - dialecte dont charger le module.
 * @returns l'espace de noms du module.
 * @throws Quand le module chargé n'est pas celui du dialecte.
 */
function loadCore<K extends SqlDialect>(dialect: K): IDialectCores[K] {
  const specifier = SPECIFIERS[dialect];
  let loaded: unknown;
  try {
    loaded = requireCore(specifier);
  } catch (error) {
    // `require` d'un module ESM dont un `import()` est ENCORE en vol (pilote ou
    // entité importés en parallèle) : Node refuse, avec une erreur qui ne dit
    // ni qui demande ni quoi faire.
    if (
      typeof error === "object" &&
      error !== null &&
      Reflect.get(error, "code") === "ERR_REQUIRE_ESM_RACE_CONDITION"
    ) {
      throw new Error(
        `[@nodefony/drizzle] « ${specifier} » est encore en cours d'import quand une table du dialecte ${dialect} est demandée (\`defineTable(…).table("${dialect}")\` ou connexion). Attendre la fin de cet \`import()\` avant — un import statique, ou un \`await import("${specifier}")\` placé AVANT le code qui bâtit les tables.`,
        { cause: error },
      );
    }
    throw error;
  }
  if (!isDialectCoreModule(loaded, dialect)) {
    throw new Error(
      `[@nodefony/drizzle] « ${specifier} » n'a pas rendu le module du dialecte ${dialect} : la version de drizzle-orm installée n'est pas celle que ce module connaît.`,
    );
  }
  return loaded;
}

/**
 * Charge un spécificateur de façon synchrone, par la voie du monde courant.
 *
 * @param specifier - sous-chemin de drizzle-orm.
 * @returns l'espace de noms chargé, non vérifié.
 * @throws Quand aucune voie de chargement synchrone n'existe.
 */
function requireCore(specifier: string): unknown {
  // Typé comme toujours présent, absent en réalité sous CommonJS.
  if (typeof import.meta.resolve === "function") {
    requireModule ??= createRequire(import.meta.url);
    // `import.meta.resolve` rend une URL ; `require` prend un CHEMIN natif
    // (sous Windows, `D:\…` lu comme une URL désignerait le protocole `d:`).
    return requireModule(fileURLToPath(import.meta.resolve(specifier)));
  }
  if (typeof require === "function") {
    // oxlint-disable-next-line typescript/no-require-imports -- relecture CommonJS de drizzle-kit : `import.meta` y est vide, le `require` du fichier est la seule résolution qui reste
    return require(specifier);
  }
  throw new Error(
    `[@nodefony/drizzle] impossible de charger « ${specifier} » : ni \`import.meta.resolve\` ni \`require\` dans ce contexte.`,
  );
}

/**
 * Constate qu'un module chargé est celui d'un dialecte : sa classe de table
 * porte le bon `entityKind`, chaque genre de `OTHER_KINDS` aussi, et il exporte
 * `getTableConfig`.
 *
 * @param value - module chargé.
 * @param dialect - dialecte attendu.
 * @returns `true` si `value` est le module de ce dialecte.
 */
function isDialectCoreModule<K extends SqlDialect>(
  value: unknown,
  dialect: K,
): value is IDialectCores[K] {
  if (typeof value !== "object" || value === null) {
    return false;
  }
  const kind = TABLE_KINDS[dialect];
  if (
    exportedKind(value, kind) !== kind ||
    typeof Reflect.get(value, "getTableConfig") !== "function"
  ) {
    return false;
  }
  for (const [name, expected] of Object.entries(OTHER_KINDS[dialect])) {
    if (exportedKind(value, name) !== expected) {
      return false;
    }
  }
  return true;
}

/**
 * Lit l'`entityKind` d'une classe exportée par un module.
 *
 * @param module - espace de noms du module.
 * @param name - nom de l'export.
 * @returns le genre, ou `undefined` si l'export n'est pas une classe.
 */
function exportedKind(module: object, name: string): unknown {
  const cls: unknown = Reflect.get(module, name);
  return typeof cls === "function" ? Reflect.get(cls, entityKind) : undefined;
}

/**
 * Dit si une valeur est une entité Drizzle d'un genre donné (`entityKind`),
 * SANS charger le module qui déclare ce genre.
 *
 * Même règle que la remontée de `is()` de Drizzle (chaîne des constructeurs,
 * `entityKind` hérité compris) — mais `is()` exige la CLASSE, donc le module du
 * dialecte : demander « est-ce une table MySQL ? » chargeait `mysql-core` pour
 * répondre non.
 *
 * @param value - valeur à examiner.
 * @param kind - `entityKind` attendu (`"PgTable"`, `"PgSelect"`…).
 * @returns `true` si un constructeur de la chaîne porte ce genre.
 */
export function isEntityOfKind(value: unknown, kind: string): boolean {
  if (value === null || typeof value !== "object") {
    return false;
  }
  let cls: unknown = Reflect.getPrototypeOf(value)?.constructor;
  while (typeof cls === "function") {
    if (Reflect.get(cls, entityKind) === kind) {
      return true;
    }
    cls = Reflect.getPrototypeOf(cls);
  }
  return false;
}

/**
 * Dit si une valeur est un `SELECT` PostgreSQL (`PgSelectBase`), sans charger
 * `pg-core`.
 *
 * @param value - requête construite.
 * @returns `true` si `value` est un `SELECT` PostgreSQL.
 */
export function isPgSelect(
  value: unknown,
): value is InstanceType<typeof PgSelectBase> {
  return isEntityOfKind(value, PG_SELECT_KIND);
}

/**
 * Dit si une valeur est une table Drizzle d'un dialecte, sans charger ce
 * dialecte.
 *
 * @param value - valeur à examiner.
 * @param dialect - dialecte attendu.
 * @returns `true` si `value` est une table de ce dialecte.
 */
export function isDialectTable(
  value: unknown,
  dialect: "sqlite",
): value is SQLiteTable;
export function isDialectTable(
  value: unknown,
  dialect: "postgres",
): value is PgTable;
export function isDialectTable(
  value: unknown,
  dialect: "mysql",
): value is MySqlTable;
export function isDialectTable(
  value: unknown,
  dialect: SqlDialect,
): value is SQLiteTable | PgTable | MySqlTable;
export function isDialectTable(
  value: unknown,
  dialect: SqlDialect,
): value is SQLiteTable | PgTable | MySqlTable {
  return isEntityOfKind(value, TABLE_KINDS[dialect]);
}
