/**
 * Enregistrer en MP4 depuis la console (ADR `0034-media-contrat.md`, D15,
 * « Enregistrer en MP4 depuis la console ») : le son d'un nœud (le master
 * après fader), l'image d'une `<video>`, des phrases tapées pendant la prise,
 * dans UN MP4 fragmenté écrit par `Mp4Muxer`. La lib encode par WebCodecs et
 * multiplexe ; elle ne décide ni du fichier ni de l'interface.
 *
 * UNE horloge, celle du contexte audio :
 * - le son est pris par un `AudioWorklet` qui date chaque paquet par
 *   `currentFrame` (Web Audio API §1.32.3.1) — exact à la trame ;
 * - une image vue à l'instant `expectedDisplayTime` (WICG video-rvfc §2.2,
 *   horloge de `performance`) est ramenée au temps du contexte entendu à ce
 *   même instant par `getOutputTimestamp()` (Web Audio API §1.2.8 :
 *   `contextTime` est la trame que l'appareil de sortie rend à
 *   `performanceTime`) ;
 * - une phrase commence à l'instant entendu quand elle est validée.
 * Ce qui est vu et entendu ensemble est donc écrit ensemble.
 *
 * Chaque piste avance sans reculer : un dts qui reculerait est relevé au
 * précédent ; l'entrelacement des pistes est celui de `Mp4Muxer`.
 */
import { FormatError } from "../../format/core/error";
import type {
  IByteSink,
  INewTrack,
  ISample,
  ITextCue,
} from "../../format/core/types";
import { Mp4Muxer, textSamples } from "../../format/mp4/mux";
import { loadWorklet } from "../engine/worklets/loadWorklet";
import { CAPTURE_PROCESSOR, captureWorkletSource } from "./capture.worklet";

/**
 * Les refus d'une prise — seul le code fait partie du contrat (D11) :
 * - `unsupported` : WebCodecs, `AudioWorklet` ou `requestVideoFrameCallback`
 *   (d'une `<video>` donnée) absents, ou aucun codec accepté (ni AAC ni Opus ; aucun H.264) ;
 * - `video` : la source n'a pas d'image au départ ;
 * - `origin` : la source n'est pas « origin-clean » (une image d'une autre
 *   origine sans CORS) : WebCodecs refuse d'en faire une `VideoFrame`
 *   (`SecurityError`, W3C WebCodecs §9.4.2) — vérifié à `start()` et à
 *   `setVideo` ;
 * - `state` : appel hors de son moment (deux `start`, une phrase hors prise,
 *   une vidéo ajoutée à une prise partie sans image, une phrase datée avant
 *   la précédente) ;
 * - `encoder` : un encodeur a échoué en cours de prise ;
 * - `empty` : rien n'a été reçu (contexte audio suspendu tout du long).
 * Les refus du conteneur et de la cible restent des `FormatError`
 * (`limit` : mémoire pleine, phrase de plus de 2 048 octets).
 */
export type CaptureFault =
  "unsupported" | "video" | "origin" | "state" | "encoder" | "empty";

export class CaptureError extends Error {
  override readonly name = "CaptureError";
  /** Le message n'est pas du contrat (comme `FormatError`) : le code seul ; l'erreur d'origine en `cause`. */
  constructor(
    readonly fault: CaptureFault,
    options?: ErrorOptions,
  ) {
    super(`capture : ${fault}`, options);
  }
}

/**
 * La source d'image : la SORTIE à enregistrer (ADR D16), jamais une source
 * du mélange — webcam, écran, visio entrent par le mélangeur d'images :
 * - une `<video>` (la chaîne, en attendant le mélangeur), lue image par image
 *   (`requestVideoFrameCallback`, WICG video-rvfc) ;
 * - un canvas (`HTMLCanvasElement`, `OffscreenCanvas` : le Master image), lu
 *   à chaque image d'affichage (`requestAnimationFrame`).
 * Ce sont des `CanvasImageSource` dont WebCodecs fait une `VideoFrame`
 * (W3C WebCodecs §9.4.2).
 */
export type CaptureSource =
  HTMLVideoElement | HTMLCanvasElement | OffscreenCanvas;

export type CaptureState =
  "idle" | "starting" | "recording" | "stopping" | "stopped" | "error";

export interface IMp4CaptureOptions {
  /** Où écrire : `fileSystemSink(handle)`, `memorySink()`, ou toute `IByteSink`. */
  readonly sink: IByteSink;
  readonly audio: {
    /** Le nœud pris par dérivation (le master stéréo après fader) : son signal n'est pas touché. */
    readonly node: AudioNode;
    readonly context: AudioContext;
    /** 2 par défaut. */
    readonly channels?: 1 | 2;
    /** bit/s ; 128 000 par défaut. */
    readonly bitrate?: number;
  };
  /** L'image : une source qui en montre une au départ. Absente : le son seul. */
  readonly video?: CaptureSource;
  /** bit/s ; défaut : 0,1 bit par pixel à 30 images/s. */
  readonly videoBitrate?: number;
  /** Une piste de sous-titres (`tx3g`) : sa langue (ISO 639-2/T), son nom, son rôle DASH. */
  readonly text?: {
    readonly language: string;
    readonly label?: string;
    readonly role?: "subtitle" | "caption";
  };
  /** Durée visée d'un fragment, en s ; 1 par défaut. */
  readonly chunkSeconds?: number;
  /** `hdlr` des sous-titres : `sbtl` par défaut (`Mp4Muxer`). */
  readonly textHandler?: "sbtl" | "text";
}

export interface IMp4CaptureResult {
  /** Durée de la prise, en s. */
  readonly seconds: number;
  /** Octets écrits dans la cible. */
  readonly bytes: number;
  /** `mp4a.40.2`, ou `opus` en repli. */
  readonly audioCodec: string;
  /** La chaîne du H.264 écrit ; `null` sans image. */
  readonly videoCodec: string | null;
  /** Images écrites, et images que l'encodeur, trop chargé, n'a pas reçues. */
  readonly frames: number;
  readonly droppedFrames: number;
  /** Phrases écrites. */
  readonly cues: number;
}

export interface IMp4Capture {
  readonly state: CaptureState;
  /** Secondes écoulées depuis `start()` (horloge du contexte). */
  readonly seconds: number;
  /** Octets écrits jusqu'ici dans la cible. */
  readonly bytes: number;
  /** Le codec du son choisi, une fois `start()` tenu. */
  readonly audioCodec: string | null;
  /** Démarre : choisit les codecs, charge le processeur, prend la première image. */
  start(): Promise<void>;
  /**
   * Une phrase, qui commence maintenant (ou à `at`, en s depuis le départ) et
   * dure jusqu'à la suivante, `maxS` (4) au plus. `""` : la phrase en cours
   * s'arrête là.
   */
  addCue(
    text: string,
    options?: { readonly at?: number; readonly maxS?: number },
  ): void;
  /**
   * Change de source d'image, ou n'en prend plus (`null`) : la
   * dernière image tient jusqu'à la suivante — sans trou — ou, s'il n'en
   * vient plus, jusqu'à cet instant. Seulement si la prise est partie avec
   * une image.
   */
  setVideo(video: CaptureSource | null): void;
  /** Arrête, termine le fichier et ferme la cible. */
  stop(): Promise<IMp4CaptureResult>;
  /** `state` : chaque changement d'état ; `error` : l'échec qui arrête la prise. Rend de quoi se désabonner. */
  on<K extends keyof ICaptureEvents>(
    type: K,
    listener: (value: ICaptureEvents[K]) => void,
  ): () => void;
}

/** Les événements d'une prise. */
export interface ICaptureEvents {
  readonly state: CaptureState;
  readonly error: Error;
}

/** Horodatages des images et des phrases : ticks par seconde. */
const VIDEO_SCALE = 90_000;
const TEXT_SCALE = 1000;
/** Images en attente dans l'encodeur au-delà desquelles une image est sautée. */
const MAX_QUEUE = 3;
/** L'amorçage d'un encodeur AAC-LC, en trames [mesuré : Chrome 158, macOS ; NV ailleurs]. */
const AAC_PRIMING = 2112;
/** Le rôle DASH des sous-titres (DASH-IF IOP Part 9 §5.1.1). */
const DASH_ROLE = "urn:mpeg:dash:role:2011";

/**
 * H.264 : High, Main puis Baseline, au niveau 4.0 jusqu'à 1920 × 1088
 * (8 192 macroblocs), 5.1 au-delà [NV : UIT-T H.264, table A-1, non relue
 * ici] ; `avc` : l'`avcC` en `description`, les échantillons préfixés de
 * leur longueur (registre AVC de WebCodecs §5.2), la forme de MP4.
 */
const avcCandidates = (width: number, height: number): string[] => {
  const level = width * height <= 1920 * 1088 ? "28" : "33";
  return ["640", "4d0", "420"].map((p) => `avc1.${p}0${level}`);
};

const supported = async <T>(
  check: (config: T) => Promise<{ supported?: boolean }>,
  configs: readonly T[],
): Promise<T | null> => {
  for (const c of configs) {
    try {
      if ((await check(c)).supported === true) return c;
    } catch {
      // Configuration invalide pour ce navigateur : la suivante.
    }
  }
  return null;
};

/** La `description` d'une configuration, copiée (l'encodeur garde la sienne). */
const bytesOf = (
  s: AllowSharedBufferSource | undefined,
): Uint8Array | undefined =>
  s === undefined
    ? undefined
    : ArrayBuffer.isView(s)
      ? new Uint8Array(s.buffer, s.byteOffset, s.byteLength).slice()
      : new Uint8Array(s).slice();

/** Une `<video>` (et non un canvas) : elle seule a des images datées. */
const isVideo = (el: CaptureSource): el is HTMLVideoElement =>
  "videoWidth" in el;

/**
 * La taille de la source, si elle montre une image : une `<video>` au moins à
 * `HAVE_CURRENT_DATA` (2, HTML §4.8.11.7), un canvas non vide.
 */
const sizeOf = (
  el: CaptureSource,
): { width: number; height: number } | null => {
  const { width, height } = isVideo(el)
    ? { width: el.readyState >= 2 ? el.videoWidth : 0, height: el.videoHeight }
    : el;
  return width > 1 && height > 1 ? { width, height } : null;
};

/**
 * Refuse, codé, une source dont WebCodecs ne fera jamais d'image : non
 * « origin-clean » (`SecurityError`, W3C WebCodecs §9.4.2). Une `<video>`
 * sans image encore (`InvalidStateError`) passe : son image viendra.
 */
const clean = (el: CaptureSource): void => {
  try {
    new VideoFrame(el, { timestamp: 0 }).close();
  } catch (e) {
    if (e instanceof DOMException && e.name === "SecurityError")
      throw new CaptureError("origin", { cause: e });
  }
};

/** Un paquet du processeur de prise. */
const isPacket = (v: unknown): v is { frame: number; data: Float32Array } =>
  typeof v === "object" &&
  v !== null &&
  "frame" in v &&
  typeof v.frame === "number" &&
  "data" in v &&
  v.data instanceof Float32Array;

/**
 * Une prise MP4. Rien ne démarre avant `start()` ; le nœud n'est dérivé
 * qu'entre `start()` et `stop()`.
 */
export function createMp4Capture(options: IMp4CaptureOptions): IMp4Capture {
  const ctx = options.audio.context;
  const channels = options.audio.channels ?? 2;
  const listeners: {
    [K in keyof ICaptureEvents]: Set<(value: ICaptureEvents[K]) => void>;
  } = { state: new Set(), error: new Set() };
  let state: CaptureState = "idle";
  let failure: Error | null = null;
  let bytes = 0;
  /** Origine de la prise, en s de contexte ; ses trames. */
  let origin = 0;
  let originFrame = 0;
  let stopFrame = Infinity;
  let endS: number | null = null;
  let audioCodec: string | null = null;
  let videoCodec: string | null = null;
  let audioEncoder: AudioEncoder | null = null;
  let videoEncoder: VideoEncoder | null = null;
  let node: AudioWorkletNode | null = null;
  let ended: () => void = () => undefined;
  // La cible, comptée.
  const sink: IByteSink = {
    write: async (chunk) => {
      await options.sink.write(chunk);
      bytes += chunk.length;
    },
    close: () => options.sink.close(),
  };
  const rewind = options.sink.writeAt?.bind(options.sink);
  if (rewind !== undefined) sink.writeAt = rewind;
  const muxer = new Mp4Muxer(sink, {
    chunkSeconds: options.chunkSeconds ?? 1,
    textHandler: options.textHandler ?? "sbtl",
  });
  /** Pistes connues une fois les premières sorties des encodeurs reçues. */
  let audioTrack: INewTrack | null = null;
  let videoTrack: INewTrack | null = null;
  let ids: { audio: number; video: number; text: number } | null = null;
  let audioScale = 48_000;
  /** Échantillons reçus avant que l'en-tête puisse s'écrire. */
  const early: {
    kind: "audio" | "video" | "text";
    sample: Omit<ISample, "trackId">;
  }[] = [];
  let chain: Promise<void> = Promise.resolve();
  const last = { audio: -Infinity, video: -Infinity, text: 0 };
  // Image.
  let video: CaptureSource | null = null;
  let raf = 0;
  let size: { width: number; height: number } | null = null;
  let canvas: OffscreenCanvas | null = null;
  let callback = 0;
  let lastFrameUs = -Infinity;
  let lastKeyUs = -Infinity;
  let detachedS: number | null = null;
  let held: Omit<ISample, "trackId" | "duration"> | null = null;
  let frames = 0;
  let dropped = 0;
  // Phrases.
  let cue: { start: number; text: string; maxS: number } | null = null;
  let cues = 0;

  const setState = (next: CaptureState): void => {
    state = next;
    for (const l of listeners.state) l(next);
  };

  /**
   * La trame que le graphe CALCULE à un instant de `performance` (ms), en s
   * de contexte : la sortie (`getOutputTimestamp`, lissée) plus ce qui
   * sépare le calcul de la sortie (`baseLatency` + `outputLatency`, Web
   * Audio §1.2.1). Mesuré au banc : une `<video>` dont le son passe par le
   * graphe montre l'image quand ce son ENTRE dans le graphe, pas quand il
   * sort ; dater l'image par la trame calculée garde dans le fichier
   * l'accord de la source (dater par la trame entendue décalait l'image de
   * `outputLatency` : 240 ms dans Chrome sans écran).
   */
  const graphAt = (perfMs: number): number => {
    const t = ctx.getOutputTimestamp();
    const p = t.performanceTime ?? 0;
    return p > 0
      ? (t.contextTime ?? 0) +
          ctx.baseLatency +
          ctx.outputLatency +
          (perfMs - p) / 1000
      : // Rien de sorti encore : l'instant calculé.
        ctx.currentTime + (perfMs - performance.now()) / 1000;
  };
  const now = (): number => graphAt(performance.now()) - origin;

  const fail = (error: Error): void => {
    if (state === "error" || state === "stopped") return;
    failure = error;
    teardown();
    setState("error");
    for (const l of listeners.error) l(error);
    // La cible fermée : ce qui est écrit reste lisible (fragments entiers).
    // oxlint-disable-next-line promise/no-promise-in-callback -- l'échec vient d'un rappel d'encodeur ; la fermeture n'a personne à qui répondre
    void options.sink.close().catch(() => undefined);
    ended();
  };
  /** L'échec survenu pendant une attente, s'il y en a un. */
  const check = (): void => {
    if (failure !== null) throw failure;
  };

  /** Écrit, dans l'ordre d'arrivée, une fois l'en-tête possible. */
  const put = (
    kind: "audio" | "video" | "text",
    sample: Omit<ISample, "trackId">,
  ): void => {
    if (ids === null) {
      early.push({ kind, sample });
      openMuxer();
      return;
    }
    const trackId = ids[kind];
    chain = chain
      .then(() => muxer.write({ ...sample, trackId }))
      .catch((e: unknown) => {
        fail(e instanceof Error ? e : new CaptureError("encoder"));
      });
  };

  /** L'en-tête s'écrit quand chaque encodeur a dit sa configuration. */
  const openMuxer = (): void => {
    if (ids !== null || audioTrack === null) return;
    if (options.video !== undefined && videoTrack === null) return;
    const audio = muxer.addTrack(audioTrack);
    const vid = videoTrack === null ? 0 : muxer.addTrack(videoTrack);
    const text =
      options.text === undefined
        ? 0
        : muxer.addTrack({
            kind: "text",
            codec: "tx3g",
            timescale: TEXT_SCALE,
            isDefault: false,
            webCodecs: false,
            language: options.text.language,
            ...(options.text.label === undefined
              ? {}
              : { label: options.text.label }),
            role: { scheme: DASH_ROLE, value: options.text.role ?? "subtitle" },
          });
    ids = { audio, video: vid, text };
    chain = chain.then(() => muxer.start());
    const queued = early.splice(0);
    for (const q of queued) put(q.kind, q.sample);
  };

  // ── Son ──
  const onAudioChunk = (
    chunk: EncodedAudioChunk,
    meta?: EncodedAudioChunkMetadata,
  ): void => {
    const config = meta?.decoderConfig;
    if (audioTrack === null && config !== undefined) {
      const description = bytesOf(config.description);
      audioScale = config.codec === "opus" ? 48_000 : config.sampleRate;
      audioTrack = {
        kind: "audio",
        timescale: audioScale,
        isDefault: true,
        webCodecs: true,
        config: {
          codec: config.codec,
          sampleRate: config.sampleRate,
          numberOfChannels: config.numberOfChannels,
          ...(description === undefined ? {} : { description }),
        },
        channelOrder: null,
        // L'amorçage d'un AAC n'est pas dans son flux (registre AAC de
        // WebCodecs §5) : 2 112 trames, mesurées (Chrome 158, macOS : un
        // clic encodé à 0,5 s ressort 2 112 trames plus tard), dites par la
        // liste de montage. Opus le dit dans son `OpusHead` (registre Opus §3).
        delay:
          config.codec === "opus"
            ? null
            : { primingFrames: AAC_PRIMING, paddingFrames: null },
      };
    }
    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);
    const dts = Math.max(
      last.audio,
      Math.round((chunk.timestamp * audioScale) / 1e6),
    );
    last.audio = dts;
    put("audio", {
      dts,
      pts: dts,
      duration: Math.round(((chunk.duration ?? 0) * audioScale) / 1e6),
      key: true,
      data,
    });
  };

  const onPacket = (e: MessageEvent<unknown>): void => {
    if (e.data === "end") {
      ended();
      return;
    }
    if (!isPacket(e.data) || audioEncoder === null || state === "error") return;
    const { frame, data } = e.data;
    const total = data.length / channels;
    // Ce qui précède le départ ou suit l'arrêt n'est pas de la prise.
    const from = Math.max(0, originFrame - frame);
    const to = Math.min(total, stopFrame - frame);
    if (to <= from) return;
    const count = to - from;
    const out = new Float32Array(count * channels);
    for (let c = 0; c < channels; c++)
      out.set(data.subarray(c * total + from, c * total + to), c * count);
    const audio = new AudioData({
      format: "f32-planar",
      sampleRate: ctx.sampleRate,
      numberOfFrames: count,
      numberOfChannels: channels,
      timestamp: Math.round(
        ((frame + from - originFrame) * 1e6) / ctx.sampleRate,
      ),
      data: out,
    });
    audioEncoder.encode(audio);
    audio.close();
  };

  // ── Image ──
  const onVideoChunk = (
    chunk: EncodedVideoChunk,
    meta?: EncodedVideoChunkMetadata,
  ): void => {
    const config = meta?.decoderConfig;
    if (videoTrack === null && config !== undefined) {
      const description = bytesOf(config.description);
      videoCodec = config.codec;
      videoTrack = {
        kind: "video",
        timescale: VIDEO_SCALE,
        isDefault: true,
        webCodecs: true,
        config: {
          codec: config.codec,
          codedWidth: config.codedWidth ?? size?.width ?? 0,
          codedHeight: config.codedHeight ?? size?.height ?? 0,
          ...(description === undefined ? {} : { description }),
        },
        rotation: 0,
        interlaced: "progressive",
      };
      openMuxer();
    }
    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);
    const dts = Math.max(
      last.video,
      Math.round((chunk.timestamp * VIDEO_SCALE) / 1e6),
    );
    last.video = dts;
    release(dts);
    held = { dts, pts: dts, key: chunk.type === "key", data };
  };

  /** L'image tenue part, sa durée allant jusqu'à `until` (ticks) : aucun trou dans la piste. */
  const release = (until: number): void => {
    if (held === null) return;
    put("video", { ...held, duration: Math.max(1, until - (held.dts ?? 0)) });
    held = null;
    frames++;
  };

  /** Une image de la `<video>`, à la taille de départ (mise au cadre sinon). */
  const grab = (el: CaptureSource, timestamp: number): VideoFrame | null => {
    if (size === null) return null;
    let frame: VideoFrame;
    try {
      frame = new VideoFrame(el, { timestamp });
    } catch {
      // Pas d'image (élément vidé pendant un changement de chaîne ; canvas
      // devenu non « origin-clean » : la dernière image tient).
      return null;
    }
    const { width, height } = size;
    if (frame.displayWidth === width && frame.displayHeight === height)
      return frame;
    // Une autre taille : l'`avcC` de la piste est écrit une fois, en tête —
    // l'image est mise au cadre de départ, proportions gardées, bandes noires.
    canvas ??= new OffscreenCanvas(width, height);
    const g = canvas.getContext("2d");
    if (g === null) {
      frame.close();
      return null;
    }
    const scale = Math.min(
      width / frame.displayWidth,
      height / frame.displayHeight,
    );
    const w = frame.displayWidth * scale;
    const h = frame.displayHeight * scale;
    g.fillStyle = "#000";
    g.fillRect(0, 0, width, height);
    g.drawImage(frame, (width - w) / 2, (height - h) / 2, w, h);
    frame.close();
    return new VideoFrame(canvas, { timestamp });
  };

  const encodeFrame = (el: CaptureSource, seconds: number): void => {
    if (videoEncoder === null || state === "error") return;
    const us = Math.round(seconds * 1e6);
    if (us <= lastFrameUs || seconds < 0) return;
    if (videoEncoder.encodeQueueSize > MAX_QUEUE) {
      dropped++;
      return;
    }
    const frame = grab(el, us);
    if (frame === null) return;
    lastFrameUs = us;
    // Une image clé chaque seconde, et après un trou d'une seconde.
    const keyFrame = us - lastKeyUs >= 1e6;
    if (keyFrame) lastKeyUs = us;
    videoEncoder.encode(frame, { keyFrame });
    frame.close();
  };

  /**
   * Une image : d'une `<video>`, datée de son affichage prévu
   * (`expectedDisplayTime`, WICG video-rvfc §2.2) ; d'un canvas, une par
   * image d'affichage, datée du début de celle-ci (`requestAnimationFrame`).
   */
  const onFrame = (time: number, meta?: VideoFrameCallbackMetadata): void => {
    const el = video;
    if (el === null) return;
    if (isVideo(el)) callback = el.requestVideoFrameCallback(onFrame);
    else raf = requestAnimationFrame(onFrame);
    encodeFrame(el, graphAt(meta?.expectedDisplayTime ?? time) - origin);
  };
  /** Un rappel par image ; réarmé quand l'élément recharge (changement de chaîne). */
  const arm = (): void => {
    const el = video;
    if (el === null || !isVideo(el)) return;
    el.cancelVideoFrameCallback(callback);
    callback = el.requestVideoFrameCallback(onFrame);
  };
  const watch = (el: CaptureSource | null): void => {
    if (video !== null && isVideo(video)) {
      video.cancelVideoFrameCallback(callback);
      video.removeEventListener("loadeddata", arm);
      video.removeEventListener("playing", arm);
    } else if (video !== null) cancelAnimationFrame(raf);
    video = el;
    if (el === null) return;
    if (!isVideo(el)) {
      raf = requestAnimationFrame(onFrame);
      return;
    }
    el.addEventListener("loadeddata", arm);
    el.addEventListener("playing", arm);
    arm();
  };

  const teardown = (): void => {
    watch(null);
    if (node !== null) {
      node.port.removeEventListener("message", onPacket);
      try {
        options.audio.node.disconnect(node);
      } catch {
        // Le nœud a déjà quitté le graphe.
      }
      node.port.close();
      node = null;
    }
    for (const encoder of [audioEncoder, videoEncoder])
      if (encoder !== null && encoder.state !== "closed") encoder.close();
  };

  // ── Phrases ──
  /** La phrase en cours s'arrête à `at` (s), 4 s au plus après son début. */
  const closeCue = (at: number): void => {
    if (cue === null) return;
    const end = Math.min(at, cue.start + cue.maxS);
    const c: ITextCue = {
      start: Math.round(cue.start * TEXT_SCALE),
      end: Math.round(end * TEXT_SCALE),
      text: cue.text,
    };
    cue = null;
    if (c.end <= c.start || c.start < last.text) return;
    const from = last.text;
    last.text = c.end;
    cues++;
    for (const s of textSamples(0, [c], from)) {
      const { trackId: _, ...sample } = s;
      put("text", sample);
    }
  };

  const capture: IMp4Capture = {
    get state() {
      return state;
    },
    get seconds() {
      return state === "recording" ? Math.max(0, now()) : (endS ?? 0);
    },
    get bytes() {
      return bytes;
    },
    get audioCodec() {
      return audioCodec;
    },

    async start() {
      if (state !== "idle") throw new CaptureError("state");
      const el = options.video;
      if (
        typeof AudioEncoder === "undefined" ||
        typeof AudioData === "undefined" ||
        typeof AudioWorkletNode === "undefined" ||
        (el !== undefined &&
          (typeof VideoEncoder === "undefined" ||
            typeof VideoFrame === "undefined" ||
            (isVideo(el) && !("requestVideoFrameCallback" in el))))
      )
        throw new CaptureError("unsupported");
      const first = el === undefined ? null : sizeOf(el);
      if (el !== undefined && first === null) throw new CaptureError("video");
      if (el !== undefined) clean(el);
      setState("starting");
      try {
        // AAC-LC d'abord (registre AAC de WebCodecs, `aac` : l'AudioSpecificConfig
        // en `description`), Opus en repli (registre Opus).
        const audio = await supported(
          AudioEncoder.isConfigSupported.bind(AudioEncoder),
          ["mp4a.40.2", "opus"].map((codec) => ({
            codec,
            sampleRate: ctx.sampleRate,
            numberOfChannels: channels,
            bitrate: options.audio.bitrate ?? 128_000,
          })),
        );
        if (audio === null) throw new CaptureError("unsupported");
        let videoConfig: VideoEncoderConfig | null = null;
        if (first !== null) {
          // Dimensions paires : le 4:2:0 n'en code pas d'autres.
          const width = first.width & ~1;
          const height = first.height & ~1;
          size = { width, height };
          videoConfig = await supported(
            VideoEncoder.isConfigSupported.bind(VideoEncoder),
            avcCandidates(width, height).map((codec) => ({
              codec,
              width,
              height,
              bitrate: options.videoBitrate ?? Math.round(width * height * 3),
              latencyMode: "realtime" as const,
              avc: { format: "avc" as const },
            })),
          );
          if (videoConfig === null) throw new CaptureError("unsupported");
        }
        await loadWorklet(ctx, CAPTURE_PROCESSOR, captureWorkletSource);
        const onError = (e: DOMException): void =>
          fail(new CaptureError("encoder", { cause: e }));
        audioEncoder = new AudioEncoder({
          output: onAudioChunk,
          error: onError,
        });
        audioEncoder.configure(audio);
        audioCodec = audio.codec;
        if (videoConfig !== null) {
          videoEncoder = new VideoEncoder({
            output: onVideoChunk,
            error: onError,
          });
          videoEncoder.configure(videoConfig);
        }
        node = new AudioWorkletNode(ctx, CAPTURE_PROCESSOR, {
          numberOfInputs: 1,
          numberOfOutputs: 0,
          channelCount: channels,
          channelCountMode: "explicit",
          channelInterpretation: "speakers",
          processorOptions: { channels, frames: 2048 },
        });
        origin = graphAt(performance.now());
        originFrame = Math.round(origin * ctx.sampleRate);
        node.port.addEventListener("message", onPacket);
        node.port.start();
        options.audio.node.connect(node);
        setState("recording");
        if (el !== undefined) {
          // La première image tout de suite : l'en-tête n'attend pas la suivante.
          encodeFrame(el, 0);
          watch(el);
        }
      } catch (e) {
        teardown();
        setState("error");
        failure = e instanceof Error ? e : new CaptureError("unsupported");
        throw failure;
      }
    },

    addCue(text, cueOptions = {}) {
      if (state !== "recording" || options.text === undefined)
        throw new CaptureError("state");
      const at = cueOptions.at ?? now();
      if (cue !== null ? at < cue.start : at * TEXT_SCALE < last.text)
        throw new CaptureError("state");
      // `textSamples` refuse ce qu'un `tx3g` ne porte pas (`limit`, 2 048 octets).
      textSamples(0, [{ start: 0, end: 1, text }]);
      closeCue(at);
      if (text !== "")
        cue = { start: Math.max(0, at), text, maxS: cueOptions.maxS ?? 4 };
    },

    setVideo(el) {
      if (state !== "recording" || (el !== null && videoEncoder === null))
        throw new CaptureError("state");
      if (el !== null) clean(el);
      detachedS = el === null ? (video === null ? detachedS : now()) : null;
      watch(el);
    },

    async stop() {
      if (state === "error") throw failure ?? new CaptureError("state");
      if (state !== "recording") throw new CaptureError("state");
      setState("stopping");
      const end = now();
      endS = end;
      stopFrame = originFrame + Math.round(end * ctx.sampleRate);
      watch(null);
      // Le processeur rend le paquet entamé, puis se tait.
      const done = new Promise<void>((resolve) => {
        ended = resolve;
        setTimeout(resolve, ctx.state === "running" ? 1000 : 0);
      });
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- un `MessagePort` n'a pas d'origine cible
      node?.port.postMessage("end");
      await done;
      try {
        await audioEncoder?.flush();
        await videoEncoder?.flush();
      } catch (e) {
        fail(e instanceof Error ? e : new CaptureError("encoder"));
      }
      check();
      release(Math.round((detachedS ?? end) * VIDEO_SCALE));
      closeCue(end);
      teardown();
      if (ids === null) {
        await options.sink.close();
        setState("stopped");
        throw new CaptureError("empty");
      }
      await chain;
      check();
      try {
        await muxer.finish();
      } catch (e) {
        fail(e instanceof Error ? e : new FormatError("state", "mp4", 0));
        check();
        throw e;
      }
      setState("stopped");
      return {
        seconds: end,
        bytes,
        audioCodec: audioCodec ?? "",
        videoCodec,
        frames,
        droppedFrames: dropped,
        cues,
      };
    },

    on(type, listener) {
      const set = listeners[type];
      set.add(listener);
      return () => {
        set.delete(listener);
      };
    },
  };
  return capture;
}
