/**
 * File d'envoi commune (ADR-0031 N6) : file bornée, parallélisme, réessais au
 * délai croissant, identifiant stable, pertes comptées, rangement et crochets.
 * Horloge, minuteurs et identifiants injectés : aucun temps réel. Une promesse
 * rejetée sans gestionnaire fait échouer la passe (vitest) : chaque cas de
 * défaillance prouve donc aussi que la file ne fuit aucun rejet.
 */
import { describe, expect, it } from "vitest";
import {
  DeliveryQueue,
  MAX_TIMER_DELAY_MS,
  backoffMs,
  type DeliveryOutcome,
  type DeliverySettlement,
  type IDeliveryJob,
  type IDeliveryQueueOptions,
  type IDeliveryRecord,
  type IDeliveryStore,
} from "../delivery/DeliveryQueue";

const flush = () => new Promise((r) => setTimeout(r, 0));

interface Timer {
  fn: () => void;
  ms: number;
  cancelled: boolean;
}

function decor(
  outcomes: DeliveryOutcome[],
  over: Partial<IDeliveryQueueOptions<string>> = {},
  withSettled = true,
) {
  const timers: Timer[] = [];
  const calls: {
    payload: string;
    attempt: number;
    messageId: string;
    last: boolean;
  }[] = [];
  const settled: [string, string, DeliverySettlement][] = [];
  const errors: unknown[] = [];
  let ids = 0;
  let clock = 1_000_000;
  const saturations: number[] = [];
  const options: IDeliveryQueueOptions<string> = {
    maxQueue: 100,
    maxConcurrent: 4,
    maxRetries: 3,
    send: async (job: IDeliveryJob<string>) => {
      calls.push({
        payload: job.payload,
        attempt: job.attempt,
        messageId: job.messageId,
        last: job.lastAttempt,
      });
      return outcomes.shift() ?? "sent";
    },
    newMessageId: () => `m${++ids}`,
    now: () => clock,
    schedule: (fn, ms) => {
      const t: Timer = { fn, ms, cancelled: false };
      timers.push(t);
      return () => {
        t.cancelled = true;
      };
    },
    onSaturated: (n) => saturations.push(n),
    ...(withSettled
      ? {
          onSettled: (job: IDeliveryJob<string>, s: DeliverySettlement) =>
            void settled.push([job.payload, job.messageId, s]),
        }
      : {}),
    onError: (e) => errors.push(e),
    ...over,
  };
  const queue = new DeliveryQueue(options);
  /** Déclenche le prochain minuteur non annulé, horloge avancée d'autant. */
  const fire = async () => {
    const t = timers.find((x) => !x.cancelled);
    if (t === undefined) throw new Error("aucun minuteur en attente");
    t.cancelled = true;
    clock += t.ms;
    t.fn();
    await flush();
  };
  return {
    queue,
    timers,
    calls,
    settled,
    errors,
    saturations,
    fire,
    live: () => timers.filter((t) => !t.cancelled).length,
    get clock() {
      return clock;
    },
  };
}

function memoryStore() {
  const rows = new Map<string, IDeliveryRecord<string>>();
  const store: IDeliveryStore<string> = {
    put: (r) => void rows.set(r.messageId, r),
    remove: (id) => void rows.delete(id),
  };
  return { rows, store };
}

describe("DeliveryQueue — réglages refusés à la construction", () => {
  const base = decor([]);
  const ok = {
    maxQueue: 1,
    maxConcurrent: 1,
    maxRetries: 0,
    send: async () => "sent" as const,
    newMessageId: () => "x",
    now: () => 0,
    schedule: () => () => undefined,
  };
  it.each([
    ["maxQueue", 0],
    ["maxQueue", 1.5],
    ["maxQueue", Number.NaN],
    ["maxConcurrent", 0],
    ["maxConcurrent", Number.POSITIVE_INFINITY],
    ["maxRetries", -1],
    ["maxRetries", 0.5],
  ])(
    "%s = %s → RangeError (une file qui ne partirait jamais)",
    (key, value) => {
      expect(() => new DeliveryQueue({ ...ok, [key]: value })).toThrow(
        RangeError,
      );
    },
  );
  it("les bornes minimales sont acceptées", () => {
    expect(() => new DeliveryQueue(ok)).not.toThrow();
    expect(base.queue.pending).toBe(0);
  });
});

describe("DeliveryQueue — réessais", () => {
  it("réessaie au délai croissant, sous le MÊME identifiant", async () => {
    const d = decor(["retry", "retry", "sent"]);
    d.queue.enqueue("a");
    await flush();
    await d.fire();
    await d.fire();
    expect(d.timers.map((t) => t.ms)).toEqual([backoffMs(0), backoffMs(1)]);
    expect([backoffMs(0), backoffMs(1)]).toEqual([5_000, 10_000]);
    expect(d.calls.map((c) => c.attempt)).toEqual([0, 1, 2]);
    expect(d.calls.map((c) => c.messageId)).toEqual(["m1", "m1", "m1"]);
    expect([d.queue.sentTotal, d.queue.failedTotal]).toEqual([1, 0]);
    expect(d.settled).toEqual([["a", "m1", "sent"]]);
  });

  it("un message neuf reçoit un identifiant neuf", async () => {
    const d = decor([]);
    d.queue.enqueue("a");
    d.queue.enqueue("b");
    await flush();
    expect(d.calls.map((c) => c.messageId)).toEqual(["m1", "m2"]);
  });

  it("l'identifiant CHOISI par le producteur est gardé : essais, réessai, rangement, perte", async () => {
    const { rows, store } = memoryStore();
    const d = decor(["retry"], { store, maxQueue: 1 });
    expect(d.queue.enqueue("a", undefined, { messageId: "choisi" })).toBe(true);
    expect([...rows.keys()]).toEqual(["choisi"]);
    // File pleine : la lettre morte porte AUSSI l'identifiant choisi.
    d.queue.enqueue("b", undefined, { messageId: "jete" });
    await flush();
    await d.fire();
    expect(d.calls.map((c) => c.messageId)).toEqual(["choisi", "choisi"]);
    expect(d.settled.map(([p, id, s]) => [p, id, s])).toEqual([
      ["b", "jete", "dropped"],
      ["a", "choisi", "sent"],
    ]);
    // Vide = absent : la file en crée un.
    d.queue.enqueue("c", undefined, { messageId: "" });
    await flush();
    expect(d.calls.at(-1)?.messageId).toBe("m1");
  });

  it("le délai plafonne à 5 minutes, même à un essai démesuré", () => {
    expect(backoffMs(20)).toBe(300_000);
    expect(backoffMs(10_000)).toBe(300_000);
  });

  it("réessais épuisés : le dernier « retry » est un échec, sans minuteur de plus", async () => {
    const d = decor(["retry", "retry", "retry"], { maxRetries: 1 });
    d.queue.enqueue("a");
    await flush();
    await d.fire();
    expect(d.calls.map((c) => [c.attempt, c.last])).toEqual([
      [0, false],
      [1, true],
    ]);
    expect(d.timers).toHaveLength(1);
    expect(d.queue.failedTotal).toBe(1);
    expect(d.settled).toEqual([["a", "m1", "failed"]]);
  });

  it("maxRetries 0 : le premier essai est déjà le dernier", async () => {
    const d = decor(["retry"], { maxRetries: 0 });
    d.queue.enqueue("a");
    await flush();
    expect(d.calls[0]!.last).toBe(true);
    expect(d.timers).toHaveLength(0);
    expect(d.queue.failedTotal).toBe(1);
  });

  it("« cancelled » n'entre dans aucun compteur, mais se règle", async () => {
    const d = decor(["cancelled"]);
    d.queue.enqueue("a");
    await flush();
    expect([d.queue.sentTotal, d.queue.failedTotal]).toEqual([0, 0]);
    expect(d.settled).toEqual([["a", "m1", "cancelled"]]);
  });

  it("un verdict inconnu (send JavaScript sans types) compte comme échec, jamais comme envoi", async () => {
    const d = decor([], {
      send: () => Promise.resolve(JSON.parse('"oui"')),
    });
    d.queue.enqueue("a");
    await flush();
    expect([d.queue.sentTotal, d.queue.failedTotal]).toEqual([0, 1]);
    expect(d.settled).toEqual([["a", "m1", "failed"]]);
  });

  it.each([Number.NaN, -5, Number.NEGATIVE_INFINITY])(
    "un backoff qui rend %s devient un délai nul, jamais un minuteur absurde",
    async (value) => {
      const d = decor(["retry", "sent"], { backoff: () => value });
      d.queue.enqueue("a");
      await flush();
      expect(d.timers.map((t) => t.ms)).toEqual([0]);
      await d.fire();
      expect(d.queue.sentTotal).toBe(1);
    },
  );
});

describe("DeliveryQueue — bornes", () => {
  it("file pleine : le nouveau est jeté, compté, réglé « dropped » avec une clé", async () => {
    const d = decor([], { maxQueue: 2 });
    const admitted = ["a", "b", "c", "d", "e"].map((p) => d.queue.enqueue(p));
    expect(admitted).toEqual([true, true, false, false, false]);
    expect(d.queue.droppedTotal).toBe(3);
    expect(d.saturations).toEqual([1]);
    expect(d.settled.map(([p, id, s]) => [p, id !== "", s])).toEqual([
      ["c", true, "dropped"],
      ["d", true, "dropped"],
      ["e", true, "dropped"],
    ]);
    await flush();
    expect(d.calls.map((c) => c.payload)).toEqual(["a", "b"]);
  });

  it("sans onSettled, un message jeté ne coûte aucun identifiant", () => {
    let minted = 0;
    const d = decor(
      [],
      {
        maxQueue: 1,
        newMessageId: () => `m${++minted}`,
      },
      false,
    );
    d.queue.enqueue("a");
    for (let i = 0; i < 50; i++) d.queue.enqueue("x");
    expect(minted).toBe(0);
  });

  it("annonce une perte sur cent, pas chacune", () => {
    const d = decor([], { maxQueue: 1 });
    d.queue.enqueue("a");
    for (let i = 0; i < 250; i++) d.queue.enqueue("x");
    expect(d.saturations).toEqual([1, 100, 200]);
  });

  it("les réessais en attente COMPTENT dans la borne — la mémoire reste bornée sous une destination morte", async () => {
    const d = decor(
      Array.from({ length: 1000 }, () => "retry" as const),
      { maxQueue: 3, maxConcurrent: 1, maxRetries: 5 },
    );
    for (let round = 0; round < 50; round++) {
      d.queue.enqueue(`r${round}`);
      await flush();
      expect(d.queue.pending + d.queue.inFlight).toBeLessThanOrEqual(3 + 1);
    }
    expect(d.queue.droppedTotal).toBeGreaterThan(0);
    expect(d.live()).toBeLessThanOrEqual(3 + 1);
  });

  it("un réessai déjà admis n'est jamais jeté à sa reprise", async () => {
    const d = decor(["retry", "sent"], { maxQueue: 1, maxConcurrent: 1 });
    d.queue.enqueue("a");
    await flush();
    expect(d.queue.pending).toBe(1); // le réessai attend
    expect(d.queue.enqueue("b")).toBe(false); // la place est la sienne
    await d.fire();
    expect(d.queue.droppedTotal).toBe(1);
    expect(d.calls.map((c) => [c.payload, c.attempt])).toEqual([
      ["a", 0],
      ["a", 1],
    ]);
  });

  it("au plus maxConcurrent envois en vol, ordre d'arrivée respecté", async () => {
    let peak = 0;
    const order: string[] = [];
    const release: (() => void)[] = [];
    const d = decor([], {
      maxConcurrent: 2,
      send: (job) =>
        new Promise<DeliveryOutcome>((resolve) => {
          order.push(job.payload);
          release.push(() => resolve("sent"));
        }),
    });
    for (const p of ["a", "b", "c", "d", "e"]) d.queue.enqueue(p);
    await flush();
    expect(d.queue.inFlight).toBe(2);
    while (release.length > 0) {
      peak = Math.max(peak, d.queue.inFlight);
      release.shift()!();
      await flush();
    }
    expect(peak).toBe(2);
    expect(order).toEqual(["a", "b", "c", "d", "e"]);
    expect(d.queue.sentTotal).toBe(5);
    expect([d.queue.pending, d.queue.inFlight]).toEqual([0, 0]);
  });

  it("gros volume : 100 000 messages, FIFO, anneau qui grandit et tourne", async () => {
    const seen: number[] = [];
    const d = decor(
      [],
      {
        maxQueue: 100_000,
        maxConcurrent: 8,
        send: async (job) => {
          seen.push(Number(job.payload));
          return "sent";
        },
      },
      false,
    );
    for (let i = 0; i < 100_000; i++) d.queue.enqueue(String(i));
    while (d.queue.sentTotal < 100_000) await flush();
    expect(seen.length).toBe(100_000);
    expect(seen.every((v, i) => v === i)).toBe(true);
    expect(d.queue.pending).toBe(0);
  });
});

describe("DeliveryQueue — délais", () => {
  it.each([Number.NaN, Number.POSITIVE_INFINITY, -1])(
    "delayMs %s → RangeError, rien n'est déposé",
    (value) => {
      const d = decor([]);
      expect(() => d.queue.enqueue("a", undefined, { delayMs: value })).toThrow(
        RangeError,
      );
      expect(d.queue.pending).toBe(0);
    },
  );

  it("delayMs : le premier essai attend son échéance", async () => {
    const d = decor([]);
    d.queue.enqueue("a", undefined, { delayMs: 60_000 });
    await flush();
    expect(d.calls).toHaveLength(0);
    expect(d.queue.pending).toBe(1);
    expect(d.timers.map((t) => t.ms)).toEqual([60_000]);
    await d.fire();
    expect(d.calls.map((c) => c.attempt)).toEqual([0]);
  });

  it("au-delà de 2³¹−1 ms, l'attente se fait par tranches — jamais un départ immédiat", async () => {
    const d = decor([]);
    const year = 365 * 24 * 3600 * 1000;
    d.queue.enqueue("a", undefined, { delayMs: year });
    const hops: number[] = [];
    while (d.calls.length === 0) {
      const t = d.timers.find((x) => !x.cancelled)!;
      expect(t.ms).toBeLessThanOrEqual(MAX_TIMER_DELAY_MS);
      hops.push(t.ms);
      await d.fire();
    }
    expect(hops.reduce((a, b) => a + b, 0)).toBe(year);
    expect(hops.length).toBe(Math.ceil(year / MAX_TIMER_DELAY_MS));
    expect(d.queue.pending).toBe(0);
  });
});

describe("DeliveryQueue — planificateur défaillant", () => {
  it("un planificateur qui rappelle SANS attendre ne casse rien", async () => {
    let cancels = 0;
    const d = decor(["retry", "sent"], {
      schedule: (fn) => {
        fn();
        return () => void cancels++;
      },
    });
    d.queue.enqueue("a");
    while (d.queue.sentTotal === 0) await flush();
    expect(d.calls.map((c) => c.attempt)).toEqual([0, 1]);
    expect(d.queue.pending).toBe(0);
    // Le minuteur déjà parti n'est pas retenu : l'arrêt n'a rien à annuler.
    d.queue.shutdown();
    expect(cancels).toBe(0);
  });

  it("un planificateur qui rappelle DEUX fois n'envoie qu'une fois", async () => {
    const again: { fn: (() => void) | null } = { fn: null };
    const d = decor(["retry", "sent"], {
      schedule: (fn) => {
        again.fn = fn;
        return () => undefined;
      },
    });
    d.queue.enqueue("a");
    await flush();
    again.fn?.();
    again.fn?.();
    await flush();
    expect(d.calls.map((c) => c.attempt)).toEqual([0, 1]);
    expect(d.queue.pending).toBe(0);
  });

  it("un planificateur qui lève perd le message, le compte et le règle", async () => {
    const boom = new Error("pas de minuteur");
    const d = decor(["retry"], {
      schedule: () => {
        throw boom;
      },
    });
    d.queue.enqueue("a");
    await flush();
    expect(d.queue.failedTotal).toBe(1);
    expect(d.queue.pending).toBe(0);
    expect(d.errors).toEqual([boom]);
    expect(d.settled).toEqual([["a", "m1", "failed"]]);
  });
});

describe("DeliveryQueue — exceptions (aucune ne tue la file)", () => {
  it("send qui lève SYNCHRONEMENT ou qui rejette : échec compté, rapporté", async () => {
    const sync = new Error("sync");
    const async_ = new Error("async");
    let n = 0;
    const d = decor([], {
      send: () => {
        if (n++ === 0) throw sync;
        return Promise.reject(async_);
      },
    });
    d.queue.enqueue("a");
    d.queue.enqueue("b");
    await flush();
    expect(d.queue.failedTotal).toBe(2);
    expect(d.errors).toEqual([sync, async_]);
    expect(d.queue.inFlight).toBe(0);
  });

  it("onError qui lève lui-même : avalé, la file continue", async () => {
    const d = decor([], {
      send: async () => {
        throw new Error("x");
      },
      onError: () => {
        throw new Error("rapporteur cassé");
      },
    });
    d.queue.enqueue("a");
    d.queue.enqueue("b");
    await flush();
    expect(d.queue.failedTotal).toBe(2);
  });

  it("onSettled et onSaturated qui lèvent : rapportés, rien n'est interrompu", async () => {
    const d = decor([], {
      maxQueue: 1,
      onSettled: () => {
        throw new Error("settled");
      },
      onSaturated: () => {
        throw new Error("saturated");
      },
    });
    d.queue.enqueue("a");
    expect(d.queue.enqueue("b")).toBe(false);
    await flush();
    expect(d.queue.sentTotal).toBe(1);
    expect(
      d.errors.map((e) => (e instanceof Error ? e.message : String(e))),
    ).toEqual(["saturated", "settled", "settled"]);
  });

  it("newMessageId qui lève : au dépôt avec rangement → refusé ; à l'essai → échec", async () => {
    const { store } = memoryStore();
    const bad = () => {
      throw new Error("ids");
    };
    const withStore = decor([], { store, newMessageId: bad });
    expect(withStore.queue.enqueue("a")).toBe(false);

    const plain = decor([], { newMessageId: bad });
    expect(plain.queue.enqueue("a")).toBe(true);
    await flush();
    expect(plain.queue.failedTotal).toBe(1);
    expect(plain.calls).toHaveLength(0);
  });

  it("un rangement qui lève est rapporté ; l'envoi a lieu quand même", async () => {
    const d = decor([], {
      store: {
        put: () => {
          throw new Error("put");
        },
        remove: () => {
          throw new Error("remove");
        },
      },
    });
    d.queue.enqueue("a");
    await flush();
    expect(d.queue.sentTotal).toBe(1);
    expect(
      d.errors.map((e) => (e instanceof Error ? e.message : String(e))),
    ).toEqual(["put", "remove"]);
  });
});

describe("DeliveryQueue — réentrance et arrêt", () => {
  it("un send qui redépose dans la file reste borné — pas de boucle infinie", async () => {
    let sends = 0;
    const d = decor(
      [],
      {
        maxQueue: 10,
      },
      false,
    );
    const q = new DeliveryQueue<string>({
      maxQueue: 10,
      maxConcurrent: 2,
      maxRetries: 0,
      send: async (job) => {
        sends++;
        if (sends < 1000) q.enqueue(job.payload); // chaque envoi en produit un autre
        return "sent";
      },
      newMessageId: () => String(sends),
      now: () => d.clock,
      schedule: () => () => undefined,
    });
    q.enqueue("a");
    while (q.inFlight > 0 || q.pending > 0) await flush();
    expect(sends).toBe(1000);
    expect(q.droppedTotal).toBe(0);
  });

  it("arrêt : attentes annulées, dépôts refusés, compteurs d'attente à zéro", async () => {
    const d = decor(["retry"]);
    d.queue.enqueue("a");
    await flush();
    expect(d.live()).toBe(1);
    d.queue.shutdown();
    expect(d.live()).toBe(0);
    expect(d.queue.pending).toBe(0);
    expect(d.queue.enqueue("b")).toBe(false);
    expect(
      d.queue.restore([
        {
          payload: "c",
          context: undefined,
          attempt: 0,
          messageId: "k",
          dueAt: 0,
        },
      ]),
    ).toBe(0);
    await flush();
    expect(d.calls).toHaveLength(1);
  });

  it("arrêt pendant un envoi : il va à son terme et se compte ; un « retry » tardif n'est pas replanifié", async () => {
    const release: ((o: DeliveryOutcome) => void)[] = [];
    const d = decor([], {
      send: () =>
        new Promise<DeliveryOutcome>((resolve) => release.push(resolve)),
    });
    d.queue.enqueue("a");
    d.queue.enqueue("b");
    await flush();
    d.queue.shutdown();
    release[0]!("sent");
    release[1]!("retry");
    await flush();
    expect(d.queue.sentTotal).toBe(1);
    expect(d.live()).toBe(0);
    expect(d.queue.inFlight).toBe(0);
  });
});

describe("DeliveryQueue — contexte porté à plat", () => {
  it("le contexte voyage avec le message : essais, réessai, rangement, reprise, perte", async () => {
    interface ITarget {
      id: string;
    }
    const seen: (ITarget | undefined)[] = [];
    const settled: [ITarget | undefined, DeliverySettlement][] = [];
    const rows = new Map<string, IDeliveryRecord<string, ITarget>>();
    const t1: ITarget = { id: "wh_1" };
    const timers: (() => void)[] = [];
    let ids = 0;
    const outcomes: DeliveryOutcome[] = ["retry", "sent"];
    const q = new DeliveryQueue<string, ITarget>({
      maxQueue: 1,
      maxConcurrent: 1,
      maxRetries: 2,
      send: async (job) => {
        seen.push(job.context);
        return outcomes.shift() ?? "sent";
      },
      newMessageId: () => `m${++ids}`,
      now: () => 0,
      schedule: (fn) => {
        timers.push(fn);
        return () => undefined;
      },
      onSettled: (job, s) => void settled.push([job.context, s]),
      store: {
        put: (r) => void rows.set(r.messageId, r),
        remove: (id) => void rows.delete(id),
      },
    });
    q.enqueue("a", t1);
    expect(q.enqueue("b", { id: "wh_2" })).toBe(false); // jeté : le contexte suit quand même
    await flush();
    expect(rows.get("m1")!.context).toBe(t1); // rangé avec le réessai
    timers.shift()!();
    await flush();
    expect(seen).toEqual([t1, t1]); // le MÊME objet, sans copie
    expect(seen[1]).toBe(t1);
    expect(settled).toEqual([
      [{ id: "wh_2" }, "dropped"],
      [t1, "sent"],
    ]);

    const back = new DeliveryQueue<string, ITarget>({
      maxQueue: 1,
      maxConcurrent: 1,
      maxRetries: 0,
      send: async (job) => {
        seen.push(job.context);
        return "sent";
      },
      newMessageId: () => "x",
      now: () => 0,
      schedule: () => () => undefined,
    });
    back.restore([
      { payload: "r", context: t1, attempt: 0, messageId: "k", dueAt: 0 },
    ]);
    await flush();
    expect(seen.at(-1)).toBe(t1);
  });

  it("sans contexte, job.context vaut undefined", async () => {
    const d = decor([], {
      send: async (job) => {
        expect(job.context).toBeUndefined();
        return "sent";
      },
    });
    d.queue.enqueue("a");
    await flush();
    expect(d.queue.sentTotal).toBe(1);
  });
});

describe("DeliveryQueue — rangement hors mémoire", () => {
  it("range au dépôt et à chaque replanification, retire une fois réglé", async () => {
    const { rows, store } = memoryStore();
    const d = decor(["retry", "sent"], { store });
    const t0 = d.clock;
    d.queue.enqueue("a");
    expect([...rows.values()]).toEqual([
      { payload: "a", attempt: 0, messageId: "m1", dueAt: t0 },
    ]);
    await flush();
    expect(rows.get("m1")).toEqual({
      payload: "a",
      attempt: 1,
      messageId: "m1",
      dueAt: t0 + backoffMs(0),
    });
    await d.fire();
    expect(rows.size).toBe(0);
  });

  it("un dépôt différé est rangé avec son échéance", () => {
    const { rows, store } = memoryStore();
    const d = decor([], { store });
    d.queue.enqueue("a", undefined, { delayMs: 1_000 });
    expect(rows.get("m1")!.dueAt).toBe(d.clock + 1_000);
  });

  it("un message jeté (file pleine) n'est pas rangé", () => {
    const { rows, store } = memoryStore();
    const d = decor([], { store, maxQueue: 1 });
    d.queue.enqueue("a");
    d.queue.enqueue("b");
    expect([...rows.keys()]).toEqual(["m1"]);
  });

  it("l'arrêt garde les enregistrements ; restore les reprend à leur échéance", async () => {
    const { rows, store } = memoryStore();
    const first = decor(["retry"], { store });
    first.queue.enqueue("a");
    await flush();
    first.queue.shutdown();
    const kept = [...rows.values()];
    expect(kept).toHaveLength(1);

    const late = { ...kept[0]!, dueAt: first.clock - 1 };
    const next = decor([], { store });
    const future: IDeliveryRecord<string> = {
      payload: "b",
      context: undefined,
      attempt: 2,
      messageId: "kept-b",
      dueAt: next.clock + 30_000,
    };
    expect(next.queue.restore([late, future])).toBe(2);
    await flush();
    expect(next.calls.map((c) => [c.payload, c.attempt, c.messageId])).toEqual([
      ["a", 1, "m1"],
    ]);
    expect(next.timers.map((t) => t.ms)).toEqual([30_000]);
    await next.fire();
    expect(next.calls.at(-1)).toMatchObject({
      payload: "b",
      attempt: 2,
      messageId: "kept-b",
      last: false,
    });
    expect(rows.size).toBe(0);
  });

  it("restore s'arrête à la place manquante SANS rien jeter ni retirer du rangement", () => {
    const { rows, store } = memoryStore();
    const d = decor([], { store, maxQueue: 2 });
    const records = ["x", "y", "z", "w"].map((p) => ({
      payload: p,
      context: undefined,
      attempt: 0,
      messageId: `k-${p}`,
      dueAt: 0,
    }));
    for (const r of records) rows.set(r.messageId, r);
    expect(d.queue.restore(records)).toBe(2);
    expect(d.queue.droppedTotal).toBe(0);
    expect(rows.size).toBe(4);
  });

  it("enregistrements corrompus : numéro d'essai, échéance et identifiant assainis", async () => {
    const d = decor([], { maxRetries: 3 });
    const bad = [
      {
        payload: "neg",
        context: undefined,
        attempt: -3,
        messageId: "k1",
        dueAt: Number.NaN,
      },
      {
        payload: "frac",
        context: undefined,
        attempt: 1.5,
        messageId: "",
        dueAt: 0,
      },
      {
        payload: "over",
        context: undefined,
        attempt: 9,
        messageId: "k3",
        dueAt: Number.NEGATIVE_INFINITY,
      },
    ];
    expect(d.queue.restore(bad)).toBe(3);
    await flush();
    expect(
      d.calls.map((c) => [c.payload, c.attempt, c.messageId !== "", c.last]),
    ).toEqual([
      ["neg", 0, true, false],
      ["frac", 0, true, false],
      ["over", 9, true, true],
    ]);
  });
});
