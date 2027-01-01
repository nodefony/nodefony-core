/**
 * Le cœur d'une prise MP4 : les encodeurs (WebCodecs), l'écrivain
 * (`Mp4Muxer`), l'image tenue, la relance de l'encodeur bloqué, la piste
 * des phrases. Aucun accès au DOM : il tourne SUR PLACE (le fil de la page)
 * ou dans le Worker d'encodage (`encode.worker.ts`), qui libère le fil
 * principal — `createMp4Capture` choisit. Il ne connaît ni la `<video>`, ni
 * le contexte audio, ni la cible : il reçoit des images datées, des paquets
 * de son, des phrases, et rend des octets à écrire.
 */
import { FormatError } from "../../format/core/error";
import type {
  ContainerFormat,
  FormatReason,
  IByteSink,
  INewTrack,
  IRecordedSegment,
  ISample,
  ISegmentSink,
} from "../../format/core/types";
import { Mp4Muxer, textSamples } from "../../format/mp4/mux";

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
 * (`limit` : mémoire pleine, cible bloquée avec 200 Mo en attente, phrase de
 * plus de 2 048 octets).
 */
export type CaptureReason =
  "unsupported" | "video" | "origin" | "state" | "encoder" | "empty";

/** Une prise refusée ou tombée. Lire `reason` ; la cause est dans `cause`. */
export class CaptureError extends Error {
  override readonly name = "CaptureError";
  /** Le message n'est pas du contrat (comme `FormatError`) : le code seul ; l'erreur d'origine en `cause`. */
  constructor(
    readonly reason: CaptureReason,
    options?: ErrorOptions,
  ) {
    super(`capture : ${reason}`, options);
  }
}

/** Horodatages des images et des phrases : ticks par seconde. */
export const VIDEO_SCALE = 90_000;
export const TEXT_SCALE = 1000;
/**
 * Images en attente dans l'encodeur au-delà desquelles une image est sautée :
 * 12, soit 0,5 s à 25 i/s, en temps réel comme en `quality` (où l'encodeur
 * garde des images pour mieux les coder). Un encodeur MATÉRIEL a des hoquets
 * quand la carte graphique compose aussi la page : mesuré (2026-12-12, Mac Intel,
 * console visible, direct HD 1440×1080) de 100 à 500 ms. À 3 images (120 ms),
 * chaque hoquet coûtait des images — 10 % au banc, 70 à 90 % dans la console
 * réelle ; à 12, la même prise : 0 sautée en 1 min 28, la `<video>`
 * toujours à 25 i/s. Un encodeur vraiment bloqué remplit la file quand même :
 * la relance (`STALL_MS`) a sa propre règle.
 */
const MAX_QUEUE = 12;
/**
 * Octets encodés qui attendent la cible, au plus (200 Mo) : au-delà, elle est
 * tenue pour bloquée et la prise s'arrête (`FormatError` `limit`), plutôt que
 * de remplir la mémoire (240 Mo en 10 min, mesuré).
 */
const MAX_WAITING_BYTES = 200_000_000;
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
/** L'amorçage d'un encodeur AAC-LC, en trames [mesuré : Chrome 158, macOS ; NV ailleurs]. */
const AAC_PRIMING = 2112;
/** Le rôle DASH des sous-titres (DASH-IF IOP Part 9 §5.1.1). */
const DASH_ROLE = "urn:mpeg:dash:role:2011";

/** La piste des phrases, telle que la prise la déclare. */
export interface ICaptureText {
  /** Étiquette BCP 47 (`fr`, `fr-CA`). */
  readonly language: string;
  readonly label?: string | undefined;
  /** `caption` : sous-titres pour sourds et malentendants. `subtitle` par défaut. */
  readonly role?: "subtitle" | "caption" | undefined;
  /** Affichés par défaut (`tkhd` `track_enabled`) ; `false` par défaut. */
  readonly default?: boolean | undefined;
}

/** Ce que le cœur reçoit au départ : tout est déjà choisi par la page. */
export interface IEncoderStart {
  readonly audio: AudioEncoderConfig;
  /** `null` : le son seul. */
  readonly video: VideoEncoderConfig | null;
  readonly channels: number;
  readonly sampleRate: number;
  readonly settings: {
    readonly chunkSeconds: number;
    readonly textHandler: "sbtl" | "text";
    readonly segmentSeconds: number;
  };
  /** La cible reçoit des segments (`ISegmentSink`), sinon des octets. */
  readonly segmented: boolean;
  /** La cible sait réécrire en arrière (`writeAt`). */
  readonly rewind: boolean;
  readonly text: ICaptureText | null;
}

/** Les compteurs, rendus à chaque changement (et à la fin). */
export interface IEncoderStats {
  readonly frames: number;
  /** Images sautées, toutes causes ; dont `late` et `lost`, et `pipe` (canal direct, compté par le Worker) ; le reste : encodeur saturé ou relancé. */
  readonly dropped: number;
  /** Datées avant la précédente. */
  readonly late: number;
  /** Données à l'encodeur, jamais rendues. */
  readonly lost: number;
  readonly pipe: number;
  readonly repeated: number;
  readonly restarts: number;
  readonly cues: number;
  readonly videoCodec: string | null;
}

/** Ce que le cœur demande à la page : écrire (dans l'ordre), et dire. */
export interface IEncoderIo {
  write(bytes: Uint8Array): Promise<void>;
  writeAt(offset: number, bytes: Uint8Array): Promise<void>;
  segment(segment: IRecordedSegment): Promise<void>;
  close(): Promise<void>;
  stats(stats: IEncoderStats): void;
  restart(count: number): void;
  /** L'échec qui arrête la prise (le cœur s'est déjà arrêté). */
  fail(error: Error): void;
  /**
   * Dit au processeur de son de rendre son paquet entamé puis de se taire :
   * APRÈS que le cœur a fixé la fin (ce qui la suit n'est pas pris), ou
   * quand la prise échoue.
   */
  endAudio(): void;
}

export interface IEncoderCore {
  /** La trame du contexte où commence la prise : avant, rien n'est pris. */
  origin(frame: number): void;
  /** Une image, à `timestamp` (µs, temps de la prise) : le cœur la prend et la ferme. */
  frame(frame: VideoFrame, timestamp: number): void;
  /** Un message du processeur de son : un paquet, ou `"end"`. */
  packet(data: unknown): void;
  /** Une phrase validée par la page (`""` : la phrase en cours s'arrête). */
  cue(text: string, at: number, maxS: number): void;
  /**
   * Arrête à `end` (s) : attend le dernier paquet du processeur (1 s au
   * plus ; rien si le contexte ne tourne pas), vide les encodeurs, termine
   * le fichier. `CaptureError` `empty` : rien reçu.
   */
  stop(end: number, running: boolean): Promise<IEncoderStats>;
  /** Abandon (échec côté page) : tout est fermé, rien n'est plus écrit. */
  abort(): void;
}

/** La `description` d'une configuration, copiée (l'encodeur garde la sienne). */
const bytesOf = (
  s: AllowSharedBufferSource | undefined,
): Uint8Array | undefined =>
  s === undefined
    ? undefined
    : ArrayBuffer.isView(s)
      ? new Uint8Array(s.buffer, s.byteOffset, s.byteLength).slice()
      : new Uint8Array(s).slice();

/** Un paquet du processeur de prise. */
const isPacket = (
  v: unknown,
): v is { frame: number; data: Float32Array<ArrayBuffer> } =>
  v instanceof Object &&
  "data" in v &&
  v.data instanceof Float32Array &&
  v.data.buffer instanceof ArrayBuffer &&
  "frame" in v &&
  typeof v.frame === "number";

/**
 * Un cœur d'encodage, prêt : ses encodeurs configurés. Lève
 * `CaptureError` `unsupported` si un encodeur manque ici (un Worker sans
 * `AudioEncoder` : la page reprend alors sur place).
 */
export function createEncoderCore(
  start: IEncoderStart,
  io: IEncoderIo,
): IEncoderCore {
  if (
    typeof AudioEncoder === "undefined" ||
    (start.video !== null && typeof VideoEncoder === "undefined")
  )
    throw new CaptureError("unsupported");
  const { channels, sampleRate, settings } = start;
  const maxQueue = MAX_QUEUE;
  let originFrame = Infinity;
  // La taille CODÉE (celle des points de la source) et la taille AFFICHÉE :
  // une source anamorphosée (SD 720×576 affichée 1024×576) est codée à sa
  // taille, sa forme dite par le conteneur (`pasp`), jamais agrandie.
  const size =
    start.video === null
      ? null
      : { width: start.video.width, height: start.video.height };
  const display =
    start.video === null
      ? null
      : {
          width: start.video.displayWidth ?? start.video.width,
          height: start.video.displayHeight ?? start.video.height,
        };
  const anamorphic =
    size !== null &&
    display !== null &&
    (display.width !== size.width || display.height !== size.height);
  let failed: Error | null = null;
  /** L'échec, relu (un rappel peut l'avoir posé pendant une attente). */
  const broken = (): Error | null => failed;
  let stopFrame = Infinity;
  let ended: () => void = () => undefined;
  let videoCodec: string | null = null;
  let videoEncoder: VideoEncoder | null = null;
  // La cible, au bout de `io` : un fichier, ou des segments (D17).
  const muxer = start.segmented
    ? new Mp4Muxer(
        {
          segment: (s) => io.segment(s),
          close: () => io.close(),
        } satisfies ISegmentSink,
        settings,
      )
    : new Mp4Muxer(
        start.rewind
          ? ({
              write: (b) => io.write(b),
              writeAt: (o, b) => io.writeAt(o, b),
              close: () => io.close(),
            } satisfies IByteSink)
          : ({
              write: (b) => io.write(b),
              close: () => io.close(),
            } satisfies IByteSink),
        settings,
      );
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
  /** Les échantillons que la cible n'a pas encore pris, et leurs octets (celui en cours d'écriture compris). */
  let unwritten: ISample[] = [];
  let waitingBytes = 0;
  const last = { audio: -Infinity, video: -Infinity, text: 0 };
  // Image.
  let canvas: OffscreenCanvas | null = null;
  let lastFrameUs = -Infinity;
  let lastKeyUs = -Infinity;
  /** La description écrite en tête (`avcC`), en texte pour la comparer. */
  let avcc = "";
  /** Les encodeurs OUVERTS (remplacés qui finissent compris) ; pour l'image, l'instant de la dernière sortie (à défaut, de l'ouverture). */
  const live = new Map<AudioEncoder | VideoEncoder, number>();
  let restartMs = -Infinity;
  let restarts = 0;
  /** La dernière image donnée était RGB (dessinée) ; `null` : aucune encore. */
  let lastRgb: boolean | null = null;
  /** Encodeurs remplacés qui finissent de rendre : les sorties du neuf attendent derrière. */
  let draining = 0;
  const waiting: [EncodedVideoChunk, EncodedVideoChunkMetadata | undefined][] =
    [];
  let drained: Promise<unknown> = Promise.resolve();
  let held: Omit<ISample, "trackId" | "durationTicks"> | null = null;
  let frames = 0;
  let dropped = 0;
  let tooLate = 0;
  let lost = 0;
  /** Images données à l'encodeur : celles qu'il ne rend pas sont comptées perdues à l'arrêt. */
  let sent = 0;
  /** La dernière image donnée à l'encodeur (une copie, `clone` : sans recopie des pixels), et ses répétitions. */
  let lastImage: VideoFrame | null = null;
  /**
   * La dernière image recopiée en mémoire (`copyTo`), à la première reprise :
   * chaque reprise en est une image neuve, au même format et au même espace
   * de couleurs (l'encodeur garde sa description). Ni la même `VideoFrame`
   * ni sa copie (`clone`) enveloppée à une autre date : l'encodage de Safari
   * tombe (WebKit #335907) ; ni une toile : Chrome change de description.
   */
  let still: ((timestamp: number) => VideoFrame) | null = null;
  let copying: VideoFrame | null = null;
  let repeated = 0;
  // Phrases.
  let cue: { start: number; text: string; maxS: number } | null = null;
  let cues = 0;

  const stats = (): IEncoderStats => ({
    frames,
    dropped,
    late: tooLate,
    lost,
    pipe: 0,
    repeated,
    restarts,
    cues,
    videoCodec,
  });
  const tell = (): void => {
    io.stats(stats());
  };

  /** Ferme un encodeur : ce qu'il tient en file est rendu. */
  const shut = (encoder: AudioEncoder | VideoEncoder): void => {
    live.delete(encoder);
    if (encoder.state !== "closed") encoder.close();
  };
  const teardown = (): void => {
    live.forEach((_, encoder) => shut(encoder));
    lastImage?.close();
    lastImage = null;
    still = null;
    copying = null;
  };
  const fail = (error: Error): void => {
    if (failed !== null) return;
    failed = error;
    unwritten = [];
    teardown();
    ended();
    // Avant l'annonce : la page ferme alors le port du processeur, qui
    // tournerait (et posterait ses paquets) jusqu'à la fin du contexte.
    io.endAudio();
    io.fail(error);
  };

  /** Écrit le plus ancien échantillon en attente ; vidée par un échec, la file n'écrit plus rien. */
  const writeOldest = async (): Promise<void> => {
    const oldest = unwritten.shift();
    if (oldest === undefined) return;
    await muxer.write(oldest);
    waitingBytes -= oldest.data.length;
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
    unwritten.push({ ...sample, trackId: ids[kind] });
    waitingBytes += sample.data.length;
    if (waitingBytes > MAX_WAITING_BYTES)
      fail(new FormatError("limit", "mp4", waitingBytes));
    chain = chain.then(writeOldest).catch((e: unknown) => {
      fail(e instanceof Error ? e : new CaptureError("encoder"));
    });
  };

  /** L'en-tête s'écrit quand chaque encodeur a dit sa configuration. */
  const openMuxer = (): void => {
    if (ids !== null || audioTrack === null) return;
    if (start.video !== null && videoTrack === null) return;
    const audio = muxer.addTrack(audioTrack);
    const vid = videoTrack === null ? 0 : muxer.addTrack(videoTrack);
    const text =
      start.text === null
        ? 0
        : muxer.addTrack({
            // Sa langue et son nom ; le reste est réécrit après (`default` passe sans effet).
            ...start.text,
            kind: "text",
            codec: "tx3g",
            timescale: TEXT_SCALE,
            // `track_enabled` (ISO/IEC 14496-12 §8.3.2) : affichés par défaut.
            isDefault: start.text.default ?? false,
            webCodecs: false,
            role: { scheme: DASH_ROLE, value: start.text.role ?? "subtitle" },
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
      durationTicks: Math.round(((chunk.duration ?? 0) * audioScale) / 1e6),
      key: true,
      data,
    });
  };

  // ── Image ──
  const onVideoChunk = (
    chunk: EncodedVideoChunk,
    meta?: EncodedVideoChunkMetadata,
  ): void => {
    const config = meta?.decoderConfig;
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
          ...(anamorphic
            ? {
                displayAspectWidth: display.width,
                displayAspectHeight: display.height,
              }
            : {}),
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
    put("video", {
      ...held,
      durationTicks: Math.max(1, until - (held.dts ?? 0)),
    });
    held = null;
    frames++;
  };

  /** À l'encodeur : une image clé chaque seconde, et après un trou d'une seconde. */
  const send = (out: VideoFrame, timestamp: number): void => {
    const keyFrame = timestamp - lastKeyUs >= 1e6;
    if (keyFrame) lastKeyUs = timestamp;
    videoEncoder?.encode(out, { keyFrame });
    sent++;
    out.close();
  };

  /**
   * Aucune image (source muette ou débranchée) depuis {@link HOLD_S}
   * (`seconds` : le temps de la prise, maintenant) : la dernière image est
   * reprise. Encodeur saturé : rien (la relance a sa propre règle).
   */
  const hold = (seconds: number): void => {
    if (lastImage === null || videoEncoder === null) return;
    const timestamp = Math.round(seconds * 1e6);
    if (
      timestamp - lastFrameUs < HOLD_S * 1e6 ||
      videoEncoder.encodeQueueSize > maxQueue
    )
      return;
    if (still === null) {
      // La copie part ; la reprise suit, à un prochain appel, quand elle est
      // prête (une image neuve arrivée entre-temps l'annule).
      const from = lastImage;
      const { format, visibleRect: rect } = from;
      if (copying === from || format === null) return;
      copying = from;
      const data = new Uint8Array(from.allocationSize());
      from.copyTo(data).then(
        (layout) => {
          const init = {
            format,
            codedWidth: from.codedWidth,
            codedHeight: from.codedHeight,
            displayWidth: from.displayWidth,
            displayHeight: from.displayHeight,
            ...(rect === null ? {} : { visibleRect: rect }),
            colorSpace: from.colorSpace.toJSON(),
            layout,
          };
          if (lastImage === from)
            still = (t) => new VideoFrame(data, { ...init, timestamp: t });
        },
        () => undefined,
      );
      return;
    }
    lastFrameUs = timestamp;
    repeated++;
    send(still(timestamp), timestamp);
    tell();
  };

  /**
   * Un encodeur vidéo neuf, à la configuration de départ. Pendant qu'un
   * encodeur remplacé finit de rendre (`renew`), les sorties du neuf
   * attendent : la piste reste dans l'ordre. L'erreur d'un remplacé ne
   * relance rien (ses images non rendues sont comptées perdues à l'arrêt).
   */
  const openVideo = (config: VideoEncoderConfig): void => {
    const encoder: VideoEncoder = new VideoEncoder({
      output: (chunk, meta) => {
        live.set(encoder, performance.now());
        if (encoder === videoEncoder && draining > 0)
          waiting.push([chunk, meta]);
        else onVideoChunk(chunk, meta);
      },
      error: (e) => {
        if (encoder === videoEncoder) onVideoError(e);
      },
    });
    encoder.configure(config);
    live.set(encoder, performance.now());
    videoEncoder = encoder;
  };
  /** Cet encodeur n'a rien rendu depuis `STALL_MS`. */
  const stalled = (encoder: VideoEncoder): boolean =>
    performance.now() - (live.get(encoder) ?? 0) > STALL_MS;
  /**
   * Vide un encodeur, sans attendre sans fin un encodeur bloqué : celui qui
   * n'a rien rendu depuis `STALL_MS` est fermé (ses images sont comptées
   * perdues à l'arrêt) ; un encodeur lent, qui rend encore, ne l'est jamais.
   */
  const finish = async (encoder: VideoEncoder): Promise<void> => {
    live.set(encoder, performance.now());
    const timer = setInterval(() => {
      if (stalled(encoder)) shut(encoder);
    }, 1000);
    try {
      await encoder.flush();
    } catch (e) {
      // Une vraie panne l'a déjà remplacé (`onVideoError`) ; encore le
      // courant, il vient d'être fermé ici, et le fichier se termine.
      if (encoder !== videoEncoder) throw e;
    } finally {
      clearInterval(timer);
    }
  };
  /**
   * Une image YUV après une image RGB (le passage direct après un fondu
   * dessiné) : un encodeur NEUF la reçoit, l'ancien finit de rendre les
   * siennes. L'encodeur matériel de Chrome (macOS, VideoToolbox) qui a reçu
   * une image RGB garde son espace (sRGB, plage complète) et y convertit les
   * images YUV suivantes : le sous-noir est écrêté (PLUGE −2 %, Y 12 → 16),
   * alors que l'encodeur logiciel et Safari les gardent exactes — mesuré
   * (Chrome 159, bancs `subblack`, `subblackfix`, `bars`), crbug 598655800. Le
   * coût : une image clé à chaque passage du dessin au passage direct.
   */
  const renew = (): void => {
    const old = videoEncoder;
    if (old === null || start.video === null) return;
    draining++;
    openVideo(start.video);
    lastKeyUs = -Infinity;
    const retire = (): void => {
      shut(old);
      draining--;
      if (draining > 0) return;
      const ready = waiting.splice(0);
      if (failed === null) for (const [c, m] of ready) onVideoChunk(c, m);
    };
    drained = Promise.all([drained, finish(old).then(retire, retire)]);
  };
  /**
   * Relance l'encodeur vidéo : l'ancien est fermé (ses images en attente
   * sont comptées sautées), le neuf repart sur une image clé ; l'image tenue
   * dure jusqu'à la suivante, sans trou dans la piste.
   */
  const restart = (): void => {
    if (videoEncoder === null || start.video === null) return;
    dropped += videoEncoder.encodeQueueSize;
    // Déjà comptées : pas une seconde fois à l'arrêt.
    sent -= videoEncoder.encodeQueueSize;
    shut(videoEncoder);
    restartMs = performance.now();
    lastKeyUs = -Infinity;
    openVideo(start.video);
    restarts++;
    io.restart(restarts);
    tell();
  };
  /**
   * Une erreur de l'encodeur vidéo : relancé ; une nouvelle erreur moins de
   * `STALL_MS` après cette relance arrête la prise (`encoder`).
   */
  const onVideoError = (e: DOMException): void => {
    if (performance.now() - restartMs > STALL_MS) restart();
    else fail(new CaptureError("encoder", { cause: e }));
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
      [{ startTicks: last.text, endTicks: end, text }],
      last.text,
    ))
      put("text", sample);
    last.text = end;
  };
  /** La phrase en cours s'arrête à `at` (s), `maxS` au plus après son début. */
  const closeCue = (at: number): void => {
    if (cue === null) return;
    const { start: from, maxS, text } = cue;
    cue = null;
    writeText(Math.min(at, from + maxS), text);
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
    if (start.text === null) return;
    if (cue !== null && at >= cue.start + cue.maxS) closeCue(at);
    if (cue === null && at * TEXT_SCALE - last.text >= TEXT_SCALE)
      writeText(at);
  };

  // Les encodeurs, à la configuration choisie par la page.
  const audioEncoder = new AudioEncoder({
    output: onAudioChunk,
    error: (e) => fail(new CaptureError("encoder", { cause: e })),
  });
  audioEncoder.configure(start.audio);
  live.set(audioEncoder, 0);
  if (start.video !== null) openVideo(start.video);

  return {
    origin(frame) {
      originFrame = frame;
    },

    frame(frame, timestamp) {
      // Déjà prise, ou avant la précédente (une image répétée compte) :
      // perdue, et comptée — une prise ne perd rien en silence.
      if (
        failed !== null ||
        videoEncoder === null ||
        size === null ||
        timestamp <= lastFrameUs ||
        timestamp < 0
      ) {
        if (timestamp <= lastFrameUs) {
          dropped++;
          tooLate++;
        }
        frame.close();
        return;
      }
      // L'encodeur qui démarre (aucune sortie encore) n'en saute aucune ;
      // bloqué (rien rendu depuis `STALL_MS`, au départ compris : sa file,
      // et les images qu'elle tient ouvertes, grandiraient sans fin), il est
      // relancé.
      const stuck = stalled(videoEncoder);
      if (
        videoEncoder.encodeQueueSize > maxQueue &&
        (videoTrack !== null || stuck)
      ) {
        dropped++;
        frame.close();
        if (stuck) restart();
        tell();
        return;
      }
      lastFrameUs = timestamp;
      const { width, height } = size;
      const shown = display ?? size;
      let image: CanvasImageSource = frame;
      if (
        frame.displayWidth !== shown.width ||
        frame.displayHeight !== shown.height
      ) {
        // Une autre taille : l'`avcC` de la piste est écrit une fois, en tête —
        // l'image est mise au cadre de départ, proportions gardées, bandes
        // noires. Le cadre se calcule à la taille AFFICHÉE, puis se ramène aux
        // points codés (une source anamorphosée y est resserrée, comme elle).
        canvas ??= new OffscreenCanvas(width, height);
        const g = canvas.getContext("2d");
        if (g !== null) {
          const scale = Math.min(
            shown.width / frame.displayWidth,
            shown.height / frame.displayHeight,
          );
          const kx = width / shown.width;
          const ky = height / shown.height;
          const w = frame.displayWidth * scale * kx;
          const h = frame.displayHeight * scale * ky;
          g.fillStyle = "#000";
          g.fillRect(0, 0, width, height);
          g.drawImage(frame, (width - w) / 2, (height - h) / 2, w, h);
          image = canvas;
        }
      }
      const out = new VideoFrame(image, { timestamp });
      frame.close();
      // Les formats RGB de WebCodecs (`VideoPixelFormat`) : une image dessinée.
      const rgb = /^(RGB|BGR)/.test(out.format ?? "");
      if (lastRgb === true && !rgb) renew();
      lastRgb = rgb;
      lastImage?.close();
      lastImage = out.clone();
      still = null;
      copying = null;
      send(out, timestamp);
    },

    packet(data) {
      if (data === "end") {
        ended();
        return;
      }
      if (!isPacket(data) || broken() !== null) return;
      const { frame, data: samples } = data;
      const total = samples.length / channels;
      // Ce qui précède le départ ou suit l'arrêt n'est pas de la prise.
      const from = Math.max(0, originFrame - frame);
      const to = Math.min(total, stopFrame - frame);
      if (to <= from) return;
      const count = to - from;
      // Le paquet entier (le cas courant) : tel quel, sans recopie ; seuls
      // le premier et le dernier sont coupés.
      let out = samples;
      if (count !== total) {
        out = new Float32Array(count * channels);
        for (let c = 0; c < channels; c++)
          out.set(
            samples.subarray(c * total + from, c * total + to),
            c * count,
          );
      }
      const audio = new AudioData({
        format: "f32-planar",
        sampleRate,
        numberOfFrames: count,
        numberOfChannels: channels,
        timestamp: Math.round(
          ((frame + from - originFrame) * 1e6) / sampleRate,
        ),
        data: out,
      });
      audioEncoder.encode(audio);
      audio.close();
      // Le paquet bat la mesure (non bridé, fenêtre cachée comprise) :
      // l'image se répète au plus tard à son DÉBUT — un paquet est rendu
      // après avoir été calculé, jamais avant.
      if (stopFrame === Infinity)
        hold((frame + from - originFrame) / sampleRate);
    },

    cue(text, at, maxS) {
      if (failed !== null || start.text === null) return;
      // Une phrase validée par la page ne remonte pas derrière le vide déjà
      // écrit (la piste texte avance avec les autres).
      const from = Math.max(at, last.text / TEXT_SCALE);
      closeCue(from);
      if (text !== "") {
        // Le vide jusqu'au début de la phrase part tout de suite.
        writeText(from);
        cue = { start: from, text, maxS };
      }
      tell();
    },

    async stop(end, running) {
      if (failed !== null) throw failed;
      stopFrame = originFrame + Math.round(end * sampleRate);
      // Le processeur rend le paquet entamé, puis se tait.
      await new Promise<void>((resolve) => {
        ended = resolve;
        setTimeout(resolve, running ? 1000 : 0);
        io.endAudio();
      });
      try {
        await audioEncoder.flush();
        if (videoEncoder !== null) await finish(videoEncoder);
        // Les remplacés finissent ; les sorties du dernier, en attente, partent.
        await drained;
      } catch (e) {
        fail(e instanceof Error ? e : new CaptureError("encoder"));
      }
      const failure = broken();
      if (failure !== null) throw failure;
      release(Math.round(end * VIDEO_SCALE));
      // Données à l'encodeur, jamais rendues (un encodeur « temps réel » peut
      // en sauter) : perdues, comptées.
      lost = Math.max(0, sent - frames);
      dropped += lost;
      closeCue(end);
      teardown();
      if (ids === null) {
        await io.close();
        throw new CaptureError("empty");
      }
      await chain;
      const late = broken();
      if (late !== null) throw late;
      try {
        await muxer.finish();
      } catch (e) {
        const error =
          e instanceof Error ? e : new FormatError("state", "mp4", 0);
        fail(error);
        throw error;
      }
      tell();
      return stats();
    },

    abort() {
      failed ??= new CaptureError("state");
      unwritten = [];
      teardown();
      ended();
    },
  };
}

// ── Le passage entre fils ──

/** Une erreur, telle qu'elle passe d'un fil à l'autre (son code reste du contrat). */
export type SentError =
  | { readonly t: "capture"; readonly reason: CaptureReason }
  | {
      readonly t: "format";
      readonly reason: FormatReason;
      readonly format: ContainerFormat;
      readonly offset: number;
    }
  | { readonly t: "other"; readonly name: string; readonly message: string };

export const sendError = (e: unknown): SentError => {
  if (e instanceof CaptureError) return { t: "capture", reason: e.reason };
  if (e instanceof FormatError)
    return {
      t: "format",
      reason: e.reason,
      format: e.format,
      offset: e.offset,
    };
  return {
    t: "other",
    name: e instanceof Error ? e.name : "Error",
    message: e instanceof Error ? e.message : String(e),
  };
};

/** L'erreur refaite de l'autre côté : `CaptureError` et `FormatError` gardent leur code. */
export const readError = (e: SentError): Error => {
  if (e.t === "capture") return new CaptureError(e.reason);
  if (e.t === "format") return new FormatError(e.reason, e.format, e.offset);
  const error = new Error(e.message);
  error.name = e.name;
  return error;
};

/** La page → le Worker. */
export type ToEncoder =
  | {
      readonly t: "start";
      readonly start: IEncoderStart;
      /** Le canal du processeur de son. */
      readonly port: MessagePort;
    }
  | { readonly t: "origin"; readonly frame: number }
  | { readonly t: "frame"; readonly frame: VideoFrame; readonly ts: number }
  /**
   * Les images arrivent DROIT d'un autre fil par ce canal (`IFrameFeed.pipe`,
   * le Worker d'un mélangeur), datées en ms depuis l'époque Unix : l'instant
   * de la prise (s) est `at / 1000 + k`.
   */
  | { readonly t: "pipe"; readonly port: MessagePort; readonly k: number }
  /** `k` remesuré par la page (l'horloge du son dérive de celle du système). */
  | { readonly t: "clock"; readonly k: number }
  | { readonly t: "unpipe" }
  /** Un paquet arrivé par le port du nœud (avant que le canal ne soit pris). */
  | { readonly t: "packet"; readonly data: unknown }
  | {
      readonly t: "cue";
      readonly text: string;
      readonly at: number;
      readonly maxS: number;
    }
  | { readonly t: "stop"; readonly end: number; readonly running: boolean }
  | { readonly t: "abort" }
  | { readonly t: "ack"; readonly id: number; readonly error?: SentError };

/** Le Worker → la page. */
export type FromEncoder =
  | { readonly t: "ready" }
  /** Une image reçue (prise ou sautée) : la page en a une de moins en route. */
  | { readonly t: "took" }
  | { readonly t: "refused"; readonly error: SentError }
  | { readonly t: "write"; readonly id: number; readonly bytes: Uint8Array }
  | {
      readonly t: "writeAt";
      readonly id: number;
      readonly offset: number;
      readonly bytes: Uint8Array;
    }
  | {
      readonly t: "segment";
      readonly id: number;
      readonly segment: IRecordedSegment;
    }
  | { readonly t: "close"; readonly id: number }
  | { readonly t: "stats"; readonly stats: IEncoderStats }
  | { readonly t: "restart"; readonly count: number }
  | { readonly t: "fail"; readonly error: SentError }
  | { readonly t: "done"; readonly stats: IEncoderStats }
  | { readonly t: "stopped"; readonly error: SentError };

/** Un message étiqueté (le reste est de confiance : les deux bouts sont la lib). */
// oxlint-disable-next-line typescript/no-unnecessary-type-parameters -- `T` dit l'union à laquelle le message est rendu
export const tagged = <T extends { readonly t: string }>(v: unknown): v is T =>
  typeof v === "object" && v !== null && "t" in v && typeof v.t === "string";
