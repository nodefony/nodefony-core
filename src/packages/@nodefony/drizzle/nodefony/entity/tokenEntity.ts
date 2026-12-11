import type { SQLiteTable } from "drizzle-orm/sqlite-core";
import { entityRegistry } from "@nodefony/orm-core";
import type { IEntity } from "@nodefony/orm-core";
import type { SqlDialect } from "../interfaces/IDrizzleConfig";
import { defineTable } from "./colKit";

/**
 * Entités du **store de jetons** `@nodefony/security` (schema-as-code) —
 * implémentation SQL d'`ITokenStore` (PAT, refresh, denylist `jti`, seuil de
 * révocation en masse), déclinées via le `colKit` (S2 multi-dialecte) : une
 * spec logique par table, la variante du dialecte du connecteur.
 *
 * ⚠️ **Horodatages en epoch ms (kind `int64`, exposés `number`)** :
 * `IAccessTokenRecord` porte des `number` (`Date.now()`), pas des `Date` →
 * `AccessTokenRow` (forme repository) est **identique** à `IAccessTokenRecord`
 * → zéro mapping store ↔ entité.
 *
 * ⚠️ **Pas de `.default()` SQL** (règle colKit) : le DDL dérivé n'émet pas de
 * `DEFAULT`, seulement les contraintes colonne (PK / NOT NULL / UNIQUE). D'où
 * `secretHash` en `unique` **colonne** (unicité réelle en dev). Les index
 * déclarés, eux, sont bien créés des DEUX côtés — par `drizzle-kit` dans la
 * migration, et par le DDL dérivé en développement — et le banc de parité le
 * vérifie table par table (`tests/integration/migrations-parity.ts`).
 *
 * Les unions du contrat (`kind`, `subjectType`, `revokedReason`,
 * `IResourcePermission[]`) vivent sur les types `Row`/`IAccessTokenRecord`
 * (frontière typée), plus sur les colonnes — décision S1 : les types publics
 * des entités framework sont leurs interfaces `Row`, pas l'inférence Drizzle.
 */
const ACCESS_TOKEN_TABLE = defineTable({
  name: "access_token",
  columns: {
    // ── Identité du record ──────────────────────────────────────────────────
    id: { kind: "text", primaryKey: true },
    kind: { kind: "text", notNull: true },
    name: { kind: "text", notNull: true },
    prefix: { kind: "text" },

    // ── Porteur (référence souple, PAS de FK) ───────────────────────────────
    subjectId: { kind: "text", notNull: true },
    subjectType: { kind: "text", notNull: true },
    tenantId: { kind: "text" },

    // ── Autorisation / portée ───────────────────────────────────────────────
    scopes: { kind: "json", notNull: true, defaultFn: () => [] },
    audience: { kind: "json", notNull: true, defaultFn: () => [] },
    resources: { kind: "json" },

    // ── Secret au repos ─────────────────────────────────────────────────────
    secretHash: { kind: "text", notNull: true, unique: true },
    hashAlg: { kind: "text", notNull: true },

    // ── Provenance / contraintes (slots) ────────────────────────────────────
    clientId: { kind: "text" },
    cnf: { kind: "text" },

    // ── Rotation / chaîne (refresh) ─────────────────────────────────────────
    family: { kind: "text" },
    replacedBy: { kind: "text" },

    // ── Cycle de vie (epoch ms) ─────────────────────────────────────────────
    createdAt: { kind: "int64", notNull: true },
    expiresAt: { kind: "int64" },
    lastUsedAt: { kind: "int64" },
    lastUsedIp: { kind: "text" },
    lastUsedUserAgent: { kind: "text" },
    revokedAt: { kind: "int64" },
    revokedReason: { kind: "text" },

    // ── Extensibilité ───────────────────────────────────────────────────────
    metadata: { kind: "json", notNull: true, defaultFn: () => ({}) },
  },
  indexes: [
    { name: "access_token_subjectId_idx", on: ["subjectId"] },
    { name: "access_token_family_idx", on: ["family"] },
  ],
});

/**
 * Denylist des access tokens (`jti`) révoqués avant leur `exp` — révocation
 * immédiate ciblée. Purgée par `gc` une fois `expiresAt` (epoch ms) dépassé.
 */
const DENIED_JTI_TABLE = defineTable({
  name: "denied_jti",
  columns: {
    jti: { kind: "text", primaryKey: true },
    expiresAt: { kind: "int64", notNull: true },
  },
});

/**
 * Seuil de révocation **en masse** par porteur : tout access auto-porté émis
 * avant `invalidBefore` (epoch ms) est rejeté (logout global / ban).
 */
const SUBJECT_REVOCATION_TABLE = defineTable({
  name: "subject_revocation",
  columns: {
    subjectId: { kind: "text", primaryKey: true },
    invalidBefore: { kind: "int64", notNull: true },
  },
});

/** Factory de la table des records (mémoïsée — une instance par dialecte). */
export const createAccessTokenTable = ACCESS_TOKEN_TABLE.table;

/** Factory de la denylist `jti` (mémoïsée — une instance par dialecte). */
export const createDeniedJtiTable = DENIED_JTI_TABLE.table;

/** Factory des seuils de révocation (mémoïsée — une instance par dialecte). */
export const createSubjectRevocationTable = SUBJECT_REVOCATION_TABLE.table;

/**
 * Variantes SQLite des trois tables (dialecte par défaut) — exports conservés
 * pour l'usage direct/banc-test.
 *
 * @deprecated Bâtie à l'import du paquet, elle charge le dialecte SQLite même
 * quand l'application tourne sur PostgreSQL ou MySQL. Utiliser
 * `createAccessTokenTable("sqlite")` (ou le dialecte voulu). Retrait en 11.0.
 */
export const accessTokenTable: SQLiteTable = createAccessTokenTable("sqlite");
/**
 * @deprecated Bâtie à l'import du paquet, elle charge le dialecte SQLite même
 * quand l'application tourne sur PostgreSQL ou MySQL. Utiliser
 * `createDeniedJtiTable("sqlite")` (ou le dialecte voulu). Retrait en 11.0.
 */
export const deniedJtiTable: SQLiteTable = createDeniedJtiTable("sqlite");
/**
 * @deprecated Bâtie à l'import du paquet, elle charge le dialecte SQLite même
 * quand l'application tourne sur PostgreSQL ou MySQL. Utiliser
 * `createSubjectRevocationTable("sqlite")` (ou le dialecte voulu). Retrait en 11.0.
 */
export const subjectRevocationTable: SQLiteTable =
  createSubjectRevocationTable("sqlite");

/** Forme plate d'une ligne de la denylist `jti`. */
export interface DeniedJtiRow {
  jti: string;
  expiresAt: number;
}

/** Forme plate d'une ligne de révocation par porteur. */
export interface SubjectRevocationRow {
  subjectId: string;
  invalidBefore: number;
}

/** Noms logiques des entités du store (clés de lookup `getRepository`). */
export const TOKEN_ENTITY_NAMES = {
  records: "access_token",
  denied: "denied_jti",
  revocations: "subject_revocation",
} as const;

/**
 * Construit les descripteurs d'entités du store de jetons pour un ORM nommé.
 *
 * Le `connector` est **dynamique** (nom du connecteur de l'app, ex. `"default"`) et la
 * variante de table suit le dialecte du connecteur (auto-register
 * `registerStores.ts` à `onKernelRegister`). À enregistrer dans `entityRegistry`
 * **avant** `orm.connect()` (cf {@link registerTokenEntities}).
 *
 * @param orm - clé de l'ORM cible dans le `ormRegistry`.
 * @param dialect - dialecte SQL du connecteur (sélectionne la variante des tables).
 * @returns les trois descripteurs {@link IEntity} (records / denylist / seuils).
 */
export function createTokenEntities(
  connector: string,
  dialect: SqlDialect = "sqlite",
): IEntity[] {
  // `module: "security"` → les tables sont regroupées sous @nodefony/security
  // dans l'ERD Studio (le store est une feature security, hébergée par l'ORM).
  return [
    {
      connector,
      name: TOKEN_ENTITY_NAMES.records,
      module: "security",
      // L'empreinte du jeton ne sort jamais par une relation (`entityPrivateFields`).
      privateFields: ["secretHash"],
      schema: createAccessTokenTable(dialect),
    },
    {
      connector,
      name: TOKEN_ENTITY_NAMES.denied,
      module: "security",
      schema: createDeniedJtiTable(dialect),
    },
    {
      connector,
      name: TOKEN_ENTITY_NAMES.revocations,
      module: "security",
      schema: createSubjectRevocationTable(dialect),
    },
  ];
}

/**
 * Enregistre les entités du store de jetons dans le `entityRegistry` pour un ORM
 * donné. À appeler **avant** `orm.connect()` (l'adapter crée les tables au connect).
 *
 * @param connector - nom de la connexion cible (clé du registre).
 * @param dialect - dialecte SQL du connecteur (variante des tables — défaut `sqlite`).
 */
export function registerTokenEntities(
  connector: string,
  dialect: SqlDialect = "sqlite",
): void {
  for (const entity of createTokenEntities(connector, dialect)) {
    entityRegistry.register(entity);
  }
}
