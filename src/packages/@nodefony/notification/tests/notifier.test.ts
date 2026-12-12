/**
 * Le moteur des notifications (ADR-0031 N2-N4, décisions D1-D4 de #84) : envoi
 * direct, notification routée, identifiant stable, transaction de l'appelant,
 * rangement en base, reprise après redémarrage et après la mort d'une instance.
 *
 * Horloge, minuteurs et identifiants injectés : aucun temps réel. La base est la
 * boîte d'envoi MÉMOIRE du cœur, implémentation de référence du contrat que
 * SQLite, PostgreSQL, MariaDB et MongoDB passent à l'identique (banc partagé
 * `deliveryOutboxContract.ts`) — c'est ce qui permet d'éprouver ici la logique
 * du module sans serveur.
 */
import { describe, expect, it } from "vitest";
import {
  MemoryDeliveryOutbox,
  type DeliveryOutcome,
  type IDeliveryOutbox,
  type IOutboxRecord,
} from "nodefony";
import {
  MemoryChannel,
  NOTIFICATION_QUEUE,
  Notifier,
  NotificationError,
  type INotificationService,
  type INotifierOptions,
} from "../index";

interface ITimer {
  fn: () => void;
  at: number;
  cancelled: boolean;
}

/** Laisse passer les microtâches et les écritures enchaînées. */
async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise((r) => setImmediate(r));
}

/** Horloge et minuteurs partagés par toutes les instances d'un cas. */
function world() {
  let clock = 1_000_000;
  let ids = 0;
  const timers: ITimer[] = [];
  const logs: [string, string][] = [];
  const make = (
    instanceId: string,
    over: Partial<INotifierOptions> = {},
  ): Notifier =>
    new Notifier({
      maxQueue: 100,
      maxConcurrent: 4,
      maxRetries: 3,
      instanceId,
      leaseMs: 300_000,
      sweepIntervalMs: 60_000,
      now: () => clock,
      schedule: (fn, ms) => {
        const t: ITimer = { fn, at: clock + ms, cancelled: false };
        timers.push(t);
        return () => {
          t.cancelled = true;
        };
      },
      newMessageId: () => `m${++ids}`,
      // Aucune gigue par défaut : les cas existants gardent la période exacte.
      random: () => 0,
      log: (message, severity) => void logs.push([severity, message]),
      ...over,
    });
  /** Avance l'horloge en déclenchant chaque minuteur échu, dans l'ordre. */
  const advance = async (ms: number): Promise<void> => {
    const target = clock + ms;
    for (;;) {
      const due = timers
        .filter((t) => !t.cancelled && t.at <= target)
        .sort((a, b) => a.at - b.at)[0];
      if (due === undefined) break;
      due.cancelled = true;
      clock = Math.max(clock, due.at);
      due.fn();
      await settle();
    }
    clock = target;
    await settle();
  };
  return {
    make,
    advance,
    logs,
    get clock() {
      return clock;
    },
  };
}

/**
 * Transaction simulée, fidèle au contrat : ses écritures n'atteignent la base
 * qu'à la validation, ses rappels `afterCommit` partent APRÈS, et une annulation
 * n'en laisse rien.
 */
class FakeTransaction {
  readonly writes: IOutboxRecord[] = [];
  readonly #callbacks: (() => void)[] = [];
  afterCommit(callback: () => void): void {
    this.#callbacks.push(callback);
  }
  async commit(outbox: IDeliveryOutbox<unknown>): Promise<void> {
    for (const record of this.writes) await outbox.insert(record);
    for (const callback of this.#callbacks) callback();
  }
}

/** Boîte d'envoi qui range dans la transaction de l'appelant quand il en donne une. */
function transactionalOutbox(inner: MemoryDeliveryOutbox) {
  const outbox: IDeliveryOutbox<unknown> = {
    insert: (record, transaction) => {
      if (transaction instanceof FakeTransaction) {
        transaction.writes.push(record);
        return Promise.resolve();
      }
      return inner.insert(record);
    },
    reschedule: (...a) => inner.reschedule(...a),
    remove: (id) => inner.remove(id),
    renew: (...a) => inner.renew(...a),
    claimExpired: (...a) => inner.claimExpired(...a),
    release: (...a) => inner.release(...a),
    releaseOne: (...a) => inner.releaseOne(...a),
    count: (q) => inner.count(q),
  };
  return outbox;
}

/** Verdicts dictés, dans l'ordre ; ensuite `sent`. */
function scripted(...outcomes: DeliveryOutcome[]) {
  return () => outcomes.shift() ?? "sent";
}

const MAIL = { to: "a@example.org", subject: "Bienvenue" };
const SMS = { to: "+33600000000", text: "Code : 123456" };

describe.each([
  ["sans base (mémoire)", false],
  ["avec base (boîte d'envoi)", true],
] as const)("Notifier — %s", (_label, durable) => {
  const open = (w: ReturnType<typeof world>, id = "pod-a") => {
    const outbox = durable ? new MemoryDeliveryOutbox() : null;
    const notifier = w.make(id);
    const mail = new MemoryChannel<typeof MAIL>("mail", scripted("retry"));
    const sms = new MemoryChannel<typeof SMS>("sms");
    notifier.registerChannel(mail);
    notifier.registerChannel(sms);
    notifier.start(outbox);
    return { notifier, mail, sms, outbox };
  };

  it("envoi direct : le canal reçoit le message, sous l'identifiant rendu, le MÊME au réessai", async () => {
    const w = world();
    const { notifier, mail, outbox } = open(w);
    const id = await notifier.send("mail", MAIL);
    await settle();
    await w.advance(5_000); // délai du premier réessai
    expect(
      mail.deliveries.map((d) => [d.messageId, d.attempt, d.outcome]),
    ).toEqual([
      [id, 0, "retry"],
      [id, 1, "sent"],
    ]);
    expect(mail.deliveries[1]?.message).toEqual(MAIL);
    expect(notifier.status()).toMatchObject({ durable, sentTotal: 1 });
    if (outbox !== null) {
      expect(await outbox.count(NOTIFICATION_QUEUE)).toBe(0);
    }
  });

  it("notification routée : chaque canal reçoit le sien, par la même file", async () => {
    const w = world();
    const { notifier, mail, sms } = open(w);
    const ids = await notifier.notify({ mail: MAIL, sms: SMS });
    await settle();
    await w.advance(5_000);
    expect(ids.mail).toBeTypeOf("string");
    expect(ids.sms).toBeTypeOf("string");
    expect(ids.mail).not.toBe(ids.sms);
    expect(sms.deliveries.map((d) => [d.messageId, d.message])).toEqual([
      [ids.sms, SMS],
    ]);
    expect(mail.deliveries.map((d) => d.messageId)).toEqual([
      ids.mail,
      ids.mail,
    ]);
    expect(notifier.status().sentTotal).toBe(2);
  });

  it("le délai posé sur la notification routée vaut pour CHAQUE canal", async () => {
    const w = world();
    const { notifier, sms } = open(w);
    const ids = await notifier.notify({ sms: SMS }, { delayMs: 30_000 });
    await w.advance(29_999);
    expect(sms.deliveries).toEqual([]);
    await w.advance(1);
    expect(sms.deliveries.map((d) => d.messageId)).toEqual([ids.sms]);
  });

  it("canal inconnu : refus AVANT tout dépôt, même pour une notification routée", async () => {
    const w = world();
    const { notifier, sms, outbox } = open(w);
    await expect(notifier.send("fax", {})).rejects.toMatchObject({
      code: "NOTIFICATION_UNKNOWN_CHANNEL",
    });
    await expect(notifier.notify({ sms: SMS, fax: {} })).rejects.toBeInstanceOf(
      NotificationError,
    );
    await settle();
    expect(sms.deliveries).toEqual([]);
    expect(notifier.status().pending).toBe(0);
    if (outbox !== null) {
      expect(await outbox.count(NOTIFICATION_QUEUE)).toBe(0);
    }
  });

  it("transaction annulée : rien ne part ; validée : le message part après", async () => {
    const w = world();
    const inner = durable ? new MemoryDeliveryOutbox() : null;
    const outbox = inner === null ? null : transactionalOutbox(inner);
    const notifier = w.make("pod-a");
    const sms = new MemoryChannel<typeof SMS>("sms");
    notifier.registerChannel(sms);
    notifier.start(outbox);

    const rolledBack = new FakeTransaction();
    await notifier.send("sms", SMS, { transaction: rolledBack });
    await settle();
    await w.advance(10 * 60_000);
    expect(sms.deliveries).toEqual([]);
    if (inner !== null) expect(await inner.count(NOTIFICATION_QUEUE)).toBe(0);

    const committed = new FakeTransaction();
    const id = await notifier.send("sms", SMS, { transaction: committed });
    await settle();
    expect(sms.deliveries, "rien avant la validation").toEqual([]);
    await committed.commit(
      outbox ?? transactionalOutbox(new MemoryDeliveryOutbox()),
    );
    await settle();
    expect(sms.deliveries.map((d) => d.messageId)).toEqual([id]);
  });

  it("une transaction sans afterCommit est refusée nommément, rien n'est déposé", async () => {
    const w = world();
    const { notifier, sms } = open(w);
    await expect(
      notifier.send("sms", SMS, { transaction: {} }),
    ).rejects.toMatchObject({
      code: "NOTIFICATION_TRANSACTION_WITHOUT_COMMIT_HOOK",
    });
    await settle();
    expect(sms.deliveries).toEqual([]);
  });

  it("délai invalide : refusé avant tout dépôt", async () => {
    const w = world();
    const { notifier } = open(w);
    await expect(
      notifier.send("sms", SMS, { delayMs: -1 }),
    ).rejects.toMatchObject({ code: "NOTIFICATION_INVALID_DELAY" });
  });

  it("avant start et après stop : refus nommé", async () => {
    const w = world();
    const early = w.make("pod-a");
    early.registerChannel(new MemoryChannel<typeof SMS>("sms"));
    await expect(early.send("sms", SMS)).rejects.toMatchObject({
      code: "NOTIFICATION_NOT_STARTED",
    });
    const { notifier } = open(w, "pod-b");
    await notifier.stop();
    await expect(notifier.send("sms", SMS)).rejects.toMatchObject({
      code: "NOTIFICATION_NOT_STARTED",
    });
  });
});

describe("Notifier — sans base : la perte se compte et se dit", () => {
  it("file pleine : message jeté, compté, journalisé avec son identifiant", async () => {
    const w = world();
    const notifier = w.make("pod-a", { maxQueue: 1, maxConcurrent: 1 });
    notifier.registerChannel(new MemoryChannel<typeof SMS>("sms"));
    // Un envoi qui ne finit jamais occupe la seule place en vol.
    notifier.registerChannel({
      name: "slow",
      deliver: () => new Promise<DeliveryOutcome>(() => {}),
    });
    notifier.start(null);
    await notifier.send("slow", {});
    await settle();
    await notifier.send("sms", SMS); // la seule place d'attente
    const lost = await notifier.send("sms", SMS);
    expect(notifier.status().droppedTotal).toBe(1);
    expect(w.logs.some(([s, m]) => s === "WARNING" && m.includes(lost))).toBe(
      true,
    );
  });
});

describe("Notifier — avec base : redémarrage et instances multiples", () => {
  /** Une instance branchée sur la base partagée, ses canaux inscrits. */
  const instance = (
    w: ReturnType<typeof world>,
    outbox: MemoryDeliveryOutbox,
    id: string,
    respond?: () => DeliveryOutcome,
    over: Partial<INotifierOptions> = {},
  ) => {
    const notifier = w.make(id, over);
    const sms = new MemoryChannel<typeof SMS>("sms", respond);
    notifier.registerChannel(sms);
    notifier.start(outbox);
    return { notifier, sms };
  };

  it("un redémarrage pendant l'attente ne perd pas le message : repris, même identifiant", async () => {
    const w = world();
    const db = new MemoryDeliveryOutbox();
    const a = instance(w, db, "pod-a", scripted("retry"));
    const id = await a.notifier.send("sms", SMS);
    await settle();
    expect(a.sms.deliveries.map((d) => d.outcome)).toEqual(["retry"]);
    await a.notifier.stop(); // arrêt propre : bail rendu

    const b = instance(w, db, "pod-b");
    await b.notifier.recover();
    await w.advance(5_000); // échéance du réessai rangé
    expect(b.sms.deliveries.map((d) => [d.messageId, d.attempt])).toEqual([
      [id, 1],
    ]);
    await settle();
    expect(await db.count(NOTIFICATION_QUEUE)).toBe(0);
    expect(w.logs.some(([, m]) => m.includes("reprise(s) de la base"))).toBe(
      true,
    );
  });

  it("instance MORTE : ses messages restent à elle jusqu'à l'expiration du bail, puis une autre les reprend", async () => {
    const w = world();
    const db = new MemoryDeliveryOutbox();
    // pod-a meurt après son premier essai : ses minuteurs ne partent jamais
    // (ni réessai, ni balayage), et il ne rend pas ses baux.
    const a = instance(w, db, "pod-a", () => "retry", {
      schedule: () => () => {},
    });
    const id = await a.notifier.send("sms", SMS);
    await settle();
    expect(a.sms.deliveries).toHaveLength(1);

    const b = instance(w, db, "pod-b");
    await b.notifier.recover();
    expect(b.sms.deliveries, "bail vivant : jamais repris").toEqual([]);
    await w.advance(240_000);
    expect(b.sms.deliveries, "bail encore vivant à 4 min").toEqual([]);
    await w.advance(60_000); // bail de 5 min expiré, balayage suivant
    expect(b.sms.deliveries.map((d) => [d.messageId, d.attempt])).toEqual([
      [id, 1],
    ]);
  });

  it("une instance VIVANTE prolonge ses baux : personne ne reprend ses messages", async () => {
    const w = world();
    const db = new MemoryDeliveryOutbox();
    const a = instance(w, db, "pod-a", () => "retry", { maxRetries: 50 });
    await a.notifier.recover();
    await a.notifier.send("sms", SMS);
    await settle();
    const b = instance(w, db, "pod-b");
    await b.notifier.recover();
    await w.advance(20 * 60_000); // quatre durées de bail
    expect(b.sms.deliveries).toEqual([]);
    expect(a.sms.deliveries.length).toBeGreaterThan(1);
  });

  it("le balayage se réarme avec une gigue vers le bas : jamais après la période", async () => {
    // Des instances démarrées ensemble balaieraient en phase, chacune relisant
    // les mêmes candidats ; la gigue les déphase sans jamais retarder un
    // balayage, donc sans toucher à l'invariant leaseMs ≥ 2 × période.
    const w = world();
    const db = new MemoryDeliveryOutbox();
    const draws = [0, 0.5, 0.999];
    let k = 0;
    const delays: number[] = [];
    const armed: (() => void)[] = [];
    const a = instance(w, db, "pod-a", undefined, {
      random: () => draws[k++] ?? 0,
      schedule: (fn, ms) => {
        delays.push(ms);
        armed.push(fn);
        return () => {};
      },
    });
    await a.notifier.recover();
    for (let i = 0; i < 2; i++) {
      armed.shift()?.();
      await settle();
    }
    expect(delays).toHaveLength(3);
    expect(delays[0]).toBe(60_000);
    expect(delays[1]).toBe(54_000);
    expect(delays[2]).toBeCloseTo(60_000 * (1 - 0.2 * 0.999), 6);
    for (const ms of delays) {
      expect(ms).toBeLessThanOrEqual(60_000);
      expect(ms).toBeGreaterThan(48_000);
    }
  });

  it("file pleine à la validation : le message reste en base, bail rendu, repris quand la place revient", async () => {
    const w = world();
    const db = new MemoryDeliveryOutbox();
    let release: (outcome: DeliveryOutcome) => void = () => {};
    const notifier = w.make("pod-a", { maxQueue: 1, maxConcurrent: 1 });
    const sms = new MemoryChannel<typeof SMS>("sms");
    // Le premier envoi reste en vol tant qu'on ne le libère pas.
    notifier.registerChannel({
      name: "slow",
      deliver: () =>
        new Promise<DeliveryOutcome>((resolve) => {
          release = resolve;
        }),
    });
    notifier.registerChannel(sms);
    notifier.start(db);
    await notifier.recover();
    await notifier.send("slow", {});
    await notifier.send("sms", SMS, { delayMs: 1_000 }); // occupe la seule place
    const kept = await notifier.send("sms", SMS);
    await settle();
    expect(w.logs.some(([s, m]) => s === "WARNING" && m.includes(kept))).toBe(
      true,
    );
    expect(notifier.status().droppedTotal, "en base, rien n'est perdu").toBe(0);
    release("sent");
    await w.advance(60_000); // la place est revenue ; le balayage reprend
    await settle();
    expect(sms.deliveries.map((d) => d.messageId)).toContain(kept);
  });

  it("ligne d'un format inconnu : jamais jetée, signalée UNE fois avec son identifiant", async () => {
    const w = world();
    const db = new MemoryDeliveryOutbox();
    await db.insert({
      messageId: "m-future",
      queue: NOTIFICATION_QUEUE,
      formatVersion: 99,
      attempt: 0,
      dueAt: 0,
      createdAt: 0,
      body: { anything: true },
      claimedBy: null,
      leaseUntil: 0,
    });
    const b = instance(w, db, "pod-b");
    await b.notifier.recover();
    await w.advance(3 * 60_000);
    expect(b.sms.deliveries).toEqual([]);
    expect(await db.count(NOTIFICATION_QUEUE)).toBe(1);
    const reports = w.logs.filter(([, m]) => m.includes("m-future"));
    expect(reports).toHaveLength(1);
    expect(reports[0]?.[0]).toBe("ERROR");
  });
});

describe("NotificationService — typage par le registre des canaux", () => {
  it("send n'accepte que le message du canal nommé", () => {
    // Vérifié à la COMPILATION (typecheck des tests) ; rien ne s'exécute ici.
    const call = (s: INotificationService) => {
      void s.send("mail", MAIL);
      // @ts-expect-error — un SMS n'est pas un courriel
      void s.send("mail", SMS);
      // @ts-expect-error — canal absent du registre
      void s.send("fax", {});
      void s.notify({ mail: MAIL, sms: SMS });
    };
    expect(call).toBeTypeOf("function");
  });
});
