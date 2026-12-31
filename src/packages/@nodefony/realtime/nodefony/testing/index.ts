/**
 * `@nodefony/realtime/testing` — **harnais de test d'un controller temps réel**.
 *
 * Écrire un test de socket demandait jusqu'ici une centaine de lignes de
 * plomberie FRAMEWORK avant la première assertion : un faux `ContextType` qui ne
 * fournit que ce que la base touche, un pont vers `handleRealtime` (qui est
 * `protected`), la remise à zéro du hub — singleton par process — entre deux
 * cas, et la pose d'une identité au handshake. Cette plomberie se périme au
 * premier changement de signature de la base ; recopiée dans chaque application,
 * elle y aurait vieilli sans que personne ne le sache. Elle vit donc ICI, avec
 * le code dont elle dépend.
 *
 * Le harnais pilote le **côté serveur** : il injecte des frames JSON-RPC 2.0
 * telles qu'un client les enverrait, et lit celles qui sortent. Il n'embarque
 * PAS `NodefonySocket` — le client est un artefact navigateur du cœur, et le
 * tirer ici le ferait entrer dans le paquet serveur publié. Ce qu'on veut
 * prouver d'un controller (ses canaux, ses actions, son plein-duplex, son
 * nettoyage) s'observe entièrement aux frames.
 *
 * ```ts
 * import { createRealtimeHarness } from "@nodefony/realtime/testing";
 *
 * const h = createRealtimeHarness((ctx) => new ChatController(ctx));
 * await h.connect();
 * await h.subscribe("chat:ticker");
 * expect(h.messages("chat:ticker")).to.have.length.greaterThan(0);
 * h.dispose();
 * ```
 *
 * @packageDocumentation
 */
import {
  IDENTITY_DEAD_CLOSE_CODE,
  ORIGIN_REFUSED_CLOSE_CODE,
  RequestContext,
  type Pdu,
  type IChannelAdmission,
  type IRealtimeDenied,
} from "nodefony";

/** Motif d'un refus, lu sur le contrat du protocole lui-même. */
type DeniedReason = IRealtimeDenied["reason"];
import type { ContextType } from "@nodefony/http";
import {
  HANDSHAKE_FAILED_LOG,
  type RealtimeController,
} from "../src/server/RealtimeController";
import { isRecord } from "../src/guards";
import {
  createAdmissionResolver,
  registerControllerPolicies,
} from "../src/server/channelPolicyRegistry";
import {
  getRealtimeHub,
  type RealtimeHub,
  type FrameAuthorizer,
} from "../src/server/RealtimeHub";
import type { IRealtimeToken } from "../interfaces/IRealtimeToken";
import type { IRealtimeAuthenticator } from "../interfaces/IRealtimeAuthenticator";

/** `readyState` d'une connexion WebSocket ouverte (`ws` / DOM). */
const OPEN = 1;

/**
 * Frame JSON-RPC 2.0 telle qu'elle circule sur la socket, dans les deux sens.
 *
 * Volontairement permissive : un test lit `method`, `params`, `result` ou
 * `error` selon ce qu'il éprouve, et le harnais ne présume pas de la forme du
 * métier transporté.
 */
export interface IRealtimeFrame {
  readonly jsonrpc?: string;
  readonly id?: number | string;
  readonly method?: string;
  readonly params?: unknown;
  readonly result?: unknown;
  readonly error?: { code: number; message: string; data?: unknown };
}

/** Fermeture demandée par le serveur (code RFC 6455 + raison). */
export interface IHarnessClose {
  readonly code?: number | undefined;
  readonly reason?: string | undefined;
}

/**
 * Refus d'abonnement notifié au client (`realtime:denied`) — le contrat de
 * protocole lui-même, en lecture seule. Le recopier ici le ferait diverger : un
 * motif ajouté au protocole doit apparaître dans le banc sans qu'on y pense.
 */
export type IHarnessDenied = Readonly<IRealtimeDenied>;

/** Écart au décor par défaut du harnais. */
export interface IRealtimeHarnessOptions {
  /**
   * URL de la connexion, telle que la verraient les matchers d'authenticator
   * (seam #3). Défaut `/realtime`.
   */
  readonly url?: string;
  /** `Origin` du handshake — ce que juge la politique CSRF (seam #4). Défaut `""`. */
  readonly origin?: string;
  /** En-têtes de la requête d'upgrade. */
  readonly headers?: Record<string, string | undefined>;
  /** Cookies de la requête d'upgrade, à la forme du contexte HTTP. */
  readonly cookies?: Record<string, { value: string }>;
  /**
   * Identité posée au handshake (seam #2). Sans elle, la base pose le token
   * anonyme — c'est le repli Zero Trust, et c'est ce qu'il faut pour éprouver
   * qu'un canal refuse un visiteur non identifié.
   */
  readonly identity?: IRealtimeToken;
  /**
   * Verrou de frame (seam #1). Neutre par construction : `@nodefony/realtime`
   * ne connaît pas `@nodefony/security`. Une application qui charge la sécurité
   * passe ici `createTestFrameAuthorizer(getRealtimeHub())` de
   * `@nodefony/security/testing` — le verrou du pare-feu, jamais une copie —
   * pour éprouver une politique de canal ou une action gardée par rôle. Sans
   * lui, une `policy` déclarée n'est appliquée par personne, exactement comme
   * au runtime.
   */
  readonly frameAuthorizer?: FrameAuthorizer;
  /**
   * Remet le hub à zéro à la création (défaut `true`). Le hub est un singleton
   * par process : sans ce reset, un canal ouvert par un cas précédent fausse le
   * suivant. Passer `false` pour monter deux connexions sur le MÊME hub — c'est
   * ainsi qu'on éprouve un fan-out.
   */
  readonly resetHub?: boolean;
  /**
   * Les classes d'admission du controller (`@RealtimeChannel(nom, { allow:
   * MaClasse })`), déjà construites avec leurs services. En production, le
   * démarrage les résout dans le conteneur ; le harnais n'a pas de noyau, et
   * sans elles une politique qui désigne une classe est REFUSÉE à la poignée de
   * main. Les passer ici les inscrit par le même chemin que le démarrage, gardes
   * comprises (`@injectable`, singleton, méthode `allow`). Le test construit
   * ainsi l'admission avec le MÊME service que le controller.
   */
  readonly admissions?: readonly IChannelAdmission[];
}

/**
 * Vue de test d'un controller temps réel connecté : ce qu'il a reçu, ce qu'il a
 * émis, et de quoi le piloter frame par frame.
 *
 * @typeParam C - le type du controller éprouvé, rendu tel quel par `controller`.
 */
export interface IRealtimeHarness<C extends RealtimeController> {
  /** L'instance éprouvée, du type rendu par la fabrique. */
  readonly controller: C;
  /** Le hub du process — pour poser une politique de canal ou lire une sonde. */
  readonly hub: RealtimeHub;
  /** Toutes les frames sorties, dans l'ordre d'émission. */
  readonly received: readonly IRealtimeFrame[];
  /** Les fermetures demandées par le serveur (un refus d'Origin y laisse 4003). */
  readonly closes: readonly IHarnessClose[];
  /**
   * Les avertissements de plateforme émis DEPUIS le handshake — dont celui qui
   * dit qu'un canal servi dynamiquement ne porte aucune politique.
   */
  readonly notices: readonly string[];
  /**
   * Ouvre la socket (message `null` → `realtime:welcome`).
   *
   * @returns la frame de bienvenue — elle annonce les canaux, les méthodes et
   *   l'identité retenue.
   * @throws Si aucun welcome n'arrive (Origin refusée, authentification en
   *   échec) : lire `closes` pour en connaître la cause.
   */
  connect(): Promise<IRealtimeFrame>;
  /**
   * Demande un canal, comme le ferait un client, et attend la réponse du
   * serveur (acquittement `realtime:subscribed` ou refus `realtime:denied`).
   */
  subscribe(channel: string): Promise<void>;
  /** Rend un canal — le provider est disposé au dernier abonné. */
  unsubscribe(channel: string): Promise<void>;
  /**
   * Appelle une action (requête → réponse), appariée par identifiant.
   *
   * @returns le `result` de l'action.
   * @throws L'erreur JSON-RPC rendue ; « aucune réponse » si rien n'arrive en
   *   4 s, ou dès que la connexion se ferme.
   */
  call<T = unknown>(method: string, params?: unknown): Promise<T>;
  /** Envoie une notification cliente (plein-duplex entrant). */
  notify(method: string, params?: unknown): Promise<void>;
  /** Injecte une frame brute — pour éprouver un protocole malformé. */
  send(frame: Record<string, unknown>): Promise<void>;
  /** Les charges utiles reçues sur un canal, dans l'ordre. */
  messages(channel: string): readonly unknown[];
  /** Les refus d'abonnement notifiés (`realtime:denied`). */
  denials(): readonly IHarnessDenied[];
  /** Les canaux dont l'abonnement a été acquitté (`realtime:subscribed`), dans l'ordre. */
  subscriptions(): readonly string[];
  /** Ferme la socket côté client : la base dispose alors tous ses providers. */
  close(): void;
  /** `close()` puis remise à zéro du hub. À appeler en fin de cas. */
  dispose(): void;
}

/** Laisse tourner les microtâches et les timers immédiats. */
const tick = (): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, 0));

/**
 * Borne d'une attente. Sous les 5 s qu'un lanceur de tests laisse par défaut à
 * un cas : c'est l'erreur du harnais, qui nomme l'action, que l'on lit.
 */
const REPLY_TIMEOUT_MS = 4_000;

/** Horloge RÉELLE, prise avant qu'un test ne pose de fausses minuteries. */
const now = performance.now.bind(performance);

/**
 * Attend qu'une condition devienne vraie, en bornant l'attente en TEMPS.
 *
 * Les chemins du controller mêlent synchrone (refus d'Origin) et asynchrone
 * (authentification, action `async`) : un nombre de tours de boucle dure
 * quelques dizaines de millisecondes, moins qu'une base ou un agent sur une
 * machine lente. La condition doit donc aussi devenir vraie quand plus aucune
 * réponse ne peut venir, sinon l'appelant paie la borne entière.
 */
async function waitFor(predicate: () => boolean): Promise<void> {
  const deadline = now() + REPLY_TIMEOUT_MS;
  while (!predicate() && now() < deadline) await tick();
}

/**
 * Motifs de refus du protocole, rendus exhaustifs par le compilateur : un motif
 * ajouté à `IRealtimeDenied.reason` casse la compilation ICI, au lieu de faire
 * lever le harnais sur un refus légitime.
 */
const DENIED_REASONS = {
  forbidden: true,
  limit: true,
  unknown: true,
  unavailable: true,
} as const satisfies Record<DeniedReason, true>;

function isDeniedReason(reason: string): reason is DeniedReason {
  return Object.hasOwn(DENIED_REASONS, reason);
}

/** Erreur JSON-RPC 2.0 (§5.1) d'une trame, ou `null` si sa forme est fausse. */
function readRpcError(error: unknown): IRealtimeFrame["error"] | null {
  if (
    !isRecord(error) ||
    typeof error.code !== "number" ||
    typeof error.message !== "string"
  ) {
    return null;
  }
  return Object.hasOwn(error, "data")
    ? { code: error.code, message: error.message, data: error.data }
    : { code: error.code, message: error.message };
}

/**
 * Lit une trame émise par le contrôleur sous test. Une trame dont un champ a
 * la mauvaise forme LÈVE : c'est un défaut du contrôleur, que le test doit
 * voir, pas une donnée à écarter.
 */
function readFrame(data: string): IRealtimeFrame {
  const value: unknown = JSON.parse(data);
  const fault = (): Error =>
    new Error(
      `createRealtimeHarness: trame JSON-RPC malformée émise — ${data}`,
    );
  if (!isRecord(value)) throw fault();
  const { jsonrpc, id, method } = value;
  if (jsonrpc !== undefined && typeof jsonrpc !== "string") throw fault();
  if (id !== undefined && typeof id !== "number" && typeof id !== "string") {
    throw fault();
  }
  if (method !== undefined && typeof method !== "string") throw fault();
  const error = Object.hasOwn(value, "error")
    ? readRpcError(value.error)
    : undefined;
  if (error === null) throw fault();
  return {
    ...(jsonrpc === undefined ? {} : { jsonrpc }),
    ...(id === undefined ? {} : { id }),
    ...(method === undefined ? {} : { method }),
    ...(Object.hasOwn(value, "params") ? { params: value.params } : {}),
    ...(Object.hasOwn(value, "result") ? { result: value.result } : {}),
    ...(error === undefined ? {} : { error }),
  };
}

/** Lit le `params` d'un `realtime:denied` — lève si le contrôleur l'a mal formé. */
function readDenied(params: unknown): IHarnessDenied {
  if (
    isRecord(params) &&
    typeof params.channel === "string" &&
    typeof params.reason === "string" &&
    isDeniedReason(params.reason) &&
    (params.detail === undefined || typeof params.detail === "string")
  ) {
    return params.detail === undefined
      ? { channel: params.channel, reason: params.reason }
      : {
          channel: params.channel,
          reason: params.reason,
          detail: params.detail,
        };
  }
  throw new Error(
    `createRealtimeHarness: realtime:denied malformé — ${JSON.stringify(params)}`,
  );
}

/** Le point d'entrée du protocole, que la base garde `protected`. */
interface IRealtimeControllerBridge {
  handleRealtime(message: string | Buffer | null): void;
}

/** Compteur des vhosts de harnais — un par harnais à identité, jamais réutilisé. */
let harnessCount = 0;

/**
 * Monte un controller temps réel sur une fausse connexion et rend de quoi le
 * piloter.
 *
 * La fabrique reçoit le contexte à passer au constructeur : c'est la seule
 * chose que le harnais ne peut pas deviner, puisque le nom du service et les
 * dépendances injectées appartiennent au controller.
 *
 * @param create  - construit le controller à partir du contexte fourni.
 * @param options - écarts au décor par défaut (identité, Origin, verrou…).
 * @returns le harnais, prêt pour `connect()`.
 */
export function createRealtimeHarness<C extends RealtimeController>(
  create: (context: ContextType) => C,
  options: IRealtimeHarnessOptions = {},
): IRealtimeHarness<C> {
  const hub = getRealtimeHub();
  if (options.resetHub !== false) hub.clear();

  // Chaque harnais à identité capture SES poignées de main par un vhost qui
  // lui est propre : le hub retient le PREMIER authentificateur qui matche, et
  // un motif commun (`/.*/`) donnait l'identité du premier harnais à toutes les
  // connexions d'un hub partagé (`resetHub: false`) — deux comptes devenaient un.
  let headers = options.headers ?? {};
  if (options.identity !== undefined) {
    const token = options.identity;
    const host = headers["host"] ?? `harness-${++harnessCount}.invalid`;
    headers = { ...headers, host };
    const authenticator: IRealtimeAuthenticator = {
      name: "harness",
      supports: () => true,
      authenticate: () => Promise.resolve(token),
    };
    hub.useAuthenticator({ pattern: /.*/u, host }, authenticator);
  }
  if (options.frameAuthorizer !== undefined) {
    hub.setFrameAuthorizer(options.frameAuthorizer);
  }

  const url = options.url ?? "/realtime";
  const received: IRealtimeFrame[] = [];
  const closes: IHarnessClose[] = [];
  const notices: string[] = [];
  const onFinish: (() => void)[] = [];
  let closed = false;

  // Faux Context : ne fournit QUE ce que la base touche — la connexion brute,
  // `once("onFinish")` pour le nettoyage, et de quoi bâtir le handshake. Le
  // reste (container, journal) est créé par `Service` quand il est absent.
  const connection = {
    readyState: OPEN,
    send: (data: string, cb?: (err?: Error) => void): void => {
      received.push(readFrame(data));
      cb?.();
    },
    close: (code?: number, reason?: string): void => {
      closes.push({ code, reason });
    },
  };
  const context = {
    type: "websocket",
    // Production : aucune trace sortante, le chemin d'écriture le plus court.
    outboundTracer: () => null,
    connection,
    once: (event: string, fn: () => void): void => {
      // Tous gardés, comme le vrai contexte : le controller pose le sien, la
      // plateforme aussi — n'en retenir qu'un ferait disparaître l'autre.
      if (event === "onFinish") onFinish.push(fn);
    },
    request: { headers, url },
    cookies: options.cookies ?? {},
    url,
    remoteAddress: "127.0.0.1",
    origin: options.origin ?? "",
  };

  // Conversion ASSUMÉE (#573) — harnais de test : faux contexte réduit à ce que la base touche.
  const controller = create(context as unknown as ContextType);
  // Inscrites AVANT la poignée de main, qui ne repassera pas sur une classe
  // déjà inscrite : une admission absente lève ici, en la nommant.
  const admissions = options.admissions;
  if (admissions !== undefined) {
    registerControllerPolicies(
      hub,
      controller.constructor,
      createAdmissionResolver(
        (_key, admissionClass) =>
          admissions.find((admission) => admission instanceof admissionClass),
        () => {},
      ),
    );
  }
  // `handleRealtime` est `protected` : la route générée l'appelle depuis la
  // sous-classe. Un test n'a pas cette position — le pont est absorbé ici, une
  // fois, plutôt que recopié dans chaque application.
  // Conversion ASSUMÉE (#573) — harnais de test : accès au point d'entrée `protected`.
  const bridge = controller as unknown as IRealtimeControllerBridge;

  let nextId = 1;

  // En production, chaque message est traité DANS la bulle `RequestContext` du
  // handshake (`WebsocketContext` lie son écouteur par `AsyncResource.bind`),
  // où le pare-feu a posé l'utilisateur et le jeton. Le harnais la reproduit :
  // sans elle, `RequestContext.getUser()` et `@CurrentUser` rendraient
  // `undefined` en test alors qu'ils répondent en production.
  const identity = options.identity;
  const handshakeStore =
    identity === undefined
      ? { requestId: "realtime-harness" }
      : {
          requestId: "realtime-harness",
          token: identity,
          user: identity.getAttribute("user"),
        };

  const feed = async (frame: Record<string, unknown> | null): Promise<void> => {
    RequestContext.run(handshakeStore, () => {
      bridge.handleRealtime(frame === null ? null : JSON.stringify(frame));
    });
    await tick();
  };

  // La connexion s'est-elle terminée DEPUIS cet instant, d'un côté ou de
  // l'autre ? Plus aucune réponse ne partira alors.
  const endedSince = (): (() => boolean) => {
    const before = closes.length;
    return () => closed || closes.length > before;
  };

  const rpc = (payload: Record<string, unknown>): Record<string, unknown> => ({
    jsonrpc: "2.0",
    ...payload,
  });

  return {
    controller,
    hub,
    received,
    closes,
    notices,

    async connect(): Promise<IRealtimeFrame> {
      // Une poignée de main qui LÈVE ferme en 1011 avec « internal error » —
      // rien d'interne ne sort par la socket. La cause n'est que dans le
      // journal du controller : on l'écoute le temps de la poignée de main,
      // pour la citer au lieu d'envoyer chercher l'Origin.
      const failures: string[] = [];
      const syslog = controller.syslog;
      const onLog = (pdu: Pdu): void => {
        const payload: unknown = pdu.payload;
        if (
          pdu.severityName === "ERROR" &&
          typeof payload === "string" &&
          payload.startsWith(HANDSHAKE_FAILED_LOG)
        )
          failures.push(payload);
      };
      syslog?.on("onLog", onLog);
      try {
        await feed(null);
        // Le controller pose SON journal sur le hub pendant le handshake : le
        // nôtre vient donc après, sinon il serait écrasé. Les avertissements qui
        // comptent pour un test (canal dynamique sans politique) naissent de
        // toute façon plus tard, au premier abonnement.
        hub.onPlatformNotice((message: string): void => {
          notices.push(message);
        });
        await waitFor(
          () =>
            received.some((f) => f.method === "realtime:welcome") ||
            failures.length > 0 ||
            closes.length > 0,
        );
      } finally {
        syslog?.removeListener("onLog", onLog);
      }
      const welcome = received.find((f) => f.method === "realtime:welcome");
      if (!welcome) {
        const code = closes[0]?.code;
        const cause =
          closes.length > 0
            ? `socket fermée (code ${String(code)})`
            : "aucune frame émise";
        // Les refus ATTENDUS ont leur code (Origin, identité).
        // Un 1011 est une exception du serveur — on la cite.
        const hint =
          failures.length > 0
            ? `le serveur a levé pendant la poignée de main : ${failures[0] ?? ""}`
            : code === ORIGIN_REFUSED_CLOSE_CODE
              ? "Origin refusée (option `origin` du harnais)"
              : code === IDENTITY_DEAD_CLOSE_CODE
                ? "identité refusée (option `identity` du harnais)"
                : "vérifier ce que le controller construit à la connexion (services, admissions, base)";
        throw new Error(
          `createRealtimeHarness: pas de realtime:welcome — ${cause}. ${hint}.`,
        );
      }
      return welcome;
    },

    async subscribe(channel: string): Promise<void> {
      const from = received.length;
      const ended = endedSince();
      await feed(rpc({ method: "subscribe", params: { channel } }));
      // Attendre la RÉPONSE du serveur — acquittement ou refus —, pas seulement
      // l'envoi : sans quoi une publication faite juste après pouvait précéder
      // l'abonnement réel et se perdre. Un nom vide n'en reçoit aucune, par
      // protocole : rien à attendre.
      if (channel === "") return;
      await waitFor(() => {
        if (ended()) return true;
        for (let i = from; i < received.length; i++) {
          const f = received[i];
          if (
            (f?.method === "realtime:subscribed" ||
              f?.method === "realtime:denied") &&
            isRecord(f.params) &&
            f.params["channel"] === channel
          )
            return true;
        }
        return false;
      });
    },

    subscriptions(): readonly string[] {
      return received
        .filter((f) => f.method === "realtime:subscribed")
        .map((f) => (isRecord(f.params) ? String(f.params["channel"]) : ""));
    },

    async unsubscribe(channel: string): Promise<void> {
      await feed(rpc({ method: "unsubscribe", params: { channel } }));
    },

    async call<T = unknown>(method: string, params?: unknown): Promise<T> {
      const id = nextId++;
      const ended = endedSince();
      await feed(
        rpc(params === undefined ? { id, method } : { id, method, params }),
      );
      await waitFor(() => received.some((f) => f.id === id) || ended());
      const response = received.find((f) => f.id === id);
      if (response === undefined) {
        throw new Error(
          `createRealtimeHarness: aucune réponse à l'action "${method}".`,
        );
      }
      if (response.error !== undefined) {
        throw Object.assign(
          new Error(
            `${method} → ${response.error.message} (${String(response.error.code)})`,
          ),
          { rpc: response.error },
        );
      }
      // Conversion ASSUMÉE (#573) — harnais de test : `T` est déclaré par l'appelant du test.
      return response.result as T;
    },

    async notify(method: string, params?: unknown): Promise<void> {
      await feed(rpc(params === undefined ? { method } : { method, params }));
    },

    async send(frame: Record<string, unknown>): Promise<void> {
      await feed(frame);
    },

    messages(channel: string): readonly unknown[] {
      return received
        .filter((f) => f.method === channel && f.id === undefined)
        .map((f) => f.params);
    },

    denials(): readonly IHarnessDenied[] {
      return received
        .filter((f) => f.method === "realtime:denied")
        .map((f) => readDenied(f.params));
    },

    close(): void {
      if (closed) return;
      closed = true;
      connection.readyState = 3; // CLOSED — plus rien ne doit partir
      for (const fn of onFinish.splice(0)) fn();
    },

    dispose(): void {
      this.close();
      hub.clear();
    },
  };
}

export {
  runBackplaneConformance,
  BACKPLANE_CONFORMANCE_CASES,
  type BackplanePeerFactory,
  type IBackplaneConformanceOptions,
  type IConformanceRunner,
} from "./backplaneConformance";
