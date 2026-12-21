import {
  BootConfigurationError,
  JsonRpcPeer,
  PLATFORM_INBOUND,
  RpcError,
  RpcEnvelope,
  RequestContext,
  Scope,
  identityHint,
  isPromise,
  type RequestContextPayload,
  type RpcActionHandler,
  type RpcCallHandler,
  type IRpcCall,
  type JsonRpcPeerOptions,
  type IRealtimeWelcome,
  type IFrameCodec,
  negotiateFrameCodec,
  type IRealtimeDenied,
  type IRealtimeClosed,
  type RealtimeClosedReason,
  type RealtimeDeniedReason,
  type EventsMap,
  type ActionsMap,
  type DefaultEventsMap,
  type DefaultActionsMap,
  type EventNames,
  type EventPayload,
  type ActionNames,
  type ActionParams,
  type ActionResult,
  JsonRpcError,
  JsonRpcServerError,
  IDENTITY_DEAD_CLOSE_CODE,
  ORIGIN_REFUSED_CLOSE_CODE,
  TRY_AGAIN_LATER_CLOSE_CODE,
  TransportState,
  stripTrailingSlashes,
  type Injector,
} from "nodefony";
import type { ContextType, WebsocketContext } from "@nodefony/http";
import {
  isWebsocketContext,
  parseRequestTarget,
  readBackpressureOptions,
  toValidationFields,
} from "@nodefony/http";
import {
  Controller,
  buildContextParamArgs,
  getParamArgsMeta,
  isFrameworkRouter,
} from "@nodefony/framework";
import type { ControllerScope } from "@nodefony/framework";
import { createSyslogUplinkHandler } from "./syslogUplink";
import { AUTHENTICATE_TIMED_OUT } from "./admissionBudget";
import {
  WsConnectionTransport,
  type RawWsConnection,
} from "../transport/WsConnectionTransport";
import {
  getRealtimeHub,
  type ChannelSink,
  type IRevocableConnection,
  type RealtimeHub,
} from "./RealtimeHub";
import { ANONYMOUS_REALTIME_TOKEN } from "./AnonymousRealtimeToken";
import type {
  IRealtimeController,
  RealtimePublish,
  RealtimeInboundHandler,
  RealtimeInboundHandlers,
  RealtimeActionHandler,
} from "../../interfaces/IRealtimeController";
import type { IRealtimeHandshake } from "../../interfaces/IRealtimeHandshake";
import type { IRealtimeToken } from "../../interfaces/IRealtimeToken";
import type { IRealtimeChannelProvider } from "../../interfaces/IRealtimeChannelProvider";
import type {
  IRealtimeConnectionState,
  IZoneSibling,
} from "../../interfaces/IRealtimeConnectionState";
import {
  getRealtimeActions,
  getRealtimeChannels,
  getRealtimeSubscribed,
  patternChannelFactory,
  getRealtimeInbound,
  type RealtimeChannelFactory,
  type RealtimeActionWrapper,
} from "../../decorators/realtimeDecorators";
import { welcomeEnv } from "./welcomeEnv";
import { registerControllerPolicies } from "./channelPolicyRegistry";
import { welcomeIdentityOf } from "./welcomeIdentity";
import { isRecord, isThenable } from "../guards";
import { imposedSubscribedAckFrame, subscribedAckFrame } from "./subscribedAck";
import { RealtimeConnection } from "./RealtimeConnection";
import { deniedDetail, explainsDenials } from "./deniedDetail";
import {
  ConnectionAdmission,
  type IChannelAdmissionRule,
} from "./connectionAdmission";
import {
  gateFrame,
  releaseRuleAdmission,
  revokeAdmission,
  withoutProtocolNames,
} from "./frameAdmission";

/**
 * Une action RPC n'a ni variables de route ni URL : `@Param` et `@Query` y
 * lisent cet objet vide.
 */
const NO_ROUTE_PARAMS: Record<string, unknown> = Object.freeze({});

/**
 * Le gestionnaire d'action ignore-t-il l'appel en cours ? Vrai quand il ne le
 * DÉCLARE pas : moins de deux paramètres (`Function.length`, qui ne compte ni
 * un paramètre par défaut ni un reste — l'appel se déclare nu).
 */
function ignoresCall(handler: RpcCallHandler): handler is RpcActionHandler {
  return handler.length < 2;
}

/**
 * Enregistre une action sur le pair d'une connexion : ANNULABLE quand son
 * gestionnaire déclare l'appel en cours (`(params, call)`), simple sinon.
 *
 * Annulable : le gestionnaire reçoit `IRpcCall` — `signal` abattu quand le
 * client abandonne sa requête (`$/cancelRequest`, réponse `-32800`) ou que la
 * connexion se ferme, `progress` pour un flux. Simple : rien n'est suivi, et
 * la réponse part comme avant. Le tri se fait UNE fois par connexion ; une
 * action qui ne déclare pas l'appel ne paie ni l'objet ni l'entrée de table
 * que le suivi coûte à chaque appel (~125 ns mesurés au pair, #1377).
 *
 * @param peer - le pair de la connexion
 * @param name - nom de l'action
 * @param handler - le gestionnaire, à un ou deux paramètres
 */
function registerAction(
  peer: JsonRpcPeer,
  name: string,
  handler: RpcCallHandler,
): void {
  if (ignoresCall(handler)) peer.register(name, handler);
  else peer.registerCall(name, handler);
}

/**
 * Préfixe de la ligne `ERROR` écrite quand la poignée de main lève (socket fermée
 * en 1011). Le harnais de test la relit pour citer l'exception : le client, lui,
 * ne reçoit que « internal error » — rien d'interne ne sort par la socket.
 */
export const HANDSHAKE_FAILED_LOG = "WS realtime handshake failed";

/**
 * Statut HTTP-équivalent d'une erreur survenue pendant une invocation du pont.
 *
 * UNE seule lecture pour les trois sources possibles — la `RpcError` déjà mappée
 * (404 d'un path inconnu…), le `nodefonyError` HTTP-like levé par une action ou
 * une garde (`@IsGranted` → 403), et le `HttpError` 405 agrégé du Router. Écrire
 * ce test à trois endroits l'aurait fait diverger (règle : une décision, une
 * fonction).
 *
 * @returns le statut, ou `null` si l'erreur n'est pas HTTP-like (→ opaque).
 */
function httpStatusOfFrameError(e: unknown): number | null {
  if (e instanceof RpcError) {
    const status = isRecord(e.data) ? e.data.status : undefined;
    if (typeof status === "number") return status;
    // Params invalides (JSON-RPC 2.0 §5.1 `-32602`) = requête malformée.
    return e.code === JsonRpcError.INVALID_PARAMS ? 400 : null;
  }
  // Une erreur de validation (`ZodError` levée par l'action, ou celle d'une
  // route à schéma) est un 422 — le même que sur HTTP, jamais un `-32603`.
  if (e instanceof Error && toValidationFields(e) !== null) return 422;
  const code = isRecord(e) ? e.code : undefined;
  return typeof code === "number" && code >= 400 && code <= 599 ? code : null;
}

/**
 * L'attente d'un `Retry-After` (RFC 9110 §10.2.3), en secondes : un délai
 * (`120`) tel quel, une date HTTP ramenée à l'écart avec `now` (jamais
 * négatif). Une valeur illisible, ou absente, ne dit rien : `null`.
 *
 * @param value - l'en-tête posé par l'action, s'il l'a été
 * @param now - l'instant de référence d'une date HTTP, en ms (défaut : l'horloge,
 *   lue seulement pour une date)
 * @returns les secondes à attendre, ou `null`
 */
export function retryAfterSeconds(
  value: string | undefined,
  now?: number,
): number | null {
  if (value === undefined) return null;
  const text = value.trim();
  if (/^\d+$/u.test(text)) return Number(text);
  // Les trois formes de date HTTP (RFC 9110 §5.6.7) nomment le jour ou le
  // mois : sans lettre, ce n'est pas une date — `Date.parse("-5")` lirait
  // l'an −5 et inventerait une attente nulle.
  if (!/[A-Za-z]/u.test(text)) return null;
  const at = Date.parse(text);
  // L'horloge n'est lue que pour une date : un refus sans en-tête, ou avec un
  // délai, n'en paie pas l'appel.
  return Number.isNaN(at)
    ? null
    : Math.max(0, Math.ceil((at - (now ?? Date.now())) / 1000));
}

/**
 * Erreur renvoyée au pair pour une invocation en échec.
 *
 * Un refus est une RÉPONSE (statut exposé, symétrie d'un `fetch`) ; une panne
 * reste OPAQUE (`-32603` générique côté peer — Zero Trust). En profiling, l'id
 * du profil est joint aux refus : le client peut alors radiographier son propre
 * refus (le 403 `@IsGranted` devient pédagogique au lieu d'être un mur).
 */
function toFrameRpcError(
  e: unknown,
  status: number | null,
  requestId?: string,
  retryAfter: number | null = null,
): unknown {
  if (e instanceof RpcError) {
    if (!requestId && retryAfter === null) return e;
    const data: Record<string, unknown> = isRecord(e.data) ? { ...e.data } : {};
    if (requestId) data.requestId = requestId;
    if (retryAfter !== null) data.retryAfter = retryAfter;
    return new RpcError(e.message, e.code, data);
  }
  if (status !== null) {
    const data: Record<string, unknown> = { status };
    if (requestId) data.requestId = requestId;
    // L'attente que l'action a posée (`Retry-After`), en secondes : la
    // socket n'a pas d'en-tête, le refus la porte.
    if (retryAfter !== null) data.retryAfter = retryAfter;
    // Les champs fautifs voyagent comme sur HTTP (`error.fields`) : un client
    // du pont sait QUEL champ corriger, pas seulement que l'appel a échoué.
    if (status === 422 && e instanceof Error) {
      const fields = toValidationFields(e);
      if (fields !== null) data.fields = fields;
    }
    return new RpcError(
      e instanceof Error ? e.message : String(e),
      JsonRpcServerError.DEFAULT,
      data,
    );
  }
  return e;
}

/** Le canal nommé par les params d'un `subscribe`/`unsubscribe` — entrée réseau. */
function channelParam(params: unknown): string | undefined {
  return isRecord(params) && typeof params.channel === "string"
    ? params.channel
    : undefined;
}

/**
 * Le serveur WebSocket qui sert la connexion, ou `null` — lu une fois par
 * poignée de main pour ses réglages de contre-pression. Un `WebSocketServer`
 * porte toujours ses `options` ; aucun serveur HTTP n'en déclare.
 */
function webSocketServerOf(
  ctx: WebsocketContext,
): Parameters<typeof readBackpressureOptions>[0] {
  const server = ctx.server;
  return server && "options" in server ? server : null;
}

// F1 (revue 0.6) — garde anti-spam : le WARNING « policies de canal non appliquées »
// (aucun frameAuthorizer câblé) n'est émis qu'UNE fois par process, quel que soit le
// nombre de connexions/controllers. Une fois suffit à alerter l'exploitant.
let warnedUnenforcedPolicies = false;

// Même garde pour un jeton sans `getIdentity` demandé sur un canal à `allow` :
// WARNING la première fois, DEBUG ensuite — un refus par subscribe sous flood
// ne doit pas devenir un amplificateur de journaux.
/** Connexions déjà prévenues du flux brut refusé sous codec binaire — alloué au premier refus. */
let rawBinaryNoticed: WeakSet<IRealtimeConnectionState> | null = null;

let warnedNoIdentity = false;

/**
 * Une classe de contrôleur temps réel concrète — ce que le registre des zones
 * désigne, et que la connexion instancie au premier usage.
 */
type RealtimeControllerClass = (new (
  context: ContextType,
  ...dependencies: unknown[]
) => RealtimeController) & { readonly prototype: RealtimeController };

/**
 * La valeur est-elle une classe de contrôleur temps réel ?
 *
 * @param value - classe désignée par le registre des zones.
 */
function isRealtimeControllerClass(
  value: object,
): value is RealtimeControllerClass {
  return (
    typeof value === "function" && value.prototype instanceof RealtimeController
  );
}

/**
 * Valeur d'une entrée servie par un AUTRE contrôleur de la zone, tant qu'il
 * n'est pas créé (ADR-0022 §11) : une seule fonction partagée par toutes les
 * connexions — aucune fermeture par connexion. Jamais appelée : la
 * distribution la remplace par le vrai gestionnaire à la première trame.
 */
const ZONE_INBOUND: RealtimeInboundHandler = () => undefined;

/**
 * Noms de deux listes, sans doublon, dans l'ordre — accueil seulement.
 */
function unionOfNames(
  own: readonly string[],
  more: readonly string[],
): string[] {
  const seen = new Set(own);
  const out = [...own];
  for (const name of more) if (!seen.has(name)) out.push(name);
  return out;
}

/**
 * Entrées au nom du protocole déjà signalées (« contrôleur:nom ») — une ERROR par
 * déclaration fautive, jamais une par connexion. Alloué au premier signalement.
 */
let warnedProtocolNames: Set<string> | null = null;

/**
 * RealtimeController — base d'un endpoint WebSocket temps réel SERVEUR (JSON-RPC 2.0).
 *
 * Factorise TOUT le protocole (handshake/welcome, discrimination request/notification/
 * response via {@link JsonRpcPeer}, actions `result`/`error`, pub/sub par canal, cleanup)
 * — écrit UNE fois, partagé par tous les modules. Un contrôleur concret ne déclare que
 * son métier : {@link createRealtimeChannel} (providers de canaux) + {@link realtimeActions}.
 *
 * Chaque connexion compose un `JsonRpcPeer` (le MÊME que `NodefonySocket` côté navigateur
 * — symétrie isomorphe) branché sur un {@link WsConnectionTransport}.
 *
 * Usage : le sous-classe garde sa route WS et délègue —
 * ```ts
 * @route("ws", { path: "/realtime", requirements: { methods: ["WEBSOCKET"] } })
 * async realtime(message: string | Buffer | null) { this.handleRealtime(message); }
 * ```
 *
 * Perf : les canaux sont **partagés** via {@link RealtimeHub} (1 provider/canal/pod, pas
 * 1 par connexion) ; chaque connexion n'ajoute/retire qu'un *sink* (fan-out). Provider
 * créé au 1ᵉʳ abonné, `dispose()` au dernier (`unsubscribe` ou `onFinish`). Le dispatch
 * d'action n'est payé que sur une requête `id`. C'est aussi le seam du backplane Redis.
 */
export abstract class RealtimeController<
  Emit extends EventsMap = DefaultEventsMap,
  Actions extends ActionsMap = DefaultActionsMap,
  Listen extends EventsMap = DefaultEventsMap,
>
  extends Controller
  implements IRealtimeController
{
  /**
   * Une instance PAR CONNEXION, par construction — le défaut `singleton` des
   * contrôleurs ne s'applique pas ici. Le pair JSON-RPC de la connexion capture
   * l'instance du handshake, et {@link notifyClient} / {@link requestClient}
   * désignent « CETTE connexion » par l'instance : partagée, ils liraient
   * l'ALS de celui qui ÉMET (un écouteur du hub, un minuteur), donc une autre
   * connexion, ou aucune. Cf {@link assertScope}.
   */
  static override scope: ControllerScope = "request";

  /**
   * Refuse qu'une sous-classe se déclare singleton — au démarrage
   * (`Router.setController`), et au constructeur pour qui construit par `new`
   * hors du routeur (harnais de test). Sans ce refus, la socket s'ouvrirait
   * sans jamais émettre `realtime:welcome` : une panne indiscernable d'un
   * incident réseau.
   *
   * @throws BootConfigurationError si la classe se déclare `@Scope("singleton")`.
   */
  static override assertScope(): void {
    if (this.scope === "singleton") {
      throw new BootConfigurationError(
        `Contrôleur temps réel « ${this.name} » déclaré @Scope("singleton") : ` +
          "un RealtimeController vit PAR CONNEXION — son pair JSON-RPC et " +
          "notifyClient/requestClient désignent la connexion par l'instance. " +
          'Retirer @Scope("singleton") : la portée d\'un RealtimeController ' +
          "est request (une instance par connexion).",
      );
    }
  }

  /**
   * Le codec négocié au handshake (ADR-0022 §2), `null` hors WebSocket. Choisi par
   * le constructeur : c'est la dernière fenêtre avant le `101`.
   */
  readonly #codec: IFrameCodec | null;

  /**
   * @param name - nom du service (celui de la classe, par convention).
   * @param context - le contexte de la connexion.
   * @throws BootConfigurationError si la classe se déclare singleton.
   */
  constructor(name: string, context: ContextType) {
    // AVANT `super` : aucune instance à moitié construite pour une classe
    // refusée.
    new.target.assertScope();
    super(name, context);
    this.#connection = isWebsocketContext(context) ? context : null;
    this.#codec =
      this.#connection !== null ? this.#negotiateCodec(this.#connection) : null;
  }

  /**
   * Choisit le codec de la connexion d'après l'offre du handshake (ADR-0022 §2)
   * et le confie à l'admission, qui le renverra dans le `101` (RFC 6455 §4.2.2 :
   * le sous-protocole CHOISI, jamais le premier offert). Le contrôleur WS est
   * construit AVANT l'acceptation (`HttpKernel.handleWebsocket`) : c'est la
   * dernière fenêtre où ce choix atteint encore le client. Le client, lui, lit
   * le codec dans `realtime:welcome`, jamais dans cet écho.
   *
   * Rien n'est retenu pour un client qui n'offre aucun sous-protocole — le cas
   * de toute connexion d'avant les codecs. Un `forward` reconstruit une
   * instance après l'acceptation : son choix, identique, est alors ignoré.
   *
   * @param ctx - le contexte de la connexion.
   * @returns le codec à annoncer dans l'accueil, puis à employer.
   */
  #negotiateCodec(ctx: WebsocketContext): IFrameCodec {
    const offered = offeredSubprotocols(
      ctx.request?.headers["sec-websocket-protocol"],
    );
    const codec = negotiateFrameCodec(getRealtimeHub().frameCodecs, offered);
    if (offered.length > 0) {
      ctx.admission?.selectSubprotocol(
        offered.includes(codec.protocol) ? codec.protocol : false,
      );
    }
    return codec;
  }

  /**
   * La connexion WebSocket que sert CETTE instance — rétrécie UNE fois, ici,
   * plutôt qu'à chaque frame.
   *
   * Sûr parce que l'instance est liée à sa connexion pour toute sa vie : la
   * portée `singleton` est refusée au constructeur, et le contexte n'est posé
   * qu'à la construction. `null` si la classe sert aussi une route HTTP et que
   * cette instance en est issue. Le chemin de chaque frame lit ce champ au lieu
   * de l'accesseur `context` : une lecture de champ, sans appel.
   */
  readonly #connection: WebsocketContext | null;

  /**
   * Map des factories de canaux EXACT, lue depuis les décorateurs `@RealtimeChannel`
   * au handshake (cold-path) et mémoïsée par instance. `null` = pas de décorateur
   * sur cette classe → la base court-circuite la lecture metadata par frame.
   */
  private _decoratedChannels: Record<string, RealtimeChannelFactory> | null =
    null;

  /**
   * Crée le provider d'un canal (listener/ticker → `publish`) et renvoie son `dispose`.
   * `null` si le canal est inconnu — la base ne souscrit pas.
   *
   * **Deux façons de déclarer un canal** (coexistent sans casse) :
   *  1. **Décorateur `@RealtimeChannel(name)`** sur une méthode (match EXACT, déclaratif).
   *  2. **Override de cette méthode** (pattern/regex, suffixe `:<ms>`, drill `@<pid>`).
   *
   * La base CONSULTE D'ABORD les décorateurs ; si aucun match, elle appelle
   * cette méthode (fallback). Défaut : `null`. Un controller qui n'utilise QUE
   * des décorateurs peut donc se passer d'override.
   */
  createRealtimeChannel(
    _channel: string,
    _publish: RealtimePublish,
  ): (() => void) | IRealtimeChannelProvider | null {
    return null;
  }

  /** Actions RPC exposées (requête→réponse). À surcharger ; défaut : aucune. */
  protected realtimeActions(): Record<string, RealtimeActionHandler> {
    return {};
  }

  /** Canaux annoncés au handshake. À surcharger ; défaut : aucun. */
  protected realtimeChannels(): string[] {
    return [];
  }

  /**
   * Préfixes de canaux **broadcast** (cross-process) de cet endpoint. À surcharger ;
   * défaut : **aucun** → tous les canaux restent **instance-local** (observabilité,
   * état du pod). Un canal listé ici traverse le {@link IBackplane} (cluster IPC /
   * Redis) : chat, présence, notifications… Cf {@link RealtimeHub.markBroadcastChannel}
   * (défaut sûr : pas de fuite cross-pod de données per-instance sans intention explicite).
   */
  protected realtimeBroadcastChannels(): string[] {
    return [];
  }

  /**
   * Canaux FULL-DUPLEX acceptant une entrée client (`method` = nom du canal). À
   * surcharger ; défaut : **aucun** (sûr — un client ne peut rien pousser au serveur
   * tant qu'un canal n'est pas explicitement déclaré ici). Seam des backings entrants
   * (SIP, bridge). Cf {@link RealtimeInboundHandler} (params NON FIABLES).
   *
   * Typée par `Listen` (ce que le client émet, 3ᵉ générique) : un canal hors de
   * la carte ne compile pas, et chaque handler reçoit la forme de SON canal.
   */
  protected realtimeInbound(): RealtimeInboundHandlers<Listen, Emit> {
    return {};
  }

  /**
   * Opt-in du **pont API** (une action, deux transports) : `true` → la
   * connexion expose la méthode RPC `api.request {path}` qui re-route le path
   * porté par le message vers l'action controller correspondante — la MÊME
   * action que le GET REST (`socket.get("/nodefony/kernel/api/modules")`
   * côté client). Le pont n'atteint QUE les routes déclarant le transport
   * `WEBSOCKET` dans leurs `methods` (zéro bypass : une action dit à quels
   * transports elle répond). À surcharger ; défaut : `false` — aucune surface
   * d'invocation ajoutée à un hub sans intention explicite.
   */
  protected realtimeApiRequest(): boolean {
    return false;
  }

  /**
   * Point d'entrée à appeler depuis la route WS du contrôleur. `message === null`
   * = handshake (1ʳᵉ invocation) ; sinon = frame entrante.
   *
   * Le handshake est désormais ASYNC (seams sécu #2/#4 : origin check + run
   * d'authenticator au handshake). Les frames texte entrantes pendant
   * l'authentification sont DROP silencieusement — le transport JSON-RPC n'est pas
   * encore branché, il n'existe donc AUCUN canal pour porter un refus. Le silence
   * est structurel, pas un choix : c'est au client d'attendre `realtime:welcome`
   * avant de pousser.
   *
   * ⚠️ Cette phrase a longtemps ajouté « ce que le client fait nativement ».
   * C'était FAUX : le client rejouait ses abonnements dès l'ouverture de la socket,
   * si bien qu'un `subscribe` posé avant le démarrage et TOUS ceux d'après une
   * reconnexion étaient perdus ici même, sans un mot des deux côtés. Un contrat écrit
   * d'un seul côté du fil n'est pas tenu ; il l'est désormais par
   * `NodefonySocket.replaySubscriptions` et les deux cas « la fenêtre où le serveur
   * écoute (welcome) » de `NodefonySocketCoverage.test.ts`.
   */
  protected handleRealtime(message: string | Uint8Array | null): void {
    const ctx = this.#connection;
    if (ctx === null) throw this.outsideWebsocketError();
    if (message == null) {
      // Fire-and-forget — l'auth WS peut être async (cookie JWT → vérif sig…).
      // `onHandshake` ne rattrape que les refus ATTENDUS (Origin 4003, auth 4001).
      // Toute autre exception (hook d'authenticator, abonnement, `onConnect`
      // utilisateur…) laissait la socket OUVERTE et MUETTE : jamais de welcome,
      // le client attend sans fin — et le rejet n'était rattrapé par personne.
      // On la ferme en 1011 (RFC 6455 §7.4.1, « condition inattendue ») : code
      // NON définitif côté client (`shouldReconnect`), une panne transitoire se
      // rétablit par la boucle de reconnexion ; une faute déterministe, elle,
      // se lit dans le journal ERROR, pas dans une socket silencieuse.
      this.onHandshake(ctx).catch((e: unknown) => {
        this.log(
          `${HANDSHAKE_FAILED_LOG}: ${e instanceof Error ? e.message : String(e)}`,
          "ERROR",
        );
        ctx.connection?.close(1011, "internal error");
      });
      return;
    }
    // L'état vit sur la CONNEXION, pas sur l'instance : un forward en fait
    // construire une neuve (cf realtimeScope.test.ts).
    const state = ctx.__nfRealtime;
    // Chemin de CHAQUE frame : un `typeof` remplace l'ancien `toString()`, qui
    // DÉCODAIT le binaire en UTF-8 avant de le perdre au `JSON.parse` (#617).
    if (typeof message === "string") {
      state?.transport.feed(message);
      return;
    }
    // Binaire. Avant le welcome, aucun état : écarté comme le texte. Sous codec
    // binaire, la trame EST une frame du codec : elle suit le chemin du texte —
    // décodage, verrou, gardes (ADR-0022 §3). Sinon, chemin froid du flux brut.
    if (state === undefined) return;
    if (state.binaryCodec !== null) {
      state.transport.feed(message);
      return;
    }
    this.receiveBinary(state.transport, message);
  }

  /**
   * Lit les trames BINAIRES de cette connexion — le point d'extension d'un
   * protocole binaire écrit par l'application, à côté du JSON-RPC ; pendant
   * serveur de `NodefonySocket.onBinary`.
   *
   * Le protocole temps réel est du JSON-RPC texte : il ne sait pas à quel canal
   * une trame binaire appartient. Sans cette méthode, une trame binaire est
   * écartée, comptée (`binaryDiscardedTotal` de la sonde du hub) et journalisée
   * une fois par connexion. La surcharger la reçoit telle quelle, octets exacts,
   * en `Uint8Array` — le type que livre aussi `NodefonySocket.onBinary` dans le
   * navigateur : un décodeur s'écrit une fois pour les deux côtés. À l'exécution
   * c'est un `Buffer` de `ws`, qui en est un.
   *
   * ⚠️ Hors du verrou de trame, et pour toute la série 10 : la trame brute ne
   * passe ni par l'autorisation `beforeDispatch` ni par les gardes d'action et de
   * canal du JSON-RPC. La connexion, elle, a déjà franchi Origin, l'authentificateur
   * et le pare-feu. L'identité se lit par `RequestContext.getAuthenticatedUser()`,
   * et toute décision d'accès sur une trame binaire appartient à l'application.
   *
   * ⚠️ Connexions TEXTE seulement : une connexion qui a négocié un codec binaire
   * (configuration `codec: "cbor"`) lit toute trame binaire comme une frame du
   * codec, et cette méthode n'y est jamais appelée (ADR-0022 §2).
   *
   * ⚠️ Un `DataView` se construit sur `data.buffer` AVEC `data.byteOffset` et
   * `data.byteLength` : un `Buffer` issu du pool de Node ne commence pas à 0.
   *
   * @param data - les octets reçus.
   */
  protected onRealtimeBinary?(data: Uint8Array): void;

  /**
   * Faute de câblage : `handleRealtime` reçu par une instance qui ne sert pas
   * une connexion WebSocket — route sans `methods: ["WEBSOCKET"]`, ou faux
   * contexte de test sans `type`. Levée plutôt que passée sous silence : le
   * client attendrait un welcome qui ne vient jamais. Chemin froid.
   */
  private outsideWebsocketError(): TypeError {
    return new TypeError(
      `${this.constructor.name}.handleRealtime : cette instance ne sert pas ` +
        `une connexion WebSocket (contexte de type « ${String(this.context?.type)} »). ` +
        `La route doit déclarer requirements: { methods: ["WEBSOCKET"] } ; ` +
        `un faux contexte de test déclare type: "websocket".`,
    );
  }

  private receiveBinary(
    transport: WsConnectionTransport,
    data: Uint8Array,
  ): void {
    if (this.onRealtimeBinary !== undefined) {
      this.onRealtimeBinary(data);
      return;
    }
    if (transport.discard("binary") === 1) {
      this.log(
        "WS realtime : trame binaire reçue et écartée — le protocole est du " +
          "JSON-RPC texte ; pour la lire, surcharger onRealtimeBinary()",
        "WARNING",
      );
    }
  }

  /**
   * **L1 — duplex serveur→client.** Émet une REQUÊTE vers le client de CETTE
   * connexion (sur une action qu'il a exposée via `client.register(...)`) et attend
   * sa réponse. Possible depuis L0 : le client compose le même `JsonRpcPeer`, il
   * est donc un *callee* (avant L0 : `-32601` systématique).
   *
   * Usages : confirmation d'action (le serveur demande au client de valider),
   * invalidation de cache poussée AVEC accusé, health applicatif serveur→client.
   * Pour une notification sans réponse → {@link notifyClient} (ou un canal pub/sub).
   *
   * @returns le `result` du handler client ; rejette sur erreur applicative
   *   ({@link RpcError} `code`/`data` préservés), méthode inconnue (`-32601`),
   *   timeout, ou connexion fermée (`dispose`).
   * @throws (rejet) si le handshake n'est pas terminé (aucun peer encore).
   */
  protected requestClient<K extends ActionNames<Actions>>(
    method: K,
    params?: ActionParams<Actions, K>,
    timeoutMs?: number,
  ): Promise<ActionResult<Actions, K>> {
    const state = this.coldConnState();
    if (!state) {
      return Promise.reject(
        new Error(
          "requestClient: connexion realtime non établie (welcome non émis)",
        ),
      );
    }
    // Le pair est rangé sous son contrat effacé : CE contrôleur le relit sous
    // le sien.
    return state.peer.requestAs<Actions, K>(method, params, timeoutMs);
  }

  /**
   * Notification CIBLÉE serveur→client (sans réponse) vers CETTE connexion, hors
   * canal pub/sub — pendant *fire-and-forget* de {@link requestClient}. Pour un
   * fan-out à N abonnés, préférer un canal (`publish` via le hub). No-op si le
   * handshake n'est pas terminé.
   */
  protected notifyClient<K extends EventNames<Emit>>(
    method: K,
    params?: EventPayload<Emit, K>,
  ): void {
    this.#connection?.__nfRealtime?.peer.notify(method, params);
  }

  /**
   * Émet une trame BINAIRE vers CETTE connexion, sans la sérialiser — pendant
   * sortant de {@link onRealtimeBinary}, et de `NodefonySocket.sendBinary` côté
   * client. Même contre-pression que les frames JSON-RPC.
   *
   * @param data - les octets à émettre (`Uint8Array`, donc un `Buffer` aussi).
   * Sur une connexion qui a négocié un codec BINAIRE, refusé (ADR-0022 §2) : le
   * client y lirait ces octets comme une frame du codec. Des octets passent
   * alors par un canal, avec ses portes.
   *
   * @returns `false` si le handshake n'est pas terminé, la connexion fermée, la
   *   trame jetée par la contre-pression, ou la connexion en codec binaire.
   */
  protected sendBinaryToClient(data: Uint8Array): boolean {
    const state = this.coldConnState();
    if (state === undefined) return false;
    if (state.binaryCodec !== null) {
      this.noticeRawBinaryUnderCodec(state);
      return false;
    }
    return state.transport.sendBinary(data);
  }

  /**
   * Journalise, une fois par connexion, le flux brut refusé sous codec binaire.
   *
   * @param state - l'état de la connexion.
   */
  private noticeRawBinaryUnderCodec(state: IRealtimeConnectionState): void {
    rawBinaryNoticed ??= new WeakSet();
    if (rawBinaryNoticed.has(state)) return;
    rawBinaryNoticed.add(state);
    this.log(
      `WS realtime : sendBinaryToClient refusé — la connexion parle ${state.binaryCodec?.protocol ?? "un codec binaire"}, ses trames binaires sont des frames du codec ; publier les octets sur un canal`,
      "WARNING",
    );
  }

  /**
   * État realtime de CETTE connexion, `undefined` avant le welcome — pour les
   * chemins FROIDS (requête sortante, binaire). `notifyClient` et la réception
   * gardent leur lecture en ligne : ils sont sur le chemin de chaque frame.
   */
  private coldConnState(): IRealtimeConnectionState | undefined {
    return this.#connection?.__nfRealtime;
  }

  /**
   * Signale, une fois par contrôleur et par nom, une entrée qui porte un nom du
   * protocole — retirée, jamais distribuée. Le démarrage n'est pas bloqué : la
   * règle déclarée ne peut plus être contournée, l'erreur se lit.
   */
  private reportProtocolName(name: string): void {
    const key = `${this.name}:${name}`;
    if (warnedProtocolNames?.has(key) === true) return;
    (warnedProtocolNames ??= new Set<string>()).add(key);
    this.log(
      `entrée temps réel "${name}" IGNORÉE : ce nom appartient au protocole ` +
        `(subscribe, unsubscribe, ping, api.request). Ses notifications suivent ` +
        `le chemin du protocole et contourneraient la règle déclarée — ` +
        `renommer l'entrée.`,
      "ERROR",
    );
  }

  /**
   * Handshake : seams sécurité #4 (Origin RFC 6455 §10.2) + #2 (authenticator
   * réseau) PUIS crée peer+transport, enregistre les actions, welcome + cleanup.
   *
   * Pipeline (cold path, 1× par connexion) :
   *  1. Origin check via `hub.checkOrigin()` (bypass si `csrf.checkOrigin.enabled=false`).
   *  2. Resolve authenticator via `hub.resolveAuthenticator(handshake)` (matchers
   *     ordonnés, 1ʳᵉ qui matche capture) → `authenticate()` async.
   *  3. Aucun match OU `enabled=false` → `ANONYMOUS_REALTIME_TOKEN`.
   *  4. Pose le token sur `hub.peer → token` (lookup voters P6 hot-path).
   *
   * Échecs (close WebSocket, codes plage applicative RFC 6455 §7.4.2) :
   *  - Origin refusée    → code 4003 (`forbidden`).
   *  - `authenticate` throw → code 4001 (`unauthorized`).
   *  - `authenticate` sans réponse dans `authenticateTimeoutMs` → code 1013
   *    (`try again later`, ADR-0021 §S11) : le client recule puis revient.
   */
  private async onHandshake(ctx: WebsocketContext): Promise<void> {
    if (ctx.__nfRealtime?.welcomed) return;
    // La socket `ws` satisfait le contrat structurel du transport.
    const conn: RawWsConnection | null = ctx.connection;
    if (!conn) return;

    const hub = getRealtimeHub();
    const handshake = buildHandshakeFromContext(ctx);

    // Seam #4 — Origin check natif (CSRF defense). Bypass O(1) si pas de guard.
    if (!hub.checkOrigin(handshake.origin)) {
      this.log(
        `WS realtime upgrade refused: Origin "${handshake.origin ?? "(missing)"}" not allowed`,
        "WARNING",
      );
      conn.close(ORIGIN_REFUSED_CLOSE_CODE, "origin not allowed");
      return;
    }

    // Seam #2 — Authenticator réseau. Fallback ANONYMOUS si aucun matcher.
    const authenticator = hub.resolveAuthenticator(handshake);
    let token: IRealtimeToken;
    if (authenticator?.supports(handshake)) {
      try {
        // Borné (ADR-0021 §S11) : une base bloquée ne retient plus chaque
        // connexion entrante. Une identité arrivée après le délai est ignorée.
        const outcome = await hub.admissionBudget.authenticateWithin(
          authenticator.authenticate(handshake),
        );
        if (outcome === AUTHENTICATE_TIMED_OUT) {
          // Ni `onFailure` ni 4001 : ce n'est pas un refus d'identité, et un
          // compteur d'échecs (anti-force brute) ne doit pas monter quand la
          // base tombe. Journal limité en fréquence, comme celui d'`allow`.
          if (
            hub.admissionBudget.shouldWarn("authenticate", performance.now())
          ) {
            this.log(
              `WS realtime auth (${authenticator.name}) sans réponse en ` +
                `${hub.admissionBudget.authenticateTimeoutMs} ms ` +
                `(authenticateTimeoutMs) — connexion fermée en 1013, le client reviendra`,
              "WARNING",
            );
          }
          conn.close(TRY_AGAIN_LATER_CLOSE_CODE, "try again later");
          return;
        }
        token = outcome;
        authenticator.onSuccess?.(handshake, token);
      } catch (e) {
        const err = e instanceof Error ? e : new Error(String(e));
        try {
          authenticator.onFailure?.(handshake, err);
        } catch {
          /* hooks d'audit fautifs ne bloquent pas la fermeture */
        }
        this.log(
          `WS realtime auth failed (${authenticator.name}): ${err.message}`,
          "WARNING",
        );
        conn.close(IDENTITY_DEAD_CLOSE_CODE, "unauthorized");
        return;
      }
    } else {
      token = ANONYMOUS_REALTIME_TOKEN;
    }
    // Le client a pu partir PENDANT l'authentification : `onFinish` a alors
    // déjà été tiré, avant que le nettoyage ne soit branché plus bas — tout ce
    // qui suit (registre des connexions, révocation, verdicts retenus) resterait
    // inscrit à vie. Rien à servir à une socket fermée.
    if (conn.readyState !== TransportState.OPEN) return;

    // Contre-pression de CETTE connexion : réglages lus sur le serveur WebSocket
    // qui la sert — source UNIQUE, partagée avec `send`/`broadcast` HTTP. Cold
    // path (une lecture au handshake, rien par frame).
    const transport = new WsConnectionTransport(
      conn,
      readBackpressureOptions(webSocketServerOf(ctx)),
    );
    // Codecs de la connexion (ADR-0022 §2) : le pair démarre en TEXTE — l'accueil
    // est toujours une trame texte `v1` — et ne bascule qu'après l'avoir émis.
    const codecs = hub.frameCodecs;
    const negotiated = this.#codec ?? codecs.text;
    const binaryCodec = negotiated === codecs.binary ? negotiated : null;
    // Trace SORTANTE, hors production seulement (`null` sinon) : choisie UNE
    // fois ici, l'écriture ne paie rien par trame en production.
    const outbound = ctx.outboundTracer();
    const peerOptions: JsonRpcPeerOptions = {
      codec: codecs.text,
      // Le peer ENCODE avec le codec de la connexion (ADR-0022 §4) ; le
      // transport n'écrit que le résultat. Le filet d'une charge non encodable
      // (réponse → `-32603` générique, notification → `onError`) vit dans le
      // peer, le même des deux côtés de la socket.
      // Seules les frames à `id` sont tracées — réponses et requêtes du serveur,
      // la moitié de l'échange que le traceur ne voyait pas. Jamais une
      // notification : les diffusions de canaux font le volume, et une trame du
      // canal `nodefony:syslog` tracée produirait une ligne de journal, donc une
      // trame, donc une ligne… Les diffusions mutualisées du hub ne passent pas
      // par ici non plus.
      write:
        outbound === null
          ? (data) => transport.send(data)
          : (data, frame) => {
              transport.send(data);
              if (carriesId(frame)) outbound(data);
            },
      onNotification: (method, params) =>
        this.onRealtimeNotification(ctx, method, params),
      onError: (context, err) =>
        this.log(
          `${context}: ${err instanceof Error ? err.message : String(err)}`,
          "ERROR",
        ),
    };
    // Seam #1 — VERROU DE FRAME (P6). Armé sur TOUTE connexion, sans condition.
    //
    // Il ne l'était qu'au handshake, si une politique existait DÉJÀ
    // (`hasFrameAuthorizer()`), pour garder un bypass 0-coût sur les hubs non
    // sécurisés. Mais une décision d'autorisation prise UNE FOIS, à l'ouverture,
    // vaut pour toute la vie de la connexion : un peer connecté avant la pose du
    // verrou n'était jamais gardé — ni au moment où la politique arrive, ni
    // ensuite. Une socket WS vit des heures ; l'ordre de boot n'est pas une
    // garantie de sécurité.
    //
    // Le bypass n'est pas perdu, il descend d'un cran : `hub.runAuthorizer` rend
    // `true` immédiatement quand aucun authorizer n'est posé. On paie donc un
    // appel et une comparaison de champ privé par frame entrante — devant le
    // parse JSON que cette même frame vient de subir, c'est un prix nul, et le
    // trou d'autorisation se ferme par construction.
    //
    // Trame CHAUDE (ADR-0022 §6, décision 1 ter) : un canal admis — ouvert par
    // `allow`, ou dont le verrou a déjà dit oui — coûte UNE lecture de propriété.
    // Le reste est jugé par `gateFrame`, qui consulte le verrou.
    //
    // `state` est capturé par closure — référence DIFFÉRÉE : aucune trame n'est
    // lue avant la fin de cette méthode, synchrone depuis l'authentification.
    {
      peerOptions.beforeDispatch = (frame) => {
        if (state.admitted?.[frame.method] === true) return true;
        return gateFrame(state, frame, hub);
      };
      peerOptions.onFrameAudit = (reason, frame, auditedPeer) => {
        // Zero Trust : une frame REFUSÉE est tracée (audit P6.14, cold path). Les
        // autres motifs (invalid/method_not_found/internal_error) sont déjà gérés
        // par le peer (réponse d'erreur normalisée) → pas de double log.
        if (reason !== "denied") return;
        // La raison, quand le verrou sait la dire (convention de plateforme
        // `:health`/`:stats`…) : au journal TOUJOURS — c'est le serveur, pas un
        // oracle —, au client hors production seulement (`deniedDetail`).
        const explained = hub.explainDenial(frame, state.peer);
        this.log(
          explained === null
            ? "WS realtime frame refused by authorizer"
            : `WS realtime frame refused by authorizer: ${explained}`,
          "WARNING",
        );
        // Refus OBSERVABLE : une requête (avec `id`) reçoit déjà `-32001` du peer ;
        // une NOTIFICATION (subscribe/inbound, sans `id`) serait droppée en silence
        // → le client resterait aveugle (croit être abonné). On lui pousse
        // `realtime:denied` avec un motif GÉNÉRIQUE (jamais le détail de la policy
        // — pas d'oracle « il te manque ROLE_ADMIN »). Cold path (refus rare).
        if (!isRecord(frame)) return;
        const f = frame;
        if (f.id !== undefined) return; // requête → déjà notifiée par le peer
        const channel =
          f.method === "subscribe"
            ? channelParam(f.params)
            : typeof f.method === "string"
              ? f.method
              : undefined;
        if (channel !== undefined) {
          // Cold path (refus rare) : le geste ne se compose qu'ici, jamais sur
          // le trajet d'une frame acceptée.
          // Une trame entrante sur un canal à `allow` que l'abonnement n'a pas
          // admis : la cause n'est pas un rôle manquant, et le dire autrement
          // enverrait chercher au mauvais endroit.
          const unadmitted =
            f.method === channel &&
            state.inbound !== null &&
            Object.hasOwn(state.inbound, channel) &&
            hub.resolveChannelAdmission(channel) !== null;
          const hint =
            unadmitted || explained !== null ? null : identityHint(this.kernel);
          // Type de PROTOCOLE isomorphe (core) : un seul contrat, garanti par le
          // compilateur des deux bouts (serveur émet ⇄ client `ingestDenied`).
          const denied: IRealtimeDenied = {
            channel,
            reason: "forbidden",
            // Le motif reste générique — c'est lui qui interdit l'oracle. Le
            // détail, lui, ne franchit pas la production (`deniedDetail`) : en
            // développement il évite de chercher pendant une heure une panne de
            // transport là où une politique a simplement fait son travail.
            ...deniedDetail(
              this.kernel?.environment,
              explained ??
                (unadmitted
                  ? `« ${channel} » n'accepte d'entrée que des connexions que sa ` +
                    `règle \`allow\` a admises : abonne-toi d'abord au canal ` +
                    `(\`subscribe\`), puis pousse une fois l'abonnement acquitté`
                  : `le verrou de frame a refusé l'accès à « ${channel} » pour cette ` +
                    `identité : vérifie les rôles ou scopes exigés par le canal ` +
                    `(décorateur \`@RealtimeChannel(nom, { roles })\` ou clé ` +
                    `\`realtimeChannels\` de la configuration de sécurité), et ceux ` +
                    `que porte le jeton — le \`realtime:welcome\` te les rend` +
                    // Le diagnostic ne suffit pas : sans identité à présenter, il
                    // n'y a RIEN à vérifier. Le geste est donc joint au détail, qui
                    // ne franchit déjà pas la production.
                    (hint === null ? "" : `. ${hint}`)),
            ),
          };
          auditedPeer.notify("realtime:denied", denied);
        }
      };
    }
    // Zone (ADR-0022 §11) : ce que les AUTRES contrôleurs de la zone servent à
    // cette socket. `null` le plus souvent — zone à un seul contrôleur, porte
    // gardée — et rien de ce qui suit ne coûte alors quoi que ce soit.
    const doorView = hub.zoneDoorOf(this.constructor, ctx.security ?? null);
    // Leurs actions : demandées au pair au PREMIER appel d'un nom qu'il ne
    // connaît pas, jamais enregistrées d'avance. Enregistrées ICI, sous la
    // même règle que les actions de la route (annulables si elles déclarent
    // l'appel) : le pair relit alors sa table.
    if (doorView !== null)
      peerOptions.resolveAction = (method) => {
        const handler = this.zoneAction(ctx, method);
        if (handler !== undefined) registerAction(peer, method, handler);
        return undefined;
      };
    const peer = new JsonRpcPeer(peerOptions);
    // Pose `peer → token` AVANT le welcome → voters/audit lookup garanti dès
    // la 1ʳᵉ frame entrante (hot-path O(1) via WeakMap).
    hub.setTokenForPeer(peer, token);
    // Zone d'entrée (posée par le pare-feu sur le contexte de l'upgrade) : ses
    // rôles, dispensés à la poignée de main, sont jugés trame par trame par le
    // verrou. Retenue seulement quand elle en exige — sinon rien à juger.
    const zone = ctx.security;
    if (zone?.security === true && zone.roles !== null && zone.roles.length > 0)
      hub.setZoneForPeer(peer, zone);
    transport.onMessage((raw) => {
      let parsed: unknown;
      try {
        parsed = peer.decode(raw);
      } catch {
        // Jamais en silence (#617) : comptée, journalisée à la première. Même
        // règle pour une trame binaire illisible par le codec : aucune réponse
        // (`-32700` serait un oracle pour un fuzzer), la connexion reste ouverte.
        if (transport.discard("malformed") === 1) {
          this.log(
            typeof raw === "string"
              ? "WS realtime : trame texte illisible (pas du JSON) reçue et écartée"
              : `WS realtime : trame binaire illisible pour ${peer.codec.protocol} reçue et écartée`,
            "WARNING",
          );
        }
        return;
      }
      peer.receive(parsed);
    });
    // Actions = décorateurs `@RealtimeAction` + override `realtimeActions()`. L'override
    // gagne en cas de conflit (un user peut volontairement écraser un décorateur hérité).
    const allActions = this.actionTable(ctx);
    for (const [name, handler] of Object.entries(allActions)) {
      registerAction(peer, name, handler);
      // Défaut FERMÉ pour TOUTE action, quelle que soit sa voie de déclaration :
      // l'override `realtimeActions()` n'a aucun endroit où écrire une
      // politique — sans ce repli, il resterait la porte ouverte d'à côté (le
      // verrou laisse passer ce qu'aucune politique ne couvre). Il devient
      // l'écriture de l'action tant que rien d'exact ne déclare son nom et
      // qu'aucun motif ne pose d'écriture : un MOTIF de lecture public
      // (`orders:*`) ne l'ouvre pas (ADR-0022 §6, décision 1 quater).
      // Idempotent : une poignée de main n'en paie qu'une lecture.
      hub.declareActionDefault(name);
    }
    // Pont socket `api.request` (opt-in) — enregistré APRÈS les actions custom : la
    // plateforme garde la main sur `api.request` quand le pont est activé.
    if (this.realtimeApiRequest()) {
      // Le jeton de CETTE connexion, figé au handshake (le même que le hub
      // retient pour le peer) : capturé ici, aucune lecture par appel.
      peer.register("api.request", (params) =>
        this.invokeApiRequest(ctx, params, token),
      );
    }

    // Map des canaux décorés (cold-path) — mémoïsé sur l'instance pour que les
    // `subscribe` ultérieurs (chaque frame entrante) lookup en O(1) sans toucher
    // au reflect-metadata.
    this._decoratedChannels = getRealtimeChannels(this);

    // Politiques déclarées → registre du hub. Le démarrage du noyau les inscrit
    // pour tout contrôleur connu (`Realtime.onKernelReady`) : ici, il ne reste
    // qu'un `has`. Une classe qui y aurait échappé s'inscrit à sa première
    // poignée de main — sans résolveur, si bien qu'une classe d'admission y est
    // REFUSÉE (fail-closed) plutôt que résolue hors du démarrage.
    registerControllerPolicies(hub, this.constructor, null);
    // F1 (revue 0.6) — fail-LOUD : une politique n'est appliquée que si un
    // frameAuthorizer est câblé (par @nodefony/security au boot des zones
    // realtime). Sans lui, elle est INERTE (canal servable mais NON gardé) : on
    // le DIT, une fois. Cf project_resilience_no_silent_degradation.
    if (!warnedUnenforcedPolicies && hub.hasUnenforcedChannelPolicies()) {
      warnedUnenforcedPolicies = true;
      this.log(
        "Realtime channel policies declared but NO frame authorizer is wired — " +
          "these policies are NOT enforced (a protected channel is currently open). " +
          "Load @nodefony/security with a realtime zone to enforce them.",
        "WARNING",
      );
    }

    // F82 cas (2) — le hub ferme les canaux de PLATEFORME quand aucun module de
    // sécurité n'est chargé (aucune identité vérifiable ⇒ aucun accès légitime).
    // Le hub est sans dépendance : il ne sait pas journaliser. On lui prête donc
    // notre journal, et il tire l'alerte au premier refus — une fermeture muette
    // ferait chercher longtemps pourquoi un tableau de bord reste vide.
    // La closure ne capture PAS `this` : le hub vit tout le process, et un
    // contrôleur est PAR CONNEXION — capturer `this.log` retenait la dernière
    // instance (et son contexte de connexion fermée) jusqu'au handshake suivant.
    const noticeSyslog = this.syslog;
    const noticeName = this.name;
    hub.onPlatformNotice((message, severity) => {
      noticeSyslog?.log(message, severity, noticeName);
    });

    // Révocable de CETTE connexion, inscrit plus bas — APRÈS le nettoyage.
    let revocable: IRevocableConnection | null = null;

    // Politique de forward : déclare les canaux broadcast (cross-process) de cet
    // endpoint au hub (idempotent, cold-path). Défaut = aucun → tout instance-local.
    const broadcast = this.realtimeBroadcastChannels();
    for (const channel of broadcast) {
      hub.markBroadcastChannel(channel);
    }

    // Canaux full-duplex = décorateurs `@RealtimeInbound` + override `realtimeInbound()`.
    // `null` si AUCUN des deux n'en déclare → 0 lookup sur le chemin notification.
    // Objet ordinaire, de même forme pour chaque connexion de ce contrôleur : la
    // lecture la plus rapide sur la trame chaude. Un `method` hérité de son
    // prototype (`__proto__`, `toString`) n'arrive jamais jusqu'ici — `gateFrame`
    // le refuse avant la distribution.
    // Un nom du protocole n'est jamais une entrée : `ping` passe sans juge
    // (`gateFrame`), son handler serait atteint en contournant SA règle.
    const inboundMap = this.inboundTable();
    // Entrées des autres contrôleurs de la zone : le NOM entre dans la table
    // dès l'ouverture — le verrou des trames les juge comme les siennes, `allow`
    // et verdicts retenus compris —, la valeur reste la sentinelle partagée
    // jusqu'à la première trame. Celles de la porte gagnent.
    if (doorView !== null) {
      for (const name of doorView.foreignInbound)
        if (!Object.hasOwn(inboundMap, name)) inboundMap[name] = ZONE_INBOUND;
    }
    // #35 — canal montant des journaux du navigateur, déclaré ICI plutôt que dans un
    // contrôleur précis : le bénéfice est de servir une application quelconque, et le
    // faire porter par Studio (ou par n'importe quel endpoint nommé) l'aurait réservé
    // à qui hérite du bon contrôleur. Un handler NEUF par connexion — c'est ce qui
    // rend le compteur de débit per-connexion sans registre partagé.
    // Un `realtimeInbound()` qui déclarerait le même nom gagne : la plateforme fournit
    // un défaut, elle ne confisque pas le canal.
    const clientLogs = hub.clientLogsLimits;
    if (
      clientLogs !== null &&
      // Un nom déclaré par l'application gagne : l'entrée peut manquer.
      !Object.hasOwn(inboundMap, PLATFORM_INBOUND.syslogUplink)
    ) {
      // Le journal du CONTRÔLEUR (résolu du conteneur par `Service`), pas le
      // singleton du kernel : c'est le même objet dans une application réelle, mais
      // il reste substituable — un banc qui monte un contrôleur sans kernel doit
      // pouvoir observer ce que le canal réinjecte.
      const syslog = this.syslog;
      if (syslog) {
        inboundMap[PLATFORM_INBOUND.syslogUplink] = createSyslogUplinkHandler({
          syslog,
          ...clientLogs,
        });
      }
    }
    const inbound = Object.keys(inboundMap).length > 0 ? inboundMap : null;

    const state: IRealtimeConnectionState = {
      welcomed: true,
      peer,
      transport,
      binaryCodec,
      channels: new Map(),
      inbound,
      admission: null,
      admitted: null,
      retained: null,
      connection: null,
      zone: doorView,
      siblings: null,
    };
    ctx.__nfRealtime = state;

    ctx.once("onFinish", () => {
      // Désabonne CETTE connexion de tous ses canaux : le hub dispose le provider
      // partagé au dernier abonné (aucun timer/listener orphelin).
      // `liveHub` : résolu À LA FERMETURE, donc distinct du `hub` capturé plus
      // haut au moment du branchement — les masquer l'un l'autre cachait que ce
      // sont deux instants différents.
      const liveHub = getRealtimeHub();
      for (const [channel, sink] of state.channels) {
        liveHub.unsubscribe(channel, sink);
      }
      state.channels.clear();
      // La poignée ne désigne plus rien : les gestes du hub rendent `false`, et
      // les abonnements imposés en attente se soldent par un refus.
      state.connection?.close();
      // Admissions en attente : minuteur coupé, places du budget rendues,
      // verdicts à venir jetés.
      if (state.admission !== null) {
        state.admission.close();
        state.admission = null;
      }
      // Verdicts retenus : la connexion sort du registre que le hub vide quand
      // une politique arrive après coup — celui qui l'y a inscrite (`hub`,
      // capturé au branchement, que `gateFrame` a reçu), pas `liveHub`. Sans
      // condition : un `delete` par fermeture, et aucun état du registre (vidé
      // ou non depuis) ne peut y retenir une connexion morte.
      hub.untrackRetainedVerdicts(state);
      liveHub.unregisterConnection(transport); // sonde : sortie symétrique du registre
      if (revocable) liveHub.unregisterRevocable(revocable); // F4 : sortie du tick de révocation
      transport.fireClose();
      peer.dispose("ws closed");
      this.log("WS realtime client disconnected — cleanup done", "INFO");
    });

    // Inscriptions au hub APRÈS le branchement du nettoyage : le code qui
    // précède (déclarations de l'application) peut lever, et la connexion,
    // fermée en 1011, resterait comptée et inscrite au tick de révocation.
    // Sonde socket : la connexion (= ce transport) entre au registre du hub. La
    // backpressure (`bufferedAmount`) vit sur la connexion brute → seul le transport
    // l'expose. Retiré au close (onFinish, plus bas). `hub` réutilisé depuis le
    // seam #2 plus haut (même scope) — pas de relookup.
    hub.registerConnection(transport);

    // F4 (revue 0.6) — révocation des sockets à identité RÉVOCABLE. Le verrou de frame
    // est SYNC (identité figée au handshake, cf FrameAuthorizer) → il ne coupe pas un
    // socket dont la session meurt (logout HTTP), là où `api.request` re-valide par
    // requête (`isValid`). On inscrit CETTE connexion au tick de révalidation du hub,
    // UNIQUEMENT si le token porte `isValid` : une identité révocable, quel que soit
    // son mode — session BFF relue, ou jeton porteur dont on vérifie la borne `exp`
    // et la révocation. Un anonyme, lui, n'a rien à révoquer → 0 coût. Retiré au
    // close (onFinish, plus bas).
    if (typeof token.isValid === "function") {
      revocable = { token, close: (code, reason) => conn.close(code, reason) };
      hub.registerRevocable(revocable);
    }

    // `realtime:welcome` annonce canaux + actions découvrables (décorateurs +
    // override) — mais SEULEMENT ceux que CE visiteur pourrait obtenir.
    //
    // 🔴 Le produit refuse déjà de dire POURQUOI un canal est refusé
    // (`RealtimeDeniedReason` est générique par construction, pour ne pas
    // devenir un oracle). Annoncer la liste entière à un anonyme donnait la
    // carte en gardant la serrure : le nom exact des canaux sensibles était
    // servi gratuitement, à la première frame, sans authentification.
    //
    // Le filtre appelle le MÊME verrou que `subscribe` (`probeChannel` → la
    // sonde muette posée par `@nodefony/security`), jamais une seconde
    // implémentation de la règle : deux copies divergeraient au premier canal
    // ajouté, et chacune passerait ses propres tests. Sans sécurité chargée,
    // aucune sonde n'est posée et rien n'est retiré.
    //
    // Coût : une fois par CONNEXION, jamais par frame — un appel de sonde par
    // canal déclaré, sur un chemin déjà occupé par un handshake WebSocket.
    const ownChannels = [
      ...(this._decoratedChannels ? Object.keys(this._decoratedChannels) : []),
      ...this.realtimeChannels(),
    ];
    // La zone s'annonce aussi (ADR-0022 §11) — filtrée par la même sonde.
    const announcedChannels = (
      doorView === null
        ? ownChannels
        : unionOfNames(ownChannels, doorView.foreignChannels)
    ).filter((channel) => hub.probeChannel(channel, peer));
    // L'identité est lue sur le `token` NEUTRE (`IRealtimeToken`) déjà résolu au
    // handshake (authenticator P6 ou `ANONYMOUS_REALTIME_TOKEN`) — 0 dépendance
    // security, 0 re-lecture base. Le client la consomme pour savoir QUI il est
    // sans taper de route (anonyme → login). Vue « sur soi » : aucun secret.
    // Mode d'exécution — la règle « jamais en production » vit dans
    // `welcomeEnv`, seule et éprouvée : noyée ici, son inversion ne casserait
    // aucun test et annoncerait le mode d'un serveur publié à ses visiteurs.
    const env = this.kernel?.environment;
    const welcome: IRealtimeWelcome = {
      ts: Date.now(),
      protocol: "jsonrpc-2.0",
      channels: announcedChannels,
      methods:
        doorView === null
          ? peer.methods
          : unionOfNames(peer.methods, doorView.foreignActions),
      // Annonce de capacité : sans elle, un client récent n'attend pas un
      // acquittement qu'un serveur ancien n'enverrait jamais.
      subscriptionAcks: true,
      ...welcomeEnv(env),
      identity: welcomeIdentityOf(token),
    };
    // Le champ n'existe que pour un codec binaire accordé : absent, le client
    // reste en texte — comme face à un serveur d'avant les codecs.
    if (binaryCodec !== null) welcome.codec = binaryCodec.protocol;
    // Resté en texte face à un serveur qui émet la convention d'octets : le dire,
    // pour que le client relise des `Uint8Array` sans avoir importé de codec.
    else if (peer.codec.bytesMarker !== undefined)
      welcome.bytes = peer.codec.bytesMarker;
    peer.notify("realtime:welcome", welcome);
    // Bascule APRÈS l'accueil, émis en texte : les frames suivantes emploient le
    // codec accordé, dans les deux sens.
    if (binaryCodec !== null) {
      peer.codec = binaryCodec;
      // Le traceur WS (hors production) décode alors les trames binaires.
      ctx.frameCodec = binaryCodec;
    }
    this.log("WS realtime client connected", "INFO");
  }

  /**
   * Notifications entrantes : pub/sub (subscribe/unsubscribe), heartbeat (ping), puis
   * canaux FULL-DUPLEX déclarés (entrée client → handler `realtimeInbound`).
   */
  private onRealtimeNotification(
    ctx: WebsocketContext,
    method: string,
    params: unknown,
  ): void {
    if (method === "subscribe") {
      this.startChannel(ctx, channelParam(params));
      return;
    }
    if (method === "unsubscribe") {
      this.stopChannel(ctx, channelParam(params));
      return;
    }
    // Full-duplex : `method` == nom du canal entrant déclaré → handler (per-connexion).
    const state = ctx.__nfRealtime;
    let handler = state?.inbound?.[method];
    // Entrée d'un autre contrôleur de la zone, pas encore créé : une
    // comparaison sur la trame, et le gestionnaire réel la remplace ensuite.
    if (handler === ZONE_INBOUND && state !== undefined)
      handler = this.zoneInbound(ctx, state, method);
    if (handler && state !== undefined) {
      getRealtimeHub().recordInbound(); // sonde : frame full-duplex entrante
      // reply = push serveur→client sur le MÊME canal, vers CETTE connexion ;
      // la poignée de la connexion en dernier (ajoutée sans casser les
      // gestionnaires à deux paramètres). Créée une fois, puis lue.
      handler(
        params,
        (payload) => state.peer.notify(method, payload),
        state.connection ?? this.connectionOf(ctx, state),
      );
    }
    // `ping` = heartbeat no-op ; notification inconnue = ignorée.
  }

  /**
   * Acquitte un abonnement ACCEPTÉ (`realtime:subscribed`) — le seul signal
   * qui dise au client à partir de quand le flux du canal lui est livré.
   *
   * Un refus n'y passe jamais : il a `realtime:denied`. Cold path (1×/canal et
   * par connexion).
   */
  private acknowledgeSubscription(
    state: IRealtimeConnectionState,
    channel: string,
  ): void {
    // Imposé par le serveur : l'acquittement le dit (le client inscrit alors
    // le canal), et l'appelant de `subscribeConnection` apprend le succès.
    const connection = state.connection;
    const imposed = connection?.isImposing(channel) === true;
    if (state.binaryCodec !== null) {
      // Codec binaire négocié (ADR-0022 §2) : seul l'accueil est en texte, les
      // frames suivantes l'emploient — l'accusé passe donc par le peer, qui
      // encode avec le codec de la connexion. Cold path : aucun raccourci.
      state.peer.notify(
        "realtime:subscribed",
        imposed ? { channel, imposed: true } : { channel },
      );
    } else {
      // Texte : écrite d'un bloc, sans enveloppe ni sérialisation générique —
      // même voie que la frame pré-sérialisée du sink (cf `subscribedAck.ts`).
      state.transport.send(
        imposed
          ? imposedSubscribedAckFrame(channel)
          : subscribedAckFrame(channel),
      );
    }
    if (imposed) connection.settleImposed(channel, true);
    // Canal à présence : la liste suit l'acquittement, à CHAQUE (re-)subscribe —
    // c'est elle qui répare une vue cliente trouée (ADR-0025 P2 bis, S-rt-103).
    if (connection !== null)
      getRealtimeHub().presenceSubscribed(channel, connection);
  }

  /**
   * Poignée publique de la connexion, créée au premier besoin (abonnement, trame entrante) puis gardée sur son état.
   *
   * Cold path : une fois par connexion. Les deux fermetures la relient à CE
   * contrôleur, dont les fabriques servent ses canaux.
   */
  private connectionOf(
    ctx: WebsocketContext,
    state: IRealtimeConnectionState,
  ): RealtimeConnection {
    let connection = state.connection;
    if (connection === null) {
      const peer = state.peer;
      connection = new RealtimeConnection(
        {
          impose: (channel) => this.imposeChannel(ctx, channel),
          end: (channel, reason) => this.endChannel(ctx, channel, reason),
          send: (frame) => {
            const data = frame.encodeFor(peer.codec);
            if (data !== undefined) state.transport.send(data);
            else if (frame.claimFailure(peer.codec))
              this.log("trame partagée non encodable : non envoyée", "ERROR");
          },
        },
        () => getRealtimeHub().getTokenForPeer(peer).getIdentity?.() ?? null,
      );
      state.connection = connection;
    }
    return connection;
  }

  /**
   * Abonnement imposé par le serveur (`RealtimeHub.subscribeConnection`) — la politique fixe par le verrou des trames, puis le chemin d'un `subscribe` du client, `allow` compris (ADR-0022 §6 décision 2).
   *
   * Le verdict est rendu à l'appelant par `RealtimeConnection.settleImposed` :
   * à l'acquittement ({@link acknowledgeSubscription}) ou au refus
   * ({@link refuseChannel}) — qui n'envoie alors rien au client, qui n'a rien
   * demandé.
   */
  private imposeChannel(ctx: WebsocketContext, channel: string): void {
    const state = ctx.__nfRealtime;
    const connection = state?.connection;
    if (!state || !connection) return;
    // Déjà membre : rien à rouvrir, ni à acquitter de nouveau.
    if (state.channels.has(channel)) {
      connection.settleImposed(channel, true);
      return;
    }
    // Politique fixe (rôles, scopes) : le MÊME verrou que la trame `subscribe`
    // d'un client, sur la même forme de trame — jamais une seconde règle. Pas la
    // sonde de l'accueil (`probeChannel`) : elle échoue OUVERT, ce qui convient à
    // une annonce, jamais à une admission ; le verrou, lui, refuse s'il lève.
    // Le plancher de plateforme et le motif `*` sont tranchés plus loin, par
    // `subscribeClient`, comme pour le client.
    const frame = { method: "subscribe", params: { channel } };
    if (!getRealtimeHub().runAuthorizer(frame, state.peer)) {
      connection.settleImposed(channel, false);
      return;
    }
    this.startChannel(ctx, channel);
  }

  /**
   * Met fin à l'abonnement de la connexion à un canal, sur décision du serveur, et le lui notifie (`realtime:closed`).
   *
   * Même chemin que l'`unsubscribe` du client (hub ET état de la connexion),
   * jamais un second : retirer le seul sink du hub laisserait l'entrée de la
   * connexion, et le `subscribe` suivant serait acquitté sans rien rouvrir.
   * Retire aussi la marque « admise » et le verdict retenu de ce canal.
   *
   * @returns `false` si la connexion n'est pas abonnée à ce canal.
   */
  private endChannel(
    ctx: WebsocketContext,
    channel: string,
    reason: RealtimeClosedReason,
  ): boolean {
    const state = ctx.__nfRealtime;
    if (!state || !this.leaveChannel(state, channel)) return false;
    revokeAdmission(state, channel);
    const closed: IRealtimeClosed = { channel, reason };
    state.peer.notify("realtime:closed", closed);
    this.log(`WS ${reason} → ${channel}`, "DEBUG");
    return true;
  }

  /**
   * Retire la connexion d'un canal : hub, état de la connexion, admission de sa règle — le chemin UNIQUE d'une sortie, demandée par le client ou décidée par le serveur.
   *
   * @returns `false` si la connexion n'était pas abonnée.
   */
  private leaveChannel(
    state: IRealtimeConnectionState,
    channel: string,
  ): boolean {
    const sink = state.channels.get(channel);
    if (sink === undefined) return false;
    const hub = getRealtimeHub();
    hub.unsubscribe(channel, sink);
    state.channels.delete(channel);
    releaseRuleAdmission(state, channel, hub);
    return true;
  }

  /**
   * Refus d'un abonnement : rendu à l'appelant serveur s'il s'agit d'une imposition, au client sinon — et aux deux quand le client avait aussi demandé ce canal.
   */
  private refuseChannel(
    state: IRealtimeConnectionState,
    channel: string,
    reason: RealtimeDeniedReason,
    detail: string | undefined,
    retryAfterMs?: number,
  ): void {
    const connection = state.connection;
    if (connection !== null && !connection.settleImposed(channel, false))
      return;
    this.denyChannel(state, channel, reason, detail, retryAfterMs);
  }

  /**
   * Abonne la connexion à un canal via le hub partagé (idempotent par connexion).
   *
   * Un canal dont la politique déclare `allow` passe d'abord par la file
   * d'admission de la connexion ; tout autre canal s'ouvre tout de suite, sans
   * rien lire de plus qu'aujourd'hui (une recherche de politique au `subscribe`,
   * trame de contrôle rare).
   */
  private startChannel(ctx: WebsocketContext, channel?: string): void {
    if (!channel) return;
    const state = ctx.__nfRealtime;
    if (!state) return;
    // Déjà suivi : rien à rouvrir, mais l'acquittement est dû — un client qui
    // réémet son `subscribe` attendrait sinon une réponse qui ne vient jamais.
    const held = state.channels.get(channel);
    if (held !== undefined) {
      this.acknowledgeSubscription(state, channel);
      // Redemander un canal tenu vaut resynchronisation : l'état courant est
      // renvoyé (MQTT 5 [MQTT-3.8.4-4], XEP-0045 §17.3).
      getRealtimeHub().sendSnapshot(channel, held);
      return;
    }
    const admission = state.admission;
    // Déjà en attente de son verdict (rejeu, double envoi) : c'est lui qui
    // répondra — un second appel d'`allow` ne dirait rien de plus. Si c'est
    // une imposition qui attend, le client a demandé le même canal : un refus
    // lui sera dû, comme à tout `subscribe`.
    if (admission?.revive(channel) === true) {
      state.connection?.markClientAsked(channel);
      return;
    }
    const hub = getRealtimeHub();
    // F6a (revue 0.6) — cap anti-OOM : plafond de canaux par connexion. Chaque
    // canal ouvert = 1 ticker hub + provider + entrée Map → un socket qui subscribe
    // à N canaux sans borne = OOM. Vérifié APRÈS l'idempotence (un re-subscribe d'un
    // canal déjà tenu ne compte pas). `null` = illimité (opt-out explicite). Sous le
    // seuil, le multiplexage N-canaux reste libre (North Star). Les demandes qui
    // attendent leur admission comptent : c'est ce qui borne la file (ADR-0021
    // §S10 bis point 3), contrôlée AVANT tout appel d'`allow`.
    const cap = hub.maxChannelsPerConnection;
    if (
      cap !== null &&
      state.channels.size + (admission === null ? 0 : admission.unsettled) >=
        cap
    ) {
      // Refus OBSERVABLE (pas de dégradation silencieuse : sinon le client se croit
      // abonné). Motif `limit` (une borne de ressource n'est pas un secret, ≠ oracle
      // d'autorisation). Log DEBUG et NON WARNING : un log par subscribe refusé sous
      // flood serait un amplificateur.
      this.refuseChannel(
        state,
        channel,
        "limit",
        `plafond de ${cap} canaux par connexion atteint : désabonne-toi d'un ` +
          `canal avant d'en ouvrir un autre, ou relève ` +
          `\`maxChannelsPerConnection\` dans la configuration realtime`,
      );
      this.log(
        `WS subscribe refusé (cap ${cap} canaux/connexion atteint) → ${channel}`,
        "DEBUG",
      );
      return;
    }
    const rule = hub.resolveChannelAdmission(channel);
    if (rule === null) {
      this.openChannel(ctx, state, channel);
      return;
    }
    this.admitChannel(ctx, state, channel, rule, hub);
  }

  /**
   * Soumet l'abonnement à la règle `allow` du canal — APRÈS le verrou des trames, qui a déjà jugé `authenticated`/`roles`/`scopes` (ADR-0022 §6, décision 1 ter, moment 2).
   *
   * `allow` s'applique même sans module de sécurité : il ne fait que retirer
   * des abonnés, jamais en ajouter — l'ignorer ouvrirait `user:<id>` à tous.
   * La file de la connexion n'est créée qu'à son premier canal à `allow`.
   */
  private admitChannel(
    ctx: WebsocketContext,
    state: IRealtimeConnectionState,
    channel: string,
    rule: IChannelAdmissionRule,
    hub: RealtimeHub,
  ): void {
    let admission = state.admission;
    if (admission === null) {
      // Identité gelée par l'authentificateur (référence mémorisée sur le
      // jeton) : rien n'est recopié ici.
      const who = hub.getTokenForPeer(state.peer).getIdentity?.();
      if (who === undefined) {
        // Jamais un `id` déduit du login : sans identité d'admission, aucun
        // canal à `allow` (ADR-0021 §S10 point 5).
        this.refuseChannel(
          state,
          channel,
          "forbidden",
          `l'authentificateur de cette connexion ne produit pas d'identité ` +
            `d'admission (\`getIdentity\`) : aucun canal à \`allow\` ne lui est ouvert`,
        );
        this.log(
          `WS subscribe refusé : jeton sans getIdentity sur un canal à allow → ${channel}`,
          warnedNoIdentity ? "DEBUG" : "WARNING",
        );
        warnedNoIdentity = true;
        return;
      }
      admission = new ConnectionAdmission(
        {
          // Admis par sa règle ET servi. Ses trames entrantes passeront le
          // verrou une fois (lecture ET écriture), puis seront admises le
          // temps de l'abonnement : une admission ne vaut pas droit d'écrire.
          open: (ch, generation) =>
            this.openChannel(ctx, state, ch, generation),
          deny: (ch, reason, detail, retryAfterMs) => {
            this.refuseChannel(state, ch, reason, detail, retryAfterMs);
            this.log(`WS subscribe refusé (${reason}) → ${ch}`, "DEBUG");
          },
          warn: (message) => this.log(message, "WARNING"),
        },
        hub.admissionBudget,
        who,
        explainsDenials(this.kernel?.environment),
      );
      state.admission = admission;
    }
    admission.request(channel, rule);
  }

  /**
   * Rend un refus d'abonnement observable (`realtime:denied`) — le détail ne part qu'hors production.
   *
   * @param detail - phrase pour le développeur ; `undefined` quand l'appelant
   *   ne l'a pas rédigée (production).
   */
  private denyChannel(
    state: IRealtimeConnectionState,
    channel: string,
    reason: RealtimeDeniedReason,
    detail: string | undefined,
    retryAfterMs?: number,
  ): void {
    const denied: IRealtimeDenied = {
      channel,
      reason,
      ...(detail === undefined
        ? {}
        : deniedDetail(this.kernel?.environment, detail)),
      ...(retryAfterMs === undefined ? {} : { retryAfterMs }),
    };
    state.peer.notify("realtime:denied", denied);
  }

  /**
   * Ce contrôleur DÉCLARE-t-il servir `channel` — nom exact décoré, ou motif
   * décoré quand aucune surcharge de `createRealtimeChannel` ne tranche ?
   *
   * Pure : aucune fabrique n'est appelée. Une surcharge ne se sonde pas sans
   * démarrer son producteur, donc elle ne vaut déclaration que pour les canaux
   * qu'elle a elle-même ouverts (même classe, cf `IChannelOrigin`).
   */
  #declaresChannel(channel: string): boolean {
    if (this._decoratedChannels?.[channel] !== undefined) return true;
    return (
      this.createRealtimeChannel === BASE_CREATE_CHANNEL &&
      patternChannelFactory(this, this._decoratedChannels, channel) !== null
    );
  }

  /**
   * Ouvre l'abonnement au hub et l'acquitte — canal sans `allow`, ou admis par sa règle.
   *
   * @param generation - génération d'appartenance rendue par `allow`, retenue
   *   par le hub sur ce membre (`evictUser` la compare) ; absente sinon.
   */
  private openChannel(
    ctx: WebsocketContext,
    state: IRealtimeConnectionState,
    channel: string,
    generation?: number,
  ): void {
    // Sink de CETTE connexion : pousse la charge fan-outée par le hub sur son peer.
    // Quand le canal a plusieurs abonnés, le hub a construit la frame une fois
    // pour tous : on demande son encodage pour le codec de CETTE connexion —
    // partagé avec toutes celles du même codec — et on l'écrit telle quelle, au
    // lieu de réencoder par connexion. La frame vient de la source unique
    // `JsonRpcPeer.buildNotification`, donc les deux voies sont identiques.
    const sink: ChannelSink = (payload, frame) => {
      if (frame !== undefined) {
        const data = frame.encodeFor(state.peer.codec);
        if (data !== undefined) {
          state.transport.send(data);
          return;
        }
        // Non encodable : un seul abonné le dit (filet du peer), les autres
        // sautent — même codec, même échec, rien à réessayer.
        if (!frame.claimFailure(state.peer.codec)) return;
      }
      state.peer.notify(channel, payload);
    };
    // Le hub PARTAGE le provider entre connexions (1 ticker/canal/pod) ; la factory
    // (appelée au 1ᵉʳ abonné) doit capturer des deps long-lived — cf createRealtimeChannel.
    //
    // Ordre de résolution : décorateur `@RealtimeChannel` (match EXACT, O(1)) d'abord,
    // puis l'override classique `createRealtimeChannel` (regex, suffixes, drill
    // cluster) s'il existe, sinon les MOTIFS décorés (`patternChannelFactory`,
    // compilés une fois par classe). Coexistence sans casse pour les controllers
    // historiques : leur surcharge garde la main, refus compris.
    // `subscribeClient` et non `subscribe` : la demande vient du RÉSEAU. C'est
    // cette porte qui applique le plancher des canaux de plateforme ; un service
    // interne du serveur, lui, passe par `subscribe` et n'est pas concerné.
    // Par quelle voie le canal a-t-il été servi ? Le hub l'ignore ; nous seuls
    // le savons. Un canal servi par la fabrique DYNAMIQUE peut n'être couvert
    // par aucune politique — ni nom exact, ni motif (`user:*`) : le hub vérifie
    // (`noticeUnguardedDynamicChannel` → `resolveChannelPolicy`) et le DIT
    // plutôt que de laisser croire à une garde qui n'existe pas.
    let servedByPattern = false;
    // Posé par la fermeture ci-dessous : TypeScript ne voit pas l'affectation.
    const isServedByPattern = (): boolean => servedByPattern;
    // Qui sert ce canal : ce contrôleur, ou un autre de sa zone (ADR-0022 §11).
    const server =
      state.zone === null
        ? this
        : (this.channelServer(ctx, state, channel) ?? this);
    const ok = getRealtimeHub().subscribeClient(
      channel,
      sink,
      (ch, publish) => {
        const decFactory = server._decoratedChannels?.[ch];
        if (decFactory) return decFactory(ch, publish);
        // Sans surcharge, un motif décoré (`chat:room:*`) sert les noms qu'il
        // couvre. AVEC surcharge, elle seule décide : son `null` est un REFUS
        // (contrat enseigné), qu'un motif ne doit jamais contourner.
        if (server.createRealtimeChannel === BASE_CREATE_CHANNEL) {
          const byPattern = patternChannelFactory(
            server,
            server._decoratedChannels,
            ch,
          );
          if (byPattern === null) return null;
          servedByPattern = true;
          return byPattern(ch, publish);
        }
        const made = server.createRealtimeChannel(ch, publish);
        if (made !== null) servedByPattern = true;
        return made;
      },
      // Le hub ignore JSON-RPC : c'est l'abonné qui lui dit comment fabriquer la
      // frame du canal. Appelé au plus une fois par publication, jamais par abonné ;
      // l'encodage se fait ensuite une fois par codec (`ChannelFrame`).
      (payload) => JsonRpcPeer.buildNotification(channel, payload),
      // La connexion entre au registre du canal : membre identifiable.
      this.connectionOf(ctx, state),
      generation,
      // Garde de route : un canal VIVANT ouvert par un autre contrôleur ne se
      // rejoint que si celui-ci le déclare aussi (cf `IChannelOrigin`).
      {
        key: server.constructor,
        serves: (ch) => server.#declaresChannel(ch),
      },
    );
    if (ok) {
      state.channels.set(channel, sink);
      if (isServedByPattern())
        getRealtimeHub().noticeUnguardedDynamicChannel(channel);
      // APRÈS `channels.set` : à l'émission de l'acquittement, le sink est déjà
      // inscrit au hub, donc toute publication postérieure est livrée.
      this.acknowledgeSubscription(state, channel);
      // L'état courant suit l'acquittement qu'il complète, et précède toute
      // publication suivante : tout ceci est synchrone.
      getRealtimeHub().sendSnapshot(channel, sink);
      this.log(`WS subscribe → ${channel}`, "DEBUG");
      // En dernier : l'écouteur voit un membre complet (acquitté, état reçu).
      // Un canal sans écouteur s'arrête à la lecture d'une table par classe.
      const listener = getRealtimeSubscribed(server, channel);
      if (listener !== null)
        this.#notifySubscribed(server, listener, channel, ctx, state);
      return;
    }
    // Un abonnement qui n'aboutit pas se DIT — TOUJOURS. Sans réponse, le client
    // attendrait des données qui ne viendront jamais : un écran vide sans cause
    // visible, indiscernable d'un canal calme. Deux causes, deux motifs, et
    // aucune n'a le droit de rester muette.
    const floor = getRealtimeHub().isClosedBySystemFloor(channel);
    // Plancher système : décision d'AUTORISATION → motif générique, comme partout
    // (le détail de la politique ne s'offre pas à qui essuie un refus). Sinon, le
    // hub n'a trouvé personne pour PRODUIRE ce canal : nom mal orthographié ou
    // module absent. Le dire n'ouvre aucun oracle — un canal gardé est tranché en
    // amont par le verrou de frame, donc rendu `forbidden` qu'il existe ou non.
    this.refuseChannel(
      state,
      channel,
      floor ? "forbidden" : "unknown",
      floor
        ? `« ${channel} » appartient au namespace de plateforme, dont le ` +
            `plancher est CLOS tant qu'aucun module de sécurité n'est chargé — ` +
            `ce n'est pas ton identité qui est en cause`
        : this.unknownChannelDetail(ctx, channel),
    );
    // DEBUG et non WARNING : un log par subscribe refusé sous flood serait un
    // amplificateur (même raison qu'au plafond de canaux).
    this.log(
      floor
        ? `WS subscribe refusé (canal de plateforme, aucun module de sécurité) → ${channel}`
        : `WS subscribe refusé (aucun producteur pour ce canal) → ${channel}`,
      "DEBUG",
    );
  }

  /**
   * Appelle l'écouteur `@RealtimeSubscribed` du canal qui vient de s'ouvrir pour cette connexion ; son échec est journalisé, jamais propagé.
   *
   * L'abonnement est déjà acquitté : une exception, ou une Promise rejetée,
   * ne le défait pas — un écouteur applicatif ne décide pas de l'admission.
   *
   * @param server - le contrôleur qui sert le canal (`this` de l'écouteur).
   * @param listener - la méthode rendue par `getRealtimeSubscribed`.
   */
  #notifySubscribed(
    server: RealtimeController,
    listener: (...args: unknown[]) => unknown,
    channel: string,
    ctx: WebsocketContext,
    state: IRealtimeConnectionState,
  ): void {
    const failed = (e: unknown): void => {
      this.log(
        `écouteur @RealtimeSubscribed de ${server.constructor.name} en échec ` +
          `sur « ${channel} » (l'abonnement reste ouvert) : ` +
          (e instanceof Error ? e.message : String(e)),
        "ERROR",
      );
    };
    try {
      const done = listener.call(
        server,
        channel,
        this.connectionOf(ctx, state),
      );
      if (isThenable(done)) done.then(undefined, failed);
    } catch (e) {
      failed(e);
    }
  }

  /**
   * Les actions de CE contrôleur pour une connexion : décorées, puis la
   * surcharge `realtimeActions()`, qui gagne en cas de conflit (un utilisateur
   * peut écraser volontairement un décorateur hérité). Une fois par connexion.
   */
  private actionTable(ctx: WebsocketContext): Record<string, RpcCallHandler> {
    return {
      ...getRealtimeActions(this, this.actionParamsWrapper(ctx)),
      ...this.realtimeActions(),
    };
  }

  /**
   * Les entrées de CE contrôleur : décorées, puis la surcharge
   * `realtimeInbound()` — sans les noms du protocole, signalés une fois. Une
   * table neuve par appel : la connexion y ajoute ses propres clés.
   */
  private inboundTable(): Record<string, RealtimeInboundHandler> {
    return withoutProtocolNames(
      { ...getRealtimeInbound(this), ...this.realtimeInbound() },
      (name) => this.reportProtocolName(name),
    );
  }

  /**
   * Un AUTRE contrôleur de la zone pour cette connexion, créé à son premier
   * usage puis gardé sur l'état (ADR-0022 §11) — comme le routeur crée celui
   * de la route : injection, contexte de la connexion, module. Jamais N à
   * l'ouverture : une connexion qui ne lui demande rien ne le crée pas.
   *
   * @returns `null` si la classe n'est pas un contrôleur temps réel ou si sa
   *   création échoue (journalisée) — le nom se refuse alors comme inconnu.
   */
  private siblingOf(
    ctx: WebsocketContext,
    state: IRealtimeConnectionState,
    owner: object,
  ): IZoneSibling | null {
    const known = state.siblings?.get(owner);
    if (known !== undefined) return known;
    if (!isRealtimeControllerClass(owner)) return null;
    let controller: RealtimeController;
    try {
      // `owner` est une classe de contrôleur temps réel (garde ci-dessus) :
      // l'injecteur rend une instance de CETTE classe.
      const made = ctx.container
        ?.get<Injector>("injector")
        ?.instantiate<RealtimeController>(owner, ctx);
      if (made === undefined) return null;
      controller = made;
    } catch (e) {
      this.log(
        `temps réel : le contrôleur ${owner.name} de la zone n'a pas pu être ` +
          `créé pour cette connexion — ses canaux, actions et entrées y sont ` +
          `refusés : ${e instanceof Error ? e.message : String(e)}`,
        "ERROR",
      );
      return null;
    }
    const module = owner.prototype.module;
    if (module !== undefined) controller.module = module;
    controller._decoratedChannels = getRealtimeChannels(controller);
    const sibling: IZoneSibling = { controller, actions: null, inbound: null };
    (state.siblings ??= new Map<object, IZoneSibling>()).set(owner, sibling);
    return sibling;
  }

  /**
   * Le contrôleur qui sert `channel` pour cette connexion : celui de la route
   * s'il le déclare (nom exact), sinon celui de la zone qui le déclare
   * exactement, sinon celui de la route s'il a une surcharge ou un motif qui
   * le couvre, sinon celui de la zone dont un motif le couvre. Au `subscribe`
   * seulement, et seulement quand la zone en compte plusieurs.
   *
   * @returns l'autre contrôleur qui sert le canal, ou `null` : celui-ci.
   */
  private channelServer(
    ctx: WebsocketContext,
    state: IRealtimeConnectionState,
    channel: string,
  ): RealtimeController | null {
    const view = state.zone;
    if (view === null || this._decoratedChannels?.[channel] !== undefined)
      return null;
    const exact = view.share.channels.get(channel);
    if (exact !== undefined && exact !== this.constructor)
      return this.siblingOf(ctx, state, exact)?.controller ?? null;
    if (
      this.createRealtimeChannel !== BASE_CREATE_CHANNEL ||
      patternChannelFactory(this, this._decoratedChannels, channel) !== null
    )
      return null;
    const owner = view.share.patternOwner(channel);
    if (owner !== undefined && owner !== this.constructor)
      return this.siblingOf(ctx, state, owner)?.controller ?? null;
    return null;
  }

  /**
   * L'action d'un AUTRE contrôleur de la zone, demandée par le pair au premier
   * appel d'un nom qu'il ne connaît pas — puis enregistrée par lui. La trame a
   * déjà passé le verrou (`beforeDispatch`) : la règle du nom est globale.
   */
  private zoneAction(
    ctx: WebsocketContext,
    method: string,
  ): RpcCallHandler | undefined {
    const state = ctx.__nfRealtime;
    if (state === undefined) return undefined;
    const owner = state.zone?.share.actions.get(method);
    if (owner === undefined || owner === this.constructor) return undefined;
    const sibling = this.siblingOf(ctx, state, owner);
    if (sibling === null) return undefined;
    const table = (sibling.actions ??= sibling.controller.actionTable(ctx));
    return Object.hasOwn(table, method) ? table[method] : undefined;
  }

  /**
   * L'entrée d'un AUTRE contrôleur de la zone, à sa première trame : le
   * contrôleur est créé, et TOUTES ses entrées remplacent leur sentinelle dans
   * la table de la connexion — des valeurs changent, aucune clé n'est ajoutée
   * (forme stable, cf `admittedTable`).
   */
  private zoneInbound(
    ctx: WebsocketContext,
    state: IRealtimeConnectionState,
    method: string,
  ): RealtimeInboundHandler | undefined {
    const view = state.zone;
    const inbound = state.inbound;
    if (view === null || inbound === null) return undefined;
    const owner = view.share.inbound.get(method);
    if (owner === undefined) return undefined;
    const sibling = this.siblingOf(ctx, state, owner);
    if (sibling === null) return undefined;
    const table = (sibling.inbound ??= sibling.controller.inboundTable());
    for (const name of view.foreignInbound) {
      if (
        inbound[name] !== ZONE_INBOUND ||
        view.share.inbound.get(name) !== owner ||
        !Object.hasOwn(table, name)
      )
        continue;
      const real = table[name];
      if (real !== undefined) inbound[name] = real;
    }
    const handler = inbound[method];
    return handler === ZONE_INBOUND ? undefined : handler;
  }

  /**
   * Pourquoi un canal n'a pas de producteur pour CETTE connexion — pour le
   * développeur seulement (`denyChannel` ne l'envoie pas en production).
   * Nomme les deux zones quand le canal est servi ailleurs.
   */
  private unknownChannelDetail(ctx: WebsocketContext, channel: string): string {
    const elsewhere =
      getRealtimeHub().zoneDirectory?.zoneServing(channel) ?? null;
    const here = ctx.security?.name ?? null;
    if (elsewhere !== null && elsewhere !== here)
      return (
        `« ${channel} » est servi dans la zone « ${elsewhere} », et cette ` +
        `socket est entrée par ${here === null ? "une route hors zone" : `la zone « ${here} »`} ` +
        `: une socket ne sort pas de sa zone. Ouvre une socket par une route ` +
        `de « ${elsewhere} », ou fais relayer ce qui doit traverser par le ` +
        `serveur (\`hub.listen\` puis \`hub.publish\`, ADR-0022 §11)`
      );
    return (
      `aucun producteur pour « ${channel} » dans la zone de cette route : ` +
      `vérifie l'orthographe du canal, puis qu'un ` +
      `\`@RealtimeChannel("${channel}")\` est déclaré dans un controller ` +
      `CHARGÉ dont la route WebSocket est dans la même zone (le runtime lit ` +
      `\`dist/\`, pas les sources). Un controller dont la route porte sa ` +
      `propre garde, des paramètres, ou une méthode \`initialize()\`, ne se ` +
      `lit que par SA route`
    );
  }

  /**
   * Enveloppe des actions `@RealtimeAction` dont un paramètre est décoré
   * (`@Body`, `@CurrentUser`…) : l'action reçoit ses arguments comme une route,
   * résolus par la fonction du framework et non par une copie.
   *
   * L'identité ne change PAS : un message est déjà traité dans la bulle
   * `RequestContext` du handshake (`WebsocketContext` lie son écouteur par
   * `AsyncResource.bind`), où le pare-feu a posé `user` et `token`. La bulle
   * ouverte ici HÉRITE de ce store et n'y ajoute que la charge (`body`, que
   * `@Body` lit dans l'ALS comme pour `api.request`) — une écriture
   * `RequestContext.set()` dans l'action reste ainsi propre à l'appel.
   *
   * Une action sans paramètre décoré est rendue telle quelle : rien ne change
   * pour elle, ni comportement ni coût. Les métadonnées se lisent ICI, une fois
   * par connexion. Son DERNIER paramètre, s'il n'est pas décoré, reçoit l'appel
   * en cours (`IRpcCall`) : l'action devient annulable, comme la forme nue.
   *
   * @param ctx - le contexte de la connexion
   * @returns l'enveloppe passée à {@link getRealtimeActions}
   */
  private actionParamsWrapper(ctx: WebsocketContext): RealtimeActionWrapper {
    const proto = Reflect.getPrototypeOf(this);
    return (method, propertyKey) => {
      if (proto === null) return method;
      const metas = getParamArgsMeta(proto, propertyKey);
      if (metas === null) return method;
      // L'appel en cours : le DERNIER paramètre déclaré, quand il n'est pas
      // décoré — la règle de la forme nue `(params, call)`. Lu une fois par
      // connexion ; l'enveloppe rendue en porte la marque (deux paramètres),
      // que `registerAction` lit pour choisir la variante annulable.
      const callIndex = method.length - 1;
      const declaresCall =
        callIndex >= 0 && metas.every((meta) => meta.index !== callIndex);
      const invoke = (params: unknown, call: IRpcCall | null): unknown => {
        const store: RequestContextPayload = {
          requestId: ctx.requestId,
          ...RequestContext.get(),
          body: params,
        };
        const result = RequestContext.run(store, () => {
          const args = buildContextParamArgs(
            metas,
            ctx,
            NO_ROUTE_PARAMS,
            // Une action n'a pas d'URL : `@Query` y lit un objet vide,
            // jamais la query du handshake.
            NO_ROUTE_PARAMS,
          );
          if (call !== null) args[callIndex] = call;
          return method(...args);
        });
        // Cette bulle est une COPIE du magasin de la connexion, identité
        // comprise : vider celui de la connexion ne la touche pas. Elle est
        // vidée à la fin de l'appel (#571).
        // La réaction est posée À CÔTÉ de la promesse, qui est rendue telle
        // quelle : `finally` chaînerait deux promesses de plus par appel
        // (~270 ns, `micro-store-release.mjs`), ceci n'en coûte qu'une.
        if (isPromise(result)) {
          const release = (): void => RequestContext.release(store);
          result.then(release, release);
          return result;
        }
        RequestContext.release(store);
        return result;
      };
      return declaresCall
        ? (params: unknown, call: IRpcCall): unknown => invoke(params, call)
        : (params: unknown): unknown => invoke(params, null);
    };
  }

  /**
   * Handler de la méthode RPC `api.request {path}` — le **pont socket**
   * (POC Ph.3) : résout le path porté par le message via le Router
   * (`cleanPathOverride` — l'URL de la connexion n'est jamais mutée) puis
   * exécute l'action SANS la rendre (`executeAction`) : la valeur nue est
   * enveloppée `{id, result}` par le peer — snapshot ≡ GET REST par
   * construction.
   *
   * Query : le `?…` du path invoqué est parsé ici (paires plates, clés répétées
   * → array — sémantique `qs` plate) et porté par `resolver.queryOverride`
   * (per-invocation : zéro bleed entre requêtes concurrentes de la même
   * socket). Limitation POC assumée : syntaxe nested `a[b]=c` non supportée
   * par le pont (doc §11 — le parse complet du transport HTTP n'est pas
   * mutualisé tant que Ph.6 n'a pas tranché).
   *
   * Erreurs → {@link RpcError} (`data.status` = statut HTTP équivalent) :
   * `-32602` params invalides, 404 path inconnu, 408 timeout d'action… Un
   * `Retry-After` posé par l'action part en `data.retryAfter` (secondes).
   * Tout autre throw de l'action reste opaque (`-32603`, Zero Trust).
   */
  private async invokeApiRequest(
    ctx: WebsocketContext,
    params: unknown,
    token: IRealtimeToken,
  ): Promise<unknown> {
    const p = isRecord(params) ? params : undefined;
    const path = p?.path;
    if (typeof path !== "string" || path.charCodeAt(0) !== 47 /* "/" */) {
      throw new RpcError(
        "api.request: params.path invalide",
        JsonRpcError.INVALID_PARAMS,
      );
    }
    // Méthode HTTP LOGIQUE de l'invocation. Défaut "GET" = lecture (forme
    // historique du pont, snapshot ≡ GET REST). Une MUTATION déclare sa méthode
    // → exigée EN PLUS du transport WEBSOCKET au resolve (`methodOverride`), pour
    // lever l'ambiguïté GET-via-WS / POST-via-WS sur un même chemin. La sécurité
    // d'écriture (clé d'idempotence requise, dédup) est portée par le data plane
    // admin (`AdminApiController`) — le pont ne fait que router + transporter.
    const method =
      typeof p?.method === "string" ? p.method.toUpperCase() : "GET";
    if (
      method !== "GET" &&
      method !== "POST" &&
      method !== "PUT" &&
      method !== "PATCH" &&
      method !== "DELETE"
    ) {
      throw new RpcError(
        `api.request: méthode ${method} non supportée`,
        JsonRpcError.INVALID_PARAMS,
      );
    }
    // `ctx.router` est typé par le contrat de `@nodefony/http` ; le service est
    // le Router de `@nodefony/framework`, dont on lit ici des membres propres.
    // La garde rétrécit sans conversion ; un routeur absent ou étranger au
    // framework rend la même erreur, au lieu d'échouer plus loin.
    const router = ctx.router;
    if (!isFrameworkRouter(router)) {
      throw new RpcError(
        "api.request: router indisponible",
        JsonRpcServerError.DEFAULT,
        {
          status: 500,
        },
      );
    }
    // Le chemin INVOQUÉ, mis dans la forme que la porte HTTP donne au routeur :
    // parse WHATWG (dot-segments, `\` replié, percent-encoding) puis barres
    // finales retirées (`Route.cleanPathname`). Sans cela, la même chaîne
    // routait différemment selon le transport — `/x/` : 200 en HTTP, 404 ici.
    const target = parseRequestTarget(path);
    if (target === null) {
      throw new RpcError(
        "api.request: params.path invalide",
        JsonRpcError.INVALID_PARAMS,
      );
    }
    const pathname = stripTrailingSlashes(target.pathname);
    // RADIOGRAPHIE de la porte socket — profil de CETTE invocation. Le contexte
    // WS vit pour la CONNEXION : ses phases et son requestId ne peuvent pas
    // décrire une frame parmi N (timeline cumulative). Le profil naît ici, voyage
    // dans l'ALS (seul canal déjà per-invocation, traversé par le Resolver, le
    // controller et les adapters ORM) et se collecte au retour. `null` en prod
    // (ni profiler ni timing) → zéro allocation sur le hot path realtime.
    const frame = ctx.beginFrame(method, path);
    // Le magasin de CETTE invocation, relâché à la sortie quelle qu'elle soit.
    let store: RequestContextPayload | null = null;
    // Capture de rendu per-invocation : une action user peut répondre par un
    // RENDU (`renderJson`/`renderView`) au lieu d'une valeur nue. Sans le sink,
    // `context.send()` écrirait une frame NUE hors protocole ET le retour
    // (`WebsocketResponse`, circulaire via `context`) casserait le stringify de
    // l'enveloppe peer (unhandledRejection + timeout client silencieux — bug
    // vécu au Playground). Le sink vit dans l'ALS → zéro bleed entre frames
    // concurrentes de la même socket. Déclaré HORS du `try` : le refus y lit
    // l'attente (`Retry-After`) que l'action a posée.
    const renderSink: NonNullable<RequestContextPayload["renderSink"]> = {};
    try {
      // J8 — le contexte de requête (ALS) de l'invocation. Le peer reçoit ses
      // frames via le transport (HORS de la bulle ALS du handshake), donc SANS
      // ce `run` la garde @IsGranted (Resolver) lirait `token = undefined` →
      // 403, même pour un client légitime. On pose le token DU PEER (résolu au
      // handshake, figé O(1) via WeakMap, lié à CETTE connexion → zéro
      // confusion d'identité) + l'IUser (seam neutre `getAttribute("user")`)
      // pour @CurrentUser. La bulle s'ouvre dès la frame, AVANT la résolution :
      // la correspondance de route et la re-validation d'identité journalisent
      // ainsi sous l'identifiant de la frame, celui que la page de trace
      // cherche (#649). Coût : 1 `run` (~50-100 ns) + 1 objet littéral,
      // UNIQUEMENT sur api.request (jamais sur publish/subscribe/notify → le
      // hot-path temps réel reste intact).
      const frameStore: RequestContextPayload = {
        // L'identifiant du PROFIL de cette frame (`<connexion>.<n>`) quand il
        // existe : c'est lui que les journaux de l'invocation portent, donc lui
        // que la page de trace retrouve. Sans profil (prod), celui de la
        // connexion — aucune chaîne de plus sur le chemin temps réel.
        requestId: frame?.requestId ?? ctx.requestId,
        scheme: ctx.scheme,
        token,
        user: token.getAttribute("user"),
        // V4.1 — contexte transport dans l'ALS (controllers singleton data plane).
        context: ctx,
        // Le résolveur de CET appel, posé dès qu'il est connu : un contrôleur
        // singleton y lit la route et la query du chemin INVOQUÉ.
        // `ctx.resolver`, lui, reste celui de la connexion — partagé par tous
        // ses messages. Posé dans cette charge (une bulle par appel), jamais
        // par `RequestContext.set` : deux appels concurrents de la même socket
        // ne se voient pas.
        resolver: undefined,
        // Le scope de la CONNEXION, pour `RequestContext.getScope()`. Un
        // `instanceof` et non un cast : sans conteneur de kernel,
        // `ctx.container` est un Container RACINE, que getScope() ne doit
        // jamais rendre — une écriture y fuirait vers toutes les requêtes.
        scope: ctx.container instanceof Scope ? ctx.container : undefined,
        // Mutation : corps + clé d'idempotence portés par l'ALS (pas de corps
        // HTTP parsé en WS) → lus par `AdminApiController.buildRequest`. Absents
        // pour un GET (`p?.body === undefined` → fallback sur le corps HTTP, vide).
        body: p?.body,
        idempotencyKey:
          typeof p?.idempotencyKey === "string" ? p.idempotencyKey : undefined,
        renderSink,
        // Radiographie : le profil de la frame (phases émises par le Resolver
        // et le Controller) + son buffer SQL. Le kernel refusait ce buffer au
        // handshake — il aurait cumulé N messages ; per-invocation, il est exact.
        invocation: frame ?? undefined,
        queries: frame?.profilerQueries ?? undefined,
      };
      store = frameStore;
      const result = await RequestContext.run(frameStore, async () => {
        frame?.phaseStart("resolve");
        let resolver: ReturnType<typeof router.resolve>;
        try {
          // La méthode LOGIQUE est toujours transmise, GET compris : sans elle,
          // un GET atteignait la première route WEBSOCKET du chemin — une
          // action POST voisine aussi, porte `@Idempotent` contournée.
          resolver = router.resolve(ctx, pathname, method);
        } finally {
          frame?.phaseEnd("resolve");
        }
        if (!resolver.resolve) {
          throw new RpcError(
            `api.request: not found ${pathname}`,
            JsonRpcServerError.DEFAULT,
            {
              status: 404,
            },
          );
        }
        // Route / controller / action du profil — lus par le Profiler au retour.
        if (frame) frame.resolver = resolver;
        frameStore.resolver = resolver;
        if (target.search.length > 1) {
          const sp = new URLSearchParams(target.search.slice(1));
          const query: Record<string, string | string[]> = {};
          for (const [k, v] of sp) {
            // Comme la porte HTTP (`qs`, `allowPrototypes: false`) : une clé du
            // prototype (`constructor`, `__proto__`) est ignorée — sinon elle
            // lirait `Object` et réécrirait le prototype de la query.
            if (Object.hasOwn(Object.prototype, k)) continue;
            const prev = query[k];
            if (prev === undefined) query[k] = v;
            else if (Array.isArray(prev)) prev.push(v);
            else query[k] = [prev, v];
          }
          resolver.queryOverride = query;
        }
        // 🔒 ZERO TRUST — re-valider l'identité figée au handshake AVANT l'action
        // data plane. Une WebSocket est un SINGLETON partagé qui SURVIT à sa session :
        // après une déconnexion admin puis la connexion d'un autre compte sur le même
        // navigateur, le token resterait « admin » → un GET data plane rejouerait avec
        // l'identité périmée (élévation de privilège). `isValid()` re-lit la source
        // (session BFF) ; périmée/changée → 401. Le client (ApiClient) bascule alors
        // en fetch HTTP (cookie courant) = réponse de référence. Optionnel (anonyme/
        // JWT n'en ont pas) ; payé SEULEMENT ici, jamais sur publish/subscribe.
        // Phase `identity` : c'est une LECTURE DE STORE (session BFF) — la sonde la
        // montre pour ce qu'elle est, un vrai coût de la porte socket.
        if (token.isValid) {
          let valid: boolean;
          frame?.phaseStart("identity");
          try {
            valid = await token.isValid();
            // Le compte lui-même, relu seulement ici : une action data plane
            // vaut une requête HTTP, qui relit le compte à chaque appel.
            if (valid && token.confirmAccount) {
              valid = await token.confirmAccount();
            }
          } catch {
            valid = false; // fail-closed : une re-validation qui throw = refus
          } finally {
            frame?.phaseEnd("identity");
          }
          if (!valid) {
            throw new RpcError(
              "api.request: identité de session expirée ou invalide",
              JsonRpcServerError.DEFAULT,
              { status: 401 },
            );
          }
        }
        frame?.phaseStart("action");
        try {
          // `reload = true` : le container de la connexion porte CE hub sous
          // "controller" — sans reload, l'action serait cherchée sur la mauvaise
          // instance (seam découvert au POC Ph.1). Singleton-safe (cache Router).
          // `executeActionGuarded` (PAS `executeAction` nu) : il porte la porte
          // d'idempotence `@Idempotent` (mutations — la méthode logique voyage
          // dans `resolver.methodOverride`) SANS rendre sur le transport ;
          // l'appel nu la court-circuitait → un rejeu `socket.post` créait un
          // DOUBLON, et `callController` enverrait la réponse une 2ᵉ fois.
          const { result: actionResult } = await resolver.executeActionGuarded(
            undefined,
            true,
          );
          // L'action peut retourner un thenable — `await` le déballe ; une valeur
          // nue passe sans promesse de plus.
          const raw: unknown = await actionResult;
          // L'action a RENDU (sink alimenté) → le rendu EST la réponse : on le
          // sert en `result` (re-parsé si JSON — `renderJson` a déjà stringifié,
          // le peer re-stringifie l'enveloppe). Le retour de `renderJson` (la
          // `WebsocketResponse`) est ignoré : non sérialisable par construction.
          if (renderSink.body !== undefined) {
            const text = Buffer.isBuffer(renderSink.body)
              ? renderSink.body.toString("utf8")
              : renderSink.body;
            let body: unknown;
            try {
              body = JSON.parse(text) as unknown;
            } catch {
              body = text; // rendu non-JSON (HTML/texte) → servi brut
            }
            // Un rendu en échec (`renderJson(corps, 404)`) est un REFUS, pas un
            // succès : exposé comme une erreur à statut, symétrie d'un `fetch`
            // dont `ok` est faux. Même forme que le data plane d'admin
            // (`AdminApiController.dispatch`) : `data.status` + `data.body`.
            const status = renderSink.status;
            if (status !== undefined && status >= 400) {
              const error = isRecord(body) ? body.error : undefined;
              throw new RpcError(
                typeof error === "string"
                  ? error
                  : `api.request: HTTP ${status}`,
                JsonRpcServerError.DEFAULT,
                { status, body },
              );
            }
            return body;
          }
          return raw;
        } finally {
          frame?.phaseEnd("action");
        }
      });
      frame?.finish(200);
      // Le client repart avec l'identifiant du profil de SA frame (dev) — le
      // `result` reste la valeur nue (snapshot ≡ GET REST). Hors profiling :
      // valeur nue, aucune enveloppe, aucun octet de plus sur le fil. Une frame
      // ouverte par le seul timing (outillage non profilé) n'a pas de profil à
      // lire : annoncer son id ferait chercher un 404.
      return frame?.profiled
        ? new RpcEnvelope(result, { requestId: frame.requestId })
        : result;
    } catch (e) {
      // Un refus est une RÉPONSE, pas une panne : le statut HTTP-équivalent est
      // exposé (`data.status`) comme le ferait un `fetch`, et l'id du profil avec
      // — c'est le cas le plus pédagogique du Playground (« refusé ICI, par ÇA »).
      // Une erreur non HTTP-like reste OPAQUE (`-32603`, Zero Trust) : elle n'est
      // pas ré-emballée, seul le profil serveur la garde.
      const status = httpStatusOfFrameError(e);
      frame?.finish(status ?? 500, e);
      throw toFrameRpcError(
        e,
        status,
        frame?.profiled ? frame.requestId : undefined,
        status === null ? null : retryAfterSeconds(renderSink.retryAfter),
      );
    } finally {
      // L'appel est fini : son magasin porte encore le jeton, l'identité et
      // le corps — un travail détaché de l'action les garderait (#571).
      if (store !== null) RequestContext.release(store);
      ctx.collectFrame(frame);
    }
  }

  /** Désabonne la connexion d'un canal (le hub dispose le provider au dernier abonné). */
  private stopChannel(ctx: WebsocketContext, channel?: string): void {
    if (!channel) return;
    const state = ctx.__nfRealtime;
    if (!state) return;
    if (this.leaveChannel(state, channel)) {
      this.log(`WS unsubscribe → ${channel}`, "DEBUG");
      return;
    }
    // Pas encore ouvert : s'il attend son admission, son verdict sera jeté —
    // et une imposition en attente sur ce canal échoue (le client l'a quitté).
    state.admission?.cancel(channel);
    state.connection?.settleImposed(channel, false);
  }
}

/**
 * La fabrique par défaut de la base (`null` partout) : une classe qui la garde
 * ne surcharge pas `createRealtimeChannel`, et ses motifs décorés servent alors
 * les noms qu'ils couvrent. Lue une fois, comparée par référence au `subscribe`.
 */
const BASE_CREATE_CHANNEL: unknown = Reflect.get(
  RealtimeController.prototype,
  "createRealtimeChannel",
);

/**
 * Une frame JSON-RPC porte-t-elle un `id` — réponse ou requête, jamais une
 * notification ? Même règle que `isNotification` du cœur (`id` absent), sur une
 * frame non typée.
 */
function carriesId(frame: unknown): boolean {
  return (
    typeof frame === "object" &&
    frame !== null &&
    Reflect.get(frame, "id") !== undefined
  );
}

/**
 * Construit un {@link IRealtimeHandshake} immuable depuis le `WebsocketContext`
 * de @nodefony/http — DTO neutre passé aux authenticators réseau (zéro
 * dépendance security/http côté contrat). Cold path (1× par upgrade).
 *
 * - `cookies` est aplati en `Map<string, string>` (Context expose
 *   `Record<string, Cookie>` — on ne garde que `name → value`, les options
 *   path/domain/expires ne sont pas utiles à l'authenticator).
 * - `protocols` : la liste des sous-protocoles annoncés (`Sec-WebSocket-Protocol`,
 *   csv séparé virgule selon RFC 6455 §4.1).
 */
/**
 * Les sous-protocoles offerts au handshake (`Sec-WebSocket-Protocol`, liste
 * séparée par des virgules, RFC 6455 §4.1), dans l'ordre de préférence du
 * client — la lecture unique du DTO du handshake et de la négociation du codec.
 *
 * @param raw - l'en-tête tel que Node le rend : chaîne, liste, ou absent.
 * @returns les noms, sans espaces ni entrées vides ; `[]` sans en-tête.
 */
function offeredSubprotocols(raw: string | string[] | undefined): string[] {
  if (raw === undefined) return [];
  const values =
    typeof raw === "string" ? raw.split(",") : raw.flatMap((p) => p.split(","));
  return values.map((x) => x.trim()).filter((x) => x.length > 0);
}

function buildHandshakeFromContext(ctx: WebsocketContext): IRealtimeHandshake {
  const req = ctx.request;
  const headers: Record<string, string | string[] | undefined> =
    req?.headers ?? {};

  // Cookies → Map<string, string> (le Context expose un Record<name, Cookie>).
  const cookies = new Map<string, string>();
  const rawCookies = ctx.cookies;
  for (const name in rawCookies) {
    const c = rawCookies[name];
    if (c && typeof c.value === "string") cookies.set(name, c.value);
  }

  const protocols = offeredSubprotocols(headers["sec-websocket-protocol"]);

  return {
    headers,
    cookies,
    // CONTRAT IRealtimeHandshake.url = **pathname + query** (ce que matchent les
    // matchers d'authenticator, comme `firewall.matchPath` côté HTTP). Or
    // `WebsocketContext.url` est l'URL ABSOLUE (`wss://host:port/path?q`) → on
    // extrait le path, sinon un matcher `^/nodefony/…` ne matcherait jamais une
    // URL préfixée du scheme (bug J3b : authenticator de zone jamais résolu).
    url: handshakePath(ctx),
    remoteAddress: ctx.remoteAddress ?? "",
    origin: ctx.origin && ctx.origin.length > 0 ? ctx.origin : undefined,
    protocols,
  };
}

/**
 * Extrait le **path** (pathname + query) de l'URL du handshake. `WebsocketContext.url`
 * est absolue (`url.format(wsUrl)`) ; un path relatif (tests/clients legacy) est
 * conservé tel quel. Jamais throw (cold path, 1× par upgrade).
 */
function handshakePath(ctx: WebsocketContext): string {
  const raw: unknown = ctx.url;
  if (typeof raw !== "string" || raw.length === 0) return "/";
  try {
    const u = new URL(raw); // URL absolue → pathname + search
    return u.pathname + u.search;
  } catch {
    return raw.charCodeAt(0) === 47 /* "/" */ ? raw : "/";
  }
}

export default RealtimeController;
