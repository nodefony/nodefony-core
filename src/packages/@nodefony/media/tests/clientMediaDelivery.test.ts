/**
 * La diffusion d'une sortie (ADR `socle-et-kits.md`, § 3.5) : l'état, la
 * reprise, et surtout l'ORDRE — jamais deux liaisons ouvertes à la fois, et
 * autant de fermetures que d'ouvertures, quoi qu'il arrive et quand.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  deliveryBackoff,
  openDelivery,
} from "../src/web/engine/delivery";
import type {
  DeliveryState,
  IDeliveryDriver,
  IDeliveryFeed,
  IDeliveryHost,
} from "../src/web/engine/delivery";

class FakeTrack extends EventTarget {
  readyState: MediaStreamTrackState = "live";
  readonly #heard = new Set<unknown>();
  get listeners(): number {
    return this.#heard.size;
  }
  override addEventListener(
    ...args: Parameters<EventTarget["addEventListener"]>
  ): void {
    this.#heard.add(args[1]);
    super.addEventListener(...args);
  }
  override removeEventListener(
    ...args: Parameters<EventTarget["removeEventListener"]>
  ): void {
    this.#heard.delete(args[1]);
    super.removeEventListener(...args);
  }
  end(): void {
    this.readyState = "ended";
    this.dispatchEvent(new Event("ended"));
  }
}
const asTrack = (t: FakeTrack): MediaStreamTrack =>
  t as unknown as MediaStreamTrack;
const feedOf = (audio: FakeTrack, video?: FakeTrack): IDeliveryFeed => ({
  audio: asTrack(audio),
  video: video === undefined ? null : asTrack(video),
});

/** Un pilote qui compte ce qui est ouvert en même temps. */
function bench(options: { openMs?: number; closeMs?: number } = {}) {
  const { openMs = 10, closeMs = 10 } = options;
  const log = {
    opened: 0,
    closed: 0,
    most: 0,
    hosts: [] as IDeliveryHost[],
    feeds: [] as IDeliveryFeed[],
    refuse: null as Error | null,
  };
  const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
  const driver: IDeliveryDriver<{ bitrate: number }> = {
    label: "banc",
    async open(feed, host) {
      log.hosts.push(host);
      log.feeds.push(feed);
      await wait(openMs);
      if (log.refuse !== null) throw log.refuse;
      log.opened++;
      log.most = Math.max(log.most, log.opened - log.closed);
      return {
        stats: () => ({ bitrate: 128 }),
        close: async () => {
          await wait(closeMs);
          log.closed++;
        },
      };
    },
  };
  return { driver, log };
}

describe("diffusion d'une sortie", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("s'ouvre, dit son état et ses mesures, se ferme une fois", async () => {
    const { driver, log } = bench();
    const states: DeliveryState[] = [];
    const audio = new FakeTrack();
    const d = openDelivery(driver, feedOf(audio), {
      onChange: (s) => states.push(s),
    });
    expect([d.state, d.stats]).toEqual(["opening", null]);
    await vi.advanceTimersByTimeAsync(20);
    expect([d.state, d.stats, d.failure]).toEqual([
      "live",
      { bitrate: 128 },
      null,
    ]);
    const both = Promise.all([d.close(), d.close()]);
    await vi.advanceTimersByTimeAsync(20);
    await both;
    expect(states).toEqual(["live", "closed"]);
    expect([log.opened, log.closed, audio.listeners]).toEqual([1, 1, 0]);
    // La piste est à l'application.
    expect(audio.readyState).toBe("live");
  });

  it("tombée, elle reprend après l'attente, l'ancienne liaison d'abord rendue", async () => {
    const { driver, log } = bench({ closeMs: 3000 });
    const d = openDelivery(driver, feedOf(new FakeTrack()));
    await vi.advanceTimersByTimeAsync(20);
    const cause = new Error("réseau coupé");
    log.hosts[0]?.lost(cause);
    log.hosts[0]?.lost(new Error("deux fois"));
    expect([d.state, d.failure]).toEqual(["waiting", cause]);
    // 1 s d'attente, mais 3 s de fermeture : rien ne s'ouvre avant.
    await vi.advanceTimersByTimeAsync(2900);
    expect(log.hosts).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(d.state).toBe("live");
    expect(log.most).toBe(1);
  });

  it("attend de plus en plus, et ne repart à 1 s qu'après une liaison qui a tenu", async () => {
    expect([1, 2, 3, 5, 6, 40].map(deliveryBackoff)).toEqual([
      1000, 2000, 4000, 16_000, 30_000, 30_000,
    ]);
    const { driver, log } = bench();
    const asked: number[] = [];
    openDelivery(driver, feedOf(new FakeTrack()), {
      retry: (n) => {
        asked.push(n);
        return 100;
      },
    });
    for (let i = 0; i < 3; i++) {
      await vi.advanceTimersByTimeAsync(200);
      log.hosts.at(-1)?.lost(new Error("sitôt ouverte"));
    }
    await vi.advanceTimersByTimeAsync(31_000);
    log.hosts.at(-1)?.lost(new Error("après 30 s"));
    expect(asked).toEqual([1, 2, 3, 1]);
  });

  it("un refus sans reprise est dit ; un geste réessaie", async () => {
    const { driver, log } = bench();
    log.refuse = new Error("clé refusée");
    const d = openDelivery(driver, feedOf(new FakeTrack()), {
      retry: () => null,
    });
    await vi.advanceTimersByTimeAsync(60_000);
    expect([d.state, d.failure, log.hosts.length]).toEqual([
      "failed",
      log.refuse,
      1,
    ]);
    log.refuse = null;
    d.retry();
    d.retry();
    await vi.advanceTimersByTimeAsync(20);
    expect([d.state, log.opened]).toEqual(["live", 1]);
  });

  it("fermée pendant l'ouverture : la liaison qui arrive est rendue", async () => {
    const { driver, log } = bench({ openMs: 500 });
    const d = openDelivery(driver, feedOf(new FakeTrack()));
    await vi.advanceTimersByTimeAsync(100);
    void d.close();
    expect(log.hosts[0]?.signal.aborted).toBe(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect([d.state, log.opened, log.closed]).toEqual(["closed", 1, 1]);
    d.retry();
    await d.replace(feedOf(new FakeTrack()));
    await vi.advanceTimersByTimeAsync(1000);
    expect(log.hosts).toHaveLength(1);
  });

  it("une fermeture qui ne finit pas ne bloque pas la reprise", async () => {
    let opened = 0;
    const hosts: IDeliveryHost[] = [];
    const d = openDelivery(
      {
        label: "bloqué",
        open: (_feed, host) => {
          opened++;
          hosts.push(host);
          return Promise.resolve({
            close: () => new Promise<void>(() => undefined),
          });
        },
      },
      feedOf(new FakeTrack()),
    );
    await vi.advanceTimersByTimeAsync(0);
    hosts[0]?.lost(new Error("coupé"));
    await vi.advanceTimersByTimeAsync(4900);
    expect(opened).toBe(1);
    await vi.advanceTimersByTimeAsync(200);
    expect([opened, d.state]).toEqual([2, "live"]);
  });

  it("d'autres pistes : sans coupure si le pilote le sait, sinon refaite", async () => {
    const { driver, log } = bench();
    const first = new FakeTrack();
    const second = new FakeTrack();
    const d = openDelivery(driver, feedOf(first));
    await vi.advanceTimersByTimeAsync(20);
    void d.replace(feedOf(second));
    await vi.advanceTimersByTimeAsync(40);
    expect([d.state, log.opened, log.closed, log.most]).toEqual([
      "live",
      2,
      1,
      1,
    ]);
    expect(log.feeds[1]?.audio).toBe(second);
    expect([first.listeners, second.listeners]).toEqual([0, 1]);

    const kept: IDeliveryFeed[] = [];
    const smooth = openDelivery(
      {
        label: "sans coupure",
        open: () =>
          Promise.resolve({
            replace: (f: IDeliveryFeed) => {
              kept.push(f);
              return Promise.resolve();
            },
            close: () => undefined,
          }),
      },
      feedOf(first),
    );
    await vi.advanceTimersByTimeAsync(0);
    await smooth.replace(feedOf(second));
    expect([smooth.state, kept.length, first.listeners]).toEqual([
      "live",
      1,
      0,
    ]);
  });

  it("une piste finie arrête la diffusion, sans reprise inutile", async () => {
    const { driver, log } = bench();
    const video = new FakeTrack();
    const d = openDelivery(driver, feedOf(new FakeTrack(), video));
    await vi.advanceTimersByTimeAsync(20);
    video.end();
    await vi.advanceTimersByTimeAsync(60_000);
    expect([d.state, log.opened, log.closed]).toEqual(["failed", 1, 1]);
    d.retry();
    await vi.advanceTimersByTimeAsync(20);
    expect([d.state, log.opened]).toEqual(["failed", 1]);
    void d.replace(feedOf(new FakeTrack()));
    await vi.advanceTimersByTimeAsync(20);
    expect([d.state, log.opened]).toEqual(["live", 2]);
  });

  it("300 gestes au hasard : jamais deux liaisons, rien d'oublié", async () => {
    const { driver, log } = bench({ openMs: 70, closeMs: 40 });
    const tracks: FakeTrack[] = [];
    const fresh = (): IDeliveryFeed => {
      const t = new FakeTrack();
      tracks.push(t);
      return feedOf(t);
    };
    const d = openDelivery(driver, fresh(), { retry: () => 50 });
    let seed = 11;
    const rand = (n: number): number => {
      seed = (Math.imul(seed, 1_103_515_245) + 12_345) & 0x7fffffff;
      return (seed >> 8) % n;
    };
    for (let i = 0; i < 300; i++) {
      const act = rand(4);
      if (act === 0) log.hosts.at(-1)?.lost(new Error("hasard"));
      else if (act === 1) void d.replace(fresh());
      else if (act === 2) d.retry();
      else tracks.at(-1)?.end();
      await vi.advanceTimersByTimeAsync(rand(200));
    }
    void d.close();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(log.opened).toBeGreaterThan(20);
    expect([log.most, log.opened - log.closed]).toEqual([1, 0]);
    expect(tracks.every((t) => t.listeners === 0)).toBe(true);
  });
});
