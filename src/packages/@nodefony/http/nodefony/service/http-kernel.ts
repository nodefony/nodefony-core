import {
  Service,
  Module,
  Container,
  Scope,
  //Kernel,
  injectable,
  EnvironmentType,
  DebugType,
  //Inject,
  nodefonyError,
  RequestContext,
  GcScheduler,
  writeRuntimeState,
  servedUrl,
  isPromise,
  thenMaybe,
  finallyMaybe,
  RevocationWatch,
  IDENTITY_CHANGED_EVENT,
  BootConfigurationError,
} from "nodefony";
import type {
  IIdentityChangedEvent,
  MaybePromise,
  RequestContextPayload,
} from "nodefony";
import type { IRouteResolver, IRequestRouter } from "../interfaces/IRouting";
import HttpError from "../src/errors/httpError";
import type { ICodedError } from "../src/errors/codedError";
import { isUnsupportedTransferCoding } from "../src/proxy/rules";
import { hasConflictingAuthority } from "../src/context/transport";
import {
  GRPC_WIRE_GRPC,
  GRPC_WIRE_NONE,
  grpcWireOf,
  hasGrpcRoutes,
  prepareGrpcRefusal,
} from "../src/grpc/refusal";
import {
  buildTrustProxy,
  type TrustProxyChecker,
  type TrustProxyConfig,
} from "../src/context/trustProxy";
import { resolveForwarded } from "../src/context/forwarded";
import { MemoryRateLimitStore } from "../src/rateLimit/MemoryRateLimitStore";
import type { IRateLimitStore } from "../src/rateLimit/IRateLimitStore";
import { WsConnectionCounter } from "../src/rateLimit/WsConnectionCounter";
import {
  compileTrustedHosts,
  compileDomainPatterns,
  isDomainAllowed,
  type ITrustedHostsConfig,
} from "../src/context/domainMatcher";
import type { Profiler } from "../src/profiler/Profiler";
import { isProfiledUrl } from "../src/profiler/aggregate";
import cluster from "node:cluster";
import http from "node:http";
//import https from "node:https";
import http2 from "node:http2";
import { responseEnded } from "../src/context/responseEnded";
import type { IRpcCall } from "../interfaces/IRpcCall";
import { unsentResponseWarning } from "../src/context/unsentResponse";
import {
  closeRequestTrace,
  hasRequestTraceSubscribers,
  openRequestTrace,
  runTraced,
} from "../src/context/requestTrace";
import type { IncomingHttpHeaders, IncomingMessage } from "node:http";
import {
  SHUTDOWN_STREAMS_WAIT_MS,
  ShutdownRegistry,
  StallSweep,
  type IWatchedStream,
  type StreamLifecycle,
} from "../src/context/http/StreamLifecycle";
import Ws from "ws";
import httpServer from "../service/servers/server-http";
import httpsServer from "../service/servers/server-https";
import h2cServer from "../service/servers/server-h2c";
import websocketServer from "../service/servers/server-websocket";
import websocketSecureServer from "../service/servers/server-websocket-secure";
import Statics from "./servers/server-static";
import type ReverseProxy from "./reverse-proxy";
import WebsocketContext, {
  toHandshakeStatus,
} from "../src/context/websocket/WebsocketContext";
import type { IUpgradeAdmission } from "../src/servers/upgradeDispatch";
import { ReceiveDeadline } from "../src/servers/receiveDeadline";
import { trackPong } from "./servers/wsHeartbeat";
import { parseWebsocketUrl } from "../src/context/websocket/websocketUrl";
import HttpContext from "../src/context/http/HttpContext";
import Context, { HTTPMethod, WebSocketState } from "../src/context/Context";
import { logColor } from "nodefony";
import Certicates from "./certificates";
import SessionsService from "./sessions/sessions-service";
import Session from "../src/session/session";
import type { IFirewallGate } from "../interfaces/ISecurity";
import {
  compileReadinessCors,
  selectReadinessHeaders,
  type IReadinessCors,
} from "../src/health/readinessCors";
import DefaultErrorRenderer from "./error-renderer";
import type { IErrorRenderer } from "../interfaces/IErrorRenderer";
import DefaultRequestLogger from "./request-logger";
import type { IRequestLogger } from "../interfaces/IRequestLogger";
import PrettyRequestLogger from "./pretty-request-logger";
import JsonAuditLogger from "./audit-logger";
import { excludeRequestPaths } from "./request-log-filter";
import { resolveTraceparent } from "./trace";
import type { DefaultOptionsService, LogConfig } from "nodefony";
import type { IHttpConfig } from "../config/config";
import {
  asServersConfig,
  configuredServerPort,
} from "../src/servers/kernelServers";

/**
 * Config interne (shape déclarée par `config/config.ts`). Locale au module —
 * pas exportée tant que la surface publique n'a pas vocation à être étendue.
 */
/** Ce qu'il faut d'une requête pour en compter la connexion par IP. */
export interface IConnectionRequest {
  readonly headers: IncomingHttpHeaders;
  readonly socket: { readonly remoteAddress?: string | undefined };
}

interface SecurityHeadersConfig {
  contentTypeOptions: string | null;
  frameOptions: string | null;
  strictTransportSecurity: {
    maxAge: number;
    includeSubDomains: boolean;
    preload: boolean;
  } | null;
}

/** Shape de `options.rateLimit` (cf `config/config.ts` → `rateLimitSchema`). */
interface RateLimitConfig {
  enabled: boolean;
  windowS: number;
  max: number;
  maxTracked: number;
  gcIntervalS: number;
  gcJitter: boolean;
}

/** Shape de `options.health` (cf `config/config.ts` → `healthSchema`). */
interface HealthConfig {
  enabled: boolean;
  livenessPath: string;
  readinessPath: string;
  shutdownDelay: number;
}

// Réponses des probes de santé pré-allouées — le kubelet/LB sonde toutes les
// 2-10 s : 0 alloc / 0 stringify par sonde (règle perf).
const HEALTH_HEADERS = [
  "content-type",
  "application/json",
  "cache-control",
  "no-store",
] as const;
const HEALTH_BODY_OK = '{"status":"ok"}';
const HEALTH_BODY_UNREADY = '{"status":"unready"}';
/** Corps du 429 du limiteur de débit — figé, rien à sérialiser par refus. */
const TOO_MANY_REQUESTS_BODY = '{"code":429,"message":"Too Many Requests"}';
const TOO_MANY_REQUESTS_LENGTH = Buffer.byteLength(TOO_MANY_REQUESTS_BODY);

// Sonde perf IN SITU (opt-in `NF_PERF_PROBE=1`, flag lu 1× au chargement) —
// cumule en ns le coût RÉEL par requête des postes que le profil échantillonné
// impute au scope DI : enterScope / new HttpContext / leaveScope, sous charge
// réelle (wrk). Le micro-bench isolé les mesure à ~557 ns quand le profil dit
// ~19 µs : cette sonde tranche. Exposée sur `globalThis.__nfPerfProbe` (lue
// par la route de dump du module test). Éteinte : `perfProbe === null`, zéro
// coût ni alloc sur le hot path.
interface IPerfProbe {
  count: number;
  enterScopeNs: number;
  ctxNs: number;
  leaveScopeNs: number;
  // Sous-marques de la fabrique : temps CUMULÉS depuis `t0` (posé ici juste
  // avant `new HttpContext`, lu par les ctors Context/HttpContext via
  // globalThis). Les tranches se déduisent par différences au dump.
  t0: bigint;
  svcNs: number; // t0 → fin ctor Service (super de Context)
  ctxBaseNs: number; // t0 → fin ctor Context
  uploadNs: number; // t0 → après lookup DI "upload" (HttpContext)
  reqResNs: number; // t0 → après new Request + new Response (HttpContext)
  // 2ᵉ vague — décomposition interne du ctor Service (core) :
  svcStartNs: number; // t0 → début corps ctor Service (entrée + field inits, dont la Map)
  svcOptsNs: number; // t0 → après spread {...defaultOptions, ...options}
  svcLookupsNs: number; // t0 → après get(kernel) + get(syslog)
  svcEventNs: number; // t0 → après new Event + setMaxListeners + set(nc)
  // 2ᵉ vague — décomposition interne du ctor Request (http) :
  reqStartNs: number; // t0 → début corps ctor Request (entrée + field inits)
  reqProxyNs: number; // t0 → après trustedProxy + resolveForwarded
  reqUrlNs: number; // t0 → après getFullUrl + new URL
  reqQueryNs: number; // t0 → après QS.parse / url.query
  reqMetaNs: number; // t0 → après contentType/charset/domain/remoteAddress
  reqAcceptNs: number; // t0 → fin ctor Request (acceptParser + accepts)
}
const perfProbe: IPerfProbe | null =
  process.env.NF_PERF_PROBE === "1"
    ? {
        count: 0,
        enterScopeNs: 0,
        ctxNs: 0,
        leaveScopeNs: 0,
        t0: 0n,
        svcNs: 0,
        ctxBaseNs: 0,
        uploadNs: 0,
        reqResNs: 0,
        svcStartNs: 0,
        svcOptsNs: 0,
        svcLookupsNs: 0,
        svcEventNs: 0,
        reqStartNs: 0,
        reqProxyNs: 0,
        reqUrlNs: 0,
        reqQueryNs: 0,
        reqMetaNs: 0,
        reqAcceptNs: 0,
      }
    : null;
if (perfProbe) {
  (globalThis as unknown as Record<string, unknown>).__nfPerfProbe = perfProbe;
}

/**
 * Règlement ignoré d'une promesse dont personne n'attend l'issue — UNE fonction
 * de module, jamais une fermeture allouée par requête.
 */
const ignoreSettled = (): void => undefined;

export type ProtocolType = "1.1" | "2.0" | "3.0";
export type httpRequest = http.IncomingMessage | http2.Http2ServerRequest;
export type httpResponse = http.ServerResponse | http2.Http2ServerResponse;

// Règle de fin de réponse (HTTP/1.1 + HTTP/2) : une seule implémentation,
// partagée avec le timeout par flux de `HttpContext`.
export { responseEnded } from "../src/context/responseEnded";
export type ContextType = WebsocketContext | HttpContext | Context;
// Une seule définition : le contrat (`IContext`) ; réexportée pour les
// importeurs historiques de ce fichier.
export type { ServerType, SchemeType } from "../interfaces/IContext";
import type { ServerType, SchemeType } from "../interfaces/IContext";

export interface WsMetaData {
  type?: "message" | "handshake" | undefined;
  state?: WebSocketState | undefined;
  messageType?: "utf8" | "binary" | undefined;
  protocol?: string | null | undefined;
  id?: string | undefined;
}

/**
 * Vue minimale d'une route exposée dans l'enveloppe `nodefony.route` (frame WS
 * + réponse JSON). Volontairement découplée de la classe `Route` de
 * `@nodefony/framework` : on ne diffuse PAS l'instance partagée (statique) —
 * seulement un snapshot per-requête. Casse aussi l'import valeur runtime
 * `http → framework` (cycle).
 */
export interface RouteMetaData {
  name: string;
  path?: string | undefined;
  variablesMap: Record<string, unknown>;
}

export interface MetaData {
  name?: string | undefined;
  version?: string | undefined;
  // F-B : string (le `href`) côté HTTP — l'URL n'est plus construite pour la
  // metaData ; le WS continue de fournir son objet URL (wire identique :
  // `URL.toJSON()` sérialisait déjà en href).
  url?: URL | string | undefined;
  environment?: EnvironmentType | undefined;
  debug?: DebugType | undefined;
  token?: string | undefined;
  method?: HTTPMethod | undefined;
  scheme?: SchemeType | undefined;
  requestId?: string | undefined;
  websocket?: WsMetaData | undefined;
  route?: RouteMetaData | undefined;
}

export interface Data {
  error?: Error | undefined;
  nodefony: MetaData;
  message?: unknown;
  code?: number | undefined;
  result: unknown;
  //stack?: string;
}

const serviceName: string = "HttpKernel";
import type { IHttpKernel as IHttpKernelInterface } from "../interfaces/IHttpKernel";

/** Politique d'Origin WS compilée pour un type de serveur (B4, anti-CSWSH). */
interface IWsOriginPolicy {
  disabled: boolean;
  extra: RegExp[];
}

// B4 — hôtes loopback tolérés comme `Origin` WS en development (Studio Vite
// cross-port ; IPv4 / IPv6 / hostname). Module-level → 0 alloc par handshake.
const WS_DEV_LOOPBACK = new Set<string>([
  "localhost",
  "127.0.0.1",
  "::1",
  "[::1]",
]);

/**
 * Forçage de l'audit nominal pour un banc A/B (`NF_BENCH_AUDIT_NOMINAL`), lu
 * une fois au démarrage. Une valeur hors `auto`/`always`/`never` est ignorée
 * — la config reprend la main — au lieu de couper l'audit en silence.
 *
 * @returns le mode forcé, ou `undefined` sans forçage valide.
 */
function readBenchNominalOverride(): "auto" | "always" | "never" | undefined {
  const value = process.env.NF_BENCH_AUDIT_NOMINAL;
  return value === "auto" || value === "always" || value === "never"
    ? value
    : undefined;
}

@injectable()
class HttpKernel extends Service implements IHttpKernelInterface {
  // Zones stateless dont on a déjà signalé qu'une route y demandait une
  // session. Lazy : `null` tant que la contradiction ne se produit pas — le cas
  // est une anomalie de configuration, il ne doit rien coûter aux autres.
  #seenStatelessIntents: Set<string> | null = null;
  // Config du module `@nodefony/http` (schéma Zod `config/config.ts`, défauts
  // appliqués) : typée à la source pour que les lectures `options.http.*`
  // ne soient plus `any` (sac hérité de `DefaultOptionsService`).
  declare public options: IHttpConfig & DefaultOptionsService;
  certificates: unknown;
  serviceCerticats: Certicates | null = null;
  key: string = "";
  cert: string = "";
  ca: string = "";
  serverStatic: Statics | null = null;
  /**
   * Proxy inverse (`reverse-proxy`) — lu à chaque requête avant le routage ;
   * `mounts === null` tant que personne n'a monté de préfixe.
   */
  reverseProxy: ReverseProxy | null = null;
  domain: string = "";
  trustedHosts?: ITrustedHostsConfig | undefined;
  /**
   * Contrôle de domaine actif (`domainCheck` de la config d'application) —
   * lu à la source, pour le HTTP comme pour le handshake WebSocket.
   */
  get domainCheck(): boolean {
    return this.kernel?.options.domainCheck === true;
  }
  regAlias: RegExp[] = [];
  module: Module;
  /**
   * Port du serveur HTTPS effectivement lié, `undefined` s'il est inactif —
   * lu sur le serveur, jamais recopié (lu par `HttpContext.redirectHttps`).
   */
  get httpsPort(): number | undefined {
    return this.boundPort("server-https");
  }
  /** Port du serveur HTTP effectivement lié, `undefined` s'il est inactif. */
  get httpPort(): number | undefined {
    return this.boundPort("server-http");
  }
  private boundPort(name: "server-http" | "server-https"): number | undefined {
    const server = this.get<httpServer | httpsServer>(name);
    return server?.active === true && server.port > 0 ? server.port : undefined;
  }
  // Délai de réponse par SERVEUR qui écoute (section de config `http` / `https`),
  // indexé par `context.serverType` — jamais par le schéma du client.
  responseTimeout: {
    http: number;
    https: number;
  };
  closeTimeOutWs: {
    ws: number;
    wss: number;
  };
  /**
   * Échéance de réception du corps HTTP/2, par serveur (`requestTimeout` de sa
   * section) : `node:http2` ne borne pas la réception, HTTP/1.1 l'est par Node.
   * `undefined` tant qu'aucun corps HTTP/2 n'a été lu, `null` si le délai est
   * désactivé (0). Cf {@link ReceiveDeadline}.
   */
  #h2Receive: {
    http: ReceiveDeadline<HttpContext> | null | undefined;
    https: ReceiveDeadline<HttpContext> | null | undefined;
  } = { http: undefined, https: undefined };
  // Pré-calculés au boot (constants) : 0 alloc, 0 concat par requête sur le hot path.
  // null = header désactivé en config → skip setHeader.
  private secContentTypeOptions: string | null = null;
  private secFrameOptions: string | null = null;
  private secHsts: string | null = null;
  /**
   * En-têtes du transport, tableau plat `[nom, valeur, …]` aux noms en
   * minuscules, par famille de serveur (HSTS sur TLS seulement). Figés et
   * VALIDÉS au calcul : chaque réponse les recopie sans les revalider.
   */
  #transportHeaders: { http: string[]; https: string[] } = {
    http: [],
    https: [],
  };
  /** Réponse d'une sonde de santé : le transport, puis type et cache. */
  #healthHeaders: { http: string[]; https: string[] } = {
    http: [],
    https: [],
  };
  sessionService?: SessionsService | null | undefined;
  router?: IRequestRouter | null | undefined;
  firewall?: IFirewallGate | null | undefined;
  // Singleton — zero per-request alloc. Swap via setErrorRenderer().
  private errorRenderer: IErrorRenderer = new DefaultErrorRenderer();
  // Singleton — zero per-request alloc. Swap via setRequestLogger().
  private requestLogger: IRequestLogger = new DefaultRequestLogger();
  // Dev-only request profiler — null in prod (module ne l'enregistre qu'hors
  // prod). Résolu une fois à onReady → 1 simple null-check per-request.
  private profiler: Profiler | null = null;
  /** `timing.tooling` : profiler aussi l'outillage (lu une fois, à onReady). */
  private profileTooling = false;
  // Checker de confiance reverse-proxy, compilé une seule fois (lazy) depuis
  // options.trustProxy — pas de BlockList par requête.
  private _trustProxyChecker: TrustProxyChecker | null = null;
  // B4 — politique d'Origin WS (anti-CSWSH) compilée paresseusement par type de
  // serveur. Object.create(null) : petite map à accès ponctuel (règle perf).
  private _wsOriginPolicy: Record<string, IWsOriginPolicy> = Object.create(
    null,
  ) as Record<string, IWsOriginPolicy>;
  // Rate-limit général par IP (P0.3) — lazy null : 0 alloc, 0 coût sur le hot
  // path quand désactivé (défaut). Construit au boot depuis options.rateLimit si
  // `enabled`, purgé hors hot-path par le GcScheduler du core, reconstruit sur
  // édition live de la config (onConfigChanged).
  private rateLimiter: MemoryRateLimitStore | null = null;
  private rateLimitGc: GcScheduler | null = null;
  // F6c (revue 0.6) — backstop OPT-IN : cap de connexions WS concurrentes par IP.
  // Lazy null : 0 alloc / 0 tracking quand désactivé (défaut `null` = délégué à
  // l'ingress). Construit au boot depuis `options.wsMaxConnectionsPerIp`, reconstruit
  // sur édition live. Auto-borné (pas de GC) — cf WsConnectionCounter.
  #wsConnCounter: WsConnectionCounter | null = null;
  // Flux SSE à identité révocable — même registre que les sockets du hub
  // (`RevocationWatch`, cœur). Lazy : naît au premier flux authentifié.
  #streams: RevocationWatch<IWatchedStream> | null = null;
  // Flux dont un tiers tient les écritures (gRPC) : le balayage de blocage.
  // Lazy : naît au premier flux inscrit.
  #stallSweep: StallSweep | null = null;
  // Flux sans fin à eux (SSE, flux RPC, octets vivants) : terminés à l'arrêt,
  // AVANT le drain (ADR-0026 D8). Lazy : naît au premier flux.
  #openStreams: ShutdownRegistry | null = null;
  // Probes de santé cloud-native (0.7) — null = désactivé (0 coût hot path :
  // 1 null-check + 2 comparaisons de string par requête quand actif).
  #healthPaths: { liveness: string; readiness: string } | null = null;
  // Sonde de mise en service lisible depuis une page (`cors.readiness` du
  // pare-feu) — null : aucun en-tête CORS, et pas une comparaison de plus.
  #readinessCors: IReadinessCors | null = null;
  #healthShutdownDelay: number = 0;
  // Étapes de l'arrêt du trafic (ADR-0027 D2), remplies par les serveurs à leur
  // création : congé des connexions longues, puis drain. `null` tant qu'aucun
  // serveur ne s'est inscrit (commande console : aucun serveur).
  #shutdownSteps: {
    dismiss: Array<() => unknown>;
    drain: Array<() => unknown>;
  } | null = null;
  constructor(module: Module) {
    super(
      serviceName,
      module.container as Container,
      module.notificationsCenter,
      module.options,
    );
    this.module = module;
    this.container?.addScope("request");
    this.responseTimeout = {
      http: this.options.http.responseTimeout,
      https: this.options.https.responseTimeout,
    };
    this.closeTimeOutWs = {
      ws: this.options.websocket.closeTimeout,
      wss: this.options.websocketSecure.closeTimeout,
    };
    // Pré-calcul des security headers une fois au boot — defaults dans
    // `config/config.ts` (`securityHeaders`). Évite alloc + concat par requête.
    this.computeSecurityHeaderCaches();
    // Droits d'une identité changés (rôles) : ses flux SSE, qui les ont figés
    // à l'ouverture, se ferment — `EventSource` se reconnecte à jour. Un
    // écouteur pour la vie du kernel (même durée que ce service) ; sans flux
    // ouvert, l'appel ne fait rien. Émetteur : `UserService` (@nodefony/user).
    this.kernel?.on(IDENTITY_CHANGED_EVENT, (event: IIdentityChangedEvent) => {
      this.#streams?.refreshIdentity(event.identifier);
    });
  }

  /**
   * (Re)calcule les caches dérivés des en-têtes de sécurité depuis `this.options`
   * — au boot ET à chaque édition live ({@link onConfigChanged}). Lus tels quels
   * dans `onHttpRequest` (0 alloc/concat par requête).
   */
  private computeSecurityHeaderCaches(): void {
    const sec = (this.options as { securityHeaders?: SecurityHeadersConfig })
      .securityHeaders;
    this.secContentTypeOptions = sec?.contentTypeOptions ?? null;
    this.secFrameOptions = sec?.frameOptions ?? null;
    if (sec?.strictTransportSecurity) {
      const hsts = sec.strictTransportSecurity;
      let v = `max-age=${hsts.maxAge}`;
      if (hsts.includeSubDomains) v += "; includeSubDomains";
      if (hsts.preload) v += "; preload";
      this.secHsts = v;
    } else {
      this.secHsts = null;
    }
    // `headerServer: null` = NE PAS exposer l'identité du framework
    // (anti-fingerprint OWASP, recommandé en prod) → l'en-tête n'est pas émis.
    // Une chaîne vide est traitée pareil.
    const headerServer = this.options.headerServer;
    const http1: string[] = [];
    if (headerServer != null && headerServer !== "") {
      http1.push("server", headerServer);
    }
    if (this.secContentTypeOptions !== null) {
      http1.push("x-content-type-options", this.secContentTypeOptions);
    }
    if (this.secFrameOptions !== null) {
      http1.push("x-frame-options", this.secFrameOptions);
    }
    // HSTS gated TLS-only : poser sur HTTP plain n'a aucun effet (RFC 6797).
    const tls =
      this.secHsts === null
        ? http1
        : [...http1, "strict-transport-security", this.secHsts];
    for (let i = 0; i + 1 < tls.length; i += 2) {
      const name = tls[i] ?? "";
      try {
        http.validateHeaderValue(name, tls[i + 1] ?? "");
      } catch (error) {
        throw new BootConfigurationError(
          `[@nodefony/http] en-tête « ${name} » refusé : ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    this.#transportHeaders = { http: http1, https: tls };
    this.#healthHeaders = {
      http: [...http1, ...HEALTH_HEADERS],
      https: [...tls, ...HEALTH_HEADERS],
    };
  }

  /**
   * En-têtes du transport d'une réponse, figés au démarrage — ce que
   * `HttpResponse` place en tête de sa réserve.
   *
   * @param type - famille du serveur qui a reçu la requête.
   * @returns la liste plate `[nom, valeur, …]`, noms en minuscules.
   */
  transportHeaders(type: ServerType): readonly string[] {
    return type === "https"
      ? this.#transportHeaders.https
      : this.#transportHeaders.http;
  }

  /**
   * Ce que ce kernel ÉMET réellement comme en-têtes de sécurité transport.
   *
   * Ces trois en-têtes (HSTS, X-Frame-Options, X-Content-Type-Options) sont posés
   * par `@nodefony/http` sur TOUTE réponse (en tête de la réserve de `HttpResponse`),
   * statiques et pages d'erreur comprises
   * — pas par `@nodefony/security`, dont les clés homonymes sont inertes. Toute
   * console d'administration doit donc lire CE point, sinon elle affiche une
   * intention de configuration au lieu de l'état appliqué.
   *
   * Lu depuis les caches recalculés au boot ET à chaque édition live
   * ({@link onConfigChanged}) : la valeur rendue suit la config à chaud.
   *
   * @returns les valeurs d'en-tête, `null` quand l'en-tête n'est pas émis.
   */
  describeTransportSecurityHeaders(): {
    strictTransportSecurity: string | null;
    frameOptions: string | null;
    contentTypeOptions: string | null;
  } {
    return {
      strictTransportSecurity: this.secHsts,
      frameOptions: this.secFrameOptions,
      contentTypeOptions: this.secContentTypeOptions,
    };
  }

  /**
   * Hook appelé par le data plane admin APRÈS une édition LIVE de la config
   * (`PATCH /nodefony/kernel/api/config/http`, dev only). Recompute les valeurs
   * DÉRIVÉES mises en cache (en-têtes sécurité, checker trust-proxy, trustedHosts) :
   * sans lui, l'édition d'un champ `runtimeMutable` porté par un cache serait
   * ignorée. Les champs lus DIRECTEMENT depuis `options` (`headerServer`,
   * `maxBodySize`) n'en ont pas besoin — l'appel reste idempotent et bon marché.
   */
  onConfigChanged(): void {
    this.computeSecurityHeaderCaches();
    // `frameOptions` pilote AUSSI `frame-ancestors`, que pose le pare-feu.
    this.firewall?.onTransportHeadersChanged?.();
    // Caches paresseux → invalidés, recompilés à la prochaine requête.
    this._trustProxyChecker = null;
    this._wsOriginPolicy = Object.create(null) as Record<
      string,
      IWsOriginPolicy
    >;
    // trustedHosts + alias (compilés à onReady) → recompilés.
    this.trustedHosts = (
      this.options as { trustedHosts?: ITrustedHostsConfig }
    ).trustedHosts;
    this.regAlias = this.compileAlias();
    // Rate-limit : enabled / windowS / max sont `runtimeMutable` → reconstruit le
    // compteur et réarme (ou désarme) le GC depuis la nouvelle config.
    this.configureRateLimit();
    this.configureWsConnectionLimit();
    this.configureHealth();
  }

  /**
   * (Re)configure le rate-limit général par IP depuis `options.rateLimit` — au
   * boot (`onReady`) ET à chaque édition live ({@link onConfigChanged}). Désarme
   * le GC précédent puis reconstruit compteur + scheduler UNIQUEMENT si
   * `enabled` ; sinon `rateLimiter` reste `null` → 0 coût sur le hot path.
   */
  /**
   * Compteur de rate-limit actif, ou `null` s'il est désactivé — surface de
   * LECTURE pour le data plane admin (introspection des IP suivies). `null` est
   * l'information « fonction désarmée », pas une erreur : l'appelant l'affiche
   * tel quel plutôt que d'inventer un état.
   */
  get rateLimitStore(): IRateLimitStore | null {
    return this.rateLimiter;
  }

  /**
   * Cette requête — ou cette frame du pont — se profile-t-elle ? Jamais sans
   * profileur (production). L'outillage (console, profileur, journaux, Vite :
   * `isProfiledUrl`, sur la règle `isConsolePath` du cœur) seulement sous
   * `timing.tooling` — on ne
   * mesure pas la façon dont on mesure : ni tampon SQL, ni instantané, ni place
   * dans les anneaux du profileur.
   *
   * @param url - URL ou chemin de la requête
   * @returns `true` quand le profil doit être pris
   */
  shouldProfile(url: string): boolean {
    return this.profiler !== null && isProfiledUrl(url, this.profileTooling);
  }

  /**
   * En développement, signale une action qui a rendu une valeur que le
   * Resolver ne sait pas envoyer (`null`, `undefined`, instance de classe)
   * et n'a rien envoyé elle-même : la requête attend son délai d'expiration.
   * Le message nomme l'action, ce qu'elle a rendu et le geste qui convient
   * (`unsentResponseWarning`).
   *
   * Appelé au timeout, AVANT que le 503 parte — après, `sended` est vrai et
   * plus rien ne se signalerait — et au démontage, pour un client parti avant.
   * Gratuit en production : rien n'est lu au-delà de `waitAsync`.
   *
   * @param context - le contexte HTTP de la requête
   */
  warnUnsentResponse(context: HttpContext): void {
    if (
      context.waitAsync &&
      !context.sended &&
      this.kernel?.environment === "development"
    ) {
      this.log(unsentResponseWarning(context.resolver, context.url), "WARNING");
    }
  }

  private configureRateLimit(): void {
    // Désarme un éventuel scheduler précédent (reconfiguration / passage à off).
    this.rateLimitGc?.stop();
    this.rateLimitGc = null;
    const cfg = (this.options as { rateLimit?: RateLimitConfig }).rateLimit;
    if (!cfg?.enabled) {
      this.rateLimiter = null;
      return;
    }
    this.rateLimiter = new MemoryRateLimitStore({
      windowMs: cfg.windowS * 1000,
      max: cfg.max,
      maxTracked: cfg.maxTracked,
    });
    // Maintenance déterministe HORS hot-path : purge les fenêtres expirées. Le
    // store s'auto-borne déjà (éviction FIFO au cap) → le GC est un complément.
    this.rateLimitGc = new GcScheduler({
      intervalS: cfg.gcIntervalS,
      // Config lue sur disque et éditable à chaud : `undefined` doit rester
      // « jitter actif » — la comparaison stricte à `false` est voulue.
      // oxlint-disable-next-line typescript/no-unnecessary-boolean-literal-compare -- config éditable à chaud : `undefined` doit rester « jitter actif »
      jitter: cfg.gcJitter !== false,
      run: () => this.rateLimiter?.gc() ?? 0,
      onError: (e) => this.log(e, "WARNING", "RATELIMIT-GC"),
    });
    this.rateLimitGc.start();
  }

  /**
   * (Re)configure le backstop OPT-IN de connexions WS concurrentes par IP (F6c)
   * depuis `options.wsMaxConnectionsPerIp` — au boot ET à l'édition live. `null` (ou
   * ≤ 0) = désactivé → `#wsConnCounter` reste `null` (0 alloc / 0 tracking, cas
   * cloud-native par défaut : le cap concurrent est délégué à l'ingress). Reconstruit
   * un compteur neuf : les sockets déjà ouvertes décrémentent l'ancienne instance
   * (capturée dans leur closure de fermeture) → pas de dérive sur la nouvelle.
   */
  private configureWsConnectionLimit(): void {
    const max = (this.options as { wsMaxConnectionsPerIp?: number | null })
      .wsMaxConnectionsPerIp;
    this.#wsConnCounter =
      typeof max === "number" && max > 0 ? new WsConnectionCounter(max) : null;
  }

  /**
   * (Re)configure les probes de santé `/livez` + `/readyz` depuis
   * `options.health` — au boot (`onReady`) ET à l'édition live. `enabled:false`
   * → `#healthPaths` reste `null` (0 coût sur le hot path).
   */
  private configureHealth(): void {
    const cfg = (this.options as { health?: HealthConfig }).health;
    this.#healthPaths = cfg?.enabled
      ? { liveness: cfg.livenessPath, readiness: cfg.readinessPath }
      : null;
    this.#healthShutdownDelay = cfg?.shutdownDelay ?? 0;
    // Après `computeSecurityHeaderCaches` : la table repart des en-têtes de
    // sonde à jour. Le pare-feu a composé ses origines à `onBoot`.
    this.#readinessCors =
      this.#healthPaths === null
        ? null
        : compileReadinessCors(
            this.#healthHeaders,
            this.firewall?.readinessCorsOrigins?.() ?? null,
          );
  }

  /**
   * Répond une probe de santé — court-circuit TOTAL du pipeline : pas de
   * contexte/scope DI/session/ALS, pas de rate-limit, pas de log par sonde
   * (le kubelet sonde toutes les 2-10 s). Réponses pré-allouées.
   *
   * @param response - réponse serveur brute (HTTP/1 ou H2 compat)
   * @param ok - `true` → 200, `false` → 503 (readiness pendant boot/shutdown)
   * @param headers - en-têtes choisis pour la sonde de mise en service ouverte
   *   à une page ; `null` ou omis : ceux de la sonde, sans CORS.
   */
  #respondHealth(
    response: httpResponse,
    ok: boolean,
    type: ServerType,
    headers: string[] | null = null,
  ): void {
    // Même cast que le rate-limit : l'union ServerResponse|Http2ServerResponse
    // rend writeHead/end non appelables (TS2349), l'API compat H2 est identique.
    const res = response as http.ServerResponse;
    res.writeHead(
      ok ? 200 : 503,
      headers ??
        (type === "https"
          ? this.#healthHeaders.https
          : this.#healthHeaders.http),
    );
    res.end(ok ? HEALTH_BODY_OK : HEALTH_BODY_UNREADY);
  }

  async init(): Promise<this> {
    // Apply config-driven request logger (P3.x). Done synchronously here so
    // logger is set before the first request — env override stays simple.
    this.applyRequestLoggerFromConfig();
    this.kernel?.prependOnceListener("onReady", () => {
      this.serviceCerticats = this.get("certificates");
      this.serverStatic = this.get("server-static");
      this.reverseProxy = this.get("reverse-proxy");
      this.domain = this.kernel?.domain as string;
      this.trustedHosts = (
        this.options as { trustedHosts?: ITrustedHostsConfig }
      ).trustedHosts;
      this.regAlias = this.compileAlias();
      this.sessionService = this.get<SessionsService>("sessions");
      // Profiler dev-only — null si non enregistré (prod). Container.get
      // renvoie null pour un service absent (pas de throw).
      this.profiler = this.get<Profiler>("profiler");
      const timing: unknown = this.kernel?.options.timing;
      this.profileTooling =
        typeof timing === "object" &&
        timing !== null &&
        "tooling" in timing &&
        timing.tooling === true;
      // Rate-limit général par IP (P0.3) — armé si options.rateLimit.enabled.
      this.configureRateLimit();
      // F6c — backstop connexions WS concurrentes/IP (opt-in, désactivé par défaut).
      this.configureWsConnectionLimit();
      // Probes de santé /livez + /readyz (0.7 cloud-native).
      this.configureHealth();
    });
    // Désarme le GC du rate-limit à l'arrêt (le GcScheduler `unref` déjà, mais on
    // stoppe proprement pour les restarts DevSupervisor / les tests).
    this.once("onTerminate", () => {
      this.rateLimitGc?.stop();
      this.#h2Receive.http?.close();
      this.#h2Receive.https?.close();
    });
    // Arrêt du trafic : UN écouteur, l'ordre écrit dans `drainTraffic`
    // (ADR-0027 D2). Posé dès init : un `SIGTERM` reçu pendant le démarrage
    // trouve déjà la fin des flux, et la sonde lit `kernel.isTerminating`.
    this.kernel?.once("onDrain", () => this.drainTraffic());
    this.kernel?.prependOnceListener("onBoot", () => {
      this.router = this.get<IRequestRouter>("router");
      this.firewall = this.get<IFirewallGate>("firewall");
    });
    return this;
  }

  /**
   * Checker de confiance reverse-proxy, compilé une seule fois depuis
   * `options.trustProxy` (lazy — pas de `BlockList` allouée par requête).
   * Consommé par `HttpRequest`/`HttpContext` pour décider de l'adoption des
   * en-têtes `X-Forwarded-*`.
   *
   * @returns le {@link TrustProxyChecker} partagé.
   */
  getTrustProxyChecker(): TrustProxyChecker {
    this._trustProxyChecker ??= buildTrustProxy(
      (this.options as { trustProxy?: TrustProxyConfig }).trustProxy,
    );
    return this._trustProxyChecker;
  }

  /**
   * Politique d'Origin WS (B4) compilée paresseusement pour un type de serveur
   * (`websocket` / `websocketSecure`), depuis `options.<type>.allowedOrigins` :
   *  - `true` → contrôle désactivé (`disabled`) ;
   *  - `false` (défaut) → same-origin seul (`extra` vide) ;
   *  - string/liste → Origins cross-origin additionnelles (compilées en RegExp).
   *
   * @param cfgKey - `"websocket"` ou `"websocketSecure"`.
   * @returns la politique mémoïsée (0 alloc après le 1er handshake).
   */
  private getWsOriginPolicy(cfgKey: "websocket" | "websocketSecure"): {
    disabled: boolean;
    extra: RegExp[];
  } {
    let policy = this._wsOriginPolicy[cfgKey];
    if (!policy) {
      const raw = (
        this.options[cfgKey] as { allowedOrigins?: ITrustedHostsConfig }
      ).allowedOrigins;
      if (raw === true) {
        policy = { disabled: true, extra: [] };
      } else {
        // `raw` ici ∈ { false, undefined, string, RegExp, (string|RegExp)[] }.
        // Truthy ⇒ patterns explicites ; false/undefined ⇒ same-origin seul.
        const patterns = raw ? raw : [];
        policy = {
          disabled: false,
          extra: compileDomainPatterns(patterns),
        };
      }
      this._wsOriginPolicy[cfgKey] = policy;
    }
    return policy;
  }

  /**
   * L'`Origin` d'un handshake WebSocket est-elle acceptée ? Règle UNIQUE,
   * interrogeable SANS contexte : le serveur WebSocket de Nodefony
   * ({@link checkWebsocketOrigin}) et le proxy inverse, qui relaie un upgrade
   * avant qu'aucun contexte n'existe, décident par elle.
   *
   * Same-origin (nom de l'`Origin` = nom servi, port ignoré), loopback toléré
   * en development, allowlist `allowedOrigins` ; sans `Origin` (client
   * non-navigateur) → acceptée. Doctrine complète : {@link checkWebsocketOrigin}.
   *
   * @param origin - valeur brute de l'en-tête `Origin`
   * @param hostname - nom d'hôte servi, sans port (`Context.domain`)
   * @param secure - handshake reçu en TLS (politique `websocketSecure`)
   * @returns `true` si le handshake peut se poursuivre
   */
  isWebsocketOriginAllowed(
    origin: string | undefined,
    hostname: string,
    secure: boolean,
  ): boolean {
    const policy = this.getWsOriginPolicy(
      secure ? "websocketSecure" : "websocket",
    );
    if (policy.disabled) {
      return true;
    }
    // Pas d'Origin (client non-navigateur) → autorisé (cf doctrine).
    if (!origin) {
      return true;
    }
    let originHost: string | null;
    try {
      originHost = new URL(origin).hostname;
    } catch {
      return false;
    }
    // Same-origin : l'Origin doit correspondre au Host servi (port ignoré).
    if (originHost === hostname) {
      return true;
    }
    // Development : loopback toléré (page Vite 5173 → serveur 5151, IP mixtes).
    if (
      this.kernel?.environment === "development" &&
      WS_DEV_LOOPBACK.has(originHost)
    ) {
      return true;
    }
    // Allowlist explicite (SPA cross-origin en production).
    return policy.extra.length > 0 && isDomainAllowed(policy.extra, originHost);
  }

  /**
   * B4 — Validation d'`Origin` au handshake WebSocket (anti-CSWSH, OWASP
   * WSTG-CLNT-10). Les navigateurs n'appliquent PAS CORS aux WebSockets : sans
   * ce contrôle, une page tierce peut ouvrir un WS **authentifié par le cookie de
   * session de la victime** (reprise L1). On exige donc, par défaut, que
   * l'`Origin` du handshake corresponde au `Host` servi (same-origin), avec
   * tolérance loopback en development (Studio Vite cross-port) et allowlist
   * explicite pour les SPA cross-origin (`allowedOrigins`).
   *
   * Une requête SANS `Origin` (client non-navigateur) est acceptée : un attaquant
   * non-navigateur n'a pas besoin de CSWSH, il se connecte directement.
   *
   * @param context - contexte WebSocket au handshake (avant `connect()`).
   * @throws {HttpError} code WS 1008 (Policy Violation) si l'Origin est refusée.
   */
  checkWebsocketOrigin(context: WebsocketContext): void {
    // Politique de la section du SERVEUR qui écoute (`websocket` / `websocketSecure`).
    const secure = context.serverType === "wss";
    const raw = context.origin;
    if (this.isWebsocketOriginAllowed(raw, context.domain, secure)) {
      return;
    }
    // Code WS 1008 « Policy Violation » directement : le renderWebsocket laisse
    // passer 1000-4999 ; un 403 HTTP serait écrasé en 1011 au handshake.
    const error = HttpError.withoutStack(
      `WebSocket Origin "${raw}" not allowed (CSWSH protection)`,
      1008,
      context,
    );
    (error as HttpError & { type?: string }).type = "origin";
    throw error;
  }

  /**
   * Reads the **kernel-level** syslog config (`kernel.options.log`) and swaps
   * the request logger accordingly. The decision belongs to syslog (not to
   * the http module) because EVERY request log flows through syslog, and
   * the format choice is an operator concern shared across all transports.
   *
   * Config lue : `kernel.options.log.requestFormat`
   *   "auto"    → dev=pretty, production=json, autre=default (DEFAULT)
   *   "default" → DefaultRequestLogger (legacy verbeux)
   *   "pretty"  → PrettyRequestLogger (1 ligne colorée, P3.2)
   *   "json"    → JsonAuditLogger (PDU canonique, P3.1)
   *
   * `kernel.options.log.requestLogger.exclude` enveloppe ensuite le journal
   * retenu, quel que soit son format (`request-log-filter.ts`).
   *
   * Programmatic override via `setRequestLogger(custom)` reste possible et
   * gagne toujours sur la config (idempotent — last setter wins).
   */
  private applyRequestLoggerFromConfig(): void {
    // `IKernel.options` est un sac `[clé]: any` : lu en `unknown`, rétréci à
    // un objet, puis typé par la config du cœur (`LogConfig`) — même patron que
    // `asServersConfig`. Une clé renommée d'un côté casse la compilation de l'autre.
    const rawLog: unknown = this.kernel?.options.log;
    const kernelLog: LogConfig | undefined =
      rawLog !== null && typeof rawLog === "object" ? rawLog : undefined;
    let format = kernelLog?.requestFormat ?? "auto";
    // Resolve "auto" lazily at boot — by now kernel.environment is set.
    if (format === "auto") {
      const env = this.kernel?.environment;
      format =
        env === "production"
          ? "json"
          : env === "development"
            ? "pretty"
            : "default";
    }
    if (format === "pretty") {
      this.requestLogger = new PrettyRequestLogger();
    } else if (format === "json") {
      const advanced = kernelLog?.requestLogger ?? {};
      const opts: {
        includeStack?: boolean;
        maxCauseDepth?: number;
        sampleRate?: number;
        nominal?: boolean;
      } = {};
      if (
        advanced.includeStack !== null &&
        advanced.includeStack !== undefined
      ) {
        opts.includeStack = advanced.includeStack;
      }
      if (typeof advanced.maxCauseDepth === "number") {
        opts.maxCauseDepth = advanced.maxCauseDepth;
      }
      if (typeof advanced.sampleRate === "number") {
        opts.sampleRate = advanced.sampleRate;
      }
      // T1 — audit nominal (2xx/3xx) : "auto" (défaut) = coupé SSI le sink
      // texte est "null" (l'entrée d'audit n'atteindrait AUCUNE destination :
      // objet+toISOString+stringify+Pdu ring pour rien, ~5,9 % du profil CPU).
      // "always"/"never" = forçage explicite. Erreurs/4xx/5xx : JAMAIS gâtées
      // (côté JsonAuditLogger). Override env NF_BENCH_AUDIT_NOMINAL lu 1× au
      // boot — banc A/B paires alternées sans rebuild, jamais en hot path.
      const nominalMode =
        readBenchNominalOverride() ?? advanced.nominal ?? "auto";
      opts.nominal =
        nominalMode === "always" ||
        (nominalMode === "auto" && kernelLog?.driver !== "null");
      this.requestLogger = new JsonAuditLogger(opts);
    }
    // "default" → keep DefaultRequestLogger already set as field default.
    // Chemins exclus (flux HLS, sondes) : valent pour les TROIS formats ;
    // compilés ici en une seule expression, aucune enveloppe sans exclusion.
    const exclude = kernelLog?.requestLogger?.exclude;
    if (exclude !== undefined && exclude.length > 0) {
      this.requestLogger = excludeRequestPaths(this.requestLogger, exclude);
    }
  }

  /**
   * Ouvre le scope `request` de la requête et la confie au pipeline HTTP.
   *
   * Pas `async` : rien n'y est attendu — la fonction rend directement ce que
   * rend le pipeline, sans l'envelopper dans une promesse (#505).
   *
   * @returns le contexte servi, ou sa promesse (celle de {@link handleHttp}).
   * @throws de façon synchrone si le scope `request` n'est pas déclaré — faute
   *   de configuration ; l'appelant ({@link onHttpRequest}) l'absorbe.
   */
  handle(
    request: httpRequest,
    response: httpResponse | null,
    type: ServerType,
  ): MaybePromise<HttpContext> {
    let scope: Scope | undefined;
    if (perfProbe) {
      const t0 = process.hrtime.bigint();
      scope = this.container?.enterScope("request");
      perfProbe.enterScopeNs += Number(process.hrtime.bigint() - t0);
      perfProbe.count++;
    } else {
      scope = this.container?.enterScope("request");
    }
    // Perf (L1) — debug off (prod / dev sans -d) : ne RIEN allouer par requête.
    // `this.log(...)` construit TOUJOURS un Pdu et `logColor.cyanBgBlue(url)` une
    // string + 2 templates — tous jetés si DEBUG n'est pas affiché. Guard sur
    // `kernel.debug` (même flag que http-kernel.ts:456) → 0 alloc en prod.
    if (this.kernel?.debug) {
      this.log(logColor.cyanBgBlue(`${request.url}`), "DEBUG", type);
    }
    return this.handleHttp(
      scope as Scope,
      request,
      response as httpResponse,
      type,
    );
  }

  /**
   * Arme le contexte pour l'exécution : zone firewall (`context.secure`) et
   * résolveur de route — **sans instancier le controller**.
   *
   * Séparé de {@link handleFrontController} parce que les deux gestes n'ont pas
   * le même moment légitime. Le MATCH doit être précoce : il pose
   * `context.sessionIntent` (depuis `@UseSession`) et `resolver.bypassFirewall`,
   * que le point session unique et le firewall lisent juste après. L'INSTANCE,
   * elle, exécute du code utilisateur (`initialize()`) et résout des dépendances
   * DI : elle n'a rien à faire avant que la requête soit autorisée.
   *
   * Synchrone : le match est un calcul pur, rien n'y est attendu (#505).
   *
   * @param checkFirewall - calcule `context.secure` (zone protégée) ; laissé à
   *   `false` par un appelant qui l'a déjà tranché.
   * @returns le résolveur de la route, posé sur `context.resolver`.
   * @throws HttpError 404 quand aucune route ne matche, ou l'exception portée
   *   par le résolveur (405…) — de façon SYNCHRONE, et toujours avant le
   *   firewall : une route inexistante ne devient pas un 401.
   */
  prepareFrontController(
    context: ContextType,
    checkFirewall: boolean = true,
  ): IRouteResolver {
    if (!this.router) {
      throw new Error("kernel HTTP not ready");
    }
    if (this.firewall && checkFirewall) {
      context.secure = this.firewall.isSecure(context);
    }
    // FRONT ROUTER — P2.9 : réutilise le résolveur si déjà matché EN AMONT
    // (handleHttp hisse le match avant le parse pour décider du skip). Sinon
    // (WebSocket, ou pas de pré-match), match ici comme avant. Pas de double match.
    let resolver: IRouteResolver;
    if (context.resolver) {
      resolver = context.resolver;
    } else {
      context.phaseStart("resolve");
      try {
        resolver = this.router.resolve(context);
      } finally {
        context.phaseEnd("resolve");
      }
    }
    if (resolver.resolve && !resolver.exception) {
      context.resolver = resolver;
      return resolver;
    }
    if (resolver.exception) {
      // #596 — SONDE d'un handshake. Une route qui n'existe qu'en WebSocket
      // (426) sous une zone protégée se juge d'abord par le pare-feu, comme
      // son handshake : un client dont l'ouverture a échoué SANS statut (le
      // navigateur cache celui d'un handshake refusé) demande ici POURQUOI —
      // 401/403 = refusé, 426 = admis, aucune réponse = serveur absent. Hors
      // zone, le 426 part tout de suite, sans session : chemin inchangé.
      const exception: ICodedError = resolver.exception;
      if (context.secure && exception.code === 426) {
        context.resolver = resolver;
        return resolver;
      }
      throw resolver.exception;
    }
    throw HttpError.withoutStack("Not Found", 404, context);
  }

  /**
   * {@link prepareFrontController} + instanciation immédiate du controller
   * (DI + hook `initialize()`).
   *
   * @remarks Réservé au **WebSocket** : le controller doit exister avant
   *   `context.connect()`, puisqu'il porte le protocole négocié et peut encore
   *   toucher la réponse du handshake (cookies, en-têtes) — après l'accept, il
   *   est trop tard. Le HTTP, lui, arme la route ici et laisse
   *   `Resolver.executeAction` créer l'instance une fois la requête autorisée.
   */
  async handleFrontController(
    context: ContextType,
    checkFirewall: boolean = true,
  ): Promise<object> {
    const resolver = this.prepareFrontController(context, checkFirewall);
    return resolver.newController(context);
  }

  /**
   * Handles errors by setting appropriate response codes and messages.
   *
   * @param error - The error object, which can be of type Error, HttpError, or nodefonyError.
   * @param context - Optional context parameter, which can be of type ContextType.
   * @param extraHeaders - Optional additional headers to be included in the response.
   * @returns A promise that resolves to either HttpContext or WebsocketContext.
   *
   * WebSocket error codes and their meanings:
   *  - code >= 1000 && code <= 2999:
   *    - 1000: Normal connection closure
   *    - 1001: Remote peer is going away
   *    - 1002: Protocol error
   *    - 1003: Unprocessable input
   *    - 1004: Reserved
   *    - 1005: Reason not provided
   *    - 1006: Abnormal closure, no further detail available
   *    - 1007: Invalid data received
   *    - 1008: Policy violation
   *    - 1009: Message too big
   *    - 1010: Extension requested by client is required
   *    - 1011: Internal Server Error
   *    - 1015: TLS Handshake Failed
   *  - code >= 3000 && code <= 3999:
   *    Reserved for use by libraries, frameworks, and applications.
   *    Should be registered with IANA. Interpretation of these codes is
   *    undefined by the WebSocket protocol.
   *  - code >= 4000 && code <= 4999:
   *    Reserved for private use. Interpretation of these codes is
   *    undefined by the WebSocket protocol.
   */
  /**
   * Override the default error renderer — e.g. to hide stack traces in prod
   * or emit RFC 9457 problem+json. Stateless singleton expected.
   */
  setErrorRenderer(renderer: IErrorRenderer): void {
    this.errorRenderer = renderer;
  }

  getErrorRenderer(): IErrorRenderer {
    return this.errorRenderer;
  }

  /**
   * Override the default per-request logger — JSON access log, NCSA combined,
   * pretty single-line formatter, etc. Stateless singleton expected.
   */
  setRequestLogger(logger: IRequestLogger): void {
    this.requestLogger = logger;
  }

  getRequestLogger(): IRequestLogger {
    return this.requestLogger;
  }

  async onError(
    error: Error | HttpError | nodefonyError,
    context?: ContextType,
    _extraHeaders?: Record<string, unknown> | object,
  ): Promise<HttpContext | WebsocketContext> {
    if (context) {
      context.error = error;
    }
    // Chaîne de `if` plutôt qu'un `switch (true)` : même aiguillage, mais un
    // discriminant littéral n'a pas de sens pour le contrôle d'exhaustivité.
    if (context instanceof HttpContext) {
      // Un refus d'authentification dont la réponse est DÉJÀ redirigée est
      // répondu : le pare-feu conduit une navigation anonyme vers la page de
      // connexion de sa zone (`entryPoint`) puis laisse remonter le refus, pour
      // que `onAuthFailure` et le journal le voient. Le rendre en 401
      // écraserait le 302. Limité au 401 : toute autre erreur levée après une
      // redirection reste rendue comme une erreur.
      if (context.isRedirect && (error as { code?: unknown }).code === 401) {
        if (!(context.finished || context.sended)) await context.send();
        return context;
      }
      const result = this.errorRenderer.renderHttp(error, context);
      // Mirror result back onto error so callers / logs see normalised code.
      if (error instanceof HttpError || error instanceof nodefonyError) {
        error.code = result.status;
      }
      // Phrase de raison IANA, jamais le message de l'erreur (RFC 9112 §4) : le
      // message nommait la zone refusée ou la méthode à tout client, et HTTP/2
      // le recopiait dans `x-status-message`. Le détail vit dans le corps.
      // Passée EXPLICITEMENT : sans message, `setStatusCode` garderait une
      // phrase déjà posée sur la réponse (« OK » d'avant l'erreur).
      context.response.setStatusCode(
        result.status,
        http.STATUS_CODES[result.status] ?? "Unknown Error",
      );
      if (result.headers) {
        context.response.setHeaders(result.headers);
      }
      if (this.kernel?.debug) {
        this.log(error.toString(), "ERROR");
      }
      // Race: client closed the socket before the controller produced a
      // response → teardown ran (`finished=true`) or write already
      // happened. Don't try to render — that path explodes into a CRITIC
      // "Response Already sended" for a case the framework expects.
      if (context.finished || context.sended) {
        this.log(error.toString(), "DEBUG", "onError on closed context");
        return context;
      }
      if (!context.response.isHeaderSent()) {
        // Une erreur levée APRÈS `redirect()` reste une erreur (#581) : on
        // retire la redirection. Sinon l'envoi prend la voie redirection, qui
        // termine la réponse SANS corps alors que `Content-Length` annonce
        // celui de l'erreur — HTTP/1 attend des octets qui ne viennent jamais,
        // HTTP/2 réinitialise le flux.
        if (context.isRedirect) {
          context.isRedirect = false;
          context.response.removeHeader("Location");
        }
        // Erreur rendue AVANT la fin du corps (404 sans lecture, 408, 413,
        // refus précoce) : HTTP/1.1 décide ici de la connexion (vidange bornée
        // ou `connection: close`), HTTP/2 ferme le flux une fois la réponse
        // écrite (RFC 9113 §8.1). Avant le rendu : l'en-tête doit partir avec.
        context.response.closeUnfinishedRequest();
        // Client gRPC (natif, Web, Connect) : le refus au format de son
        // protocole, jamais la page ni le JSON de Nodefony (ADR-0026 D5
        // point 2, D13 point 2). Lu sur le chemin d'erreur seulement.
        const headers = context.request.headers;
        const wire = grpcWireOf(
          headers,
          context.method === "GET" &&
            context.request.url.searchParams.get("connect") === "v1",
        );
        try {
          if (wire === GRPC_WIRE_NONE) {
            await context.render(result.body);
          } else {
            await context.send(
              prepareGrpcRefusal(
                context.response,
                wire,
                result.status,
                // Sur le magasin du contexte : `onError` peut tourner hors
                // de la bulle ALS de la requête.
                context.authenticatedUser() !== null,
                headers["content-type"],
              ),
            );
          }
        } catch (e) {
          this.log(e, "CRITIC");
          throw e;
        }
        return context;
      }
      await context.close();
      return context;
    }
    if (context instanceof WebsocketContext) {
      // Avant l'acceptation : le refus est un STATUT HTTP (RFC 6455 §4.2.2),
      // porteur des en-têtes posés pendant la décision (`WWW-Authenticate`).
      if (context.admission !== null) {
        const coded: ICodedError = error;
        const status = toHandshakeStatus(
          typeof coded.code === "number" ? coded.code : undefined,
        );
        context.refuseHandshake(status);
        if (this.kernel?.debug) {
          this.log(`${status} ${error.message}`, "DEBUG", "WEBSOCKET REFUSED");
        }
        return context;
      }
      try {
        const wsResult = this.errorRenderer.renderWebsocket(error, context);
        if (context.response?.connection) {
          context.close(wsResult.code, wsResult.reason);
          return context;
        }
        if (context.request && !context.rejected) {
          context.reject(wsResult.code, wsResult.reason);
          return context;
        }
      } catch {
        throw error;
      }
    }
    throw error;
  }

  compileAlias(): RegExp[] {
    return compileTrustedHosts(
      this.domain,
      this.trustedHosts,
      this.kernel?.environment === "development",
    );
  }

  /**
   * Point d'entrée d'une requête HTTP, appelé par les serveurs depuis leur
   * écouteur `request`.
   *
   * Ne lève et ne rejette JAMAIS : dans un écouteur d'événement, une exception
   * deviendrait une erreur non capturée du processus. Ce qui échappe au
   * pipeline a déjà été traité — rendu au client par `onError`, qui journalise
   * en CRITIC l'échec de son propre rendu avant de le relever. C'était le
   * `.catch` vide des serveurs ; il vit désormais ici, une seule fois.
   *
   * @returns `undefined` quand la requête est servie sans pipeline (sonde de
   *   santé, 429) ; sinon la promesse de la fin du pipeline — elle ne rejette
   *   pas, et personne n'est tenu de l'attendre.
   */
  onHttpRequest(
    request: httpRequest,
    response: httpResponse,
    type: ServerType,
  ): Promise<void> | undefined {
    let pipeline: MaybePromise<unknown>;
    try {
      pipeline = this.dispatchHttpRequest(request, response, type);
    } catch {
      return undefined;
    }
    return isPromise(pipeline)
      ? Promise.resolve(pipeline).then(ignoreSettled, ignoreSettled)
      : undefined;
  }

  /**
   * Le travail d'{@link onHttpRequest} : en-têtes de transport, sondes de
   * santé, rate-limit, hook `onServerRequest`, puis le pipeline.
   *
   * @returns `undefined` quand la requête est servie ici ; sinon la promesse du
   *   pipeline.
   */
  private dispatchHttpRequest(
    request: httpRequest,
    response: httpResponse,
    type: ServerType,
  ): MaybePromise<unknown> {
    // En-têtes du transport (`Server`, nosniff, frame, HSTS sur TLS) : RIEN
    // n'est posé ici. Ils sont figés au démarrage (`transportHeaders`) et
    // partent avec la réponse — en tête de la réserve de `HttpResponse`, ou
    // dans le `writeHead` des réponses servies sans contexte (sonde, quota).
    // Un `setHeader` natif à l'entrée faisait retomber Node sur son chemin
    // lent pour TOUTE la réponse (`micro-write-head.mjs`, ligne « mixte »).
    // `type` est l'identité du serveur : HSTS part du serveur TLS local, h2 ou
    // HTTP/1.1 — derrière un proxy TLS, c'est au terminateur TLS de le poser.
    // Probes de santé /livez + /readyz (0.7) — AVANT le rate-limit : un kubelet
    // throttlé (429) croirait le pod mort → cascade de restarts. Match STRICT
    // sur l'URL brute (les probes k8s/Docker tapent le path exact, sans query).
    // livez = 200 tant que le process sert (y compris pendant le drain — un
    // restart en plein drain casserait le graceful shutdown). readyz = 200
    // seulement boot complet (postReady) ET pas en cours d'arrêt.
    if (this.#healthPaths !== null) {
      const url = request.url;
      if (url === this.#healthPaths.liveness) {
        this.#respondHealth(response, true, type);
        return;
      }
      if (url === this.#healthPaths.readiness) {
        // Le droit de servir est porté par le Kernel (`servable`) : cycle de
        // démarrage terminé ET aucun composant qui retienne. Il est LU ici, pas
        // recomposé — le plan d'administration rend le même verdict au même
        // instant, et deux vérités sur la disponibilité, c'en est une de trop.
        //
        // Ce qui reste local : l'ARRÊT. C'est le transport qui draine, et il
        // bascule sa sonde AVANT de commencer — le load-balancer retire le pod
        // pendant que les requêtes en vol se terminent.
        // Ouverte à une page (`cors.readiness`) : le 503 porte les MÊMES
        // en-têtes que le 200, sinon la page confond « pas prêt » et
        // « injoignable ». Fermée : un test `null`, rien d'autre.
        const cors = this.#readinessCors;
        this.#respondHealth(
          response,
          this.kernel?.isTerminating !== true && this.kernel?.servable === true,
          type,
          cors === null
            ? null
            : selectReadinessHeaders(
                cors,
                request.method,
                request.headers.origin,
                type === "https",
              ),
        );
        return;
      }
    }
    // Rate-limit général par IP (P0.3) — AVANT le pipeline : un flood est rejeté
    // ici SANS allouer le context / le scope DI / l'ALS (coût = 1 lookup Map).
    // Lazy null → 0 coût quand désactivé (défaut). L'IP est résolue EXACTEMENT
    // comme pour l'audit/les logs (forwarded-aware, RFC 7239 + XFF) → même clé de
    // comptage, non spoofable tant que `trustProxy` n'accorde pas sa confiance.
    if (this.rateLimiter !== null) {
      const ip = resolveForwarded(
        request.headers,
        request.socket.remoteAddress,
        this.getTrustProxyChecker(),
      ).clientIp;
      // ip null = aucun socket réel fiable → on ne compte pas (ne JAMAIS agréger
      // tout le trafic sous une même clé null, qui deviendrait un point de DoS).
      if (ip !== null) {
        const verdict = this.rateLimiter.hit(ip);
        response.setHeader("X-RateLimit-Limit", verdict.limit);
        response.setHeader("X-RateLimit-Remaining", verdict.remaining);
        response.setHeader(
          "X-RateLimit-Reset",
          Math.ceil(verdict.resetAtMs / 1000),
        );
        if (verdict.limited) {
          response.setHeader("Retry-After", verdict.retryAfterS);
          // L'union ServerResponse|Http2ServerResponse rend `writeHead`/`end`
          // non appelables (TS2349 : surcharges incompatibles entre membres). Le
          // mode compat HTTP/2 expose la même API que HTTP/1 → cast sûr.
          const res = response as http.ServerResponse;
          // Un 4xx dit pourquoi (RFC 9110 §15.5) : corps JSON FIGÉ, aux champs
          // du contrat d'erreur (`code`, `message`) — aucune sérialisation sur
          // le chemin d'une rafale, longueur calculée une fois.
          response.setHeader("Content-Type", "application/json; charset=utf-8");
          response.setHeader("Content-Length", TOO_MANY_REQUESTS_LENGTH);
          res.writeHead(
            429,
            type === "https"
              ? this.#transportHeaders.https
              : this.#transportHeaders.http,
          );
          res.end(TOO_MANY_REQUESTS_BODY);
          return;
        }
      }
    }
    // ROUTER-FIRST (façon Express) : le static n'est PLUS tenté en amont — il est
    // devenu un FALLBACK du 404 dans `handleHttp` (après le route-match). Le point
    // d'entrée se limite au hook `onServerRequest` (guardé 0-listener) puis délègue
    // au pipeline. Une requête qui matche une route ne touche plus le disque.
    if (this.listenerCount("onServerRequest")) {
      // Un écouteur peut répondre lui-même sur la réponse Node : il trouve le
      // transport déjà posé, comme avant que la réserve n'existe.
      const transport =
        type === "https"
          ? this.#transportHeaders.https
          : this.#transportHeaders.http;
      for (let i = 0; i + 1 < transport.length; i += 2) {
        response.setHeader(transport[i] ?? "", transport[i + 1] ?? "");
      }
      return this.fireAsync("onServerRequest", request, response, type).then(
        () => this.handle(request, response, type),
      );
    }
    return this.handle(request, response, type);
  }

  async initServers(): Promise<
    (
      | httpServer
      | httpsServer
      | h2cServer
      | websocketServer
      | websocketSecureServer
    )[]
  > {
    const servers: (
      | httpServer
      | httpsServer
      | h2cServer
      | websocketServer
      | websocketSecureServer
    )[] = [];
    // Guards `.active` : un serveur désactivé par config (`servers.http|https:
    // false` — ex. TLS terminé à l'ingress, cas nominal k8s) est SAUTÉ, pas
    // créé (`createServer()` rejette si inactif). Les serveurs WS tombent avec
    // leur porteur (ws ← http, wss ← https).
    const serverHttp = this.get<httpServer>("server-http");
    if (serverHttp?.active) {
      await serverHttp.createServer();
      servers.push(serverHttp);
    }
    const serverHttps = this.get<httpsServer>("server-https");
    if (serverHttps?.active) {
      await serverHttps.createServer();
      servers.push(serverHttps);
    }
    // h2c : port dédié, sans WebSocket adossé (pas de CONNECT étendu, RFC 8441).
    const serverH2c = this.get<h2cServer>("server-h2c");
    if (serverH2c?.active) {
      await serverH2c.createServer();
      servers.push(serverH2c);
    }
    const serverWebsocket = this.get<websocketServer>("server-websocket");
    if (serverWebsocket && serverHttp?.active) {
      await serverWebsocket.createServer(serverHttp);
      servers.push(serverWebsocket);
    }
    const serverWebsocketSecure = this.get<websocketSecureServer>(
      "server-websocket-secure",
    );
    if (serverWebsocketSecure && serverHttps?.active) {
      await serverWebsocketSecure.createServer(serverHttps);
      servers.push(serverWebsocketSecure);
    }
    this.publishRuntimePorts(serverHttp, serverHttps, serverH2c);
    return servers;
  }

  /**
   * Publie les ports EFFECTIFS du runtime (state file), une fois l'écoute établie.
   *
   * C'est le canal qui rend `servers.portPolicy: "auto"` utilisable : `nodefony
   * status`, `nodefony stop` et la readiness `--detach` sondaient `[5151, 5152]`
   * **en dur**. Dès qu'un port glisse, cette convention ment — ils sonderaient un
   * port que personne n'écoute et conclueraient « serveur down » sur un serveur
   * parfaitement vivant. Ici, la topologie réelle est écrite noir sur blanc.
   *
   * Le port DÉSIRÉ est publié à côté du port obtenu : un outil peut ainsi dire
   * « tu voulais 5151, tu écoutes sur 5153 » sans deviner.
   *
   * L'ADRESSE complète l'est aussi, et pour la même raison : un port ne dit pas
   * son protocole. Le serveur est le seul à savoir lequel de ses ports parle TLS ;
   * un lecteur qui le devine se trompe le jour où la topologie change.
   *
   * **Publié dans TOUS les environnements, production comprise.** Le glissement de
   * port (`auto`) n'est pas la seule façon de sortir de la convention : une app qui
   * déclare son port (PaaS `PORT`, ingress, `servers.http.port`) écoute ailleurs
   * que `[5151, 5152]` **en `strict` aussi**. Sans ce canal, `production --detach
   * --wait` sonderait la convention, ne verrait rien, et group-killerait au bout de
   * son plafond un serveur qui écoutait parfaitement (faux négatif — même famille
   * que « une liste de ports sondés est une CONVENTION, pas la topologie »).
   * L'écriture est best-effort : un `node_modules` en lecture seule (image
   * conteneur) ne fait jamais tomber un serveur qui, lui, écoute très bien.
   *
   * En **cluster**, le pid publié est celui du MASTER, pas du worker qui écrit :
   * les workers sont recyclés (respawn), et un pid mort fait purger le canal par
   * {@link readRuntimeState} — `status`/`stop` redeviendraient aveugles alors que
   * l'app écoute toujours. Le master, lui, est le propriétaire du runtime.
   */
  private publishRuntimePorts(
    serverHttp: httpServer | null,
    serverHttps: httpsServer | null,
    serverH2c: h2cServer | null,
  ): void {
    const ports: number[] = [];
    const desired: number[] = [];
    const urls: string[] = [];
    if (serverHttp?.active && serverHttp.port > 0) {
      ports.push(serverHttp.port);
      urls.push(servedUrl("http", serverHttp.domain, serverHttp.port));
      const port = configuredServerPort(
        asServersConfig(this.kernel?.options.servers),
        "http",
      );
      if (port) desired.push(port);
    }
    if (serverHttps?.active && serverHttps.port > 0) {
      ports.push(serverHttps.port);
      urls.push(servedUrl("https", serverHttps.domain, serverHttps.port));
      const port = configuredServerPort(
        asServersConfig(this.kernel?.options.servers),
        "https",
      );
      if (port) desired.push(port);
    }
    // Port publié (status/stop/readiness sondent en TCP), URL non : aucun schéma
    // d'URL ne dit h2c, et un `http://` mentirait à qui l'ouvre dans un navigateur.
    if (serverH2c?.active && serverH2c.port > 0) {
      ports.push(serverH2c.port);
      const port = configuredServerPort(
        asServersConfig(this.kernel?.options.servers),
        "h2c",
      );
      if (port) desired.push(port);
    }
    if (ports.length === 0) return;
    writeRuntimeState(process.cwd(), {
      pid: cluster.isWorker ? process.ppid : process.pid,
      ports,
      desiredPorts: desired.length > 0 ? desired : undefined,
      urls,
    });
  }

  /**
   * Point d'activation UNIQUE de session — symétrique HTTP **et** WS. Ouvre une
   * session si, et seulement si, la route la déclare (`context.sessionIntent`,
   * posé par le Resolver depuis `@UseSession` / un paramètre `@Session`) **ou**
   * si un cookie de session entrant existe déjà (reprise — L1). Sinon : aucune
   * session (lazy). Remplace l'ancien `sessionAutoStart` global « démarre sur
   * toutes les routes » (le moteur du ×23).
   *
   * Le contrat de retour suit ce qui est réellement attendu : `null` tout de
   * suite quand aucune session n'est à ouvrir (le cas nominal — ni intent, ni
   * cookie), la promesse de la session seulement quand le store est interrogé
   * (#505).
   *
   * @param context - contexte HTTP/HTTP2/WS courant.
   * @returns `null` si la requête n'en requiert aucune ; sinon la promesse de
   *   la session active.
   */
  startSession(
    context: WebsocketContext | HttpContext,
  ): MaybePromise<Session | null> {
    if (!this.sessionService) {
      return null;
    }
    const intent = context.sessionIntent;
    // Une zone SANS REGISTRE n'ouvre ni ne reprend de session — c'est ce que
    // `stateless: true` promet, et ce que rien n'appliquait : un cookie entrant
    // suffisait à reprendre une session, à la réécrire quand son identifiant
    // était inconnu, et à renvoyer un `Set-Cookie` — jusque dans un 401. La
    // zone est posée sur le contexte par le firewall AVANT ce point (cf.
    // `prepareFrontController`), donc la décision est disponible ici.
    //
    // L'authenticator `session` est déjà refusé au boot sur une telle zone
    // (`SessionAuthenticator.validateArea`) : il ne reste que le cas d'une
    // ROUTE qui demande une session sous une zone sans registre. La zone gagne
    // — elle est la déclaration de sécurité —, et on le DIT, une fois par zone :
    // un silence ferait chercher longtemps pourquoi `context.session` est nul.
    if (context.security?.stateless === true) {
      if (intent) {
        const name = context.security.name;
        this.#seenStatelessIntents ??= new Set();
        if (!this.#seenStatelessIntents.has(name)) {
          this.#seenStatelessIntents.add(name);
          this.log(
            `Zone "${name}" is stateless: the session requested by this route is ` +
              `IGNORED (no session opened, no cookie sent). Drop \`stateless: true\` ` +
              `on the area, or stop requiring a session on its routes.`,
            "WARNING",
            "SESSION",
          );
        }
      }
      return null;
    }
    // Lazy : ni intent de route, ni cookie de session entrant → 0 session, 0 write.
    if (!intent && !context.hasSession()) {
      return null;
    }
    // Le lien identité↔session n'est PAS ici : c'est `@nodefony/security` qui,
    // au login, régénère l'identifiant (`AuthFlow.#openSession()` →
    // `session.regenerateId()`, anti session-fixation OWASP). Ce point de code
    // n'ouvre que la session, sans rien savoir de l'identité.
    return this.sessionService.start(context, intent?.readOnly);
  }

  /**
   * Teardown post-réponse — fire-and-forget depuis l'écouteur `close` posé par
   * `createHttpContext`. Loggue la requête, draine les hooks
   * afterResponse/onFinish, libère le scope DI.
   *
   * Synchrone dans le cas nominal — aucun hook `onAfterResponse`, aucun écouteur
   * `onFinish` : rien n'y est attendu (#505). Ne lève et ne rejette jamais —
   * l'appelant est un écouteur d'événement : une faute est journalisée, et le
   * scope TOUJOURS libéré.
   *
   * @returns `undefined` quand le démontage est terminé ; sinon la promesse de
   *   sa fin, qui ne rejette pas.
   */
  /**
   * Fixe le code d'un appel RPC au `close` : « réponse finie » est la règle
   * unique du noyau ({@link responseEnded}, celle du 499), jamais
   * `writableFinished`, qui dit « finie » sur une annulation HTTP/2. Une cause
   * rendue par l'appel devient l'erreur de la requête : la ligne d'accès la
   * porte, le canal la publie — une ligne par appel en erreur (D10 point 3).
   *
   * @param context - le contexte de la requête.
   * @param rpc - son appel RPC.
   */
  private settleRpc(context: HttpContext, rpc: IRpcCall): void {
    const raw = context.response.response;
    const cause = rpc.settle(raw !== null && responseEnded(raw));
    if (cause !== null && !context.error) context.error = cause;
  }

  private teardownHttp(
    context: HttpContext,
    scope: Scope,
  ): Promise<void> | undefined {
    if (context.finished) return undefined;
    try {
      // Fin de la requête = ICI (`close` : dernier octet remis, ou client
      // parti), quels que soient l'échantillonnage du journal et le profiler.
      // Mesurée partout par défaut (production comprise) ; `timing.enabled:
      // false` la réduit à un test de booléen, aucune horloge.
      context.stopClock();
      // Client parti avant toute réponse : le timeout n'a pas eu lieu, c'est
      // ici que l'action muette se signale. Garde EN LIGNE : une requête
      // servie ne paie que cette lecture, comme avant (aucun appel).
      if (context.waitAsync) this.warnUnsentResponse(context);
      // Code d'un appel RPC, lu UNE fois, AVANT la ligne d'accès qui le
      // publie (ADR-0026 D10 point 2). Hors RPC : une lecture de champ.
      if (context.rpc !== null) this.settleRpc(context, context.rpc);
      context.logRequest();
      // Fin du canal `nodefony.http.request` — APRÈS la ligne d'accès, qui a
      // recopié sur la réponse le statut de l'amont d'une requête relayée.
      // Garde en ligne : sans abonné, une lecture de champ, aucun appel.
      if (context.requestTrace !== null) {
        closeRequestTrace(
          context,
          context.response.statusCode,
          context.error,
          context.rpc,
        );
      }
      // P3.7 — détail phase-par-phase (opt-in timing.verbose ; no-op sinon).
      context.logPhasesVerbose();
      // Snapshot dev-only AVANT clean() (la donnée disparaît après) — jamais
      // pour l'outillage, sauf `timing.tooling`.
      if (this.shouldProfile(context.url)) this.profiler?.collect(context);
      const afterResponse = context._runAfterResponse();
      // Guard 0-listener (cf onCreateContext) : `onFinish` du contexte n'a de
      // listener que si un controller a posé un hook → 0 microtask sinon.
      if (afterResponse !== undefined || context.listenerCount("onFinish")) {
        return this.finishTeardownHttp(context, scope, afterResponse);
      }
      this.releaseHttpContext(context, scope);
    } catch (e) {
      this.failTeardownHttp(e, context, scope);
    }
    return undefined;
  }

  /**
   * Suite ASYNCHRONE du démontage, quand il y a des hooks à attendre :
   * `onAfterResponse` puis `onFinish`, avant de libérer le contexte. Ne rejette
   * jamais (cf {@link teardownHttp}).
   */
  private async finishTeardownHttp(
    context: HttpContext,
    scope: Scope,
    afterResponse: Promise<void> | undefined,
  ): Promise<void> {
    try {
      if (afterResponse !== undefined) await afterResponse;
      if (context.listenerCount("onFinish"))
        await context.fireAsync("onFinish", context);
      this.releaseHttpContext(context, scope);
    } catch (e) {
      this.failTeardownHttp(e, context, scope);
    }
  }

  /** Fin d'un contexte HTTP : marqué fini, scope DI libéré, contexte nettoyé. */
  private releaseHttpContext(context: HttpContext, scope: Scope): void {
    context.finished = true;
    if (perfProbe) {
      const t0 = process.hrtime.bigint();
      this.container?.leaveScope(scope);
      perfProbe.leaveScopeNs += Number(process.hrtime.bigint() - t0);
    } else {
      this.container?.leaveScope(scope);
    }
    context.clean();
  }

  /**
   * R2 — le démontage est fire-and-forget : un throw (hook onFinish /
   * afterResponse) serait une erreur non capturée du processus. On journalise,
   * et on GARANTIT la libération du scope DI (sinon le scope `request` fuit à
   * chaque hook qui lève).
   */
  private failTeardownHttp(
    e: unknown,
    context: HttpContext,
    scope: Scope,
  ): void {
    this.log(e, "ERROR", "TEARDOWN");
    if (!context.finished) {
      context.finished = true;
      this.container?.leaveScope(scope);
      context.clean();
    }
  }

  createHttpContext(
    scope: Scope,
    request: httpRequest,
    response: httpResponse,
    type: ServerType,
  ): HttpContext {
    try {
      let context: HttpContext;
      if (perfProbe) {
        const t0 = process.hrtime.bigint();
        perfProbe.t0 = t0; // lu par les sous-marques des ctors
        context = new HttpContext(scope, request, response, type);
        perfProbe.ctxNs += Number(process.hrtime.bigint() - t0);
        perfProbe.t0 = 0n; // un contexte créé HORS fenêtre (WS) ne compte pas
      } else {
        context = new HttpContext(scope, request, response, type);
      }
      // T4 — UN SEUL listener post-réponse par requête. Node garantit `close`
      // sur TOUTE réponse (h1 + compat h2) : après `finish` quand elle aboutit
      // (nextTick), seul quand le client part avant la fin. L'ancien pair
      // finish/close + flag didFinish + 2 removeListener (~2 % du profil
      // CPU/req) se replie en 1 écouteur. `on`, pas `once` : la réponse émet
      // `close` UNE fois puis est jetée avec son écouteur — `once` coûtait une
      // enveloppe allouée et un `removeListener` par requête, pour rien.
      // `responseEnded` (fin posée par end(), AVANT l'émission de finish —
      // sur la réponse, ou sur le flux HTTP/2) rejoue le distinguo ex-didFinish
      // au moment du close.
      response.on("close", () => {
        if (!responseEnded(response)) {
          // Close sans end() préalable = client parti avant la réponse complète.
          context._abortIfPending("Connection closed before response finished");
          // Statut INTERNE 499 (« client closed request ») : client parti avant
          // la fin de la réponse — avant tout octet, OU au milieu d'un flux déjà
          // ouvert (SSE abandonné, outil MCP annulé : la spec MCP Streamable
          // HTTP fait de cette fermeture l'annulation même). Jamais écrit sur le
          // fil (champ du wrapper, socket déjà morte) — journal `req` et
          // profileur seulement : sans lui, un flux abandonné se lisait 200,
          // comme un flux mené à terme. Un statut d'ERREUR déjà posé (≥ 400)
          // reste : c'est le fait le plus utile à observer.
          if (context.response.statusCode < 400) {
            context.response.statusCode = 499;
          }
        }
        void this.teardownHttp(context, scope);
      });

      return context;
    } catch (e) {
      this.log(e, "ERROR");
      throw e;
    }
  }

  /**
   * Crée le contexte HTTP de la requête et la sert dans sa bulle ALS ; toute
   * erreur — synchrone ou rejet — passe par {@link onError}.
   *
   * Pas `async` : un GET servi par une action synchrone traverse le pipeline
   * sans une seule promesse (#505). Une promesse seulement quand une étape
   * attend, ou quand l'erreur est rendue (`onError`).
   *
   * @returns le contexte servi, ou sa promesse.
   */
  handleHttp(
    scope: Scope,
    request: httpRequest,
    response: httpResponse,
    type: ServerType,
  ): MaybePromise<HttpContext> {
    let context: HttpContext | null = null;
    try {
      context = this.createHttpContext(scope, request, response, type);
      const created = context;
      // Canal `nodefony.http.request` : personne n'écoute → une lecture de
      // booléen, rien d'alloué. Sinon la requête est servie sous
      // `start.runStores` ; la fin est publiée au démontage (`teardownHttp`).
      const served = hasRequestTraceSubscribers()
        ? runTraced(
            openRequestTrace(created, "http"),
            // Receveur passé juste après (`thisArg` de `runStores`) : un
            // `.bind(this)` allouerait une fonction par requête.
            // oxlint-disable-next-line typescript/unbound-method -- receveur passé en `thisArg` : un `.bind` allouerait par requête
            this.dispatchHttpContext,
            this,
            created,
            scope,
            request,
            response,
          )
        : this.dispatchHttpContext(created, scope, request, response);
      if (!isPromise(served)) return served;
      return served.catch((e: unknown) => this.failHttp(e, created, scope));
    } catch (e) {
      return this.failHttp(e, context, scope, response);
    }
  }

  /**
   * Sert un contexte HTTP fraîchement créé : le crochet `onCreateContext`
   * s'il a des écouteurs, puis le pipeline.
   *
   * Hot path : `fireAsync` est une fonction async → 1 Promise + 1 microtask
   * MÊME à 0 listener. En prod sans @nodefony/security ces seams
   * (onCreateContext/beforeResolve/afterAuth) n'ont aucun listener → garde
   * `listenerCount` (O(1), 0 alloc) pour ne RIEN planifier.
   *
   * @returns le contexte servi, ou sa promesse
   */
  private dispatchHttpContext(
    context: HttpContext,
    scope: Scope,
    request: httpRequest,
    response: httpResponse,
  ): MaybePromise<HttpContext> {
    return this.listenerCount("onCreateContext")
      ? this.fireAsync("onCreateContext", context).then(() =>
          this.serveHttpContext(context, scope, request, response),
        )
      : this.serveHttpContext(context, scope, request, response);
  }

  /**
   * Traceparent, tampon du profileur, puis le pipeline dans la bulle ALS de la
   * requête (`RequestContext.run`).
   */
  private serveHttpContext(
    context: HttpContext,
    scope: Scope,
    request: httpRequest,
    response: httpResponse,
  ): MaybePromise<HttpContext> {
    // P2.7 — W3C traceparent: honor incoming valid header, generate a
    // fresh one otherwise. Resolved BEFORE entering the ALS scope so
    // it propagates with `requestId` to every downstream hop.
    context.traceparent = resolveTraceparent(
      (request.headers as Record<string, string | string[] | undefined>)
        .traceparent as string | undefined,
    );
    // Dev-only — allocate the ORM query buffer when the profiler is active
    // (null in prod → 0 alloc). Threaded into the ALS payload so ORM
    // adapters push transparently, and onto the context so `collect()`
    // reads the same array at teardown (outside the ALS bubble).
    const profilerQueries = this.shouldProfile(context.url) ? [] : null;
    context.profilerQueries = profilerQueries;
    // Témoin de radiographie : le firewall le lit pour décider d'allouer (ou
    // non) sa trace de décision. Booléen → 0 alloc en prod.
    context.profiling = profilerQueries !== null;
    // P1.4 — enter ALS scope so requestId is propagated to every
    // downstream async hop (logs, ORM, security decorators, etc.).
    const store: RequestContextPayload = {
      requestId: context.requestId,
      scheme: context.scheme,
      traceparent: context.traceparent,
      queries: profilerQueries ?? undefined,
      // V4.1 — le contexte transport voyage dans l'ALS : les controllers
      // singleton (stateless) le retrouvent sans le porter sur `this`.
      context,
      // Le scope DI de la requête (`context.container`), rendu par
      // `RequestContext.getScope()`. Une propriété de plus dans ce
      // littéral déjà alloué : aucune allocation.
      scope,
    };
    // Le contexte vide ce magasin à son nettoyage : un minuteur armé pendant
    // la requête (celui de la socket persistante) le capture et le garde
    // au-delà de la réponse (#561).
    context.holdRequestStore(store);
    return RequestContext.run(store, () =>
      this.runHttpPipeline(context, request, response),
    );
  }

  /**
   * Chemin d'erreur de {@link handleHttp} : libère le scope d'un contexte qui
   * n'a pas pu se construire, puis rend l'erreur au client (`onError`).
   *
   * Sans contexte, `onError` n'a rien sur quoi écrire : la réponse BRUTE
   * reçoit alors un 500 nu. Sinon HTTP/1.1 coupait la connexion sans un octet
   * et HTTP/2 laissait le flux pendu.
   */
  private failHttp(
    e: unknown,
    context: HttpContext | null,
    scope: Scope,
    response?: httpResponse,
  ): Promise<HttpContext> {
    if (context === null) {
      // Le contexte n'a pas pu se construire : le `once("close")` qui mène à
      // `teardownHttp` → `leaveScope` n'a jamais été posé. Sans ceci, le scope
      // resterait épinglé dans le bucket `request` (miroir de
      // `releaseOrphanWsScope`).
      this.container?.leaveScope(scope);
      if (response && !response.headersSent) {
        // Sans corps : `end()` pose `Content-Length: 0`.
        response.statusCode = 500;
        response.end();
      }
    }
    return this.onError(
      e as Error,
      context as ContextType,
    ) as Promise<HttpContext>;
  }

  /**
   * Le trajet d'une requête HTTP DANS la bulle ALS : CORS, calque de
   * configuration, route, en-têtes de sécurité, repli statique, corps, gardes,
   * action.
   *
   * Chaque étape rend sa valeur, ou une promesse quand elle attend réellement
   * (préflight à terminer, hook asynchrone, fichier statique, corps à lire,
   * session, pare-feu, action asynchrone) — et la suite ne s'enchaîne par
   * `then` que dans ce cas. Un `await` sur une valeur déjà connue suspendait le
   * pipeline pour rien : ~50 évènements asynchrones par GET (#505).
   *
   * @returns le contexte servi, ou la promesse de ce contexte.
   * @throws l'erreur d'une étape synchrone — {@link handleHttp} la traite comme
   *   un rejet (même `catch`, même `onError`).
   */
  private runHttpPipeline(
    httpContext: HttpContext,
    request: httpRequest,
    response: httpResponse,
  ): MaybePromise<HttpContext> {
    // CORS (P6 J5) — AVANT le routing : un preflight `OPTIONS` n'a pas de
    // route déclarée → le router lèverait un 405. `handleCors` pose les
    // en-têtes `Access-Control-*` (requête réelle, puis on poursuit) ou
    // renvoie 204 (preflight) → court-circuit total : ni routing, ni parse,
    // ni firewall (le preflight ne s'authentifie pas — Fetch Standard).
    // HTTP only : le WebSocket n'a pas de CORS (origine vérifiée au handshake).
    if (this.firewall?.handleCors(httpContext) === 204) {
      httpContext.response.writeHead(204);
      // `end()` est synchrone : une exception remonte au `catch` du pipeline.
      return thenMaybe(httpContext.response.end(), () => httpContext);
    }
    // #494 — premier point DANS la bulle ALS : le scope de la requête est
    // lisible, rien n'a encore été lu du corps. C'est ici qu'une
    // application reconnaît l'organisation (nom d'hôte, en-tête…) et pose
    // son calque de configuration (`overlayConfig`), qui s'applique alors
    // aux quotas de corps et d'envoi. Compté d'abord : sans écouteur, ni
    // émission ni microtâche sur le chemin de requête.
    if (this.kernel && this.kernel.listenerCount("onRequestScope") > 0) {
      return this.kernel
        .fireAsync("onRequestScope", httpContext)
        .then(() => this.routeHttpRequest(httpContext, request, response));
    }
    return this.routeHttpRequest(httpContext, request, response);
  }

  /**
   * Route, en-têtes de sécurité applicatifs, repli statique — puis le corps.
   * N'attend que le repli statique, et seulement quand aucune route ne matche.
   */
  private routeHttpRequest(
    httpContext: HttpContext,
    request: httpRequest,
    response: httpResponse,
  ): MaybePromise<HttpContext> {
    // Proxy inverse — AVANT le routage : un préfixe monté (`/_vite/<famille>/`
    // posé par @nodefony/frontend, ou tout autre amont) appartient à un autre
    // serveur, et une route attrape-tout de l'application ne doit pas pouvoir
    // l'avaler. Sans montage (cas de toute application qui ne s'en sert pas),
    // une lecture de champ. Un Host hors `trustedHosts` n'est pas relayé : il
    // poursuit jusqu'au 421 du contrôle de domaine, comme toute autre requête.
    if (
      this.reverseProxy !== null &&
      this.reverseProxy.mounts !== null &&
      (httpContext.validDomain || !this.domainCheck)
    ) {
      // Le relais écrit sur la réponse Node : ce qui est déjà posé (transport,
      // CORS) y passe d'abord. Seulement si un montage couvre l'URL.
      if (this.reverseProxy.match(request.url) !== undefined) {
        httpContext.response.commitHeaders();
      }
      const relayed = this.reverseProxy.forward(
        request,
        response,
        httpContext.scheme,
      );
      if (relayed !== undefined) {
        // La ligne d'accès dira le statut de l'AMONT, et le montage décide
        // si une réussite mérite d'être écrite (`HttpContext.logRequest`).
        httpContext.relayAccessLog =
          this.reverseProxy.match(request.url)?.accessLog ?? "all";
        return relayed.then(() => httpContext);
      }
    }
    // P2.9 — Route-match HISSÉ avant le parse (match = method + URL, pur :
    // n'utilise pas le body). Permet de SAUTER le parse busboy/JSON quand
    // l'action attend le flux brut (`@Body({ stream:true })` → le controller
    // pipe le Readable lui-même, sans pic mémoire). Le résolveur est RÉUTILISÉ
    // par handleFrontController (pas de double match → net ~0 perf). resolve()
    // ne throw jamais (pose `resolver.exception`) ; route non matchée → parse
    // normal (comportement 404 inchangé). Isolé HTTP : handleWebsocket ne
    // parse aucun body. Ordre des hooks P6 (beforeResolve/firewall) inchangé.
    httpContext.phaseStart("resolve");
    httpContext.resolver = this.router
      ? this.router.resolve(httpContext)
      : null;
    httpContext.phaseEnd("resolve");
    // En-têtes de sécurité APPLICATIFS (CSP/Referrer/COOP…) : le pare-feu est
    // ARMÉ sur la réponse, qui l'appelle à son `writeHead` (ou à la recopie
    // d'un fichier statique) une fois son type fixé — la politique suit ce type
    // (ADR-0024 §C11), et les directives `@Csp` que le Resolver vient de poser
    // sont lues à ce moment. Armé AVANT le fallback static → présents sur toute
    // réponse routée (succès, 404/405, fichier statique). Le preflight CORS a
    // court-circuité plus haut (204). Complète le socle transport (nosniff/
    // frame/HSTS) que porte la réserve de `HttpResponse` (`transportHeaders`).
    // Sans module security : rien d'armé.
    if (this.firewall) httpContext.response.headerPolicy = this.firewall;
    // ROUTER-FIRST (façon Express) : aucune route matchée → FALLBACK static.
    // `serverStatic.handle` reste PENDING si un fichier est servi (court-circuit
    // total — response.end → `onFinish` → teardown déjà wired par
    // createHttpContext) ; il RESOLVE si aucun fichier → on poursuit le pipeline
    // jusqu'au 404. Bénéfice : une requête qui matche une route ne paie plus le
    // fs.stat/path.normalize de serve-static (≈ +26 % RPS sur les routes API).
    if (
      this.serverStatic &&
      httpContext.resolver?.resolve !== true &&
      !httpContext.resolver?.exception &&
      (asServersConfig(this.kernel?.options.servers)?.statics ||
        this.kernel?.options.statics ||
        this.serverStatic.hasMounts())
    ) {
      // Le Context a déjà posé le Content-Type par défaut
      // (application/octet-stream) ; `serve-static` ne l'écrase PAS s'il
      // existe → on le retire pour qu'il pose le vrai type du fichier
      // (image/x-icon, video/webm…). En static-first aucun CT n'était
      // pré-posé : on restaure ce comportement.
      // `serve-static` écrit lui-même sur la réponse Node : la réserve y est
      // recopiée à SA première écriture (transport, en-têtes de sécurité). Un
      // raté n'écrit rien — l'interception est retirée, et la 404 qui suit
      // part en un seul `writeHead`.
      httpContext.response.removeHeader("Content-Type");
      httpContext.response.commitBeforeNativeWrite();
      return this.serverStatic
        .handle(request, response)
        .catch(() => undefined)
        .then(() => {
          httpContext.response.disarmNativeWrite();
          return this.serveHttpRequest(httpContext);
        });
    }
    return this.serveHttpRequest(httpContext);
  }

  /**
   * L'échéance de réception HTTP/2 du serveur qui sert (`requestTimeout` de sa
   * section), créée au premier corps HTTP/2 lu ; `null` si le délai vaut 0.
   *
   * À l'échéance, la réception en cours est interrompue (`abortBody`) et la
   * requête rendue en 408 par le chemin d'erreur habituel — comme un corps qui
   * dépasse sa limite (413).
   */
  private http2ReceiveDeadline(
    serverType: ServerType,
  ): ReceiveDeadline<HttpContext> | null {
    const key = serverType === "https" ? "https" : "http";
    let deadline = this.#h2Receive[key];
    if (deadline === undefined) {
      const timeoutMs = this.options[key].requestTimeout;
      deadline =
        timeoutMs > 0
          ? new ReceiveDeadline<HttpContext>(timeoutMs, (context) => {
              if (context.finished) return;
              context.request.abortBody(
                HttpError.withoutStack("Request Timeout", 408, context),
              );
            })
          : null;
      this.#h2Receive[key] = deadline;
    }
    return deadline;
  }

  /**
   * Le corps — lu seulement s'il y en a un à lire —, puis les gardes
   * ({@link onRequestEnd}) et l'action. Chacun n'est attendu que s'il attend.
   */
  private serveHttpRequest(
    httpContext: HttpContext,
  ): MaybePromise<HttpContext> {
    // Codage de transfert inconnu (`gzip, chunked`) : le corps livré serait
    // encore codé, flux brut comme parse — 501 (RFC 9112 §6.1), par le même
    // chemin de rejet qu'un corps refusé au parse.
    const headers = httpContext.request.headers;
    if (isUnsupportedTransferCoding(headers["transfer-encoding"])) {
      return Promise.reject(
        HttpError.withoutStack(
          "Transfer-Encoding not implemented",
          501,
          httpContext,
        ),
      );
    }
    // HTTP/2 : `Host` qui contredit `:authority` → requête malformée (RFC 9113
    // §8.3.1) — l'action verrait un autre hôte que celui jugé par le routage.
    if (hasConflictingAuthority(headers)) {
      return Promise.reject(
        HttpError.withoutStack(
          "Host differs from :authority",
          400,
          httpContext,
        ),
      );
    }
    // Corps NON LU : route `bodyStream` (l'action lit le flux elle-même), ou
    // route non résolue — 404, 426 — que personne ne lira (#695, critère 51 ;
    // le 405 est levé par le routeur, avant ce point). Le refus part sans attendre le corps ; son sort (vidange
    // bornée, `connection: close`, `RST NO_ERROR`) se règle au rendu de
    // l'erreur (`HttpResponse.closeUnfinishedRequest`). Les gardes qui
    // précèdent le refus (scheme, domaine 421, `beforeResolve`) ne lisent pas
    // le corps : leur ordre est inchangé.
    const resolver = httpContext.resolver;
    // gRPC natif abouti à une route qui n'est pas gRPC (attrape-tout d'une
    // page unique) : jamais servi — ni la page en 200, ni un 405. La route est
    // déclarée non résolue : le corps n'est pas lu, et le 404 part à sa place
    // dans l'ordre des gardes (`prepareFrontController`), rendu en 12
    // `UNIMPLEMENTED` (ADR-0026 D13 point 3). Sans route gRPC déclarée : une
    // lecture de booléen.
    if (
      hasGrpcRoutes() &&
      resolver?.resolve === true &&
      httpContext.method === "POST" &&
      resolver.route?.grpc !== true &&
      grpcWireOf(headers) === GRPC_WIRE_GRPC
    ) {
      resolver.resolve = false;
    }
    const resolved = resolver?.resolve === true;
    const skipBody = !resolved || resolver.route?.bodyStream === true;
    // Corps en flux : la borne que la route DÉCLARE (`maxBodySize`) — 413 avant
    // l'action sur une longueur annoncée trop grande, comme un corps lu (#1270).
    if (resolved && skipBody) {
      const refused = httpContext.request.limitStreamedBody();
      if (refused !== null) return Promise.reject(refused);
    }
    httpContext.phaseStart("parse");
    // HTTP/2 : réception bornée par `requestTimeout` (#765) — `node:http2` ne
    // la borne pas. Seule une réception EN COURS est suivie (une case
    // d'anneau) ; HTTP/1.1, GET et `bodyStream` ne paient que deux
    // comparaisons — aucune allocation, aucun minuteur, aucun appel.
    let receiving: ReceiveDeadline<HttpContext> | null = null;
    let receivingSeq = 0;
    // skipBody : corps laissé en flux brut (Readable) — @Body({stream}) ou refus.
    const parsed = finallyMaybe(
      () => {
        if (skipBody) return undefined;
        const pending = httpContext.request.initialize();
        if (
          pending !== undefined &&
          (httpContext.alpnProtocol === "h2" ||
            httpContext.alpnProtocol === "h2c")
        ) {
          receiving = this.http2ReceiveDeadline(httpContext.serverType);
          if (receiving !== null) receivingSeq = receiving.track(httpContext);
        }
        return pending;
      },
      () => {
        httpContext.phaseEnd("parse");
        if (receiving !== null) receiving.release(receivingSeq, httpContext);
      },
    );
    return thenMaybe(parsed, () =>
      thenMaybe(this.onRequestEnd(httpContext), (guarded) => {
        guarded.phaseStart("action");
        return finallyMaybe(
          () => guarded.handle(),
          () => guarded.phaseEnd("action"),
        );
      }),
    );
  }

  /**
   * Les gardes d'une requête HTTP, corps lu : en-têtes de scheme, domaine, hook
   * `beforeResolve`, armement de la route, CSRF, session, pare-feu — dans cet
   * ordre.
   *
   * Synchrone tant qu'aucune garde n'attend (#505) : le hook `beforeResolve`
   * n'est attendu que s'il a un écouteur, la session que si la requête en
   * ouvre une, le pare-feu que sur une zone protégée ou à accès contrôlé.
   *
   * @param context - le contexte de la requête.
   * @param error - une erreur survenue en amont : relevée telle quelle.
   * @returns le contexte une fois les gardes passées, ou la promesse de ce
   *   contexte quand une garde attend.
   * @throws de façon SYNCHRONE l'erreur reçue, l'exception du résolveur (404,
   *   405…) et le refus CSRF ; un refus du pare-feu ou de session rompt la
   *   promesse rendue.
   */
  onRequestEnd(
    context: HttpContext,
    error?: Error | null,
  ): MaybePromise<HttpContext> {
    // EVENT
    if (error) {
      throw error;
    }
    // ADD HEADERS CONFIG
    const schemeHeaders =
      context.scheme === "https"
        ? this.options.https.headers
        : context.scheme === "http"
          ? this.options.http.headers
          : null;
    if (schemeHeaders) {
      context.response.setHeaders(schemeHeaders);
    }
    // DOMAIN VALID
    if (this.domainCheck) {
      this.checkValidDomain(context);
    }
    // SECURITY HOOK — beforeResolve (P1.7)
    // Fires before route is resolved. Security can pre-load session/token here.
    // Guard 0-listener (cf onCreateContext) : 0 microtask sans security.
    if (this.listenerCount("beforeResolve")) {
      return this.fireAsync("beforeResolve", context).then(() =>
        this.armAndGuard(context),
      );
    }
    return this.armAndGuard(context);
  }

  /**
   * Suite d'{@link onRequestEnd} : armement de la route, CSRF, session, puis
   * pare-feu. Synchrone tant que ni la session ni le pare-feu n'attendent.
   */
  private armAndGuard(context: HttpContext): MaybePromise<HttpContext> {
    // FRONT CONTROLLER — on ARME seulement (route + zone). Le controller n'est
    // PAS instancié ici : son constructeur DI et son hook `initialize()` sont du
    // code qui s'exécute, et rien ne doit s'exécuter avant que la requête ait
    // passé CSRF, session, firewall et la garde `@IsGranted` — laquelle
    // instancie elle-même au bon moment (`Resolver.executeAction`). Un anonyme
    // rejeté ne paie donc ni la DI ni `initialize()`. Le WebSocket garde
    // l'instanciation au handshake (cf `handleFrontController`).
    this.prepareFrontController(context);
    // CSRF (P6 J5) — défense globale : toute mutation cross-site (POST/PUT/PATCH/
    // DELETE) est rejetée (403), zone ou non, AVANT de charger session/auth (rejet
    // précoce). No-op sur les méthodes sûres. Le resolver est posé par
    // handleFrontController → l'exemption `bypassFirewall` (OAuth) est lisible ici.
    this.firewall?.enforceCsrf(context);
    // SESSIONS — AVANT le firewall (P6 J3) : le SessionAuthenticator lit la
    // session REPRISE (cookie L1) pour ré-authentifier sans credential. Lazy
    // inchangé (ni intent de route ni cookie entrant → 0 session, 0 coût) ;
    // le point d'activation reste unique (`startSession`).
    return thenMaybe(this.startSession(context), () =>
      // FIREWALL — seulement sur une zone protégée : hors zone, rien n'est
      // attendu et la requête continue sans suspension.
      context.secure ? this.runFirewall(context) : context,
    );
  }

  /**
   * Le pare-feu d'une requête en zone protégée : `handleSecurity`, puis les
   * hooks `afterAuth` (succès) ou `onAuthFailure` (refus, relevé ensuite).
   *
   * @returns la promesse du contexte autorisé.
   * @throws (rejet) le refus du pare-feu, après `onAuthFailure`.
   */
  private async runFirewall(context: HttpContext): Promise<HttpContext> {
    context.phaseStart("firewall");
    try {
      try {
        await this.firewall?.handleSecurity(context);
        // SECURITY HOOK — afterAuth (P1.7) — only on success
        // Guard 0-listener (cf onCreateContext) : 0 microtask sans security.
        if (this.listenerCount("afterAuth"))
          await this.fireAsync("afterAuth", context);
      } catch (authError) {
        // Sonde d'un handshake (#596) : le refus ne porte pas les en-têtes du
        // 426 que le routeur a posés (`Upgrade`, `Connection`).
        if (context.resolver?.exception) {
          context.response.removeHeader("Upgrade");
          context.response.removeHeader("Connection");
        }
        // SECURITY HOOK — onAuthFailure (P1.7)
        await this.fireAsync("onAuthFailure", context, authError).catch(
          (e: unknown) => this.log(e, "ERROR", "onAuthFailure"),
        );
        throw authError;
      }
      // #596 — la sonde a passé le pare-feu : le 426 différé part maintenant.
      // Une lecture de champ sur le chemin des requêtes en zone, rien d'autre.
      const pending = context.resolver?.exception;
      if (pending) throw pending;
    } finally {
      context.phaseEnd("firewall");
    }
    return context;
  }

  // WEBSOCKET
  createWebsocketContext(
    scope: Scope,
    req: IncomingMessage,
    ws: Ws | null,
    type: ServerType,
  ): WebsocketContext {
    const context = new WebsocketContext(scope, req, ws, type);
    // `onFinish` est émis par `fire()` SYNCHRONE (WebsocketContext.onClose) :
    // une promesse rendue par l'écouteur n'y est attendue par personne. Le
    // travail async vit dans `finishWebsocket`, qui ne rejette jamais.
    context.once("onFinish", () => {
      void this.finishWebsocket(context, scope);
    });
    return context;
  }

  /**
   * Teardown d'une connexion WS à sa fermeture : signal d'abandon, hooks
   * post-réponse, persistance de la session, puis libération du scope.
   * Ne rejette jamais : toute erreur est journalisée (l'appelant est un
   * écouteur d'événement synchrone, qui n'attend rien).
   */
  private async finishWebsocket(
    context: WebsocketContext,
    scope: Scope,
  ): Promise<void> {
    try {
      if (context.finished) {
        return;
      }
      // WS closed — abort signal (no-op if nobody read context.signal).
      context._abortIfPending("WebSocket closed");
      await context._runAfterResponse();
      // BUG-004 — persist the session if needed, then ALWAYS release the scope.
      // The previous code waited on a one-shot `onSaveSession` event, but for a
      // connection closing around the handshake that event is emitted (or lost)
      // before this handler subscribes → the listener never fires → the scope
      // leaks. Awaiting saveSession() is deterministic and preserves the
      // "persist before teardown" intent without depending on event ordering.
      if (context.session && !context.session.saved) {
        try {
          await context.saveSession();
        } catch (e) {
          this.log(e, "ERROR", "WS onFinish saveSession");
        }
      }
      // `scope` = celui donné au constructeur du contexte (= `context.container`,
      // l'argument émis par `onFinish`) — même patron que `teardownHttp`.
      this.container?.leaveScope(scope);
      context.clean();
      context.finished = true;
    } catch (e) {
      this.log(e, "ERROR", "WS onFinish");
    }
  }

  /**
   * Point d'entrée d'un upgrade vers une route WebSocket de Nodefony, appelé
   * par le répartiteur d'upgrade AVANT le `101` (#596) : rien ne s'ouvre tant
   * que le pipeline n'a pas dit oui.
   *
   * Les bornes par IP passent en premier, avant tout scope, ALS ou pipeline
   * (symétrie avec le 429 HTTP et avec le proxy inverse) : le vrai vecteur DoS
   * est d'accumuler des sockets ouvertes. La place est rendue à la fermeture du
   * socket du client — même règle que pour un tunnel relayé.
   *
   * @param req - requête d'upgrade
   * @param admission - le verdict à rendre : accepter (`101`) ou refuser (HTTP)
   * @param type - serveur qui a reçu l'upgrade
   * @returns la promesse du traitement de la connexion
   */
  async onWebsocketUpgrade(
    req: IncomingMessage,
    admission: IUpgradeAdmission,
    type: ServerType,
  ): Promise<unknown> {
    if (this.websocketQuotaRefusal(req, req.socket) !== null) {
      admission.refuse(429);
      return;
    }
    await this.fireAsync("onServerRequest", req, null, type);
    const scope = this.container?.enterScope("request");
    return this.handleWebsocket(scope as Scope, req, admission, type);
  }

  /**
   * Pipeline d'un handshake WebSocket, dans la bulle ALS de la connexion :
   * jugement (`onConnect`), pare-feu, gardes de l'action — PUIS seulement
   * l'acceptation, la socket et l'action de handshake. Tout refus antérieur à
   * l'acceptation part en statut HTTP (`onError` → `refuseHandshake`).
   *
   * @param scope - scope DI de la connexion
   * @param req - requête d'upgrade
   * @param admission - le verdict à rendre
   * @param type - serveur qui a reçu l'upgrade
   * @returns ce que rend l'action de handshake
   */
  async handleWebsocket(
    scope: Scope,
    req: IncomingMessage,
    admission: IUpgradeAdmission,
    type: ServerType,
  ): Promise<unknown> {
    let context: WebsocketContext | null = null;
    let error: unknown = null;
    try {
      context = this.createWebsocketContext(scope, req, null, type);
      context.admission = admission;
    } catch (e) {
      error = e;
    }
    try {
      // P2.7 — W3C traceparent on the WS upgrade request. The header is not
      // echoed back in the handshake response (the `ws` library doesn't
      // expose that path cleanly), but it is propagated through
      // RequestContext so server-side logs and downstream tools see it.
      if (context) {
        context.traceparent = resolveTraceparent(
          (req.headers as Record<string, string | string[] | undefined>)
            .traceparent as string | undefined,
        );
        // Radiographie du HANDSHAKE (le contexte WS vit pour toute la connexion :
        // la décision du firewall y est per-connexion, pas per-frame). Pas de
        // buffer ORM ici — il serait cumulatif sur N messages, donc mensonger.
        // Le témoin dit « un profileur est là », pas « cette URL se profile » :
        // chaque frame du pont se décide sur SON chemin (`beginFrame`) — le hub
        // de la console (outillage) appelle aussi des routes d'application, et
        // leur profil rejoue la trace du pare-feu prise ici. La collecte du
        // handshake, elle, reste gardée par `shouldProfile(context.url)`.
        context.profiling = this.profiler !== null;
      }
      // P1.4 — enter ALS scope for WS pipeline (handshake + messages).
      // context.requestId is always defined (set in WebsocketContext ctor).
      const wsRunId = context?.requestId ?? "ws-no-ctx";
      const wsScheme = context?.scheme ?? "ws";
      const wsTrace = context?.traceparent ?? null;
      const store: RequestContextPayload = {
        requestId: wsRunId,
        scheme: wsScheme,
        ...(wsTrace ? { traceparent: wsTrace } : {}),
        // V4.1 — même seam que HTTP : contexte WS accessible via l'ALS
        // (messages inclus — AsyncResource.bind propage la bulle, BUG-001).
        context,
        // Le scope de la CONNEXION : tous ses messages le partagent.
        scope,
      };
      // Le contexte vide ce magasin à la fermeture de la connexion : un
      // minuteur armé dans la bulle y garderait sinon l'identité et le jeton
      // posés par le pare-feu (#571).
      context?.holdRequestStore(store);
      const pipeline = async (): Promise<unknown> => {
        await this.onConnect(context, error);
        // FIREWALL
        if (this.firewall && context?.secure) {
          context.phaseStart("firewall");
          try {
            try {
              await this.firewall.handleSecurity(context);
              await this.fireAsync("afterAuth", context);
            } catch (authError) {
              await this.fireAsync("onAuthFailure", context, authError).catch(
                (e: unknown) => this.log(e, "ERROR", "onAuthFailure"),
              );
              throw authError;
            }
          } finally {
            context.phaseEnd("firewall");
          }
        }
        if (!context) return;
        // GARDES DE L'ACTION — `@IsGranted`, `@RequireScope`, step-up, rôle de
        // la zone : jugées ICI, avant l'acceptation. Un connecté sans le rôle
        // reçoit son 403 au handshake au lieu d'une ouverture suivie d'un 1008.
        // L'exécution de l'action de handshake ne les rejuge pas.
        const guarded = context.resolver?.authorizeAction();
        if (guarded !== undefined) await guarded;
        // ACCEPTATION — le seul endroit d'où part le `101`. Synchrone dans le
        // cas nominal (cf `IUpgradeAdmission.accept`) : pas d'`await` sur une
        // valeur, qui coûterait une micro-tâche par connexion pour rien.
        const accepted = admission.accept();
        const ws = accepted instanceof Promise ? await accepted : accepted;
        if (ws === null) {
          // Le client est parti pendant la décision : rien à servir, aucun
          // statut rendu.
          if (context.requestTrace !== null) {
            closeRequestTrace(context, null, null);
          }
          this.releaseOrphanWsScope(scope, context);
          return;
        }
        trackPong(ws);
        context.acceptConnection(ws);
        await context.connect();
        context.phaseStart("action");
        try {
          return await context.handle();
        } finally {
          context.phaseEnd("action");
        }
      };
      // Canal `nodefony.http.request` : même garde que le HTTP. La fin du
      // handshake se publie à l'une de ses sorties — accepté (`connect`),
      // refusé (`refuseHandshake`), client parti, ou échec (ci-dessous).
      return await (context !== null && hasRequestTraceSubscribers()
        ? runTraced(
            openRequestTrace(context, "websocket"),
            // `run` lit `this.als` : son receveur est passé juste après.
            // oxlint-disable-next-line typescript/unbound-method -- receveur `RequestContext` passé juste après
            RequestContext.run<Promise<unknown>>,
            RequestContext,
            store,
            pipeline,
          )
        : RequestContext.run(store, pipeline));
    } catch (e) {
      try {
        await this.onError(e as Error, context as WebsocketContext);
      } catch (errorHandlingError) {
        // Filet : un handshake reçoit TOUJOURS un verdict (sans effet s'il
        // est déjà rendu) — sinon le client attendrait jusqu'à son délai.
        admission.refuse(500);
        this.closeFailedWebsocketTrace(context, e);
        this.releaseOrphanWsScope(scope, context);
        throw errorHandlingError;
      }
      admission.refuse(500);
      this.closeFailedWebsocketTrace(context, e);
      this.releaseOrphanWsScope(scope, context);
      throw e;
    }
  }

  /**
   * Fin du canal `nodefony.http.request` pour un handshake interrompu par une
   * exception — sans effet si un refus l'a déjà publiée (`refuseHandshake`).
   * Le statut est un fait, pas une déduction : une socket rattachée dit que
   * le `101` est parti ; sinon c'est le `500` du filet qui a été rendu.
   *
   * @param context - le contexte du handshake, `null` s'il n'a pu être construit
   * @param error - l'exception qui a interrompu le pipeline
   */
  private closeFailedWebsocketTrace(
    context: WebsocketContext | null,
    error: unknown,
  ): void {
    if (!context?.requestTrace) return;
    closeRequestTrace(context, context.connection !== null ? 101 : 500, error);
  }

  // BUG-003 — release a WebSocket request scope when the pipeline aborts
  // BEFORE context.connect() wired the close→onFinish→teardown path (404
  // route, 1002 protocol, domain/auth/session errors at handshake). Without
  // this, the scope stays in container.scopes["request"] forever and pins the
  // context. No-op when teardown is wired (onFinish will clean) or already
  // finished. Handles the orphan case where the context failed to construct.
  private releaseOrphanWsScope(
    scope: Scope,
    context: WebsocketContext | null,
  ): void {
    if (!context) {
      // Context construction failed — the scope is orphaned, free it.
      this.container?.leaveScope(scope);
      return;
    }
    if (context.teardownWired || context.finished) {
      return;
    }
    context.finished = true;
    this.container?.leaveScope(scope);
    context.clean();
  }

  /**
   * Juge un handshake WebSocket AVANT son acceptation : hôte, origine,
   * `beforeResolve`, contrôleur (protocole négocié), session. N'ouvre rien —
   * l'acceptation n'a lieu qu'après le pare-feu et les gardes de l'action
   * (cf {@link handleWebsocket}).
   *
   * @param context - contexte du handshake, encore sans socket
   * @param error - erreur levée à la construction du contexte, relancée telle quelle
   * @throws la première erreur du jugement — rendue en statut HTTP par `onError`
   */
  async onConnect(
    context: WebsocketContext | null,
    error: unknown = null,
  ): Promise<void> {
    if (error) {
      // Rejet tel quel (une `Error` en pratique : levée par le constructeur du
      // contexte) — l'envelopper changerait le code et le message vus par
      // `onError`.
      // oxlint-disable-next-line typescript/only-throw-error -- rejet relancé tel quel : l'envelopper changerait ce que voit `onError`
      throw error;
    }
    if (!context) {
      throw new nodefonyError("Bad context", 500);
    }
    // DOMAIN VALID
    if (this.domainCheck) {
      this.checkValidDomain(context);
    }
    // B4 — anti-CSWSH : valide l'Origin du handshake (same-origin par défaut,
    // loopback dev toléré, allowlist `allowedOrigins`). Refus → 403 au handshake.
    this.checkWebsocketOrigin(context);
    // SECURITY HOOK — beforeResolve (P1.7) — WS
    await this.fireAsync("beforeResolve", context);
    // FRONT CONTROLLER — le WS instancie ICI (avant l'acceptation) : le
    // controller porte le protocole négocié et peut encore toucher la réponse
    // du handshake ; après l'accept, il est trop tard.
    try {
      await this.handleFrontController(context);
    } catch (e: unknown) {
      context.logRequest(e as Error);
      throw e;
    }
    // SESSIONS — même point d'activation unique que le HTTP (co-citoyenneté
    // HTTP/WS) : `startSession` décide via l'intent de route ou le cookie (L1).
    // AVANT le firewall WS (P6 J3) — y compris en zone sécurisée : le
    // SessionAuthenticator lit la session reprise au handshake.
    if (!context.sessionStarting) {
      await this.startSession(context);
    }
  }

  checkValidDomain(context: ContextType): number {
    if (context.validDomain) {
      return 200;
    }
    // RFC 9110 §15.5.20 — Host hors `trustedHosts` : le serveur n'est pas
    // autoritaire pour cette cible → 421 Misdirected Request. (401 impliquerait
    // un défi d'authentification + header `WWW-Authenticate`, hors sujet ici.)
    const error = `DOMAIN Misdirected Request : ${context.domain}`;
    throw new HttpError(error, 421);
  }

  isValidDomain(context: ContextType): boolean {
    return this.isTrustedHostname(context.domain);
  }

  /**
   * Ce nom d'hôte franchit-il la barrière `trustedHosts` ? Même liste compilée
   * que `isValidDomain`, mais interrogeable **sans contexte** — un module qui
   * doit décider si un `Host` reçu est légitime (ex. `@nodefony/frontend`, qui
   * en dérive l'origine des assets Vite) appelle CETTE méthode plutôt que de
   * recompiler les motifs de son côté : deux copies divergeraient en silence.
   *
   * Résolution par NOM (`container.get("HttpKernel")`) chez l'appelant — aucun
   * import de `@nodefony/http`, donc aucun cycle.
   *
   * @param hostname - nom d'hôte SANS port (`Context.domain`).
   * @returns `true` si un motif de `trustedHosts` (ou le domaine canonique)
   *   couvre ce nom.
   */
  isTrustedHostname(hostname: string): boolean {
    return isDomainAllowed(this.regAlias, hostname);
  }

  /**
   * Refus d'un upgrade WebSocket AVANT le `101`, par un statut HTTP
   * (RFC 6455 §4.2.2) — appelé par le répartiteur d'upgrade, après le proxy
   * inverse et avant le serveur `ws`.
   *
   * Pourquoi avant : accepter puis fermer fait croire au client que le serveur
   * a répondu. Le client Vite sonde « le serveur est-il revenu ? » en ouvrant
   * une socket ; une ouverture suivie d'une fermeture `4004` lui faisait
   * recharger la page avant que Vite soit prêt — page blanche.
   *
   * Ne juge que l'existence d'une route WebSocket pour le chemin
   * ({@link IRequestRouter.servesWebsocket}) : hôte, origine, sous-protocole,
   * quotas et pare-feu restent jugés après l'ouverture, comme avant. Un refus
   * compte au limiteur de débit comme une requête HTTP refusée — sans quoi un
   * flot d'upgrades vers des chemins inexistants y échapperait.
   *
   * @param req - requête d'upgrade
   * @returns le statut du refus — `404` chemin sans route WebSocket, `400` URL
   *   inanalysable, `429` débit dépassé, `503` routeur pas encore posé (boot) —
   *   ou `null` si l'upgrade est admis
   */
  websocketUpgradeRefusal(req: IncomingMessage): 400 | 404 | 429 | 503 | null {
    const router = this.router;
    if (router === null || router === undefined) return 503;
    let pathname: string;
    try {
      pathname = parseWebsocketUrl("ws", req.headers.host, req.url).pathname;
    } catch {
      return this.#rateLimitedRefusal(req) ?? 400;
    }
    if (router.servesWebsocket(pathname)) return null;
    return this.#rateLimitedRefusal(req) ?? 404;
  }

  /** Compte un upgrade refusé au limiteur de débit : `429` s'il le dépasse. */
  #rateLimitedRefusal(req: IncomingMessage): 429 | null {
    if (this.rateLimiter === null) return null;
    const ip = this.#clientIp(req);
    return ip !== null && this.rateLimiter.hit(ip).limited ? 429 : null;
  }

  /**
   * Bornes par IP d'un upgrade WebSocket : débit de handshakes (le MÊME
   * compteur que les requêtes HTTP — un upgrade EST un GET) puis connexions
   * simultanées (`wsMaxConnectionsPerIp`). Seule implémentation, appelée par
   * le serveur WebSocket de Nodefony ET par le proxy inverse pour un upgrade
   * qu'il relaie : un tunnel relayé n'échappe pas aux quotas d'une connexion
   * servie.
   *
   * L'IP est résolue comme en HTTP (RFC 7239 + `trustProxy`), et seulement si
   * un limiteur est armé — 0 coût quand tout est désactivé (défaut). Aucun log
   * par refus : sous un flood, il serait lui-même un amplificateur.
   *
   * @param req - requête d'upgrade
   * @param connection - ce dont la fermeture libère la place comptée (le `ws`
   *   accepté, ou le socket du client pour un tunnel relayé)
   * @returns `null` si l'upgrade est admis — sa place est alors rendue à la
   *   fermeture de `connection` —, sinon la raison du refus
   */
  websocketQuotaRefusal(
    req: IncomingMessage,
    connection: { once(event: "close", listener: () => void): unknown },
  ): "rate limit" | "too many connections" | null {
    if (this.rateLimiter === null && this.#wsConnCounter === null) return null;
    const ip = this.#clientIp(req);
    // ip null = aucun socket réel fiable → on ne compte pas (ne JAMAIS agréger
    // tout le trafic sous une même clé null, qui deviendrait un point de DoS).
    if (ip === null) return null;
    if (this.rateLimiter?.hit(ip).limited) return "rate limit";
    return this.#acquireSlot(ip, connection) ? null : "too many connections";
  }

  /**
   * Prend une place de connexion LONGUE pour l'IP de la requête — le plafond
   * `wsMaxConnectionsPerIp`, partagé par les sockets WebSocket ET les flux SSE :
   * un seul budget par IP, sinon N sockets plus N flux doubleraient le plafond.
   * Le débit n'est pas recompté ici : la requête qui ouvre un flux l'a déjà été
   * à l'entrée du pipeline.
   *
   * @param req - la requête qui ouvre le flux (en-têtes + socket du pair)
   * @param connection - ce dont la fermeture rend la place (la réponse)
   * @returns `true` si la place est prise — ou si aucun plafond n'est armé
   */
  acquireConnectionSlot(
    req: IConnectionRequest,
    connection: { once(event: "close", listener: () => void): unknown },
  ): boolean {
    if (this.#wsConnCounter === null) return true;
    const ip = this.#clientIp(req);
    return ip === null || this.#acquireSlot(ip, connection);
  }

  /** IP cliente, résolue comme en HTTP (RFC 7239 + `trustProxy`). */
  #clientIp(req: IConnectionRequest): string | null {
    return resolveForwarded(
      req.headers,
      req.socket.remoteAddress,
      this.getTrustProxyChecker(),
    ).clientIp;
  }

  /**
   * Compte une connexion de `ip` ; sa place est rendue à la fermeture de
   * `connection`. Le compteur est capturé : la connexion décrémente TOUJOURS
   * l'instance qui l'a comptée, même après reconfiguration — et `once("close")`
   * part à toute fermeture (`terminate` du battement, rejet du pare-feu…).
   */
  #acquireSlot(
    ip: string,
    connection: { once(event: "close", listener: () => void): unknown },
  ): boolean {
    const counter = this.#wsConnCounter;
    if (counter === null) return true;
    if (!counter.tryAcquire(ip)) return false;
    connection.once("close", () => counter.release(ip));
    return true;
  }

  /**
   * Inscrit un flux (événements ou octets) à identité révocable : il sera fermé dans la fenêtre de
   * re-validation qui suit la mort de son identité (déconnexion, session
   * révoquée, jeton expiré ou annulé) — le même registre et la même règle que
   * les sockets WebSocket.
   *
   * @internal — appelé par le cycle de vie du flux (`StreamLifecycle`).
   */
  watchStream(stream: IWatchedStream): void {
    (this.#streams ??= new RevocationWatch<IWatchedStream>({
      isValid: (entry) => entry.revalidate(),
      // Au format du protocole quand un adaptateur RPC tient les écritures.
      revoke: (entry) => void entry.revoke(),
      // Droits changés : la même fermeture — `EventSource` se reconnecte seul,
      // avec l'identité à jour.
      identityOf: (entry) => entry.identifier ?? undefined,
    })).register(stream);
  }

  /** Retire un flux du registre de révocation (à sa fermeture). @internal */
  unwatchStream(stream: IWatchedStream): void {
    this.#streams?.unregister(stream);
  }

  /**
   * Inscrit au balayage de blocage un flux dont un tiers tient les écritures :
   * un client qui ne lit plus y est coupé (`StreamLifecycle.sweepStall`).
   *
   * @internal — appelé par le cycle de vie du flux (`StreamLifecycle`).
   */
  sweepStall(stream: StreamLifecycle): void {
    (this.#stallSweep ??= new StallSweep()).add(stream);
  }

  /** Retire un flux du balayage de blocage (à sa fermeture). @internal */
  unsweepStall(stream: StreamLifecycle): void {
    this.#stallSweep?.delete(stream);
  }

  /**
   * Inscrit un flux sans fin à lui (SSE, flux RPC, octets vivants) au registre
   * de l'arrêt : il sera terminé AVANT le drain ({@link shutdownStreams}).
   * Ouvert pendant l'arrêt, il l'est au tour suivant — une fois son appel RPC
   * relié, qui ne l'est qu'après l'ouverture.
   *
   * @internal — appelé par le cycle de vie du flux (`StreamLifecycle`).
   */
  trackStream(stream: StreamLifecycle): void {
    (this.#openStreams ??= new ShutdownRegistry()).add(stream);
  }

  /**
   * Termine les flux longs d'UNE session HTTP/2, à la fin du délai de grâce de
   * son âge maximal (`http2.maxConnectionAgeGrace`, gRPC A9) — même fin qu'à
   * l'arrêt du serveur (ADR-0026 D8), pour une seule connexion.
   *
   * @param session - la session HTTP/2 qui ferme.
   * @returns le nombre de flux terminés.
   *
   * @internal — appelé par la gestion des connexions HTTP/2 des serveurs.
   */
  endSessionStreams(session: object): number {
    return this.#openStreams?.endSession(session) ?? 0;
  }

  /** Retire un flux du registre de l'arrêt (à sa fermeture). @internal */
  untrackStream(stream: StreamLifecycle): void {
    this.#openStreams?.delete(stream);
  }

  /**
   * Inscrit une étape de l'arrêt du trafic, appelée par {@link drainTraffic}.
   *
   * Un serveur s'inscrit à sa création au lieu d'écouter le noyau : l'ordre
   * (congé des connexions longues AVANT le drain, ADR-0026 D8) vit alors dans
   * une seule fonction, plus dans des moments d'inscription.
   *
   * @param step - `dismiss` : congédier les connexions longues (WebSocket
   *   1001) ; `drain` : cesser d'accepter et laisser finir les requêtes.
   * @param action - l'étape ; une promesse rendue est attendue.
   *
   * @internal
   */
  addShutdownStep(step: "dismiss" | "drain", action: () => unknown): void {
    this.#shutdownSteps ??= { dismiss: [], drain: [] };
    this.#shutdownSteps[step].push(action);
  }

  /**
   * L'arrêt du trafic (ADR-0027 D2), écouteur unique d'`onDrain` :
   *
   * 1. si le pod a été annoncé disponible, attendre `health.shutdownDelay` —
   *    la sonde répond déjà 503 (`kernel.isTerminating`), la répartition
   *    retire le pod ;
   * 2. congédier ensemble les connexions longues : WebSocket (1001) et flux
   *    longs (fin au format de leur protocole, {@link shutdownStreams}) ;
   * 3. drainer ensemble les serveurs HTTP, HTTPS et h2c (ports distincts).
   *
   * Une étape qui échoue est journalisée sans arrêter les autres.
   *
   * @internal
   */
  async drainTraffic(): Promise<void> {
    if (this.kernel?.postReady === true && this.#healthShutdownDelay > 0) {
      await new Promise((r) => setTimeout(r, this.#healthShutdownDelay));
    }
    const steps = this.#shutdownSteps;
    await this.#runShutdownSteps([
      ...(steps?.dismiss ?? []),
      () => this.shutdownStreams(),
    ]);
    if (steps !== null) await this.#runShutdownSteps(steps.drain);
  }

  /** Lance des étapes d'arrêt ensemble, attend la dernière, journalise les échecs. */
  async #runShutdownSteps(actions: Array<() => unknown>): Promise<void> {
    const settled = await Promise.allSettled(
      actions.map(async (action) => action()),
    );
    for (const outcome of settled) {
      if (outcome.status === "rejected") {
        this.log(outcome.reason, "ERROR", "TERMINATE");
      }
    }
  }

  /**
   * L'arrêt du serveur : termine chaque flux long ouvert, puis attend leur
   * fermeture, au plus `waitMs` (ADR-0026 D8).
   *
   * Un appel RPC se termine au format de son protocole (gRPC : 14
   * `UNAVAILABLE`, le client le rejoue ailleurs), un flux SSE ou d'octets
   * vivant par une fin simple (`EventSource` se reconnecte). Un gestionnaire
   * qui n'entend rien laisse l'attente aller à son terme : sa connexion tombe
   * ensuite au drain, à `shutdownTimeout`.
   *
   * Appelé par {@link drainTraffic}, avec les fermetures 1001, avant le
   * drain : le client lit la fin du flux AVANT le GOAWAY définitif. Un appel unaire en vol n'est pas touché — il finit
   * pendant le drain.
   *
   * @param waitMs - attente maximale des fermetures.
   * @returns la promesse de l'attente, ou rien quand aucun flux n'est ouvert.
   *
   * @internal
   */
  shutdownStreams(
    waitMs: number = SHUTDOWN_STREAMS_WAIT_MS,
  ): Promise<void> | undefined {
    // Créé même vide : il retient l'arrêt pour les flux qui s'ouvriraient encore.
    const registry = (this.#openStreams ??= new ShutdownRegistry());
    const count = registry.size;
    const left = registry.shutdown(waitMs);
    if (count === 0) return undefined;
    if (typeof left === "number") {
      this.#logStreamsShutdown(count, left, waitMs);
      return undefined;
    }
    return left.then((still) => this.#logStreamsShutdown(count, still, waitMs));
  }

  /** Une ligne pour l'arrêt des flux longs ; un avertissement s'il en reste. */
  #logStreamsShutdown(count: number, still: number, waitMs: number): void {
    if (still === 0) {
      this.log(`Arrêt : ${count} flux long(s) terminé(s)`, "INFO");
      return;
    }
    this.log(
      `Arrêt : ${still} flux long(s) sur ${count} toujours ouvert(s) après ` +
        `${waitMs} ms — gestionnaire qui n'écoute pas son signal ; coupé(s) ` +
        "par le drain à shutdownTimeout",
      "WARNING",
    );
  }

  /**
   * Re-valide tous les flux en cours et ferme ceux dont l'identité est morte.
   * Publique pour qu'un banc la déclenche sans attendre le tick.
   */
  revalidateStreams(): Promise<void> {
    return this.#streams?.revalidate() ?? Promise.resolve();
  }
}

export default HttpKernel;
