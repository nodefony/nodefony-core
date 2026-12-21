import { describe, it, expect, beforeEach, afterEach } from "vitest";
import "reflect-metadata";
import { Container, Event, RequestContext } from "nodefony";
import type {
  ContractMethodNames,
  IRealtimeContract,
  IRpcCall,
  Module,
} from "nodefony";
import type { IUser } from "@nodefony/user";
import { RealtimeController } from "../../src/server/RealtimeController.js";
import { ContractRealtimeController } from "../../src/server/ContractRealtimeController.js";
import { getRealtimeHub, RealtimeHub } from "../../src/server/RealtimeHub.js";
import { buildRealtimeReach } from "../../src/server/RealtimeAdminApi.js";
import { RealtimeService } from "../../src/service/RealtimeService.js";
import { defineRealtimeConfig } from "../../config/defineModuleConfig.js";
import {
  getDeclaredRealtimeNames,
  RealtimeAction,
  RealtimeChannel,
  RealtimeInbound,
} from "../../decorators/realtimeDecorators.js";
import {
  buildZoneDirectory,
  controllerZone,
} from "../../src/server/zoneDirectory.js";
import type { ContextType } from "@nodefony/http";
import type { RealtimePublish } from "../../interfaces/IRealtimeController.js";
// Le VRAI Firewall de @nodefony/security (source) — c'est SON `#wireRealtime` qui
// câble le hub. AUCUN frameAuthorizer posé à la main : on prouve la chaîne RÉELLE
// firewall → hub → client. security ⊥ realtime au runtime ; un TEST relie les deux.
import { Firewall, UserToken } from "../../../../security/index.js";
import { NodefonySocket } from "../../../../../../nodefony/src/client/realtime/NodefonySocket.js";
import {
  TransportState,
  type IRealtimeTransport,
} from "../../../../../../nodefony/src/realtime/IRealtimeTransport.js";

/**
 * E2E « câblage sécurité COMPLET » — le test le plus probant de la pile :
 *
 *   VRAI Firewall (@nodefony/security) boote avec une vraie config (zones +
 *   roleHierarchy + realtimeChannels) → `#wireRealtime` câble le hub realtime
 *   (`useAuthenticator(FirewallRealtimeAuthenticator)` + `setFrameAuthorizer`)
 *   → VRAI RealtimeController résout l'identité au handshake VIA L'ALS (comme le
 *   HttpKernel en prod) → VRAI NodefonySocket observe la décision.
 *
 * Rien n'est mocké du côté décision : ni le verrou, ni la hiérarchie de rôles, ni
 * le câblage. On pose seulement l'`IUser` dans l'ALS au handshake (ce que fait le
 * pipeline HTTP réel) et on regarde QUI peut s'abonner À QUOI.
 *
 * ⚠️ Les méthodes de canal NE doivent PAS s'appeler `syslog`/`log`/… : `Service`
 * pose des propriétés d'instance (`this.syslog`, le logger) qui SHADOWENT une
 * méthode homonyme → le décorateur lirait l'objet logger au lieu de la fonction.
 */

const OPEN = 1;
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

class Wire {
  feedServer: ((raw: string | null) => void) | null = null;
  pumpClient: ((raw: string) => void) | null = null;
  open = true;
  toClient(raw: string): void {
    queueMicrotask(() => this.pumpClient?.(raw));
  }
  toServer(raw: string): void {
    queueMicrotask(() => this.feedServer?.(raw));
  }
}

// Transport SANS handshake auto : on déclenche le handshake serveur nous-mêmes,
// DANS la bulle `RequestContext.run({ user })` (sinon l'ALS serait vide au moment
// où le FirewallRealtimeAuthenticator lit l'identité).
class ManualTransport implements IRealtimeTransport {
  readyState: number = TransportState.CONNECTING;
  private _onOpen: (() => void) | null = null;
  constructor(private readonly wire: Wire) {}
  connect(): void {
    this.readyState = TransportState.OPEN;
    queueMicrotask(() => this._onOpen?.());
  }
  send(raw: string): void {
    if (this.readyState === TransportState.OPEN) this.wire.toServer(raw);
  }
  close(): void {
    this.readyState = TransportState.CLOSED;
  }
  onOpen(cb: () => void): void {
    this._onOpen = cb;
  }
  onMessage(cb: (raw: string) => void): void {
    this.wire.pumpClient = cb;
  }
  onClose(): void {
    /* noop pour ce banc */
  }
  onError(): void {
    /* noop */
  }
}

/** Controller réel : canal système (syslog), config (billing), métier (team), libre (chat). */
class WiredRt extends RealtimeController {
  constructor(ctx: ContextType) {
    super("wired-rt", ctx);
  }
  @RealtimeChannel("nodefony:syslog")
  onSyslog(channel: string, publish: RealtimePublish): () => void {
    publish(channel, { ok: true, channel });
    return () => {};
  }
  @RealtimeChannel("billing:invoices")
  onBilling(channel: string, publish: RealtimePublish): () => void {
    publish(channel, { ok: true, channel });
    return () => {};
  }
  @RealtimeChannel("team:feed", { roles: ["ROLE_USER"] })
  onTeam(channel: string, publish: RealtimePublish): () => void {
    publish(channel, { ok: true, channel });
    return () => {};
  }
  @RealtimeChannel("chat:public")
  onChat(channel: string, publish: RealtimePublish): () => void {
    publish(channel, { ok: true, channel });
    return () => {};
  }
  feed(raw: string | Uint8Array | null): void {
    this.handleRealtime(raw);
  }
}

// IUser de test (le vrai contrat consommé par UserRealtimeToken/SessionRealtime…).
const mkUser = (identifier: string, roles: string[]): IUser => ({
  id: "00000000-0000-4000-8000-000000000abc",
  identifier,
  roles,
  hasRole: (r: string) => roles.includes(r),
  isActive: () => true,
  isLocked: () => false,
});

const ADMIN = mkUser("boss", ["ROLE_NODEFONY_ADMIN", "ROLE_ADMIN"]);
const USER = mkUser("alice", ["ROLE_USER"]);

/**
 * Boote le VRAI Firewall sur un container partagé avec le VRAI RealtimeService,
 * et déclenche `#wireRealtime` (câblage hub = singleton, partagé avec le controller).
 */
// Pare-feu du dernier démarrage : le banc lui demande la zone d'une route,
// comme `HttpKernel.prepareFrontController` (`firewall.isSecure`) en production.
let firewall: Firewall | null = null;
// Conteneur des contrôleurs d'une zone partagée (#1299, ADR-0022 §11) : son
// injecteur crée l'AUTRE contrôleur de la zone, comme le routeur celui de la route.
let zoneContainer: Container | null = null;

async function bootSecurity(
  fwOptions?: Record<string, unknown>,
): Promise<void> {
  const container = new Container();
  const nc = new Event({}, null, {});
  const svcModule = {
    container,
    notificationsCenter: nc,
    options: defineRealtimeConfig(),
    // Le service lit sa config via `this.module.config` (miroir prod).
    config: defineRealtimeConfig(),
  } as unknown as Module;
  const svc = new RealtimeService(svcModule);
  await svc.init(svcModule);
  container.set("realtimeService", svc);
  // Mock kernel : `once(event, cb)` enregistre le hook. On garde TOUS les events
  // (contrat réel du kernel, pas seulement `onBoot`) dans une Map — le `let` narrowé
  // à `null` par le flow-analysis ne survivait pas à l'affectation en closure.
  const kernelHooks = new Map<string, () => void>();
  container.set("kernel", {
    container,
    once: (event: string, cb: () => void) => {
      kernelHooks.set(event, cb);
    },
  });
  firewall = new Firewall({
    container,
    notificationsCenter: nc,
    options: fwOptions ?? {
      roleHierarchy: {
        ROLE_NODEFONY_ADMIN: ["ROLE_ADMIN"],
        ROLE_ADMIN: ["ROLE_USER"],
      },
      areas: {
        "rt-zone": {
          pattern: "^/realtime",
          authenticators: ["session"],
          realtime: true,
        },
      },
      realtimeChannels: [{ pattern: "billing:", roles: ["ROLE_ADMIN"] }],
    },
  } as unknown as Module);
  kernelHooks.get("onBoot")?.(); // #build → #wireRealtime → câble le hub singleton
}

/** Contrôleur que ce banc sait monter : la trame entre par `feed`. */
interface IFeedableRt {
  feed(raw: string | Uint8Array | null): void;
}

/** Route d'un contrôleur : sa classe, et le chemin de sa poignée de main. */
interface IRtRoute {
  Rt: new (ctx: ContextType) => IFeedableRt;
  url: string;
}

const WIRED_ROUTE: IRtRoute = { Rt: WiredRt, url: "/realtime" };

function makeServer(wire: Wire, route: IRtRoute = WIRED_ROUTE): IFeedableRt {
  const conn = {
    get readyState() {
      return wire.open ? OPEN : TransportState.CLOSED;
    },
    send: (raw: string, cb?: (err?: Error) => void) => {
      wire.toClient(raw);
      cb?.();
    },
    close: () => {
      wire.open = false;
    },
  };
  const ctx = {
    type: "websocket",
    outboundTracer: () => null,
    connection: conn,
    once: () => {},
    request: { headers: { host: "localhost" }, url: route.url },
    cookies: {},
    url: route.url,
    remoteAddress: "127.0.0.1",
    origin: "",
    security: firewall?.matchPath(route.url) ?? null,
    ...(zoneContainer === null ? {} : { container: zoneContainer }),
  };
  const rt = new route.Rt(ctx as unknown as ContextType);
  wire.feedServer = (raw) => rt.feed(raw);
  return rt;
}

/**
 * Monte un client + déclenche le handshake serveur DANS la bulle ALS de `user`
 * (`null` = anonyme : ALS vide → FirewallRealtimeAuthenticator ne supporte pas →
 * ANONYMOUS_REALTIME_TOKEN, comme un vrai visiteur non loggué).
 */
async function connectAs(
  user: IUser | null,
  route: IRtRoute = WIRED_ROUTE,
): Promise<NodefonySocket> {
  const wire = new Wire();
  const rt = makeServer(wire, route);
  const transport = new ManualTransport(wire);
  const client = new NodefonySocket(
    { url: `ws://loopback${route.url}`, autoReconnect: false },
    () => transport,
  );
  // `connect()` ne se résout qu'à l'ACCUEIL (#1318) : l'ouvrir (branche
  // pumpClient, transport OPEN, PAS de handshake), jouer le handshake, PUIS l'attendre.
  const opening = client.connect();
  await flush();
  // Handshake DANS l'ALS (ce que fait HttpKernel.handleWebsocket en prod).
  // Le pare-feu pose l'utilisateur ET son jeton (`firewall.ts`) : un `user`
  // seul n'est authentifié par personne pour la garde du cœur.
  await RequestContext.run(
    {
      requestId: "t-ws",
      ...(user ? { user, token: new UserToken("session").promote(user) } : {}),
    },
    async () => {
      rt.feed(null);
      await flush();
      await flush();
    },
  );
  await opening;
  return client;
}

async function trySubscribe(
  client: NodefonySocket,
  channel: string,
): Promise<{ ticks: unknown[]; denied: Array<{ channel: string }> }> {
  const ticks: unknown[] = [];
  const denied: Array<{ channel: string; reason: string }> = [];
  client.on(channel, (p) => ticks.push(p));
  client.onDenied((d) => denied.push(d));
  client.subscribe(channel);
  await flush();
  await flush();
  return { ticks, denied };
}

describe("E2E câblage firewall → realtime (chaîne sécu RÉELLE, 0 mock de décision)", () => {
  beforeEach(async () => {
    getRealtimeHub().clear();
    await bootSecurity();
  });

  it("welcome : identité ADMIN résolue par le VRAI authenticator (ALS → token)", async () => {
    const client = await connectAs(ADMIN);
    expect(client.identity?.authenticated).to.equal(true);
    expect(client.identity?.userIdentifier).to.equal("boss");
    expect(client.identity?.roles).to.deep.equal([
      "ROLE_NODEFONY_ADMIN",
      "ROLE_ADMIN",
    ]);
    client.disconnect();
  });

  it("anonyme (ALS vide) → identité anonyme (Zero Trust fallback)", async () => {
    const client = await connectAs(null);
    expect(client.identity?.authenticated).to.equal(false);
    client.disconnect();
  });

  it("nodefony:syslog (système ROLE_NODEFONY_ADMIN) : ADMIN abonné, USER refusé, ANON refusé", async () => {
    const admin = await connectAs(ADMIN);
    const a = await trySubscribe(admin, "nodefony:syslog");
    expect(a.ticks).to.deep.equal([{ ok: true, channel: "nodefony:syslog" }]);
    expect(a.denied).to.have.length(0);
    admin.disconnect();

    const user = await connectAs(USER);
    const u = await trySubscribe(user, "nodefony:syslog");
    expect(u.ticks).to.have.length(0);
    expect(u.denied.map((d) => d.channel)).to.deep.equal(["nodefony:syslog"]);
    user.disconnect();

    const anon = await connectAs(null);
    const n = await trySubscribe(anon, "nodefony:syslog");
    expect(n.ticks).to.have.length(0);
    expect(n.denied.map((d) => d.channel)).to.deep.equal(["nodefony:syslog"]);
    anon.disconnect();
  });

  it("billing: (durci par realtimeChannels config) : ADMIN OK, USER refusé", async () => {
    const admin = await connectAs(ADMIN);
    const a = await trySubscribe(admin, "billing:invoices");
    expect(a.ticks).to.have.length(1);
    admin.disconnect();

    const user = await connectAs(USER);
    const u = await trySubscribe(user, "billing:invoices");
    expect(u.denied.map((d) => d.channel)).to.deep.equal(["billing:invoices"]);
    user.disconnect();
  });

  it("team:feed (@RealtimeChannel ROLE_USER) : USER OK, ADMIN OK (hiérarchie ⊇)", async () => {
    // ADMIN en 1ᵉʳ → crée le provider (tick immédiat) : prouve l'accès via
    // ROLE_ADMIN ⊇ ROLE_USER. USER ensuite rejoint le provider PARTAGÉ (hub
    // singleton) → pas de nouveau tick immédiat, mais ZÉRO refus = autorisé.
    const admin = await connectAs(ADMIN);
    const a = await trySubscribe(admin, "team:feed");
    expect(a.ticks).to.have.length(1);
    expect(a.denied).to.have.length(0);
    admin.disconnect();

    const user = await connectAs(USER);
    const u = await trySubscribe(user, "team:feed");
    expect(u.denied).to.have.length(0); // ROLE_USER autorisé (pas de refus)
    user.disconnect();
  });

  it("chat:public (libre) : même un ANONYME s'abonne (canal applicatif public)", async () => {
    const anon = await connectAs(null);
    const n = await trySubscribe(anon, "chat:public");
    expect(n.ticks).to.deep.equal([{ ok: true, channel: "chat:public" }]);
    expect(n.denied).to.have.length(0);
    anon.disconnect();
  });

  it("refus ISOLÉ : un USER refusé sur syslog: garde l'accès aux canaux libres", async () => {
    const user = await connectAs(USER);
    const denied = await trySubscribe(user, "nodefony:syslog");
    expect(denied.denied).to.have.length(1);
    // La connexion vit : le canal libre fonctionne malgré le refus précédent.
    const ok = await trySubscribe(user, "chat:public");
    expect(ok.ticks).to.have.length(1);
    user.disconnect();
  });
});

describe("F82 — plancher système SANS zone realtime qualifiante (fail-closed)", () => {
  // security chargé MAIS aucune zone (`areas: {}`) → dans `#wireRealtime`, `wired`
  // reste false. Avant le correctif, `setFrameAuthorizer` n'était appelé QUE dans la
  // branche `wired` → aucun verrou posé → `runAuthorizer` renvoyait `true` pour TOUTE
  // frame → les canaux d'introspection système (`syslog:`, `nodefony:audit`, `orm:`…)
  // étaient servis à l'anonyme (F82). Le plancher système ne dépend pas des zones : il
  // doit être armé dès que le hub existe. Les authenticators de session restent, eux,
  // par zone (sans zone = personne n'est authentifié = canaux système fermés à tous).
  beforeEach(async () => {
    getRealtimeHub().clear();
    await bootSecurity({
      roleHierarchy: {
        ROLE_NODEFONY_ADMIN: ["ROLE_ADMIN"],
        ROLE_ADMIN: ["ROLE_USER"],
      },
      areas: {},
    });
  });

  it("nodefony:syslog refusé à l'anonyme même sans zone (plancher système armé)", async () => {
    const anon = await connectAs(null);
    const r = await trySubscribe(anon, "nodefony:syslog");
    expect(r.ticks).to.have.length(0);
    expect(r.denied.some((d) => d.channel === "nodefony:syslog")).to.equal(
      true,
    );
    anon.disconnect();
  });

  it("chat:public reste ouvert à l'anonyme (pas de sur-fermeture des canaux libres)", async () => {
    const anon = await connectAs(null);
    const r = await trySubscribe(anon, "chat:public");
    expect(r.ticks).to.deep.equal([{ ok: true, channel: "chat:public" }]);
    expect(r.denied).to.have.length(0);
    anon.disconnect();
  });
});

// Producteur de `tv:state` : le banc le pousse lui-même, comme un appareil qui
// change d'état après l'ouverture du canal.
let pushTvState: ((state: string) => void) | null = null;

/** Contrôleur gardé par sa seule ROUTE : la zone `tv-zone`, aucune politique de canal. */
class TvRt extends RealtimeController {
  constructor(ctx: ContextType) {
    super("tv-rt", ctx);
  }
  @RealtimeChannel("tv:state")
  onTvState(channel: string, publish: RealtimePublish): () => void {
    pushTvState = (state) => publish(channel, { state });
    publish(channel, { state: "on" });
    return () => {
      pushTvState = null;
    };
  }
  feed(raw: string | Uint8Array | null): void {
    this.handleRealtime(raw);
  }
}

/** Autre contrôleur temps réel, hors de toute zone : il ignore `tv:state`. */
class OpenRt extends RealtimeController {
  constructor(ctx: ContextType) {
    super("open-rt", ctx);
  }
  @RealtimeChannel("weather:now")
  onWeather(channel: string, publish: RealtimePublish): () => void {
    publish(channel, { sky: "clear" });
    return () => {};
  }
  feed(raw: string | Uint8Array | null): void {
    this.handleRealtime(raw);
  }
}

/** Autre route, hors zone, qui DÉCLARE elle aussi `tv:state` : choix de l'application. */
class KioskRt extends RealtimeController {
  constructor(ctx: ContextType) {
    super("kiosk-rt", ctx);
  }
  @RealtimeChannel("tv:state")
  onTvState(channel: string, publish: RealtimePublish): () => void {
    publish(channel, { state: "kiosk" });
    return () => {};
  }
  feed(raw: string | Uint8Array | null): void {
    this.handleRealtime(raw);
  }
}

/** Trames `logs:note` réellement distribuées au contrôleur de la zone admin. */
let adminNotes = 0;

/** Contrôleur d'une zone qui exige un RÔLE : aucune politique de canal. */
class AdminRt extends RealtimeController {
  constructor(ctx: ContextType) {
    super("admin-rt", ctx);
  }
  @RealtimeChannel("logs:stream")
  onLogs(channel: string, publish: RealtimePublish): () => void {
    publish(channel, { line: "boot" });
    return () => {};
  }
  @RealtimeAction("logs:purge")
  purge(): { purged: true } {
    return { purged: true };
  }
  // Action au nom du battement : une REQUÊTE, donc une action de l'application.
  @RealtimeAction("ping")
  pong(): string {
    return "pong";
  }
  // Entrée SANS options : elle n'inscrit aucune politique au registre.
  @RealtimeInbound("logs:note")
  onNote(): void {
    adminNotes++;
  }
  feed(raw: string | Uint8Array | null): void {
    this.handleRealtime(raw);
  }
}

const ADMIN_ROUTE: IRtRoute = { Rt: AdminRt, url: "/api/admin/realtime" };
const TV_ROUTE: IRtRoute = { Rt: TvRt, url: "/api/tv/realtime" };
const OPEN_ROUTE: IRtRoute = { Rt: OpenRt, url: "/api/open/realtime" };
const KIOSK_ROUTE: IRtRoute = { Rt: KioskRt, url: "/api/kiosk/realtime" };

describe("#1299 — garde de ROUTE : un canal ne se lit pas par la route d'un autre contrôleur", () => {
  // `tv:state` n'a AUCUNE politique décorée : sa seule garde est la zone du
  // pare-feu qui couvre `/api/tv`, jugée à la poignée de main (en production,
  // l'anonyme y essuie un 401 et n'ouvre jamais de socket sur cette route). Le
  // hub, lui, partage UN producteur par canal entre toutes les connexions : une
  // fois `tv:state` vivant, la fabrique n'est plus consultée — donc plus rien ne
  // rappelle à quelle route le canal appartient.
  beforeEach(async () => {
    getRealtimeHub().clear();
    pushTvState = null;
    await bootSecurity({
      roleHierarchy: {
        ROLE_NODEFONY_ADMIN: ["ROLE_ADMIN"],
        ROLE_ADMIN: ["ROLE_USER"],
      },
      areas: {
        "tv-zone": {
          pattern: "^/api/tv",
          authenticators: ["session"],
          realtime: true,
        },
      },
    });
  });

  it("canal éteint : l'anonyme de la route ouverte essuie un refus (aucun producteur ici)", async () => {
    const anon = await connectAs(null, OPEN_ROUTE);
    const r = await trySubscribe(anon, "tv:state");
    expect(r.ticks).to.have.length(0);
    expect(r.denied.map((d) => d.channel)).to.deep.equal(["tv:state"]);
    anon.disconnect();
  });

  it("canal VIVANT (ouvert par sa route gardée) : l'anonyme de la route ouverte n'en lit rien", async () => {
    const admin = await connectAs(ADMIN, TV_ROUTE);
    const a = await trySubscribe(admin, "tv:state");
    expect(a.ticks).to.deep.equal([{ state: "on" }]);

    const anon = await connectAs(null, OPEN_ROUTE);
    const n = await trySubscribe(anon, "tv:state");
    // L'appareil change d'état APRÈS l'abonnement de l'anonyme.
    expect(pushTvState).not.toBe(null);
    pushTvState?.("off");
    await flush();
    await flush();

    expect(a.ticks).to.deep.equal([{ state: "on" }, { state: "off" }]);
    expect(n.ticks).to.have.length(0);
    expect(n.denied.map((d) => d.channel)).to.deep.equal(["tv:state"]);
    anon.disconnect();
    admin.disconnect();
  });

  it("canal vivant : une autre connexion de la MÊME route le rejoint", async () => {
    const first = await connectAs(ADMIN, TV_ROUTE);
    await trySubscribe(first, "tv:state");
    const second = await connectAs(ADMIN, TV_ROUTE);
    const s = await trySubscribe(second, "tv:state");
    pushTvState?.("off");
    await flush();
    await flush();
    expect(s.denied).to.have.length(0);
    expect(s.ticks).to.deep.equal([{ state: "off" }]);
    second.disconnect();
    first.disconnect();
  });

  it("canal vivant : une route qui le DÉCLARE aussi le rejoint (choix de l'application)", async () => {
    const admin = await connectAs(ADMIN, TV_ROUTE);
    await trySubscribe(admin, "tv:state");
    const kiosk = await connectAs(null, KIOSK_ROUTE);
    const k = await trySubscribe(kiosk, "tv:state");
    pushTvState?.("off");
    await flush();
    await flush();
    expect(k.denied).to.have.length(0);
    expect(k.ticks).to.deep.equal([{ state: "off" }]);
    kiosk.disconnect();
    admin.disconnect();
  });
});

describe("#1299 — rôles de ZONE : un canal sans politique propre suit les rôles de sa zone", () => {
  // La zone `admin` exige `ROLE_ADMIN` à toute route qu'elle couvre et qui ne
  // décide pas elle-même (`areaSchema.roles`). La poignée de main WebSocket en
  // est dispensée (`Resolver._areaSecurity`) : « ce sont les frames qui
  // accèdent ». Le verrou de l'abonnement doit donc l'appliquer.
  beforeEach(async () => {
    getRealtimeHub().clear();
    await bootSecurity({
      roleHierarchy: {
        ROLE_NODEFONY_ADMIN: ["ROLE_ADMIN"],
        ROLE_ADMIN: ["ROLE_USER"],
      },
      areas: {
        admin: {
          pattern: "^/api/admin",
          authenticators: ["session"],
          roles: ["ROLE_ADMIN"],
          realtime: true,
        },
      },
    });
  });

  it("un compte ROLE_USER entré par la route de la zone admin ne lit pas logs:stream", async () => {
    const user = await connectAs(USER, ADMIN_ROUTE);
    const u = await trySubscribe(user, "logs:stream");
    expect(u.ticks).to.have.length(0);
    expect(u.denied.map((d) => d.channel)).to.deep.equal(["logs:stream"]);
    user.disconnect();
  });

  it("témoin : un administrateur le lit", async () => {
    const admin = await connectAs(ADMIN, ADMIN_ROUTE);
    const a = await trySubscribe(admin, "logs:stream");
    expect(a.denied).to.have.length(0);
    expect(a.ticks).to.deep.equal([{ line: "boot" }]);
    admin.disconnect();
  });
});

describe("#1299 — rôles de ZONE : une action sans politique propre suit les rôles de sa zone", () => {
  beforeEach(async () => {
    getRealtimeHub().clear();
    await bootSecurity({
      roleHierarchy: {
        ROLE_NODEFONY_ADMIN: ["ROLE_ADMIN"],
        ROLE_ADMIN: ["ROLE_USER"],
      },
      areas: {
        admin: {
          pattern: "^/api/admin",
          authenticators: ["session"],
          roles: ["ROLE_ADMIN"],
          realtime: true,
        },
      },
    });
  });

  it("un compte ROLE_USER entré par la route de la zone admin n'appelle pas logs:purge", async () => {
    const user = await connectAs(USER, ADMIN_ROUTE);
    const outcome = await user.request("logs:purge", {}).then(
      (r) => ({ ok: true as const, r }),
      (e: unknown) => ({ ok: false as const, e }),
    );
    expect(outcome.ok).to.equal(false);
    user.disconnect();
  });

  it("témoin : un administrateur l'appelle", async () => {
    const admin = await connectAs(ADMIN, ADMIN_ROUTE);
    const r = await admin.request("logs:purge", {});
    expect(r).to.deep.equal({ purged: true });
    admin.disconnect();
  });

  it("attaque : une action nommée `ping` (requête) n'échappe pas aux rôles de la zone", async () => {
    const user = await connectAs(USER, ADMIN_ROUTE);
    const outcome = await user.request("ping", {}).then(
      () => true,
      () => false,
    );
    expect(outcome).to.equal(false);
    user.disconnect();
    const admin = await connectAs(ADMIN, ADMIN_ROUTE);
    expect(await admin.request("ping", {})).to.equal("pong");
    admin.disconnect();
  });
});

describe("#1299 — rôles de ZONE : une entrée sans politique propre suit les rôles de sa zone", () => {
  beforeEach(async () => {
    getRealtimeHub().clear();
    adminNotes = 0;
    await bootSecurity({
      roleHierarchy: {
        ROLE_NODEFONY_ADMIN: ["ROLE_ADMIN"],
        ROLE_ADMIN: ["ROLE_USER"],
      },
      areas: {
        admin: {
          pattern: "^/api/admin",
          authenticators: ["session"],
          roles: ["ROLE_ADMIN"],
          realtime: true,
        },
      },
    });
  });

  // La réponse à `logs:purge`, envoyée APRÈS la note sur la même connexion, est
  // le témoin d'ordre : quand elle arrive, la note a été jugée.
  const purgeAfter = (socket: NodefonySocket): Promise<boolean> =>
    socket.request("logs:purge", {}).then(
      () => true,
      () => false,
    );

  it("un compte ROLE_USER entré par la route de la zone admin n'écrit pas sur logs:note", async () => {
    const user = await connectAs(USER, ADMIN_ROUTE);
    user.notify("logs:note", { text: "x" });
    expect(await purgeAfter(user)).to.equal(false);
    expect(adminNotes).to.equal(0);
    user.disconnect();
  });

  it("témoin : la note d'un administrateur est distribuée", async () => {
    const admin = await connectAs(ADMIN, ADMIN_ROUTE);
    admin.notify("logs:note", { text: "x" });
    expect(await purgeAfter(admin)).to.equal(true);
    expect(adminNotes).to.equal(1);
    admin.disconnect();
  });
});

/** Trames `ping` remises au handler d'une entrée qui porte ce nom. */
let protoPings = 0;

/** Contrôleur qui nomme une entrée comme une méthode du PROTOCOLE. */
class ProtoRt extends RealtimeController {
  constructor(ctx: ContextType) {
    super("proto-rt", ctx);
  }
  // Une règle de rôle EXPLICITE : rien ne doit l'atteindre sans juge.
  @RealtimeInbound("ping", { roles: ["ROLE_ADMIN"] })
  onPing(): void {
    protoPings++;
  }
  @RealtimeAction("proto:echo")
  echo(): { ok: true } {
    return { ok: true };
  }
  feed(raw: string | Uint8Array | null): void {
    this.handleRealtime(raw);
  }
}

const PROTO_ROUTE: IRtRoute = { Rt: ProtoRt, url: "/api/proto/realtime" };

describe("#1299 — attaque : une entrée nommée comme le PROTOCOLE n'échappe pas à son juge", () => {
  beforeEach(async () => {
    getRealtimeHub().clear();
    protoPings = 0;
    await bootSecurity({
      roleHierarchy: { ROLE_ADMIN: ["ROLE_USER"] },
      areas: {
        // Zone SANS rôles : seule la règle de l'entrée garde `ping`.
        proto: {
          pattern: "^/api/proto",
          authenticators: ["session"],
          realtime: true,
        },
      },
    });
  });

  it("un ROLE_USER qui envoie `ping` n'atteint pas l'entrée `ping` gardée ROLE_ADMIN", async () => {
    const user = await connectAs(USER, PROTO_ROUTE);
    user.notify("ping", { ts: 1 });
    // Témoin d'ordre : la réponse à l'action part APRÈS le traitement de `ping`.
    expect(await user.request("proto:echo", {})).to.deep.equal({ ok: true });
    expect(protoPings).to.equal(0);
    user.disconnect();
  });

  it("même un administrateur n'y arrive pas : `ping` reste le battement du protocole", async () => {
    const admin = await connectAs(ADMIN, PROTO_ROUTE);
    admin.notify("ping", { ts: 1 });
    expect(await admin.request("proto:echo", {})).to.deep.equal({ ok: true });
    expect(protoPings).to.equal(0);
    admin.disconnect();
  });
});

// ─── #1299 — une socket par ZONE (ADR-0022 §11) ─────────────────────────────

let tvBuilt = 0;
let tvNotes = 0;
/** Signaux reçus par `tvz:record`, l'action annulable du contrôleur voisin. */
let tvSignals: AbortSignal[] = [];

/** Contrôleur de la zone maison : sa route sert la porte. */
class AmpliRt extends RealtimeController {
  constructor(ctx: ContextType) {
    super("ampli-rt", ctx);
  }
  @RealtimeChannel("ampli:state")
  onAmpli(channel: string, publish: RealtimePublish): () => void {
    publish(channel, { volume: 12 });
    return () => {};
  }
  @RealtimeAction("ampli:volume")
  volume(): number {
    return 12;
  }
  feed(raw: string | Uint8Array | null): void {
    this.handleRealtime(raw);
  }
}

/** AUTRE contrôleur de la même zone : jamais la route de la socket. */
class TvZoneRt extends RealtimeController {
  constructor(ctx: ContextType) {
    super("tv-zone-rt", ctx);
    tvBuilt++;
  }
  @RealtimeChannel("tvz:state")
  onTv(channel: string, publish: RealtimePublish): () => void {
    publish(channel, { state: "on" });
    return () => {};
  }
  @RealtimeAction("tvz:power")
  power(): string {
    return "on";
  }
  @RealtimeInbound("tvz:note")
  onNote(): void {
    tvNotes++;
  }
  /** Annulable : déclare l'appel, ne rend jamais la main d'elle-même. */
  @RealtimeAction("tvz:record")
  record(_params: unknown, call: IRpcCall): Promise<string> {
    tvSignals.push(call.signal);
    return new Promise(() => {});
  }
  feed(raw: string | Uint8Array | null): void {
    this.handleRealtime(raw);
  }
}

const AMPLI_ROUTE: IRtRoute = { Rt: AmpliRt, url: "/api/maison/ampli" };
const TV_ZONE_ROUTE: IRtRoute = { Rt: TvZoneRt, url: "/api/maison/tv" };

/** Le registre des zones, calculé comme au démarrage (`Realtime.onKernelReady`). */
function installZones(routes: readonly IRtRoute[]): void {
  const fw = firewall;
  if (fw === null) throw new Error("pare-feu non démarré");
  getRealtimeHub().setZoneDirectory(
    buildZoneDirectory(
      routes.map((r) => ({
        ctor: r.Rt,
        label: r.Rt.name,
        zone: controllerZone(
          [
            {
              path: r.url,
              params: false,
              bypassFirewall: false,
              guarded: false,
            },
          ],
          (p) => fw.zoneOfPath(p),
        ),
        names: getDeclaredRealtimeNames(r.Rt),
        overridesFactory: false,
      })),
      () => {},
    ),
  );
}

async function requestOutcome(
  socket: NodefonySocket,
  method: string,
): Promise<{ ok: boolean; value: unknown }> {
  return socket.request(method, {}).then(
    (value: unknown) => ({ ok: true, value }),
    (e: unknown) => ({ ok: false, value: e }),
  );
}

describe("#1299 — une socket par ZONE : les autres contrôleurs de la zone sont joignables", () => {
  beforeEach(async () => {
    getRealtimeHub().clear();
    tvBuilt = 0;
    tvNotes = 0;
    tvSignals = [];
    await bootSecurity({
      roleHierarchy: { ROLE_ADMIN: ["ROLE_USER"] },
      areas: {
        maison: {
          pattern: "^/api/maison",
          authenticators: ["session"],
          roles: ["ROLE_USER"],
          realtime: true,
        },
        admin: {
          pattern: "^/api/admin",
          authenticators: ["session"],
          roles: ["ROLE_ADMIN"],
          realtime: true,
        },
      },
    });
    const container = new Container();
    container.set("injector", {
      instantiate: (Ctor: new (ctx: ContextType) => object, ctx: ContextType) =>
        new Ctor(ctx),
    });
    zoneContainer = container;
    installZones([AMPLI_ROUTE, TV_ZONE_ROUTE, ADMIN_ROUTE]);
  });

  afterEach(() => {
    zoneContainer = null;
  });

  it("l'accueil annonce les canaux et actions de la zone, sans créer l'autre contrôleur", async () => {
    const user = await connectAs(USER, AMPLI_ROUTE);
    expect(user.serverChannels).to.include("tvz:state");
    expect(user.serverChannels).to.include("ampli:state");
    expect(user.serverMethods).to.include("tvz:power");
    expect(tvBuilt).to.equal(0);
    user.disconnect();
  });

  it("un canal d'un autre contrôleur de la zone se lit par la route de celui-ci", async () => {
    const user = await connectAs(USER, AMPLI_ROUTE);
    const { ticks, denied } = await trySubscribe(user, "tvz:state");
    expect(denied).to.deep.equal([]);
    expect(ticks).to.deep.equal([{ state: "on" }]);
    expect(tvBuilt).to.equal(1);
    user.disconnect();
  });

  it("une action d'un autre contrôleur de la zone répond, et ce contrôleur n'est créé qu'une fois", async () => {
    const user = await connectAs(USER, AMPLI_ROUTE);
    expect(await requestOutcome(user, "tvz:power")).to.deep.equal({
      ok: true,
      value: "on",
    });
    expect(await requestOutcome(user, "tvz:power")).to.deep.equal({
      ok: true,
      value: "on",
    });
    expect(tvBuilt).to.equal(1);
    user.disconnect();
  });

  it("une action annulable d'un autre contrôleur de la zone reçoit l'abandon du client (#1377)", async () => {
    const user = await connectAs(USER, AMPLI_ROUTE);
    const abandon = new AbortController();
    const pending = user.request("tvz:record", {}, { signal: abandon.signal });
    await flush();
    expect(tvSignals).to.have.length(1);
    expect(tvSignals[0]?.aborted).to.equal(false);
    abandon.abort();
    await pending.catch(() => undefined);
    await flush();
    expect(tvSignals[0]?.aborted).to.equal(true);
    user.disconnect();
  });

  it("une entrée d'un autre contrôleur de la zone est distribuée", async () => {
    const user = await connectAs(USER, AMPLI_ROUTE);
    user.notify("tvz:note", { text: "x" });
    expect((await requestOutcome(user, "ampli:volume")).ok).to.equal(true);
    expect(tvNotes).to.equal(1);
    user.disconnect();
  });

  it("les rôles de la zone s'appliquent aussi aux noms des autres contrôleurs", async () => {
    const anon = await connectAs(null, AMPLI_ROUTE);
    expect((await requestOutcome(anon, "tvz:power")).ok).to.equal(false);
    anon.notify("tvz:note", { text: "x" });
    await requestOutcome(anon, "ampli:volume");
    expect(tvNotes).to.equal(0);
    expect(tvBuilt).to.equal(0);
    anon.disconnect();
  });

  it("une socket ne sort pas de sa zone : le canal de la zone admin y est inconnu", async () => {
    const admin = await connectAs(ADMIN, AMPLI_ROUTE);
    const { ticks, denied } = await trySubscribe(admin, "logs:stream");
    expect(ticks).to.deep.equal([]);
    expect(denied.map((d) => d.channel)).to.deep.equal(["logs:stream"]);
    expect((await requestOutcome(admin, "logs:purge")).ok).to.equal(false);
    admin.disconnect();
  });

  it("sans contrôleur voisin dans la zone, rien n'est partagé (porte seule)", async () => {
    installZones([AMPLI_ROUTE, ADMIN_ROUTE]);
    const user = await connectAs(USER, AMPLI_ROUTE);
    expect(user.serverChannels).not.to.include("tvz:state");
    const { denied } = await trySubscribe(user, "tvz:state");
    expect(denied.map((d) => d.channel)).to.deep.equal(["tvz:state"]);
    user.disconnect();
  });

  it("inspect realtime : canal → zone → serrure, lus sur le registre et le verrou RÉELS", () => {
    const rows = buildRealtimeReach(getRealtimeHub());
    const row = (name: string) => rows.find((r) => r.name === name);
    expect(row("tvz:state")).to.deep.equal({
      name: "tvz:state",
      kind: "canal",
      zone: "maison",
      controller: "TvZoneRt",
      reach: "toute la zone",
      lock: "rôles de la zone ROLE_USER",
    });
    expect(row("tvz:power")).to.deep.include({
      kind: "action",
      zone: "maison",
      reach: "toute la zone",
    });
    expect(row("tvz:note")?.lock).to.include("rôles de la zone ROLE_USER");
    // Seul contrôleur de la zone admin : sa socket ne joint rien d'autre.
    expect(row("logs:stream")).to.deep.include({
      zone: "admin",
      reach: "sa route : seul de sa zone",
      lock: "rôles de la zone ROLE_ADMIN",
    });
  });

  it("inspect realtime : le filtre restreint aux noms, zones ou contrôleurs qui le portent", () => {
    const names = buildRealtimeReach(getRealtimeHub(), "TVZ").map(
      (r) => r.name,
    );
    expect(names).to.have.members([
      "tvz:state",
      "tvz:power",
      "tvz:record",
      "tvz:note",
    ]);
  });

  it("inspect realtime : sans verrou, la serrure le DIT au lieu de se dire « libre »", () => {
    const bare = new RealtimeHub();
    const directory = getRealtimeHub().zoneDirectory;
    if (directory === null) throw new Error("registre absent");
    bare.setZoneDirectory(directory);
    const lock = buildRealtimeReach(bare).find(
      (r) => r.name === "tvz:state",
    )?.lock;
    expect(lock).to.equal("aucun verrou (sans sécurité)");
  });
});

// ── #1311 : un contrôleur à CONTRAT sert ses actions par sa TABLE
//    (`realtimeActions()`), qui n'existe que sur une instance. Déclarées en
//    statique (`serverMethods`), elles se partagent dans la zone comme les noms
//    décorés.
interface TvcContract extends IRealtimeContract {
  serverMethods: { "tvc:info": { in: void; out: { model: string } } };
}
let tvcBuilt = 0;

/** Contrôleur à contrat de la zone maison : son action vit dans sa table. */
class TvcRt extends ContractRealtimeController<TvcContract> {
  static readonly serverMethods = {
    "tvc:info": true,
  } satisfies ContractMethodNames<TvcContract>;
  constructor(ctx: ContextType) {
    super("tvc-rt", ctx);
    tvcBuilt++;
  }
  protected realtimeActions() {
    return { "tvc:info": () => ({ model: "oled" }) };
  }
  feed(raw: string | Uint8Array | null): void {
    this.handleRealtime(raw);
  }
}

const TVC_ROUTE: IRtRoute = { Rt: TvcRt, url: "/api/maison/tvc" };

describe("#1311 — les actions de la TABLE d'un contrôleur à contrat se partagent dans la zone", () => {
  beforeEach(async () => {
    getRealtimeHub().clear();
    tvcBuilt = 0;
    await bootSecurity({
      roleHierarchy: { ROLE_ADMIN: ["ROLE_USER"] },
      areas: {
        maison: {
          pattern: "^/api/maison",
          authenticators: ["session"],
          roles: ["ROLE_USER"],
          realtime: true,
        },
      },
    });
    const container = new Container();
    container.set("injector", {
      instantiate: (Ctor: new (ctx: ContextType) => object, ctx: ContextType) =>
        new Ctor(ctx),
    });
    zoneContainer = container;
    installZones([AMPLI_ROUTE, TVC_ROUTE]);
  });

  afterEach(() => {
    zoneContainer = null;
  });

  it("par la socket de l'ampli, l'action de table de l'autre contrôleur répond — plus de -32601", async () => {
    const user = await connectAs(USER, AMPLI_ROUTE);
    expect(await requestOutcome(user, "tvc:info")).to.deep.equal({
      ok: true,
      value: { model: "oled" },
    });
    expect(tvcBuilt).to.equal(1);
    user.disconnect();
  });

  it("inspect realtime : l'action de table est listée, portée « toute la zone »", () => {
    const row = buildRealtimeReach(getRealtimeHub()).find(
      (r) => r.name === "tvc:info",
    );
    expect(row).to.deep.include({
      kind: "action",
      zone: "maison",
      controller: "TvcRt",
      reach: "toute la zone",
    });
  });
});
