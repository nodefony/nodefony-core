/**
 * `@nodefony/drizzle` — module Drizzle ORM (driver `better-sqlite3`) sur
 * `@nodefony/orm-core`.
 *
 * **Module bootable** : enregistré dans `@modules()`, son {@link DrizzleService}
 * connecte au boot un {@link DrizzleOrm} par connecteur configuré (ORM par défaut
 * SQL recommandé). Expose aussi les **classes adapter** (orm-core) pour un usage
 * direct/banc-test. driver concret du socle multi-ORM (avec Mongoose) ; type-safe-first (a figé la forme des opérateurs riches, ADR-0003 #3).
 */
import { Kernel, Module, services } from "nodefony";
import { wireOrmAdminPlane } from "@nodefony/orm-core";
import { registerUserStore } from "@nodefony/user";
import config from "./nodefony/config/config";
import {
  defineDrizzleConfig,
  drizzleConfigJsonSchema,
} from "./nodefony/config/defineModuleConfig";
import DrizzleService from "./nodefony/service/DrizzleService";
import {
  registerDrizzleFrameworkStores,
  FRAMEWORK_CONNECTOR,
} from "./nodefony/registerStores";
import type {
  IDrizzleConfig,
  IDrizzleConfigInput,
} from "./nodefony/interfaces/IDrizzleConfig";
import OrmGenerate from "./nodefony/command/orm-generate";
import OrmMigrate from "./nodefony/command/orm-migrate";
import OrmMigrateStatus from "./nodefony/command/orm-migrate-status";
import OrmMigrateBaseline from "./nodefony/command/orm-migrate-baseline";
import OrmMigrateRepair from "./nodefony/command/orm-migrate-repair";
import OrmReset from "./nodefony/command/orm-reset";

// Augmente le registre du core (declaration merging) → `use("@nodefony/drizzle", …)` typé.
declare module "nodefony" {
  interface NodefonyModuleConfig {
    "@nodefony/drizzle": IDrizzleConfigInput;
  }
}

@services([DrizzleService])
class Drizzle extends Module<IDrizzleConfig> {
  constructor(kernel: Kernel) {
    super("drizzle", kernel, import.meta.url, config);
    // Les six verbes de migration. Ils vivent ici parce que ce module possède
    // les connecteurs SQL — mais l'utilisateur tape `nodefony orm:migrate`, sans
    // savoir qui l'héberge. C'est voulu : le jour où un second ORM apporte ses
    // propres migrations, l'hébergement peut déménager sans que personne ne
    // change une ligne de script, à condition que le sens des options reste
    // neutre (résolution par le registre, jamais par la config d'un module).
    this.addCommand(OrmGenerate);
    this.addCommand(OrmMigrate);
    this.addCommand(OrmMigrateStatus);
    this.addCommand(OrmMigrateBaseline);
    this.addCommand(OrmMigrateRepair);
    this.addCommand(OrmReset);
  }

  /** JSON Schema de la config drizzle → data plane admin (config riche Studio). */
  override configSchema(): unknown {
    return drizzleConfigJsonSchema();
  }

  /**
   * Valide la config (défauts + `module.options` + surcharge env) au boot via
   * `defineDrizzleConfig`, et l'expose au container sous `drizzleConfig` pour que
   * le `DrizzleService` la consomme. Plante propre si la config est invalide
   * (convention Zod, alignée sur `@nodefony/mongoose` — audit config ORM 2026-06).
   */
  override async onKernelRegister(): Promise<this> {
    // Aucun `try`/`catch` : `parseModuleConfig` (cœur) lève déjà une
    // `BootConfigurationError` nommant le module et la clé fautive. Le bloc qui
    // se trouvait ici la RE-EMBALLAIT en `Error` ordinaire, que le kernel absorbe
    // en développement (fail-soft) — le refus disparaissait précisément là où la
    // faute vient d'être écrite.
    const validated: IDrizzleConfig = defineDrizzleConfig(
      this.options as IDrizzleConfigInput,
      (this.appOptions ?? {}) as IDrizzleConfigInput,
    );
    // Config validée exposée via this.options → `this.config` (accès uniforme
    // typé). Le DrizzleService la lit sur son module (`this.module.config`).
    this.options = validated;

    // Déclare "drizzle" comme backend de persistance user DISPONIBLE (DrizzleUserRepository)
    // → l'écran Studio « Stores » liste le user comme les autres briques. Toujours (l'app
    // le SÉLECTIONNE via NF_USER_STORE), indépendant de `frameworkEntities`.
    registerUserStore("drizzle");

    // AUTO-REGISTER du schéma framework (tokens/audit/webauthn/webhooks/
    // idempotence) sur le connecteur `default` + fabriques de stores dans les
    // registres security/framework — AVANT le connect de `onBoot` (tables créées
    // à la connexion). L'app n'écrit plus aucun `registerXStore` ; elle garde la
    // main via les guards (entité/fabrique déjà posées = respectées) ou coupe
    // tout avec `frameworkEntities: false` (module data-only).
    // Sans connecteur `default` (infra non SQL, cf `defineDrizzleConfig`), le
    // schéma framework n'a pas où vivre : le déclarer quand même publierait des
    // fabriques de stores vers un ORM que personne n'ouvre.
    const frameworkHost = validated.connectors.default;
    if (validated.frameworkEntities && frameworkHost === undefined) {
      this.log(
        `pas de connecteur "${FRAMEWORK_CONNECTOR}" (infrastructure déclarée non SQL) : ` +
          `schéma framework non déclaré sur drizzle — les stores durables vont au backend de cette infrastructure`,
        "INFO",
      );
    }
    if (validated.frameworkEntities && frameworkHost !== undefined) {
      const dialect = frameworkHost.dialect;
      const report = registerDrizzleFrameworkStores(dialect);
      if (report.unported.length) {
        this.log(
          `schéma framework : entités non portées sur "${dialect}" → stores ` +
            `drizzle indisponibles pour [${report.unported.join(", ")}] ` +
            `(chantier multi-dialecte Ph.2.1)`,
          "WARNING",
        );
      }
      if (report.appOwned.length) {
        this.log(
          `schéma framework : entités déjà enregistrées par l'app ` +
            `[${report.appOwned.join(", ")}] — auto-register respecte l'app`,
          "DEBUG",
        );
      }
      if (report.registered.length) {
        this.log(
          `schéma framework déclaré sur "${FRAMEWORK_CONNECTOR}" (${dialect}) : ` +
            `[${report.registered.join(", ")}]`,
          "DEBUG",
        );
      }
    }
    return this;
  }

  /**
   * Monte le data plane ORM (`/nodefony/orm/api/*` + providers santé/flux pour la
   * sonde cluster et le drill Studio) via {@link wireOrmAdminPlane}. Branchement
   * GLOBAL (couvre tous les ORM) et idempotent — factorisé en orm-core (C5), chaque
   * driver l'invoque à l'identique. orm-core étant une lib pure, c'est un module
   * driver qui le déclenche (avant le `mountAll` de framework à `onKernelReady`).
   */
  override async onKernelBoot(): Promise<this> {
    wireOrmAdminPlane(this.kernel);
    return this;
  }
}

export default Drizzle;
export { DrizzleService };
export { defineDrizzleConfig, drizzleConfigJsonSchema };
export { drizzleConfigSchema } from "./nodefony/config/config";
export type {
  IDrizzleConfig,
  IDrizzleConfigInput,
  IDrizzleConnectorConfig,
} from "./nodefony/interfaces/IDrizzleConfig";

// ─── Stockage de session Drizzle (consommé par @nodefony/http) ──────────────
// AUTO-REGISTER (onKernelRegister) : entité déclarée selon le dialecte du
// connecteur `default` (sqlite|postgres — S1 multi-dialecte) ; le storage
// s'enregistre dans le registre http à l'import. Sélection = `session.store:
// "drizzle"`, zéro câblage app.
export { default as SessionStorage } from "./nodefony/src/SessionStorage";
export {
  // oxlint-disable-next-line typescript/no-deprecated -- export public servi toute la série 10, retrait 11.0 (#1011)
  sessionTable,
  createSessionTable,
  createSessionEntity,
  registerSessionEntity,
  SESSION_CONNECTOR,
  SESSION_ENTITY_NAME,
} from "./nodefony/entity/sessionEntity";
export type { SessionRow } from "./nodefony/entity/sessionEntity";

// ─── Kit de colonnes portable (colKit) ───────────────────────────────────────
// Une entité décrit ses colonnes UNE fois, en types logiques ; `defineTable`
// fabrique la table Drizzle du dialecte du connecteur, exactement typée. La
// description (`ITableSpec`, `RowOf`, `InsertOf`) ne dépend d'aucun ORM.
export {
  assertTableSpec,
  columnName,
  defineTable,
  isPortableTable,
  jsonType,
} from "./nodefony/entity/colKit";
export {
  ColumnValueError,
  canonicalIntegerKey,
} from "./nodefony/entity/colKit.codecs";
export type { ColumnValueKind } from "./nodefony/entity/colKit.codecs";
export type {
  ColumnKind,
  ColumnSpec,
  DataOf,
  IBoolColumn,
  ICharColumn,
  IColumnMods,
  IDateColumn,
  IDatetimeColumn,
  IDecimalColumn,
  IEnumColumn,
  IFloatColumn,
  IIndexSpec,
  IInt64Column,
  IIntColumn,
  IJsonColumn,
  IJsonType,
  IKeyColumnMods,
  IPortableTable,
  IPortableTableBase,
  IRefColumn,
  ISerialColumn,
  IStoredName,
  IStringColumn,
  ITableDescription,
  ITableFactory,
  ITableFactoryBase,
  ITableSpec,
  ITextColumn,
  IUuidColumn,
  IValueColumnMods,
  IVectorColumn,
  InsertOf,
  OnDeleteAction,
  RowOf,
} from "./nodefony/entity/colKit";

// ─── Applicateur de migrations (consommé par les commandes `orm:migrate*`) ──
// La surface est PUBLIÉE : sans elle, la ligne de commande, le plan
// d'administration et la sonde de disponibilité ne pourraient pas l'atteindre
// depuis le paquet installé — une capacité qu'on n'atteint pas n'existe pas.
export {
  DrizzleMigrator,
  DEFAULT_LOCK_TIMEOUT_MS,
  openMigrationDriver,
  frameworkMigrationsDir,
  defaultMigrationSources,
  migrationHash,
  loadSources,
  orderSources,
  HISTORY_TABLE,
  FORMAT_MARKER,
  FRAMEWORK_SOURCE,
  APP_SOURCE,
  FRAMEWORK_RANK,
  APP_RANK,
  PG_LOCK_KEY,
  MYSQL_LOCK_NAME_SQL,
  MigrationVerdictError,
  type IDrizzleMigratorOptions,
  type IMigrateOptions,
  type IMigrationTarget,
  type IMigrationSource,
  type IMigrationFile,
  type IMigrationPlan,
  type IMigrationRun,
  type IMigrationApplied,
  type IMigrationDrift,
  type IMigrationDriver,
  type IAppliedMigration,
  type IMigrationVerdict,
  type IMigrationAction,
  type MigrationVerdictCode,
  // Les écarts NOMMÉS que porte `IMigrationReport.divergence` : un type
  // référencé par une charge utile publique doit être nommable par celui qui
  // la lit, sinon la clé n'est atteignable qu'en la retypant à la main.
  type ISchemaComparison,
  type ISchemaGap,
} from "./nodefony/src/migrator/index";

// ─── Rendu et résolution des migrations (CLI, data plane, sonde, agent) ─────
// PUBLIÉS : la charge utile `--json` et sa grille de codes de sortie sont un
// contrat que des passes d'intégration continue et des travaux de déploiement
// lisent chez l'utilisateur. Ce qui n'est pas atteignable depuis le paquet
// installé n'existe pas.
export {
  MIGRATION_FORMAT_VERSION,
  EXIT,
  buildReport,
  verdictOf,
  exitCodeOf,
  meaningOf,
  renderStatus,
  renderRefusal,
  styleFor,
  action,
  type IMigrationReport,
  type IMigrationSourceReport,
  type IReportContext,
  type MigrationVerdictName,
  type IStyle,
} from "./nodefony/src/migrator/explain";
export {
  MIGRATE_URL_ENV,
  readMigrationEnv,
  resolveDdlMode,
  resolveCheckMode,
  resetAllowed,
  resolveConnector,
  resolveDivergenceMode,
  knownConnectors,
  appMigrationsDir,
  buildMigrator,
  type IMigrationEnv,
  type IConnectorResolution,
} from "./nodefony/src/migrator/resolve";
export {
  DDL_MODES,
  MIGRATION_CHECK_MODES,
  DIVERGENCE_MODES,
  type DdlMode,
  type MigrationCheckMode,
  type DivergenceMode,
} from "./nodefony/config/config";

// ─── Classes adapter orm-core (usage direct / banc-test) ────────────────────
export {
  DrizzleOrm,
  DrizzleRepository,
  EntityNotPortedError,
  DrizzleTransaction,
  seedEntityRow,
} from "./nodefony/src/orm-core/index";
export type {
  DrizzleOrmOptions,
  DrizzleDb,
  DrizzleResolvedRelation,
} from "./nodefony/src/orm-core/index";

// ─── Adapter User Drizzle (contrat @nodefony/user — ORM SQL par défaut, P5.9) ─
// Entité (table) dans entity/, couche d'accès (repository) dans src/.
export {
  // oxlint-disable-next-line typescript/no-deprecated -- export public servi toute la série 10, retrait 11.0 (#1011)
  userTable,
  createUserTable,
  createUserEntity,
  portableUserTable,
  registerUserEntity,
} from "./nodefony/entity/userTable";
export type {
  IPortableUserTable,
  IUserKeySpec,
  UserRow,
} from "./nodefony/entity/userTable";
export { DrizzleUserRepository } from "./nodefony/src/DrizzleUserRepository";

// ─── Store de jetons Drizzle (contrat ITokenStore de @nodefony/security, J4b) ─
// AUTO-REGISTER (onKernelRegister) : entité + fabrique "drizzle" déclarées par le
// module — sélectionnable via `tokenStore.store: "drizzle"`, zéro câblage app.
// Exports conservés pour usage direct/banc-test (les guards laissent la main à l'app).
export {
  // oxlint-disable-next-line typescript/no-deprecated -- export public servi toute la série 10, retrait 11.0 (#1011)
  accessTokenTable,
  // oxlint-disable-next-line typescript/no-deprecated -- export public servi toute la série 10, retrait 11.0 (#1011)
  deniedJtiTable,
  // oxlint-disable-next-line typescript/no-deprecated -- export public servi toute la série 10, retrait 11.0 (#1011)
  subjectRevocationTable,
  createAccessTokenTable,
  createDeniedJtiTable,
  createSubjectRevocationTable,
  createTokenEntities,
  registerTokenEntities,
  TOKEN_ENTITY_NAMES,
} from "./nodefony/entity/tokenEntity";
export type {
  DeniedJtiRow,
  SubjectRevocationRow,
} from "./nodefony/entity/tokenEntity";
export { DrizzleTokenStore } from "./nodefony/src/DrizzleTokenStore";

// ─── Journal d'audit Drizzle (contrat IAuditStore de @nodefony/security, P6.14) ─
// AUTO-REGISTER (onKernelRegister) : sélectionnable via `audit.store: "drizzle"`.
// Append-only + pagination curseur exacte (ts, id), query builder dialect-agnostique.
export {
  // oxlint-disable-next-line typescript/no-deprecated -- export public servi toute la série 10, retrait 11.0 (#1011)
  auditEventTable,
  createAuditEventTable,
  createAuditEntities,
  registerAuditEntities,
  AUDIT_ENTITY_NAMES,
} from "./nodefony/entity/auditEventEntity";
export type { AuditEventRow } from "./nodefony/entity/auditEventEntity";
export { DrizzleAuditStore } from "./nodefony/src/DrizzleAuditStore";

// ─── Store de credentials WebAuthn Drizzle (IWebAuthnCredentialStore, J9) ─────
// AUTO-REGISTER (onKernelRegister) : sélectionnable via `passkeys.store: "drizzle"`.
export {
  // oxlint-disable-next-line typescript/no-deprecated -- export public servi toute la série 10, retrait 11.0 (#1011)
  webAuthnCredentialTable,
  createWebAuthnCredentialTable,
  createWebAuthnCredentialEntity,
  registerWebAuthnCredentialEntity,
  WEBAUTHN_CREDENTIAL_ENTITY,
} from "./nodefony/entity/webAuthnCredentialEntity";
export type { WebAuthnCredentialRow } from "./nodefony/entity/webAuthnCredentialEntity";
export { DrizzleWebAuthnCredentialStore } from "./nodefony/src/DrizzleWebAuthnCredentialStore";

// ─── Store de secrets TOTP Drizzle (ITotpSecretStore, 2FA persistant) ─────────
// AUTO-REGISTER (onKernelRegister) : sélectionnable via `totp.store: "drizzle"`.
export {
  // oxlint-disable-next-line typescript/no-deprecated -- export public servi toute la série 10, retrait 11.0 (#1011)
  totpSecretTable,
  createTotpSecretTable,
  createTotpSecretEntity,
  registerTotpSecretEntity,
  TOTP_SECRET_ENTITY,
} from "./nodefony/entity/totpSecretEntity";
export type { TotpSecretRow } from "./nodefony/entity/totpSecretEntity";
export { DrizzleTotpSecretStore } from "./nodefony/src/DrizzleTotpSecretStore";

// ─── Store d'idempotence Drizzle (IIdempotencyStore au CORE — multi-pod sans Redis) ─
// AUTO-REGISTER (onKernelRegister) : sélectionnable via `NF_IDEMPOTENCY_STORE=drizzle`
// — porté sqlite ET postgres (Slice 0). Réservation atomique = INSERT … ON CONFLICT
// DO UPDATE … WHERE expiré (le `SET NX PX` SQL). GC applicatif (pas de TTL natif).
export {
  // oxlint-disable-next-line typescript/no-deprecated -- export public servi toute la série 10, retrait 11.0 (#1011)
  idempotencyKeyTable,
  createIdempotencyTable,
  createIdempotencyEntities,
  registerIdempotencyEntities,
  IDEMPOTENCY_ENTITY_NAME,
} from "./nodefony/entity/idempotencyEntity";
export type { IdempotencyKeyRow } from "./nodefony/entity/idempotencyEntity";
export { DrizzleIdempotencyStore } from "./nodefony/src/DrizzleIdempotencyStore";
export type { SqlDialect } from "./nodefony/config/config";

// ─── Store d'endpoints webhook Drizzle (IWebhookStore de @nodefony/security, P6.13) ─
// AUTO-REGISTER (onKernelRegister) : sélectionnable via `NF_WEBHOOK_STORE=drizzle`.
// Registre DURABLE des endpoints (survit au redémarrage, ≠ MemoryWebhookStore).
export {
  // oxlint-disable-next-line typescript/no-deprecated -- export public servi toute la série 10, retrait 11.0 (#1011)
  webhookEndpointTable,
  createWebhookEndpointTable,
  createWebhookEndpointEntity,
  registerWebhookEndpointEntity,
  WEBHOOK_ENDPOINT_ENTITY,
} from "./nodefony/entity/webhookEndpointEntity";
export type { WebhookEndpointRow } from "./nodefony/entity/webhookEndpointEntity";
export { DrizzleWebhookStore } from "./nodefony/src/DrizzleWebhookStore";

// ─── Auto-register du schéma framework (appelé par onKernelRegister) ─────────
// Exporté pour les tests et les apps avancées (rejouable : guards idempotents).
export {
  registerDrizzleFrameworkStores,
  isFrameworkFallbackEntity,
  FRAMEWORK_CONNECTOR,
} from "./nodefony/registerStores";
export type { IFrameworkStoresReport } from "./nodefony/registerStores";
