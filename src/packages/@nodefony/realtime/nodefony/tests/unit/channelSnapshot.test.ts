import { describe, it, expect, beforeEach } from "vitest";
import "reflect-metadata";
import { RealtimeController } from "../../src/server/RealtimeController.js";
import { RealtimeChannel } from "../../decorators/realtimeDecorators.js";
import { getRealtimeHub } from "../../src/server/RealtimeHub.js";
import type { RealtimePublish } from "../../interfaces/IRealtimeController.js";
import type { IRealtimeChannelProvider } from "../../interfaces/IRealtimeChannelProvider.js";
import type { ContextType } from "@nodefony/http";

/**
 * L'état courant d'un canal à chaque nouvel abonné (#884).
 *
 * Le trou fermé : la fabrique d'un canal n'est appelée qu'au PREMIER abonné.
 * Un abonné arrivé ensuite ne recevait rien tant que l'état ne changeait pas —
 * un écran resté sur « injoignable », réparé côté application par une
 * rediffusion toutes les 3 s. La fabrique rend désormais `{ dispose, snapshot }`
 * et le hub appelle `snapshot()` pour CHAQUE abonné, juste après son
 * acquittement, et le lui envoie à lui seul.
 */

const OPEN = 1;

function makeCtx() {
  const sent: Array<Record<string, unknown>> = [];
  const conn = {
    readyState: OPEN,
    send: (data: string, cb?: (err?: Error) => void) => {
      sent.push(JSON.parse(data));
      cb?.();
    },
    close: () => {},
  };
  const ctx = {
    type: "websocket",
    outboundTracer: () => null,
    connection: conn,
    once: () => {},
    request: { headers: {}, url: "/" },
    cookies: {},
    url: "/",
    remoteAddress: "127.0.0.1",
    origin: "",
  };
  return { ctx, sent };
}

/** L'état de la machine, que l'application connaît — le hub n'en garde rien. */
const machine = { status: "joignable", disposed: 0, factories: 0 };

/** Une lecture que le test conclut lui-même. */
function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  let reject: (reason: unknown) => void = () => {};
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}
let reading = deferred<object | undefined>();

/** Laisse passer toutes les microtâches (rappels de Promise enchaînés). */
const settled = (): Promise<void> =>
  new Promise((done) => {
    setImmediate(done);
  });

class MachineRt extends RealtimeController {
  constructor(ctx: unknown) {
    super("test-rt-snapshot", ctx as ContextType);
  }
  @RealtimeChannel("machine:status")
  status(
    _channel: string,
    _publish: RealtimePublish,
  ): IRealtimeChannelProvider {
    machine.factories += 1;
    return {
      dispose: () => {
        machine.disposed += 1;
      },
      snapshot: () => ({ status: machine.status }),
    };
  }
  /** Témoin : la forme d'avant, un simple `dispose`. */
  @RealtimeChannel("machine:legacy")
  legacy(): () => void {
    return () => {};
  }
  /** Rien à libérer : l'objet sans `dispose` suffit. */
  @RealtimeChannel("machine:bare")
  bare(): IRealtimeChannelProvider {
    return { snapshot: () => ({ status: machine.status }) };
  }
  /** L'état lu en base : une Promise que le test résout quand il veut. */
  @RealtimeChannel("machine:db")
  fromDb(): IRealtimeChannelProvider {
    return { snapshot: () => reading.promise };
  }
  /** Hors contrat, comme l'écrirait une application JavaScript. */
  @RealtimeChannel("machine:scalar")
  scalar(): IRealtimeChannelProvider {
    return { snapshot: () => JSON.parse('"joignable"') };
  }
  feed(message: string | null): void {
    this.handleRealtime(message);
  }
}

const frame = (method: string, channel: string): string =>
  JSON.stringify({ jsonrpc: "2.0", method, params: { channel } });

const methods = (sent: Array<Record<string, unknown>>): unknown[] =>
  sent.map((f) => f.method).filter((m) => m !== "realtime:welcome");

const statesOf = (
  sent: Array<Record<string, unknown>>,
  channel: string,
): unknown[] => sent.filter((f) => f.method === channel).map((f) => f.params);

function connect() {
  const c = makeCtx();
  const rt = new MachineRt(c.ctx);
  rt.feed(null);
  return { ...c, rt };
}

describe("snapshot — l'état courant à chaque nouvel abonné (#884)", () => {
  beforeEach(() => {
    getRealtimeHub().clear();
    getRealtimeHub().setMaxChannelsPerConnection(256);
    machine.status = "joignable";
    machine.disposed = 0;
    machine.factories = 0;
  });

  it("🔴 un abonné ARRIVÉ APRÈS reçoit l'état courant, sans qu'aucune publication ait lieu", () => {
    const tv1 = connect();
    tv1.rt.feed(frame("subscribe", "machine:status"));
    machine.status = "injoignable";
    getRealtimeHub().publish("machine:status", { status: "injoignable" });

    const tv2 = connect();
    tv2.rt.feed(frame("subscribe", "machine:status"));
    expect(statesOf(tv2.sent, "machine:status")).toEqual([
      { status: "injoignable" },
    ]);
    // La fabrique, elle, n'a tourné qu'une fois : le provider reste partagé.
    expect(machine.factories).toBe(1);
  });

  it("l'état part APRÈS l'acquittement — jamais avant la réponse qu'il complète", () => {
    const tv = connect();
    tv.rt.feed(frame("subscribe", "machine:status"));
    expect(methods(tv.sent)).toEqual(["realtime:subscribed", "machine:status"]);
  });

  it("le PREMIER abonné le reçoit aussi : la règle vaut pour chacun", () => {
    const tv = connect();
    tv.rt.feed(frame("subscribe", "machine:status"));
    expect(statesOf(tv.sent, "machine:status")).toEqual([
      { status: "joignable" },
    ]);
  });

  it("à lui SEUL : les abonnés déjà là ne reçoivent pas l'état d'un nouveau venu", () => {
    const tv1 = connect();
    tv1.rt.feed(frame("subscribe", "machine:status"));
    const before = tv1.sent.length;
    const tv2 = connect();
    tv2.rt.feed(frame("subscribe", "machine:status"));
    expect(tv1.sent.length).toBe(before);
  });

  it("redemander un canal tenu le renvoie (resynchronisation, MQTT 5 [MQTT-3.8.4-4])", () => {
    const tv = connect();
    tv.rt.feed(frame("subscribe", "machine:status"));
    machine.status = "injoignable";
    tv.rt.feed(frame("subscribe", "machine:status"));
    expect(statesOf(tv.sent, "machine:status")).toEqual([
      { status: "joignable" },
      { status: "injoignable" },
    ]);
  });

  it("le `dispose` de l'objet est appelé au dernier désabonné", () => {
    const tv = connect();
    tv.rt.feed(frame("subscribe", "machine:status"));
    tv.rt.feed(frame("unsubscribe", "machine:status"));
    expect(machine.disposed).toBe(1);
  });

  it("un objet sans `dispose` ouvre et ferme le canal sans erreur", () => {
    const tv = connect();
    tv.rt.feed(frame("subscribe", "machine:bare"));
    expect(statesOf(tv.sent, "machine:bare")).toEqual([
      { status: "joignable" },
    ]);
    tv.rt.feed(frame("unsubscribe", "machine:bare"));
    expect(getRealtimeHub().subscriberCount("machine:bare")).toBe(0);
  });

  it("une méthode décorée qui rend un SCALAIRE : abonnée, rien envoyé, le message de `publish`", () => {
    const tv = connect();
    // APRÈS la poignée de main : le contrôleur y branche son propre récepteur.
    const notices: string[] = [];
    getRealtimeHub().onPlatformNotice((m) => notices.push(m));
    tv.rt.feed(frame("subscribe", "machine:scalar"));
    expect(methods(tv.sent)).toEqual(["realtime:subscribed"]);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("machine:scalar");
  });

  it("témoin : une fabrique qui rend un simple `dispose` n'envoie rien de plus qu'avant", () => {
    const tv = connect();
    tv.rt.feed(frame("subscribe", "machine:legacy"));
    expect(methods(tv.sent)).toEqual(["realtime:subscribed"]);
    getRealtimeHub().publish("machine:legacy", { n: 1 });
    expect(statesOf(tv.sent, "machine:legacy")).toEqual([{ n: 1 }]);
  });
});

describe("snapshot — une fabrique fautive n'empêche pas l'abonnement", () => {
  let notices: string[];
  beforeEach(() => {
    getRealtimeHub().clear();
    getRealtimeHub().setMaxChannelsPerConnection(256);
    notices = [];
    getRealtimeHub().onPlatformNotice((m) => notices.push(m));
  });

  const sink = (got: unknown[]) => (payload: unknown) => {
    got.push(payload);
  };

  it("`undefined` = rien à envoyer pour l'instant, sans avertissement", () => {
    const hub = getRealtimeHub();
    const got: unknown[] = [];
    const s = sink(got);
    hub.subscribe("etat:vide", s, () => ({ snapshot: () => undefined }));
    hub.sendSnapshot("etat:vide", s);
    expect(got).toEqual([]);
    expect(notices).toEqual([]);
  });

  it("un snapshot qui LÈVE : abonné quand même, rien envoyé, avertissement UNE fois par famille", () => {
    const hub = getRealtimeHub();
    const factory = () => ({
      snapshot: (): object => {
        throw new Error("base indisponible");
      },
    });
    const got: unknown[] = [];
    for (const ch of ["salle:1", "salle:2"]) {
      const s = sink(got);
      expect(hub.subscribe(ch, s, factory)).toBe(true);
      hub.sendSnapshot(ch, s);
    }
    expect(got).toEqual([]);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("base indisponible");
  });

  it("un snapshot qui rend un SCALAIRE (fabrique JavaScript) : rien envoyé, avertissement", () => {
    const hub = getRealtimeHub();
    const got: unknown[] = [];
    const s = sink(got);
    // Une fabrique JavaScript n'est pas typée : sa valeur arrive comme celle
    // d'un `JSON.parse`, que le compilateur ne contrôle pas — sans conversion.
    hub.subscribe("etat:scalaire", s, () => ({
      snapshot: () => JSON.parse("42"),
    }));
    hub.sendSnapshot("etat:scalaire", s);
    expect(got).toEqual([]);
    // Le message de `publish`, mot pour mot : une seule règle, un seul texte.
    expect(notices[0]).toContain("charge de type number");
  });

  it("un écouteur du serveur (`listen`) sur un canal ouvert reçoit l'état courant", () => {
    const hub = getRealtimeHub();
    const first: unknown[] = [];
    hub.subscribe("etat:ecoute", sink(first), () => ({
      snapshot: () => ({ v: 7 }),
    }));
    const heard: unknown[] = [];
    hub.listen("etat:ecoute", sink(heard));
    expect(heard).toEqual([{ v: 7 }]);
  });

  it("un écouteur arrivé AVANT l'ouverture du canal reçoit l'état quand la fabrique démarre", () => {
    const hub = getRealtimeHub();
    const heard: unknown[] = [];
    hub.listen("etat:tot", (p) => heard.push(p)); // canal passif : personne ne le produit
    expect(heard).toEqual([]);
    const client = (): void => {};
    hub.subscribe("etat:tot", client, () => ({ snapshot: () => ({ v: 9 }) }));
    expect(heard).toEqual([{ v: 9 }]);
  });

  it("`sendSnapshot` sur un canal inconnu ou sans snapshot ne fait rien", () => {
    const hub = getRealtimeHub();
    const got: unknown[] = [];
    hub.sendSnapshot("jamais:ouvert", sink(got));
    hub.subscribe("etat:sans", sink(got), () => () => {});
    hub.sendSnapshot("etat:sans", sink(got));
    expect(got).toEqual([]);
  });
});

describe("snapshot asynchrone — l'état passe TOUJOURS avant le direct", () => {
  let notices: string[];
  beforeEach(() => {
    getRealtimeHub().clear();
    getRealtimeHub().setMaxChannelsPerConnection(256);
    reading = deferred<object | undefined>();
    notices = [];
  });

  const listenNotices = (): void => {
    getRealtimeHub().onPlatformNotice((m) => notices.push(m));
  };

  it("🔴 le direct publié PENDANT la lecture arrive APRÈS l'état, dans l'ordre", async () => {
    const tv = connect();
    tv.rt.feed(frame("subscribe", "machine:db"));
    getRealtimeHub().publish("machine:db", { live: 1 });
    getRealtimeHub().publish("machine:db", { live: 2 });
    expect(methods(tv.sent)).toEqual(["realtime:subscribed"]);
    reading.resolve({ state: "lu en base" });
    await settled();
    expect(statesOf(tv.sent, "machine:db")).toEqual([
      { state: "lu en base" },
      { live: 1 },
      { live: 2 },
    ]);
    // Rendu à sa place : la suite arrive tout droit.
    getRealtimeHub().publish("machine:db", { live: 3 });
    expect(statesOf(tv.sent, "machine:db").at(-1)).toEqual({ live: 3 });
  });

  it("les abonnés déjà là ne sont PAS retenus pendant la lecture d'un nouveau venu", () => {
    const hub = getRealtimeHub();
    const first: unknown[] = [];
    hub.subscribe(
      "etat:lent",
      (p) => first.push(p),
      () => ({
        snapshot: () => reading.promise,
      }),
    );
    const late = (): void => {};
    hub.subscribe("etat:lent", late, () => () => {});
    hub.sendSnapshot("etat:lent", late);
    hub.publish("etat:lent", { live: 1 });
    expect(first).toEqual([{ live: 1 }]);
  });

  it("reparti pendant la lecture : aucun état ni retenu, et le canal se ferme", async () => {
    const hub = getRealtimeHub();
    let disposed = 0;
    const got: unknown[] = [];
    const sink = (p: unknown): void => {
      got.push(p);
    };
    hub.subscribe("etat:quitte", sink, () => ({
      dispose: () => {
        disposed += 1;
      },
      snapshot: () => reading.promise,
    }));
    hub.sendSnapshot("etat:quitte", sink);
    hub.publish("etat:quitte", { live: 1 });
    hub.unsubscribe("etat:quitte", sink);
    expect(hub.subscriberCount("etat:quitte")).toBe(0);
    expect(disposed).toBe(1);
    reading.resolve({ state: 1 });
    await settled();
    expect(got).toEqual([]);
  });

  it("une lecture REJETÉE : le retenu part, sans état, avec un avertissement", async () => {
    listenNotices();
    const hub = getRealtimeHub();
    const got: unknown[] = [];
    const sink = (p: unknown): void => {
      got.push(p);
    };
    hub.subscribe("etat:panne", sink, () => ({
      snapshot: () => reading.promise,
    }));
    hub.sendSnapshot("etat:panne", sink);
    hub.publish("etat:panne", { live: 1 });
    reading.reject(new Error("base indisponible"));
    await settled();
    expect(got).toEqual([{ live: 1 }]);
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("base indisponible");
  });

  it("au-delà de 1 024 messages retenus : tout est livré UNE fois, dans l'ordre, sans état", async () => {
    listenNotices();
    const hub = getRealtimeHub();
    const got: number[] = [];
    const sink = (p: unknown): void => {
      if (
        typeof p === "object" &&
        p !== null &&
        "n" in p &&
        typeof p.n === "number"
      )
        got.push(p.n);
      else got.push(-1);
    };
    hub.subscribe("etat:deborde", sink, () => ({
      snapshot: () => reading.promise,
    }));
    // Un second abonné : la diffusion PARCOURT le Set au moment du débordement.
    hub.subscribe(
      "etat:deborde",
      () => {},
      () => () => {},
    );
    hub.sendSnapshot("etat:deborde", sink);
    const total = 1030;
    for (let n = 0; n < total; n++) hub.publish("etat:deborde", { n });
    expect(got).toEqual(Array.from({ length: total }, (_, n) => n));
    expect(notices).toHaveLength(1);
    expect(notices[0]).toContain("1024");
    reading.resolve({ n: -1 });
    await settled();
    hub.publish("etat:deborde", { n: total });
    expect(got.slice(total)).toEqual([total]);
  });

  it("redemander pendant la lecture ne relance PAS une seconde lecture", async () => {
    let reads = 0;
    const tv = connect();
    getRealtimeHub().subscribe(
      "machine:db",
      () => {},
      () => ({
        snapshot: () => {
          reads += 1;
          return reading.promise;
        },
      }),
    );
    tv.rt.feed(frame("subscribe", "machine:db"));
    tv.rt.feed(frame("subscribe", "machine:db"));
    expect(reads).toBe(1);
    reading.resolve({ state: "un" });
    await settled();
    expect(statesOf(tv.sent, "machine:db")).toEqual([{ state: "un" }]);
  });

  it("écouteur arrivé AVANT l'ouverture, état asynchrone : UNE lecture pour lui, l'état puis le direct", async () => {
    const hub = getRealtimeHub();
    let reads = 0;
    const heard: unknown[] = [];
    hub.listen("etat:tot-lent", (p) => heard.push(p));
    hub.subscribe(
      "etat:tot-lent",
      () => {},
      () => ({
        snapshot: () => {
          reads += 1;
          return reading.promise;
        },
      }),
    );
    expect(reads).toBe(1);
    hub.publish("etat:tot-lent", { live: 1 });
    reading.resolve({ state: "lu" });
    await settled();
    expect(heard).toEqual([{ state: "lu" }, { live: 1 }]);
  });

  it("canal vidé (`clear`) pendant la lecture : la résolution ne fait rien", async () => {
    const hub = getRealtimeHub();
    const got: unknown[] = [];
    const sink = (p: unknown): void => {
      got.push(p);
    };
    hub.subscribe("etat:vide", sink, () => ({
      snapshot: () => reading.promise,
    }));
    hub.sendSnapshot("etat:vide", sink);
    hub.clear();
    reading.resolve({ state: 1 });
    await settled();
    expect(got).toEqual([]);
  });
});
