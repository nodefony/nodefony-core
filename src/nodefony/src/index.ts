// @nodefony/core — barrel ESM
// import { Kernel, Service, Container, Syslog, ... } from "nodefony"
// (le workspace se nomme `@nodefony/core`, le paquet publié se nomme `nodefony`)

// ─── Framework ────────────────────────────────────────────────────────────────
export { Nodefony } from "./Nodefony";
export { default as Kernel } from "./kernel/Kernel";
export { devOnlyModules } from "./kernel/moduleGating";
export { isModulePath } from "./kernel/resolveModuleEntry";
export { default as Module } from "./kernel/Module";
export { BootConfigurationError } from "./kernel/BootConfigurationError";
export { parseStoreManifest } from "./kernel/storeManifest";
// Rapport de build de rolldown : règle unique du socle `nodefony/bundler` et du
// builder Vite de @nodefony/frontend — sans import de rolldown.
export { buildReportDevtools } from "./bundler/buildReport";
export type { IBuildReportDevtools } from "./bundler/buildReport";
export type { IStoreManifest } from "./kernel/storeManifest";
// Où vivent les migrations SQL d'une application, et quand elles font foi : lu
// par le module Drizzle au démarrage ET par `create entity` — une seule règle.
export {
  FRAMEWORK_SQL_CONNECTOR,
  ownsSharedMigrations,
  RESERVED_MIGRATION_DIRS,
  isReservedConnectorName,
  connectorMigrationsDir,
  versionsMigrations,
  connectorVersionsMigrations,
} from "./kernel/migrationsLayout";
export type {
  IMigrationsDirEntry,
  IListMigrationsDir,
} from "./kernel/migrationsLayout";
export {
  parseModuleConfig,
  freezeConfigTree,
  overlayField,
} from "./kernel/moduleConfig";
export { default as CliKernel } from "./kernel/CliKernel";
export { default as Service } from "./Service";
export { default as Container } from "./Container";
export { default as Event } from "./Event";
export type {
  IGuardedEmitOptions,
  IGuardedEmitResult,
  IGuardedEmitError,
  IGuardedListenerInfo,
} from "./Event";
export { default as Cli } from "./Cli";
export { default as clc } from "./colors";
export type { ColorFn, Clc } from "./colors";
export { SysExit } from "./cli/sysexits";
// Attente et progression au terminal — publiées parce qu'une application qui
// écrit une commande CLI en a le MÊME besoin que le framework, et qu'une
// seconde implémentation divergerait dès le premier réglage. Doc :
// `src/nodefony/docs/progression.md`.
export {
  Spinner,
  ProgressBar,
  LiveLine,
  renderBar,
  formatDuration,
  supportsUnicode,
  shouldAnimate,
  fitToWidth,
  BAR_STYLES,
  BRAILLE_FRAMES,
  LINE_FRAMES,
  ARC_FRAMES,
  BLOCK_FRAMES,
  DOT_FRAMES,
} from "./cli/progress";
export type {
  IBarStyle,
  ILiveLineOptions,
  IProgressBarOptions,
  IProgressState,
  IRenderBarOptions,
  ISpinnerOptions,
  ProgressRenderer,
  SpinnerRenderer,
} from "./cli/progress";
// oxlint-disable-next-line typescript/no-deprecated -- publié toute la série 10 (retrait 11.0, #538)
export { askPasswordMasked } from "./cli/promptPassword";
// La règle du shell Windows — publiée parce que ce sont les CONSOMMATEURS du
// framework (modules, bancs, outillage) qui la subissent autant que lui.
export { needsShell, portableSpawn } from "./cli/execPortable";
export type { IPortableSpawn } from "./cli/execPortable";
// Le gestionnaire de paquets du projet — UNE résolution, appelée aussi par les
// modules qui lancent un binaire du projet (tests depuis la console, builds).
export {
  resolvePackageManager,
  packageManagerExecArgs,
  packageManagerUpdateInstallArgs,
  packageManagerCommandLines,
  packageManagerToolchain,
} from "./cli/packageManager";
export type {
  IPackageManagerResolution,
  IPackageManagerToolchain,
  IPackageManagerGithubSetup,
} from "./cli/packageManager";
// Le chemin du lanceur, résolu par le MANIFESTE — même motif : un shim
// `create-*`, un banc ou un script de déploiement ne doivent jamais deviner
// `node_modules/.bin/nodefony`, qui n'existe pas sous Windows.
export { nodefonyBin } from "./cli/nodefonyBin";
// Ce qu'une page AFFICHE pour installer : la commande, canal nommé, et la
// plage de Node.js — déduites du paquet, jamais écrites en dur (#784).
export {
  createAppCommand,
  describeNodeRange,
  npmChannelOf,
  NODE_ENGINE_LABEL,
  NODE_ENGINE_RANGE,
} from "./cli/installCommand";
// Rendu de la page de manuel, publié parce qu'une APPLICATION en a l'usage :
// ses commandes de module ne peuvent figurer dans la page du framework, et
// elle seule peut donc rendre la sienne. Publier la fonction évite qu'un
// projet réécrive un générateur roff à côté du nôtre.
// Dépréciés sur l'entrée principale (#1290) : ils tirent le générateur dans tout
// processus qui importe `nodefony`. Même chose pour les blocs marqués `nodefony/cli`
// ci-dessous.
export {
  /** @deprecated Importer depuis `nodefony/cli` — retiré de `nodefony` en 11.0 (#1330). */
  renderManPage,
  /** @deprecated Importer depuis `nodefony/cli` — retiré de `nodefony` en 11.0 (#1330). */
  escapeRoff,
  /** @deprecated Importer depuis `nodefony/cli` — retiré de `nodefony` en 11.0 (#1330). */
  MAN_PAGE_NAME,
} from "./cli/tooling";
export { default as Command } from "./command/Command";
export { default as Builder } from "./command/Builder";

// ─── Logging ──────────────────────────────────────────────────────────────────
export { default as Syslog } from "./syslog/Syslog";
export {
  NULL_LOG_SINK,
  STDERR_LOG_SINK,
  SYSLOG_LOG_CHANNEL,
} from "./syslog/Syslog";
export type { ILogSink, ILogChannel } from "./syslog/Syslog";
export { default as Pdu } from "./syslog/Pdu";
// Gate couleur ANSI des logs (résolue au boot) — payloads bruts hors TTY.
export {
  logColor,
  setLogColor,
  isLogColorEnabled,
  resolveColorEnabled,
} from "./syslog/logColor";
export { FileSink } from "./syslog/sinks/FileSink";
export type { FileSinkOptions } from "./syslog/sinks/FileSink";
// Log Backplane (LB.0/LB.1) — axe DESTINATION queryable (≠ ILogSink write texte).
export { pduToRecord } from "./syslog/drivers/ILogDriver";
export type {
  ILogDriver,
  ILogDriverCapabilities,
  ILogDriverProbe,
  ILogQueryCriteria,
  ILogQueryResult,
  ILogRecord,
  IPduLike,
} from "./syslog/drivers/ILogDriver";
export { filterPdus } from "./syslog/drivers/filterPdus";
export { pduProtocol } from "./syslog/drivers/pduProtocol";
export {
  accessStatusFamily,
  consoleRequestIds,
  findAccessLine,
  isConsolePath,
  isToolingRequestId,
  parseAccessLine,
  pduIsConsoleRequest,
  pduIsConsoleTraffic,
  pduIsModuleExcluded,
  TOOLING_REQUEST_ID_PREFIX,
} from "./syslog/drivers/pduConsole";
export type { IAccessLine } from "./syslog/drivers/pduConsole";
export type { LogProtocol } from "./syslog/drivers/pduProtocol";
export { pduFlowStep, FLOW_STEPS } from "./syslog/drivers/pduFlow";
export type { FlowStepId, FlowStepMeta } from "./syslog/drivers/pduFlow";
export { createMemoryLogDriver } from "./syslog/drivers/MemoryLogDriver";
export { createFileLogDriver } from "./syslog/drivers/FileLogDriver";
export type { FileLogDriverOptions } from "./syslog/drivers/FileLogDriver";
export { createLokiLogDriver } from "./syslog/drivers/LokiLogDriver";
export type { LokiLogDriverOptions } from "./syslog/drivers/LokiLogDriver";
export { createOpenSearchLogDriver } from "./syslog/drivers/OpenSearchLogDriver";
export type { OpenSearchLogDriverOptions } from "./syslog/drivers/OpenSearchLogDriver";
export type { FetchLike } from "./syslog/httpFetch";
export {
  registerLogDriver,
  setActiveLogDriver,
  getActiveLogDriver,
  getLogDriver,
  listLogDrivers,
  registerLogDriverFactory,
  getLogDriverFactory,
  listLogDriverFactories,
} from "./syslog/drivers/logDriverRegistry";
// La règle « envoyer ou seulement relire » des destinations natives — à
// appeler aussi par une destination tierce (Datadog…), jamais à recopier.
export { resolveLogPush } from "./syslog/drivers/builtinLogDrivers";
export type {
  ILogDriverFactory,
  ILogDriverContext,
  ILogDriverMount,
  ILogConfigLike,
} from "./syslog/drivers/logDriverRegistry";
export { registerBuiltinLogDrivers } from "./syslog/drivers/builtinLogDrivers";
export {
  ConsoleTransport,
  FileTransport,
  HttpTransport,
  SyslogTransport,
  BatchingHttpTransport,
  LokiTransport,
  OpenSearchTransport,
} from "./syslog/transports/index";
export type {
  FileTransportOptions,
  HttpTransportOptions,
  BatchTransportOptions,
  BatchTransportStats,
  LokiTransportOptions,
  OpenSearchTransportOptions,
} from "./syslog/transports/index";

// ─── JSON-RPC 2.0 — les briques PARTAGÉES par toutes les portes ───────────────
// Codes, formes de message, fabriques et classification d'une frame : une seule
// définition pour le pair temps réel ET la porte MCP, qui divergeaient en
// silence quand chacune portait sa copie. Isomorphe (aussi dans `nodefony/client`).
export {
  JSON_RPC_CANCEL_REQUEST,
  JSON_RPC_PROGRESS,
  JSON_RPC_VERSION,
  JsonRpcError,
  JsonRpcServerError,
  JsonRpcBaseProtocolError,
  classifyJsonRpcFrame,
  isJsonRpcId,
  isJsonRpcErrorObject,
  isNotification,
  jsonRpcRequest,
  jsonRpcNotification,
  jsonRpcSuccess,
  jsonRpcFailure,
} from "./jsonrpc/index";
// Clé d'idempotence d'une écriture — isomorphe (aussi dans `nodefony/client`) :
// le pont socket et le repli HTTP d'un même client partagent la même.
export { createIdempotencyKey } from "./realtime/idempotencyKey";
export type {
  JsonRpcId,
  JsonRpcFrameKind,
  IJsonRpcErrorObject,
  IJsonRpcRequest,
  IJsonRpcNotification,
  IJsonRpcSuccess,
  IJsonRpcFailure,
  IJsonRpcMessage,
} from "./jsonrpc/index";

// ─── Realtime (protocole JSON-RPC 2.0 isomorphe) ───────────────────────────────
export {
  default as JsonRpcPeer,
  RpcError,
  RpcEnvelope,
} from "./realtime/JsonRpcPeer";
export type {
  IRealtimePeer,
  RpcActionHandler,
  RpcCallHandler,
  TypedRpcCallHandler,
  IRpcCall,
  IRpcRequestOptions,
  IRpcProgress,
  IRpcProgressUpdate,
  RpcPart,
  RpcNotificationHandler,
  RpcMeta,
  RpcTracedResult,
  JsonRpcErrorObject,
  JsonRpcPeerOptions,
  IJsonRpcPeerHooks,
  IJsonRpcFrameSink,
  IJsonRpcWireSink,
  FrameAuditReason,
} from "./realtime/JsonRpcPeer";
export {
  IDENTITY_DEAD_CLOSE_CODE,
  ORIGIN_REFUSED_CLOSE_CODE,
  NOT_FOUND_CLOSE_CODE,
  IDENTITY_REFRESH_CLOSE_CODE,
  TOKEN_EXPIRED_CLOSE_CODE,
  BACKPRESSURE_CLOSE_CODE,
  TRY_AGAIN_LATER_CLOSE_CODE,
} from "./realtime/closeCodes";
export { decideBackpressure, nextDropBalance } from "./realtime/backpressure";
export type {
  BackpressurePolicy,
  BackpressureVerdict,
} from "./realtime/backpressure";
export type { TokenStatus } from "./realtime/tokenStatus";
export { TransportState } from "./realtime/IRealtimeTransport";
export type {
  IRealtimeTransport,
  TransportStateValue,
  RealtimeTransportFactory,
  RealtimeFrameData,
  RealtimeOutboundData,
} from "./realtime/IRealtimeTransport";
export type {
  IRealtimeSocket,
  IRealtimeChannel,
  IChannelStats,
  RealtimeHandler,
} from "./realtime/IRealtimeSocket";
export { rateChannel, parseRate, isRateChannel } from "./realtime/channelRate";
export type { RateBounds } from "./realtime/channelRate";
export {
  isRealtimePayload,
  realtimePayloadError,
  binaryPayloadLabel,
} from "./realtime/payload";
// Séries numériques sur le fil : octets petit-boutistes (#618 D5/D10), et
// charge de la sonde de débit (#618 D6) — isomorphes.
export {
  toLittleEndianBytes,
  fromLittleEndianBytes,
  PLATFORM_LITTLE_ENDIAN,
} from "./realtime/typedArrayBytes";
export type {
  NumericArray,
  INumericArrayConstructor,
} from "./realtime/typedArrayBytes";
export {
  THROUGHPUT_PAYLOAD_SIZES,
  isThroughputPayloadSize,
  createThroughputPayload,
} from "./realtime/throughputProbe";
export type { ThroughputPayloadSize } from "./realtime/throughputProbe";
export {
  SUPERVISION_HISTORY_COLUMNS,
  SUPERVISION_LOOP_BANDS,
} from "./realtime/supervisionHistory";
export type {
  ISupervisionHistory,
  SupervisionHistoryPoint,
} from "./realtime/supervisionHistory";
export { JSON_PROTOCOL } from "./realtime/IFrameCodec";
export type { IFrameCodec } from "./realtime/IFrameCodec";
export {
  JSON_FRAME_CODEC,
  JSON_BYTES_FRAME_CODEC,
  BYTES_MARKER,
  BYTES_MARKER_HEADER,
  containsBytes,
  textCodecForMarker,
} from "./realtime/jsonFrameCodec";
export {
  frameCodecSet,
  negotiateFrameCodec,
  adoptFrameCodec,
} from "./realtime/frameCodecNegotiation";
export type { IFrameCodecSet } from "./realtime/frameCodecNegotiation";
export {
  MAX_CHANNEL_PATTERN_WILDCARDS,
  channelPatternWeight,
  compileChannelPattern,
  countWildcards,
} from "./realtime/channelPattern";
export {
  NODEFONY_CHANNEL_NAMESPACE,
  PLATFORM_CHANNELS,
  PLATFORM_INBOUND,
  PLATFORM_BUS_CHANNELS,
  PLATFORM_BUS_PREFIX,
  PLATFORM_METHODS,
  PLATFORM_EVENTS,
  isPlatformBusChannel,
  isPriorityBusChannel,
  isPlatformChannel,
  startsWithCI,
} from "./realtime/platformChannels";
export { classifyNumberedChange } from "./realtime/numberedChange";
export {
  EMPTY_PRESENCE,
  PRESENCE_RESYNC_JITTER,
  PRESENCE_RESYNC_MS,
  PresenceView,
  isPresenceFrame,
} from "./realtime/presenceView";
export type { IPresenceSnapshot, IPresenceView } from "./realtime/presenceView";
export type { NumberedChangeOutcome } from "./realtime/numberedChange";
export type {
  PlatformChannel,
  PlatformInboundChannel,
  PlatformMethod,
} from "./realtime/platformChannels";
export type {
  IBackplaneInfo,
  IBackplaneQueueInfo,
  IRealtimeChannelStat,
  IRealtimeProbe,
  IPresenceProbe,
  IRealtimeHealth,
  IRealtimeClusterHealth,
  RealtimeHealthReport,
} from "./realtime/platformHealth";
export { runtimeMode } from "./runtime/runtimeMode";
export type { IRuntimeMode, RuntimeModeId } from "./runtime/runtimeMode";
export type {
  IPlatformRealtimeContract,
  PlatformServerToClient,
} from "./realtime/platformContract";
export {
  expectType,
  REALTIME_PRESENCE_METHOD,
} from "./realtime/RealtimeEventMap";
export type {
  EventsMap,
  ActionsMap,
  DefaultEventsMap,
  DefaultActionsMap,
  EventNames,
  EventPayload,
  ActionNames,
  ActionParams,
  ActionResult,
  ContractActionNames,
  ContractParams,
  ContractResult,
  TypedRpcActionHandler,
  Jsonify,
  IRealtimeContract,
  ContractServerEmit,
  ContractServerListen,
  ContractServerActions,
  ContractServerMethods,
  ContractClientEmit,
  ContractClientListen,
  ContractClientActions,
  ContractClientRoutes,
  ContractRouteSchemas,
  ContractMethodNames,
  BridgeVerb,
  IContractRoute,
  RoutesMap,
  ContractRouteBody,
  ContractRouteQuery,
  ContractRouteParams,
  ContractRouteResult,
  RoutePathParamNames,
  RealtimeIdentity,
  IRealtimeWelcome,
  IRealtimeDenied,
  RealtimeDeniedReason,
  IRealtimeSubscribed,
  IRealtimeClosed,
  RealtimeClosedReason,
  IPresenceEntry,
  PresencePairs,
  PresenceStates,
  IRealtimePresenceHead,
  IRealtimePresenceChanges,
  IRealtimePresenceList,
  IRealtimePresenceDelta,
  IRealtimePresenceCount,
  RealtimePresenceFrame,
} from "./realtime/RealtimeEventMap";
export type {
  ISubscriberIdentity,
  IChannelAdmission,
  IChannelAdmissionGrant,
  ChannelAdmissionVerdict,
  ChannelAllowFunction,
  ChannelAdmissionClass,
  ChannelAllow,
  IChannelPolicy,
  IChannelPolicies,
  IChannelPresenceOptions,
} from "./realtime/channelAdmission";
export {
  admissionGenerationOf,
  isAdmissionGranted,
  isMembershipGeneration,
} from "./realtime/channelAdmission";
export {
  USER_CHANNEL_PREFIX,
  userChannel,
  isOwnUserChannel,
} from "./realtime/userChannel";
export type { UserChannelPayload } from "./realtime/userChannel";
export { IN_APP_NOTIFICATION_KIND } from "./realtime/inAppNotification";
export type { IInAppNotification } from "./realtime/inAppNotification";

// ─── Errors ───────────────────────────────────────────────────────────────────
export { default as nodefonyError, registerErrorAdapter } from "./Error";
export type { IErrorAdapter, ICodedError } from "./Error";

// ─── Finder / Files ───────────────────────────────────────────────────────────
export { default as Finder } from "./finder/Finder";
export { default as File } from "./finder/File";
export { default as Result } from "./finder/Result";
export { default as FileClass } from "./FileClass";
export { default as FileResult } from "./finder/FileResult";

// ─── Services ─────────────────────────────────────────────────────────────────
export { default as Fetch } from "./service/fetchService";
export { default as GitService } from "./service/gitService";
export type { GitInfo } from "./service/gitService";
export { default as Injector } from "./kernel/injector/injector";

// ─── Cluster (mode multi-process sans PM2 — cgroup-aware) ─────────────────────
export {
  resolveWorkerCount,
  readCgroupCpuQuota,
} from "./service/cluster/cpuQuota";
export type {
  ResolveWorkerOptions,
  FileReader,
} from "./service/cluster/cpuQuota";
export { resolveTopology, loadClusterConfig } from "./service/cluster/topology";
export {
  ProcessProbe,
  readEventLoopDelay,
  EVENT_LOOP_RESOLUTION_MS,
  eventLoopLagMs,
} from "./service/cluster/processProbe";
export type {
  IProcessHealth,
  IEventLoopDelay,
} from "./service/cluster/processProbe";
export { RichProcessProbe } from "./service/cluster/richProcessProbe";
export type { IProcessRich } from "./service/cluster/richProcessProbe";
export {
  MEMORY_INCLUDES,
  MEMORY_ZONE_KINDS,
  isMemoryFootprint,
  packageFromNodeModules,
  parseMemoryInclude,
  readMemoryFootprint,
  renderMemoryFootprint,
  summarizeSmaps,
} from "./service/memoryFootprint";
export type {
  IAnonymousMapping,
  ILoadedModulesReport,
  ILoadedPackage,
  IMemoryFootprint,
  IMemoryFootprintOptions,
  IMemoryFootprintSources,
  IMemoryZone,
  IMemoryZonesReport,
  ISmapsSummary,
  MemoryZoneKind,
} from "./service/memoryFootprint";
export {
  setOrmHealthProvider,
  readOrmHealth,
  setOrmRichProvider,
  readOrmRich,
} from "./service/cluster/instanceProbe";
export type {
  IOrmLeanHealth,
  IInstanceErrorHealth,
} from "./service/cluster/instanceProbe";
export type {
  WorkersSetting,
  IClusterConfig,
  Topology,
  TopologySource,
  ResolveTopologyOptions,
} from "./service/cluster/topology";
export {
  ClusterManager,
  computeBackoff,
  readWorkerSlot,
} from "./service/cluster/ClusterManager";
export type {
  ClusterManagerOptions,
  IClusterRuntime,
  IClusterWorker,
  ClusterScheduler,
} from "./service/cluster/ClusterManager";
export { ClusterRelay } from "./service/cluster/ClusterRelay";
export type {
  IRelayWorker,
  ClusterRelayOptions,
} from "./service/cluster/ClusterRelay";
export { ClusterProbeAggregator } from "./service/cluster/ClusterProbeAggregator";
export type {
  IProbeWorker,
  ClusterProbeAggregatorOptions,
} from "./service/cluster/ClusterProbeAggregator";
export {
  CLUSTER_RT_KIND,
  CLUSTER_IPC_SERIALIZATION_ENV,
  CLUSTER_IPC_ADVANCED,
  CLUSTER_PROBE_KIND,
  CLUSTER_PROBE_SNAPSHOT_KIND,
  CLUSTER_PROBE_CTL_KIND,
  CLUSTER_PROBE_ENRICH_KIND,
  isClusterMessage,
  isClusterProbeCtl,
  isClusterProbeEnrich,
} from "./service/cluster/clusterMessage";
export type {
  IClusterMessage,
  IClusterProbeCtl,
  IClusterProbeEnrich,
  ClusterProbeFacet,
} from "./service/cluster/clusterMessage";

// ─── Runtime (P1.4 — AsyncLocalStorage) ───────────────────────────────────────
export { default as RequestContext } from "./runtime/RequestContext";
export type {
  RequestContextPayload,
  IProfilerQuery,
  IRequestUser,
} from "./runtime/RequestContext";
export { redactSecrets, redactUrlCredentials } from "./runtime/redact";
export { identityHint } from "./runtime/identityHint";
export { frameIndexOf, frameRequestId } from "./runtime/frameRequestId";
export {
  AUTH_API_BASE,
  WEBAUTHN_API_BASE,
  OAUTH2_API_BASE,
  AUTH_LOGIN_PATH,
  AUTH_LOGIN_TOTP_PATH,
  AUTH_LOGOUT_PATH,
  AUTH_ME_PATH,
  CSRF_COOKIE_NAME,
  CSRF_HEADER_NAME,
  replayHeaders,
  WEBAUTHN_LOGIN_OPTIONS_PATH,
  WEBAUTHN_LOGIN_VERIFY_PATH,
  WEBAUTHN_STATUS_PATH,
  OAUTH2_PROVIDERS_PATH,
  oauth2AuthorizePath,
  OAUTH2_FAILED_REASON,
  OAUTH2_CANCELLED_REASON,
  LOGIN_PAGE_PATH,
  loginPagePath,
  LOGIN_PAGE_ASSETS_BASE,
  LOGIN_PAGE_SCRIPT_PATH,
  LOGIN_PAGE_THEME_KEY,
  LOGIN_PAGE_STYLE_PATH,
  LOGIN_PAGE_LAYOUTS,
  LOGIN_PAGE_SKINS,
  LOGIN_PAGE_SKIN_SPECS,
  DEFAULT_LOGIN_PAGE_SKIN,
  isLoginPageSkin,
  loginPageSkinFile,
  MFA_METHOD_TOTP,
  INSECURE_TRANSPORT_MESSAGE,
  SESSION_AUTH_CHALLENGE,
} from "./runtime/authRoutes";
export type {
  LoginPageLayout,
  LoginPageSkin,
  ILoginPageSkinSpec,
  ILoginPageProvider,
  ILoginPageDescription,
  ILoginPageHero,
} from "./runtime/authRoutes";
export { safeRedirectPath } from "./runtime/safeRedirect";
export {
  deriveKey,
  encryptSecret,
  decryptSecret,
  generateEphemeralKey,
  generateApplicationSecrets,
  APPLICATION_SECRET_KEYS,
} from "./runtime/secretCipher";
export type {
  IKeyDerivation,
  ApplicationSecretKey,
} from "./runtime/secretCipher";
export {
  DEFAULT_LOCALE,
  canonicalLocale,
  createLocaleLookup,
  lookupLocale,
} from "./runtime/locale";
export type { RequestedLocales } from "./runtime/locale";
export { parseBareOrigin } from "./runtime/bareOrigin";
export { CSP_NONCE_META_PROPERTY, cspNonceMetaTag } from "./runtime/cspNonce";
export {
  CSP_REPORT_PATH,
  CSP_REPORT_GROUP,
  CSP_REPORT_MAX_BYTES,
} from "./runtime/cspReport";
export type { ICspViolation, ICspReportsSnapshot } from "./runtime/cspReport";
export {
  readDocScope,
  isDocVisible,
  isFrameworkRepository,
} from "./runtime/docScope";
export type { DocScope } from "./runtime/docScope";
export {
  SESSION_AUTH_AT_KEY,
  SESSION_AMR_KEY,
  readSessionAuthentication,
} from "./runtime/sessionAuthentication";
export type { ISessionAuthentication } from "./runtime/sessionAuthentication";
export {
  IMMUTABLE_ASSETS_FILE,
  IMMUTABLE_CACHE_CONTROL,
} from "./runtime/staticAssets";
export type { IImmutableAssetsList } from "./runtime/staticAssets";
export {
  loadEnv,
  findLegacyEnvFiles,
  legacyEnvMessage,
  ENV_FILE,
} from "./runtime/loadEnv";
export type { ILoadEnvOptions } from "./runtime/loadEnv";
export { withTimeout, TimeoutError } from "./runtime/withTimeout";
export { GcScheduler } from "./runtime/GcScheduler";
export type { IGcSchedulerOptions } from "./runtime/GcScheduler";
export {
  RevocationWatch,
  REVOCATION_REVALIDATE_MS,
  IDENTITY_CHANGED_EVENT,
} from "./runtime/RevocationWatch";
export type {
  IRevocationPolicy,
  IIdentityChangedEvent,
} from "./runtime/RevocationWatch";

// ─── Decorators ───────────────────────────────────────────────────────────────
export {
  injectable,
  Inject,
  services,
} from "./kernel/decorators/kernelDecorator";
export type { DIScope, InjectableOptions } from "./kernel/injector/injector";

// ─── Utilities ────────────────────────────────────────────────────────────────
export {
  extend,
  typeOf,
  isPromise,
  thenMaybe,
  finallyMaybe,
  isEmptyObject,
  isPlainObject,
  ownField,
  isUndefined,
  isRegExp,
  isContainer,
  isFunction,
  isArray,
  stripTrailingSlashes,
  escapeRegExp,
  isLoopbackHostname,
  thrownMessage,
} from "./Tools";
export type { MaybePromise } from "./Tools";

// ─── Config (defineConfig — back-only, zod peerDep core, D1) ──────────────────
// Absent du barrel browser (src/client/index.ts) → 0 zod côté client.
export { defineConfig, isConfigDescriptor } from "./config/defineConfig";
export type { AppConfigDescriptor } from "./config/defineConfig";
export { use } from "./config/use";
export type { NodefonyModuleConfig, ConfigOf, UseOptions } from "./config/use";
export { overlayConfig, useConfig } from "./config/overlay";
export type { NodefonyModuleOverlay, OverlayOf } from "./config/overlay";
export {
  defineEnv,
  envString,
  envNumber,
  envBoolean,
  envEnum,
  isSensitiveEnvVar,
  envVarPlacement,
  getEnvCatalog,
} from "./config/defineEnv";
export type {
  EnvVarKind,
  EnvVarPlacement,
  EnvVarMeta,
  NamedEnvVarMeta,
} from "./config/defineEnv";
export { renderEnvExample } from "./config/envExample";
export { defaultAppConfig } from "./config/defaults";
export {
  parseNfEnvOverrides,
  applyResolvedPath,
  withResolvedPath,
  readResolvedPath,
} from "./config/envOverride";
export type { NfEnvOverride } from "./config/envOverride";
export { flattenConfigSchema } from "./config/schemaCatalog";
export { applyEnvShortcuts, collectEnvShortcuts } from "./config/envShortcuts";
export type { IAppliedEnvShortcut, IEnvShortcut } from "./config/envShortcuts";
export type { ISchemaLeaf } from "./config/schemaCatalog";
export {
  computeConfigProvenance,
  aggregateProvenance,
  extractJsonSchemaDefaults,
} from "./config/configProvenance";
export type { ConfigOrigin } from "./config/configProvenance";
export {
  appConfigSchema,
  appConfigJsonSchema,
  validateAppConfig,
} from "./config/schema";
export type { AppConfig } from "./config/schema";
export { configReactivity, getConfigReactivity } from "./config/reactivity";
export type { Reactivity } from "./config/reactivity";
export type { IConfigFieldMeta } from "./config/configMeta";
export {
  resolveInfra,
  resolveAutoStore,
  resolveExplicitStore,
  durableStoreRemedy,
  deriveStoreBackend,
  readStoreLocation,
  readStoreConnector,
  parseDatabaseUrl,
  sqliteFilenameFromUrl,
  AUTO_STORE,
  EMPTY_INFRA,
} from "./config/infra";
export type {
  IInfra,
  IInfraDatabase,
  IInfraCache,
  IInfraLogs,
  IAutoStoreResolution,
  IStoreConnectivity,
  IStoreResolution,
  StoreProvenance,
  InfraSqlDialect,
  DatabaseFamily,
  StoreKind,
  InfraEnvSource,
} from "./config/infra";
export type {
  AppConfigInput,
  ResolvedAppConfig,
  ConfigInput,
  ConfigContext,
  KnownModule,
  ModuleEntryInput,
  ModuleManifestInput,
  AppMeta,
  ServersConfig,
  HttpServerConfig,
  HttpsServerConfig,
  LogConfig,
  LogFileConfig,
  RequestLoggerConfig,
  LogDestinationConfig,
  LokiDestinationConfig,
  OpenSearchDestinationConfig,
} from "./config/types";

// ─── Types & Interfaces ───────────────────────────────────────────────────────
export type { IKernel, KernelNetworkResult } from "./types/IKernel";
export type { IServerKernel, IStartedServer } from "./types/IServerKernel";
export type {
  IModuleManifest,
  IModuleManifestEntry,
  ModulePolicy,
} from "./types/IModuleManifest";
export type {
  IService,
  DefaultOptionsService,
  EventListener,
} from "./types/IService";
export type { IContainer, IScope } from "./types/IContainer";
export type { IModule } from "./types/IModule";
export type {
  IAdminApi,
  IAdminRegistry,
  IAdminEndpoint,
  IAdminPageCapabilities,
  IAdminDescriptor,
  IAdminRequest,
  IAdminResponse,
  AdminHandler,
  AdminHttpMethod,
} from "./types/IAdminApi";
// Lecture de l'état de l'application par le plan d'administration — la table
// des sujets et sa résolution, partagées par TOUTES les portes (commande
// `inspect`, serveur MCP du devkit). Une seule table, sinon elles divergent.
export {
  INSPECT_SUBJECTS,
  readAdminSubject,
  callAdminEndpoint,
  unwrapAdminResult,
} from "./kernel/inspect/adminSubjects";
export type {
  IInspectSubject,
  IAdminBrokerLike,
  IAdminCall,
  InspectFailure,
  InspectResult,
} from "./kernel/inspect/adminSubjects";

// Porte UNIQUE d'exécution du plan d'administration : RBAC, porte d'idempotence
// éventuelle, handler, normalisation. La route HTTP (framework), le pont WS-RPC,
// la commande `inspect` et le serveur MCP l'appellent tous — ils ne diffèrent
// que par la RÉSOLUTION de l'endpoint et par l'emballage de l'issue.
export {
  executeAdminEndpoint,
  normalizeAdminResult,
} from "./kernel/adminPlane/executeAdmin";
export type {
  IAdminExecution,
  IAdminExecuteInput,
  IAdminGateVerdict,
  AdminGate,
} from "./kernel/adminPlane/executeAdmin";
export {
  isAdminGranted,
  resolveAdminRole,
  ADMIN_DEFAULT_ROLE,
} from "./kernel/adminPlane/adminRbac";
// L'identité que chaque porte PRÉSENTE au plan d'administration — elle se
// passe, elle ne se fabrique pas.
export {
  localOperatorCaller,
  adminCallerFromMcp,
  adminWriterFromMcp,
  rolesFromScopes,
  refusedAdminScopes,
  isAdminWriteScope,
  ADMIN_SCOPE_READ,
  ADMIN_SCOPE_WRITE,
  ADMIN_SCOPE_USERS_WRITE,
  ADMIN_SCOPE_SESSIONS_WRITE,
  ADMIN_SCOPE_APIKEYS_WRITE,
  ADMIN_SCOPE_WEBHOOKS_WRITE,
  ADMIN_SCOPE_LOGS_WRITE,
  ADMIN_WRITE_SCOPES,
} from "./kernel/adminPlane/adminCaller";
export type {
  AdminWriteScope,
  IAdminCaller,
} from "./kernel/adminPlane/adminCaller";
// Le catalogue de LECTURE du plan d'administration — ce que l'outil MCP
// `nodefony_admin_list` rend, publié pour que le devkit le serve sans recopie.
export {
  adminReadCatalog,
  findAdminReadEntry,
} from "./kernel/adminPlane/catalog";
export type { IAdminCatalogView } from "./kernel/adminPlane/catalog";
// Découpe d'un markdown par ses titres — le plan d'une page de documentation,
// puis une section. Partagée par le serveur MCP (cœur) et le plan
// d'administration (framework) : une page de 80 ko ne se rend pas entière.
export {
  outlineMarkdown,
  extractMarkdownSection,
} from "./kernel/inspect/docOutline";
export type { IMarkdownSection } from "./kernel/inspect/docOutline";
export type {
  IIdempotencyStore,
  IIdempotencyKeyEntry,
  IIdempotencyListQuery,
  IdempotencyOutcome,
  IdempotentResponse,
} from "./types/IIdempotencyStore";
export type { IPage, IPageQuery, ISortableSource } from "./types/IPage";
export type {
  IProfileEntry,
  IProfilePhase,
  IProfileQuery,
  IProfileSecurity,
  IProfileSummary,
  IStatusBreakdown,
  IPhaseTotal,
  IRouteStats,
  INPlusOne,
  ISqlShapeStats,
  IErrorSample,
  IProfileReport,
} from "./types/IProfile";
export type { PartialInput } from "./types/PartialInput";
export {
  assertPageQuery,
  PaginationModeError,
  CursorOrderError,
} from "./runtime/pageGuard";
export type { PaginationMode } from "./runtime/pageGuard";
export { scanPage, MAX_SCAN } from "./runtime/scanPage";
export type { IScanBatch } from "./runtime/scanPage";
export {
  isStandardSchema,
  standardJsonSchemaOf,
  SchemaValidationError,
  toSchemaValidationIssues,
} from "./runtime/standardSchema";
// Gabarit d'un chemin de route (`/chat/messages/{id}`) — lu, rempli et vérifié
// hors du routeur ; isomorphe (aussi dans `nodefony/client`).
export {
  routePathParams,
  bridgeServesVerb,
  isSimpleRouteTemplate,
  fillRoutePath,
} from "./runtime/routePath";
export type {
  IStandardSchemaV1,
  IStandardSchemaProps,
  IStandardSchemaTypes,
  IStandardSchemaIssue,
  IStandardSchemaPathSegment,
  IStandardSchemaSuccess,
  IStandardSchemaFailure,
  IStandardJsonSchemaConverter,
  ISchemaValidationIssue,
  StandardSchemaResult,
  InferSchemaInput,
  InferSchemaOutput,
} from "./runtime/standardSchema";
export {
  parsePageQuery,
  PageQueryError,
  PAGE_QUERY_KEYS,
} from "./runtime/pageQuery";
export {
  compareByOrder,
  pickOrder,
  renameOrderFields,
} from "./runtime/pageSort";
export type { FieldReader } from "./runtime/pageSort";
export type {
  PageQuerySource,
  IParsePageQueryOptions,
} from "./runtime/pageQuery";
export { parseFilters } from "./runtime/pageFilters";
export type {
  FilterKind,
  FilterDef,
  IFilterSpec,
  FilterValue,
  FilterValues,
  IParseFiltersOptions,
} from "./runtime/pageFilters";
export {
  countFacets,
  facetDimensions,
  UNKNOWN_COUNT,
} from "./runtime/pageFacets";
export type { FacetCount, FacetCounts, IFacetSpec } from "./runtime/pageFacets";
export type { ISyslog } from "./types/ISyslog";
export type { ITransport } from "./types/ITransport";
export type { EnvironmentType, DebugType } from "./types/globals";

export type { DynamicService, Scopes, ProtoService } from "./Container";
export { Scope } from "./Container";

export { SEVERITY_NAMES, BROWSER_ORIGIN } from "./syslog/Pdu";
export type { Message, Msgid, Pci, Severity, SeverityName } from "./syslog/Pdu";

export type {
  KernelEventsType,
  ServiceWithInit,
  ServiceConstructor,
  TypeKernelOptions,
} from "./kernel/Kernel";
export type {
  FamilyType,
  NetworkInterface,
  FilterInterface,
} from "./kernel/kernelNetwork";

// Profil d'exécution d'un run : la commande DÉCLARE ce dont elle a besoin
// (serveurs, durée de vie, TTY, infrastructure). Exporté parce qu'une commande
// de module tiers doit pouvoir le déclarer — sans ces valeurs, elle recopierait
// un littéral qui figerait un axe le jour où il en naît un cinquième.
export type { IRunProfile, RunLifetime } from "./kernel/runProfile";
export {
  CONSOLE_RUN_PROFILE,
  CONSOLE_DATA_RUN_PROFILE,
  CONSOLE_SCHEMA_RUN_PROFILE,
  runIsLongLived,
  mayOpenConnections,
  runNeedsExternalServices,
  runWillServeTraffic,
  runWorksOnSchema,
  storeConnectivity,
} from "./kernel/runProfile";
// Tâche de fond d'un service (périodique, ou unique au démarrage) : seulement
// quand l'app sert du trafic, et dans UN worker de la grappe — le `setInterval`
// d'un `init()` tournait aussi dans `orm:migrate` et dans chaque worker.
export {
  schedulePeriodic,
  runOnceAtStartup,
  isLeadWorker,
} from "./kernel/periodicTask";
export type {
  IPeriodicTaskOptions,
  IPeriodicHost,
  IPeriodicKernel,
} from "./kernel/periodicTask";
// File d'envoi commune des messages sortants (webhooks, notifications) : file
// bornée, réessais, identifiant stable, pertes comptées — une seule copie (ADR-0031 N6).
export {
  DeliveryQueue,
  backoffMs,
  MAX_TIMER_DELAY_MS,
} from "./delivery/DeliveryQueue";
export type {
  DeliveryOutcome,
  DeliverySettlement,
  IDeliveryCounters,
  IDeliveryJob,
  IDeliveryQueueOptions,
  IDeliveryRecord,
  IDeliveryStore,
  IEnqueueOptions,
} from "./delivery/DeliveryQueue";
// Boîte d'envoi durable (ADR-0031 N3) : contrat partagé par les rangements
// Drizzle et Mongoose, implémentation mémoire de référence.
export { MemoryDeliveryOutbox } from "./delivery/MemoryDeliveryOutbox";
export {
  registerDeliveryOutbox,
  getDeliveryOutboxFactory,
  listDeliveryOutboxes,
} from "./delivery/deliveryOutboxRegistry";
export type { DeliveryOutboxFactory } from "./delivery/deliveryOutboxRegistry";
export type {
  IDeliveryOutbox,
  IOutboxRecord,
} from "./delivery/IDeliveryOutbox";
// Registre des désinscriptions (ADR-0031 N8) : contrat partagé par les
// rangements Drizzle et Mongoose, implémentation mémoire de référence (tests).
export { MemoryUnsubscribeStore } from "./delivery/MemoryUnsubscribeStore";
export {
  registerUnsubscribeStore,
  getUnsubscribeStoreFactory,
  listUnsubscribeStores,
} from "./delivery/unsubscribeStoreRegistry";
export type { UnsubscribeStoreFactory } from "./delivery/unsubscribeStoreRegistry";
export {
  UNSUBSCRIBE_ALL_TOPICS,
  UNSUBSCRIBE_FIELD_LENGTHS,
  UNSUBSCRIBE_SOURCES,
} from "./delivery/IUnsubscribeStore";
export type {
  IUnsubscribeRecord,
  IUnsubscribeStore,
  UnsubscribeSource,
} from "./delivery/IUnsubscribeStore";

export type {
  IBootReport,
  IBootFailure,
  IBootServerInfo,
  IBootModuleGated,
  IBootNotice,
  IBootLink,
  IBootLinkDeclaration,
  BootNoticeLevel,
} from "./kernel/bootReport";

// Lecture des zones du pare-feu pour le bilan de démarrage — la règle « zone
// applicative ou aire du framework » vit ici, une seule fois : le détail du
// bilan et le point d'attention de `@nodefony/security` l'appellent tous deux.
export { cleanZonePattern, isFrameworkZone } from "./service/dev/firewallZones";
export type { IFirewallZoneView } from "./service/dev/firewallZones";

// Disponibilité du processus — un composant qui a un état d'amorçage (schéma en
// retard, cache froid) retient `/readyz` via `kernel.setReadiness(...)`.
export type { IReadinessContributor } from "./kernel/readinessRegistry";

export type { OptionsCommandInterface } from "./command/Command";
export { describeCommandInput } from "./command/commandInput";
export type {
  CommandArgv,
  CommandInput,
  ICommandAgentTool,
  ICommandInputProperty,
  ICommandInputSchema,
} from "./command/commandInput";
export type { ILiveCommand } from "./kernel/CliKernel";
export type {
  ICommandResult,
  ICompleteContext,
  ICompletionItem,
  IReadStateContext,
} from "./command/readState";

// ─── Introspection des process de DÉVELOPPEMENT (ps + sonde ports + pidfile) ──
// Node-only (spawn `ps`, sonde TCP) — absent du bundle browser (src/client). Source
// de vérité PARTAGÉE entre la CLI (`nodefony status`) et le data plane Studio
// (`GET /nodefony/kernel/api/processes`) → même topologie affichée des deux côtés.
export {
  collectDevStatus,
  buildDevStatus,
} from "./service/dev/devStatusReport";
export type { DevStatusReport } from "./service/dev/devStatusReport";
export {
  detectRuntimeMode,
  runtimeModes,
  findRuntimeConflict,
  // State file runtime — le serveur PUBLIE ses ports effectifs (`@nodefony/http`
  // l'écrit après le listen), `status`/`stop`/readiness les LISENT. Sans ce canal,
  // `servers.portPolicy: "auto"` rendrait ces outils aveugles (ils sondaient
  // `[5151, 5152]` en dur).
  writeRuntimeState,
  readRuntimeState,
  clearRuntimeState,
  defaultDevPorts,
  // Le port publié se DIT : `servedUrl` compose l'adresse à viser (le serveur est
  // seul à connaître son protocole), `detectPortShift` constate l'écart entre le
  // port voulu et le port servi — implémentation unique de cette comparaison.
  servedUrl,
  detectPortShift,
  readyAnnouncement,
  // Verrou de génération de code — le serveur DIT au superviseur dev « je suis en train
  // d'écrire, ne me redémarre pas ». Sans lui, un scaffold (qui écrit dans `nodefony/` et
  // `index.ts`, précisément là où le watcher regarde) déclenche un redémarrage AU MILIEU
  // du job et tue le `npm install` en cours.
  suspendSupervisor,
  resumeSupervisor,
  readSupervisorSuspension,
  // Arrêt d'un ARBRE de process — implémentation UNIQUE du dépôt (groupe POSIX /
  // `taskkill /T` Windows). Exposée parce que tout superviseur d'enfants en a besoin
  // hors du cœur (Vite et son service esbuild) : la recopier ailleurs ferait
  // réapparaître, dans le paquet suivant, l'angle mort qu'on vient de fermer ici.
  signalProcessGroup,
  // Le même arrêt d'arbre, à partir de la POIGNÉE d'un enfant : il refuse de viser
  // un enfant déjà sorti dont le PID a pu être réattribué (Windows le fait aussitôt,
  // et `taskkill /T` emporterait l'arbre d'un étranger). La voie à prendre dès
  // qu'on tient le `ChildProcess`.
  signalChildTree,
  type HeldChild,
  // Préfixe du titre des hôtes Vite : `nodefony status`/`stop` le reconnaissent
  // en tête de ligne `ps`. Exposé pour que `@nodefony/frontend` compose le titre
  // sur LA constante, jamais sur une copie du littéral.
  DEV_VITE_PREFIX,
  // Sonde « quelqu'un écoute-t-il ici ? » — une connexion en boucle locale, donc
  // AUCUN outil système. Exposée pour la même raison que le kill d'arbre : hors du
  // cœur, la question se repose (un banc qui attend un serveur, une app qui vérifie
  // qu'un port est rendu), et la réponse improvisée est toujours `lsof` — qui
  // n'existe pas sous Windows et fait conclure « personne n'écoute » là où le
  // serveur écoute très bien.
  isPortListening,
  // Politique de port (`auto` glisse, `strict` échoue) — le serveur la suit au
  // bind, `nodefony doctor` la suit pour dire si un port tenu est un problème.
  resolvePortPolicy,
} from "./service/dev/devProcess";
export type {
  DevProcessInfo,
  DevProcessRole,
  RuntimeMode,
  PortState,
  PortPolicy,
  RuntimeState,
  PortShift,
  ReadyAnnouncement,
  SupervisorLock,
  TreeSignalOutcome,
} from "./service/dev/devProcess";
// Services de longue durée tenus par un process (ADR-0030) : le TENEUR (lancer,
// prouver la vie, relancer, tuer l'arbre) et le canal qu'un module hôte sert.
// Exposés parce que les hôtes vivent hors du cœur (Vite dans @nodefony/frontend,
// demain un backend d'inférence) — chacun RÉUTILISE ce cycle, ne le recopie pas.
export { HostHolder } from "./service/dev/HostHolder";
export type {
  HeldHostState,
  IHostHolderOptions,
  IHeldHostStatus,
  IHostTuning,
} from "./service/dev/HostHolder";
// Le plan qu'un serveur déclare à son superviseur pour lui faire PORTER ses
// services (ADR-0030 §D3-§D5) — envoyé par `kernel.supervisorLink`.
export { DEV_CHANNEL, heldPlanProblem } from "./service/dev/devChannel";
export type {
  IDevHeldOwners,
  IDevHeldPlan,
  IDevHeldPlanAck,
  IDevHeldState,
  IHeldServiceDeclaration,
} from "./service/dev/devChannel";
// Le client qu'un module obtient par `kernel.supervisorLink.heldServices(owner)`.
export { HELD_PLAN_ACK_TIMEOUT_MS } from "./kernel/heldServicesClient";
export type { IHeldServicesClient } from "./kernel/heldServicesClient";
export {
  HELD_CHANNEL,
  isHeldHostMessage,
  serveHeldService,
  serveHeldServiceIfMain,
} from "./service/dev/heldChannel";
export type {
  HeldJson,
  HeldJsonObject,
  IHeldServiceImpl,
  ProcessOutputStream,
} from "./service/dev/heldChannel";

// ─── Scaffold (création app/module/…) : spec déclarative + moteur PUR ─────────
// Trois fronts, UN moteur : CLI rapide (argv), CLI interactif (readline) et le
// futur data plane Studio (`GET spec` en JSON → formulaire → `POST run`). La
// spec est 100 % JSON-able ; runScaffold n'a aucune I/O terminal.
export { getScaffoldSpec } from "./cli/scaffold/spec";
// La liste des moteurs front est la MÊME pour la commande qui en pose un
// (`create front --frontend`) et pour qui doit en NOMMER un à l'utilisateur —
// `@nodefony/frontend` la cite au démarrage quand aucune interface n'est posée.
// Recopiée, elle survivrait à l'ajout d'un moteur sans le dire.
export { FRONTEND_CHOICES } from "./cli/scaffold/spec";
// Les familles de `create notification`, et celles qui sont de la publicité :
// `@nodefony/notification` compose et contrôle chaque gabarit que le générateur
// pose, et sa liste est CELLE-CI — une famille ajoutée sans gabarit, ou un
// dossier sans famille, se voit à son banc au lieu de partir sur npm.
export {
  NOTIFICATION_KIND_CHOICES,
  NOTIFICATION_PROMOTIONAL_KINDS,
} from "./cli/scaffold/spec";
export type { TNotificationKindChoice } from "./cli/scaffold/spec";
// La grammaire des champs d'une entité — le SEUL analyseur. Studio compose des
// champs dans une interface et confronte sa sérialisation à celui-ci.
export {
  parseEntityFields,
  formatEntityField,
  EntityFieldError,
  ENTITY_FIELD_TYPES,
} from "./cli/scaffold/entityFields";
// « Cette question se pose-t-elle ici ? » — la MÊME réponse pour le dialogue du
// terminal, son récapitulatif et le formulaire de Studio.
export { capAllows } from "./cli/scaffold/spec";
// Le câblage des agents choisis à la création : UNE construction d'appel, servie
// au terminal comme à Studio. Recopiée, elle divergerait au premier drapeau.
export {
  /** @deprecated Importer depuis `nodefony/cli` — retiré de `nodefony` en 11.0 (#1330). */
  argvMcpWiring,
  /** @deprecated Importer depuis `nodefony/cli` — retiré de `nodefony` en 11.0 (#1330). */
  mcpWiringPlan,
} from "./cli/tooling";
export type {
  IScaffoldQuestion,
  IScaffoldTypeSpec,
  TFrontendChoice,
  TPresetChoice,
  TScaffoldCap,
} from "./cli/scaffold/spec";
export { listTargets } from "./cli/scaffold/targets";
export { findProjectRoot } from "./cli/projectRoot";
export {
  /** @deprecated Importer depuis `nodefony/cli` — retiré de `nodefony` en 11.0 (#1330). */
  runScaffold,
  /** @deprecated Importer depuis `nodefony/cli` — retiré de `nodefony` en 11.0 (#1330). */
  resolveAnswers,
  /** @deprecated Importer depuis `nodefony/cli` — retiré de `nodefony` en 11.0 (#1330). */
  scaffoldCaps,
  /** @deprecated Importer depuis `nodefony/cli` — retiré de `nodefony` en 11.0 (#1330). */
  getScaffoldContext,
  // Les choix RÉELS d'une question (`optionsFrom`) — une règle pour le terminal
  // et pour Studio, qui reçoit sa spec déjà hydratée.
  /** @deprecated Importer depuis `nodefony/cli` — retiré de `nodefony` en 11.0 (#1330). */
  hydrateQuestion,
  // Le module de la démo rendu dans un dossier, sans câbler d'application :
  // `create app --demo` et l'application de développement du dépôt.
  /** @deprecated Importer depuis `nodefony/cli` — retiré de `nodefony` en 11.0 (#1330). */
  renderDemoModule,
} from "./cli/tooling";
export type {
  /** @deprecated Importer depuis `nodefony/cli` — retiré de `nodefony` en 11.0 (#1330). */
  IScaffoldContext,
  /** @deprecated Importer depuis `nodefony/cli` — retiré de `nodefony` en 11.0 (#1330). */
  IScaffoldConnector,
} from "./cli/tooling";
// Les fichiers qu'un paquet LIVRE à l'application (`nodefony.contribute` dans
// son package.json) : le cœur exécute la contribution sans connaître le paquet.
export {
  runAppContributions,
  createAppContributionContext,
  contributionFingerprint,
  readScaffoldLock,
  SCAFFOLD_LOCK_FILE,
} from "./cli/contributions";
export type {
  IAppContributionContext,
  IAppContributionReport,
  IContributionRequirement,
  IContributionWriteOptions,
  IHeldContribution,
  IScaffoldLock,
  IScaffoldLockPackage,
  TAppContributor,
} from "./cli/contributions";
// Où une app créée DEPUIS LE WEB a le droit de naître. En CLI la destination est le
// `cwd` (l'utilisateur est chez lui) ; par le réseau, elle doit être RECOMPOSÉE côté
// serveur sous une racine autorisée — un endpoint qui écrit au chemin qu'on lui donne
// écrit aussi dans `/etc`.
export {
  resolveScaffoldDestination,
  isSafeSubPath,
  isInsideRoot,
  ScaffoldDestinationError,
  APP_NAME_RE,
} from "./cli/scaffold/destination";
export type { IScaffoldRoot } from "./cli/scaffold/destination";
export type { IScaffoldCaps } from "./cli/scaffold/spec";
export type { IScaffoldTarget } from "./cli/scaffold/targets";
export type {
  /** @deprecated Importer depuis `nodefony/cli` — retiré de `nodefony` en 11.0 (#1330). */
  IScaffoldRequest,
  /** @deprecated Importer depuis `nodefony/cli` — retiré de `nodefony` en 11.0 (#1330). */
  IScaffoldResult,
  /** @deprecated Importer depuis `nodefony/cli` — retiré de `nodefony` en 11.0 (#1330). */
  IRenderDemoModuleOptions,
  /** @deprecated Importer depuis `nodefony/cli` — retiré de `nodefony` en 11.0 (#1330). */
  IScaffoldRunOptions,
  /** @deprecated Importer depuis `nodefony/cli` — retiré de `nodefony` en 11.0 (#1330). */
  TScaffoldAnswers,
} from "./cli/tooling";
// Simulation : `runScaffold(…, { dryRun: true })` rend le PLAN au lieu d'écrire.
// Le diff est calculé ici et non par chaque front, pour que la préview d'un
// front décrive exactement l'exécution qui suivra.
export { diffLines } from "./cli/scaffold/writer";
export type { IScaffoldChange, IDiffLine } from "./cli/scaffold/writer";
// Étapes post-écriture (install/build/typecheck) : décrites une fois, exécutées
// par le CLI comme par Studio — chacun à sa façon de les montrer.
export {
  SCAFFOLD_STEPS,
  SCAFFOLD_STEP_COMMANDS,
  SCAFFOLD_STEP_LABELS,
  isScaffoldStep,
} from "./cli/scaffold/steps";
export type { TScaffoldStep } from "./cli/scaffold/steps";

// ─── Carte de visite de l'application : UNE composition, DEUX portes ──────────
// La CLI (`nodefony card`, standalone 0-boot) et le module `@nodefony/devkit`
// (route HTTP, Kernel en marche) rendent la MÊME carte. Elle vit au cœur parce
// qu'elle doit répondre sur une application non construite ou lancée sans
// `NODE_ENV` — une capacité qui doit tenir sans installation ne peut pas
// dépendre d'un module.
// Le graphe symbolique : UNE résolution (projet, puis framework installé) pour
// tous ses lecteurs — la commande `symbols` et le data plane doc du framework.
// Un chemin en dur de chaque côté est ce qui l'avait rendu introuvable dans une
// application installée depuis npm.
export {
  resolveSymbolsFile,
  readSymbolsGraph,
  lookupSymbol,
  runSymbolsCommand,
  runSymbolsCli,
} from "./cli/symbols";
export type { ISymbolEntry, ISymbolsGraph } from "./cli/symbols";

// ─── Rôle SERVEUR DE RESSOURCE OAuth 2.1 — protocole seul, aucune crypto ──────
// Publier ce qu'on protège (RFC 9728), refuser en disant où obtenir un jeton
// (RFC 6750), et lier ce jeton à CETTE ressource (RFC 8707). Rien ici ne valide
// une signature : cela demande un fournisseur de clés et une politique, qui
// vivent dans `@nodefony/security` — d'où le contrat `IAccessTokenVerifier`,
// que la porte consomme sans connaître son implémentation.
// ⚠️ Volontairement HORS de `mcp/` : le Model Context Protocol n'en est que le
// premier consommateur. Une porte agentique de production ou une API d'agents
// (P12) protégeront leurs propres chemins avec les mêmes fonctions — la RFC 9728
// prévoit plusieurs ressources par hôte par insertion de chemin.
export {
  canonicalResourceUri,
  protectedResourceMetadataPath,
  protectedResourceMetadataUrl,
  buildProtectedResourceMetadata,
  buildBearerChallenge,
  authorizeProtectedResource,
  missingScopes,
  BearerError,
  ACCESS_TOKEN_VERIFIER,
  ACCESS_KEY_VERIFIER,
  ACCESS_ACCOUNT_RESOLVER,
  ROLES_WITHIN,
} from "./oauth/protectedResource";
// Ce que l'application déclare protéger, toutes sources réunies.
export {
  collectProtectedResources,
  mergeProtectedResources,
} from "./oauth/protectedResourceScan";
export type { IServiceScan } from "./oauth/protectedResourceScan";
// Une ressource protégée annoncée en http hors du poste : le démarrage et les
// commandes qui émettent un jeton ou une clé le disent par la même règle.
export {
  PROTECTED_RESOURCE_CLEARTEXT,
  cleartextResourceNotice,
  isCleartextResource,
} from "./oauth/cleartextResource";
export type {
  IProtectedResourceMetadata,
  IProtectedResourceInput,
  IProtectedResourcePolicy,
  IAccessPrincipal,
  IAccessTokenVerifier,
  IAccessKeyVerifier,
  IAccessKeyUsage,
  IAccessAccount,
  IAccessAccountResolver,
  IRolesWithin,
  RolesWithinVerdict,
  ProtectedResourceOutcome,
  IBearerChallenge,
  BearerErrorCode,
} from "./oauth/protectedResource";
// Lecture d'un en-tête `Authorization: Bearer` — au cœur parce que DEUX couches
// qui ne se voient pas la partagent (les authentificateurs de `@nodefony/security`
// et la porte MCP). Une copie n'aurait pas divergé bruyamment : elle aurait
// divergé sur un cas limite que chaque copie continue de passer.
export { bearerToken, readBearerHeader } from "./runtime/bearer";
export type { BearerHeader } from "./runtime/bearer";

// ─── Rôle SERVEUR D'AUTORISATION OAuth (RFC 8414) — les DEUX faces ────────────
// Lire les métadonnées d'un émetteur tiers (pour découvrir ses clés) et publier
// les siennes (pour que d'autres découvrent les nôtres). Au cœur pour la même
// raison que `bearerToken` : deux couches qui ne se voient pas partagent le
// chemin bien connu — `@nodefony/security` le compose pour LIRE, et
// `@nodefony/framework`, qui n'importe jamais `security`, sert la route qui
// PUBLIE. Deux copies produiraient un `404` que chacun interpréterait comme
// « pas d'autorisation ici ».
export {
  canonicalIssuer,
  authorizationServerMetadataPath,
  issuerMetadataUrls,
  metadataCandidateUrls,
  parseDiscoveryUrl,
  isBackChannelTransportAllowed,
  validateIssuerMetadata,
  IssuerMismatchError,
  buildAuthorizationServerMetadata,
  extractScopes,
  JWKS_PATH,
} from "./oauth/authorizationServer";
export type {
  IIssuerMetadata,
  IAuthorizationServerMetadata,
  IAuthorizationServerInput,
} from "./oauth/authorizationServer";

// ─── Model Context Protocol — les CONTRATS au cœur, la mécanique dans `@nodefony/ai` ───
// Un module déclare ses outils par `getMcpTools()` sans dépendre d'aucune
// porte : les types qu'il implémente vivent donc ici. Le protocole, le moteur,
// la collecte et l'appel des outils vivent dans `@nodefony/ai`, que le cœur
// n'importe jamais.
export type {
  IMcpTool,
  IMcpToolAnnotations,
  IMcpToolDefinition,
  IMcpToolResult,
  IMcpCaller,
  IMcpToolRun,
} from "./types/IMcpTool";

// Câblage MCP — composition PURE (le fichier `.mcp.json` qu'un agent lit) et
// son adaptateur, côté CLI (`nodefony ai:mcp`).
export {
  buildMcpUrl,
  planMcpConfig,
  renderMcpPlan,
  MCP_CONFIG_FILE,
  MCP_ENDPOINT_PATH,
  MCP_SERVER_KEY,
} from "./cli/aiMcpReport";
export type {
  IMcpConfigDocument,
  IMcpConfigPlan,
  IMcpServerEntry,
  McpConfigAction,
} from "./cli/aiMcpReport";
export { guessOrigin } from "./cli/aiMcpTokens";
export {
  /** @deprecated Importer depuis `nodefony/cli` — retiré de `nodefony` en 11.0 (#1330). */
  runAiMcpCommand,
} from "./cli/tooling";

// Les agents de développement — table UNIQUE. Elle vit dans le cœur parce que
// `ai:mcp` et `create app` sont des commandes du cœur, et que `security:mcp:token`
// (module `@nodefony/security`) doit servir EXACTEMENT les mêmes agents : deux
// tables recopiées auraient divergé au premier agent ajouté d'un seul côté.
export {
  AGENT_TARGETS,
  planAgentDeclaration,
  renderPlanShell,
  agentRoot,
  poseVariable,
  alreadyHasKey,
  requestedAgents,
  agentsPresents,
  MCP_TOKEN_ENV,
} from "./cli/agentTargets";
export type {
  IAgentTarget,
  IDeclarationContext,
  IDeclarationPlan,
  DeclarationChannel,
} from "./cli/agentTargets";

// Hooks git natifs — composition PURE (contenu des hooks, plan, refus) et son
// adaptateur (`nodefony git:hooks`) : core.hooksPath, zéro dépendance.
export {
  GIT_HOOKS_DIR,
  GIT_HOOKS_MARKER,
  GIT_HOOK_NAMES,
  renderGitHook,
  planGitHooks,
  renderGitHooksPlan,
} from "./cli/gitHooksReport";
export type {
  GitHookName,
  GitHookAction,
  HooksPathAction,
  IPlannedGitHook,
  IGitHooksPlan,
} from "./cli/gitHooksReport";
export { runGitHooksCommand, installGitHooks } from "./cli/gitHooks";

// Diagnostic statique — la COLLECTE, séparée de son rendu, pour que la commande
// `check` et le serveur MCP du devkit rendent le même document.
export {
  collectDoctorReport,
  countCheckFindings,
} from "./kernel/checks/runDoctor";
export type { IDoctorReport } from "./kernel/checks/runDoctor";
export { skippedChecks } from "./kernel/checks/report";
// La règle « entité ↔ dialecte » de `doctor`, publiée pour que le démarrage de
// `@nodefony/drizzle` refuse un repli sur un moteur que les entités ne parlent
// pas — en l'APPELANT, jamais en la recopiant.
export { projectEntityDialectMismatches } from "./kernel/checks/projectScope";
export type {
  IEntityDialectMismatch,
  IEntityDialectScan,
  SqlDialectName,
} from "./kernel/checks/surface";
// Nom de la config Vite que le superviseur de dev RÉÉCRIT à chaque démarrage :
// `@nodefony/frontend` l'écrit, `doctor` l'écarte des sources du front.
export { GENERATED_VITE_CONFIG_FILE } from "./kernel/checks/freshness";
// Sources contre build — la règle de `doctor`, lue aussi par le harnais de test
// HTTP (`@nodefony/framework/testing`), qui boote le `dist` de l'application.
export { checkFreshness } from "./kernel/checks/freshness";
export type {
  IFreshnessFinding,
  IFreshnessResult,
} from "./kernel/checks/freshness";
// Les lecteurs du MANIFESTE (racine + fragments de `nodefony/config/`) —
// publiés parce qu'un module du framework (`security:secrets`) et un module
// tiers lisent la configuration de l'application comme `doctor` la lit : une
// règle, une implémentation, et le lecteur disque unique qui va avec.
export {
  readManifestSources,
  readManifestCode,
  manifestFileWith,
  diskManifestReader,
  isReservedFragmentName,
  reservedFragmentFiles,
  fragmentsWithoutSatisfies,
  withoutComments,
} from "./kernel/checks/sourceText";
export type {
  IManifestReader,
  IManifestSource,
} from "./kernel/checks/sourceText";

export { buildCard, renderCard } from "./cli/cardReport";
export {
  // oxlint-disable-next-line typescript/no-deprecated -- publié toute la série 10 (retrait 11.0, #538)
  chargePrompts,
  request,
  anchorEventLoop,
  // oxlint-disable-next-line typescript/no-deprecated -- publié toute la série 10 (retrait 11.0, #538)
  type IPrompts,
} from "./cli/prompts";
// Le moteur de question unique (#538) : six formes, une porte, un hôte.
export {
  QuestionState,
  checkAnswer,
  handleQuestion,
  questionFlag,
  renderQuestion,
  summarizeQuestion,
  type IQuestion,
  type IQuestionChoice,
  type IQuestionOutcome,
  type IQuestionView,
  type IInputQuestion,
  type ISecretQuestion,
  type IConfirmQuestion,
  type ISelectQuestion,
  type ICheckboxQuestion,
  type IListQuestion,
  type QuestionAnswer,
  type QuestionKind,
  type QuestionPaint,
  type QuestionTone,
  type QuestionValue,
} from "./cli/question";
export {
  ask,
  askSecretTwice,
  canAsk,
  exitCodeOfQuestions,
  QuestionCancelledError,
  QuestionRefusedError,
  QUESTION_CANCELLED_EXIT_CODE,
  type IAskOptions,
} from "./cli/ask";
export type {
  IQuestionFooterInput,
  IQuestionFooterOptions,
  IQuestionFooterOutput,
} from "./cli/questionFooter";
export type {
  ICard,
  ICardAppInfo,
  ICardDoor,
  ICardInput,
  ICardVerb,
  CardSource,
} from "./cli/cardReport";

// ─── Branchement Node-only : ALS → Pdu.requestId (corrélation log↔requête) ────
// Le bundle browser/client (src/client/index.ts) NE RÉ-EXPORTE PAS ce fichier
// et n'importe donc PAS `node:async_hooks`. Le provider reste `null` côté
// browser → 0 alloc, 0 lecture. Coût ajouté côté Node : ~50-100 ns par Pdu
// (lecture ALS + accès `.requestId`), gratuit hors bulle RequestContext.
// Cf [[project_syslog_requestid_correlation]].
import _PduForBranching from "./syslog/Pdu";
import _RequestContextForBranching from "./runtime/RequestContext";
_PduForBranching.requestIdProvider = () =>
  _RequestContextForBranching.getRequestId();

// ─── Branchement Node-only : journal → `diagnostics_channel` ──────────────────
// Même frontière que ci-dessus : `node:diagnostics_channel` n'entre jamais dans
// le bundle client, où le journal reste sur son canal muet. Coût sans abonné :
// une lecture de booléen par ligne acceptée, aucune allocation.
import _diagnosticsChannelForBranching from "node:diagnostics_channel";
import {
  setLogChannel as _setLogChannelForBranching,
  SYSLOG_LOG_CHANNEL as _SYSLOG_LOG_CHANNEL_FOR_BRANCHING,
} from "./syslog/Syslog";
_setLogChannelForBranching(
  _diagnosticsChannelForBranching.channel<_PduForBranching>(
    _SYSLOG_LOG_CHANNEL_FOR_BRANCHING,
  ),
);
