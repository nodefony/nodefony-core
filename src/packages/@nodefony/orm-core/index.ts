/**
 * `@nodefony/orm-core` — fondation multi-ORM de Nodefony.
 *
 * Expose les contrats abstraits (`IOrm`, `IEntity`, `IRepository`,
 * `ITransaction`) consommés par les adapters (`@nodefony/mongoose`,
 * `@nodefony/drizzle`...). Lib pure : aucun runtime
 * Module, pas d'enregistrement dans `@modules()`. Les drivers concrets sont les
 * Modules ; ils s'enregistrent eux-mêmes dans le `OrmRegistry` à leur boot.
 */
export type {
  IOrm,
  IEntity,
  IEntityIndex,
  IEntityRelation,
  IEntityLogicalReference,
  IRepository,
  OrmCriteria,
  Criteria,
  FieldCriteria,
  FieldOperators,
  UpdateData,
  UpdateOperators,
  RepositoryReadOptions,
  RepositorySelectOptions,
  ITransaction,
  IPage,
  IPageQuery,
  PageQuery,
} from "./nodefony/interfaces/index";

// ─── Critères riches (P7.4) — helper de détection d'opérateurs (lib pure) ────
export {
  OPERATOR_KEYS,
  isFieldOperators,
  searchCriteria,
  // La grammaire des motifs `$like` : le caractère d'échappement, la
  // neutralisation d'un littéral, et sa lecture là où il n'y a pas de SQL. Les
  // trois vont ensemble — un motif échappé sans clause `ESCAPE` émise ne rend
  // plus rien, en silence.
  LIKE_ESCAPE_CHAR,
  escapeLikeTerm,
  likePatternToRegExp,
} from "./nodefony/src/criteria";
export type { OperatorKey } from "./nodefony/src/criteria";
export {
  UPDATE_OPERATOR_KEYS,
  isUpdateOperators,
} from "./nodefony/src/criteria";
export type { UpdateOperatorKey } from "./nodefony/src/criteria";

// ─── Erreurs ORM data-level (aucun couplage API) ─────────────────────────────
export {
  UnknownCriteriaField,
  InvalidOrderOption,
  InvalidSelectOption,
  ReferencedEntityError,
  SavepointNotSupportedError,
} from "./nodefony/src/errors";

// ─── Options de lecture — garde portable partagée par tous les adapters ───────
export {
  assertOrderOption,
  assertSelectOption,
} from "./nodefony/src/readOptions";

// ─── Rappels « après validation » — règle unique, appelée par chaque adapter ─
export { runAfterCommit } from "./nodefony/src/afterCommit";
export type { AfterCommitCallback } from "./nodefony/src/afterCommit";

// ─── Runtime (P5.2) — registres singletons + classes de base ────────────────
export { OrmRegistry, ormRegistry } from "./nodefony/src/OrmRegistry";
export { EntityRegistry, entityRegistry } from "./nodefony/src/EntityRegistry";
export { reportOrphanEntities } from "./nodefony/src/orphanEntities";
export { Orm } from "./nodefony/src/Orm";
export { Entity } from "./nodefony/src/Entity";

// ─── Service CRUD générique — socle réutilisable sur IRepository<T> ──────────
export { AbstractCrudService } from "./nodefony/src/AbstractCrudService";
export type { ServiceWiring } from "./nodefony/src/serviceWiring";

// ─── Pagination portable — contrat de page offset-first sur IRepository ──────
export { paginate } from "./nodefony/src/paginate";

// ─── Data plane ORM (graphe canonique IA-first + admin API + export DBML) ────
export {
  buildOrmGraph,
  buildConnectionHealth,
  buildOrmFlow,
  toDbml,
  // Frère de `toDbml` : même endpoint `export/{format}`, même statut public.
  // N'en exporter qu'un rendait l'autre inatteignable pour un consommateur npm
  // alors que le data plane le sert déjà.
  toJsonSchema,
  createOrmAdminApi,
  registerOrmAdminApi,
} from "./nodefony/src/OrmAdminApi";
export { queryFlowMonitor } from "./nodefony/src/QueryFlowMonitor";
// Pendant de `queryFlowMonitor` (débit des requêtes) côté CONNEXIONS.
export { connectionMonitor } from "./nodefony/src/ConnectionMonitor";
export { buildOrmLeanHealth } from "./nodefony/src/buildOrmLeanHealth";

// Un échec de connexion se DIAGNOSTIQUE avant de se raconter : les deux adapters
// posent la même question (« quelqu'un a-t-il répondu ? »), donc une seule
// implémentation — sinon le même symptôme reçoit deux explications différentes.
export {
  diagnoseConnectionFailure,
  describeConnectFailure,
  parseConnectionTarget,
  REJECTED_MARKER,
} from "./nodefony/src/connectionDiagnosis";
export type {
  ConnectionVerdict,
  IConnectionDiagnosis,
  IConnectionTarget,
} from "./nodefony/src/connectionDiagnosis";

// Et il se DIAGNOSTIQUE encore faut-il qu'il ait lieu : sans borne, un serveur
// qui accepte sans répondre laisse la commande pendue, sans erreur à raconter.
export {
  CONNECT_TIMEOUT_MS,
  withConnectDeadline,
} from "./nodefony/src/connectDeadline";

// ─── Câblage runtime d'un driver (factorise la dette C5 — appelé par chaque ORM) ─
export {
  wireOrmAdminPlane,
  resolveOrmFlowEnabled,
  // Un adapter qui câble son plan d'admin veut aussi pouvoir rapporter son
  // état de boot — les trois vivent dans le même fichier.
  reportOrmBootLines,
} from "./nodefony/src/ormWiring";
export type {
  ISlowQuery,
  IQueryFlow,
  IOrmFlowReport,
} from "./nodefony/interfaces/IOrmFlow";
export type {
  IColumnInfo,
  IColumnReference,
  IColumnLogicalReference,
  IConnectionInfo,
  IRelationInfo,
  IEntityGraphNode,
  IOrmSummary,
  IOrmGraph,
  IConnectionError,
  IConnectionEvent,
  IOrmResilience,
  IConnectionHealth,
} from "./nodefony/interfaces/IOrmGraph";
export type {
  ILatencyWindow,
  IOrmStorageProbe,
  IOrmPoolProbe,
  IOrmProbe,
} from "./nodefony/interfaces/IOrmProbe";
export type {
  IOrmMigrationAction,
  IOrmMigrationEntry,
  IOrmMigrationSource,
  IOrmMigrationStatus,
  IOrmMigrationFailure,
  IOrmMigrationReply,
  IOrmPendingMigration,
  IOrmMigrationPlan,
  IOrmMigrationPlanReply,
  IOrmMigrationApplied,
  IOrmMigrationApplyReply,
} from "./nodefony/interfaces/IOrmMigrations";
export { isMigrationFailure } from "./nodefony/interfaces/IOrmMigrations";

// ─── Décorateurs (P5.3) — @entity / @repository (WeakMap, sans reflect) ──────
export {
  entity,
  entities,
  DEFAULT_CONNECTOR,
  repository,
} from "./nodefony/src/decorators/index";
export { defineEntity } from "./nodefony/src/defineEntity";
export type { IEntityDefinition } from "./nodefony/src/defineEntity";
export type { EntitiesOptions } from "./nodefony/src/decorators/index";
export {
  getEntityMeta,
  hasEntityMeta,
  getRepositoryMeta,
  hasRepositoryMeta,
} from "./nodefony/src/decorators/index";
export type {
  EntityOptions,
  RepositoryOptions,
  EntityMetadata,
  RepositoryMetadata,
  DecoratedClass,
} from "./nodefony/src/decorators/index";
// Boîte d'envoi durable (ADR-0031 N3) écrite une fois sur IRepository : Drizzle
// et Mongoose ne fournissent que leur entité `delivery_outbox`.
export {
  RepositoryDeliveryOutbox,
  DELIVERY_OUTBOX_ENTITY,
} from "./nodefony/src/RepositoryDeliveryOutbox";
export type { IDeliveryOutboxRow } from "./nodefony/src/RepositoryDeliveryOutbox";
// Registre des désinscriptions (ADR-0031 N8, #989) écrit une fois sur
// IRepository : Drizzle et Mongoose ne fournissent que leur entité
// `delivery_unsubscribe`.
export {
  RepositoryUnsubscribeStore,
  UNSUBSCRIBE_ENTITY,
  UNSUBSCRIBE_KEY_LENGTH,
  unsubscribeKey,
} from "./nodefony/src/RepositoryUnsubscribeStore";
export type { IUnsubscribeRow } from "./nodefony/src/RepositoryUnsubscribeStore";
