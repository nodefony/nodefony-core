/**
 * L'image d'un fichier sur l'horloge de son son (`media/web/container/video`,
 * ADR `0034-media-contrat.md` D15, D16), sous Node : un faux décodeur WebCodecs,
 * une horloge pilotée. Ce qui se prouve ici — le chemin chaud :
 * - chaque image part au mélangeur à SON instant, jamais avant, dans l'ordre ;
 * - les images vivantes restent bornées, et TOUTES sont fermées (saut, fin,
 *   fermeture, erreur) ;
 * - le saut montre l'image exacte, les images décodées avant le point jetées ;
 * - une image non voulue n'est pas poussée ; voulue plus tard, elle l'est ;
 * - après un saut, rien n'est décodé avant une image clé ;
 * - la liste de montage décale les instants (`startTicks`).
 * Le vrai décodeur et la vraie horloge : banc Chrome.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ISample, IVideoTrack } from "../src/format/core/index";
import { videoLane } from "../src/web/container/video";
import type { IVideoDecoderLike } from "../src/web/container/video";

// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- le type visé est le seul sens de l'appel
const as = <T>(fake: object): T => fake as unknown as T;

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

/** Une piste de `n` images à 25 i/s, une image clé toutes les `gop`. */
const samples = (n: number, gop = 25, from = 0): ISample[] =>
  Array.from({ length: n }, (_, i) => {
    const k = from + i;
    const ticks = (k * TIMESCALE) / FPS;
    return {
      trackId: 1,
      dts: ticks,
      pts: ticks,
      duration: TIMESCALE / FPS,
      key: k % gop === 0,
      data: new Uint8Array(1),
    };
  });

function rig(options: { startTicks?: number; maxFrames?: number } = {}) {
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
      ...(options.maxFrames === undefined
        ? {}
        : { maxFrames: options.maxFrames }),
      decoder: (init) => {
        const d = new FakeDecoder(init, frames);
        decoders.push(d);
        return d;
      },
    },
  );
  const pushed: { ts: number; at: number; media: number }[] = [];
  let want = true;
  lane.image.start(
    (frame, at) => {
      pushed.push({
        ts: frame.timestamp,
        at,
        media: running ? media + (at - base) / 1000 : media,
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
