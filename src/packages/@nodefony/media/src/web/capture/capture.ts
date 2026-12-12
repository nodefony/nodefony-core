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
 * - une image vue (rappel d'image d'une `<video>`, image d'affichage d'un
 *   canvas : horloge de `performance`) est ramenée au temps du contexte
 *   calculé à cet instant par `getOutputTimestamp()` (Web Audio API §1.2.8) ;
 *   l'écart entre deux images d'une `<video>` est celui de leurs instants de
 *   média ;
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
  ISegmentSink,
} from "../../format/core/types";
import { Mp4Muxer, textSamples } from "../../format/mp4/mux";
import { loadWorklet } from "../engine/worklets/loadWorklet";
import { CAPTURE_PROCESSOR, captureWorkletSource } from "./capture.worklet";

/**
 * Les refus d'une prise — seul le code fait partie du contrat (D11) :
 * - `unsupported` : WebCodecs ou `AudioWorklet` absents, ou aucun codec accepté (ni AAC ni Opus ; aucun H.264) ;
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
 * - une `<video>` (la chaîne, en attendant le mélangeur), lue à chaque image
 *   qu'elle montre (`requestVideoFrameCallback`) ;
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
  /**
   * Où écrire : un fichier (`IByteSink` : `fileSystemSink(handle)`,
   * `memorySink()`…), ou des SEGMENTS fermés (`ISegmentSink` :
   * `segmentRecorder` de `media/record`, D17) — sans limite de durée, déposés
   * pendant la prise.
   */
  readonly sink: IByteSink | ISegmentSink;
  /** Durée d'un segment, en s, quand `sink` reçoit des segments ; 6 par défaut. */
  readonly segmentSeconds?: number;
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
    /** Affichés par défaut (`tkhd` `track_enabled`) ; `false` par défaut. */
    readonly default?: boolean;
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
  /** Relances de l'encodeur vidéo bloqué ou en erreur. */
  readonly restarts: number;
  /** Images RÉPÉTÉES faute d'image de la source (voir `repeatedFrames` de la prise). */
  readonly repeatedFrames: number;
  /** Phrases écrites. */
  readonly cues: number;
}

export interface IMp4Capture {
  readonly state: CaptureState;
  /**
   * Images répétées depuis le départ : la source ne donne plus d'image
   * (fenêtre cachée ou recouverte, flux qui cale, lecture en pause, source
   * débranchée par `setVideo(null)`),
   * la dernière est reprise toutes les {@link HOLD_S} s, au rythme du son —
   * la piste vidéo ne s'interrompt jamais, la prise reste lisible partout
   * (un lecteur MSE ne joue un passage que si chaque piste y a des données).
   * Il croît : l'image est figée.
   */
  readonly repeatedFrames: number;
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
   * Change de source d'image, ou n'en prend plus (`null`) : la dernière
   * image tient jusqu'à la suivante, sans trou — ou jusqu'à l'arrêt,
   * répétée comme celle d'une source muette (`repeatedFrames`) : une piste
   * vidéo qui s'arrête avant le son figerait la lecture MSE de la prise.
   * Seulement si la prise est partie avec une image.
   */
  setVideo(video: CaptureSource | null): void;
  /** Arrête, termine le fichier et ferme la cible. */
  stop(): Promise<IMp4CaptureResult>;
  /**
   * `state` : chaque changement d'état ; `error` : l'échec qui arrête la
   * prise ; `restart` : chaque relance de l'encodeur vidéo (leur nombre).
   * Rend de quoi se désabonner.
   */
  on<K extends keyof ICaptureEvents>(
    type: K,
    listener: (value: ICaptureEvents[K]) => void,
  ): () => void;
}

/** Les événements d'une prise. */
export interface ICaptureEvents {
  readonly state: CaptureState;
  readonly error: Error;
  readonly restart: number;
}

/** Horodatages des images et des phrases : ticks par seconde. */
const VIDEO_SCALE = 90_000;
const TEXT_SCALE = 1000;
/** Images en attente dans l'encodeur au-delà desquelles une image est sautée. */
const MAX_QUEUE = 3;
/**
 * L'encodeur vidéo qui n'a RIEN rendu depuis `STALL_MS` alors que sa file
 * déborde est relancé, une fois par `STALL_MS` au plus ; un encodeur lent,
 * qui rend encore, ne l'est jamais. De l'intérieur, un encodeur mort et un
 * encodeur affamé se ressemblent (aucune sortie). Mesuré sur des prises au
 * Mac (fil principal libre, rappels d'image à l'heure) : des silences
 * rattrapés seuls de 0,8, 7 et 29 s ; un autre jamais rattrapé en 24 s. Une
 * relance coûte peu (l'image tient, une image clé) mais n'aide pas un
 * encodeur affamé : d'où un seuil long, et borné.
 */
const STALL_MS = 10_000;
/**
 * Sans image de la source depuis `HOLD_S` (s), la dernière est répétée, au
 * rythme des paquets du son : le fil du worklet n'est pas bridé dans une
 * fenêtre cachée, contrairement aux rappels d'image et aux minuteurs.
 */
export const HOLD_S = 0.5;
/** Un saut d'instant de média au-delà duquel l'image repart de l'horloge observée (s). */
const JUMP_S = 0.1;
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
  v instanceof Object &&
  "data" in v &&
  v.data instanceof Float32Array &&
  "frame" in v &&
  typeof v.frame === "number";

/**
 * Une prise MP4. Rien ne démarre avant `start()` ; le nœud n'est dérivé
 * qu'entre `start()` et `stop()`.
 */
export function createMp4Capture(options: IMp4CaptureOptions): IMp4Capture {
  const ctx = options.audio.context;
  const channels = options.audio.channels ?? 2;
  const listeners: {
    [K in keyof ICaptureEvents]: Set<(value: ICaptureEvents[K]) => void>;
  } = { state: new Set(), error: new Set(), restart: new Set() };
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
  // La cible, comptée : un fichier, ou des segments (D17).
  const target = options.sink;
  const settings = {
    chunkSeconds: options.chunkSeconds ?? 1,
    textHandler: options.textHandler ?? "sbtl",
    segmentSeconds: options.segmentSeconds ?? 6,
  } as const;
  let muxer: Mp4Muxer;
  if ("segment" in target)
    muxer = new Mp4Muxer(
      {
        segment: async (s) => {
          await target.segment(s);
          bytes += s.bytes.length;
        },
        close: () => target.close(),
      },
      settings,
    );
  else {
    const sink: IByteSink = {
      write: async (chunk) => {
        await target.write(chunk);
        bytes += chunk.length;
      },
      close: () => target.close(),
    };
    const rewind = target.writeAt?.bind(target);
    if (rewind !== undefined) sink.writeAt = rewind;
    muxer = new Mp4Muxer(sink, settings);
  }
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
  let lastFrameUs = -Infinity;
  /** L'instant de média de la dernière image d'une `<video>`, et son écart au temps de la prise (s). */
  let lastMedia = NaN;
  let offset = NaN;
  /** Le rappel d'image en attente. */
  let callback = 0;
  let lastKeyUs = -Infinity;
  /** L'encodeur vidéo : sa configuration, sa dernière sortie et sa dernière relance (ms), ses relances. */
  let videoConfig: VideoEncoderConfig | null = null;
  /** La description écrite en tête (`avcC`), en texte pour la comparer. */
  let avcc = "";
  let outputMs = 0;
  let restartMs = -Infinity;
  let restarts = 0;
  let held: Omit<ISample, "trackId" | "duration"> | null = null;
  let frames = 0;
  let dropped = 0;
  /** La dernière image donnée à l'encodeur (une copie, `clone` : sans recopie des pixels), et ses répétitions. */
  let lastImage: VideoFrame | null = null;
  let repeated = 0;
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

  /** Un message du processeur, ou 1 s (rien si le contexte ne tourne pas). */
  const settle = (): Promise<void> =>
    new Promise((resolve) => {
      ended = resolve;
      setTimeout(resolve, ctx.state === "running" ? 1000 : 0);
    });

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
    if (kind !== "text")
      advance(
        (sample.dts ?? 0) / (kind === "audio" ? audioScale : VIDEO_SCALE),
      );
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
            // Sa langue et son nom ; le reste est réécrit après (`default` passe sans effet).
            ...options.text,
            kind: "text",
            codec: "tx3g",
            timescale: TEXT_SCALE,
            // `track_enabled` (ISO/IEC 14496-12 §8.3.2) : affichés par défaut.
            isDefault: options.text.default ?? false,
            webCodecs: false,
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
    // `end` : le dernier paquet est rendu ; au départ, le premier paquet dit
    // que le rendu passe par le fil du worklet (voir `start`).
    if (e.data === "end" || state === "starting") {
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
    // Le paquet n'est qu'un battement (non bridé, fenêtre cachée comprise) :
    // l'heure de la répétition est celle de la prise, maintenant.
    if (state === "recording") hold(now());
  };

  // ── Image ──
  const onVideoChunk = (
    chunk: EncodedVideoChunk,
    meta?: EncodedVideoChunkMetadata,
  ): void => {
    const config = meta?.decoderConfig;
    outputMs = performance.now();
    // Un encodeur relancé doit rendre la description écrite en tête (`avcC`,
    // une fois dans le `moov`) : sinon, la prise s'arrête plutôt que
    // d'écrire des images que la piste ne décrit pas.
    if (
      videoTrack !== null &&
      config !== undefined &&
      String(bytesOf(config.description)) !== avcc
    ) {
      fail(new CaptureError("encoder"));
      return;
    }
    if (videoTrack === null && config !== undefined) {
      const description = bytesOf(config.description);
      avcc = String(description);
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

  /**
   * Une image de la source, au temps de la prise `seconds` (s), à la taille de
   * départ (mise au cadre sinon). Une `<video>` donne l'image à sa position
   * de lecture, avec son instant de média en `timestamp` (WebCodecs §9.4.2,
   * « Initialize Frame From Other Frame ») : une image déjà prise n'est pas
   * reprise, et l'écart entre deux images est celui de leurs instants de
   * média — 40 ms à 25 i/s, et non la cadence de l'affichage (33/50 ms à
   * 60 Hz). L'ancrage reste l'horloge du contexte : `offset` (temps de la
   * prise − temps de média) suit l'instant observé par petites touches
   * (1/32 de l'écart par image : moins d'1 ms par image pour une gigue de
   * 17 ms), et repart de lui sur un saut de plus de `JUMP_S` (changement de
   * chaîne, rattrapage du direct, recherche, reprise après pause).
   */
  const encodeFrame = (
    el: CaptureSource,
    seconds: number,
    shown?: number,
  ): void => {
    if (videoEncoder === null || state === "error" || size === null) return;
    let frame: VideoFrame;
    try {
      frame = new VideoFrame(el, isVideo(el) ? {} : { timestamp: 0 });
    } catch {
      // Pas d'image (élément vidé pendant un changement de chaîne ; canvas
      // devenu non « origin-clean » : la dernière image tient).
      return;
    }
    let at = seconds;
    if (isVideo(el)) {
      const media = frame.timestamp / 1e6;
      if (media === lastMedia) {
        frame.close();
        return;
      }
      lastMedia = media;
      // L'écart observé : l'instant `seconds` est celui de l'image `shown`
      // (le rappel d'image dit laquelle ; un rappel en retard trouve déjà la
      // suivante), sinon de l'image prise.
      const seen = seconds - (shown ?? media);
      const gap = seen - offset;
      offset = Math.abs(gap) < JUMP_S ? offset + gap / 32 : seen;
      at = media + offset;
    }
    const timestamp = Math.round(at * 1e6);
    // Déjà prise, ou avant la précédente.
    if (timestamp <= lastFrameUs || at < 0) {
      frame.close();
      return;
    }
    // L'encodeur qui démarre (aucune sortie encore) n'en saute aucune ;
    // bloqué (rien rendu depuis `STALL_MS`), il est relancé.
    if (videoEncoder.encodeQueueSize > MAX_QUEUE && videoTrack !== null) {
      dropped++;
      frame.close();
      if (performance.now() - outputMs > STALL_MS) restart();
      return;
    }
    lastFrameUs = timestamp;
    const { width, height } = size;
    let image: CanvasImageSource = frame;
    if (frame.displayWidth !== width || frame.displayHeight !== height) {
      // Une autre taille : l'`avcC` de la piste est écrit une fois, en tête —
      // l'image est mise au cadre de départ, proportions gardées, bandes noires.
      canvas ??= new OffscreenCanvas(width, height);
      const g = canvas.getContext("2d");
      if (g !== null) {
        const scale = Math.min(
          width / frame.displayWidth,
          height / frame.displayHeight,
        );
        const w = frame.displayWidth * scale;
        const h = frame.displayHeight * scale;
        g.fillStyle = "#000";
        g.fillRect(0, 0, width, height);
        g.drawImage(frame, (width - w) / 2, (height - h) / 2, w, h);
        image = canvas;
      }
    }
    const out = new VideoFrame(image, { timestamp });
    frame.close();
    lastImage?.close();
    lastImage = out.clone();
    send(out, timestamp);
  };

  /** À l'encodeur : une image clé chaque seconde, et après un trou d'une seconde. */
  const send = (out: VideoFrame, timestamp: number): void => {
    const keyFrame = timestamp - lastKeyUs >= 1e6;
    if (keyFrame) lastKeyUs = timestamp;
    videoEncoder?.encode(out, { keyFrame });
    out.close();
  };

  /**
   * Aucune image (source muette ou débranchée) depuis {@link HOLD_S} (`seconds` : le temps
   * de la prise, maintenant) : la dernière image est reprise. Encodeur saturé : rien
   * (la relance a sa propre règle).
   */
  const hold = (seconds: number): void => {
    if (lastImage === null || videoEncoder === null) return;
    const timestamp = Math.round(seconds * 1e6);
    if (
      timestamp - lastFrameUs < HOLD_S * 1e6 ||
      videoEncoder.encodeQueueSize > MAX_QUEUE
    )
      return;
    lastFrameUs = timestamp;
    repeated++;
    send(new VideoFrame(lastImage, { timestamp }), timestamp);
  };

  /**
   * Une `<video>` est prise à chaque image qu'elle montre
   * (`requestVideoFrameCallback`, WICG video-rvfc §2.2 : `expectedDisplayTime`,
   * et `mediaTime`, l'image annoncée) ; un canvas, à chaque image d'affichage
   * (`requestAnimationFrame`), daté du début de celle-ci.
   */
  const ask = (el: CaptureSource): void => {
    if (isVideo(el)) callback = el.requestVideoFrameCallback(onFrame);
    else raf = requestAnimationFrame(onFrame);
  };
  const onFrame = (at: number, meta?: VideoFrameCallbackMetadata): void => {
    const el = video;
    if (el === null) return;
    ask(el);
    encodeFrame(
      el,
      graphAt(meta?.expectedDisplayTime ?? at) - origin,
      meta?.mediaTime,
    );
  };
  const watch = (el: CaptureSource | null): void => {
    if (video !== null && isVideo(video))
      video.cancelVideoFrameCallback(callback);
    cancelAnimationFrame(raf);
    video = el;
    if (el !== null) ask(el);
  };

  /** Un encodeur vidéo neuf, à la configuration de départ. */
  const openVideo = (config: VideoEncoderConfig): void => {
    videoEncoder = new VideoEncoder({
      output: onVideoChunk,
      error: onVideoError,
    });
    videoEncoder.configure(config);
  };
  /**
   * Relance l'encodeur vidéo : l'ancien est fermé (ses images en attente
   * sont comptées sautées), le neuf repart sur une image clé ; l'image tenue
   * dure jusqu'à la suivante, sans trou dans la piste.
   */
  const restart = (): void => {
    if (videoEncoder === null || videoConfig === null) return;
    dropped += videoEncoder.encodeQueueSize;
    if (videoEncoder.state !== "closed") videoEncoder.close();
    restartMs = outputMs = performance.now();
    lastKeyUs = -Infinity;
    openVideo(videoConfig);
    restarts++;
    for (const l of listeners.restart) l(restarts);
  };
  /**
   * Une erreur de l'encodeur vidéo : relancé ; une nouvelle erreur moins de
   * `STALL_MS` après cette relance arrête la prise (`encoder`).
   */
  const onVideoError = (e: DOMException): void => {
    if (performance.now() - restartMs > STALL_MS) restart();
    else fail(new CaptureError("encoder", { cause: e }));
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
    lastImage?.close();
    lastImage = null;
  };

  // ── Phrases ──
  /**
   * Écrit la piste texte de là où elle en est jusqu'à `at` (s) : `text`, ou
   * le vide (un `tx3g` de longueur 0, 3GPP TS 26.245 §5.17).
   */
  const writeText = (at: number, text = ""): void => {
    const end = Math.round(at * TEXT_SCALE);
    if (end <= last.text) return;
    if (text !== "") cues++;
    for (const { trackId: _, ...sample } of textSamples(
      0,
      [{ start: last.text, end, text }],
      last.text,
    ))
      put("text", sample);
    last.text = end;
  };
  /** La phrase en cours s'arrête à `at` (s), `maxS` au plus après son début. */
  const closeCue = (at: number): void => {
    if (cue === null) return;
    const { start, maxS, text } = cue;
    cue = null;
    writeText(Math.min(at, start + maxS), text);
  };
  /**
   * La piste texte avance AVEC les autres, à chaque échantillon d'image ou de
   * son (à `at`, en s) : la phrase qui a fait son temps (`maxS`) est close
   * sans attendre la suivante, et sans phrase le vide est écrit, par pas
   * d'1 s au moins. Une phrase n'est donc jamais écrite plus de `maxS` après
   * son début : un fragment dont le `traf` texte remonterait loin derrière
   * l'image fige VLC 3.0 (« buffer deadlock prevented », mesuré).
   */
  const advance = (at: number): void => {
    if (options.text === undefined) return;
    if (cue !== null && at >= cue.start + cue.maxS) closeCue(at);
    if (cue === null && at * TEXT_SCALE - last.text >= TEXT_SCALE)
      writeText(at);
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
    get repeatedFrames() {
      return repeated;
    },
    get audioCodec() {
      return audioCodec;
    },

    async start() {
      if (state !== "idle") throw new CaptureError("state");
      const el = options.video;
      // `AudioData` et `VideoFrame` vont avec leur encodeur (W3C WebCodecs).
      if (
        typeof AudioEncoder === "undefined" ||
        typeof AudioWorkletNode === "undefined" ||
        (el !== undefined && typeof VideoEncoder === "undefined")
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
        if (videoConfig !== null) openVideo(videoConfig);
        node = new AudioWorkletNode(ctx, CAPTURE_PROCESSOR, {
          numberOfInputs: 1,
          numberOfOutputs: 0,
          channelCount: channels,
          channelCountMode: "explicit",
          channelInterpretation: "speakers",
          processorOptions: { channels, frames: 2048 },
        });
        const running = settle();
        node.port.addEventListener("message", onPacket);
        node.port.start();
        options.audio.node.connect(node);
        // L'origine après le premier paquet du processeur : le premier module
        // de worklet d'un contexte fait passer le rendu sur le fil du worklet
        // ~30 ms après `addModule`, et l'horloge du graphe y recule de 35 à
        // 65 ms sur `performance` (Chrome 158, macOS, mesuré ; pendant ~20 à
        // 45 ms, `getOutputTimestamp` rend `performanceTime` 0). Prises
        // avant, l'origine et l'ancrage des premières images étaient de
        // l'autre côté du saut : images de 41 à 43 ms pendant ~1,5 s.
        await running;
        check();
        origin = graphAt(performance.now());
        originFrame = Math.round(origin * ctx.sampleRate);
        setState("recording");
        if (el !== undefined) {
          // La première image tout de suite : l'en-tête n'attend pas la suivante.
          // Prise hors de tout affichage, elle n'ancre pas les suivantes.
          encodeFrame(el, 0);
          offset = NaN;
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
      if (text !== "") {
        // Le vide jusqu'au début de la phrase part tout de suite.
        writeText(at);
        cue = { start: at, text, maxS: cueOptions.maxS ?? 4 };
      }
    },

    setVideo(el) {
      if (state !== "recording" || (el !== null && videoEncoder === null))
        throw new CaptureError("state");
      if (el !== null) clean(el);
      watch(el);
    },

    async stop() {
      // `failure` est posé exactement quand l'état est `error`.
      check();
      if (state !== "recording") throw new CaptureError("state");
      setState("stopping");
      const end = now();
      endS = end;
      stopFrame = originFrame + Math.round(end * ctx.sampleRate);
      watch(null);
      // Le processeur rend le paquet entamé, puis se tait.
      const done = settle();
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
      release(Math.round(end * VIDEO_SCALE));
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
        restarts,
        repeatedFrames: repeated,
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
