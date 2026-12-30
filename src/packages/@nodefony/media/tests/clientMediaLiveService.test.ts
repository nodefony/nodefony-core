/**
 * Le service du direct (`media/nodefony`, MIGRATION § 2 bis), sur une horloge
 * et un producteur simulés : partage, présence, grâce, places, relance,
 * abandon, silence, arrêts.
 */
import { createTestModule } from "nodefony/testing";
import { describe, expect, it, vi } from "vitest";
import { Injector } from "nodefony";
import {
  MediaLiveService,
  MediaRecordingsService,
} from "../nodefony";
import type {
  IMediaClock,
  IMediaLiveGroup,
  IMediaLiveOpenOptions,
  IMediaLiveProcess,
  IMediaLiveProducer,
  IMediaLiveProgress,
  IMediaLiveRun,
  MediaLiveEvent,
} from "../nodefony";

/** Une horloge qu'on avance à la main ; elle compte ses minuteurs. */
class ManualClock implements IMediaClock {
  #now = 0;
  readonly timers = new Set<{ at: number; every?: number; run: () => void }>();
  now(): number {
    return this.#now;
  }
  after(ms: number, run: () => void): () => void {
    const timer = { at: this.#now + ms, run };
    this.timers.add(timer);
    return () => void this.timers.delete(timer);
  }
  every(ms: number, run: () => void): () => void {
    const timer = { at: this.#now + ms, every: ms, run };
    this.timers.add(timer);
    return () => void this.timers.delete(timer);
  }
  /** Avance de `ms`, et laisse finir les promesses entre deux minuteurs. */
  async advance(ms: number): Promise<void> {
    const end = this.#now + ms;
    await flush();
    for (;;) {
      const next = [...this.timers]
        .filter((t) => t.at <= end)
        .toSorted((a, b) => a.at - b.at)[0];
      if (next === undefined) break;
      this.#now = next.at;
      if (next.every === undefined) this.timers.delete(next);
      else next.at += next.every;
      next.run();
      await flush();
    }
    this.#now = end;
  }
}
const flush = (): Promise<void> => new Promise((r) => setImmediate(r));

/** Attend une ouverture : son attente se compte à l'horloge simulée. */
async function settled<T>(clock: ManualClock, work: Promise<T>): Promise<T> {
  const state = { done: false };
  const end = work.finally(() => (state.done = true));
  for (let i = 0; i < 100 && !state.done; i++) await clock.advance(10);
  return end;
}

/** Un lancement simulé : ses fichiers, en mémoire. */
class FakeProcess implements IMediaLiveProcess {
  readonly files = new Map<string, string>();
  readonly stop = vi.fn(() => {
    this.files.clear();
    return this.stopping;
  });
  stopping: Promise<void> = Promise.resolve();
  next: number;
  constructor(
    readonly run: IMediaLiveRun,
    readonly playlist = "video.m3u8",
  ) {
    this.next = run.startNumber;
  }
  readonly source = {
    playlist: "video.m3u8",
    read: (name: string) => {
      const text = this.files.get(name);
      return Promise.resolve(
        text === undefined ? null : new TextEncoder().encode(text),
      );
    },
  };
  /** Écrit `n` segments de plus dans une liste. */
  write(n = 1, list = "video.m3u8", target = 2): void {
    this.next += n;
    const first = Math.max(this.run.startNumber, this.next - 5);
    const lines = ["#EXTM3U", `#EXT-X-TARGETDURATION:${target}`];
    lines.push(`#EXT-X-MEDIA-SEQUENCE:${first}`);
    for (let i = first; i < this.next; i++) {
      lines.push("#EXTINF:2,", `s${i}.aac`);
      this.files.set(`s${i}.aac`, "0123456789");
    }
    this.files.set(list, lines.join("\n"));
  }
}

class Producer implements IMediaLiveProducer {
  readonly runs: FakeProcess[] = [];
  /** Ce que fait chaque lancement avant de rendre la main. */
  onStart: (p: FakeProcess) => Promise<void> | void = (p) => p.write(2);
  async start(run: IMediaLiveRun): Promise<IMediaLiveProcess> {
    const p = new FakeProcess(run);
    this.runs.push(p);
    await this.onStart(p);
    return p;
  }
  get last(): FakeProcess {
    const p = this.runs.at(-1);
    if (p === undefined) throw new Error("aucun lancement");
    return p;
  }
}

class TestLiveService extends MediaLiveService {
  protected override readonly clock = new ManualClock();
  get manual(): ManualClock {
    return this.clock;
  }
}

function setup(
  options: Partial<IMediaLiveGroup> = {},
  live: Record<string, unknown> = {},
) {
  const module = createTestModule();
  module.options = { ...module.options, live };
  const service = new TestLiveService(module);
  const log = vi.spyOn(service, "log");
  const producers = new Map<string, Producer>();
  const producer = (id: string): Producer => {
    const p = producers.get(id) ?? new Producer();
    producers.set(id, p);
    return p;
  };
  const group: IMediaLiveGroup = { open: producer, pollMs: 10, ...options };
  service.register("tv", group);
  const ask = async (
    id: string,
    viewer?: string,
    file = "index.m3u8",
    range?: string,
  ) =>
    service.respond(
      "tv",
      id,
      file,
      viewer === undefined ? {} : { viewer },
      range,
    );
  return { module, service, clock: service.manual, log, producer, ask };
}

describe("MediaLiveService — partage et présence", () => {
  it("deux spectateurs, un seul producteur ; les adresses gardent le spectateur", async () => {
    const { service, producer, ask } = setup();
    const [a, b] = await Promise.all([ask("un", "alice"), ask("un", "bob")]);
    expect([a.status, b.status]).toEqual([200, 200]);
    expect(a.body).toContain("s0.aac?viewer=alice");
    expect(producer("un").runs).toHaveLength(1);
    expect(service.lives()).toMatchObject([
      { group: "tv", id: "un", viewers: 2, attempts: 1 },
    ]);
  });

  it("sert un segment, et sa plage", async () => {
    const { ask } = setup();
    await ask("un");
    expect((await ask("un", "a", "s0.aac")).status).toBe(200);
    const part = await ask("un", "a", "s0.aac", "bytes=2-4");
    expect(part.status).toBe(206);
    expect(part.headers["content-range"]).toBe("bytes 2-4/10");
  });

  it("s'arrête après le délai de grâce, pas avant ; une requête le repousse", async () => {
    const { service, clock, producer, ask } = setup();
    await ask("un", "a");
    const keep = async (ms: number) => {
      for (let t = 0; t < ms; t += 2000) {
        producer("un").last.write();
        await clock.advance(2000);
      }
    };
    await keep(18_000);
    expect(service.lives()).toHaveLength(1);
    await ask("un", "a", "video.m3u8");
    await keep(18_000);
    expect(service.lives()).toHaveLength(1);
    expect(service.touch("tv", "un", "a")).toBe(true);
    await keep(22_000);
    expect(service.lives()).toHaveLength(0);
    expect(producer("un").last.stop).toHaveBeenCalledTimes(1);
    expect(service.touch("tv", "un", "a")).toBe(false);
    // Plus aucun direct : plus aucun minuteur.
    expect(clock.timers.size).toBe(0);
  });

  it("qui attend le premier segment est là : ni la grâce ni une place pleine ne l'en chasse", async () => {
    const { service, clock, producer, ask } = setup(
      { graceMs: 4000 },
      { maxLives: 1 },
    );
    producer("un").onStart = () => undefined;
    const waiting = ask("un", "a");
    await clock.advance(10_000);
    expect((await ask("deux", "b")).status).toBe(503);
    expect(service.lives().map((l) => l.id)).toEqual(["un"]);
    producer("un").last.write(2);
    expect((await waiting).status).toBe(200);
  });

  it("un lecteur oublié, qui relit sa liste, ne rouvre pas un direct fermé", async () => {
    const { service, producer, ask } = setup();
    await ask("un", "a");
    await service.stop("tv", "un");
    expect((await ask("un", "a", "video.m3u8")).status).toBe(404);
    expect(producer("un").runs).toHaveLength(1);
    expect((await ask("un", "a")).status).toBe(200);
    expect(producer("un").runs).toHaveLength(2);
  });

  it("`oneLivePerViewer` : changer ferme ce qu'on quitte, sauf s'il reste quelqu'un", async () => {
    const { service, ask } = setup({ oneLivePerViewer: true });
    await ask("un", "a");
    await ask("un", "b");
    await ask("deux", "a");
    expect(service.lives().map((l) => l.id)).toEqual(["un", "deux"]);
    await ask("deux", "b");
    expect(service.lives().map((l) => l.id)).toEqual(["deux"]);
  });

  it("sans elle, un mur d'images ouvre plusieurs directs", async () => {
    const { service, ask } = setup();
    await ask("un", "a");
    await ask("deux", "a");
    expect(service.lives()).toHaveLength(2);
  });

  it("groupe ou identifiant inconnu : 404 ; ouverture en erreur : 502 sans détail", async () => {
    const { service, ask } = setup({
      open: (id) => {
        if (id === "casse") throw new Error("/secret");
        return null;
      },
    });
    expect((await service.respond("radio", "x", "index.m3u8")).status).toBe(
      404,
    );
    expect((await ask("inconnu")).status).toBe(404);
    const r = await ask("casse");
    expect(r.status).toBe(502);
    expect(r.body).not.toContain("secret");
    expect(service.lives()).toHaveLength(0);
  });
});

describe("MediaLiveService — places", () => {
  it("pleines et regardées : 503 ; un direct délaissé cède la sienne", async () => {
    const { service, clock, producer, ask } = setup({}, { maxLives: 2 });
    await ask("un", "a");
    await ask("deux", "b");
    const refused = await ask("trois", "c");
    expect(refused.status).toBe(503);
    expect(refused.body).toContain("2 direct");
    expect(producer("trois").runs).toHaveLength(0);
    await clock.advance(5000);
    await ask("deux", "b", "video.m3u8");
    await clock.advance(1500);
    // « un » : 6,5 s sans rien demander ; « deux » : 1,5 s.
    expect((await ask("trois", "c")).status).toBe(200);
    expect(service.lives().map((l) => l.id)).toEqual(["deux", "trois"]);
  });

  it("la limite d'un groupe s'ajoute à la limite globale", async () => {
    const { service, ask } = setup({ maxLives: 1 });
    const other = new Producer();
    service.register("regie", { open: () => other, pollMs: 10 });
    await ask("un", "a");
    expect((await ask("deux", "b")).status).toBe(503);
    expect((await service.respond("regie", "x", "index.m3u8")).status).toBe(
      200,
    );
  });

  it("le suivant attend que la source du précédent soit rendue", async () => {
    const { service, producer, ask } = setup({ oneLivePerViewer: true });
    await ask("un", "a");
    let release = (): void => undefined;
    producer("un").last.stopping = new Promise((r) => (release = r));
    const next = ask("deux", "a");
    await flush();
    await flush();
    expect(producer("deux").runs).toHaveLength(0);
    release();
    expect((await next).status).toBe(200);
    expect(service.lives().map((l) => l.id)).toEqual(["deux"]);
  });

  it("un arrêt qui ne finit pas ne bloque pas le suivant au-delà de `stopMs`", async () => {
    const { clock, log, producer, ask } = setup({ oneLivePerViewer: true });
    await ask("un", "a");
    producer("un").last.stopping = new Promise(() => undefined);
    const next = ask("deux", "a");
    await clock.advance(5000);
    expect((await next).status).toBe(200);
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("pas arrêté"),
      "WARNING",
    );
  });
});

describe("MediaLiveService — relance et abandon", () => {
  it("sorti : relancé après l'attente, la numérotation continue", async () => {
    const { clock, producer, ask } = setup();
    await ask("un", "a");
    const first = producer("un").last;
    first.write(3);
    first.run.end({ detail: "code 1" });
    await clock.advance(0);
    expect(first.run.signal.aborted).toBe(true);
    expect(first.stop).toHaveBeenCalledTimes(1);
    // Entre deux lancements : le lecteur est invité à réessayer.
    const wait = await ask("un", "a", "video.m3u8");
    expect([wait.status, wait.headers["retry-after"]]).toEqual([503, "1"]);
    await clock.advance(1000);
    const second = producer("un").last;
    expect(second).not.toBe(first);
    expect([second.run.attempt, second.run.startNumber]).toEqual([2, 5]);
    expect((await ask("un", "a", "video.m3u8")).body).toContain("s5.aac");
  });

  it("une attente commencée avant une relance aboutit après elle", async () => {
    const { clock, producer, ask } = setup();
    producer("un").onStart = (p) => {
      if (p.run.attempt === 1) p.run.end({ detail: "raté" });
      else p.write(2);
    };
    const waiting = ask("un", "a");
    await clock.advance(1000);
    expect((await waiting).status).toBe(200);
  });

  it("relance voulue par le producteur : tout de suite, sans échec", async () => {
    const { service, clock, producer, ask } = setup();
    await ask("un", "a");
    producer("un").last.run.end({ outcome: "restart" });
    await clock.advance(0);
    expect(producer("un").runs).toHaveLength(2);
    expect(service.lives()[0]?.failures).toBe(0);
  });

  it("un producteur qui se relance sans fin et sans segment est abandonné", async () => {
    const { service, clock, producer, ask } = setup({ maxFailures: 1 });
    producer("un").onStart = (p) => p.run.end({ outcome: "restart" });
    const waiting = ask("un", "a");
    await clock.advance(10_000);
    expect((await waiting).status).toBe(502);
    expect(producer("un").runs.length).toBeLessThan(6);
    expect(service.lives()).toHaveLength(0);
  });

  it("abandon après les échecs tolérés, avec la raison ; le détail reste au journal", async () => {
    const { service, clock, log, producer, ask } = setup({ maxFailures: 2 });
    producer("un").onStart = (p) =>
      p.run.end({ reason: "source injoignable", detail: "tcp://secret" });
    const waiting = ask("un", "a");
    await clock.advance(1000 + 2000);
    const r = await waiting;
    expect([r.status, r.body]).toEqual([502, '{"error":"source injoignable"}']);
    expect(producer("un").runs).toHaveLength(3);
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("tcp://secret"),
      "WARNING",
    );
    expect(service.lives()).toHaveLength(0);
    expect(clock.timers.size).toBe(0);
  });

  it("un refus définitif n'est pas relancé ; un `start` qui lève compte un échec", async () => {
    const { clock, producer, ask } = setup();
    producer("un").onStart = (p) =>
      p.run.end({ outcome: "refused", reason: "accès refusé" });
    expect((await ask("un", "a")).body).toContain("accès refusé");
    expect(producer("un").runs).toHaveLength(1);
    producer("deux").onStart = (p) => {
      if (p.run.attempt === 1) throw new Error("introuvable");
      p.write(2);
    };
    const waiting = ask("deux", "a");
    await clock.advance(1000);
    expect((await waiting).status).toBe(200);
  });

  it("un segment nouveau efface les échecs", async () => {
    const { service, clock, producer, ask } = setup();
    await ask("un", "a");
    producer("un").last.run.end();
    await clock.advance(1000);
    expect(service.lives()[0]?.failures).toBe(1);
    await clock.advance(2000);
    expect(service.lives()[0]).toMatchObject({ failures: 0, state: "live" });
  });
});

describe("MediaLiveService — silence", () => {
  it("plus aucune liste n'avance : relancé", async () => {
    const { clock, log, producer, ask } = setup();
    await ask("un", "a");
    await clock.advance(6000);
    expect(producer("un").runs).toHaveLength(1);
    await clock.advance(4000);
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("aucune liste n'avance"),
      "WARNING",
    );
    expect(producer("un").runs).toHaveLength(2);
  });

  it("des segments longs ne passent pas pour un silence (1,5 fois la durée cible)", async () => {
    const { clock, producer, ask } = setup();
    producer("un").onStart = (p) => p.write(2, "video.m3u8", 6);
    await ask("un", "a");
    await clock.advance(10_000);
    expect(producer("un").runs).toHaveLength(1);
    await clock.advance(8000);
    expect(producer("un").runs).toHaveLength(2);
  });

  it("l'image bloquée quand le son avance : relancé plus tard", async () => {
    const { service, clock, producer, ask } = setup();
    const master =
      '#EXTM3U\n#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="fr",URI="son.m3u8"\n' +
      '#EXT-X-STREAM-INF:BANDWIDTH=1,AUDIO="a"\nimage.m3u8\n';
    producer("un").onStart = (p) => {
      p.files.set("video.m3u8", master);
      p.write(2, "image.m3u8");
      p.write(1, "son.m3u8");
    };
    await ask("un", "a");
    const sound = async (ms: number) => {
      for (let t = 0; t < ms; t += 2000) {
        producer("un").last.write(1, "son.m3u8");
        service.touch("tv", "un", "a");
        await clock.advance(2000);
      }
    };
    await sound(12_000);
    expect(producer("un").runs).toHaveLength(1);
    await sound(6000);
    expect(producer("un").runs).toHaveLength(2);
  });

  it("jamais de premier segment : relancé après `openingMs`", async () => {
    const { service, clock, producer, ask } = setup({ readyMs: 50 });
    producer("un").onStart = () => undefined;
    expect((await ask("un", "a")).status).toBe(504);
    for (let t = 0; t < 24_000; t += 2000) {
      service.touch("tv", "un", "a");
      await clock.advance(2000);
    }
    expect(producer("un").runs).toHaveLength(1);
    service.touch("tv", "un", "a");
    await clock.advance(4000);
    expect(producer("un").runs).toHaveLength(2);
  });

  it("une liste finie (`EXT-X-ENDLIST`) n'est pas un silence", async () => {
    const { service, clock, producer, ask } = setup();
    producer("un").onStart = (p) => {
      p.write(2);
      p.files.set(
        "video.m3u8",
        `${p.files.get("video.m3u8") ?? ""}\n#EXT-X-ENDLIST`,
      );
    };
    await ask("un", "a");
    for (let t = 0; t < 40_000; t += 2000) {
      service.touch("tv", "un", "a");
      await clock.advance(2000);
    }
    expect(producer("un").runs).toHaveLength(1);
  });
});

describe("MediaLiveService — arrêts", () => {
  it("arrêté pendant une ouverture : le lancement est levé, puis fermé dès qu'on l'a", async () => {
    const { service, clock, producer, ask } = setup();
    let go = (): void => undefined;
    producer("un").onStart = () => new Promise((r) => (go = r));
    const waiting = ask("un", "a");
    await clock.advance(0);
    const { last } = producer("un");
    const stopped = service.stop("tv", "un");
    expect(last.run.signal.aborted).toBe(true);
    expect(last.stop).not.toHaveBeenCalled();
    go();
    await stopped;
    expect(last.stop).toHaveBeenCalledTimes(1);
    const r = await waiting;
    expect([r.status, r.body]).toEqual([503, '{"error":"direct arrêté"}']);
    expect(clock.timers.size).toBe(0);
  });

  it("arrêté pendant `open` : rien n'est lancé", async () => {
    const late = new Producer();
    let found = (_p: Producer): void => undefined;
    const { service, ask } = setup({
      open: () => new Promise<Producer>((r) => (found = r)),
    });
    const waiting = ask("un", "a");
    await service.stopAll();
    found(late);
    expect((await waiting).status).toBe(503);
    expect(late.runs).toHaveLength(0);
  });

  it("à l'arrêt de l'application : tout est fermé, attendu, et rien ne rouvre", async () => {
    const { module, service, clock, producer, ask } = setup();
    const hook = vi.spyOn(module, "hookKernel");
    await service.init();
    await ask("un", "a");
    await ask("deux", "b");
    let release = (): void => undefined;
    producer("deux").last.stopping = new Promise((r) => (release = r));
    expect(hook).toHaveBeenCalledWith("onTerminate", expect.any(Function));
    const terminate = hook.mock.calls[0]?.[1] as () => Promise<void>;
    let done = false;
    const ended = terminate().then(() => (done = true));
    await flush();
    expect(done).toBe(false);
    release();
    await ended;
    expect(producer("un").last.stop).toHaveBeenCalledTimes(1);
    expect((await ask("un", "a")).status).toBe(503);
    expect(clock.timers.size).toBe(0);
  });

  it("arrêté entre deux lancements : la relance n'a pas lieu", async () => {
    const { service, clock, producer, ask } = setup();
    await ask("un", "a");
    producer("un").last.run.end();
    await clock.advance(0);
    await service.stop("tv", "un");
    expect(clock.timers.size).toBe(0);
    await clock.advance(10_000);
    expect(producer("un").runs).toHaveLength(1);
  });
});

describe("MediaLiveService — ouverture suivie", () => {
  it("dit l'attente d'une autre source, l'étape du producteur, puis les segments", async () => {
    const { service, clock, producer, ask } = setup({ oneLivePerViewer: true });
    await ask("un", "a");
    let release = (): void => undefined;
    producer("un").last.stopping = new Promise((r) => (release = r));
    producer("deux").onStart = () => undefined;
    const seen: string[] = [];
    const said = (p: IMediaLiveProgress) =>
      void seen.push(`${p.stage}/${p.step}/${p.segments}/${p.need}`);
    const opening = service.open("tv", "deux", {
      viewer: "a",
      readySegments: 3,
      onProgress: said,
    });
    await clock.advance(50);
    release();
    await clock.advance(50);
    const { last } = producer("deux");
    last.run.step("analysé");
    await clock.advance(50);
    last.write(2);
    await clock.advance(50);
    last.write(1);
    await clock.advance(50);
    const r = await opening;
    expect(r.ok && r.playlist).toBe(last.files.get("video.m3u8"));
    expect(seen).toEqual([
      "waiting/null/0/3",
      "opening/null/0/3",
      "opening/analysé/0/3",
      "buffering/analysé/2/3",
    ]);
  });

  it("chaque lecteur exige ses segments ; pas prêt à temps : `late`, sans fermer", async () => {
    const { service, clock, producer } = setup({ readyMs: 100 });
    producer("un").onStart = (p) => p.write(1);
    const one = service.open("tv", "un", { viewer: "a", readySegments: 1 });
    const two = service.open("tv", "un", { viewer: "b" });
    await clock.advance(200);
    expect((await one).ok).toBe(true);
    expect(await two).toMatchObject({ ok: false, status: 504, cause: "late" });
    expect(service.lives()).toHaveLength(1);
  });

  it("une étape franchie repousse `openingMs`", async () => {
    const { service, clock, producer } = setup({ openingMs: 5000 });
    producer("un").onStart = () => undefined;
    void service.open("tv", "un", { viewer: "a" });
    await clock.advance(4000);
    producer("un").last.run.step("analysé");
    await clock.advance(4000);
    expect(producer("un").runs).toHaveLength(1);
    await clock.advance(4000);
    expect(producer("un").runs).toHaveLength(2);
  });

  it("`delayMs` : le producteur choisit l'attente d'une relance, l'échec compte", async () => {
    const { service, clock, producer, ask } = setup();
    await ask("un", "a");
    const { run } = producer("un").last;
    run.end({ delayMs: 0 });
    await clock.advance(0);
    expect(producer("un").runs).toHaveLength(2);
    expect(service.lives()[0]?.failures).toBe(1);
    expect(run.failures).toBe(1);
  });
});

/** Un producteur qui garde ses fichiers après l'arrêt, jusqu'à `clear`. */
class Keeping extends Producer {
  readonly clears: number[] = [];
  clearing: Promise<void> = Promise.resolve();
  override async start(run: IMediaLiveRun): Promise<IMediaLiveProcess> {
    const p = await super.start(run);
    const { last } = this;
    return {
      source: p.source,
      stop: () => last.stopping,
      clear: async () => {
        await this.clearing;
        this.clears.push(run.attempt);
        last.files.clear();
      },
    };
  }
}

describe("MediaLiveService — ce que le producteur tient lui-même", () => {
  it("`clear` : les segments restent servis jusqu'à la relance, effacés juste avant", async () => {
    const kept = new Keeping();
    const { clock, ask } = setup({ open: () => kept });
    await ask("un", "a");
    kept.last.write(1);
    kept.last.run.end();
    await clock.advance(500);
    expect((await ask("un", "a", "video.m3u8")).status).toBe(200);
    expect((await ask("un", "a", "s1.aac")).status).toBe(200);
    expect(kept.clears).toEqual([]);
    await clock.advance(500);
    expect(kept.clears).toEqual([1]);
    expect(kept.last.run.startNumber).toBe(3);
  });

  it("rouvert pendant l'effacement : il l'attend, un autre direct non", async () => {
    const kept = new Keeping();
    const other = new Producer();
    const { service, clock, ask } = setup({
      open: (id) => (id === "un" ? kept : other),
    });
    await ask("un", "a");
    let cleared = (): void => undefined;
    kept.clearing = new Promise((r) => (cleared = r));
    const stopped = service.stop("tv", "un");
    const again = ask("un", "a");
    expect((await ask("deux", "b")).status).toBe(200);
    expect(kept.runs).toHaveLength(1);
    cleared();
    await stopped;
    await clock.advance(0);
    expect(kept.runs).toHaveLength(2);
    expect((await again).status).toBe(200);
  });

  it("`watch` remplace le jugement du silence, un appel à la fois", async () => {
    const producer = new Producer();
    let calls = 0;
    let finish = (): void => undefined;
    const { service, clock, ask } = setup({
      open: () => ({
        start: async (run) => {
          const p = await producer.start(run);
          const watch = () => {
            calls++;
            return new Promise<void>((r) => (finish = r));
          };
          return { source: p.source, stop: () => p.stop(), watch };
        },
      }),
    });
    await ask("un", "a");
    for (let t = 0; t < 40_000; t += 2000) {
      service.touch("tv", "un", "a");
      await clock.advance(2000);
    }
    expect([producer.runs.length, calls]).toEqual([1, 1]);
    finish();
    await clock.advance(2000);
    expect(calls).toBe(2);
  });

  it("`onEvent` : l'application dit la vie du direct, le journal du service se tait", async () => {
    const producer = new Producer();
    const seen: string[] = [];
    const { service, clock, log, ask } = setup({
      open: () => ({
        start: (run) => producer.start(run),
        onEvent: (e: MediaLiveEvent) =>
          void seen.push(e.type === "closed" ? `closed ${e.cause}` : e.type),
      }),
    });
    await ask("un", "a");
    await clock.advance(2000);
    producer.last.run.end({ detail: "code 1" });
    await clock.advance(1000);
    await service.stop("tv", "un");
    expect(seen).toEqual(["opened", "ready", "ended", "closed stopped"]);
    expect(log).not.toHaveBeenCalled();
  });
});

describe("MediaLiveService — présence et places, suite", () => {
  it("un segment demandé sans spectateur ne retient pas le direct quitté", async () => {
    const { service, ask } = setup({ oneLivePerViewer: true });
    await ask("un", "a");
    await ask("un", undefined, "s0.aac");
    await ask("deux", "a");
    expect(service.lives().map((l) => l.id)).toEqual(["deux"]);
  });

  it("`within` : un groupe compte aussi dans la limite de l'autre", async () => {
    const { service, clock, ask } = setup({ maxLives: 2 });
    const open = () => new Producer();
    service.register("lourd", { open, within: "tv", maxLives: 1, pollMs: 10 });
    const heavy = (id: string) =>
      settled(clock, service.open("lourd", id, { viewer: `v-${id}` }));
    expect((await heavy("x")).ok).toBe(true);
    expect(await heavy("y")).toMatchObject({
      status: 503,
      full: { group: "lourd", max: 1 },
    });
    expect((await ask("un", "a")).status).toBe(200);
    expect((await ask("deux", "b")).status).toBe(503);
    expect(() => service.register("z", { open, within: "rien" })).toThrow(
      /inconnu/,
    );
  });

  it("arrêter un direct n'annule pas l'ouverture d'un autre", async () => {
    const late = new Producer();
    let found = (_p: Producer): void => undefined;
    const { service, ask } = setup({
      open: () => new Promise<Producer>((r) => (found = r)),
    });
    const waiting = ask("deux", "b");
    await service.stop("tv", "un");
    found(late);
    expect((await waiting).status).toBe(200);
  });
});

describe("MediaLiveService — second format", () => {
  /** Un direct dont `mp4` est nourri à part ; `included` : la sortie principale l'écrit. */
  class Dual extends Producer {
    readonly feeds: FakeProcess[] = [];
    included = false;
    onFeed: (p: FakeProcess) => void = (p) => p.write(2);
    /** Le vrai encodeur écrit un dernier segment en s'arrêtant. */
    lastWords = 0;
    format(name: string, run: IMediaLiveRun) {
      if (name !== "mp4") return null;
      if (this.included) return "main" as const;
      const p = new FakeProcess(run);
      this.feeds.push(p);
      this.onFeed(p);
      return {
        source: p.source,
        stop: async () => {
          p.write(this.lastWords);
          const { next } = p;
          await p.stop();
          return next;
        },
      };
    }
  }
  const dual = (options: Partial<IMediaLiveGroup> = {}) => {
    const live = new Dual();
    const made = setup({
      open: () => live,
      oneLivePerViewer: true,
      ...options,
    });
    const open = (o: IMediaLiveOpenOptions) =>
      settled(made.clock, made.service.open("tv", "un", o));
    /** Le direct avance, et « tv » le regarde. */
    const flow = async (ms: number, feed = true) => {
      for (let t = 0; t < ms; t += 1000) {
        live.last.write();
        if (feed) live.feeds.at(-1)?.write();
        made.service.touch("tv", "un", "tv");
        await made.clock.advance(1000);
      }
    };
    return { ...made, live, open, flow };
  };

  it("lancé au premier lecteur, partagé, arrêté au dernier ; la réception continue", async () => {
    const { service, live, open } = dual();
    await open({ viewer: "tv" });
    expect(live.feeds).toHaveLength(0);
    const [a, b] = await Promise.all([
      open({ viewer: "a", format: "mp4" }),
      open({ viewer: "b", format: "mp4" }),
    ]);
    expect(a.ok && b.ok).toBe(true);
    expect(live.feeds).toHaveLength(1);
    expect(service.lives()).toMatchObject([{ viewers: 3, formats: ["mp4"] }]);
    // « a » passe à la sortie principale, « b » s'en va ailleurs.
    await open({ viewer: "a" });
    expect(live.feeds[0]?.stop).not.toHaveBeenCalled();
    void service.open("tv", "deux", { viewer: "b" });
    await flush();
    expect(live.feeds[0]?.stop).toHaveBeenCalledTimes(1);
    expect(live.runs[0]?.stop).not.toHaveBeenCalled();
    expect(service.lives()[0]?.formats).toEqual([]);
  });

  it("servi par le relais sous son propre nom, sans toucher aux fichiers du direct", async () => {
    const { service, live } = dual();
    const get = (file: string, format?: string) =>
      service.respond("tv", "un", file, { viewer: "a" }, undefined, format);
    expect((await get("index.m3u8", "mp4")).status).toBe(200);
    live.feeds[0]?.files.set("only.mp4", "x");
    expect((await get("only.mp4", "mp4")).status).toBe(200);
    expect((await get("only.mp4")).status).toBe(404);
  });

  it("il revient : des numéros jamais vus, dernier segment de l'arrêt compris", async () => {
    const { live, open } = dual();
    live.lastWords = 1;
    await open({ viewer: "a", format: "mp4" });
    await open({ viewer: "a" });
    await open({ viewer: "a", format: "mp4" });
    expect(live.feeds.map((f) => f.run.startNumber)).toEqual([0, 3]);
  });

  it("plus personne pendant `graceMs`, ou muet : arrêté ou relancé, lui seul", async () => {
    const { live, open, flow } = dual();
    await open({ viewer: "tv" });
    await open({ viewer: "a", format: "mp4" });
    await flow(10_000, false);
    expect(live.feeds.length).toBeGreaterThan(1);
    await flow(16_000);
    expect(live.feeds.at(-1)?.stop).toHaveBeenCalledTimes(1);
    expect(live.runs).toHaveLength(1);
  });

  it("en panne : relancé, puis abandonné avec sa raison ; le direct n'en sait rien", async () => {
    const { service, clock, live, open } = dual({ maxFailures: 1 });
    await open({ viewer: "tv" });
    live.onFeed = (p) => p.run.end({ reason: "mp4 impossible" });
    const waiting = open({ viewer: "a", format: "mp4" });
    await clock.advance(1500);
    expect(await waiting).toMatchObject({
      ok: false,
      status: 502,
      cause: "failed",
      reason: "mp4 impossible",
    });
    expect(live.feeds).toHaveLength(2);
    expect(service.lives()).toMatchObject([{ failures: 0, attempts: 1 }]);
  });

  it("le direct relancé relance son format ; repris par la sortie principale, l'attente aboutit", async () => {
    const { clock, live, open, service } = dual();
    await open({ viewer: "a", format: "mp4" });
    live.last.run.end({ outcome: "restart" });
    await clock.advance(0);
    expect([live.runs.length, live.feeds.length]).toEqual([2, 2]);
    live.included = true;
    live.last.run.end({ outcome: "restart" });
    await clock.advance(0);
    expect(live.feeds).toHaveLength(2);
    const r = await open({ viewer: "a", format: "mp4" });
    expect(r.ok && r.playlist).toBe(live.last.files.get("video.m3u8"));
    expect(service.lives()[0]?.formats).toEqual([]);
  });

  it("inconnu : 404 ; le direct fermé l'arrête, et rien ne reste", async () => {
    const { service, clock, live, open } = dual();
    expect(await open({ viewer: "a", format: "ogg" })).toMatchObject({
      status: 404,
      cause: "unknown",
    });
    await open({ viewer: "a", format: "mp4" });
    await service.stopAll();
    expect(live.feeds[0]?.stop).toHaveBeenCalledTimes(1);
    expect(clock.timers.size).toBe(0);
  });
});

describe("MediaLiveService — déclaration", () => {
  it("les deux services s'injectent par le nom de leur classe", () => {
    const module = createTestModule();
    const names = [MediaLiveService, MediaRecordingsService].map((service) => {
      expect(Injector.injectables[service.name]).toBe(service);
      return Injector.instantiate(service, module).name;
    });
    expect(names).toEqual(["mediaLive", "mediaRecordings"]);
  });

  it("refuse un nom pris, un nom invalide, un réglage inconnu ou hors bornes", () => {
    const { service } = setup();
    const open = () => null;
    expect(() => service.register("tv", { open })).toThrow(/déjà/);
    expect(() => service.register("a/b", { open })).toThrow(/invalide/);
    expect(() => service.register("x", { open, graceMs: -1 })).toThrow(
      /graceMs/,
    );
    const typo = { open, graceMS: 5 };
    expect(() => service.register("y", typo)).toThrow(/graceMS/);
  });
});
