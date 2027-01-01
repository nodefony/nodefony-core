/**
 * Le cœur d'une prise MP4 (`web/capture/encoder.ts`) face à un encodeur vidéo
 * MUET, et à l'échec en pleine prise : ce qui reste ouvert, ce qui attend
 * sans fin. Faux encodeurs qui TIENNENT leurs images comme les vrais (une
 * image en file reste ouverte jusqu'à sa sortie, ou à la fermeture), temps
 * simulé, vrai `Mp4Muxer`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEncoderCore } from "../src/web/capture/encoder";
import type {
  IEncoderCore,
  IEncoderIo,
  IEncoderStart,
} from "../src/web/capture/encoder";

const RATE = 48_000;
/** Une image à 25 i/s, en ms. */
const FRAME_MS = 40;

/** Les images ouvertes : ce que la mémoire (ou la carte graphique) tient. */
let open = 0;
let peak = 0;

class FakeFrame {
  readonly displayWidth = 640;
  readonly displayHeight = 360;
  readonly format: string;
  readonly timestamp: number;
  #closed = false;
  constructor(
    source: { readonly format?: string },
    init: { timestamp?: number } = {},
  ) {
    this.format = source.format ?? "I420";
    this.timestamp = init.timestamp ?? 0;
    open++;
    peak = Math.max(peak, open);
  }
  clone(): FakeFrame {
    return new FakeFrame(this, this);
  }
  close(): void {
    if (this.#closed) return;
    this.#closed = true;
    open--;
  }
}

type Output = (chunk: unknown, meta?: unknown) => void;
const chunkOf = (timestamp: number, type: string) => ({
  timestamp,
  duration: 21_333,
  type,
  byteLength: 4,
  copyTo: () => undefined,
});

class FakeVideoEncoder {
  static readonly made: FakeVideoEncoder[] = [];
  /** Muets : les encodeurs de ces rangs ne rendent rien. */
  static mute = new Set<number>();
  readonly rank = FakeVideoEncoder.made.length;
  state = "configured";
  readonly queue: { frame: FakeFrame; key: boolean }[] = [];
  readonly #rejects: ((e: Error) => void)[] = [];
  #described = false;
  readonly #output: Output;
  constructor(init: { output: Output }) {
    this.#output = init.output;
    FakeVideoEncoder.made.push(this);
  }
  get encodeQueueSize(): number {
    return this.queue.length;
  }
  configure(): void {}
  encode(frame: FakeFrame, { keyFrame }: { keyFrame: boolean }): void {
    this.queue.push({ frame: frame.clone(), key: keyFrame });
    if (!FakeVideoEncoder.mute.has(this.rank)) this.render();
  }
  render(): void {
    for (const { frame, key } of this.queue.splice(0)) {
      const meta = {
        decoderConfig: {
          codec: "avc1.640028",
          description: new Uint8Array([1, 0x64, 0, 0x28, 0xff, 0xe0, 0]),
        },
      };
      this.#output(
        chunkOf(frame.timestamp, key ? "key" : "delta"),
        this.#described ? undefined : meta,
      );
      this.#described = true;
      frame.close();
    }
  }
  /** WebCodecs §6 : la promesse attend la file ; `close()` la rejette (`AbortError`). */
  flush(): Promise<void> {
    return this.queue.length === 0
      ? Promise.resolve()
      : new Promise((_, reject) => this.#rejects.push(reject));
  }
  close(): void {
    this.state = "closed";
    for (const { frame } of this.queue.splice(0)) frame.close();
    for (const reject of this.#rejects.splice(0))
      reject(new DOMException("fermé", "AbortError"));
  }
}

const audio = { breaks: false };
class FakeAudioEncoder {
  state = "configured";
  readonly #output: Output;
  readonly #error: (e: DOMException) => void;
  constructor(init: { output: Output; error: (e: DOMException) => void }) {
    this.#output = init.output;
    this.#error = init.error;
  }
  configure(): void {}
  encode(data: { timestamp: number }): void {
    if (audio.breaks) {
      this.#error(new DOMException("panne", "EncodingError"));
      return;
    }
    this.#output(chunkOf(data.timestamp, "key"), {
      decoderConfig: {
        codec: "mp4a.40.2",
        sampleRate: RATE,
        numberOfChannels: 2,
        description: new Uint8Array([0x11, 0x90]),
      },
    });
  }
  flush(): Promise<void> {
    return Promise.resolve();
  }
  close(): void {
    this.state = "closed";
  }
}
class FakeAudioData {
  readonly timestamp: number;
  constructor(init: { timestamp: number }) {
    this.timestamp = init.timestamp;
  }
  close(): void {}
}

const PLAN: IEncoderStart = {
  audio: { codec: "mp4a.40.2", sampleRate: RATE, numberOfChannels: 2 },
  video: { codec: "avc1.640028", width: 640, height: 360 },
  channels: 2,
  sampleRate: RATE,
  settings: { chunkSeconds: 1, textHandler: "sbtl", segmentSeconds: 6 },
  segmented: false,
  rewind: false,
  text: null,
};

interface ITake {
  readonly core: IEncoderCore;
  readonly calls: string[];
  /** `n` images à 25 i/s (et leur son), le temps passant. */
  play(n: number, format?: string): Promise<void>;
  /** L'instant de la prise, en s. */
  seconds(): number;
}
const take = (): ITake => {
  const calls: string[] = [];
  const io: IEncoderIo = {
    write: () => Promise.resolve(),
    writeAt: () => Promise.resolve(),
    segment: () => Promise.resolve(),
    close: () => Promise.resolve(),
    stats: () => undefined,
    restart: () => void calls.push("restart"),
    fail: () => void calls.push("fail"),
    endAudio: () => void calls.push("endAudio"),
  };
  const core = createEncoderCore(PLAN, io);
  core.origin(0);
  let i = 0;
  const samples = (RATE * FRAME_MS) / 1000;
  return {
    core,
    calls,
    seconds: () => (i * FRAME_MS) / 1000,
    async play(n, format = "I420") {
      for (let k = 0; k < n; k++, i++) {
        core.packet({
          frame: i * samples,
          data: new Float32Array(2 * samples),
        });
        core.frame(
          new FakeFrame({ format }) as unknown as VideoFrame,
          i * FRAME_MS * 1000,
        );
        await vi.advanceTimersByTimeAsync(FRAME_MS);
      }
    },
  };
};

/** L'issue d'un arrêt, 60 s simulées plus tard : `null` s'il attend toujours. */
const settled = async <T>(stop: Promise<T>): Promise<T | null> => {
  let result: T | null = null;
  const done = stop.then((r) => {
    result = r;
  });
  await vi.advanceTimersByTimeAsync(60_000);
  if (result !== null) await done;
  return result;
};

beforeEach(() => {
  open = 0;
  peak = 0;
  audio.breaks = false;
  FakeVideoEncoder.made.length = 0;
  FakeVideoEncoder.mute = new Set();
  vi.useFakeTimers();
  vi.stubGlobal("VideoFrame", FakeFrame);
  vi.stubGlobal("VideoEncoder", FakeVideoEncoder);
  vi.stubGlobal("AudioEncoder", FakeAudioEncoder);
  vi.stubGlobal("AudioData", FakeAudioData);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("prise MP4 — l'encodeur vidéo muet", () => {
  it("muet DÈS le départ (aucune première sortie) : relancé après 10 s comme en cours de prise ; les images ouvertes restent bornées, la prise reprend", async () => {
    FakeVideoEncoder.mute = new Set([0]);
    const t = take();
    await t.play(1500);
    expect(t.calls).toEqual(["restart"]);
    // 10 s d'images au plus (250), leurs copies de passage en plus.
    expect(peak).toBeLessThan(260);
    const result = await settled(t.core.stop(t.seconds(), true));
    expect(result?.frames).toBeGreaterThan(1200);
    expect(open).toBe(0);
  });

  it("muet au passage RGB → YUV (l'ancien encodeur ne finit jamais) : fermé après 10 s, l'image du neuf va au fichier, l'arrêt aboutit", async () => {
    const t = take();
    await t.play(25, "RGBA");
    FakeVideoEncoder.mute = new Set([0]);
    await t.play(3, "RGBA");
    await t.play(1000);
    expect(FakeVideoEncoder.made.map((e) => e.state)).toEqual([
      "closed",
      "configured",
    ]);
    const result = await settled(t.core.stop(t.seconds(), true));
    expect(result).toMatchObject({ frames: 1025, lost: 3, restarts: 0 });
    expect(open).toBe(0);
  });

  it("muet à l'arrêt : l'arrêt n'attend pas sans fin, le fichier est terminé, les images non rendues sont comptées perdues", async () => {
    const t = take();
    await t.play(25);
    FakeVideoEncoder.mute = new Set([0]);
    await t.play(5);
    const result = await settled(t.core.stop(t.seconds(), true));
    expect(result).toMatchObject({ frames: 25, lost: 5 });
    expect(open).toBe(0);
  });

  it("LENT à l'arrêt (une sortie toutes les 8 s) : jamais coupé, tout est rendu", async () => {
    const t = take();
    await t.play(25);
    FakeVideoEncoder.mute = new Set([0]);
    await t.play(3);
    const encoder = FakeVideoEncoder.made[0];
    if (encoder === undefined) throw new Error("aucun encodeur");
    let flushed: () => void = () => undefined;
    vi.spyOn(encoder, "flush").mockReturnValue(
      new Promise((ok) => {
        flushed = ok;
      }),
    );
    const late = encoder.queue.splice(1);
    for (const [i, q] of late.entries())
      setTimeout(
        () => {
          encoder.queue.push(q);
          encoder.render();
          if (i === late.length - 1) flushed();
        },
        (i + 2) * 8000,
      );
    setTimeout(() => encoder.render(), 8000);
    const result = await settled(t.core.stop(t.seconds(), true));
    expect(result).toMatchObject({ frames: 28, lost: 0 });
    expect(open).toBe(0);
  });
});

describe("prise MP4 — l'échec en pleine prise", () => {
  it("le processeur de son est prié de finir, AVANT l'annonce de l'échec (la page ferme alors son port) : sinon il tourne jusqu'à la fin du contexte", async () => {
    const t = take();
    await t.play(5);
    audio.breaks = true;
    await t.play(1);
    expect(t.calls).toEqual(["endAudio", "fail"]);
    expect(open).toBe(0);
  });

  it("pendant qu'un encodeur remplacé finit : lui aussi est fermé, ses images rendues", async () => {
    const t = take();
    await t.play(25, "RGBA");
    FakeVideoEncoder.mute = new Set([0]);
    await t.play(3, "RGBA");
    await t.play(3);
    t.core.abort();
    expect(FakeVideoEncoder.made.map((e) => e.state)).toEqual([
      "closed",
      "closed",
    ]);
    expect(open).toBe(0);
  });
});
