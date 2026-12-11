import { getTableColumns, sql } from "drizzle-orm";
import type {
  PgBigInt53BuilderInitial,
  PgBooleanBuilderInitial,
  PgCharBuilderInitial,
  PgColumn,
  PgColumnBuilderBase,
  PgDateStringBuilderInitial,
  PgDoublePrecisionBuilderInitial,
  PgIntegerBuilderInitial,
  PgJsonbBuilderInitial,
  PgNumericBuilderInitial,
  PgSerialBuilderInitial,
  PgTable,
  PgTableExtraConfigValue,
  PgTextBuilderInitial,
  PgTimestampBuilderInitial,
  PgUUIDBuilderInitial,
  PgVarcharBuilderInitial,
  PgVectorBuilderInitial,
} from "drizzle-orm/pg-core";
import type {
  ColumnSpec,
  IDecimalColumn,
  IEnumColumn,
  IRefColumn,
  ITableSpec,
} from "./colKit.spec";
import {
  boundedForeignKeyName,
  boundedUniqueName,
  checkName,
  enumPredicate,
  firstAndRest,
  indexedColumn,
  refTargetTable,
  literalDefaultFn,
} from "./colKit.shared";
import {
  columnName,
  primaryKeyName,
  refTargetKey,
  refTargetSpec,
} from "./colKit.spec";
import type { KeyColumnSpec } from "./colKit.spec";
import type * as PgCore from "drizzle-orm/pg-core";
import { dialectCore } from "../src/orm-core/dialectCore";

/**
 * Module `drizzle-orm/pg-core`, chargé au PREMIER usage : une application sur un
 * autre dialecte ne le charge jamais (`dialectCore`).
 */
const core = (): typeof PgCore => dialectCore("postgres");

/**
 * Fabrique PostgreSQL du colKit — même structure que `colKit.sqlite.ts`.
 *
 * PostgreSQL est la référence des valeurs relues : les codecs des deux autres
 * fabriques reproduisent ce qu'il rend (décimal à l'échelle, uuid minuscule).
 */

type AnyEnum = [string, ...string[]];

/** Vue structurelle commune des builders PostgreSQL (cf colKit.sqlite.ts). */
interface Chain extends PgColumnBuilderBase {
  primaryKey(): Chain;
  notNull(): Chain;
  unique(name?: string): Chain;
  default(value: unknown): Chain;
  $defaultFn(fn: () => unknown): Chain;
  $onUpdateFn(fn: () => unknown): Chain;
}

/** Longueur par défaut d'un `string`, ÉLARGIE en `number` (un littéral figerait `TLength`). */
const DEFAULT_STRING_LENGTH: number = 255;

function colString<K extends string>(
  k: K,
  length: number,
): PgVarcharBuilderInitial<K, AnyEnum, number> {
  return core().varchar(k, { length });
}

function colChar<K extends string>(
  k: K,
  length: number,
): PgCharBuilderInitial<K, AnyEnum, number> {
  return core().char(k, { length });
}

function colText<K extends string>(k: K): PgTextBuilderInitial<K, AnyEnum> {
  return core().text(k);
}

/**
 * Énumération en `text` + `CHECK`, pas en `pgEnum` : un type nommé est un objet
 * SÉPARÉ de la table (`CREATE TYPE`), absent des deux autres dialectes et du
 * DDL dérivé — le `CHECK` donne la même garantie partout, avec une règle.
 */
function colEnum<K extends string, V extends readonly [string, ...string[]]>(
  k: K,
  c: IEnumColumn<V>,
): PgTextBuilderInitial<K, { -readonly [I in keyof V]: V[I] }> {
  return core().text(k, { enum: c.values });
}

function colJson<K extends string>(k: K): PgJsonbBuilderInitial<K> {
  return core().jsonb(k);
}

function colInt<K extends string>(k: K): PgIntegerBuilderInitial<K> {
  return core().integer(k);
}

/** `bigint` en mode `number` : exact sous 2⁵³ (`integer` PG est 32 bits). */
function colInt64<K extends string>(k: K): PgBigInt53BuilderInitial<K> {
  return core().bigint(k, { mode: "number" });
}

function colSerial<K extends string>(k: K): PgSerialBuilderInitial<K> {
  return core().serial(k);
}

function colFloat<K extends string>(k: K): PgDoublePrecisionBuilderInitial<K> {
  return core().doublePrecision(k);
}

function colDecimal<K extends string>(
  k: K,
  c: IDecimalColumn,
): PgNumericBuilderInitial<K> {
  return core().numeric(k, { precision: c.precision, scale: c.scale });
}

function colBool<K extends string>(k: K): PgBooleanBuilderInitial<K> {
  return core().boolean(k);
}

function colDate<K extends string>(k: K): PgDateStringBuilderInitial<K> {
  return core().date(k, { mode: "string" });
}

/** `timestamptz(3)` : un instant, à la milliseconde comme les deux autres moteurs. */
function colDatetime<K extends string>(k: K): PgTimestampBuilderInitial<K> {
  return core().timestamp(k, {
    withTimezone: true,
    precision: 3,
    mode: "date",
  });
}

function colUuid<K extends string>(k: K): PgUUIDBuilderInitial<K> {
  return core().uuid(k);
}

function colVector<K extends string>(
  k: K,
  dimensions: number,
): PgVectorBuilderInitial<K, number> {
  return core().vector(k, { dimensions });
}

/** Clé primaire d'une table PostgreSQL, lue par nom. */
function primaryKeyColumn(table: PgTable, spec: ITableSpec): PgColumn {
  const name = primaryKeyName(spec);
  const columns = getTableColumns(table);
  const column = Object.hasOwn(columns, name) ? columns[name] : undefined;
  if (column === undefined) {
    throw new Error(
      `[@nodefony/drizzle] colKit "${spec.name}": primary key "${name}" not found.`,
    );
  }
  return column;
}

/** Colonne qui porte la valeur d'une clé visée — même type SQL, sinon PostgreSQL refuse (`42804`). */
function keyValueColumn(k: string, key: KeyColumnSpec): Chain {
  switch (key.kind) {
    case "string":
      return colString(k, key.length ?? DEFAULT_STRING_LENGTH);
    case "char":
      return colChar(k, key.length);
    case "text":
      return colText(k);
    case "uuid":
      return colUuid(k);
    case "serial":
      return colInt(k);
  }
}

function colRef(k: string, c: IRefColumn, owner: ITableSpec): Chain {
  const base = keyValueColumn(columnName(k, c), refTargetKey(c, owner, k));
  // La clé étrangère est posée au niveau de la TABLE, toujours NOMMÉE par le
  // kit (`buildTable`) : une colonne ne sait pas nommer la sienne.
  return base;
}

function baseColumn(k: string, c: ColumnSpec, owner: ITableSpec): Chain {
  const n = columnName(k, c);
  switch (c.kind) {
    case "string":
      return colString(n, c.length ?? DEFAULT_STRING_LENGTH);
    case "char":
      return colChar(n, c.length);
    case "text":
      return colText(n);
    case "enum":
      return colEnum(n, c);
    case "json":
      return colJson(n);
    case "int":
      return colInt(n);
    case "int64":
      return colInt64(n);
    case "serial":
      return colSerial(n);
    case "float":
      return colFloat(n);
    case "decimal":
      return colDecimal(n, c);
    case "bool":
      return colBool(n);
    case "date":
      return colDate(n);
    case "datetime":
      return colDatetime(n);
    case "uuid":
      return colUuid(n);
    case "vector":
      return colVector(n, c.dimensions);
    case "ref":
      return colRef(k, c, owner);
  }
}

/** Modificateurs communs — même ordre que `ApplyMods` (colKit.types.ts). */
function applyMods(b: Chain, c: ColumnSpec, uniqueName: string): Chain {
  let out = b;
  if ("primaryKey" in c) {
    out = out.primaryKey();
  }
  if (c.kind === "serial") {
    return out;
  }
  if (c.notNull) {
    out = out.notNull();
  }
  if (c.unique) {
    out = out.unique(uniqueName);
  }
  if ("default" in c && c.default !== undefined) {
    out = out.default(c.default).$defaultFn(literalDefaultFn(c.default));
  }
  if ("defaultFn" in c) {
    out = out.$defaultFn(c.defaultFn);
  }
  if ("onUpdateFn" in c) {
    out = out.$onUpdateFn(c.onUpdateFn);
  }
  return out;
}

/**
 * Construit la table PostgreSQL d'une spec.
 *
 * @param spec - spec logique (déjà validée par `assertTableSpec`).
 * @returns la table Drizzle PostgreSQL.
 */
export function buildPgTable(spec: ITableSpec): PgTable {
  const columns: Record<string, PgColumnBuilderBase> = {};
  for (const [k, c] of Object.entries(spec.columns)) {
    columns[k] = applyMods(
      baseColumn(k, c, spec),
      c,
      boundedUniqueName(spec.name, columnName(k, c)),
    );
  }
  return core().pgTable(spec.name, columns, (t) => {
    const extras: PgTableExtraConfigValue[] = [];
    for (const ix of spec.indexes ?? []) {
      const cols = firstAndRest(ix.on.map((name) => indexedColumn(t, name)));
      extras.push(
        (ix.unique ? core().uniqueIndex(ix.name) : core().index(ix.name)).on(
          ...cols,
        ),
      );
    }
    for (const [k, c] of Object.entries(spec.columns)) {
      if (c.kind !== "ref") continue;
      const name = boundedForeignKeyName(spec, k, c);
      const target =
        c.target === "self"
          ? indexedColumn(t, primaryKeyName(spec))
          : primaryKeyColumn(
              refTargetTable(c, spec, k).table("postgres"),
              refTargetSpec(c, spec),
            );
      extras.push(
        core()
          .foreignKey({
            name,
            columns: [indexedColumn(t, k)],
            foreignColumns: [target],
          })
          .onDelete(c.onDelete ?? "no action"),
      );
    }
    for (const [k, c] of Object.entries(spec.columns)) {
      if (c.kind === "enum") {
        extras.push(
          core().check(
            checkName(spec.name, columnName(k, c), "check"),
            sql.raw(enumPredicate(columnName(k, c), c, '"')),
          ),
        );
      } else if (c.kind === "char") {
        // `char(n)` complète par des espaces que `char_length` ignore : une
        // valeur plus courte est refusée au lieu d'être relue rembourrée.
        extras.push(
          core().check(
            checkName(spec.name, columnName(k, c), "len"),
            sql.raw(`char_length("${columnName(k, c)}") = ${c.length}`),
          ),
        );
      }
    }
    return extras;
  });
}
