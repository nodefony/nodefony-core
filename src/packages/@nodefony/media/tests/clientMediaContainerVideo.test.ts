/**
 * L'image d'un fichier sur l'horloge de son son (`media/web/container/video`,
 * ADR `0034-media-contrat.md` D15, D16), sous Node : un faux décodeur WebCodecs,
 * une horloge pilotée. Ce qui se prouve ici — le chemin chaud :
 * - chaque image part au mélangeur DATÉE de son instant, dans l'ordre —
 *   d'avance en lecture (ADR D18 : 100 ms au plus), avec l'instant du contexte
 *   où son son joue ; un arrêt le dit (l'image tenue, sans instant) ;
 * - aucune image perdue face à un décodeur qui prend tout sans le dire
 *   (`decodeQueueSize` nul) et en garde pour les réordonner ;
 * - les images vivantes restent bornées, et TOUTES sont fermées (saut, fin,
 *   fermeture, erreur) ;
 * - le saut montre l'image exacte, les images décodées avant le point jetées ;
 * - une image non voulue n'est pas poussée ; voulue plus tard, elle l'est ;
 * - après un saut, rien n'est décodé avant une image clé ;
 * - la liste de montage décale les instants (`startTicks`) ;
 * - l'image SEULE (`feed`, ADR D25 étape 4 : une tranche sur un écran) :
 *   chaque image montrée, une fois, à son instant, que le mélangeur la
 *   veuille ou non ; rien sans abonné ; tout fermé.
 * Le vrai décodeur et la vraie horloge : banc Chrome.
 */
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ISample, IVideoTrack } from "../src/format/core/index";
import { AHEAD_MAX_MS, videoLane } from "../src/web/container/video";
import type { IVideoDecoderLike } from "../src/web/container/video";

// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- le type visé est le seul sens de l'appel
const as = <T>(fake: object): T => fake as unknown as T;

const CTX0 = 100;
const FPS = 25;
const TICK = 1 / FPS;
const TIMESCALE = 12_800;

const track = (startTicks?: number): IVideoTrack =>
  as<IVideoTrack>({
    kind: "video",
    id: 1,
    timescale: TIMESCALE,
    durationTicks: null,
    isDefault: true,
    webCodecs: true,
    rotation: 0,
    interlaced: "progressive",
    config: { codec: "avc1.42001e", codedWidth: 64, codedHeight: 36 },
    ...(startTicks === undefined ? {} : { startTicks }),
  });

/** Les images vivantes (décodées, pas encore fermées), et ce que le mélangeur a reçu. */
class Frames {
  alive = 0;
  peak = 0;
  make(timestamp: number) {
    const self = this;
    const f = {
      timestamp,
      closed: false,
      close() {
        if (f.closed) return;
        f.closed = true;
        self.alive--;
      },
      clone() {
        return self.make(timestamp);
      },
    };
    this.alive++;
    this.peak = Math.max(this.peak, this.alive);
    return f;
  }
}

/** Un faux `VideoDecoder` : il rend ses images (dans l'ordre d'affichage) quand on le lui dit. */
class FakeDecoder implements IVideoDecoderLike {
  state: CodecState = "unconfigured";
  decodeQueueSize = 0;
  decoded: { type: string; timestamp: number }[] = [];
  queue: number[] = [];
  readonly listeners = new Set<() => void>();
  constructor(
    readonly init: VideoDecoderInit,
    readonly frames: Frames,
  ) {}
  configure(): void {
    this.state = "configured";
  }
  decode(chunk: EncodedVideoChunk): void {
    this.decoded.push({ type: chunk.type, timestamp: chunk.timestamp });
    this.queue.push(chunk.timestamp);
    this.decodeQueueSize++;
  }
  /** Rend `n` images (toutes si absent). */
  emit(n = Infinity): void {
    for (let i = 0; i < n && this.queue.length > 0; i++) {
      const ts = this.queue.shift() ?? 0;
      this.decodeQueueSize--;
      for (const l of this.listeners) l();
      this.init.output(as<VideoFrame>(this.frames.make(ts)));
    }
  }
  flush(): Promise<void> {
    this.emit();
    return Promise.resolve();
  }
  reset(): void {
    this.queue = [];
    this.decodeQueueSize = 0;
  }
  close(): void {
    this.state = "closed";
  }
  addEventListener(_type: "dequeue", l: () => void): void {
    this.listeners.add(l);
  }
  removeEventListener(_type: "dequeue", l: () => void): void {
    this.listeners.delete(l);
  }
}

/**
 * Un décodeur comme celui de Chrome (mesuré, ADR D18) : il prend tout ce qu'on
 * lui donne (`decodeQueueSize` reste nul) et garde `keep` images pour les
 * réordonner.
 */
class GreedyDecoder extends FakeDecoder {
  keep = 2;
  override decode(chunk: EncodedVideoChunk): void {
    super.decode(chunk);
    this.decodeQueueSize = 0;
  }
  override emit(): void {
    while (this.queue.length > this.keep) {
      const ts = this.queue.shift() ?? 0;
      this.init.output(as<VideoFrame>(this.frames.make(ts)));
    }
  }
  /** La fin du fichier : il rend d'un coup tout ce qu'il gardait. */
  override flush(): Promise<void> {
    this.keep = 0;
    this.emit();
    return Promise.resolve();
  }
}

/** Une piste de `n` images à 25 i/s, une image clé toutes les `gop`. */
const samples = (n: number, gop = 25, from = 0): ISample[] =>
  Array.from({ length: n }, (_, i) => {
    const k = from + i;
    const ticks = (k * TIMESCALE) / FPS;
    return {
      trackId: 1,
      dts: ticks,
      pts: ticks,
      durationTicks: TIMESCALE / FPS,
      key: k % gop === 0,
      data: new Uint8Array(1),
    };
  });

function rig(
  options: {
    startTicks?: number;
    maxFrames?: number;
    /** Le contexte audio vaut `CTX0` + l'instant du fichier en lecture. */
    context?: boolean;
    greedy?: boolean;
  } = {},
) {
  const frames = new Frames();
  let media = 0;
  let running = false;
  let base = performance.now();
  const decoders: FakeDecoder[] = [];
  const lane = videoLane(
    track(options.startTicks),
    { codec: "avc1.42001e" },
    {
      // L'horloge du son : `media` à l'arrêt, qui avance avec `performance` en lecture.
      clock: (perf) => (running ? media + (perf - base) / 1000 : media),
      running: () => running,
      ...(options.context === true
        ? {
            contextAt: (s: number) =>
              running ? CTX0 + base / 1000 + (s - media) : Number.NaN,
          }
        : {}),
      ...(options.maxFrames === undefined
        ? {}
        : { maxFrames: options.maxFrames }),
      decoder: (init) => {
        const d =
          options.greedy === true
            ? new GreedyDecoder(init, frames)
            : new FakeDecoder(init, frames);
        decoders.push(d);
        return d;
      },
    },
  );
  const pushed: {
    ts: number;
    at: number;
    media: number;
    /** L'avance : la date de l'image moins l'instant où elle est donnée (ms). */
    lead: number;
    context: number | undefined;
  }[] = [];
  let want = true;
  lane.image.start(
    (frame, at, context) => {
      pushed.push({
        ts: frame.timestamp,
        at,
        media: running ? media + (at - base) / 1000 : media,
        lead: at - performance.now(),
        context,
      });
      frame.close(); // le mélangeur ferme ce qu'il reçoit
    },
    () => want,
  );
  const dec = () => decoders.at(-1) as FakeDecoder;
  return {
    lane,
    frames,
    pushed,
    dec,
    decoders,
    play() {
      base = performance.now();
      running = true;
      lane.wake();
    },
    pause() {
      media += (performance.now() - base) / 1000;
      running = false;
      lane.wake();
    },
    at(s: number) {
      media = s;
      base = performance.now();
    },
    wanted(on: boolean) {
      want = on;
    },
    /** L'instant du fichier que le son joue maintenant (s). */
    mediaNow: () =>
      running ? media + (performance.now() - base) / 1000 : media,
  };
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  vi.stubGlobal(
    "EncodedVideoChunk",
    class {
      readonly type: string;
      readonly timestamp: number;
      constructor(init: { type: string; timestamp: number }) {
        this.type = init.type;
        this.timestamp = init.timestamp;
      }
    },
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("l'image d'un fichier — sur l'horloge du son", () => {
  it("chaque image part à SON instant, dans l'ordre, jamais avant ; la date donnée est celle où le graphe calcule son son", () => {
    const r = rig();
    for (const s of samples(50)) r.lane.submit(s);
    r.dec().emit();
    r.play();
    for (let i = 0; i < 60; i++) {
      vi.advanceTimersByTime(10);
      r.dec().emit();
    }
    // 600 ms de lecture : les images 0 … 15 (0 à 600 ms), une fois chacune.
    const ts = r.pushed.map((p) => p.ts);
    expect(ts.length).toBeGreaterThanOrEqual(14);
    expect(ts).toEqual(ts.toSorted((a, b) => a - b));
    expect(new Set(ts).size).toBe(ts.length);
    for (const p of r.pushed) {
      // Jamais avant son instant, jamais plus d'une image en retard.
      expect(p.media * 1e6).toBeGreaterThanOrEqual(p.ts - 1);
      expect(p.media * 1e6 - p.ts).toBeLessThan(TICK * 1e6);
    }
    r.lane.close();
  });

  it("en lecture, donnée D'AVANCE (AHEAD_MAX_MS au plus), datée de son instant, avec l'instant du contexte où son son joue ; dès le départ, sans attendre l'échéance", () => {
    const r = rig({ context: true });
    for (const s of samples(50)) r.lane.submit(s);
    r.dec().emit();
    vi.advanceTimersByTime(50);
    r.play();
    const t0 = performance.now();
    // L'image tenue (0) y est déjà ; au départ même, les deux suivantes (40, 80 ms).
    expect(r.pushed.map((p) => p.ts)).toEqual([0, 40_000, 80_000]);
    for (let i = 0; i < 60; i++) {
      vi.advanceTimersByTime(10);
      r.dec().emit();
    }
    const play = r.pushed.slice(1);
    expect(new Set(play.map((p) => p.ts)).size).toBe(play.length);
    for (const p of play) {
      // Sa date : l'instant où le son la joue ; son instant du contexte : exact.
      expect(p.at - t0).toBeCloseTo(p.ts / 1000, 6);
      expect(p.context).toBeCloseTo(CTX0 + t0 / 1000 + p.ts / 1e6, 9);
      expect(p.lead).toBeLessThanOrEqual(AHEAD_MAX_MS);
      expect(p.lead).toBeGreaterThanOrEqual(0);
    }
    // En régime : chacune une image au moins avant son instant.
    expect(Math.min(...play.slice(3).map((p) => p.lead))).toBeGreaterThan(39);
    // L'arrêt : l'image tenue repart, sans instant — ce qui était donné d'avance ne vaut plus.
    r.pause();
    const last = r.pushed.at(-1);
    expect(last?.context).toBeNaN();
    expect(last?.ts).toBeLessThan(play.at(-1)?.ts ?? 0);
    r.lane.close();
    expect(r.frames.alive).toBe(0);
  });

  it("un décodeur qui prend tout sans le dire et garde deux images (Chrome) : aucune image perdue, l'anneau jamais débordé", () => {
    const r = rig({ greedy: true });
    for (const s of samples(200)) r.lane.submit(s);
    r.dec().emit();
    r.play();
    for (let i = 0; i < 300; i++) {
      vi.advanceTimersByTime(10);
      r.dec().emit();
      expect(r.frames.alive).toBeLessThanOrEqual(8 + 2 + 4);
    }
    // 3 s de lecture : les images 0 … 75, CHACUNE, dans l'ordre.
    const ts = [...new Set(r.pushed.map((p) => p.ts))];
    expect(ts.length).toBeGreaterThanOrEqual(75);
    expect(ts).toEqual(ts.map((_, i) => i * 40_000));
    r.lane.close();
    expect(r.frames.alive).toBe(0);
  });

  it("un décodeur qui garde neuf images et les rend d'un coup à la fin (Firefox) : les dernières images du fichier, toutes", () => {
    const r = rig({ greedy: true });
    const d = r.dec() as GreedyDecoder;
    d.keep = 9;
    for (const s of samples(50)) r.lane.submit(s);
    r.lane.end();
    d.emit();
    r.play();
    for (let i = 0; i < 300; i++) {
      d.emit();
      vi.advanceTimersByTime(10);
    }
    expect(r.pushed.map((p) => Math.round(p.ts / 40_000))).toEqual(
      Array.from({ length: 50 }, (_, i) => i),
    );
    r.lane.close();
    expect(r.frames.alive).toBe(0);
  });

  it("mémoire : au plus maxFrames décodées d'avance, et TOUTES fermées à la fermeture", () => {
    const r = rig({ maxFrames: 4 });
    for (const s of samples(200)) r.lane.submit(s);
    // Le décodeur ne reçoit que de quoi remplir l'anneau.
    expect(r.dec().decoded.length).toBe(4);
    r.dec().emit();
    r.play();
    for (let i = 0; i < 300; i++) {
      vi.advanceTimersByTime(10);
      r.dec().emit();
      // 4 d'avance + l'image tenue (+ le clone, fermé aussitôt par le mélangeur).
      expect(r.frames.alive).toBeLessThanOrEqual(6);
    }
    expect(r.pushed.length).toBeGreaterThan(60);
    r.lane.close();
    expect(r.frames.alive).toBe(0);
    expect(r.dec().listeners.size).toBe(0);
  });

  it("à l'arrêt, l'image tient : rien n'est poussé deux fois", () => {
    const r = rig();
    for (const s of samples(25)) r.lane.submit(s);
    r.dec().emit();
    vi.advanceTimersByTime(2000);
    expect(r.pushed.map((p) => p.ts)).toEqual([0]);
    r.lane.close();
    expect(r.frames.alive).toBe(0);
  });

  it("le saut montre l'image EXACTE : celles décodées depuis l'image clé, avant le point, fermées sans être poussées", () => {
    const r = rig();
    for (const s of samples(25)) r.lane.submit(s);
    r.dec().emit();
    vi.advanceTimersByTime(300);
    r.pushed.length = 0;
    // Saut à 1,52 s : image clé à 1,0 s ; on doit voir l'image de 1,52 s (n° 38).
    r.at(1.52);
    r.lane.reset();
    for (const s of samples(25, 25, 25)) r.lane.submit(s);
    for (let i = 0; i < 20; i++) {
      r.dec().emit(1);
      vi.advanceTimersByTime(1);
    }
    vi.advanceTimersByTime(300);
    expect(r.pushed.map((p) => p.ts)).toEqual([Math.round(38 * TICK * 1e6)]);
    expect(r.frames.alive).toBeLessThanOrEqual(6);
    r.lane.close();
    expect(r.frames.alive).toBe(0);
  });

  it("après un saut, rien avant une image clé : les morceaux qui en dépendent sont jetés", () => {
    const r = rig();
    r.lane.reset();
    // Le lecteur rend des images non clés d'abord (un fichier mal découpé) : jetées.
    for (const s of samples(30, 25, 20)) r.lane.submit(s);
    r.dec().emit();
    expect(r.dec().decoded[0]?.type).toBe("key");
    expect(r.dec().decoded[0]?.timestamp).toBe(Math.round(25 * TICK * 1e6));
    r.lane.close();
  });

  it("non voulue (ni antenne ni PRÊT) : pas poussée ; voulue plus tard, l'image tenue part", () => {
    const r = rig();
    r.wanted(false);
    for (const s of samples(25)) r.lane.submit(s);
    r.dec().emit();
    vi.advanceTimersByTime(1000);
    expect(r.pushed).toHaveLength(0);
    r.wanted(true);
    vi.advanceTimersByTime(300);
    expect(r.pushed.map((p) => p.ts)).toEqual([0]);
    r.lane.close();
    expect(r.frames.alive).toBe(0);
  });

  it("refresh (le mélangeur la veut maintenant) : en pause, l'image tenue part tout de suite, une fois", () => {
    const r = rig();
    r.wanted(false);
    for (const s of samples(25)) r.lane.submit(s);
    r.dec().emit();
    expect(r.pushed).toHaveLength(0);
    r.wanted(true);
    r.lane.image.refresh?.();
    expect(r.pushed.map((p) => p.ts)).toEqual([0]);
    r.lane.image.refresh?.();
    expect(r.pushed).toHaveLength(2);
    vi.advanceTimersByTime(1000);
    expect(r.pushed).toHaveLength(2);
    r.lane.close();
    r.lane.image.refresh?.();
    expect(r.pushed).toHaveLength(2);
    expect(r.frames.alive).toBe(0);
  });

  it("la liste de montage : l'instant 0 de la présentation est `startTicks` (deux images B de retard)", () => {
    const r = rig({ startTicks: (2 * TIMESCALE) / FPS });
    for (const s of samples(3)) r.lane.submit(s);
    expect(r.dec().decoded.map((d) => d.timestamp)).toEqual([
      Math.round(-2 * TICK * 1e6),
      Math.round(-1 * TICK * 1e6),
      0,
    ]);
    r.lane.close();
  });

  it("une erreur du décodeur : l'image s'arrête, tout est fermé, rien ne lève", () => {
    const r = rig();
    for (const s of samples(4)) r.lane.submit(s);
    r.dec().emit(2);
    r.dec().init.error(new DOMException("décodeur", "EncodingError"));
    expect(r.lane.failed).toBeInstanceOf(DOMException);
    r.lane.close();
    expect(r.frames.alive).toBe(0);
  });
});

describe("l'image d'un fichier — ce qu'elle garde, quand elle se réveille", () => {
  /** Le ramasse-miettes, à la demande (`--expose-gc`, posé pour ce seul usage). */
  const collect = async (): Promise<void> => {
    setFlagsFromString("--expose-gc");
    const gc = as<() => void>(runInNewContext("gc") as object);
    for (let i = 0; i < 3; i++) {
      await new Promise((resolve) => setImmediate(resolve));
      gc();
    }
  };
  /** Donne `n` échantillons et n'en garde que des références faibles. */
  const give = (r: ReturnType<typeof rig>, n: number): WeakRef<object>[] =>
    samples(n).map((s) => {
      r.lane.submit(s);
      return new WeakRef(s);
    });
  const held = (refs: readonly WeakRef<object>[]): number =>
    refs.filter((w) => w.deref() !== undefined).length;

  it("un échantillon donné au décodeur n'est plus retenu", async () => {
    const r = rig();
    const refs = give(r, 60);
    r.dec().emit();
    r.play();
    for (let i = 0; i < 200; i++) {
      vi.advanceTimersByTime(10);
      r.dec().emit();
    }
    const given = r.dec().decoded.length;
    expect(given).toBeGreaterThan(50);
    await collect();
    expect(held(refs.slice(0, given))).toBe(0);
    // Ceux qui attendent encore le sont, eux.
    expect(held(refs.slice(given))).toBe(60 - given);
    r.lane.close();
  });

  it("après une erreur du décodeur, aucun échantillon en attente n'est retenu", async () => {
    const r = rig();
    const refs = give(r, 60);
    r.dec().init.error(new DOMException("décodeur", "EncodingError"));
    await collect();
    expect(held(refs)).toBe(0);
    r.lane.close();
  });

  it("un minuteur compte en millisecondes ENTIÈRES (WHATWG HTML, `long timeout`) : la voie ne se réveille pas avant l'échéance", () => {
    const real = globalThis.setTimeout;
    let fired = 0;
    vi.stubGlobal("setTimeout", (f: () => void, ms: number) =>
      real(() => {
        fired++;
        f();
      }, Math.trunc(ms)),
    );
    const r = rig();
    for (const s of samples(100)) r.lane.submit(s);
    r.dec().emit();
    // Les échéances tombent entre deux millisecondes : 39,6 puis 40 ms…
    r.at(0.0004);
    r.play();
    const shown: number[] = [];
    r.lane.feed.subscribe((f) => {
      shown.push(f.timestamp);
      f.close();
    });
    fired = 0;
    for (let i = 0; i < 280; i++) {
      vi.advanceTimersByTime(7);
      r.dec().emit();
    }
    expect(shown.length).toBeGreaterThan(45);
    // Un réveil par image montrée, et rien de plus.
    expect(fired).toBeLessThanOrEqual(shown.length + 2);
    r.lane.close();
  });
});

describe("l'image d'un fichier — seule, hors du mélangeur (`feed` : une tranche sur un écran, ADR D25 étape 4)", () => {
  /** Un abonné comme la vue d'un écran : il note, et FERME. */
  const reader = (r: ReturnType<typeof rig>) => {
    const got: { ts: number; at: number; lateUs: number }[] = [];
    const off = r.lane.feed.subscribe((frame, at) => {
      got.push({
        ts: frame.timestamp,
        at,
        lateUs: r.mediaNow() * 1e6 - frame.timestamp,
      });
      frame.close();
    });
    return { got, off };
  };

  it("chaque image MONTRÉE, une fois, dans l'ordre, à son instant — jamais d'avance, alors que le mélangeur reçoit les siennes d'avance", () => {
    const r = rig({ context: true });
    for (const s of samples(50)) r.lane.submit(s);
    r.dec().emit();
    const { got } = reader(r);
    // À l'arrêt : l'image tenue, tout de suite.
    expect(got.map((g) => g.ts)).toEqual([0]);
    r.play();
    const t0 = performance.now();
    for (let i = 0; i < 60; i++) {
      vi.advanceTimersByTime(10);
      r.dec().emit();
    }
    const ts = got.map((g) => g.ts);
    // 600 ms de lecture : les images 0 … 15.
    expect(ts.length).toBeGreaterThanOrEqual(15);
    expect(ts).toEqual(ts.toSorted((a, b) => a - b));
    expect(new Set(ts).size).toBe(ts.length);
    for (const g of got.slice(1)) {
      // Donnée à son instant (le mélangeur, lui, la reçoit d'avance) : jamais avant, jamais une image en retard.
      expect(g.lateUs).toBeGreaterThanOrEqual(-1);
      expect(g.lateUs).toBeLessThan(TICK * 1e6);
      // Sa date : l'instant où le son la joue, sur l'horloge de la page.
      expect(g.at - t0).toBeCloseTo(g.ts / 1000, 6);
    }
    // Le mélangeur, lui, a reçu les siennes D'AVANCE, par le même passage : les deux chemins ne se gênent pas.
    expect(r.pushed.filter((p) => p.lead > 1).length).toBeGreaterThan(10);
    expect(new Set(r.pushed.map((p) => p.ts)).size).toBe(r.pushed.length);
    r.lane.close();
    expect(r.frames.alive).toBe(0);
  });

  it("sans le mélangeur du tout (`image.stop()`), et à deux abonnés : chacun SA poignée, la même image", () => {
    const r = rig();
    r.lane.image.stop();
    for (const s of samples(50)) r.lane.submit(s);
    r.dec().emit();
    const a = reader(r);
    const b = reader(r);
    r.play();
    for (let i = 0; i < 30; i++) {
      vi.advanceTimersByTime(10);
      r.dec().emit();
    }
    expect(a.got.length).toBeGreaterThanOrEqual(7);
    expect(b.got.map((g) => g.ts)).toEqual(a.got.map((g) => g.ts));
    expect(r.pushed).toEqual([]);
    // Le même abonné deux fois : une seule fois servi.
    const again = vi.fn<(frame: VideoFrame, at: number) => void>((f) => {
      f.close();
    });
    const off1 = r.lane.feed.subscribe(again);
    r.lane.feed.subscribe(again)();
    expect(again).toHaveBeenCalledTimes(1);
    off1();
    r.lane.close();
    expect(r.frames.alive).toBe(0);
  });

  it("en pause puis un saut : l'image EXACTE du point, une fois — pas celles décodées depuis l'image clé", () => {
    const r = rig();
    for (const s of samples(25)) r.lane.submit(s);
    r.dec().emit();
    const { got } = reader(r);
    vi.advanceTimersByTime(2000);
    expect(got.map((g) => g.ts)).toEqual([0]);
    // Saut à 0,4 s (image 10), à l'arrêt.
    r.at(0.4);
    r.lane.reset();
    for (const s of samples(25)) r.lane.submit(s);
    for (let i = 0; i < 30; i++) {
      r.dec().emit(1);
      vi.advanceTimersByTime(10);
    }
    r.lane.end();
    vi.advanceTimersByTime(500);
    expect(got.map((g) => g.ts)).toEqual([0, 400_000]);
    r.lane.close();
    expect(r.frames.alive).toBe(0);
  });

  it("le mélangeur n'en veut pas : l'abonné reçoit quand même ; sans abonné : aucune poignée de plus ; désabonné : plus rien ; fermée : un abonnement ne tient rien", () => {
    const r = rig({ maxFrames: 4 });
    r.wanted(false);
    for (const s of samples(100)) r.lane.submit(s);
    r.dec().emit();
    r.play();
    const { got, off } = reader(r);
    for (let i = 0; i < 20; i++) {
      vi.advanceTimersByTime(10);
      r.dec().emit();
    }
    off();
    off();
    const n = got.length;
    // 200 ms de lecture : cinq images au moins, quand le mélangeur n'a eu que son image d'entretien.
    expect(n).toBeGreaterThanOrEqual(5);
    expect(r.pushed.length).toBeLessThan(3);
    for (let i = 0; i < 100; i++) {
      vi.advanceTimersByTime(10);
      r.dec().emit();
      // 4 d'avance + l'image tenue (+ l'image d'entretien du mélangeur, une par seconde) : aucune copie pour personne.
      expect(r.frames.alive).toBeLessThanOrEqual(5);
    }
    expect(got.length).toBe(n);
    r.lane.close();
    const late = vi.fn<(frame: VideoFrame, at: number) => void>();
    r.lane.feed.subscribe(late)();
    expect(late).not.toHaveBeenCalled();
    expect(r.frames.alive).toBe(0);
  });

  it("mémoire : 200 cycles brancher / débrancher en lecture — chaque image reçue fermée, rien ne s'empile", () => {
    const r = rig({ maxFrames: 4 });
    for (const s of samples(400)) r.lane.submit(s);
    r.dec().emit();
    r.play();
    let received = 0;
    for (let i = 0; i < 200; i++) {
      const offs = [0, 1, 2].map(() =>
        r.lane.feed.subscribe((frame) => {
          received++;
          frame.close();
        }),
      );
      vi.advanceTimersByTime(40);
      r.dec().emit();
      for (const off of offs) off();
      // 4 d'avance + l'image tenue : le 200e cycle comme le premier.
      expect(r.frames.alive).toBeLessThanOrEqual(5);
    }
    // 8 s de lecture à 25 i/s, trois abonnés : chaque image à chacun (plus l'image tenue à chaque branchement).
    expect(received).toBeGreaterThanOrEqual(3 * 195);
    r.lane.close();
    expect(r.frames.alive).toBe(0);
  });
});
