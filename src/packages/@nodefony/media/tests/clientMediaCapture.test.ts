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
  IByteSink,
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
import type { IFrameFeed } from "../src/web/engine/frames";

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
/** Octets d'un paquet de son encodé. */
const weighs = { audio: 4 };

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
        weighs.audio === 4
          ? new Uint8Array([1, 2, 3, this.inputs.length & 0xff])
          : new Uint8Array(weighs.audio),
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
  /** Une copie qui partage l'image (WebCodecs §9.4.5 `clone`). */
  clone(): FakeVideoFrame {
    return new FakeVideoFrame(this, { timestamp: this.timestamp });
  }
  readonly timestamp: number;
  readonly displayWidth: number;
  readonly displayHeight: number;
  /** Les points de l'image (WebCodecs §9.4.5) : ceux de la source, sans le rapport d'aspect. */
  readonly visibleRect: { readonly width: number; readonly height: number };
  readonly source: unknown;
  closed = false;
  /** WebCodecs §9.4 : format, place des pixels, copie en mémoire, couleurs. */
  readonly format = "I420";
  get codedWidth(): number {
    return this.displayWidth;
  }
  get codedHeight(): number {
    return this.displayHeight;
  }
  readonly colorSpace = { toJSON: () => ({ primaries: "bt709" }) };
  allocationSize(): number {
    return (this.displayWidth * this.displayHeight * 3) / 2;
  }
  copyTo(data: Uint8Array): Promise<{ offset: number; stride: number }[]> {
    data.fill(7);
    return Promise.resolve([{ offset: 0, stride: this.displayWidth }]);
  }
  constructor(
    source: IFakeVideo | IFakeCanvas | FakeVideoFrame,
    init?: {
      timestamp?: number;
      displayWidth?: number;
      displayHeight?: number;
    },
  ) {
    if ("empty" in source && source.empty)
      throw new DOMException("vide", "InvalidStateError");
    // W3C WebCodecs §9.4.2 : une image non « origin-clean » est refusée.
    if ("tainted" in source && source.tainted === true)
      throw new DOMException("autre origine", "SecurityError");
    this.source = source;
    // Sans `timestamp` : celui de l'image d'origine (§9.4.2, « Initialize
    // Frame From Other Frame ») — pour une `<video>`, son instant de média.
    this.timestamp =
      init?.timestamp ??
      ("mediaTime" in source
        ? Math.round(source.stamp?.(source.mediaTime) ?? source.mediaTime * 1e6)
        : "timestamp" in source
          ? source.timestamp
          : 0);
    // Une `<video>` anamorphosée : ses points (`codedWidth`) ≠ sa largeur
    // affichée (`videoWidth`). Safari 27.2 rend une image SANS le rapport
    // d'aspect (`aspectLost`, mesuré) ; la taille donnée par l'appelant prime
    // (§9.4.2, « Initialize Visible Rect and Display Size »).
    let own: [number, number];
    let rect: { readonly width: number; readonly height: number };
    if ("videoWidth" in source) {
      const coded = source.codedWidth ?? source.videoWidth;
      own = [
        source.aspectLost === true ? coded : source.videoWidth,
        source.videoHeight,
      ];
      rect = { width: coded, height: source.videoHeight };
    } else if ("displayWidth" in source) {
      own = [source.displayWidth, source.displayHeight];
      rect = source.visibleRect;
    } else {
      own = [source.width, source.height];
      rect = { width: source.width, height: source.height };
    }
    this.displayWidth = init?.displayWidth ?? own[0];
    this.displayHeight = init?.displayHeight ?? own[1];
    this.visibleRect = rect;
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
  /** Les sorties retenues : un encodeur qui démarre (`encodeQueueSize` monte). */
  static hold = false;
  /** La description que rendront les encodeurs créés ensuite. */
  static description = AVCC;
  state = "unconfigured";
  encodeQueueSize = 0;
  config: { codec: string; width: number; height: number } | null = null;
  readonly frames: { frame: FakeVideoFrame; keyFrame: boolean }[] = [];
  readonly held: (() => void)[] = [];
  readonly output: (c: IChunkLike, m?: unknown) => void;
  readonly error: (e: DOMException) => void;
  readonly description = FakeVideoEncoder.description;
  constructor(init: {
    output: (c: IChunkLike, m?: unknown) => void;
    error: (e: DOMException) => void;
  }) {
    this.output = init.output;
    this.error = init.error;
    FakeVideoEncoder.instances.push(this);
  }
  /** L'encodeur échoue : fermé, puis son rappel d'erreur (WebCodecs). */
  fail(): void {
    this.state = "closed";
    this.error(new DOMException("panne", "EncodingError"));
  }
  configure(config: { codec: string; width: number; height: number }): void {
    this.config = config;
    this.state = "configured";
  }
  encode(frame: FakeVideoFrame, options: { keyFrame: boolean }): void {
    this.frames.push({ frame, keyFrame: options.keyFrame });
    const first = this.frames.length === 1;
    const out = (): void =>
      this.output(
        chunk(
          frame.timestamp,
          null,
          options.keyFrame ? "key" : "delta",
          new Uint8Array([0, 0, 0, 1, options.keyFrame ? 0x65 : 0x41]),
        ),
        first
          ? {
              decoderConfig: {
                codec: this.config?.codec ?? "",
                codedWidth: this.config?.width,
                codedHeight: this.config?.height,
                description: this.description,
              },
            }
          : undefined,
      );
    if (FakeVideoEncoder.hold) {
      this.held.push(out);
      this.encodeQueueSize = this.held.length;
    } else out();
  }
  /** L'encodeur rend ce qu'il retenait. */
  release(): void {
    for (const out of this.held.splice(0)) out();
    this.encodeQueueSize = 0;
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
  /** Le processeur se tait au départ (aucun premier paquet). */
  static quiet = false;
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
      // Le premier paquet, avant l'origine : le rendu tourne.
      start: () => {
        queueMicrotask(() => {
          if (!FakeWorkletNode.quiet)
            port.deliver({ frame: 0, data: new Float32Array(4096) });
        });
      },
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
  addEventListener(type: string, l: () => void): void;
}
const fakeContext = (): IFakeContext => {
  const ctx: IFakeContext = {
    sampleRate: RATE,
    // Comme Chrome (mesuré, D18 amendé le 2026-12-19) : la trame calculée
    // précède la trame sortie de `baseLatency` + `outputLatency`.
    get currentTime() {
      return clock.contextTime + ctx.baseLatency + ctx.outputLatency;
    },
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
    // L'horloge de régie (D18) écoute `statechange` et `sinkchange`.
    addEventListener: () => undefined,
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
  /** L'instant de média (s) de l'image à la position de lecture. */
  mediaTime: number;
  /** Ce que le navigateur met en `timestamp` d'une image, si ce n'est pas `mediaTime` en µs. */
  stamp?: (mediaTime: number) => number;
  callbacks: Map<
    number,
    (
      now: number,
      meta: { expectedDisplayTime: number; mediaTime: number },
    ) => void
  >;
  requestVideoFrameCallback(
    cb: (
      now: number,
      meta: { expectedDisplayTime: number; mediaTime: number },
    ) => void,
  ): number;
  cancelVideoFrameCallback(id: number): void;
  /**
   * Une image montrée à `at` (ms de `performance`) : la position de lecture
   * passe à `media` (40 ms plus loin par défaut) ; le rappel d'image, puis
   * l'image d'affichage.
   */
  show(at: number, media?: number): void;
  /** Décalage de `expectedDisplayTime` sur l'instant du rappel, en ms (0 : la norme). */
  skew: number;
  /** Largeur en points, si elle diffère de l'affichée (source anamorphosée). */
  codedWidth?: number;
  /** Les images tirées de l'élément perdent le rapport d'aspect (Safari 27.2). */
  aspectLost?: boolean;
}

/** Les rappels d'image d'affichage en attente (`requestAnimationFrame`). */
const painters = new Map<number, (t: number) => void>();
let nextPainter = 1;
/** Une image d'affichage à `at` (ms) : chaque rappel en attente, une fois. */
const paint = (at: number): void => {
  const pending = [...painters.values()];
  painters.clear();
  for (const cb of pending) cb(at);
};
const fakeVideo = (width = 640, height = 360): IFakeVideo => {
  const v: IFakeVideo = {
    videoWidth: width,
    videoHeight: height,
    readyState: 4,
    empty: false,
    mediaTime: 0,
    skew: 0,
    callbacks: new Map(),
    requestVideoFrameCallback: (cb) => {
      const id = nextPainter++;
      v.callbacks.set(id, cb);
      return id;
    },
    cancelVideoFrameCallback: (id) => void v.callbacks.delete(id),
    show: (at, media) => {
      v.mediaTime = media ?? v.mediaTime + 0.04;
      const pending = [...v.callbacks.values()];
      v.callbacks.clear();
      for (const cb of pending)
        cb(at, { expectedDisplayTime: at + v.skew, mediaTime: v.mediaTime });
      paint(at);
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
  weighs.audio = 4;
  draws.length = 0;
  FakeWorkletNode.instances.length = 0;
  FakeWorkletNode.quiet = false;
  FakeAudioEncoder.instances.length = 0;
  FakeVideoEncoder.instances.length = 0;
  vi.spyOn(performance, "now").mockImplementation(() => clock.now);
  vi.stubGlobal("AudioEncoder", FakeAudioEncoder);
  vi.stubGlobal("AudioData", FakeAudioData);
  vi.stubGlobal("VideoEncoder", FakeVideoEncoder);
  vi.stubGlobal("VideoFrame", FakeVideoFrame);
  vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
  vi.stubGlobal("OffscreenCanvas", FakeOffscreenCanvas);
  painters.clear();
  FakeVideoEncoder.hold = false;
  FakeVideoEncoder.description = AVCC;
  vi.stubGlobal("requestAnimationFrame", (cb: (t: number) => void) => {
    const id = nextPainter++;
    painters.set(id, cb);
    return id;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => painters.delete(id));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** L'origine d'une prise lancée à l'horloge de `beforeEach` : la trame calculée à cet instant. */
const ORIGIN_S = 10 + 0.005 + 0.015;
const ORIGIN_FRAME = Math.round(ORIGIN_S * RATE);

describe("prise MP4 — une horloge, celle du contexte", () => {
  it("l'origine est prise au premier paquet du processeur (le rendu est alors passé sur le fil du worklet, l'horloge du graphe a fait son saut), pas avant", async () => {
    FakeWorkletNode.quiet = true;
    const r = rig();
    const capture = createMp4Capture(r.options);
    const started = capture.start();
    await vi.waitFor(() => expect(FakeWorkletNode.instances).toHaveLength(1));
    // Le rendu change de fil : 0,5 s passe avant le premier paquet.
    advance(0.5);
    expect(capture.state).toBe("starting");
    node().port.deliver(packet(0));
    await started;
    expect(capture.state).toBe("recording");
    expect(capture.seconds).toBe(0);
    advance(0.1);
    expect(capture.seconds).toBeCloseTo(0.1, 9);
  });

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

  it("Safari 27.2 : un `expectedDisplayTime` sur une autre horloge (110 375 089 ms de retard, mesuré) — l'image est datée par l'instant du rappel, aucune n'est écartée", async () => {
    const video = fakeVideo();
    video.skew = -110_375_089;
    const r = rig({ video: as<HTMLVideoElement>(video) });
    const capture = createMp4Capture(r.options);
    await capture.start();
    node().port.deliver(packet(ORIGIN_FRAME));
    for (let i = 1; i <= 30; i++) video.show(1000 + i * 40);
    advance(1.3);
    const result = await capture.stop();
    const frames = FakeVideoEncoder.instances[0]?.frames ?? [];
    expect(frames.map((f) => f.frame.timestamp).slice(0, 3)).toEqual([
      0, 40_000, 80_000,
    ]);
    expect(result.frames).toBe(31);
    expect(result.repeatedFrames).toBe(0);
  });

  it("Safari 27.2 : une `<video>` anamorphosée (1440 × 1080 affichée 1920 × 1080) donne des images SANS le rapport d'aspect (affichées 1440, mesuré) — l'image prend la taille affichée de l'élément : aucun redessin (55 ms l'image dans Safari), aucune image écrasée entre deux bandes noires", async () => {
    const video = fakeVideo(1920, 1080);
    video.codedWidth = 1440;
    video.aspectLost = true;
    const r = rig({ video: as<HTMLVideoElement>(video) });
    const capture = createMp4Capture(r.options);
    await capture.start();
    expect(FakeVideoEncoder.instances[0]?.config).toMatchObject({
      width: 1440,
      height: 1080,
      displayWidth: 1920,
      displayHeight: 1080,
    });
    node().port.deliver(packet(ORIGIN_FRAME));
    for (let i = 1; i <= 30; i++) video.show(1000 + i * 40);
    advance(1.3);
    const result = await capture.stop();
    expect(draws).toEqual([]);
    const frames = FakeVideoEncoder.instances[0]?.frames ?? [];
    expect(frames.length).toBe(31);
    expect(
      frames.every(
        (f) =>
          f.frame.source instanceof FakeVideoFrame &&
          f.frame.source.displayWidth === 1920,
      ),
    ).toBe(true);
    expect(result.frames).toBe(31);
  });

  it("l'image : lue à chaque image d'affichage, ramenée au contexte ; une image déjà prise n'est pas reprise ; image clé chaque seconde, chaque image tient jusqu'à la suivante, dts jamais en arrière", async () => {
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
    // La même image, revue à l'image d'affichage suivante : écartée.
    video.show(1000 + 30 * 40 + 17, video.mediaTime);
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
      expect((s[i - 1]?.dts ?? 0) + (s[i - 1]?.durationTicks ?? 0)).toBe(
        s[i]?.dts,
      );
    // La dernière image tient jusqu'à l'arrêt (1,3 s).
    const last = s.at(-1);
    expect(
      ((last?.dts ?? 0) + (last?.durationTicks ?? 0)) / 90_000,
    ).toBeCloseTo(1.3, 3);
    expect(s.filter((x) => x.key).map((x) => (x.dts ?? 0) / 90_000)).toEqual([
      0, 1,
    ]);
    expect(auditIso(f.bytes)).toEqual([]);
  });

  it.each([
    ["Firefox 162 : des secondes entières", Math.trunc],
    ["Safari 27.2 : toujours 0", () => 0],
  ])(
    "%s en `timestamp` d'une image de `<video>` (mesuré) : chaque image est prise, à l'instant que dit le rappel",
    async (_, stamp) => {
      const video = fakeVideo();
      video.stamp = stamp;
      const r = rig({ video: as<HTMLVideoElement>(video) });
      const capture = createMp4Capture(r.options);
      await capture.start();
      node().port.deliver(packet(ORIGIN_FRAME));
      for (let i = 1; i <= 30; i++) video.show(1000 + i * 40);
      advance(1.3);
      await capture.stop();
      expect(
        (FakeVideoEncoder.instances[0]?.frames ?? []).map(
          (f) => f.frame.timestamp,
        ),
      ).toEqual(Array.from({ length: 31 }, (_v, i) => i * 40_000));
    },
  );

  it("l'écart entre deux images est celui de leurs instants de média (40 ms), non la cadence de l'affichage (33/50 ms à 60 Hz) ; l'ancrage suit l'horloge observée par petites touches, et repart d'elle sur un saut (changement de chaîne, rattrapage du direct)", async () => {
    const video = fakeVideo();
    const r = rig({ video: as<HTMLVideoElement>(video) });
    const capture = createMp4Capture(r.options);
    await capture.start();
    node().port.deliver(packet(ORIGIN_FRAME, 48_000 * 4));
    // 25 i/s vues à 60 Hz : chaque image observée à l'image d'affichage
    // (16,67 ms) qui suit son instant, et l'horloge observée prend 1 ms par
    // seconde d'avance (une dérive de l'élément sur le graphe).
    const vsync = 1000 / 60;
    for (let i = 1; i <= 50; i++) {
      const at = 1000 + Math.ceil((i * 40 * 1.001) / vsync) * vsync;
      video.show(at, i * 0.04);
    }
    // Saut de l'instant de média (rattrapage du direct : +3 s) : l'image
    // repart de l'horloge observée.
    video.show(1000 + 51 * 40, 3 + 51 * 0.04);
    advance(2.1);
    await capture.stop();
    const ts = (FakeVideoEncoder.instances[0]?.frames ?? []).map(
      (f) => f.frame.timestamp,
    );
    const steps = ts
      .slice(2, 51)
      .map((t, i) => t - (ts[i + 1] ?? 0))
      .map((d) => Math.round(d / 100) / 10);
    // 40 ms ± 1 ms (au dixième de ms).
    expect(Math.min(...steps)).toBeGreaterThanOrEqual(39);
    expect(Math.max(...steps)).toBeLessThanOrEqual(41);
    // L'ancrage suit l'horloge observée : celle-ci voit chaque image 0 à
    // 16,7 ms après son instant (8,3 en moyenne), plus 2 ms de dérive à 2 s ;
    // la 50e image (2 000 ms de média) en prend l'essentiel.
    expect((ts[50] ?? 0) / 1000).toBeGreaterThan(2004);
    expect((ts[50] ?? 0) / 1000).toBeLessThan(2011);
    // Après le saut : l'instant observé, pas l'instant de média.
    expect(ts[51]).toBe(2_040_000);
  });

  it("l'encodeur qui démarre (aucune sortie encore) ne fait sauter aucune image ; ensuite, au-delà de 12 images en attente (0,5 s : les hoquets d'un encodeur matériel), l'image est sautée", async () => {
    FakeVideoEncoder.hold = true;
    const video = fakeVideo();
    const r = rig({ video: as<HTMLVideoElement>(video) });
    const capture = createMp4Capture(r.options);
    await capture.start();
    node().port.deliver(packet(ORIGIN_FRAME));
    for (let i = 1; i <= 8; i++) video.show(1000 + i * 40);
    const encoder = FakeVideoEncoder.instances[0];
    expect(encoder?.encodeQueueSize).toBe(9);
    encoder?.release();
    // 18 images retenues : les 13 premières en file (au-delà de 12, pas avant),
    // les 5 suivantes sautées.
    for (let i = 9; i <= 26; i++) video.show(1000 + i * 40);
    FakeVideoEncoder.hold = false;
    encoder?.release();
    advance(0.6);
    const result = await capture.stop();
    expect(result.droppedFrames).toBe(5);
    expect(result.droppedBy.encoder).toBe(5);
    expect(result.frames).toBe(22);
  });

  describe("l'encodeur vidéo bloqué (garde-fou)", () => {
    /** Une prise qui tourne, l'encodeur ayant rendu sa première seconde. */
    const running = async () => {
      const video = fakeVideo();
      const r = rig({ video: as<HTMLVideoElement>(video) });
      const capture = createMp4Capture(r.options);
      const restarts: number[] = [];
      capture.on("restart", (n) => restarts.push(n));
      await capture.start();
      node().port.deliver(packet(ORIGIN_FRAME));
      /** `n` images à 25 i/s, le temps passant. */
      const play = (n: number, each?: (i: number) => void): void => {
        for (let i = 0; i < n; i++) {
          advance(0.04);
          video.show(clock.now);
          each?.(i);
        }
      };
      play(25);
      return { r, capture, restarts, play };
    };
    const encoder = (i: number): FakeVideoEncoder => {
      const e = FakeVideoEncoder.instances[i];
      if (e === undefined) throw new Error(`pas d'encodeur ${i}`);
      return e;
    };

    it("lent mais vivant (une sortie toutes les 0,8 s, file pleine) : jamais relancé ; muet 10 s, file pleine : relancé — fermé, recréé à la même configuration, repart sur une image clé, la description écrite reste celle de départ ; une relance au plus par 10 s", async () => {
      const { r, capture, restarts, play } = await running();
      FakeVideoEncoder.hold = true;
      play(500, (i) => {
        if (i % 20 === 19) encoder(0).release();
      });
      expect(FakeVideoEncoder.instances).toHaveLength(1);
      expect(restarts).toEqual([]);
      // Muet : 25 s sans rien rendre, l'encodeur neuf aussi.
      encoder(0).release();
      play(625);
      expect(restarts).toEqual([1, 2]);
      expect(FakeVideoEncoder.instances).toHaveLength(3);
      expect(encoder(0).state).toBe("closed");
      expect(encoder(1).state).toBe("closed");
      expect(encoder(2).config).toEqual(encoder(0).config);
      // Il rend de nouveau : sa première image est une image clé.
      FakeVideoEncoder.hold = false;
      encoder(2).release();
      play(25);
      expect(encoder(2).frames[0]?.keyFrame).toBe(true);
      advance(0.1);
      const result = await capture.stop();
      expect(result.restarts).toBe(2);
      const f = await reread(r.sink);
      const video = f.info.tracks.find((t) => t.kind === "video");
      expect(video?.kind === "video" ? video.config.description : null).toEqual(
        AVCC,
      );
      // L'image tenue a duré jusqu'à la suivante : aucun trou dans la piste,
      // et chaque image a une durée (aucune au même instant qu'une autre).
      const v = f.of("video");
      expect(v.filter((x) => (x.durationTicks ?? 0) <= 0)).toEqual([]);
      for (let i = 1; i < v.length; i++)
        expect(v[i]?.dts).toBe(
          (v[i - 1]?.dts ?? 0) + (v[i - 1]?.durationTicks ?? 0),
        );
    });

    it("relancé, l'encodeur rend une autre description : la prise s'arrête (`encoder`) plutôt que d'écrire des images que la piste ne décrit pas", async () => {
      const { capture, play } = await running();
      FakeVideoEncoder.hold = true;
      FakeVideoEncoder.description = new Uint8Array([1, 0x42, 0, 0x1e]);
      encoder(0).release();
      play(260);
      expect(FakeVideoEncoder.instances).toHaveLength(2);
      FakeVideoEncoder.hold = false;
      encoder(1).release();
      expect(capture.state).toBe("error");
      await expect(capture.stop()).rejects.toMatchObject({ reason: "encoder" });
    });

    it("une erreur de l'encodeur : relancé, la prise continue ; une nouvelle erreur moins de 10 s après la relance : la prise s'arrête (`encoder`)", async () => {
      const { capture, restarts, play } = await running();
      encoder(0).fail();
      expect(restarts).toEqual([1]);
      expect(capture.state).toBe("recording");
      play(25);
      expect(encoder(1).frames[0]?.keyFrame).toBe(true);
      encoder(1).fail();
      expect(capture.state).toBe("error");
      await expect(capture.stop()).rejects.toMatchObject({ reason: "encoder" });
    });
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
    // Rechargé à 320 × 240, une autre chaîne : un autre instant de média.
    video.empty = false;
    video.videoWidth = 320;
    video.videoHeight = 240;
    video.show(3000, 5000);
    expect(draws).toEqual([[80, 0, 480, 360]]);
    advance(2.5);
    await capture.stop();
    const s = (await reread(r.sink)).of("video");
    expect(s.map((x) => [x.dts, x.durationTicks])).toEqual([
      [0, 180_000],
      [180_000, 45_000],
    ]);
  });

  it("la source branchée se TAIT (fenêtre cachée, flux qui cale) : sa dernière image est répétée toutes les 0,5 s au battement du son — la piste vidéo ne s'interrompt jamais ; l'image revenue, elle repart", async () => {
    const video = fakeVideo();
    const r = rig({ video: as<HTMLVideoElement>(video) });
    const capture = createMp4Capture(r.options);
    await capture.start();
    // Des images 0,4 s, puis plus rien pendant 3 s ; le son, lui, bat.
    for (let i = 1; i <= 10; i++) video.show(1000 + i * 40);
    let frame = ORIGIN_FRAME;
    for (let i = 0; i < 34; i++) {
      advance(0.1);
      node().port.deliver(packet(frame, 4800));
      frame += 4800;
      // La copie de l'image (`copyTo`) se rend entre deux paquets.
      await Promise.resolve();
    }
    expect(capture.repeatedFrames).toBeGreaterThanOrEqual(5);
    // L'image revient.
    const back = clock.now;
    for (let i = 1; i <= 5; i++) video.show(back + i * 40, 10 + i * 0.04);
    advance(0.3);
    const result = await capture.stop();
    expect(result.repeatedFrames).toBe(capture.repeatedFrames);
    const f = await reread(r.sink);
    const s = f.of("video");
    // Aucun trou, et aucune image tenue plus de 0,5 s (+ un battement).
    for (let i = 1; i < s.length; i++)
      expect((s[i - 1]?.dts ?? 0) + (s[i - 1]?.durationTicks ?? 0)).toBe(
        s[i]?.dts,
      );
    expect(
      Math.max(...s.map((x) => x.durationTicks)) / 90_000,
    ).toBeLessThanOrEqual(0.6);
    // Les répétitions sont des images de la piste comme les autres, et la source revenue est reprise.
    expect(result.frames).toBe(11 + result.repeatedFrames + 5);
  });

  it("`setVideo(null)` : la dernière image tient — jusqu'à la suivante, sans trou (`setVideo(v)`), ou jusqu'à l'arrêt : la piste vidéo ne finit jamais avant le son ; débranchée, elle est répétée au battement du son", async () => {
    const video = fakeVideo();
    const r = rig({ video: as<HTMLVideoElement>(video) });
    const capture = createMp4Capture(r.options);
    await capture.start();
    node().port.deliver(packet(ORIGIN_FRAME, 48_000 * 2));
    advance(0.5);
    capture.setVideo(null);
    expect(painters.size).toBe(0);
    expect(video.callbacks.size).toBe(0);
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
    expect(f.of("video").map((x) => [x.dts, x.durationTicks])).toEqual([
      [0, 135_000],
      [135_000, 90_000],
    ]);
    expect(result.repeatedFrames).toBe(0);
    const a = f.of("audio");
    expect((a.at(-1)?.dts ?? 0) + (a.at(-1)?.durationTicks ?? 0)).toBe(96_000);
  });

  it("débranchée pendant que le son bat (tranche TV tombée) : l'image est répétée jusqu'à l'arrêt", async () => {
    const v2 = fakeVideo();
    const r2 = rig({ video: as<HTMLVideoElement>(v2) });
    const c2 = createMp4Capture(r2.options);
    await c2.start();
    c2.setVideo(null);
    let frame = ORIGIN_FRAME;
    for (let i = 0; i < 20; i++) {
      advance(0.1);
      node().port.deliver(packet(frame, 4800));
      frame += 4800;
      // La copie de l'image (`copyTo`) se rend entre deux paquets.
      await Promise.resolve();
    }
    const res2 = await c2.stop();
    expect(res2.repeatedFrames).toBeGreaterThanOrEqual(3);
    const s2 = (await reread(r2.sink)).of("video");
    const end2 = (s2.at(-1)?.dts ?? 0) + (s2.at(-1)?.durationTicks ?? 0);
    expect(end2 / 90_000).toBeCloseTo(res2.seconds, 2);
  });

  it("une image arrêtée longtemps : chaque reprise est une image neuve tirée d'UNE copie en mémoire de la dernière (`copyTo`, même format, mêmes couleurs) — jamais la même `VideoFrame`, ni sa copie (`clone`), enveloppée à une autre date (WebKit #335907, l'encodage de Safari tombe)", async () => {
    const listeners: ((frame: VideoFrame, at: number) => void)[] = [];
    const feed: IFrameFeed = {
      width: 1920,
      height: 1080,
      subscribe(listener) {
        listeners.push(listener);
        return () => {
          listeners.length = 0;
        };
      },
    };
    const r = rig({ video: feed });
    const capture = createMp4Capture(r.options);
    await capture.start();
    let frame = ORIGIN_FRAME;
    node().port.deliver(packet(frame, 4800));
    frame += 4800;
    const image = new FakeVideoFrame(
      { width: 1920, height: 1080 },
      { timestamp: 40_000 },
    );
    for (const l of listeners) l(as<VideoFrame>(image), 1040);
    // Deux secondes de son, aucune image.
    for (let i = 0; i < 20; i++) {
      advance(0.1);
      node().port.deliver(packet(frame, 4800));
      frame += 4800;
      // La copie de l'image (`copyTo`) se rend entre deux paquets.
      await Promise.resolve();
    }
    const result = await capture.stop();
    expect(result.repeatedFrames).toBeGreaterThanOrEqual(3);
    const encoded = FakeVideoEncoder.instances[0]?.frames ?? [];
    const repeats = encoded.slice(1).map((e) => e.frame.source);
    expect(repeats.length).toBeGreaterThanOrEqual(3);
    // Une seule copie en mémoire, au format de l'image ; jamais une VideoFrame.
    expect(new Set(repeats).size).toBe(1);
    expect(repeats[0]).toBeInstanceOf(Uint8Array);
    expect(encoded.slice(1).every((e) => e.frame.timestamp > 40_000)).toBe(
      true,
    );
  });

  it("une source non « origin-clean » : `CaptureError` `origin`, au départ (la prise ne part pas) comme à `setVideo` (la prise continue, l'image d'avant tient)", async () => {
    const tainted: IFakeCanvas = { width: 320, height: 180, tainted: true };
    const refused = createMp4Capture(
      rig({ video: as<HTMLCanvasElement>(tainted) }).options,
    );
    await expect(refused.start()).rejects.toMatchObject({
      name: "CaptureError",
      reason: "origin",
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
      expect.objectContaining({ name: "CaptureError", reason: "origin" }),
    );
    expect(capture.state).toBe("recording");
    // La source d'avant reste lue.
    video.show(1040);
    advance(0.2);
    const result = await capture.stop();
    expect(result.frames).toBe(2);
  });

  it("un `OffscreenCanvas` : lu comme un `<canvas>`", async () => {
    const r = rig({
      video: as<OffscreenCanvas>(new FakeOffscreenCanvas(256, 144)),
    });
    const capture = createMp4Capture(r.options);
    await capture.start();
    node().port.deliver(packet(ORIGIN_FRAME));
    paint(1040);
    advance(0.1);
    const result = await capture.stop();
    expect(FakeVideoEncoder.instances[0]?.config).toMatchObject({
      width: 256,
      height: 144,
    });
    expect(result.frames).toBe(2);
    expect(draws).toEqual([]);
  });

  it("un flux d'images toutes faites (la sortie du mélangeur) : chaque image prise telle quelle, datée par lui, à sa taille ; aucune lecture d'affichage ; désabonné à l'arrêt", async () => {
    const listeners: ((frame: VideoFrame, at: number) => void)[] = [];
    let unsubscribed = 0;
    const feed: IFrameFeed = {
      width: 1920,
      height: 1080,
      subscribe(listener) {
        listeners.push(listener);
        return () => {
          unsubscribed++;
          listeners.length = 0;
        };
      },
    };
    const r = rig({ video: feed });
    const capture = createMp4Capture(r.options);
    await capture.start();
    node().port.deliver(packet(ORIGIN_FRAME));
    expect(capture.videoFrames).toBe("feed");
    const give = (at: number): FakeVideoFrame => {
      const frame = new FakeVideoFrame(
        { width: 1920, height: 1080 },
        { timestamp: Math.round(at * 1000) },
      );
      for (const l of listeners) l(as<VideoFrame>(frame), at);
      return frame;
    };
    const frames = [give(1040), give(1080), give(1120)];
    // Aucune lecture d'affichage : le flux donne ses images.
    expect(painters.size).toBe(0);
    advance(0.2);
    const result = await capture.stop();
    expect(FakeVideoEncoder.instances[0]?.config).toMatchObject({
      width: 1920,
      height: 1080,
    });
    expect(result.frames).toBe(3);
    expect(frames.every((f) => f.closed)).toBe(true);
    expect(unsubscribed).toBe(1);
    expect(draws).toEqual([]);
  });

  it("le son retardé par les inserts : l'image est datée d'autant plus tard, à chaque image", async () => {
    let give = (_frame: VideoFrame, _at: number): void => undefined;
    let late = 0;
    const r = rig({
      video: {
        width: 1920,
        height: 1080,
        subscribe(listener) {
          give = listener;
          return () => undefined;
        },
      },
      soundDelayS: () => late,
    });
    const capture = createMp4Capture(r.options);
    await capture.start();
    node().port.deliver(packet(ORIGIN_FRAME));
    const at = (ms: number): void => {
      give(
        as<VideoFrame>(
          new FakeVideoFrame(
            { width: 1920, height: 1080 },
            { timestamp: ms * 1000 },
          ),
        ),
        ms,
      );
    };
    at(1040);
    late = 0.005;
    at(1080);
    at(1120);
    advance(0.2);
    await capture.stop();
    const stamps = (FakeVideoEncoder.instances[0]?.frames ?? []).map(
      (f) => f.frame.timestamp,
    );
    const first = stamps[0] ?? NaN;
    expect(stamps.slice(1).map((t) => t - first)).toEqual([45_000, 85_000]);
  });

  it("une prise ne perd rien en silence : une image datée avant la précédente, une image que l'encodeur ne rend jamais — chacune comptée dans `droppedFrames`", async () => {
    const listeners: ((frame: VideoFrame, at: number) => void)[] = [];
    const feed: IFrameFeed = {
      width: 1920,
      height: 1080,
      subscribe(listener) {
        listeners.push(listener);
        return () => {
          listeners.length = 0;
        };
      },
    };
    const r = rig({ video: feed });
    const capture = createMp4Capture(r.options);
    await capture.start();
    node().port.deliver(packet(ORIGIN_FRAME));
    const give = (at: number): FakeVideoFrame => {
      const frame = new FakeVideoFrame(
        { width: 1920, height: 1080 },
        { timestamp: Math.round(at * 1000) },
      );
      for (const l of listeners) l(as<VideoFrame>(frame), at);
      return frame;
    };
    const late = [give(1040), give(1080), give(1060)];
    expect(late[2]?.closed).toBe(true);
    // L'encodeur avale la suivante : donnée, jamais rendue.
    const encoder = FakeVideoEncoder.instances[0];
    if (encoder === undefined) throw new Error("pas d'encodeur");
    const encode = encoder.encode.bind(encoder);
    encoder.encode = (frame) => {
      frame.close();
    };
    give(1120);
    encoder.encode = encode;
    give(1160);
    advance(0.2);
    const result = await capture.stop();
    expect(result.frames).toBe(3);
    expect(result.droppedFrames).toBe(2);
    expect(result.droppedBy).toEqual({
      encoder: 0,
      late: 1,
      lost: 1,
      transport: 0,
    });
  });

  it("un `<canvas>` : une image par image d'affichage, à sa taille", async () => {
    const r = rig({
      video: as<HTMLCanvasElement>({ width: 320, height: 180 }),
    });
    const capture = createMp4Capture(r.options);
    await capture.start();
    node().port.deliver(packet(ORIGIN_FRAME));
    paint(1040);
    paint(1080);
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
  it("la piste texte avance avec les autres : aucun `traf` texte dont le `tfdt` est plus de 4 s derrière celui de l'image du même `moof` (VLC 3.0 se fige sinon) ; une phrase close à `maxS` sans attendre la suivante, le vide écrit au fil de la prise", async () => {
    const video = fakeVideo();
    const r = rig({
      video: as<HTMLVideoElement>(video),
      text: { language: "fra" },
    });
    const capture = createMp4Capture(r.options);
    await capture.start();
    // 14 s d'image (25 i/s) et de son (paquets de 0,2 s) ; une phrase à 1 s,
    // une autre à 9 s, rien d'autre.
    for (let i = 1; i <= 350; i++) {
      advance(0.04);
      video.show(clock.now);
      if (i % 5 === 0)
        node().port.deliver(packet(ORIGIN_FRAME + (i - 5) * 1920, 9600));
      if (i === 25) capture.addCue("Une");
      if (i === 225) capture.addCue("Deux");
    }
    await capture.stop();
    const { bytes, of } = await reread(r.sink);
    // Chaque `moof` : le `tfdt` de chaque `traf`, par piste (ISO/IEC
    // 14496-12 §8.8.4 `moof`, §8.8.7 `tfhd`, §8.8.12 `tfdt`).
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const type = (at: number): string =>
      String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    const children = (from: number, to: number): number[] => {
      const out: number[] = [];
      for (let at = from; at + 8 <= to; at += view.getUint32(at)) out.push(at);
      return out;
    };
    const moofs: Map<number, number>[] = [];
    for (const moof of children(0, bytes.length)) {
      if (type(moof) !== "moof") continue;
      const tfdt = new Map<number, number>();
      for (const traf of children(moof + 8, moof + view.getUint32(moof))) {
        if (type(traf) !== "traf") continue;
        let id = 0;
        let base = 0;
        for (const box of children(traf + 8, traf + view.getUint32(traf))) {
          if (type(box) === "tfhd") id = view.getUint32(box + 12);
          if (type(box) === "tfdt")
            base =
              view.getUint8(box + 8) === 1
                ? Number(view.getBigUint64(box + 12))
                : view.getUint32(box + 12);
        }
        tfdt.set(id, base);
      }
      moofs.push(tfdt);
    }
    // Pistes : 1 son, 2 image (90 kHz), 3 texte (1 kHz).
    const lags = moofs
      .filter((m) => m.has(2) && m.has(3))
      .map((m) => (m.get(2) ?? 0) / 90_000 - (m.get(3) ?? 0) / 1000);
    expect(moofs.length).toBeGreaterThan(10);
    expect(lags.length).toBeGreaterThan(5);
    expect(Math.max(...lags)).toBeLessThanOrEqual(4);
    // Les phrases : « Une » de 1 à 5 s (close à `maxS`), « Deux » de 9 à 13 s,
    // le vide entre, sans trou.
    const text = of("text");
    for (let i = 1; i < text.length; i++)
      expect((text[i - 1]?.dts ?? 0) + (text[i - 1]?.durationTicks ?? 0)).toBe(
        text[i]?.dts,
      );
    const said = text.filter((x) => (x.data.length ?? 0) > 2);
    expect(said.map((x) => [x.dts, x.durationTicks])).toEqual([
      [1000, 4000],
      [9000, 4000],
    ]);
  });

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
    expect(samples.map((s) => [s.dts, s.durationTicks])).toEqual([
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

  it.each([
    { shown: undefined, flags: 2 },
    { shown: false, flags: 2 },
    { shown: true, flags: 3 },
  ])(
    "`text.default` $shown : `tkhd` des sous-titres à $flags (`track_enabled` = 1, ISO/IEC 14496-12 §8.3.2)",
    async ({ shown, flags }) => {
      const r = rig({
        text: {
          language: "fra",
          ...(shown === undefined ? {} : { default: shown }),
        },
      });
      const capture = createMp4Capture(r.options);
      await capture.start();
      node().port.deliver(packet(ORIGIN_FRAME));
      capture.addCue("Un", { at: 0 });
      advance(0.1);
      await capture.stop();
      const { bytes } = await reread(r.sink);
      // Les drapeaux (3 octets après la version) de chaque `tkhd` : son, texte.
      const all: number[] = [];
      for (let i = 0; i + 8 < bytes.length; i++)
        if (String.fromCharCode(...bytes.subarray(i, i + 4)) === "tkhd")
          all.push(((bytes[i + 6] ?? 0) << 8) | (bytes[i + 7] ?? 0));
      expect(all).toEqual([3, flags]);
    },
  );

  it("chevauchement impossible : une phrase datée avant la précédente est refusée (`state`) ; trop longue pour un `tx3g` : `FormatError` `limit` ; sans piste texte : `state`", async () => {
    const r = rig({ text: { language: "fra", role: "caption" } });
    const capture = createMp4Capture(r.options);
    await capture.start();
    capture.addCue("Deux", { at: 2 });
    expect(() => capture.addCue("Un", { at: 1 })).toThrow(
      expect.objectContaining({ name: "CaptureError", reason: "state" }),
    );
    expect(() => capture.addCue("é".repeat(1025), { at: 2.5 })).toThrow(
      expect.objectContaining({ name: "FormatError", reason: "limit" }),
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
    expect(f.of("text").map((s) => [s.dts, s.durationTicks])).toEqual([
      [0, 2000],
      [2000, 1000],
      [3000, 1000],
    ]);
    const bare = createMp4Capture(rig().options);
    await bare.start();
    expect(() => bare.addCue("x")).toThrow(
      expect.objectContaining({ reason: "state" }),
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
      reason: "unsupported",
    },
    {
      name: "aucun H.264",
      breakIt: (): void => void (accepts.video = false),
      video: true,
      reason: "unsupported",
    },
    {
      name: "sans WebCodecs",
      breakIt: (): void => void vi.stubGlobal("AudioEncoder", undefined),
      video: false,
      reason: "unsupported",
    },
    {
      name: "une `<video>` sans image",
      breakIt: (): void => undefined,
      video: true,
      empty: true,
      reason: "video",
    },
  ])("$name : `CaptureError` `$reason`", async (setup) => {
    const { breakIt, reason } = setup;
    breakIt();
    const video = fakeVideo();
    if ("empty" in setup) video.readyState = 1;
    const r = rig(setup.video ? { video: as<HTMLVideoElement>(video) } : {});
    const capture = createMp4Capture(r.options);
    await expect(capture.start()).rejects.toMatchObject({
      name: "CaptureError",
      reason,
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
    await expect(capture.stop()).rejects.toMatchObject({ reason: "encoder" });
    expect(closed).toHaveBeenCalled();
    expect(r.source.to).toEqual([]);
  });

  it("rien reçu (contexte suspendu) : `empty` ; et chaque appel hors de son moment : `state`", async () => {
    const r = rig();
    r.ctx.state = "suspended";
    const capture = createMp4Capture(r.options);
    expect(() => capture.setVideo(null)).toThrow(CaptureError);
    await expect(capture.stop()).rejects.toMatchObject({ reason: "state" });
    await capture.start();
    await expect(capture.start()).rejects.toMatchObject({ reason: "state" });
    // Une prise partie sans image n'en prend pas en route.
    expect(() => capture.setVideo(as<HTMLVideoElement>(fakeVideo()))).toThrow(
      expect.objectContaining({ reason: "state" }),
    );
    // Contexte suspendu : `stop()` n'attend pas un processeur qui ne tourne pas.
    node().port.answers = false;
    await expect(capture.stop()).rejects.toMatchObject({ reason: "empty" });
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
    await expect(capture.stop()).rejects.toMatchObject({ reason: "state" });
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
      reason: "limit",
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
      reason: "limit",
    });
    expect(capture.state).toBe("error");
  });

  describe("une cible bloquée, ou lente (#1442)", () => {
    const MEGABYTE = 1_000_000;
    /** Les écritures en cours : le test les fait aboutir, ou pas. */
    const blockable = () => {
      const held: (() => void)[] = [];
      const close = vi.fn(() => Promise.resolve());
      const sink: IByteSink = {
        write: () => new Promise<void>((resolve) => void held.push(resolve)),
        close,
      };
      return { held, close, sink };
    };
    /** `count` paquets de son d'un mégaoctet, à partir du `from`-ième. */
    const feed = (from: number, count: number): void => {
      for (let i = from; i < from + count; i++)
        node().port.deliver(packet(ORIGIN_FRAME + i * 2048));
    };
    const settle = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

    it("elle ne répond jamais : la prise tient jusqu'à 200 Mo en attente, puis s'arrête (`FormatError` `limit`) ; encodeur et processeur rendus", async () => {
      weighs.audio = MEGABYTE;
      const r = rig();
      const { close, sink } = blockable();
      const capture = createMp4Capture({ ...r.options, sink });
      const errors: Error[] = [];
      capture.on("error", (e) => errors.push(e));
      await capture.start();
      feed(0, 195);
      await settle();
      expect(capture.state).toBe("recording");
      feed(195, 10);
      expect(capture.state).toBe("error");
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatchObject({ name: "FormatError", reason: "limit" });
      await expect(capture.stop()).rejects.toBe(errors[0]);
      expect(FakeAudioEncoder.instances.map((e) => e.state)).toEqual([
        "closed",
      ]);
      expect(node().port.posted).toContain("end");
      expect(r.source.to).toEqual([]);
      expect(close).toHaveBeenCalledOnce();
    });

    it("lente mais qui avance : jamais arrêtée, même après bien plus de 200 Mo au total", async () => {
      weighs.audio = MEGABYTE;
      const r = rig();
      const { held, sink } = blockable();
      const capture = createMp4Capture({ ...r.options, sink });
      await capture.start();
      for (let round = 0; round < 5; round++) {
        feed(round * 100, 100);
        // La cible rattrape son retard avant la suite.
        for (await settle(); held.length > 0; await settle())
          for (const resolve of held.splice(0)) resolve();
      }
      expect(capture.state).toBe("recording");
    });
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
