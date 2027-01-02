import Container from "../Container";
import { randomUuid } from "../runtime/randomUuid";
import Service from "../Service";
import Event from "../Event";
import Syslog from "../syslog/Syslog";
import Pdu, { SEVERITY_NAMES, BROWSER_ORIGIN } from "../syslog/Pdu";
import {
  extend,
  isEmptyObject,
  isPlainObject,
  ownField,
  isUndefined,
  isRegExp,
  isContainer,
  typeOf,
  isFunction,
  isArray,
  isPromise,
  isSubclassOf,
} from "../Tools";
import { NodefonySocket } from "./realtime/NodefonySocket";
import { createIdempotencyKey } from "../realtime/idempotencyKey";
import { fillRoutePath, routePathParams } from "../runtime/routePath";
import { NodefonySse } from "./sse/NodefonySse";
import { SseParser, SseLimitError, SSE_MAX_EVENT_SIZE } from "./sse/SseParser";
import { closeCodeToNotice } from "./realtime/notice";
import { JsonRpcPeer, RpcError } from "../realtime/JsonRpcPeer";
import { TransportState } from "../realtime/IRealtimeTransport";
import { BrowserWsTransport } from "./realtime/BrowserWsTransport";
import { rateChannel, parseRate, isRateChannel } from "../realtime/channelRate";
import { isRealtimePayload } from "../realtime/payload";
import { AdaptiveRate, bindAdaptiveChannel } from "./realtime/AdaptiveRate";
export type {
  RealtimeState,
  NodefonySocketOptions,
  FromContractOptions,
  MessageStats,
  RealtimeFrame,
  IWireStats,
  KernelPingResult,
  IApiCallResult,
  // Ré-export DX promis par `NodefonySocket.ts` : le consommateur navigateur
  // type `socket.identity` / la trame de refus depuis le MÊME subpath que le
  // client. Sans ces lignes les types n'existent qu'au barrel node, que
  // la condition `browser` ne résout jamais (TS2724 chez le consommateur).
  RealtimeIdentity,
  IRealtimeWelcome,
  IRealtimeDenied,
  // Motif fermé de la trame de refus : un `switch` exhaustif côté écran doit
  // pouvoir le NOMMER (le compilateur rappelle alors chaque motif ajouté).
  RealtimeDeniedReason,
  IRealtimeSubscribed,
  // Fin d'un abonnement décidée par le serveur (`onClosed`), et son motif fermé.
  IRealtimeClosed,
  RealtimeClosedReason,
  // Charge utile de `onReconnect` / `observeReconnect` : l'écran qui rend un
  // compte à rebours doit pouvoir NOMMER ce qu'il reçoit.
  RealtimeReconnectInfo,
  // Le moule du contrat et ce que le client en lit : le fichier partagé d'une
  // application l'importe d'ici sans tirer le barrel node.
  IRealtimeContract,
  Jsonify,
  ContractClientEmit,
  ContractClientListen,
  ContractClientActions,
  // Les routes du pont que le contrat type (`get`/`post`/…).
  ContractClientRoutes,
  BridgeVerb,
  IContractRoute,
  RoutesMap,
  ContractRouteBody,
  ContractRouteQuery,
  ContractRouteParams,
  ContractRouteResult,
  RoutePathParamNames,
  IBridgeReadOptions,
  IBridgeWriteOptions,
} from "./realtime/NodefonySocket";
export type { NodefonyNotice, NoticeLevel } from "./realtime/notice";
// Flux d'événements serveur (SSE) — client et analyseur UNIQUE du format.
export type { NodefonySseOptions } from "./sse/NodefonySse";
export type { ISseEvent, ISseParserHandlers } from "./sse/SseParser";
// Socle agnostique des liaisons SSE (`useNodefonySse`, `injectNodefonySse`,
// `nodefonySse`) : ouverture, état, fermeture — écrits une fois pour les quatre.
export { observeSse, initialSseSnapshot, sseRebindKey } from "./sse/observe";
export type { SseSnapshot, ObserveSseOptions } from "./sse/observe";
// Vocabulaire des sévérités RFC 5424 — isomorphe : la console
// d'administration en tirait deux copies locales, dans deux ordres.
export type { Severity, SeverityName } from "../syslog/Pdu";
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
  JsonRpcErrorObject,
  JsonRpcPeerOptions,
  IJsonRpcPeerHooks,
  IJsonRpcFrameSink,
  IJsonRpcWireSink,
} from "../realtime/JsonRpcPeer";
// Briques JSON-RPC 2.0 partagées avec le serveur (`jsonrpc/`) : un client qui
// lit un code d'erreur le compare à la MÊME constante que le serveur émet.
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
  // Fabriques pures : une frame se FABRIQUE, elle ne s'écrit pas à la main
  // (garde `jsonrpcSingleSource.test.ts`) — y compris côté navigateur.
  jsonRpcRequest,
  jsonRpcNotification,
  jsonRpcSuccess,
  jsonRpcFailure,
} from "../jsonrpc/index";
export type {
  JsonRpcId,
  JsonRpcFrameKind,
  IJsonRpcErrorObject,
  IJsonRpcRequest,
  IJsonRpcNotification,
  IJsonRpcSuccess,
  IJsonRpcFailure,
} from "../jsonrpc/index";
// Le codec de frame (ADR-0022 §2) : le contrat, et le nom du format texte. Les
// codecs binaires vivent dans leur sous-chemin (`nodefony/cbor`), pour que la
// page qui ne les active pas ne les télécharge pas.
export { JSON_PROTOCOL } from "../realtime/IFrameCodec";
// Relire un corps REST selon la convention d'octets qu'il annonce (#618 D9) — la
// même règle que l'accueil de la socket.
export {
  BYTES_MARKER_HEADER,
  textCodecForMarker,
} from "../realtime/jsonFrameCodec";
// Séries numériques sur le fil : octets petit-boutistes (#618 D5/D10), et
// charge de la sonde de débit (#618 D6) — isomorphes.
export {
  toLittleEndianBytes,
  fromLittleEndianBytes,
  PLATFORM_LITTLE_ENDIAN,
} from "../realtime/typedArrayBytes";
export type {
  NumericArray,
  INumericArrayConstructor,
} from "../realtime/typedArrayBytes";
export {
  THROUGHPUT_PAYLOAD_SIZES,
  isThroughputPayloadSize,
  createThroughputPayload,
} from "../realtime/throughputProbe";
export type { ThroughputPayloadSize } from "../realtime/throughputProbe";
// Formes d'un plan de génération : lues par un écran de préview (Studio).
export type {
  IScaffoldChange,
  IDiffLine,
} from "../cli/scaffold/scaffoldChange";
export {
  SUPERVISION_HISTORY_COLUMNS,
  SUPERVISION_LOOP_BANDS,
} from "../realtime/supervisionHistory";
export type {
  ISupervisionHistory,
  SupervisionHistoryPoint,
} from "../realtime/supervisionHistory";
export type { IFrameCodec } from "../realtime/IFrameCodec";
export type {
  IRealtimeTransport,
  TransportStateValue,
  RealtimeTransportFactory,
  RealtimeFrameData,
  RealtimeOutboundData,
} from "../realtime/IRealtimeTransport";
export type {
  IRealtimeSocket,
  IRealtimeChannel,
  IChannelStats,
  RealtimeHandler,
} from "../realtime/IRealtimeSocket";

// ── Kernel client isomorphe (ADR-0007) ───────────────────────────────────────
// Le contrat REVIENT dans la surface publiée, et son retour est une preuve, pas
// une formalité : `clientSurfaceExercised.test.ts` refuse toute interface
// publiée que rien n'exerce dans le dépôt, et la console d'administration — la
// seule application réelle du dépôt — compose désormais ses services par ce
// noyau, y délègue son cycle d'identité et en nourrit son fournisseur React.
// C'est cet exercice qui a fait tomber quatre défauts qu'aucune relecture
// n'avait vus : le registre typé sur une interface qui ne pouvait pas nourrir
// `NodefonyProvider`, l'absence de toute porte d'entrée pour l'identité (D9
// restait une intention), un membre `log` qui masquait la méthode d'écriture de
// `Service`, et une composition différée au `boot()` alors qu'une application
// câble ses magasins avant de démarrer.
export { NodefonyKernel } from "./NodefonyKernel";
export type {
  NodefonyKernelIdentity,
  NodefonyKernelEvent,
  NodefonyKernelEvents,
  NodefonyAppEvents,
  NodefonyAppEvent,
  NodefonyBusEvent,
  NodefonyEventArgs,
  NodefonyEventHandler,
  NodefonyKernelOptions,
  NodefonyKernelState,
  INodefonyKernel,
  INodefonyKernelService,
  NodefonyKernelServices,
} from "./INodefonyKernel";

/**
 * Génère un identifiant unique (UUID v4) côté client.
 *
 * Named export plat — remplace l'ancienne façade singleton `Nodefony` du barrel
 * client (supprimée par l'ADR-0007 D4 : named exports only, symétrie avec le
 * barrel node où le singleton exporté a déjà été supprimé).
 */
export function generateId(): string {
  return randomUuid();
}

export {
  Service,
  Container,
  Event,
  Pdu,
  SEVERITY_NAMES,
  BROWSER_ORIGIN,
  Syslog,
  extend,
  isEmptyObject,
  isPlainObject,
  ownField,
  isUndefined,
  isRegExp,
  isContainer,
  typeOf,
  isFunction,
  isArray,
  isPromise,
  isSubclassOf,
  NodefonySocket,
  createIdempotencyKey,
  fillRoutePath,
  routePathParams,
  NodefonySse,
  SseParser,
  SseLimitError,
  SSE_MAX_EVENT_SIZE,
  JsonRpcPeer,
  RpcError,
  TransportState,
  BrowserWsTransport,
  closeCodeToNotice,
  rateChannel,
  parseRate,
  isRateChannel,
  isRealtimePayload,
  AdaptiveRate,
  bindAdaptiveChannel,
};
// Le contrat de pagination est ISOMORPHE : le serveur rend des `IPage`, le
// navigateur les consomme. Types purs — zéro octet de runtime côté client, et
// une seule définition des deux côtés du fil (une copie front dériverait).
export type { IPage, IPageQuery } from "../types/IPage";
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
} from "../types/IProfile";
// Les règles de LECTURE des journaux (protocole, étape, trafic de la console,
// ligne d'accès, indice de frame) vivent dans `nodefony/syslog` : seuls les
// visualiseurs s'en servent, une application ordinaire ne les paie pas ici.
export type { RateBounds } from "../realtime/channelRate";
// Voie MONTANTE des journaux du navigateur (#35) : le transport, la capture des
// erreurs non rattrapées, et les identités de corrélation. Rien n'est installé par
// défaut — une page qui n'appelle pas `installSyslogUplink` ne paie rien (`Syslog`
// ne notifie ses écouteurs que s'il en a).
export { installSyslogUplink, UPLINK_MSGID } from "./syslog/uplink";
export type {
  SyslogUplinkOptions,
  UplinkPublisher,
  UplinkBatch,
  WireLogEntry,
} from "./syslog/uplink";
export {
  installErrorCapture,
  BROWSER_ERROR_MSGID,
  BROWSER_REJECTION_MSGID,
} from "./syslog/errors";
export type { ErrorCaptureOptions } from "./syslog/errors";
export {
  getPageId,
  withRequestId,
  getCurrentRequestId,
  installRequestIdProvider,
  resetClientLogContext,
} from "./syslog/context";
export {
  NODEFONY_CHANNEL_NAMESPACE,
  PLATFORM_CHANNELS,
  PLATFORM_INBOUND,
  PLATFORM_METHODS,
  PLATFORM_EVENTS,
  isPlatformChannel,
} from "../realtime/platformChannels";
// Présence d'un canal (ADR-0025) : la règle pure applied/gap/stale que la vue cliente
// partage avec la vue distante d'un pod, et la forme de la trame `realtime:presence`.
export { classifyNumberedChange } from "../realtime/numberedChange";
export { IN_APP_NOTIFICATION_KIND } from "../realtime/inAppNotification";
export type { IInAppNotification } from "../realtime/inAppNotification";
export { REALTIME_PRESENCE_METHOD } from "../realtime/RealtimeEventMap";
export {
  EMPTY_PRESENCE,
  PRESENCE_RESYNC_JITTER,
  PRESENCE_RESYNC_MS,
  PresenceView,
  isPresenceFrame,
} from "../realtime/presenceView";
export type {
  IPresenceSnapshot,
  IPresenceView,
} from "../realtime/presenceView";
export type { NumberedChangeOutcome } from "../realtime/numberedChange";
export type {
  IPresenceEntry,
  PresencePairs,
  PresenceStates,
  IRealtimePresenceHead,
  IRealtimePresenceChanges,
  IRealtimePresenceList,
  IRealtimePresenceDelta,
  IRealtimePresenceCount,
  RealtimePresenceFrame,
} from "../realtime/RealtimeEventMap";
export type {
  PlatformChannel,
  PlatformInboundChannel,
  PlatformMethod,
} from "../realtime/platformChannels";
// Charges de santé de la plateforme et leur contrat : types seuls, 0 octet.
export type {
  IProcessHealth,
  IProcessRich,
  IOrmLeanHealth,
  IInstanceErrorHealth,
  IBackplaneInfo,
  IBackplaneQueueInfo,
  IRealtimeChannelStat,
  IRealtimeProbe,
  IPresenceProbe,
  IRealtimeHealth,
  IRealtimeClusterHealth,
  RealtimeHealthReport,
} from "../realtime/platformHealth";
// Le mode d’exécution du serveur — une règle, lue par la console et la barre.
export { runtimeMode } from "../runtime/runtimeMode";
export type { IRuntimeMode, RuntimeModeId } from "../runtime/runtimeMode";
export type {
  IPlatformRealtimeContract,
  PlatformServerToClient,
} from "../realtime/platformContract";
export type {
  RateChangeReason,
  RateDecision,
  AdaptiveRateOptions,
  BindAdaptiveOptions,
  AdaptiveChannelBinding,
  AdaptiveScheduler,
} from "./realtime/AdaptiveRate";
// Socle AGNOSTIQUE des liaisons de vue (`observe*` → `rappel + libération`) : la
// logique de souscription et de cycle qui n'a rien de React, et que les liaisons
// Vue/Angular/Svelte consomment au lieu de la recopier. Cf `./realtime/observe.ts`.
export {
  connectShared,
  observeState,
  observeIdentity,
  observeKernelState,
  observeKernelIdentity,
  observeReconnect,
  observeChannel,
  observeChannelData,
  observePresence,
  observeChannelStats,
  observeAdaptiveChannel,
  observeSyslog,
  observeNotices,
  observeNoticeLog,
  observeSnapshot,
  socketSnapshot,
  describeSocket,
  describeCodec,
  describePresence,
  describePresenceVersion,
  describeLosses,
  describeState,
  shortenIds,
  adaptiveRebindKey,
} from "./realtime/observe";
export type {
  Emit,
  Dispose,
  ObservableClient,
  ConnectSharedOptions,
  SharedConnection,
  AdaptiveObserveOptions,
  ObserveSyslogOptions,
  ObserveNoticeLogOptions,
  SocketSnapshot,
  SocketDetailRow,
  SocketPresenceStatus,
  IPresenceReader,
  ChannelSocket,
  ChannelPayload,
  ChannelHandler,
} from "./realtime/observe";
// Table des événements LOCAUX du client — les portes publiques (`onState`,
// `onIdentity`, `onStats`, `onNotice`, `onDenied`, `onReconnect`) restent à préférer ; la table
// sert aux implémentations et à l'inspection bas niveau.
export { LOCAL_EVENTS, isLocalEvent } from "./realtime/localEvents";
export type { LocalEvent } from "./realtime/localEvents";
// Déroulé de connexion côté navigateur — machine à états PURE, sans interface :
// l'application écrit son balisage, le déroulé porte les règles (étapes, second
// facteur, blocage, fournisseurs, passkey). Les liaisons de vue relaient son état.
export { NodefonyLogin, observeLogin } from "./auth/NodefonyLogin";
export type {
  NodefonyLoginOptions,
  NodefonyLoginState,
  NodefonyLoginError,
  NodefonyLoginProvider,
  NodefonyLoginUser,
  NodefonyPasskeyAgent,
  NodefonyPasskeyAutofillRequest,
  LoginStep,
  LoginErrorKind,
} from "./auth/NodefonyLogin";
export {
  AUTH_API_BASE,
  WEBAUTHN_API_BASE,
  OAUTH2_API_BASE,
  AUTH_LOGIN_PATH,
  AUTH_LOGIN_TOTP_PATH,
  AUTH_LOGOUT_PATH,
  AUTH_ME_PATH,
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
} from "../runtime/authRoutes";
export type {
  LoginPageLayout,
  LoginPageSkin,
  ILoginPageSkinSpec,
  ILoginPageProvider,
  ILoginPageDescription,
  ILoginPageHero,
} from "../runtime/authRoutes";
export { safeRedirectPath } from "../runtime/safeRedirect";
export {
  DEFAULT_LOCALE,
  canonicalLocale,
  createLocaleLookup,
  lookupLocale,
} from "../runtime/locale";
export type { RequestedLocales } from "../runtime/locale";
export { CSP_NONCE_META_PROPERTY } from "../runtime/cspNonce";
export { readCspNonce, adoptStyles } from "./cspStyles";
export type { StyleRoot } from "./cspStyles";
export {
  SESSION_AUTH_AT_KEY,
  SESSION_AMR_KEY,
  readSessionAuthentication,
} from "../runtime/sessionAuthentication";
export type { ISessionAuthentication } from "../runtime/sessionAuthentication";
