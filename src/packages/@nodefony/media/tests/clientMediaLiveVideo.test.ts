/**
 * L'image d'un direct décodée par la lib (`openLiveVideo`, ADR
 * `0034-media-contrat.md` D27) et le réveil de la page cachée (`wake.ts`), sous
 * Node : du vrai H.264 fragmenté (ffmpeg, images B), un faux élément, un faux
 * décodeur. Ce qui se prouve ici :
 * - les échantillons partent dans l'ordre de DÉCODAGE, datés sur l'élément ;
 * - l'image de secours tant que rien n'est décodé, et quand le décodeur lâche ;
 * - un ajout qui recouvre, un vidage, une autre lecture : on repart d'une clé ;
 * - toutes les images rendues sont fermées, rien ne survit à `close` ;
 * - page cachée, le réveil passe par un Worker ; visible, il se ferme.
 * Le vrai décodeur, la vraie page : `tests/tvImage.mjs`.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import { viewOf } from "../src/format/core/bytes";
import { boxes } from "../src/format/mp4/boxes";
import { openLiveVideo } from "../src/web/container/liveVideo";
import type { IVideoDecoderLike } from "../src/web/container/video";
import type { IImageSource } from "../src/web/mixer/sources";
import { FFMPEG } from "./fixtures/ffprobe";

// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- le type visé est le seul sens de l'appel
const as = <T>(fake: object): T => fake as unknown as T;
const TMP = mkdtempSync(join(tmpdir(), "media-live-video-"));
afterAll(() => {
  rmSync(TMP, { recursive: true, force: true });
});

let init = new Uint8Array();
const fragments: Uint8Array[] = [];
/** Le même flux en morceaux de 200 ms, coupés au milieu des groupes d'images. */
const parts: Uint8Array[] = [];
const OFFSET = 1000;

/** Les images vivantes : tout ce qui est créé doit être fermé. */
let alive = 0;
const frame = (timestamp: number): VideoFrame => {
  alive++;
  let open = true;
  return as<VideoFrame>({
    timestamp,
    clone: () => frame(timestamp),
    close() {
      if (open) alive--;
      open = false;
    },
  });
};

/** Rend chaque image dès qu'il la tient dans l'ordre d'affichage. */
class Decoder implements IVideoDecoderLike {
  static all: Decoder[] = [];
  static broken = false;
  /** Images gardées pour le réordonnancement. */
  static keep = 2;
  /** Temps de décodage d'une image (ms) ; 0 : tout de suite. */
  static cost = 0;
  #busyTo = 0;
  state: CodecState = "unconfigured";
  decodeQueueSize = 0;
  readonly given: { type: string; timestamp: number }[] = [];
  #held: number[] = [];
  constructor(readonly handlers: VideoDecoderInit) {
    Decoder.all.push(this);
  }
  configure(): void {
    this.state = "configured";
  }
  decode(chunk: EncodedVideoChunk): void {
    this.given.push({ type: chunk.type, timestamp: chunk.timestamp });
    if (Decoder.broken) {
      this.state = "closed";
      this.handlers.error(new DOMException("refusé", "EncodingError"));
      return;
    }
    this.#held = [...this.#held, chunk.timestamp].toSorted((a, b) => a - b);
    while (this.#held.length > Decoder.keep) {
      const next = this.#held.shift() ?? 0;
      const give = (): void => {
        if (this.state === "configured") this.handlers.output(frame(next));
      };
      if (Decoder.cost === 0) queueMicrotask(give);
      else {
        this.#busyTo = Math.max(this.#busyTo, performance.now()) + Decoder.cost;
        setTimeout(give, this.#busyTo - performance.now());
      }
    }
  }
  flush(): Promise<void> {
    return Promise.resolve();
  }
  reset(): void {
    this.#held = [];
    this.state = "unconfigured";
  }
  close(): void {
    this.#held = [];
    this.state = "closed";
  }
  addEventListener(): void {
    /* rien à dire : la file reste vide */
  }
  removeEventListener(): void {
    /* idem */
  }
}

const rig = () => {
  const handlers = new Map<string, () => void>();
  const el = {
    currentTime: OFFSET,
    paused: false,
    ended: false,
    seeking: false,
    readyState: 4,
    playbackRate: 1,
    addEventListener: (e: string, f: () => void) => handlers.set(e, f),
    removeEventListener: (e: string) => handlers.delete(e),
  };
  const from = performance.now();
  let jump = 0;
  const clock = setInterval(() => {
    if (!el.paused)
      el.currentTime = OFFSET + jump + (performance.now() - from) / 1000;
  }, 5);
  const secours: { on: boolean; falls?: number[] } = { on: false };
  const fallback: IImageSource = {
    kind: "video",
    start() {
      secours.on = true;
      secours.falls?.push(performance.now());
    },
    stop() {
      secours.on = false;
    },
  };
  const video = openLiveVideo({
    element: as<HTMLVideoElement>(el),
    fallback,
    decoder: (i) => new Decoder(i),
  });
  const got: { at: number; ts: number }[] = [];
  const watch = (): void => {
    video.image.start((f, at) => {
      got.push({ at, ts: f.timestamp / 1e6 });
      f.close();
    });
  };
  watch();
  return {
    el,
    video,
    got,
    secours,
    handlers,
    watch,
    watchFallback(into: number[]) {
      secours.falls = into;
    },
    from,
    /** Un saut de l'élément, dans ce qu'il a déjà : aucun vidage. */
    seek(toS: number) {
      jump = toS - (performance.now() - from) / 1000;
      el.currentTime = OFFSET + toS;
      handlers.get("seeked")?.();
    },
    done() {
      clearInterval(clock);
      video.close();
    },
  };
};
/** Laisse lire les octets et avancer le temps. */
const run = (ms: number): Promise<unknown> => vi.advanceTimersByTimeAsync(ms);

describe.skipIf(!FFMPEG)("openLiveVideo : l'image d'un direct", () => {
  beforeAll(() => {
    const cut = (name: string, how: string, into: Uint8Array[]): void => {
      const file = join(TMP, name);
      execFileSync(
        "ffmpeg",
        `-hide_banner -loglevel error -y -f lavfi -i testsrc2=size=64x36:rate=25 -t 6 -c:v libx264 -g 25 -bf 2 -sc_threshold 0 -pix_fmt yuv420p -f mp4 ${how}`
          .split(" ")
          .concat(file),
      );
      const bytes = new Uint8Array(readFileSync(file));
      let moof = -1;
      for (const b of boxes(viewOf(bytes), 0, bytes.length, 0))
        if (b.type === "moov") init = bytes.slice(0, b.end);
        else if (b.type === "moof") moof = b.start;
        else if (b.type === "mdat" && moof >= 0) {
          into.push(bytes.slice(moof, b.end));
          moof = -1;
        }
    };
    const flags = "-movflags empty_moov+default_base_moof";
    cut("parts.mp4", `${flags} -frag_duration 200000`, parts);
    cut("v.mp4", `${flags}+frag_keyframe`, fragments);
  });
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal(
      "EncodedVideoChunk",
      class {
        readonly type: string;
        readonly timestamp: number;
        constructor(i: EncodedVideoChunkInit) {
          this.type = i.type;
          this.timestamp = i.timestamp;
        }
      },
    );
    alive = 0;
    Decoder.all = [];
    Decoder.broken = false;
    Decoder.keep = 2;
    Decoder.cost = 0;
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
  const feed = (to: ReturnType<typeof rig>, ...ranks: number[]): void => {
    to.video.append(init);
    for (const r of ranks)
      to.video.append(fragments[r] ?? new Uint8Array(), OFFSET);
  };

  it("de secours d'abord, puis décodée : 25 images/s, chacune à son instant", async () => {
    const r = rig();
    expect(r.secours.on).toBe(true);
    feed(r, 0, 1, 2);
    await run(2000);
    expect(r.video.state).toBe("playing");
    expect(r.secours.on).toBe(false);
    const seen = r.got.filter(
      (x) => x.at - r.from >= 500 && x.at - r.from < 1500,
    );
    expect(seen.length).toBeGreaterThanOrEqual(24);
    expect(seen.length).toBeLessThanOrEqual(26);
    // La date de l'image est l'instant où l'élément y est.
    for (const x of seen) {
      const off = (x.at - r.from) / 1000 - x.ts;
      expect(Math.abs(off - Math.round(off * 25) / 25)).toBeLessThan(0.012);
    }
    r.done();
    expect(alive).toBe(0);
  });

  it("donne les images dans l'ordre de décodage, à partir d'une clé", async () => {
    const r = rig();
    feed(r, 0, 1);
    await run(800);
    const { given } = Decoder.all[0] ?? { given: [] };
    expect(given[0]?.type).toBe("key");
    // Des images B : l'instant d'affichage recule au moins une fois.
    expect(
      given.some((g, i) => g.timestamp < (given[i - 1]?.timestamp ?? 0)),
    ).toBe(true);
    r.done();
  });

  it("un ajout qui recouvre et un vidage repartent d'une image clé, dans le même décodeur", async () => {
    const r = rig();
    feed(r, 0, 1, 2);
    await run(500);
    r.video.flush(OFFSET + 1, Infinity);
    r.video.append(fragments[1] ?? new Uint8Array(), OFFSET);
    await run(1000);
    expect(r.video.state).toBe("playing");
    expect(r.got.at(-1)?.ts).toBeGreaterThan(1);
    r.done();
    expect(alive).toBe(0);
  });

  it("des morceaux coupés au milieu d'un groupe d'images (images B) se suivent : un seul décodeur, chaque image décodée une fois", async () => {
    const r = rig();
    const falls: number[] = [];
    r.watchFallback(falls);
    r.video.append(init);
    for (const p of parts) {
      r.video.append(p, OFFSET);
      await run(150);
    }
    await run(1000);
    expect(parts.length).toBeGreaterThan(20);
    expect(Decoder.all).toHaveLength(1);
    const given = Decoder.all[0]?.given ?? [];
    expect(new Set(given.map((g) => g.timestamp)).size).toBe(given.length);
    expect(falls).toEqual([]);
    // Montrées dans l'ordre, sans trou : une image toutes les 40 ms.
    const seen = r.got.map((x) => x.ts);
    const steps = seen.slice(1).map((x, i) => x - (seen.at(i) ?? x));
    expect(Math.max(...steps)).toBeLessThan(0.041);
    r.done();
    expect(alive).toBe(0);
  });

  it("un décodeur qui refuse tout : l'image de secours reste, et il est laissé", async () => {
    Decoder.broken = true;
    const r = rig();
    feed(r, 0, 1, 2, 3, 4, 5);
    await run(4000);
    expect(r.secours.on).toBe(true);
    expect(Decoder.all.length).toBeLessThanOrEqual(6);
    r.done();
    expect(alive).toBe(0);
  });

  it("une autre lecture oublie la précédente ; fermé, plus rien ne vit", async () => {
    const r = rig();
    feed(r, 0, 1, 2);
    await run(600);
    r.video.restart();
    expect(r.video.state).toBe("opening");
    expect(r.secours.on).toBe(true);
    // Un ajout de l'ancienne lecture, encore en route, ne compte plus.
    expect(alive).toBe(0);
    r.done();
    expect(r.video.state).toBe("closed");
    expect(r.handlers.size).toBe(0);
    expect(r.secours.on).toBe(false);
    r.video.append(init);
    await run(500);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("un décodeur qui garde plus d'images qu'on ne lui en donne d'abord part quand même", async () => {
    Decoder.keep = 5;
    const r = rig();
    feed(r, 0, 1, 2);
    await run(1500);
    expect(r.video.state).toBe("playing");
    r.done();
    expect(alive).toBe(0);
  });

  it("surveillée par le secours du mélangeur : ce n'est pas un fichier en pause", () => {
    const r = rig();
    expect(r.video.image.kind).toBe("video");
    r.done();
  });

  it("un saut sans vidage, en avant puis en arrière : la bonne image, sans tout redécoder", async () => {
    const r = rig();
    feed(r, 0, 1, 2, 3, 4, 5);
    await run(1500);
    const given = (): number =>
      Decoder.all.reduce((n, d) => n + d.given.length, 0);
    const before = given();
    r.seek(4.5);
    const mark = r.got.length;
    await run(400);
    expect(r.got.length).toBeGreaterThan(mark);
    for (const x of r.got.slice(mark + 1)) expect(x.ts).toBeGreaterThan(4.4);
    // De la clé de 4 s à ~5 s : pas les images de 1,5 à 4 s.
    expect(given() - before).toBeLessThan(50);
    // Arrière, hors de ce qui est gardé : l'image de l'élément, tout de suite.
    r.seek(1);
    expect(r.secours.on).toBe(true);
    r.done();
    expect(alive).toBe(0);
  });

  it("personne ne regarde : pas de décodeur ; on regarde : l'image revient vite", async () => {
    const r = rig();
    feed(r, 0, 1, 2, 3, 4);
    await run(500);
    r.video.image.stop();
    await run(200);
    const n = Decoder.all.length;
    const given = Decoder.all.at(-1)?.given.length;
    await run(1500);
    expect(Decoder.all).toHaveLength(n);
    expect(Decoder.all.at(-1)?.given).toHaveLength(given ?? -1);
    expect(alive).toBe(0);
    r.watch();
    const mark = r.got.length;
    await run(200);
    expect(r.video.state).toBe("playing");
    expect(r.got.at(-1)?.ts).toBeGreaterThan(2);
    expect(r.got.length).toBeGreaterThan(mark);
    r.done();
  });

  it("une autre configuration se poursuit sans trou ni image de secours", async () => {
    const r = rig();
    feed(r, 0, 1);
    await run(700);
    const falls: number[] = [];
    r.watchFallback(falls);
    // La même image sous un autre avcC : un octet de profil changé.
    const other = init.slice();
    const at = Buffer.from(other).indexOf("avcC") + 6;
    other[at] = (other[at] ?? 0) ^ 1;
    r.video.append(other);
    for (const k of [2, 3])
      r.video.append(fragments[k] ?? new Uint8Array(), OFFSET);
    await run(2300);
    expect(Decoder.all.length).toBe(2);
    expect(falls).toEqual([]);
    const at2 = r.got.map((x) => x.at);
    const gaps = at2.slice(1).map((x, i) => x - (at2.at(i) ?? x));
    expect(Math.max(...gaps.slice(5))).toBeLessThanOrEqual(130);
    expect(Math.min(...gaps)).toBeGreaterThan(0);
    r.done();
    expect(alive).toBe(0);
  });

  it("une reprise : l'image de l'élément tient jusqu'à la première image due", async () => {
    Decoder.cost = 15;
    const r = rig();
    feed(r, 0, 1, 2, 3, 4);
    await run(1500);
    r.video.image.stop();
    await run(400);
    const mark = r.got.length;
    r.watch();
    for (let i = 0; i < 200 && r.secours.on; i++) await run(5);
    // Le secours vient de s'arrêter : une image décodée est là, ou arrive.
    await run(45);
    expect(r.got.length).toBeGreaterThan(mark);
    // Un saut sur place : rien ne s'arrête.
    const opened = r.got.length;
    r.seek((performance.now() - r.from) / 1000);
    await run(200);
    expect(r.secours.on).toBe(false);
    expect(r.got.length - opened).toBeGreaterThanOrEqual(4);
    r.done();
    expect(alive).toBe(0);
  });

  it("un décodeur plus lent que le temps réel : le retard est borné", async () => {
    Decoder.cost = 100;
    const r = rig();
    feed(r, 0, 1, 2, 3, 4, 5);
    let worst = 0;
    for (let i = 0; i < 55; i++) {
      await run(100);
      const x = r.got.at(-1);
      if (!r.secours.on && x !== undefined)
        worst = Math.max(worst, (performance.now() - r.from) / 1000 - x.ts);
    }
    expect(worst).toBeLessThan(2.5);
    r.done();
  });

  it("fermée, la remettre au mélangeur ne relance rien", () => {
    const r = rig();
    r.done();
    r.watch();
    expect(r.secours.on).toBe(false);
  });

  it("un fragment illisible ne casse pas la suite", async () => {
    const r = rig();
    r.video.append(init);
    r.video.append(new Uint8Array([0, 0, 0, 8, 1, 2, 3, 4]), OFFSET);
    r.video.append(fragments[0] ?? new Uint8Array(), OFFSET);
    await run(500);
    expect(r.video.state).toBe("playing");
    r.done();
  });
});

describe("later : le réveil à l'heure, page cachée comprise", () => {
  class FakeWorker {
    static all: FakeWorker[] = [];
    readonly on = new Map<string, (e: { data: number }) => void>();
    readonly asked: (readonly [number, number])[] = [];
    ended = false;
    constructor() {
      FakeWorker.all.push(this);
    }
    addEventListener(e: string, f: (e: { data: number }) => void): void {
      this.on.set(e, f);
    }
    postMessage(m: readonly [number, number]): void {
      this.asked.push(m);
    }
    terminate(): void {
      this.ended = true;
    }
  }
  const page = {
    visibilityState: "visible",
    turn: (): void => undefined,
    addEventListener(_: string, f: () => void) {
      page.turn = f;
    },
  };
  const show = (state: "visible" | "hidden"): void => {
    page.visibilityState = state;
    page.turn();
  };
  beforeEach(() => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.stubGlobal("document", page);
    vi.stubGlobal("Worker", FakeWorker);
    FakeWorker.all = [];
    page.visibilityState = "visible";
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("visible : un minuteur ordinaire, pas de Worker", async () => {
    const { createWake } = await import("../src/web/container/wake");
    const rang = vi.fn<() => void>();
    const w = createWake(rang);
    w.set(40);
    w.set(60);
    vi.advanceTimersByTime(59);
    expect(rang).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(rang).toHaveBeenCalledTimes(1);
    w.set(10);
    w.off();
    vi.advanceTimersByTime(50);
    expect(rang).toHaveBeenCalledTimes(1);
    expect(FakeWorker.all).toHaveLength(0);
  });

  it("la page se cache : le réveil en attente passe au Worker ; elle revient : il se ferme", async () => {
    const { createWake } = await import("../src/web/container/wake");
    const rang = vi.fn<() => void>();
    const wake = createWake(rang);
    wake.set(40);
    show("hidden");
    const [w] = FakeWorker.all;
    const [id, ms] = w?.asked[0] ?? [-1, -1];
    expect(ms).toBeLessThanOrEqual(40);
    w?.on.get("message")?.({ data: id });
    // Une fois : le minuteur de la page ne le rejoue pas.
    vi.advanceTimersByTime(1000);
    expect(rang).toHaveBeenCalledTimes(1);
    // Annulé : un numéro rendu en retard n'appelle rien.
    wake.set(10);
    wake.off();
    expect(w?.asked.at(-1)).toEqual([id, -1]);
    w?.on.get("message")?.({ data: id });
    expect(rang).toHaveBeenCalledTimes(1);
    show("visible");
    expect(w?.ended).toBe(true);
  });

  it("un Worker refusé ou muet : le minuteur de la page sonne quand même", async () => {
    const { createWake } = await import("../src/web/container/wake");
    page.visibilityState = "hidden";
    const rang = vi.fn<() => void>();
    const wake = createWake(rang);
    wake.set(40);
    vi.advanceTimersByTime(40);
    expect(rang).toHaveBeenCalledTimes(1);
    FakeWorker.all[0]?.on.get("error")?.({ data: 0 });
    wake.set(10);
    vi.advanceTimersByTime(10);
    expect(rang).toHaveBeenCalledTimes(2);
    expect(FakeWorker.all).toHaveLength(1);
  });
});
