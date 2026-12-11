/**
 * `media/web/capture` sous Node (ADR `0034-media-contrat.md`, D15, « Enregistrer
 * en MP4 depuis la console ») : faux encodeurs WebCodecs, faux processeur,
 * fausse `<video>`, horloges tenues par le test — et le VRAI `Mp4Muxer`, dont
 * le fichier est relu par `Mp4Demuxer`.
 *
 * Ce qui se prouve ici : l'horodatage sur l'horloge du contexte (son, image,
 * phrases), les sources d'image (`<video>`, `<canvas>`, `OffscreenCanvas` ;
 * ADR D16) et le refus d'une image non « origin-clean », l'ordre,
 * les phrases (début, fin, 4 s au plus, trous comblés,
 * chevauchement impossible), le repli Opus, les cibles (`writeAt`, borne de
 * la mémoire), l'arrêt propre, les refus codés. Le vrai navigateur :
 * `clientMediaCaptureChrome.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FormatError, bytesSource } from "../src/format/core/index";
import type {
  IAudioTrack,
  ISample,
  ITextTrack,
  IVideoTrack,
} from "../src/format/core/index";
import { Mp4Demuxer, readTextSample } from "../src/format/mp4/demux";
import {
  CAPTURE_PROCESSOR,
  CaptureError,
  captureWorkletMain,
  createMp4Capture,
  fileSystemSink,
  memorySink,
} from "../src/web/capture/index";
import type {
  CaptureState,
  ICaptureScope,
  IMp4CaptureOptions,
} from "../src/web/capture/index";
import { drain } from "./fixtures/formatFuzz";
import { auditIso } from "./fixtures/isoSyntax";

const RATE = 48_000;

// ───────────── Horloges ─────────────

/** `performance.now()` (ms) et la sortie du contexte, tenues par le test. */
const clock = { now: 1000, contextTime: 10, performanceTime: 1000 };

// ───────────── Faux WebCodecs ─────────────

interface IChunkLike {
  readonly timestamp: number;
  readonly duration: number | null;
  readonly type: "key" | "delta";
  readonly byteLength: number;
  copyTo(dest: Uint8Array): void;
}
const chunk = (
  timestamp: number,
  duration: number | null,
  type: "key" | "delta",
  bytes: Uint8Array,
): IChunkLike => ({
  timestamp,
  duration,
  type,
  byteLength: bytes.length,
  copyTo: (dest) => dest.set(bytes),
});

/** Ce que les faux encodeurs acceptent ; le test le change. */
const accepts = { audio: new Set(["mp4a.40.2", "opus"]), video: true };
/** Échec d'encodage à provoquer (`error` de l'encodeur). */
const breaks = { audio: false };

class FakeAudioData {
  readonly timestamp: number;
  readonly numberOfFrames: number;
  readonly numberOfChannels: number;
  readonly sampleRate: number;
  readonly data: Float32Array;
  closed = false;
  constructor(init: {
    timestamp: number;
    numberOfFrames: number;
    numberOfChannels: number;
    sampleRate: number;
    data: Float32Array;
  }) {
    this.timestamp = init.timestamp;
    this.numberOfFrames = init.numberOfFrames;
    this.numberOfChannels = init.numberOfChannels;
    this.sampleRate = init.sampleRate;
    this.data = init.data;
  }
  close(): void {
    this.closed = true;
  }
}

/** L'`AudioSpecificConfig` d'un AAC-LC stéréo à 48 kHz (ISO/IEC 14496-3 §1.6.2.1). */
const ASC = new Uint8Array([0x11, 0x90]);
/** Un `OpusHead` stéréo, pré-saut 312 (RFC 7845 §5.1). */
const OPUS_HEAD = new Uint8Array([
  79, 112, 117, 115, 72, 101, 97, 100, 1, 2, 0x38, 0x01, 0x80, 0xbb, 0, 0, 0, 0,
  0,
]);

class FakeAudioEncoder {
  static readonly instances: FakeAudioEncoder[] = [];
  static isConfigSupported(config: {
    codec: string;
  }): Promise<{ supported: boolean }> {
    return Promise.resolve({ supported: accepts.audio.has(config.codec) });
  }
  state = "unconfigured";
  codec = "";
  readonly inputs: FakeAudioData[] = [];
  readonly output: (c: IChunkLike, m?: unknown) => void;
  readonly error: (e: DOMException) => void;
  constructor(init: {
    output: (c: IChunkLike, m?: unknown) => void;
    error: (e: DOMException) => void;
  }) {
    this.output = init.output;
    this.error = init.error;
    FakeAudioEncoder.instances.push(this);
  }
  configure(config: { codec: string }): void {
    this.codec = config.codec;
    this.state = "configured";
  }
  encode(data: FakeAudioData): void {
    if (breaks.audio) {
      this.error(new DOMException("panne", "EncodingError"));
      return;
    }
    this.inputs.push(data);
    const first = this.inputs.length === 1;
    this.output(
      chunk(
        data.timestamp,
        (data.numberOfFrames * 1e6) / data.sampleRate,
        "key",
        new Uint8Array([1, 2, 3, this.inputs.length & 0xff]),
      ),
      first
        ? {
            decoderConfig: {
              codec: this.codec,
              sampleRate: RATE,
              numberOfChannels: 2,
              description: this.codec === "opus" ? OPUS_HEAD : ASC,
            },
          }
        : undefined,
    );
  }
  flush(): Promise<void> {
    return Promise.resolve();
  }
  close(): void {
    this.state = "closed";
  }
}

/** Un `avcC` minimal (ISO/IEC 14496-15 §5.3.3.1) : High 4.0, un SPS, un PPS. */
const AVCC = new Uint8Array([
  1, 0x64, 0, 0x28, 0xff, 0xe1, 0, 4, 0x67, 0x64, 0, 0x28, 1, 0, 2, 0x68, 0xee,
]);

class FakeVideoFrame {
  readonly timestamp: number;
  readonly displayWidth: number;
  readonly displayHeight: number;
  readonly source: unknown;
  closed = false;
  constructor(source: IFakeVideo | IFakeCanvas, init: { timestamp: number }) {
    if ("empty" in source && source.empty)
      throw new DOMException("vide", "InvalidStateError");
    // W3C WebCodecs §9.4.2 : une image non « origin-clean » est refusée.
    if ("tainted" in source && source.tainted === true)
      throw new DOMException("autre origine", "SecurityError");
    this.source = source;
    this.timestamp = init.timestamp;
    this.displayWidth =
      "videoWidth" in source ? source.videoWidth : source.width;
    this.displayHeight =
      "videoHeight" in source ? source.videoHeight : source.height;
  }
  close(): void {
    this.closed = true;
  }
}

class FakeVideoEncoder {
  static readonly instances: FakeVideoEncoder[] = [];
  static isConfigSupported(config: {
    codec: string;
  }): Promise<{ supported: boolean }> {
    return Promise.resolve({
      supported: accepts.video && config.codec.startsWith("avc1.64"),
    });
  }
  state = "unconfigured";
  encodeQueueSize = 0;
  config: { codec: string; width: number; height: number } | null = null;
  readonly frames: { frame: FakeVideoFrame; keyFrame: boolean }[] = [];
  readonly output: (c: IChunkLike, m?: unknown) => void;
  constructor(init: { output: (c: IChunkLike, m?: unknown) => void }) {
    this.output = init.output;
    FakeVideoEncoder.instances.push(this);
  }
  configure(config: { codec: string; width: number; height: number }): void {
    this.config = config;
    this.state = "configured";
  }
  encode(frame: FakeVideoFrame, options: { keyFrame: boolean }): void {
    this.frames.push({ frame, keyFrame: options.keyFrame });
    this.output(
      chunk(
        frame.timestamp,
        null,
        options.keyFrame ? "key" : "delta",
        new Uint8Array([0, 0, 0, 1, options.keyFrame ? 0x65 : 0x41]),
      ),
      this.frames.length === 1
        ? {
            decoderConfig: {
              codec: this.config?.codec ?? "",
              codedWidth: this.config?.width,
              codedHeight: this.config?.height,
              description: AVCC,
            },
          }
        : undefined,
    );
  }
  flush(): Promise<void> {
    return Promise.resolve();
  }
  close(): void {
    this.state = "closed";
  }
}

// ───────────── Faux Web Audio et fausse vidéo ─────────────

interface IFakePort {
  readonly posted: unknown[];
  closed: boolean;
  listener: ((e: { data: unknown }) => void) | null;
  /** Le processeur répond-il à `"end"` ? */
  answers: boolean;
  addEventListener(type: string, l: (e: { data: unknown }) => void): void;
  removeEventListener(): void;
  start(): void;
  close(): void;
  postMessage(data: unknown): void;
  deliver(data: unknown): void;
}

class FakeWorkletNode {
  static readonly instances: FakeWorkletNode[] = [];
  readonly name: string;
  readonly options: unknown;
  readonly port: IFakePort;
  constructor(_ctx: unknown, name: string, options: unknown) {
    this.name = name;
    this.options = options;
    const port: IFakePort = {
      posted: [],
      closed: false,
      listener: null,
      answers: true,
      addEventListener: (_t, l) => {
        port.listener = l;
      },
      removeEventListener: () => {
        port.listener = null;
      },
      start: () => undefined,
      close: () => {
        port.closed = true;
      },
      postMessage: (data) => {
        port.posted.push(data);
        if (data === "end" && port.answers) port.deliver("end");
      },
      deliver: (data) => port.listener?.({ data }),
    };
    this.port = port;
    FakeWorkletNode.instances.push(this);
  }
}

interface IFakeContext {
  sampleRate: number;
  currentTime: number;
  baseLatency: number;
  outputLatency: number;
  state: string;
  modules: number;
  audioWorklet: { addModule(url: string): Promise<void> };
  getOutputTimestamp(): { contextTime: number; performanceTime: number };
}
const fakeContext = (): IFakeContext => {
  const ctx: IFakeContext = {
    sampleRate: RATE,
    currentTime: 0,
    baseLatency: 0.005,
    outputLatency: 0.015,
    state: "running",
    modules: 0,
    audioWorklet: {
      addModule: () => {
        ctx.modules++;
        return Promise.resolve();
      },
    },
    getOutputTimestamp: () => ({
      contextTime: clock.contextTime,
      performanceTime: clock.performanceTime,
    }),
  };
  return ctx;
};

interface IFakeSourceNode {
  readonly to: unknown[];
  connect(n: unknown): void;
  disconnect(n: unknown): void;
}
const fakeSource = (): IFakeSourceNode => {
  const node: IFakeSourceNode = {
    to: [],
    connect: (n) => void node.to.push(n),
    disconnect: (n) => {
      const i = node.to.indexOf(n);
      if (i < 0) throw new DOMException("pas branché", "InvalidAccessError");
      node.to.splice(i, 1);
    },
  };
  return node;
};

interface IFakeVideo {
  videoWidth: number;
  videoHeight: number;
  readyState: number;
  empty: boolean;
  callbacks: Map<
    number,
    (now: number, meta: { expectedDisplayTime: number }) => void
  >;
  listeners: Map<string, () => void>;
  requestVideoFrameCallback(
    cb: (now: number, meta: { expectedDisplayTime: number }) => void,
  ): number;
  cancelVideoFrameCallback(id: number): void;
  addEventListener(type: string, l: () => void): void;
  removeEventListener(type: string): void;
  /** Une image affichée à `at` (ms de `performance`). */
  show(at: number): void;
}
let nextCallback = 1;
const fakeVideo = (width = 640, height = 360): IFakeVideo => {
  const v: IFakeVideo = {
    videoWidth: width,
    videoHeight: height,
    readyState: 4,
    empty: false,
    callbacks: new Map(),
    listeners: new Map(),
    requestVideoFrameCallback: (cb) => {
      const id = nextCallback++;
      v.callbacks.set(id, cb);
      return id;
    },
    cancelVideoFrameCallback: (id) => void v.callbacks.delete(id),
    addEventListener: (type, l) => void v.listeners.set(type, l),
    removeEventListener: (type) => void v.listeners.delete(type),
    show: (at) => {
      const pending = [...v.callbacks.values()];
      v.callbacks.clear();
      for (const cb of pending) cb(at, { expectedDisplayTime: at });
    },
  };
  return v;
};

interface IFakeCanvas {
  width: number;
  height: number;
  tainted?: boolean;
}

/** Les dessins du cadre (`OffscreenCanvas`) : `drawImage(x, y, w, h)`. */
const draws: number[][] = [];
class FakeOffscreenCanvas {
  readonly width: number;
  readonly height: number;
  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
  }
  getContext(): {
    fillStyle: string;
    fillRect(): void;
    drawImage(_i: unknown, x: number, y: number, w: number, h: number): void;
  } {
    return {
      fillStyle: "",
      fillRect: () => undefined,
      drawImage: (_i, x, y, w, h) => void draws.push([x, y, w, h]),
    };
  }
}

/** Le fait passer pour ce que la lib attend : la surface lue lui suffit. */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- le type visé est le seul sens de l'appel
const as = <T>(fake: object): T => fake as unknown as T;

// ───────────── Le décor d'une prise ─────────────

interface IRig {
  ctx: IFakeContext;
  source: IFakeSourceNode;
  sink: ReturnType<typeof memorySink>;
  options: IMp4CaptureOptions;
}
const rig = (extra: Partial<IMp4CaptureOptions> = {}): IRig => {
  const ctx = fakeContext();
  const source = fakeSource();
  const sink = memorySink();
  return {
    ctx,
    source,
    sink,
    options: {
      sink,
      audio: { node: as<AudioNode>(source), context: as<AudioContext>(ctx) },
      ...extra,
    },
  };
};

const node = (): FakeWorkletNode => {
  const n = FakeWorkletNode.instances.at(-1);
  if (n === undefined) throw new Error("aucun processeur");
  return n;
};

/** Un paquet du processeur : `frames` trames stéréo à partir de la trame `frame`. */
const packet = (frame: number, frames = 2048, value = 0.25) => {
  const data = new Float32Array(frames * 2).fill(value);
  return { frame, data };
};

/** Le temps passe : la sortie du contexte et `performance` avancent ensemble. */
const advance = (seconds: number): void => {
  clock.now += seconds * 1000;
  clock.contextTime += seconds;
  clock.performanceTime += seconds * 1000;
};

/** Le fichier d'une prise, relu par la lib. */
async function reread(sink: ReturnType<typeof memorySink>) {
  const bytes = new Uint8Array(await sink.blob().arrayBuffer());
  const { info, samples } = await drain(new Mp4Demuxer(bytesSource(bytes)));
  const of = (kind: string): ISample[] => {
    const t = info.tracks.find((x) => x.kind === kind);
    return samples.filter((s) => s.trackId === t?.id);
  };
  return { bytes, info, samples, of };
}

beforeEach(() => {
  clock.now = 1000;
  clock.contextTime = 10;
  clock.performanceTime = 1000;
  accepts.audio = new Set(["mp4a.40.2", "opus"]);
  accepts.video = true;
  breaks.audio = false;
  draws.length = 0;
  FakeWorkletNode.instances.length = 0;
  FakeAudioEncoder.instances.length = 0;
  FakeVideoEncoder.instances.length = 0;
  vi.spyOn(performance, "now").mockImplementation(() => clock.now);
  vi.stubGlobal("AudioEncoder", FakeAudioEncoder);
  vi.stubGlobal("AudioData", FakeAudioData);
  vi.stubGlobal("VideoEncoder", FakeVideoEncoder);
  vi.stubGlobal("VideoFrame", FakeVideoFrame);
  vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
  vi.stubGlobal("OffscreenCanvas", FakeOffscreenCanvas);
  vi.stubGlobal("requestAnimationFrame", () => 1);
  vi.stubGlobal("cancelAnimationFrame", () => undefined);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** L'origine d'une prise lancée à l'horloge de `beforeEach` : la trame calculée à cet instant. */
const ORIGIN_S = 10 + 0.005 + 0.015;
const ORIGIN_FRAME = Math.round(ORIGIN_S * RATE);

describe("prise MP4 — une horloge, celle du contexte", () => {
  it("le son : daté par la trame du processeur, ce qui précède le départ retiré ; AAC avec son amorçage dit par `elst`", async () => {
    const r = rig();
    const capture = createMp4Capture(r.options);
    await capture.start();
    expect(node().name).toBe(CAPTURE_PROCESSOR);
    expect(node().options).toMatchObject({
      numberOfOutputs: 0,
      channelCount: 2,
      channelCountMode: "explicit",
    });
    // Dérivé : le nœud est branché sur le processeur, rien d'autre ne change.
    expect(r.source.to).toEqual([node()]);
    // Un paquet à cheval sur le départ : ses 1 000 premières trames sont avant.
    node().port.deliver(packet(ORIGIN_FRAME - 1000));
    node().port.deliver(packet(ORIGIN_FRAME + 1048));
    node().port.deliver(packet(ORIGIN_FRAME + 3096, 512));
    advance(0.2);
    const result = await capture.stop();
    const inputs = FakeAudioEncoder.instances[0]?.inputs ?? [];
    expect(inputs.map((d) => [d.timestamp, d.numberOfFrames])).toEqual([
      [0, 1048],
      [Math.round((1048 * 1e6) / RATE), 2048],
      [Math.round((3096 * 1e6) / RATE), 512],
    ]);
    expect(inputs.every((d) => d.closed)).toBe(true);
    // Les canaux bout à bout : la gauche, puis la droite.
    expect(inputs[0]?.data.length).toBe(2 * 1048);
    expect(result.audioCodec).toBe("mp4a.40.2");
    const f = await reread(r.sink);
    const audio = f.info.tracks.find(
      (t): t is IAudioTrack => t.kind === "audio",
    );
    expect(audio?.timescale).toBe(RATE);
    expect(audio?.config.codec).toBe("mp4a.40.2");
    expect(audio?.delay?.primingFrames).toBe(2112);
    expect(f.of("audio").map((s) => s.dts)).toEqual([0, 1048, 3096]);
    expect(auditIso(f.bytes)).toEqual([]);
  });

  it("l'image : `expectedDisplayTime` ramené au contexte, image clé chaque seconde, chaque image tient jusqu'à la suivante, dts jamais en arrière", async () => {
    const video = fakeVideo();
    const r = rig({ video: as<HTMLVideoElement>(video) });
    const capture = createMp4Capture(r.options);
    await capture.start();
    // La première image, tout de suite, à 0.
    expect(FakeVideoEncoder.instances[0]?.config).toMatchObject({
      codec: "avc1.640028",
      width: 640,
      height: 360,
    });
    node().port.deliver(packet(ORIGIN_FRAME));
    // Des images affichées toutes les 40 ms (horloge de `performance`).
    for (let i = 1; i <= 30; i++) video.show(1000 + i * 40);
    // Une image datée avant la précédente est écartée.
    video.show(1000 + 30 * 40);
    advance(1.3);
    const result = await capture.stop();
    const frames = FakeVideoEncoder.instances[0]?.frames ?? [];
    expect(frames.map((f) => f.frame.timestamp).slice(0, 3)).toEqual([
      0, 40_000, 80_000,
    ]);
    expect(frames.every((f) => f.frame.closed)).toBe(true);
    expect(
      frames.filter((f) => f.keyFrame).map((f) => f.frame.timestamp),
    ).toEqual([0, 1_000_000]);
    expect(result.frames).toBe(31);
    const f = await reread(r.sink);
    const v = f.info.tracks.find((t): t is IVideoTrack => t.kind === "video");
    expect(v?.config).toMatchObject({ codec: "avc1.640028", codedWidth: 640 });
    const s = f.of("video");
    for (let i = 1; i < s.length; i++)
      expect((s[i - 1]?.dts ?? 0) + (s[i - 1]?.duration ?? 0)).toBe(s[i]?.dts);
    // La dernière image tient jusqu'à l'arrêt (1,3 s).
    const last = s.at(-1);
    expect(((last?.dts ?? 0) + (last?.duration ?? 0)) / 90_000).toBeCloseTo(
      1.3,
      3,
    );
    expect(s.filter((x) => x.key).map((x) => (x.dts ?? 0) / 90_000)).toEqual([
      0, 1,
    ]);
    expect(auditIso(f.bytes)).toEqual([]);
  });

  it("une image d'une autre taille est mise au cadre de départ, proportions gardées ; sans image (élément vidé) rien n'est pris, et la précédente tient", async () => {
    const video = fakeVideo(640, 360);
    const r = rig({ video: as<HTMLVideoElement>(video) });
    const capture = createMp4Capture(r.options);
    await capture.start();
    node().port.deliver(packet(ORIGIN_FRAME));
    video.empty = true;
    video.show(1040);
    expect(FakeVideoEncoder.instances[0]?.frames).toHaveLength(1);
    // Rechargé à 320 × 240 : réarmé par `loadeddata`.
    video.empty = false;
    video.videoWidth = 320;
    video.videoHeight = 240;
    video.callbacks.clear();
    video.listeners.get("loadeddata")?.();
    video.show(3000);
    expect(draws).toEqual([[80, 0, 480, 360]]);
    advance(2.5);
    await capture.stop();
    const s = (await reread(r.sink)).of("video");
    expect(s.map((x) => [x.dts, x.duration])).toEqual([
      [0, 180_000],
      [180_000, 45_000],
    ]);
  });

  it("`setVideo(null)` : la dernière image tient jusqu'au retrait, le son continue ; `setVideo(v)` reprend sans trou", async () => {
    const video = fakeVideo();
    const r = rig({ video: as<HTMLVideoElement>(video) });
    const capture = createMp4Capture(r.options);
    await capture.start();
    node().port.deliver(packet(ORIGIN_FRAME, 48_000 * 2));
    advance(0.5);
    capture.setVideo(null);
    expect(video.callbacks.size).toBe(0);
    expect(video.listeners.size).toBe(0);
    advance(1);
    // Revenue : l'image d'avant tient jusqu'à la nouvelle.
    capture.setVideo(as<HTMLVideoElement>(video));
    video.show(clock.now);
    advance(0.5);
    capture.setVideo(null);
    advance(0.5);
    const result = await capture.stop();
    expect(result.seconds).toBeCloseTo(2.5, 6);
    const f = await reread(r.sink);
    expect(f.of("video").map((x) => [x.dts, x.duration])).toEqual([
      [0, 135_000],
      [135_000, 45_000],
    ]);
    const a = f.of("audio");
    expect((a.at(-1)?.dts ?? 0) + (a.at(-1)?.duration ?? 0)).toBe(96_000);
  });

  it("une source non « origin-clean » : `CaptureError` `origin`, au départ (la prise ne part pas) comme à `setVideo` (la prise continue, l'image d'avant tient)", async () => {
    const tainted: IFakeCanvas = { width: 320, height: 180, tainted: true };
    const refused = createMp4Capture(
      rig({ video: as<HTMLCanvasElement>(tainted) }).options,
    );
    await expect(refused.start()).rejects.toMatchObject({
      name: "CaptureError",
      fault: "origin",
      cause: expect.objectContaining({ name: "SecurityError" }),
    });
    expect(refused.state).toBe("idle");
    expect(FakeWorkletNode.instances).toHaveLength(0);

    const video = fakeVideo();
    const r = rig({ video: as<HTMLVideoElement>(video) });
    const capture = createMp4Capture(r.options);
    await capture.start();
    node().port.deliver(packet(ORIGIN_FRAME));
    expect(() => capture.setVideo(as<OffscreenCanvas>(tainted))).toThrow(
      expect.objectContaining({ name: "CaptureError", fault: "origin" }),
    );
    expect(capture.state).toBe("recording");
    // La source d'avant reste lue.
    video.show(1040);
    advance(0.2);
    const result = await capture.stop();
    expect(result.frames).toBe(2);
  });

  it("un `OffscreenCanvas` : lu comme un `<canvas>`", async () => {
    const frames: ((t: number) => void)[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: (t: number) => void) =>
      frames.push(cb),
    );
    const r = rig({
      video: as<OffscreenCanvas>(new FakeOffscreenCanvas(256, 144)),
    });
    const capture = createMp4Capture(r.options);
    await capture.start();
    node().port.deliver(packet(ORIGIN_FRAME));
    frames.shift()?.(1040);
    advance(0.1);
    const result = await capture.stop();
    expect(FakeVideoEncoder.instances[0]?.config).toMatchObject({
      width: 256,
      height: 144,
    });
    expect(result.frames).toBe(2);
    expect(draws).toEqual([]);
  });

  it("un `<canvas>` : une image par image d'affichage, à sa taille", async () => {
    const frames: ((t: number) => void)[] = [];
    vi.stubGlobal("requestAnimationFrame", (cb: (t: number) => void) =>
      frames.push(cb),
    );
    const r = rig({
      video: as<HTMLCanvasElement>({ width: 320, height: 180 }),
    });
    const capture = createMp4Capture(r.options);
    await capture.start();
    node().port.deliver(packet(ORIGIN_FRAME));
    frames.shift()?.(1040);
    frames.shift()?.(1080);
    advance(0.2);
    const result = await capture.stop();
    expect(FakeVideoEncoder.instances[0]?.config).toMatchObject({
      width: 320,
      height: 180,
    });
    expect(result.frames).toBe(3);
  });
});

describe("prise MP4 — les phrases", () => {
  it('une phrase dure jusqu\'à la suivante, 4 s au plus ; les trous sont comblés ; `""` arrête la phrase en cours', async () => {
    const r = rig({ text: { language: "fra", label: "Français" } });
    const capture = createMp4Capture(r.options);
    await capture.start();
    node().port.deliver(packet(ORIGIN_FRAME, 48_000 * 14));
    capture.addCue("Un", { at: 1 });
    capture.addCue("Deux", { at: 2 });
    capture.addCue("Trois", { at: 10 });
    capture.addCue("Quatre", { at: 11, maxS: 0.5 });
    capture.addCue("Cinq", { at: 12 });
    capture.addCue("", { at: 12.25 });
    advance(13);
    const result = await capture.stop();
    expect(result.cues).toBe(5);
    const f = await reread(r.sink);
    const text = f.info.tracks.find((t): t is ITextTrack => t.kind === "text");
    if (text === undefined) throw new Error("pas de piste texte");
    expect(text).toMatchObject({
      language: "fra",
      label: "Français",
      codec: "tx3g",
      role: { scheme: "urn:mpeg:dash:role:2011", value: "subtitle" },
    });
    const samples = f.of("text");
    expect(samples.map((s) => [s.dts, s.duration])).toEqual([
      [0, 1000],
      [1000, 1000],
      [2000, 4000],
      [6000, 4000],
      [10000, 1000],
      [11000, 500],
      [11500, 500],
      [12000, 250],
    ]);
    expect(
      samples.flatMap((s) => readTextSample(text, s)).map((c) => c.text),
    ).toEqual(["Un", "Deux", "Trois", "Quatre", "Cinq"]);
  });

  it("chevauchement impossible : une phrase datée avant la précédente est refusée (`state`) ; trop longue pour un `tx3g` : `FormatError` `limit` ; sans piste texte : `state`", async () => {
    const r = rig({ text: { language: "fra", role: "caption" } });
    const capture = createMp4Capture(r.options);
    await capture.start();
    capture.addCue("Deux", { at: 2 });
    expect(() => capture.addCue("Un", { at: 1 })).toThrow(
      expect.objectContaining({ name: "CaptureError", fault: "state" }),
    );
    expect(() => capture.addCue("é".repeat(1025), { at: 2.5 })).toThrow(
      expect.objectContaining({ name: "FormatError", fault: "limit" }),
    );
    // Datée par défaut à l'instant calculé : maintenant.
    advance(3);
    capture.addCue("Maintenant");
    node().port.deliver(packet(ORIGIN_FRAME, 48_000 * 4));
    advance(1);
    await capture.stop();
    const f = await reread(r.sink);
    const text = f.info.tracks.find((t): t is ITextTrack => t.kind === "text");
    expect(text?.role?.value).toBe("caption");
    expect(f.of("text").map((s) => [s.dts, s.duration])).toEqual([
      [0, 2000],
      [2000, 1000],
      [3000, 1000],
    ]);
    const bare = createMp4Capture(rig().options);
    await bare.start();
    expect(() => bare.addCue("x")).toThrow(
      expect.objectContaining({ fault: "state" }),
    );
  });
});

describe("prise MP4 — codecs et refus codés", () => {
  it("AAC refusé : repli Opus (`OpusHead` en `description`, horloge à 48 kHz)", async () => {
    accepts.audio = new Set(["opus"]);
    const r = rig();
    const capture = createMp4Capture(r.options);
    await capture.start();
    expect(capture.audioCodec).toBe("opus");
    node().port.deliver(packet(ORIGIN_FRAME));
    advance(0.1);
    const result = await capture.stop();
    expect(result.audioCodec).toBe("opus");
    const f = await reread(r.sink);
    const audio = f.info.tracks.find(
      (t): t is IAudioTrack => t.kind === "audio",
    );
    expect(audio?.config.codec).toBe("opus");
    expect(audio?.timescale).toBe(48_000);
    expect(audio?.delay?.primingFrames).toBe(312);
  });

  it.each([
    {
      name: "ni AAC ni Opus",
      breakIt: (): void => void (accepts.audio = new Set()),
      video: false,
      fault: "unsupported",
    },
    {
      name: "aucun H.264",
      breakIt: (): void => void (accepts.video = false),
      video: true,
      fault: "unsupported",
    },
    {
      name: "sans WebCodecs",
      breakIt: (): void => void vi.stubGlobal("AudioEncoder", undefined),
      video: false,
      fault: "unsupported",
    },
    {
      name: "une `<video>` sans image",
      breakIt: (): void => undefined,
      video: true,
      empty: true,
      fault: "video",
    },
  ])("$name : `CaptureError` `$fault`", async (setup) => {
    const { breakIt, fault } = setup;
    breakIt();
    const video = fakeVideo();
    if ("empty" in setup) video.readyState = 1;
    const r = rig(setup.video ? { video: as<HTMLVideoElement>(video) } : {});
    const capture = createMp4Capture(r.options);
    await expect(capture.start()).rejects.toMatchObject({
      name: "CaptureError",
      fault,
    });
    // Rien n'est resté branché.
    expect(r.source.to).toEqual([]);
  });

  it("un encodeur qui échoue : état `error`, l'événement, `stop()` rejette ; la cible est fermée", async () => {
    const r = rig();
    const closed = vi.spyOn(r.sink, "close");
    const capture = createMp4Capture(r.options);
    const errors: Error[] = [];
    capture.on("error", (e) => errors.push(e));
    await capture.start();
    breaks.audio = true;
    node().port.deliver(packet(ORIGIN_FRAME));
    expect(capture.state).toBe("error");
    expect(errors).toHaveLength(1);
    expect(errors[0]).toBeInstanceOf(CaptureError);
    await expect(capture.stop()).rejects.toMatchObject({ fault: "encoder" });
    expect(closed).toHaveBeenCalled();
    expect(r.source.to).toEqual([]);
  });

  it("rien reçu (contexte suspendu) : `empty` ; et chaque appel hors de son moment : `state`", async () => {
    const r = rig();
    r.ctx.state = "suspended";
    const capture = createMp4Capture(r.options);
    expect(() => capture.setVideo(null)).toThrow(CaptureError);
    await expect(capture.stop()).rejects.toMatchObject({ fault: "state" });
    await capture.start();
    await expect(capture.start()).rejects.toMatchObject({ fault: "state" });
    // Une prise partie sans image n'en prend pas en route.
    expect(() => capture.setVideo(as<HTMLVideoElement>(fakeVideo()))).toThrow(
      expect.objectContaining({ fault: "state" }),
    );
    // Contexte suspendu : `stop()` n'attend pas un processeur qui ne tourne pas.
    node().port.answers = false;
    await expect(capture.stop()).rejects.toMatchObject({ fault: "empty" });
  });
});

describe("prise MP4 — arrêt propre", () => {
  it("`stop()` : le processeur rend son paquet entamé, le son s'arrête à l'instant d'arrêt, tout est débranché et fermé ; les états se suivent", async () => {
    const r = rig();
    const capture = createMp4Capture(r.options);
    const states: CaptureState[] = [];
    const off = capture.on("state", (s) => states.push(s));
    await capture.start();
    node().port.deliver(packet(ORIGIN_FRAME, 4800));
    advance(0.05);
    expect(capture.seconds).toBeCloseTo(0.05, 6);
    // Le processeur, à « end », rend un paquet qui déborde l'arrêt.
    const n = node();
    n.port.answers = false;
    const ended = vi.spyOn(n.port, "postMessage").mockImplementation((data) => {
      n.port.posted.push(data);
      n.port.deliver(packet(ORIGIN_FRAME + 4800, 4800));
      n.port.deliver("end");
    });
    const result = await capture.stop();
    off();
    expect(ended).toHaveBeenCalledWith("end");
    expect(states).toEqual(["starting", "recording", "stopping", "stopped"]);
    // Le paquet rendu à l'arrêt commence après l'instant d'arrêt (0,05 s =
    // 2 400 trames) : il n'est pas de la prise.
    const inputs = FakeAudioEncoder.instances[0]?.inputs ?? [];
    expect(inputs.map((d) => d.numberOfFrames)).toEqual([4800]);
    expect(r.source.to).toEqual([]);
    expect(n.port.closed).toBe(true);
    expect(FakeAudioEncoder.instances[0]?.state).toBe("closed");
    expect(result.bytes).toBe(r.sink.size);
    expect(capture.bytes).toBe(r.sink.size);
    expect(capture.state).toBe("stopped");
    await expect(capture.stop()).rejects.toMatchObject({ fault: "state" });
    // Le processeur se charge une fois par contexte.
    const again = createMp4Capture(r.options);
    await again.start();
    expect(r.ctx.modules).toBe(1);
  });
});

describe("prise MP4 — les cibles", () => {
  it("`memorySink` : `writeAt` recopie à cheval sur les morceaux ; au-delà de la borne, `FormatError` `limit`", async () => {
    const sink = memorySink({ maxBytes: 8 });
    await sink.write(new Uint8Array([1, 2, 3]));
    await sink.write(new Uint8Array([4, 5, 6]));
    await sink.writeAt?.(2, new Uint8Array([9, 9]));
    expect([...new Uint8Array(await sink.blob().arrayBuffer())]).toEqual([
      1, 2, 9, 9, 5, 6,
    ]);
    expect(sink.blob().type).toBe("video/mp4");
    await expect(
      sink.writeAt?.(5, new Uint8Array([0, 0])),
    ).rejects.toBeInstanceOf(FormatError);
    await expect(sink.write(new Uint8Array(3))).rejects.toMatchObject({
      fault: "limit",
      offset: 6,
    });
    expect(sink.size).toBe(6);
  });

  it("mémoire pleine pendant une prise : l'erreur `limit` arrête la prise", async () => {
    const r = rig();
    const sink = memorySink({ maxBytes: 100 });
    const capture = createMp4Capture({ ...r.options, sink });
    await capture.start();
    node().port.deliver(packet(ORIGIN_FRAME));
    advance(0.1);
    await expect(capture.stop()).rejects.toMatchObject({
      name: "FormatError",
      fault: "limit",
    });
    expect(capture.state).toBe("error");
  });

  it("`fileSystemSink` : `createWritable`, écrit à la suite ; `writeAt` = `seek` + `write` puis retour à la fin ; `close`", async () => {
    const calls: unknown[] = [];
    const stream = {
      write: (data: Uint8Array) => {
        calls.push(["write", [...data]]);
        return Promise.resolve();
      },
      seek: (at: number) => {
        calls.push(["seek", at]);
        return Promise.resolve();
      },
      close: () => {
        calls.push(["close"]);
        return Promise.resolve();
      },
    };
    const sink = await fileSystemSink({
      createWritable: () =>
        Promise.resolve(as<FileSystemWritableFileStream>(stream)),
    });
    await sink.write(new Uint8Array([1, 2, 3]));
    await sink.write(new Uint8Array([4]));
    await sink.writeAt?.(1, new Uint8Array([7]));
    await sink.close();
    expect(calls).toEqual([
      ["write", [1, 2, 3]],
      ["write", [4]],
      ["seek", 1],
      ["write", [7]],
      ["seek", 4],
      ["close"],
    ]);
  });
});

describe("prise MP4 — le processeur (texte chargé par `blob:`)", () => {
  it("des paquets de `frames` trames, datés par `currentFrame`, canaux bout à bout, silence pour un canal absent ; `end` rend le paquet entamé", () => {
    const posted: unknown[] = [];
    type Processor = new (o: { processorOptions?: unknown }) => {
      process(inputs: Float32Array[][]): boolean;
      port: { onmessage: ((e: { data: unknown }) => void) | null };
    };
    const registered: Processor[] = [];
    const scope = {
      currentFrame: 1000,
      AudioWorkletProcessor: class {
        readonly port = {
          onmessage: null,
          postMessage: (data: unknown) => posted.push(data),
        };
      },
      registerProcessor: (_name: string, p: Processor) => {
        registered.push(p);
      },
    };
    captureWorkletMain(as<ICaptureScope>(scope), "essai");
    const P = registered[0];
    if (P === undefined) throw new Error("processeur non déclaré");
    const p = new P({ processorOptions: { channels: 2, frames: 192 } });
    const block = (v: number) => new Float32Array(128).fill(v);
    expect(p.process([[block(1), block(-1)]])).toBe(true);
    scope.currentFrame = 1128;
    // Une entrée sans câble : aucun canal, du silence.
    p.process([[]]);
    expect(posted).toHaveLength(1);
    const first = posted[0] as { frame: number; data: Float32Array };
    expect(first.frame).toBe(1000);
    expect([...first.data.subarray(0, 2)]).toEqual([1, 1]);
    expect([...first.data.subarray(190, 194)]).toEqual([0, 0, -1, -1]);
    expect(first.data.length).toBe(384);
    p.port.onmessage?.({ data: "end" });
    const rest = posted[1] as { frame: number; data: Float32Array };
    expect(rest.frame).toBe(1128 + 64);
    expect(rest.data.length).toBe(128);
    expect(posted[2]).toBe("end");
    expect(p.process([[block(1)]])).toBe(false);
  });
});
