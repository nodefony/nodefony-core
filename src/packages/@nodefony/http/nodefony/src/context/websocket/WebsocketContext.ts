import Context from "../Context.js";
import url from "node:url";
import { AsyncResource } from "node:async_hooks";
import { logColor } from "nodefony";
import { ServerType, SchemeType } from "../../../service/http-kernel.js";
import { Severity, Msgid, Message, nodefonyError, Scope } from "nodefony";
import type { IFrameCodec } from "nodefony";
import {
  Nodefony,
  RequestContext,
  frameRequestId,
  isPromise,
  IDENTITY_DEAD_CLOSE_CODE,
  NOT_FOUND_CLOSE_CODE,
  ORIGIN_REFUSED_CLOSE_CODE,
} from "nodefony";
import Ws, { WebSocketServer } from "ws";
import type { IncomingMessage } from "node:http";
import WebsocketResponse from "./Response.js";
import type { IUpgradeAdmission } from "../../servers/upgradeDispatch.js";
import { toWsCloseReason } from "./wsCloseReason.js";
import { broadcastKeyOf, joinBroadcastGroup } from "./wsBroadcastGroups.js";
import type { BroadcastGroup } from "./wsBroadcastGroups.js";
import { URL } from "node:url";
import { HTTPMethod } from "../Context.js";
import type { IResolvedRoute } from "../../../interfaces/IRouting";
import HttpError from "../../errors/httpError.js";
import { sanitizeRequestId } from "../requestId.js";
import { FrameProfile } from "../../profiler/FrameProfile.js";
import type { ProfiledArea } from "../../profiler/FrameProfile.js";
import type { Profiler } from "../../profiler/Profiler.js";
import type {
  PhaseName,
  IWebsocketContext,
} from "../../../interfaces/IContext.js";
import { ProxyType } from "../http/HttpContext.js";
import { formatWsLogContent, WS_LOG_CONTENT_CAP } from "./wsLogContent.js";
import {
  admitFrame,
  readFrameRateBound,
  readFrameRateCloseAfter,
  type IFrameRateWindow,
} from "./wsFrameRate.js";
import { closeRequestTrace } from "../requestTrace.js";
import { thrownMessage } from "../../errors/thrownMessage.js";
import {
  resolveForwarded,
  hasForwardingHeaders,
  type ResolvedProxy,
} from "../forwarded";

export interface IWsRequestExtension {
  url: URL;
  query: Record<string, string>;
  path: string;
}

export type WsIncomingMessage = IncomingMessage & IWsRequestExtension;

import type {
  IWebsocketContext as IWebsocketContextInterface,
  IWebsocketConnectionState,
} from "../../../interfaces/IContext";
import type { IRouteResolver } from "../../../interfaces/IRouting";
import { parseWebsocketUrl } from "./websocketUrl";

/**
 * Appelle l'action résolue et rend TOUJOURS une promesse.
 *
 * `callController` rend une valeur ou une promesse, et peut lever de façon
 * synchrone (#505). Démarré dans l'exécuteur d'une promesse, l'appel transforme
 * une exception synchrone en REJET, que le handshake traite par son `catch` de
 * fermeture RFC 6455. Le message n'en a pas besoin : {@link
 * WebsocketContext.handleMessage} rattrape les deux formes dans son propre
 * `try`, sans cette promesse de plus par trame.
 *
 * @param resolver - le résolveur de la connexion.
 * @param data - les arguments de l'action (message reçu).
 * @returns la promesse du rendu, rompue par toute erreur de l'action.
 */
function callAsPromise(
  resolver: IRouteResolver,
  data?: unknown[],
): Promise<unknown> {
  return new Promise<unknown>((resolve) => {
    resolve(resolver.callController(data));
  });
}

/**
 * Coerce un code (applicatif / HTTP / WS) en code de fermeture WebSocket VALIDE
 * et conforme RFC 6455 §7.4, en PRÉFÉRANT les codes standard §7.4.1 quand le
 * sens existe :
 *  - code déjà valide émissible (1000-1003, 1007-1011, 3000-4999) → conservé ;
 *  - HTTP 5xx / interne / code absent → **1011** (Internal Error) ;
 *  - HTTP 401 / 403 / 421 → **1008** (Policy Violation) ;
 *  - autre `< 1000` (ex. 404, sans équivalent RFC) → **4004**, plage privée
 *    4000-4999 (§7.4.2, « undefined by this protocol » → convention applicative).
 *
 * Évite d'émettre un code de la plage 0-999 (« not used », rejeté par `ws`) ou
 * un code réservé non émissible (1004/1005/1006/1015).
 *
 * @param code - code source (number, undefined…).
 * @returns un code de fermeture WS valide.
 */
export function toWsCloseCode(code: number | undefined | null): number {
  if (typeof code !== "number" || !Number.isInteger(code)) return 1011;
  // Codes valides émissibles tels quels : 1000, 1001-1003, 1007-1011 (RFC
  // standard), 3000-4999 (framework/privé). Exclut 1004/1005/1006/1015 et 1012+
  // (réservés non émissibles) + tout hors plage.
  if (
    code === 1000 ||
    (code >= 1001 && code <= 1003) ||
    (code >= 1007 && code <= 1011) ||
    (code >= 3000 && code <= 4999)
  ) {
    return code;
  }
  if (code >= 500 && code < 600) return 1011; // HTTP 5xx → internal error (§7.4.1)
  // auth/forbidden/host non autoritaire (421 trustedHosts) → policy violation
  if (code === 401 || code === 403 || code === 421) return 1008;
  if (code >= 400 && code < 500) return NOT_FOUND_CLOSE_CODE; // autre 4xx (404…) → privé app unique
  return 1011; // inconnu / hors plage / invalide → internal error
}

/**
 * Statut HTTP d'un handshake REFUSÉ avant le `101` (RFC 6455 §4.2.2) — la
 * réciproque de {@link toWsCloseCode} : une erreur levée pendant la décision
 * porte un code HTTP (pare-feu, garde) ou, par héritage, un code de fermeture
 * WS (origine `1008`, protocole `1002`, introuvable `4004`) ; le client qui
 * lit le statut doit y reconnaître le même sens.
 *
 * @param code - code porté par l'erreur
 * @returns un statut HTTP 4xx/5xx
 */
export function toHandshakeStatus(code: number | undefined | null): number {
  if (typeof code !== "number" || !Number.isInteger(code)) return 500;
  if (code >= 400 && code <= 599) return code;
  switch (code) {
    case 1002: // protocol error
    case 1003: // unsupported data
    case 1007: // invalid payload
      return 400;
    case 1008: // policy violation (origine, autorisation)
    case ORIGIN_REFUSED_CLOSE_CODE:
      return 403;
    case IDENTITY_DEAD_CLOSE_CODE: // session révoquée
      return 401;
    case 1009: // message too big
      return 413;
    case 1013: // try again later
      return 503;
    case NOT_FOUND_CLOSE_CODE:
      return 404;
    default:
      return 500;
  }
}

/**
 * Statut HTTP que reçoit le client d'un handshake refusé — ou `null` si la
 * connexion était déjà acceptée.
 *
 * La ligne de journal d'un refus s'écrit AVANT `refuseHandshake` : sans ce
 * calcul, elle affichait le code de fermeture par défaut (`1000`) en ERROR,
 * pour un `400` que le client reçoit. Même conversion que le refus
 * ({@link toHandshakeStatus}), donc même chiffre. Chemin d'ERREUR seulement :
 * 1 comparaison et 1 `typeof`, aucune allocation.
 *
 * @param context - le contexte WS de la ligne
 * @param error - l'erreur qui a interrompu le handshake
 * @returns le statut HTTP du refus, ou `null` après l'acceptation
 */
export function handshakeRefusalStatus(
  context: IWebsocketContext,
  error: Error,
): number | null {
  if (context.webSocketState !== "handshake") return null;
  const code = (error as { code?: unknown }).code;
  return toHandshakeStatus(typeof code === "number" ? code : undefined);
}

/**
 * Drapeau « logger le CONTENU des messages WS » — résolu **une seule fois** au
 * premier message (kernel présent). `true` hors production : le Suivi de requête
 * (Studio) affiche alors les frames RECEIVE/SEND/BROADCAST. En prod → `false` →
 * le gate court-circuite AVANT toute allocation/concat (0 surcoût hot path).
 */
let wsContentLogging: boolean | null = null;

// Fusion de déclarations : la classe reçoit, typés, les champs que les modules
// déclarent sur `IWebsocketConnectionState` (cf son TSDoc). Tous optionnels, et
// aucun code émis — l'instance n'en porte aucun tant qu'un module ne l'a pas posé.
// oxlint-disable-next-line typescript/no-unsafe-declaration-merging -- fusion VOULUE, cf ci-dessus
interface WebsocketContext extends IWebsocketConnectionState {}
export { WebsocketContext as default };

// oxlint-disable-next-line typescript/no-unsafe-declaration-merging -- la règle vise la CLASSE (oxlint ≥ 1.96)
class WebsocketContext extends Context implements IWebsocketContextInterface {
  override request: WsIncomingMessage | null;
  override response: WebsocketResponse | null = null;
  acceptedProtocol?: string | undefined;
  /**
   * Codec des trames BINAIRES de cette connexion, posé par la couche qui l'a négocié
   * (le temps réel, ADR-0022 §2). Hors production, le traceur s'en sert pour
   * afficher une trame binaire décodée plutôt que sa seule taille ; jamais lu en
   * production. `null` = octets bruts, résumés à leur taille.
   */
  frameCodec: IFrameCodec | null = null;
  port: number | string;
  rejected: boolean = false;
  // BUG-003 — set once connect() has wired the close→onFinish→teardown path.
  // While false, an error aborts the request before any listener can release
  // the DI scope, so HttpKernel must clean up explicitly.
  teardownWired: boolean = false;
  /**
   * Le groupe de diffusion de la connexion — sa route —, posé à l'ouverture et
   * rendu `null` à la fermeture : `broadcast()` n'atteint que ce groupe (#1199).
   */
  broadcastGroup: BroadcastGroup | null = null;
  connection: Ws | null = null;
  /**
   * Fenêtre de la borne de débit entrante — `null` tant que la borne est
   * désactivée ou qu'aucune trame n'est arrivée (créée au premier usage).
   */
  frameRate: IFrameRateWindow | null = null;
  /**
   * Le verdict du handshake encore à rendre : posé par le noyau tant que le
   * pipeline décide (pare-feu, garde de l'action), `null` dès que la socket
   * est acceptée ou refusée. Tant qu'il est là, AUCUN `101` n'est parti.
   */
  admission: IUpgradeAdmission | null = null;
  origin: string;
  proxy: ProxyType | null = null;
  // Résolution canonique forwarded (RFC 7239 prioritaire, repli X-Forwarded-*).
  // `null` = connexion directe / proxy non fiable (0 allocation hot path).
  forwarded: ResolvedProxy | null = null;
  wsUrl: URL | null = null;
  query: Record<string, string> = {};
  wsPath: string = "";
  // Numéro de la prochaine invocation du pont sur CETTE connexion — donne au
  // profil de chaque frame un identifiant stable et ordonné. Un compteur (8
  // octets) par socket, jamais lu en production.
  #frameSeq = 0;

  constructor(
    scope: Scope,
    req: IncomingMessage,
    ws: Ws | null,
    serverType: ServerType,
  ) {
    super(scope, serverType);
    this.webSocketState = "handshake";
    this.request = req as WsIncomingMessage;
    this.connection = ws;
    this.response = new WebsocketResponse(ws, this);
    this.method = this.getMethod();
    this.origin = req.headers.origin ?? "";
    // Résolution forwarded UNIFIÉE (RFC 7239 prioritaire, repli X-Forwarded-*),
    // une seule passe, gated proxy de confiance + en-tête présent → connexion
    // directe = hot path, 0 allocation. Lue ensuite par getRemoteAddress + proxy.
    const checker = this.httpKernel?.getTrustProxyChecker();
    const socketAddress = req.socket.remoteAddress;
    if (
      checker &&
      checker.isTrusted(socketAddress) &&
      hasForwardingHeaders(req.headers)
    ) {
      this.forwarded = resolveForwarded(req.headers, socketAddress, checker);
    }
    // IP cliente réelle (anti-spoof) : même résolution from-right que HTTP — on
    // dépouille la chaîne forwarded derrière les proxies de confiance.
    this.remoteAddress = this.getRemoteAddress();
    this.acceptedProtocol = req.headers["sec-websocket-protocol"];
    this.scheme = serverType === "wss" ? "wss" : "ws";

    // Zero Trust : même validation que HttpContext (réflexion + logs + ALS).
    const incomingId = sanitizeRequestId(
      req.headers["x-request-id"] as string | undefined,
    );
    if (incomingId) {
      this.requestId = incomingId;
    }
    // Parse URL from IncomingMessage
    this.wsUrl = parseWebsocketUrl(this.scheme, req.headers.host, req.url);
    this.query = Object.fromEntries(this.wsUrl.searchParams.entries());
    this.wsPath = this.wsUrl.pathname + this.wsUrl.search;
    this.url = url.format(this.wsUrl);
    this.port =
      parseInt(this.wsUrl.port, 10) || (serverType === "wss" ? 443 : 80);

    // Extend request with URL object so the router can use request.url.pathname
    // Cast needed: IncomingMessage.url is string, IWsRequestExtension.url is URL → intersection string & URL
    this.request.url = this.wsUrl as unknown as string & URL;
    this.request.query = this.query;
    this.request.path = this.wsPath;

    try {
      this.originUrl = new URL(this.origin);
    } catch {
      this.originUrl = new URL(this.url);
    }

    this.parseCookies();
    // Nom effectif selon le transport (`__Host-` sur wss) — cohérent avec l'écriture.
    this.cookieSession = this.getCookieSession(this.getSessionCookieName());
    this.domain = this.getHostName() as string;
    this.validDomain = this.isValidDomain();
    this.rejected = false;

    // Métadonnées proxy — UNIQUEMENT derrière un proxy de confiance (this.forwarded
    // n'est résolu que dans ce cas), symétrique au HTTP. proto/for/host viennent de
    // la résolution canonique (RFC 7239 prioritaire) ; champs de-facto lus bruts.
    // ⚠️ RFC 7239 §8.2 : topologie interne, JAMAIS recopiée en réponse (cf ProxyType).
    const fwd = this.forwarded;
    if (fwd) {
      this.proxy = {
        proxyServer:
          (req.headers["x-forwarded-server"] as string | undefined) ??
          "unknown",
        proxyProto: fwd.proto ?? (req.headers["x-forwarded-proto"] as string),
        proxyPort: req.headers["x-forwarded-port"] as string,
        proxyFor:
          fwd.forwardedFor ?? (req.headers["x-forwarded-for"] as string),
        proxyHost: fwd.host ?? (req.headers["x-forwarded-host"] as string),
        proxyVia: req.headers.via as string,
      };
      this.log(
        `PROXY WEBSOCKET REQUEST ${fwd.fromStandard ? "Forwarded (RFC 7239)" : "x-forwarded"} VIA : ${this.proxy.proxyVia}`,
        "DEBUG",
      );
    }
  }

  override log(
    pci: unknown,
    severity?: Severity,
    msgid?: Msgid,
    msg?: Message,
    moduleName?: string,
  ) {
    if (!msgid) msgid = "WEBSOCKET CONTEXT";
    return super.log(pci, severity, msgid, msg, moduleName);
  }

  override logRequest(
    httpError?: Error | HttpError | nodefonyError | null,
    acceptedProtocol?: string | null,
  ) {
    try {
      const logger = this.httpKernel?.getRequestLogger();
      if (!logger) return;
      const entry = logger.renderWebsocket(
        this,
        httpError ?? null,
        acceptedProtocol ?? null,
      );
      // Signée par le module de la route (cf Context.logRequest).
      const pdu = this.log(
        entry.text,
        entry.severity,
        entry.msgid,
        undefined,
        this.logModule ?? this.resolver?.route?.module?.name,
      );
      // Idem HTTP (cf Context.logRequest) : log de fin émis hors bulle ALS →
      // on attache le requestId du contexte WS (stable handshake→messages→close)
      // pour corréler la ligne récapitulative avec les logs de la connexion.
      pdu.requestId ??= this.requestId;
      return pdu;
    } catch {
      // Un échec de journalisation ne doit jamais faire tomber la connexion.
      return undefined;
    }
  }

  /**
   * Rattache la socket que le handshake vient d'ouvrir (`101` envoyé) : le
   * contexte a été construit et jugé AVANT, sans elle.
   *
   * @param ws - la socket acceptée
   */
  acceptConnection(ws: Ws): void {
    this.admission = null;
    this.connection = ws;
    this.response?.setConnection(ws);
  }

  /**
   * Refuse le handshake par un statut HTTP, avant tout `101` (RFC 6455
   * §4.2.2) — avec les en-têtes posés pendant la décision (`WWW-Authenticate`
   * du pare-feu, `Retry-After`).
   *
   * @param status - statut HTTP du refus
   * @returns `false` si le verdict était déjà rendu (rien n'est écrit)
   */
  refuseHandshake(status: number): boolean {
    const admission = this.admission;
    if (admission === null) return false;
    this.admission = null;
    this.rejected = true;
    this.webSocketState = "error";
    admission.refuse(status, this.response?.handshakeHeaders ?? null);
    // Fin du canal `nodefony.http.request` : le statut du refus est connu ICI
    // seulement. Garde en ligne, aucun appel sans abonné.
    if (this.requestTrace !== null) {
      closeRequestTrace(this, status, this.error);
    }
    return true;
  }

  async connect(): Promise<Ws> {
    if (!this.response || !this.request || !this.connection) {
      throw new Error("Nodefony Websocket Bad request/response/connection");
    }
    if (this.rejected) {
      throw new Error("Nodefony Websocket rejected");
    }
    // ws is already connected — just wire up event handlers
    this.response.setConnection(this.connection);
    // BUG-001 — `close`/`message` fire on later event-loop ticks, outside the
    // ALS bubble opened for the handshake. AsyncResource.bind captures the
    // store at bind time (in-bubble) and restores it on every callback, so
    // RequestContext.getRequestId()/getUser() stay valid across messages.
    this.connection.on("close", AsyncResource.bind(this.onClose.bind(this)));
    // OBLIGATOIRE : un 'error' sur une socket ws SANS listener = `Unhandled
    // 'error' event` → crash process (EventEmitter Node). `ws` émet 'error' PUIS
    // 'close' → onClose fait le teardown ; ici on se contente de LOGGER (pas de
    // double-close). AsyncResource.bind : l'event fire hors bulle ALS.
    this.connection.on(
      "error",
      AsyncResource.bind(this.onConnectionError.bind(this)),
    );
    // Teardown is now wired: onClose → fire("onFinish") → leaveScope + clean.
    this.teardownWired = true;
    // Inscrite APRÈS l'écouteur `close` : toute socket inscrite a de quoi se
    // désinscrire, sans écouteur de plus.
    if (this.server instanceof WebSocketServer) {
      this.broadcastGroup = joinBroadcastGroup(
        this.server,
        broadcastKeyOf(this.resolver?.route, this.request.url),
        this.connection,
      );
    }
    // `ws` lit le flux dès l'acceptation : une trame que le client envoie
    // aussitôt l'ouverture serait émise PENDANT les écouteurs `onConnect`, avant
    // l'écouteur `message` posé ci-dessous — perdue sans un mot (#1041). En
    // pause jusque-là : rien n'est perdu, l'ordre est gardé, aucune allocation.
    const connection = this.connection;
    connection.pause();
    try {
      await this.fireAsync("onConnect", this, connection);
      this.requestEnded = true;
      // `ws` n'attend pas la promesse rendue : `handleMessage` ne rejette
      // donc JAMAIS — elle traite ses erreurs elle-même (#1153).
      connection.on(
        "message",
        // oxlint-disable-next-line typescript/no-misused-promises -- `handleMessage` ne rejette jamais : ses erreurs sont traitées et journalisées
        AsyncResource.bind(this.handleMessage.bind(this)),
      );
    } finally {
      // Aussi sur un échec d'`onConnect` : une socket restée en pause ne lirait
      // plus la trame de fermeture du client, et attendrait le délai de `ws`.
      connection.resume();
    }
    this.logRequest(null, this.acceptedProtocol ?? null);
    // Handshake accepté : fin du canal `nodefony.http.request`, au même point
    // que la ligne d'accès — donc sur la même durée.
    if (this.requestTrace !== null) {
      closeRequestTrace(this, 101, null);
    }
    this.webSocketState = "connected";
    return this.connection;
  }

  async handle(data?: unknown[]): Promise<this> {
    if (this.rejected) {
      this.webSocketState = "error";
      throw new Error("Nodefony Websocket rejected");
    }
    if (!this.resolver) {
      this.resolver = this.router?.resolve(this) ?? null;
    } else {
      try {
        this.resolver.match(this.resolver.route as IResolvedRoute, this);
      } catch (e) {
        if (!this.isRejected()) {
          this.reject(
            (e as HttpError).code ?? undefined,
            (e as HttpError).message,
          );
        }
        throw e;
      }
    }
    // Pas de copie des paramètres de requête dans le scope DI : les décorateurs lisent
    // `request.query` directement (cf HttpContext) — scope DI jamais lu.
    await this.fireAsync("onRequest", this, this.resolver);
    await this.kernel?.fireAsync("onRequest", this, this.resolver);
    if (this.resolver?.resolve) {
      this.setMetaData({
        nodefony: {
          websocket: {
            state: this.webSocketState,
            protocol: this.acceptedProtocol,
          },
        },
      });
      // Toujours une promesse (cf `callAsPromise`) : une exception synchrone de
      // l'action passe par le MÊME `catch` qui ferme la socket avec son code
      // (RFC 6455) — sans quoi elle remonterait sans fermeture ni rejet.
      await callAsPromise(this.resolver, data)
        .then(async () => {
          await this.saveSession().then((session) => {
            if (session) {
              this.log(`SAVE SESSION ID : ${session.id}`, "DEBUG");
            }
          });
          return this;
        })
        .catch((error: unknown) => {
          if (!this.rejected) {
            if (this.requestEnded) {
              // close() coerce le code via `toWsCloseCode` (RFC 6455 §7.4) :
              // 5xx/absent → 1011, 401/403 → 1008, 404/autre → 4004.
              // Ferme PUIS relance l'erreur d'origine : l'ancien
              // `throw this.close(…)` relançait la valeur de retour de
              // `close()` (`undefined`), et l'erreur était perdue.
              this.close(
                (error as HttpError).code,
                (error as HttpError).message,
              );
              throw error;
            }
            this.reject(
              (error as HttpError).code ?? undefined,
              (error as HttpError).message,
            );
            this.rejected = true;
            this.webSocketState = "error";
            throw error;
          }
        });
    } else if (!this.isRejected()) {
      this.reject(NOT_FOUND_CLOSE_CODE, "Not Found");
      this.rejected = true;
      this.webSocketState = "error";
    }
    return this;
  }

  async render(chunk: unknown, encoding?: BufferEncoding) {
    let data = chunk;
    if (this.isJson) {
      data = JSON.stringify(chunk);
    }
    return this.send(data as string | Buffer, encoding);
  }

  async send(data?: string | Buffer | null, encoding?: BufferEncoding) {
    if (this.response) {
      const payload = data ?? WebsocketContext.takeRenderedBody(this.response);
      // Pont `api.request` : une invocation qui REND (`renderJson`/`renderView`)
      // ne doit pas écrire une frame NUE hors protocole JSON-RPC — le payload
      // est capturé dans le sink ALS per-invocation et servi en `result` RPC
      // (cf RealtimeController.invokeApiRequest). Hors pont : 1 lecture ALS par
      // frame sortante (~30 ns), négligeable devant les 2 `fire()` ci-dessous.
      const sink = RequestContext.get()?.renderSink;
      if (sink) {
        sink.body = payload as string | Buffer;
        return this.response;
      }
      this.logMessageContent("SEND", payload);
      this.fire("onMessage", payload, this, "SEND");
      this.fire("onSend", payload, this);
      return this.response.send(payload, encoding);
    }
    throw new Error("No response found");
  }

  /**
   * Rend le corps rendu (`setBody`) en le RETIRANT de la réponse : une trame
   * envoyée n'a plus à vivre aussi longtemps que la connexion.
   *
   * @param response - la réponse de ce contexte
   * @returns le corps rendu, ou `null` s'il n'y en a pas
   */
  private static takeRenderedBody(response: WebsocketResponse): Buffer | null {
    const body = response.body;
    response.body = null;
    return body;
  }

  broadcast(data?: string | Buffer | null, encoding?: BufferEncoding) {
    if (this.response) {
      const payload = data ?? WebsocketContext.takeRenderedBody(this.response);
      if (payload) {
        this.logMessageContent("BROADCAST", payload);
        this.fire("onMessage", payload, this, "BROADCAST");
        this.fire("onBroadcast", payload, this);
        this.response.broadcast(payload, encoding);
        return;
      }
    }
    return null;
  }

  /**
   * Le contenu des messages est-il journalisé ? Hors production seulement —
   * décidé une fois pour le processus (P8 : runtime ∈ {development, production},
   * `resolveRuntimeEnv`).
   */
  private tracesMessageContent(): boolean {
    wsContentLogging ??= this.kernel?.environment !== "production";
    return wsContentLogging;
  }

  /**
   * Traceur des trames SORTANTES écrites hors de {@link send} — le temps réel
   * écrit droit sur la socket. À demander UNE fois par connexion : `null` en
   * production, donc l'appelant choisit son chemin d'écriture à l'ouverture et
   * ne paie rien par trame.
   *
   * @returns une fonction qui journalise une trame comme `send` (`WS SEND`),
   *   ou `null` quand le contenu des messages n'est pas journalisé.
   */
  outboundTracer(): ((data: unknown) => void) | null {
    if (!this.tracesMessageContent()) return null;
    return (data) => this.logMessageContent("SEND", data);
  }

  /**
   * Logge le CONTENU d'un message WS (corrélé `requestId` via l'override `log`),
   * gaté hors prod et borné — le Suivi de requête (Studio) le surface alors par
   * direction. Hot path : le gate booléen court-circuite en prod AVANT toute
   * construction de chaîne (0 allocation / 0 concat).
   *
   * @param dir - sens du message du point de vue serveur.
   * @param data - charge utile (string, Buffer binaire, objet, ou null).
   */
  private logMessageContent(
    dir: "RECEIVE" | "SEND" | "BROADCAST",
    data: unknown,
  ): void {
    if (!this.tracesMessageContent()) return;
    this.log(
      formatWsLogContent(data, WS_LOG_CONTENT_CAP, this.frameCodec),
      "DEBUG",
      `WS ${dir}`,
    );
  }

  /**
   * Ouvre le profil d'**une invocation** du pont RPC (une frame `api.request`).
   *
   * Le contexte WS vit pour la CONNEXION : ses `phases` sont cumulatives et son
   * `requestId` est unique pour toute la socket. Une frame reçoit donc son
   * propre profil, identifié `<requestId de la connexion>.<n° de frame>` — le
   * `id` JSON-RPC ne peut pas servir de clé : il est choisi par le client.
   *
   * @param method - méthode LOGIQUE de l'invocation (`GET`, `POST`…).
   * @param framePath - chemin invoqué par la frame (jamais l'URL de la
   *          connexion) — nommé ainsi parce que `url` masquerait le module
   *          `node:url`, importé ici et utilisé par `connect()`.
   * @returns le profil, ou `null` si profiler ET timing sont éteints (prod) —
   *          zéro allocation dans ce cas.
   */
  beginFrame(method: string, framePath: string): FrameProfile | null {
    // Une frame se profile par SON chemin : la socket d'une application peut
    // appeler l'outillage, et inversement (`HttpKernel.shouldProfile`).
    const profiled =
      this.profiling && this.httpKernel?.shouldProfile(framePath) === true;
    if (!profiled && !this.timingEnabled) return null;
    this.#frameSeq += 1;
    return new FrameProfile({
      requestId: frameRequestId(this.requestId, this.#frameSeq),
      type: this.type,
      scheme: this.scheme,
      method,
      url: framePath,
      remoteAddress: this.remoteAddress ?? null,
      traceparent: this.traceparent,
      // Zone + décision du handshake : c'est de là que la frame tient son
      // identité (re-validée à chaque invocation par `token.isValid()`).
      security: (this as { security?: ProfiledArea | null }).security ?? null,
      securityTrace: this.securityTrace,
      timing: this.timingEnabled,
      queries: profiled,
    });
  }

  /**
   * Enregistre le profil d'une invocation terminée dans le ring buffer du
   * Profiler (no-op hors dev, ou si aucun profil n'a été ouvert).
   */
  collectFrame(frame: FrameProfile | null): void {
    // La décision a été prise à l'ouverture (`beginFrame`) : la relire ici
    // pourrait seulement la contredire.
    if (frame === null || !frame.profiled) return;
    this.get<Profiler>("profiler")?.collect(frame);
  }

  /**
   * Les phases émises pendant une invocation du pont (`initialize` par le
   * Resolver, `render` par le Controller…) vont dans le profil de **la frame**,
   * pas du contexte : sans cette redirection, `Context.phases` accumulerait deux
   * entrées par message pour toute la vie de la socket (timeline cumulative
   * ET croissance sans borne). Hors invocation (handshake), comportement de base.
   */
  override phaseStart(name: PhaseName): void {
    if (!this.timingEnabled) return;
    const frame = RequestContext.get()?.invocation as FrameProfile | undefined;
    if (frame) {
      frame.phaseStart(name);
      return;
    }
    super.phaseStart(name);
  }

  override phaseEnd(name: PhaseName): void {
    if (!this.timingEnabled) return;
    const frame = RequestContext.get()?.invocation as FrameProfile | undefined;
    if (frame) {
      frame.phaseEnd(name);
      return;
    }
    super.phaseEnd(name);
  }

  /**
   * Applique la borne de débit entrante à une trame : `true` = l'admettre.
   *
   * Écartée → comptée (`frameRateRejectedTotal`) ; solde de refus atteint →
   * connexion fermée en `1008` (RFC 6455 §7.4.1, violation de politique).
   *
   * @param bound - trames admises par seconde (`> 0`)
   * @returns `true` si la trame poursuit son chemin
   */
  private admitInboundFrame(bound: number): boolean {
    const now = Date.now();
    this.frameRate ??= { start: now, count: 0, balance: 0 };
    const verdict = admitFrame(
      this.frameRate,
      now,
      bound,
      readFrameRateCloseAfter(this.server),
    );
    if (verdict === "send") return true;
    if (verdict === "close") this.connection?.close(1008, "frame rate");
    return false;
  }

  async handleMessage(
    data: Buffer | string,
    isBinary: boolean,
  ): Promise<unknown> {
    // Borne de débit entrante, AVANT tout décodage (`toString`, journal,
    // routage, codec) : une trame écartée ne coûte qu'un compte.
    const bound = readFrameRateBound(this.server);
    if (bound > 0 && !this.admitInboundFrame(bound)) return undefined;
    this.webSocketState = "message";
    const message = isBinary ? data : data.toString();
    this.logMessageContent("RECEIVE", message);
    // La trame reçue n'est PAS rangée dans `response.body` : ce champ porte le
    // rendu SORTANT (`setBody` → `send()`). L'y ranger la retenait jusqu'à la
    // trame suivante — indéfiniment sur une connexion qui se tait, avec le
    // tampon de lecture dont elle est une vue (64 Ko mesurés par connexion).
    let resolver: IRouteResolver | null;
    try {
      if (!this.resolver) {
        this.resolver = this.router?.resolve(this) ?? null;
      } else {
        this.resolver.match(this.resolver.route as IResolvedRoute, this);
      }
      await this.fireAsync("onMessage", message, this, "RECEIVE");
      resolver = this.resolver;
      if (!resolver?.resolve) {
        if (!this.rejected) {
          this.reject(NOT_FOUND_CLOSE_CODE, "Not Found");
          this.rejected = true;
        }
        return undefined;
      }
      this.setMetaData({
        nodefony: {
          websocket: {
            state: this.webSocketState,
            protocol: this.acceptedProtocol,
          },
        },
      });
    } catch (e) {
      // 1011 "Internal Error" = code RFC 6455 §7.4.1 dédié (serveur, condition
      // inattendue) — préféré à un code privé 4xxx pour un échec interne.
      this.reject(1011, "Internal Error");
      this.reportMessageError(e, "ROUTING");
      return undefined;
    }
    // Erreur de l'ACTION : journalisée, la socket reste OUVERTE (voulu) — un
    // message refusé n'est pas une connexion perdue. Un seul `try` attrape la
    // levée synchrone ET le rejet ; `await` seulement sur une promesse, pour
    // qu'une action synchrone ne paie aucune microtâche.
    try {
      const result = resolver.callController([message]);
      return isPromise(result) ? await result : result;
    } catch (e) {
      this.reportMessageError(e, "ACTION");
      return undefined;
    }
  }

  /**
   * Journalise l'erreur d'un message reçu — routage, `onMessage` ou action —
   * avec la route et le `requestId` (#1153).
   *
   * C'est le seul traitement de cette erreur : l'écouteur `message` de `ws`
   * n'attend pas {@link handleMessage}, une erreur relancée y deviendrait un
   * rejet non géré. Le contexte peut être déjà nettoyé quand une action
   * asynchrone échoue après le départ du client : son journal est alors
   * détaché, et la ligne passe par celui du noyau plutôt que de se perdre.
   * Chemin d'erreur seulement : rien n'est alloué sur une trame qui réussit ;
   * la pile n'est journalisée qu'en `debug`.
   *
   * @param error - la valeur levée, de type quelconque.
   * @param stage - ce qui a échoué : le routage (socket fermée en 1011) ou l'action.
   */
  private reportMessageError(
    error: unknown,
    stage: "ROUTING" | "ACTION",
  ): void {
    const writer = this.syslog ? this : Nodefony.getKernel();
    if (!writer) return;
    // La pile en `debug` seulement, comme le HTTP (`HttpKernel.onError`) : la
    // formater coûte, et un client peut faire échouer l'action en rafale. Lue
    // sur le noyau : celui du contexte est détaché après `clean()`.
    const detail =
      Nodefony.getKernel()?.debug === true &&
      error instanceof Error &&
      error.stack
        ? error.stack
        : thrownMessage(error);
    writer.log(
      `${logColor.cyan("URL")} : ${this.url}  ${logColor.cyan("FROM")} : ${this.remoteAddress} ${logColor.cyan("ID")} : ${this.requestId} ${logColor.cyan("ROUTE")} : ${this.resolver?.route?.name ?? "—"} ${logColor.cyan("error")} : ${detail}`,
      "ERROR",
      `${this.serverType} ${logColor.red(`MESSAGE ${stage} ERROR`)}`,
    );
  }

  onClose(code: number, reason: Buffer) {
    if (this.broadcastGroup !== null && this.connection !== null) {
      this.broadcastGroup.leave(this.connection);
      this.broadcastGroup = null;
    }
    const description = reason.toString();
    this.log(
      `${logColor.cyan("URL")} : ${this.url}  ${logColor.cyan("FROM")} : ${this.remoteAddress} ${logColor.cyan("ORIGIN")} : ${this.originUrl?.host} ${logColor.cyan("ID")} : ${this.requestId} ${logColor.cyan("Description")} : ${description}`,
      "INFO",
      `${this.serverType} ${logColor.magenta(code)} CLOSE ${this.method}`,
    );
    if (this.connection?.readyState !== Ws.CLOSED) {
      try {
        this.response?.drop(code, description);
      } catch (e) {
        this.log(
          `${logColor.cyan("URL")} : ${this.url}  ${logColor.cyan("FROM")} : ${this.remoteAddress} ${logColor.cyan("ORIGIN")} : ${this.originUrl?.host} ${logColor.cyan("ID")} : ${this.requestId} ${logColor.cyan("error")} : ${(e as Error).message}`,
          "ERROR",
          `${this.serverType} CLOSE ${logColor.red(this.method ?? "")}`,
        );
      }
      this.fire("onClose", code, description, this.connection);
    } else {
      this.fire("onClose", code, description, this.connection);
    }
    this.fire("onFinish", this, code, description);
    this.webSocketState = "closed";
  }

  /**
   * Listener `error` de la socket ws (OBLIGATOIRE — sans lui, un 'error' émis
   * sans listener crashe le process via EventEmitter). `ws` émet 'error' PUIS
   * 'close' → le teardown se fait dans {@link onClose} ; ici on logge seulement
   * (pas de double-close). Erreur transport (reset TCP, frame corrompue…).
   *
   * @param error - erreur émise par la socket.
   */
  onConnectionError(error: Error): void {
    this.webSocketState = "error";
    this.log(
      `${logColor.cyan("URL")} : ${this.url}  ${logColor.cyan("FROM")} : ${this.remoteAddress} ${logColor.cyan("ID")} : ${this.requestId} ${logColor.cyan("error")} : ${error.message}`,
      "ERROR",
      `${this.serverType} ${logColor.red("SOCKET ERROR")} ${this.method}`,
    );
    this.fire("onError", error, this);
  }

  override setScheme(): SchemeType {
    return this.wsUrl?.protocol.replace(":", "") as SchemeType;
  }

  getRemoteAddress(): string | null {
    // IP cliente résolue une seule fois au ctor (this.forwarded / resolveForwarded) :
    // derrière un proxy de confiance, la chaîne forwarded est dépouillée from-right
    // (anti-spoof) ; sinon = socket réel.
    if (this.forwarded) {
      return this.forwarded.clientIp;
    }
    return this.request?.socket.remoteAddress ?? null;
  }

  getHost(): string | undefined {
    return this.request?.headers.host;
  }

  getHostName() {
    return this.wsUrl?.hostname;
  }

  getUserAgent(): string {
    return this.request?.headers["user-agent"] as string;
  }

  getMethod(): HTTPMethod {
    return "WEBSOCKET";
  }

  override setContextJson(): void {
    this.isJson = true;
  }

  override clean() {
    this.request = null;
    if (this.response) {
      this.response.clean();
    }
    this.response = null;
    this.connection = null;
    this.container?.clean();
    super.clean();
  }

  close(reasonCode: number | undefined | null, description: string) {
    if (this.response) {
      // Coercition RFC 6455 §7.4 — protège contre un code invalide (0-999) ou
      // réservé non émissible. Un code déjà valide (1002, 4004…) est conservé.
      this.response.close(toWsCloseCode(reasonCode), description);
    }
  }

  drop(reasonCode: number, description: string) {
    if (this.response) {
      this.response.drop(reasonCode, description);
    }
  }

  /**
   * Relit `rejected` sans le rétrécissement de TypeScript : après la garde
   * d'entrée de {@link handle}, le compilateur le croit `false` pour toute la
   * méthode, alors qu'un écouteur `onRequest` (pare-feu) ou le `match` du
   * resolver peut avoir rejeté entre-temps.
   *
   * @returns `true` si la connexion a été rejetée.
   */
  private isRejected(): boolean {
    return this.rejected;
  }

  reject(code: number | string | undefined, message?: string) {
    if (this.connection && this.connection.readyState === Ws.OPEN) {
      const raw = typeof code === "string" ? parseInt(code, 10) : code;
      // Coercition RFC 6455 §7.4 (cf `toWsCloseCode`) : codes standard préférés,
      // jamais de code 0-999 ni de 4xxx inventé.
      this.connection.close(
        toWsCloseCode(raw),
        toWsCloseReason(message ?? "Rejected"),
      );
    }
    this.rejected = true;
  }
}
