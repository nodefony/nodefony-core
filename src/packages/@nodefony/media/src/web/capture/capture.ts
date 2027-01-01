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
import type {
  IByteSink,
  IRecordedSegment,
  ISegmentSink,
} from "../../format/core/types";
import { textSamples } from "../../format/mp4/mux";
import { loadWorklet } from "../engine/worklets/loadWorklet";
import { graphTimeAt, resampleClock } from "../engine/clock";
import { mediaInstant } from "../engine/frames";
import type { IFrameFeed } from "../engine/frames";
import { CAPTURE_PROCESSOR, captureWorkletSource } from "./capture.worklet";
import {
  CaptureError,
  createEncoderCore,
  readError,
  sendError,
  tagged,
} from "./encoder";
import type {
  FromEncoder,
  ICaptureText,
  IEncoderCore,
  IEncoderIo,
  IEncoderStart,
  IEncoderStats,
  ToEncoder,
} from "./encoder";

export { CaptureError, HOLD_S } from "./encoder";
export type { CaptureReason } from "./encoder";

/**
 * La source d'image : la SORTIE à enregistrer (ADR D16), jamais une source
 * du mélange — webcam, écran, visio entrent par le mélangeur d'images :
 * - une `<video>` (la chaîne, en attendant le mélangeur), lue à chaque image
 *   qu'elle montre (`requestVideoFrameCallback`) ;
 * - un canvas (`HTMLCanvasElement`, `OffscreenCanvas`), lu à chaque image
 *   d'affichage (`requestAnimationFrame`) ;
 * - un flux d'images toutes faites (`IFrameFeed`) : la sortie du mélangeur
 *   d'images (`createMixer().output`, le master image), chaque image datée
 *   par lui de l'instant où sa source a été vue.
 * Les trois premières sont des `CanvasImageSource` dont WebCodecs fait une
 * `VideoFrame` (W3C WebCodecs §9.4.2).
 */
export type CaptureSource =
  HTMLVideoElement | HTMLCanvasElement | OffscreenCanvas | IFrameFeed;

/**
 * `idle` → `starting` → `recording` → `stopping` → `stopped` ; `error` :
 * définitif. Une prise ne resert pas.
 */
export type CaptureState =
  "idle" | "starting" | "recording" | "stopping" | "stopped" | "error";

/** Ce qu'une prise enregistre, et où ({@link createMp4Capture}). */
export interface IMp4CaptureOptions {
  /**
   * Où écrire : un fichier (`IByteSink` : `fileSystemSink(handle)`,
   * `memorySink()`…), ou des SEGMENTS fermés (`ISegmentSink` :
   * `segmentRecorder` de `media/record`, D17) — sans limite de durée, déposés
   * pendant la prise.
   */
  readonly sink: IByteSink | ISegmentSink;
  /** Durée d'un segment, en s, quand `sink` reçoit des segments ; 6 par défaut. */
  readonly segmentSeconds?: number | undefined;
  /** Le son, toujours requis : son horloge mène la prise. */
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
  readonly video?: CaptureSource | undefined;
  /**
   * Le retard du son pris sur l'image, en s, relu à chaque image : les inserts
   * de la console le font attendre (`() => desk.delays.at("master")`), l'image
   * et les phrases sont datées d'autant plus tard. Absent : 0.
   */
  readonly soundDelayS?: (() => number) | undefined;
  /** bit/s ; défaut : 0,1 bit par pixel à 30 images/s. */
  readonly videoBitrate?: number | undefined;
  /**
   * Les réglages de l'encodeur vidéo, passés tels quels à WebCodecs (W3C
   * WebCodecs §7.7, `VideoEncoderConfig`) : `latencyMode` (`"realtime"` par
   * défaut), `bitrateMode`, `hardwareAcceleration`. Rien n'est interdit : un
   * réglage que le navigateur refuse fait passer au candidat suivant, puis
   * `unsupported`.
   */
  readonly videoEncoder?:
    | Pick<
        VideoEncoderConfig,
        "latencyMode" | "bitrateMode" | "hardwareAcceleration"
      >
    | undefined;
  /** Une piste de sous-titres (`tx3g`) : sa langue (ISO 639-2/T), son nom, son rôle DASH. */
  readonly text?: ICaptureText | undefined;
  /** Durée visée d'un fragment, en s ; 1 par défaut. */
  readonly chunkSeconds?: number | undefined;
  /** `hdlr` des sous-titres : `sbtl` par défaut (`Mp4Muxer`). */
  readonly textHandler?: "sbtl" | "text" | undefined;
  /**
   * Encoder et écrire dans un Worker (`encode.worker.ts`) : le fil de la
   * page ne fait plus que prendre les images et tenir la cible ; le son va
   * du processeur au Worker sans passer par lui. `true` par défaut là où
   * `Worker` existe ; un Worker qui ne démarre pas (script refusé, encodeur
   * absent de son fil) : la prise reprend sur place, sans le dire.
   */
  readonly worker?: boolean | undefined;
  /**
   * Comment une `<video>` donne ses images :
   * - `"display"` : chaque image AFFICHÉE (`requestVideoFrameCallback`) —
   *   chaque image de la source, une fois, à son instant ; mais elle
   *   s'arrête page cachée (autre onglet, fenêtre réduite ou entièrement
   *   recouverte ; Chrome : 0 i/s) — l'image se fige ;
   * - `"stream"` : le flux décodé (`captureStream()`, W3C Media Capture from
   *   DOM Elements §2 ; lu par `MediaStreamTrackProcessor`, W3C
   *   mediacapture-transform §3), qui CONTINUE page cachée — mais Chrome
   *   l'échantillonne à son propre rythme, pas à celui des images : selon la
   *   phase, une image sur trois doublée et la suivante sautée (mesuré : 57
   *   et 56 sur 150, une prise sur trois du banc) ;
   * - `"auto"` (défaut là où la page a les deux : Chrome) : l'affichage tant
   *   que la page est visible, le flux tant qu'elle est cachée
   *   (`visibilitychange`) — l'image exacte, et jamais figée.
   * Ailleurs, et pour un canvas (lu à chaque image d'affichage) : `"display"`.
   */
  readonly videoFrames?: "auto" | "stream" | "display" | undefined;
  /**
   * Un flux d'images (`IFrameFeed` : la sortie du mélangeur) : recevoir aussi
   * ses images RÉPÉTÉES (une case comblée, ADR D18). Faux par défaut : la
   * durée de l'image précédente s'allonge d'elle-même dans le MP4 (`trun`,
   * ISO/IEC 14496-12), rien n'est encodé ni envoyé ; vrai : un fichier à
   * cadence fixe, chaque répétition encodée.
   */
  readonly repeats?: boolean | undefined;
}

/** Les images sautées d'une prise, par cause. */
export interface IDroppedFrames {
  /** L'encodeur saturé (plus de 12 images en attente) ou relancé. */
  readonly encoder: number;
  /** Datées avant la précédente (l'image répétée faute de source l'a précédée). */
  readonly late: number;
  /** Données à l'encodeur, jamais rendues. */
  readonly lost: number;
  /** Perdues en route : le canal direct du mélangeur, ou le Worker de la prise en retard. */
  readonly transport: number;
}

/** Ce qu'une prise a écrit, rendu par `stop`. */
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
  /** Leur détail : `droppedBy`. */
  readonly droppedFrames: number;
  /** Les images sautées par cause ; leur somme : `droppedFrames`. */
  readonly droppedBy: IDroppedFrames;
  /** Relances de l'encodeur vidéo bloqué ou en erreur. */
  readonly restarts: number;
  /** Images RÉPÉTÉES faute d'image de la source (voir `repeatedFrames` de la prise). */
  readonly repeatedFrames: number;
  /** Phrases écrites. */
  readonly cues: number;
  /** Où la prise a été encodée : dans le Worker, ou sur place (repli, ou `worker: false`). */
  readonly encoding: "worker" | "page";
}

/** Une prise MP4 : `start`, puis `stop`. */
export interface IMp4Capture {
  /** Où elle en est ; ses changements : `on("state", …)`. */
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
  /** Où la prise s'encode, une fois partie (`null` avant) : dans le Worker, ou sur place. */
  readonly encoding: "worker" | "page" | null;
  /**
   * D'où viennent EN CE MOMENT les images de la `<video>` suivie : son flux
   * décodé, ou chaque image affichée (voir `videoFrames` : en `"auto"`, il
   * change avec la visibilité de la page) ; `"feed"` : un flux d'images
   * toutes faites (le mélangeur) ; `null` sans `<video>` ni flux.
   */
  readonly videoFrames: "stream" | "display" | "feed" | null;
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
  /** Le nouvel état. */
  readonly state: CaptureState;
  /** L'échec : une `CaptureError`, une `FormatError`, ou celle de la cible. */
  readonly error: Error;
  /** Le nombre de relances jusqu'ici. */
  readonly restart: number;
}

/** Un saut d'instant de média au-delà duquel l'image repart de l'horloge observée (s). */
const JUMP_S = 0.1;
/**
 * Images en route vers le Worker au-delà desquelles une image est sautée
 * sur place : une `VideoFrame` tient une image de la source (mémoire
 * graphique), un Worker en retard ne doit pas les accumuler.
 */
const IN_FLIGHT = 3;
/**
 * Le décalage entre l'époque et le temps de la prise, remesuré tant (ms) : le
 * quartz du son dérive de celui du système de quelques ppm (une µs par
 * seconde), bien en deçà de la ms qu'une image tolère.
 */
const CLOCK_MS = 1000;
/** Écart au-delà duquel une date d'image n'est pas sur l'horloge de la page (`shownAt`). */
const SANE_CLOCK_MS = 1000;
/** Le Worker qui ne s'est pas dit prêt dans ce délai (ms) : la prise reprend sur place. */
const WORKER_READY_MS = 5000;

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
): Promise<T> => {
  for (const c of configs) {
    try {
      if ((await check(c)).supported === true) return c;
    } catch {
      // Configuration invalide pour ce navigateur : la suivante.
    }
  }
  throw new CaptureError("unsupported");
};

/** `HTMLMediaElement.captureStream()` (W3C Media Capture from DOM Elements §2) : absent de `lib.dom`. */
interface IStreamElement {
  captureStream(): MediaStream;
}
const streamable = (
  el: HTMLVideoElement,
): el is HTMLVideoElement & IStreamElement => "captureStream" in el;

/**
 * `MediaStreamTrackProcessor` (W3C mediacapture-transform §3) : une piste en
 * flux de `VideoFrame`. La norme le réserve aux Workers ; Chrome l'expose
 * aussi à la page — c'est là qu'il sert ici, à côté de la `<video>`.
 */
interface ITrackProcessor {
  new (init: { track: MediaStreamTrack }): {
    readonly readable: ReadableStream<VideoFrame>;
  };
}
const isProcessor = (v: unknown): v is ITrackProcessor =>
  typeof v === "function";
const trackProcessor = (): ITrackProcessor | null => {
  const ctor: unknown = Reflect.get(globalThis, "MediaStreamTrackProcessor");
  return isProcessor(ctor) ? ctor : null;
};

/** Une `<video>` (et non un canvas) : elle seule a des images datées. */
const isVideo = (el: CaptureSource): el is HTMLVideoElement =>
  "videoWidth" in el;

/** Un flux d'images toutes faites (le mélangeur), et non un élément. */
const isFeed = (el: CaptureSource): el is IFrameFeed => "subscribe" in el;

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
 * L'init d'une image tirée de la source. Une `<video>` : sa taille AFFICHÉE
 * est donnée (`videoWidth` × `videoHeight`, HTML §4.8.11, rapport d'aspect
 * des points compris ; W3C WebCodecs §9.4.2 la laisse fixer) — Safari 27.2
 * rend une image d'une `<video>` anamorphosée SANS ce rapport (1440 × 1080
 * affichée 1440, l'élément disant 1920, mesuré le 2026-12-13) : le Worker y
 * voyait une autre taille, redessinait CHAQUE image (55 ms dans Safari, plus
 * que les 40 ms d'une image : 17 à 20 images/s) et l'écrasait entre deux
 * bandes noires. Sans image encore (0 × 0) : rien d'imposé. Un canvas n'a pas
 * d'instant de média : 0, la date vient de l'horloge du contexte.
 */
const frameInit = (
  el: HTMLVideoElement | HTMLCanvasElement | OffscreenCanvas,
): VideoFrameInit => {
  if (!isVideo(el)) return { timestamp: 0 };
  return el.videoWidth > 0 && el.videoHeight > 0
    ? { displayWidth: el.videoWidth, displayHeight: el.videoHeight }
    : {};
};

/**
 * Refuse, codé, une source dont WebCodecs ne fera jamais d'image : non
 * « origin-clean » (`SecurityError`, W3C WebCodecs §9.4.2). Une `<video>`
 * sans image encore (`InvalidStateError`) passe : son image viendra.
 */
const clean = (el: CaptureSource): void => {
  // Un flux donne des images déjà faites : rien à sonder.
  if (isFeed(el)) return;
  try {
    new VideoFrame(el, { timestamp: 0 }).close();
  } catch (e) {
    if (e instanceof DOMException && e.name === "SecurityError")
      throw new CaptureError("origin", { cause: e });
  }
};

/** Le cœur, sur place ou dans le Worker : ce que la page lui dit. */
interface IEngine {
  readonly inWorker: boolean;
  origin(frame: number): void;
  frame(frame: VideoFrame, timestamp: number): void;
  packet(data: unknown): void;
  cue(text: string, at: number, maxS: number): void;
  stop(end: number, running: boolean): Promise<IEncoderStats>;
  /** Le canal à donner au processeur de son (Worker seulement). */
  readonly port: MessagePort | null;
  /**
   * Les images d'un flux arrivent droit au Worker par `port` (voir
   * `IFrameFeed.pipe`), l'instant de la prise étant `at / 1000 + k` ; `null` :
   * sur place, rien à court-circuiter.
   */
  readonly pipe: {
    open(port: MessagePort, k: number): void;
    clock(k: number): void;
    close(): void;
  } | null;
  /** Images sautées ICI, avant le cœur (Worker en retard) : comptées avec les siennes. */
  readonly pageDropped: number;
  abort(): void;
}

/** Le cœur sur place : les mêmes appels, sans passage de fil. */
const localEngine = (core: IEncoderCore): IEngine => ({
  ...core,
  inWorker: false,
  port: null,
  pipe: null,
  pageDropped: 0,
});

/**
 * Le cœur dans un Worker, prêt ; `null` s'il ne démarre pas (script refusé,
 * encodeur absent de son fil, silence) — la prise reprend alors sur place.
 */
const workerEngine = async (
  start: IEncoderStart,
  io: IEncoderIo,
): Promise<IEngine | null> => {
  let worker: Worker;
  try {
    // La forme que Vite reconnaît et livre à part (le Worker est un module).
    worker = new Worker(new URL("./encode.worker.ts", import.meta.url), {
      type: "module",
      name: "nodefony-capture",
    });
  } catch {
    return null;
  }
  const channel = new MessageChannel();
  const tell = (message: ToEncoder, transfer: Transferable[] = []): void => {
    worker.postMessage(message, transfer);
  };
  let stopped: {
    ok: (stats: IEncoderStats) => void;
    ko: (e: Error) => void;
  } | null = null;
  let inFlight = 0;
  let sinkChain: Promise<void> = Promise.resolve();
  /** Une écriture demandée par le Worker : faite dans l'ordre, puis acquittée. */
  const sinkOp = (id: number, op: () => Promise<void>): void => {
    sinkChain = sinkChain.then(op).then(
      () => tell({ t: "ack", id }),
      (e: unknown) =>
        tell({
          t: "ack",
          id,
          error: sendError(e),
        }),
    );
  };
  const ready = await new Promise<boolean>((resolve) => {
    const timer = setTimeout(() => resolve(false), WORKER_READY_MS);
    worker.addEventListener("error", () => {
      clearTimeout(timer);
      resolve(false);
    });
    worker.addEventListener("message", (e: MessageEvent<unknown>) => {
      const m = e.data;
      if (!tagged<FromEncoder>(m)) return;
      switch (m.t) {
        case "ready":
          clearTimeout(timer);
          resolve(true);
          return;
        case "refused":
          clearTimeout(timer);
          resolve(false);
          return;
        case "took":
          inFlight--;
          return;
        case "write":
          sinkOp(m.id, () => io.write(m.bytes));
          return;
        case "writeAt":
          sinkOp(m.id, () => io.writeAt(m.offset, m.bytes));
          return;
        case "segment":
          sinkOp(m.id, () => io.segment(m.segment));
          return;
        case "close":
          sinkOp(m.id, () => io.close());
          return;
        case "stats":
          io.stats(m.stats);
          return;
        case "restart":
          io.restart(m.count);
          return;
        case "fail":
          io.fail(readError(m.error));
          return;
        case "done":
          stopped?.ok(m.stats);
          return;
        case "stopped":
          stopped?.ko(readError(m.error));
          return;
      }
    });
    tell({ t: "start", start, port: channel.port1 }, [channel.port1]);
  });
  if (!ready) {
    worker.terminate();
    return null;
  }
  const end = (): void => {
    worker.terminate();
    channel.port2.close();
  };
  let pageDropped = 0;
  return {
    inWorker: true,
    port: channel.port2,
    pipe: {
      open: (port, k) => tell({ t: "pipe", port, k }, [port]),
      clock: (k) => tell({ t: "clock", k }),
      close: () => tell({ t: "unpipe" }),
    },
    get pageDropped() {
      return pageDropped;
    },
    origin: (frame) => tell({ t: "origin", frame }),
    frame(frame, timestamp) {
      // Le Worker en retard : l'image est sautée ici plutôt qu'empilée.
      if (inFlight >= IN_FLIGHT) {
        pageDropped++;
        frame.close();
        return;
      }
      inFlight++;
      tell({ t: "frame", frame, ts: timestamp }, [frame]);
    },
    // Les paquets du son vont du processeur au Worker sans passer par ici ;
    // seul un paquet parti avant que le canal ne soit pris arrive ici.
    packet: (data) => {
      const buffer =
        data instanceof Object &&
        "data" in data &&
        data.data instanceof Float32Array
          ? [data.data.buffer]
          : [];
      tell({ t: "packet", data }, buffer);
    },
    cue: (text, at, maxS) => tell({ t: "cue", text, at, maxS }),
    stop: (at, running) =>
      new Promise<IEncoderStats>((ok, ko) => {
        stopped = {
          ok: (stats) => {
            end();
            ok(stats);
          },
          ko: (e) => {
            end();
            ko(e);
          },
        };
        tell({ t: "stop", end: at, running });
      }),
    abort() {
      tell({ t: "abort" });
      end();
    },
  };
};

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
  /** Origine de la prise, en s de contexte. */
  let origin = 0;
  let endS = 0;
  let audioCodec: string | null = null;
  let engine: IEngine | null = null;
  let node: AudioWorkletNode | null = null;
  let started: () => void = () => undefined;
  let stats: IEncoderStats = {
    frames: 0,
    dropped: 0,
    late: 0,
    lost: 0,
    pipe: 0,
    repeated: 0,
    restarts: 0,
    cues: 0,
    videoCodec: null,
  };
  // Image.
  let video: CaptureSource | null = null;
  let hasVideo = false;
  let raf = 0;
  /** L'instant de média de la dernière image d'une `<video>`, et son écart au temps de la prise (s). */
  let lastMedia = NaN;
  let offset = NaN;
  /** Le rappel d'image en attente. */
  let callback = 0;
  /** Le flux décodé suivi (`videoFrames: "stream"`), et la génération de sa lecture. */
  let stream: MediaStream | null = null;
  let reader: ReadableStreamDefaultReader<VideoFrame> | null = null;
  let reading = 0;
  let frameSource: "stream" | "display" | "feed" | null = null;
  /** L'abonnement au flux suivi (`IFrameFeed`), à rendre. */
  let unsubscribe: (() => void) | null = null;
  const framesMode = options.videoFrames ?? "auto";
  const processor = framesMode === "display" ? null : trackProcessor();
  /** La bascule affichage ↔ flux de `"auto"`, sur `visibilitychange`. */
  let onVisibility: (() => void) | null = null;
  // Phrases : de quoi refuser ici une phrase datée avant la précédente.
  let cueStart: number | null = null;
  let textFloor = 0;

  const setState = (next: CaptureState): void => {
    state = next;
    for (const l of listeners.state) l(next);
  };

  /**
   * Le temps de la prise où SORT le son d'un instant de `performance` (ms) :
   * `graphTimeAt`, et ce que les inserts retardent.
   */
  const heardAt = (perfMs: number): number =>
    graphTimeAt(ctx, perfMs) - origin + (options.soundDelayS?.() ?? 0);
  const now = (): number => heardAt(performance.now());

  const teardown = (): void => {
    watch(null);
    if (node !== null) {
      node.port.removeEventListener("message", onPacket);
      try {
        options.audio.node.disconnect(node);
      } catch {
        // Le nœud a déjà quitté le graphe.
      }
      // Le Worker d'encodage le dit aussi au processeur, mais une prise qui
      // échoue arrête ce Worker : Safari 27.2 perd alors son message, et le
      // processeur tournait jusqu'à la fin du contexte (mesuré le 2027-01-01).
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- un `MessagePort` n'a pas d'origine cible
      node.port.postMessage("end");
      node.port.close();
      node = null;
    }
  };

  const fail = (error: Error): void => {
    if (state === "error" || state === "stopped") return;
    failure = error;
    teardown();
    engine?.abort();
    setState("error");
    for (const l of listeners.error) l(error);
    // La cible fermée : ce qui est écrit reste lisible (fragments entiers).
    // oxlint-disable-next-line promise/no-promise-in-callback -- l'échec vient d'un rappel d'encodeur ; la fermeture n'a personne à qui répondre
    void options.sink.close().catch(() => undefined);
    started();
  };
  /** L'échec survenu pendant une attente, s'il y en a un. */
  const check = (): void => {
    if (failure !== null) throw failure;
  };

  // La cible, tenue ICI (une fonction ne passe pas d'un fil à l'autre), comptée.
  const target = options.sink;
  const io: IEncoderIo = {
    write: async (chunk) => {
      if ("segment" in target) return;
      await target.write(chunk);
      bytes += chunk.length;
    },
    writeAt: async (at, chunk) => {
      if ("segment" in target) return;
      await target.writeAt?.(at, chunk);
    },
    segment: async (segment: IRecordedSegment) => {
      if (!("segment" in target)) return;
      await target.segment(segment);
      bytes += segment.bytes.length;
    },
    close: () => target.close(),
    stats: (next) => {
      stats = next;
    },
    restart: (count) => {
      for (const l of listeners.restart) l(count);
    },
    fail,
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- un `MessagePort` n'a pas d'origine cible
    endAudio: () => node?.port.postMessage("end"),
  };

  /**
   * Un message du processeur sur le port du nœud : au départ, le premier
   * (un paquet, ou `started` quand les paquets vont au Worker) dit que le
   * rendu passe par le fil du worklet ; ensuite, les paquets du cœur sur
   * place.
   */
  const onPacket = (e: MessageEvent<unknown>): void => {
    if (state === "starting") {
      started();
      return;
    }
    if (e.data !== "started") engine?.packet(e.data);
  };

  /**
   * Une image de la source, au temps de la prise `seconds` (s), donnée au
   * cœur. Une `<video>` donne l'image à sa position de lecture, avec son
   * instant de média en `timestamp` (WebCodecs §9.4.2, « Initialize Frame
   * From Other Frame ») : une image déjà prise n'est pas reprise, et l'écart
   * entre deux images est celui de leurs instants de média — 40 ms à 25
   * i/s, et non la cadence de l'affichage (33/50 ms à 60 Hz). L'ancrage
   * reste l'horloge du contexte : `offset` (temps de la prise − temps de
   * média) suit l'instant observé par petites touches (1/32 de l'écart par
   * image : moins d'1 ms par image pour une gigue de 17 ms), et repart de
   * lui sur un saut de plus de `JUMP_S` (changement de chaîne, rattrapage
   * du direct, recherche, reprise après pause).
   */
  const encodeFrame = (
    el: CaptureSource,
    seconds: number,
    shown?: number,
    given?: VideoFrame,
    givenMedia?: number,
  ): void => {
    if (engine === null || !hasVideo || state === "error") {
      given?.close();
      return;
    }
    let frame: VideoFrame;
    if (given !== undefined) frame = given;
    else if (isFeed(el)) return;
    else
      try {
        frame = new VideoFrame(el, frameInit(el));
      } catch {
        // Pas d'image (élément vidé pendant un changement de chaîne ; canvas
        // devenu non « origin-clean » : la dernière image tient).
        return;
      }
    let at = seconds;
    if (isVideo(el)) {
      const media = givenMedia ?? mediaInstant(frame.timestamp, shown ?? NaN);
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
    if (at < 0) {
      frame.close();
      return;
    }
    engine.frame(frame, Math.round(at * 1e6));
  };

  /**
   * L'instant d'affichage d'une image, sur l'horloge de la page : son
   * `expectedDisplayTime` (WICG video-rvfc §2.2, un `DOMHighResTimeStamp`
   * comme l'instant du rappel `at`), sinon `at`. Une date à plus de
   * {@link SANE_CLOCK_MS} de `at` n'est pas de cette horloge : Safari 27.2,
   * sur une `<video>` MSE, donne un `expectedDisplayTime` en retard de
   * 110 375 089 ms (stable à 15 ms près ; `at` y est `performance.now()` à
   * 0,0 ms près, et une `<video>` de canvas y a un écart normal, −3 à −13 ms
   * — mesuré le 2026-12-12) : l'image datée de « −30 h » était écartée, la
   * prise n'avait QUE la première image, tenue.
   */
  const shownAt = (at: number, meta?: VideoFrameCallbackMetadata): number => {
    const expected = meta?.expectedDisplayTime;
    return expected !== undefined && Math.abs(expected - at) < SANE_CLOCK_MS
      ? expected
      : at;
  };
  /**
   * Une `<video>` est prise à chaque image qu'elle montre
   * (`requestVideoFrameCallback`, WICG video-rvfc §2.2 : `expectedDisplayTime`,
   * et `mediaTime`, l'image annoncée) ; un canvas, à chaque image d'affichage
   * (`requestAnimationFrame`), daté du début de celle-ci.
   */
  const ask = (el: CaptureSource): void => {
    if (isFeed(el)) return;
    if (isVideo(el)) callback = el.requestVideoFrameCallback(onFrame);
    else raf = requestAnimationFrame(onFrame);
  };
  const onFrame = (at: number, meta?: VideoFrameCallbackMetadata): void => {
    const el = video;
    if (el === null) return;
    ask(el);
    encodeFrame(el, heardAt(shownAt(at, meta)), meta?.mediaTime);
  };
  /**
   * Le flux décodé d'une `<video>` : chaque image lue est datée à sa lecture
   * (`now()`), son `timestamp` tenant lieu d'instant de média — une horloge
   * régulière (40,0 ms d'écart à 25 i/s, mesuré), que `encodeFrame` ancre
   * comme celle de l'élément, par petites touches. Une nouvelle source
   * (changement de chaîne) ajoute une piste au flux (Media Capture from DOM
   * Elements §2 : `addtrack`) : sa lecture remplace la précédente, la
   * dernière image tenant entre les deux. Le son du flux n'est pas pris : il
   * entre déjà par le graphe.
   *
   * Deux corrections, mesurées dans Chrome :
   * - le flux redonne la MÊME image tant que la `<video>` n'avance plus
   *   (pause, direct qui cale : 25 i/s d'une image figée) — n'est prise
   *   qu'une image dont l'élément a avancé (`currentTime`), sinon la prise
   *   la tient et la COMPTE (`repeatedFrames` : le voyant « image figée ») ;
   * - le `timestamp` est l'instant de CAPTURE (pas de 38,2 à 41,9 ms pour
   *   40) : il est ramené sur la grille de la cadence (`regular`), estimée
   *   par petites touches, une image manquée comptant pour deux pas.
   */
  const follow = (
    el: HTMLVideoElement & IStreamElement,
    make: ITrackProcessor,
  ): void => {
    const captured = el.captureStream();
    stream = captured;
    let seen = NaN;
    let lastTs = NaN;
    let grid = NaN;
    let period = NaN;
    const regular = (ts: number): number => {
      const step = ts - lastTs;
      if (!(step > 0)) {
        // Le premier, ou un instant qui ne progresse pas : la grille repart de lui.
        if (Number.isNaN(lastTs) || step < 0) grid = ts;
        lastTs = ts;
        return grid;
      }
      lastTs = ts;
      if (!(period > 0)) period = step;
      const k = Math.max(1, Math.round(step / period));
      if (k === 1 && Math.abs(step - period) < period / 4)
        period += (step - period) / 16;
      const predicted = grid + k * period;
      const error = ts - predicted;
      grid = Math.abs(error) < period / 2 ? predicted + error / 32 : ts;
      return grid;
    };
    const read = (track: MediaStreamTrack): void => {
      const generation = ++reading;
      lastTs = NaN;
      period = NaN;
      void reader?.cancel().catch(() => undefined);
      const r = new make({ track }).readable.getReader();
      reader = r;
      const pump = async (): Promise<void> => {
        for (;;) {
          const { value, done } = await r.read();
          if (done) return;
          if (generation !== reading) {
            value.close();
            return;
          }
          const t = el.currentTime;
          if (t === seen) {
            value.close();
            continue;
          }
          seen = t;
          encodeFrame(
            el,
            now(),
            undefined,
            value,
            regular(value.timestamp / 1e6),
          );
        }
      };
      pump().catch(() => undefined);
    };
    captured.addEventListener("addtrack", (e: MediaStreamTrackEvent) => {
      if (stream !== captured) return;
      if (e.track.kind === "video") read(e.track);
      else e.track.stop();
    });
    for (const t of captured.getAudioTracks()) t.stop();
    const first = captured.getVideoTracks().at(0);
    if (first !== undefined) read(first);
  };
  const unfollow = (): void => {
    reading++;
    void reader?.cancel().catch(() => undefined);
    reader = null;
    for (const t of stream?.getTracks() ?? []) t.stop();
    stream = null;
  };
  const watch = (el: CaptureSource | null): void => {
    if (video !== null && isVideo(video))
      video.cancelVideoFrameCallback(callback);
    cancelAnimationFrame(raf);
    unfollow();
    unsubscribe?.();
    unsubscribe = null;
    if (onVisibility !== null)
      document.removeEventListener("visibilitychange", onVisibility);
    onVisibility = null;
    video = el;
    frameSource = null;
    if (el === null) return;
    if (isFeed(el)) {
      frameSource = "feed";
      const pipe = engine?.pipe ?? null;
      if (pipe !== null && el.pipe !== undefined) {
        // Le Worker d'encodage et la source (le Worker du mélangeur) se
        // parlent DIRECTEMENT : la page, occupée par l'interface, n'est plus
        // sur le chemin des images. Elle ne donne que le passage de l'époque
        // (ms) au temps de la prise (s), affine : `at / 1000 + k`.
        const k = (): number => heardAt(0) - performance.timeOrigin / 1000;
        const channel = new MessageChannel();
        pipe.open(channel.port2, k());
        // Ses répétitions selon `options.repeats` (IFeedOptions).
        const stop = el.pipe(channel.port1, options);
        // Le battement relève l'horloge partagée (D18) : `k` est frais.
        const timer = setInterval(() => {
          resampleClock(ctx);
          pipe.clock(k());
        }, CLOCK_MS);
        unsubscribe = () => {
          clearInterval(timer);
          stop();
          pipe.close();
        };
        return;
      }
      // Sur place : chaque image par la page, datée sur son horloge (ms),
      // ramenée au temps du contexte comme celle d'un canvas.
      unsubscribe = el.subscribe((frame, at) => {
        if (video !== el) {
          frame.close();
          return;
        }
        encodeFrame(el, heardAt(at), undefined, frame);
      }, options);
      return;
    }
    if (isVideo(el) && processor !== null && streamable(el)) {
      if (framesMode === "stream") {
        frameSource = "stream";
        follow(el, processor);
        return;
      }
      const pick = (): void => {
        if (video !== el) return;
        el.cancelVideoFrameCallback(callback);
        unfollow();
        if (document.visibilityState === "hidden") {
          frameSource = "stream";
          follow(el, processor);
        } else {
          frameSource = "display";
          ask(el);
        }
      };
      onVisibility = pick;
      document.addEventListener("visibilitychange", pick);
      pick();
    } else {
      frameSource = isVideo(el) ? "display" : null;
      ask(el);
    }
  };

  const capture: IMp4Capture = {
    get state() {
      return state;
    },
    get seconds() {
      return state === "recording" ? Math.max(0, now()) : endS;
    },
    get bytes() {
      return bytes;
    },
    get repeatedFrames() {
      return stats.repeated;
    },
    get encoding() {
      return engine === null ? null : engine.inWorker ? "worker" : "page";
    },
    get videoFrames() {
      return frameSource;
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
      let first: ReturnType<typeof sizeOf> = null;
      if (el !== undefined) {
        first = sizeOf(el);
        if (first === null) throw new CaptureError("video");
        clean(el);
      }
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
        let videoConfig: VideoEncoderConfig | null = null;
        if (first !== null) {
          // La taille CODÉE de la source (ses points), et l'affichée : une
          // source anamorphosée (SD 720×576 affichée 1024×576) se code à sa
          // taille — l'agrandir coûterait 42 % de points sans un détail de
          // plus —, sa forme dite par `displayWidth` (WebCodecs §7.7) et le
          // `pasp` du conteneur (ISO/IEC 14496-12 §12.1.4).
          let coded = first;
          if (el !== undefined && isVideo(el))
            try {
              const probe = new VideoFrame(el);
              coded = {
                width: probe.visibleRect?.width ?? probe.displayWidth,
                height: probe.visibleRect?.height ?? probe.displayHeight,
              };
              probe.close();
            } catch {
              // Pas d'image à sonder : la taille affichée.
            }
          // Dimensions paires : le 4:2:0 n'en code pas d'autres.
          const width = coded.width & ~1;
          const height = coded.height & ~1;
          const shown = { width: first.width & ~1, height: first.height & ~1 };
          const aspect =
            shown.width === width && shown.height === height
              ? {}
              : { displayWidth: shown.width, displayHeight: shown.height };
          videoConfig = await supported(
            VideoEncoder.isConfigSupported.bind(VideoEncoder),
            avcCandidates(width, height).map((codec): VideoEncoderConfig =>
              Object.assign(
                {
                  codec,
                  width,
                  height,
                  bitrate:
                    options.videoBitrate ?? Math.round(width * height * 3),
                  latencyMode: "realtime" as const,
                  avc: { format: "avc" as const },
                },
                aspect,
                options.videoEncoder,
              ),
            ),
          );
        }
        hasVideo = videoConfig !== null;
        const plan: IEncoderStart = {
          audio,
          video: videoConfig,
          channels,
          sampleRate: ctx.sampleRate,
          settings: {
            chunkSeconds: options.chunkSeconds ?? 1,
            textHandler: options.textHandler ?? "sbtl",
            segmentSeconds: options.segmentSeconds ?? 6,
          },
          segmented: "segment" in target,
          rewind: !("segment" in target) && target.writeAt !== undefined,
          text: options.text ?? null,
        };
        await loadWorklet(
          ctx,
          CAPTURE_PROCESSOR,
          captureWorkletSource,
          () => new URL("./capture.processor.ts", import.meta.url),
        );
        // Le Worker d'abord ; sur place s'il ne démarre pas.
        engine =
          options.worker !== false && typeof Worker !== "undefined"
            ? await workerEngine(plan, io)
            : null;
        engine ??= localEngine(createEncoderCore(plan, io));
        audioCodec = audio.codec;
        node = new AudioWorkletNode(ctx, CAPTURE_PROCESSOR, {
          numberOfInputs: 1,
          numberOfOutputs: 0,
          channelCount: channels,
          channelCountMode: "explicit",
          channelInterpretation: "speakers",
          processorOptions: { channels, frames: 2048 },
        });
        // Les paquets du son, tout droit au Worker.
        if (engine.port !== null)
          node.port.postMessage(engine.port, [engine.port]);
        const running = new Promise<void>((resolve) => {
          started = resolve;
          setTimeout(resolve, ctx.state === "running" ? 1000 : 0);
        });
        node.port.addEventListener("message", onPacket);
        node.port.start();
        options.audio.node.connect(node);
        // L'origine après le premier message du processeur : le premier
        // module de worklet d'un contexte fait passer le rendu sur le fil du
        // worklet ~30 ms après `addModule`, et l'horloge du graphe y recule
        // de 35 à 65 ms sur `performance` (Chrome 158, macOS, mesuré ;
        // pendant ~20 à 45 ms, `getOutputTimestamp` rend `performanceTime`
        // 0). Prises avant, l'origine et l'ancrage des premières images
        // étaient de l'autre côté du saut : images de 41 à 43 ms pendant ~1,5 s.
        await running;
        check();
        // Un autre lecteur a pu relever avant le saut : relever (D18).
        resampleClock(ctx);
        origin = graphTimeAt(ctx, performance.now());
        engine.origin(Math.round(origin * ctx.sampleRate));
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
        engine?.abort();
        setState("error");
        failure = e instanceof Error ? e : new CaptureError("unsupported");
        throw failure;
      }
    },

    addCue(text, cueOptions = {}) {
      if (state !== "recording" || options.text === undefined)
        throw new CaptureError("state");
      const at = cueOptions.at ?? now();
      if (cueStart !== null ? at < cueStart : at < textFloor)
        throw new CaptureError("state");
      // `textSamples` refuse ce qu'un `tx3g` ne porte pas (`limit`, 2 048 octets).
      textSamples(0, [{ startTicks: 0, endTicks: 1, text }]);
      textFloor = at;
      cueStart = text === "" ? null : at;
      engine?.cue(text, at, cueOptions.maxS ?? 4);
    },

    setVideo(el) {
      if (state !== "recording" || (el !== null && !hasVideo))
        throw new CaptureError("state");
      if (el !== null) clean(el);
      watch(el);
    },

    async stop() {
      // `failure` est posé exactement quand l'état est `error`.
      check();
      if (state !== "recording" || engine === null)
        throw new CaptureError("state");
      setState("stopping");
      endS = now();
      watch(null);
      const done = engine.stop(endS, ctx.state === "running");
      let result: IEncoderStats;
      try {
        result = await done;
      } catch (e) {
        const error = e instanceof Error ? e : new CaptureError("encoder");
        if (error instanceof CaptureError && error.reason === "empty") {
          teardown();
          setState("stopped");
          throw error;
        }
        fail(error);
        throw error;
      }
      teardown();
      check();
      setState("stopped");
      stats = result;
      return {
        seconds: endS,
        bytes,
        audioCodec: audioCodec ?? "",
        videoCodec: result.videoCodec,
        frames: result.frames,
        droppedFrames: result.dropped + engine.pageDropped,
        droppedBy: {
          encoder: result.dropped - result.late - result.lost - result.pipe,
          late: result.late,
          lost: result.lost,
          transport: result.pipe + engine.pageDropped,
        },
        restarts: result.restarts,
        repeatedFrames: result.repeated,
        cues: result.cues,
        encoding: engine.inWorker ? "worker" : "page",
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
