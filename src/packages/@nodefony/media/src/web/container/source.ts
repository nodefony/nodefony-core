/**
 * Un fichier comme source de la console (ADR `0034-media-contrat.md`, D15,
 * « Symbiose console ↔ conteneur ») : chaque piste audio d'un conteneur
 * devient un `AudioNode`, que l'application branche comme toute origine
 * « nœud » (`addChannel(id, { node, kind, label, layout })`). Le moteur de la
 * console n'en sait rien.
 *
 * - Démultiplexé par un `IDemuxer` (`Mp4Demuxer` par défaut), décodé par
 *   WebCodecs (`AudioDecoder`, W3C WebCodecs §3) sur le fil principal, par
 *   blocs : une fenêtre d'avance par piste (`aheadS`), jamais le fichier
 *   entier. Les blocs partent au processeur par `postMessage`, transférés
 *   (aucun `SharedArrayBuffer` : la page n'a pas à être isolée).
 * - UN `AudioWorklet` à N sorties lit toutes les pistes sur UN compteur de
 *   trames : 0 échantillon d'écart entre pistes, par construction.
 * - Le temps est celui de la PRÉSENTATION : l'amorçage dit par le fichier
 *   (liste de montage, ISO/IEC 14496-12 §8.6.6 ; `iTunSMPB`) est retiré ici,
 *   la fin (remplissage, durée de la piste) coupée ici. Ce que le décodeur a
 *   déjà retiré lui-même (le pré-saut d'Opus dans Chrome, mesuré) se lit au
 *   premier bloc rendu après chaque configuration.
 * - Le saut repart à la trame exacte : décodage depuis un point d'accès
 *   {@link PREROLL_S} plus tôt (RFC 7845 §4.6 : 80 ms au moins pour Opus),
 *   trames antérieures jetées.
 */
import type {
  IAudioTrack,
  IByteSource,
  IDemuxer,
  IMediaInfo,
  ISample,
  IVideoTrack,
  Speaker,
} from "../../format/core/types";
import { Mp4Demuxer } from "../../format/mp4/demux";
import type { ChannelLayout } from "../../model/types";
import { RAMP_TAU_S } from "../../model/units";
import { loadWorklet } from "../engine/worklets/loadWorklet";
import { blobByteSource } from "./bytes";
import { graphTimeAt } from "../engine/clock";
import type { IContainerVideo, IVideoDecoderConfig, IVideoLane } from "./video";
import {
  CONTAINER_PROCESSOR,
  containerWorkletSource,
  halfTaps,
} from "./container.worklet";
import type { IContainerTrackOptions } from "./container.worklet";

/**
 * Les refus d'une source — seul le code fait partie du contrat (D11) :
 * - `unsupported` : WebCodecs ou `AudioWorklet` absents, ou aucune piste
 *   audio que le navigateur sache décoder ;
 * - `decoder` : le décodeur a échoué en cours de lecture ;
 * - `state` : appel après `close()` ou après une erreur ;
 * - `limit` : pistes trop mal entrelacées (plus de {@link SKEW_S} s d'écart
 *   dans le fichier : il faudrait tout garder en mémoire).
 * Les refus du conteneur restent des `FormatError` (`seek` sur une source
 * qui ne se relit pas, `truncated`…).
 */
export type ContainerSourceReason =
  "unsupported" | "decoder" | "state" | "limit";

/**
 * Une source de conteneur refusée ou tombée. Lire `reason` ; la cause est dans
 * `cause`.
 */
export class ContainerSourceError extends Error {
  override readonly name = "ContainerSourceError";
  /** Le message n'est pas du contrat : le code seul ; l'erreur d'origine en `cause`. */
  constructor(
    readonly reason: ContainerSourceReason,
    options?: ErrorOptions,
  ) {
    super(reason, options);
  }
}

/**
 * `paused` → `play()` → `waiting` (données en route) ↔ `playing` → `ended` ;
 * `error`, `closed` : définitifs.
 */
export type ContainerSourceState =
  "paused" | "waiting" | "playing" | "ended" | "error" | "closed";

const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> =>
  typeof v === "object" && v !== null;

/** Une piste jouée : de quoi renseigner une tranche. */
export interface IContainerTrack {
  /** Identifiant de la piste dans le fichier. */
  readonly id: number;
  /** Le son de la piste, à brancher (`addChannel(id, { node, … })`). */
  readonly node: AudioNode;
  /** Le nom donné par le fichier, s'il en donne un. */
  readonly label?: string;
  /** La langue telle que le fichier la dit (ISO 639-2 d'un `mdhd`, BCP 47 ailleurs). */
  readonly language?: string;
  /**
   * `"mono"`, `"stereo"`, `"5.1"` ou `"7.1"` (6 ou 8 canaux dans l'ordre de
   * Chromium : une tranche multicanale, ADR D21), ou le nombre de canaux
   * d'un ordre inconnu (replié).
   */
  readonly layout: ChannelLayout;
  /** Canaux décodés. */
  readonly channels: number;
  /** Fréquence décodée, en Hz (avant rééchantillonnage vers le contexte). */
  readonly sampleRate: number;
  /** La chaîne RFC 6381 du fichier (`mp4a.40.2`, `opus`). */
  readonly codec: string;
  /**
   * `chromium` : les canaux du nœud sont dans l'ordre de Chromium (5.1 :
   * L R C LFE SL SR ; 7.1 : L R C LFE BL BR SL SR ; ADR D14) ; `unknown` :
   * ordre du décodeur, non établi — rendu tel quel, jamais deviné.
   */
  readonly order: "chromium" | "unknown";
  /** La piste telle que le conteneur la décrit. */
  readonly track: IAudioTrack;
}

/** Ce qu'il faut à {@link openContainerSource} ; seul `context` est requis. */
export interface IContainerSourceOptions {
  /** Le contexte de la console. */
  readonly context: BaseAudioContext;
  /** Fenêtre d'avance par piste, en s ; 2 par défaut. */
  readonly aheadS?: number | undefined;
  /**
   * L'avance à avoir pour partir, et pour repartir après un manque, en s ;
   * 0,125 par défaut, moins que `aheadS`. Un direct en demande plus : ce
   * qu'il n'a pas refait là, il ne le refera jamais.
   */
  readonly resumeS?: number | undefined;
  /** Les pistes à jouer (identifiants du fichier) ; toutes les pistes audio par défaut. */
  readonly tracks?: readonly number[] | undefined;
  /** Annule l'ouverture. */
  readonly signal?: AbortSignal | undefined;
  /** Le lecteur du conteneur ; `Mp4Demuxer` par défaut. */
  readonly demuxer?: ((source: IByteSource) => IDemuxer) | undefined;
  /**
   * Lire aussi l'image (la première piste vidéo que WebCodecs décode) : elle
   * sort en `video`, sur l'horloge du son. `false` par défaut : une source
   * son seul ne lit pas un octet d'image.
   */
  readonly video?: boolean | undefined;
  /** Images décodées d'avance au plus (`video`) ; 4 par défaut. */
  readonly videoFrames?: number | undefined;
}

/** Les événements d'une source. */
export interface IContainerSourceEvents {
  /** Le nouvel état. */
  readonly state: ContainerSourceState;
  /** L'échec qui a fermé la lecture. */
  readonly error: Error;
}

/**
 * Un fichier ouvert : ses pistes son, son image, et de quoi lire, mettre en
 * pause et se déplacer à l'échantillon près.
 */
export interface IContainerSource {
  /** Ce que dit le conteneur : pistes, durée, étiquettes. */
  readonly info: IMediaInfo;
  /** Les pistes jouées, dans l'ordre du fichier. */
  readonly tracks: readonly IContainerTrack[];
  /** Les pistes audio écartées : codec hors WebCodecs, ou refusé par ce navigateur. */
  readonly skipped: readonly number[];
  /** L'image du fichier (`video: true`), sur l'horloge du son ; `null` sinon. */
  readonly video: IContainerVideo | null;
  /** Durée, en s ; `null` si le fichier ne la dit pas. */
  readonly durationS: number | null;
  /**
   * La fin de la présentation (s, temps du fichier ; ADR D18, point 6) : la
   * dernière image montrée plus sa durée (`IVideoTrack.endS`), bornée par la
   * fin de l'horloge — le son le plus long, qui mène : après lui, plus rien
   * n'avance. Sans image : la fin du son. `null` : inconnue. Ce sur quoi une
   * sortie calée finit, plutôt que `durationS` (celle du film).
   */
  readonly endS: number | null;
  /** Où en est la lecture. */
  readonly state: ContainerSourceState;
  /** L'instant de lecture, en s : `timeAt(context.currentTime)`. */
  readonly positionS: number;
  /** Secondes décodées d'avance (la piste la moins servie). */
  readonly buffered: number;
  /**
   * L'horloge commune : l'instant du fichier (s) joué à l'instant `contextTime`
   * du contexte — ce sur quoi une image se calera.
   */
  timeAt(contextTime: number): number;
  /**
   * L'inverse : l'instant du contexte (s) où l'instant `seconds` du fichier
   * joue, tant que l'horloge court ; NaN sinon (arrêt, attente de données,
   * saut en cours — l'état peut dire encore « playing » pendant un saut).
   * Ce sur quoi dater un geste calé sur le fichier.
   */
  contextTimeAt(seconds: number): number;
  /**
   * Lit (après la fin : depuis le début). Fondu d'entrée, τ = 10 ms (D5).
   * `atContextTime` : À cet instant du contexte (s), à l'échantillon près
   * (ADR D18) si les données sont là, sinon dès qu'elles le sont — un départ
   * programmé, qui ne dépend plus du temps de décodage ; sans : dès que les
   * données sont là.
   */
  play(atContextTime?: number): void;
  /** Fondu de sortie (8 τ ≈ 80 ms), puis arrêt. */
  pause(): void;
  /**
   * Repart à `seconds`, arrondi à la trame du contexte, qu'il rend. Fondu de
   * sortie, saut, fondu d'entrée une fois les données là ; la lecture
   * reprend si elle était en cours.
   */
  seek(seconds: number): Promise<number>;
  /** Arrête tout : nœuds débranchés, décodeurs et lecteur fermés. */
  close(): Promise<void>;
  /** Rend de quoi se désabonner. */
  on<K extends keyof IContainerSourceEvents>(
    type: K,
    listener: (value: IContainerSourceEvents[K]) => void,
  ): () => void;
}

/** Décodage commencé cette durée avant l'instant visé (s). */
export const PREROLL_S = 0.2;
/** Écart toléré entre pistes dans le fichier, au-delà de la fenêtre (s). */
export const SKEW_S = 30;

export { blobByteSource };

const CHROMIUM = new Map<number, readonly Speaker[]>([
  [6, ["FL", "FR", "FC", "LFE", "SL", "SR"]],
  [8, ["FL", "FR", "FC", "LFE", "BL", "BR", "SL", "SR"]],
]);

/**
 * L'ordre des canaux à la sortie du décodeur, et la permutation qui le mène à
 * celui de Chromium (`perm[c]` : canal décodé à placer en `c`) :
 * - 1 ou 2 canaux : rien à faire ;
 * - FLAC et PCM : le décodeur rend l'ordre du conteneur (mesuré, Chrome 158) ;
 *   réordonné par la table du conteneur (`channelOrder` : RFC 9639 §9.1.3,
 *   `chnl` d'ISO/IEC 23003-5), en 5.1 la paire d'ambiance `BL BR` ou
 *   `SL SR` sur les canaux 4 et 5 (une seule paire, ITU-R BS.775) ;
 * - Opus et AAC en 5.1 et 7.1 : le décodeur de Chrome rend DÉJÀ l'ordre de
 *   Chromium (mesuré, Chrome 158 : Opus ne suit plus l'ordre Vorbis du
 *   fichier, AAC pas celui de sa configuration de canaux) — rien à faire ;
 * - tout le reste : `unknown`, rendu tel quel.
 */
export function decodedOrder(track: IAudioTrack): {
  order: "chromium" | "unknown";
  perm: number[] | null;
} {
  const { codec, numberOfChannels: n } = track.config;
  const target = CHROMIUM.get(n);
  if (n <= 2) return { order: "chromium", perm: null };
  if (target === undefined) return { order: "unknown", perm: null };
  if (codec === "opus" || codec.startsWith("mp4a.40."))
    return { order: "chromium", perm: null };
  const from = track.channelOrder;
  if ((codec === "flac" || codec.startsWith("pcm-")) && from?.length === n) {
    const pair = (s: Speaker): Speaker =>
      n === 6 ? (s === "BL" ? "SL" : s === "BR" ? "SR" : s) : s;
    const perm = target.map((s) => from.map(pair).indexOf(s));
    if (perm.every((p, i) => p >= 0 && perm.indexOf(p) === i))
      return { order: "chromium", perm };
  }
  return { order: "unknown", perm: null };
}

interface IState {
  readonly t: IAudioTrack;
  readonly k: number;
  readonly cfg: AudioDecoderConfig;
  readonly order: "chromium" | "unknown";
  readonly perm: number[] | null;
  dec: AudioDecoder | null;
  rate: number;
  channels: number;
  half: number;
  /** Amorçage, en trames décodées : trame du média = trame présentée + `prim`. */
  prim: number;
  /** Fin déclarée (trame présentée) ; `Infinity` si inconnue. */
  last: number;
  /** Premier morceau depuis la configuration : [pts, durée] en ticks. */
  first: [number, number] | null;
  /** Trame du média du prochain bloc décodé. */
  next: number | null;
  /** Trames présentées : jetées avant `from` ; soumises, décodées, envoyées jusqu'à. */
  from: number;
  queued: number;
  got: number;
  start: number;
  outputs: number;
  cap: number;
  pending: [number, Float32Array][];
  /** Fin à envoyer une fois `pending` vidé. */
  endAt: number | null;
}

/**
 * Ouvre un fichier comme source de la console : lit l'en-tête, prépare un
 * décodeur par piste audio, décode la première fenêtre, charge le processeur.
 * Rien ne sonne avant `play()`, ni tant que les nœuds ne mènent pas à la
 * destination du contexte.
 *
 * @throws ContainerSourceError `unsupported` ; FormatError du conteneur
 */
export async function openContainerSource(
  source: IByteSource | Blob,
  options: IContainerSourceOptions,
): Promise<IContainerSource> {
  const ctx = options.context;
  if (
    typeof AudioDecoder === "undefined" ||
    typeof AudioWorkletNode === "undefined"
  )
    throw new ContainerSourceError("unsupported");
  const R = ctx.sampleRate;
  const aheadS = options.aheadS ?? 2;
  const bytes = source instanceof Blob ? blobByteSource(source) : source;
  const demuxer = (options.demuxer ?? ((s) => new Mp4Demuxer(s)))(bytes);
  const signal = options.signal;
  const info = await demuxer.open(signal);
  const skipped: number[] = [];
  const states: IState[] = [];
  for (const t of info.tracks) {
    if (t.kind !== "audio" || options.tracks?.includes(t.id) === false)
      continue;
    const { codec, sampleRate, numberOfChannels, description } = t.config;
    const cfg: AudioDecoderConfig = {
      codec,
      sampleRate,
      numberOfChannels,
      ...(description === undefined ? {} : { description }),
    };
    const ok =
      t.webCodecs &&
      (await AudioDecoder.isConfigSupported(cfg).catch(() => null))
        ?.supported === true;
    if (!ok) {
      skipped.push(t.id);
      continue;
    }
    const half = halfTaps(sampleRate, R);
    states.push({
      t,
      k: states.length,
      cfg,
      ...decodedOrder(t),
      dec: null,
      rate: sampleRate,
      channels: numberOfChannels,
      half,
      prim: 0,
      last: Infinity,
      first: null,
      next: null,
      from: 0,
      queued: 0,
      got: 0,
      start: 0,
      outputs: 0,
      cap: 0,
      pending: [],
      endAt: null,
    });
  }
  if (states.length === 0) {
    await demuxer.close();
    throw new ContainerSourceError("unsupported");
  }

  // L'image, si on la demande et que WebCodecs la décode ; sinon la piste est sautée.
  let videoTrack: IVideoTrack | null = null;
  let videoCfg: IVideoDecoderConfig | null = null;
  // Chargé seulement si l'on demande l'image : une source son seul ne paie
  // pas un octet de ce code (budget de l'entrée, D13).
  const lane =
    options.video === true && typeof VideoDecoder !== "undefined"
      ? await import("./video")
      : null;
  if (lane !== null)
    for (const t of info.tracks) {
      if (t.kind !== "video" || options.tracks?.includes(t.id) === false)
        continue;
      const cfg = lane.videoDecoderConfig(t);
      if (t.webCodecs && (await lane.decodesVideo(cfg))) {
        videoTrack = t;
        videoCfg = cfg;
        break;
      }
      skipped.push(t.id);
    }

  let state: ContainerSourceState = "paused";
  let node: AudioWorkletNode | null = null;
  let epoch = 0;
  let acked = true;
  let want = false;
  let anchor = { n: 0, at: 0, run: false };
  let eof = false;
  let flushed = false;
  let request: [number, (n: number) => void, (e: unknown) => void][] = [];
  let wake: (() => void) | null = null;
  let failure: Error | null = null;
  const listeners: {
    [K in keyof IContainerSourceEvents]: Set<
      (value: IContainerSourceEvents[K]) => void
    >;
  } = { state: new Set(), error: new Set() };
  const ids = states.map((s) => s.t.id);
  const videoId = videoTrack?.id ?? -1;
  if (videoTrack !== null) ids.push(videoTrack.id);
  const timeAt = (contextTime: number): number => {
    const ahead = anchor.run ? Math.max(0, contextTime * R - anchor.at) : 0;
    return (anchor.n + ahead) / R;
  };
  const video: IVideoLane | null =
    videoTrack === null || videoCfg === null || lane === null
      ? null
      : lane.videoLane(videoTrack, videoCfg, {
          clock: (perfMs) => timeAt(graphTimeAt(ctx, perfMs)),
          running: () => anchor.run,
          contextAt: (seconds) => handle.contextTimeAt(seconds),
          ...(options.videoFrames === undefined
            ? {}
            : { maxFrames: options.videoFrames }),
        });
  const byId = new Map(states.map((s) => [s.t.id, s]));
  let it = demuxer.samples({ tracks: ids, ...(signal ? { signal } : {}) });

  const emit = <K extends keyof IContainerSourceEvents>(
    type: K,
    value: IContainerSourceEvents[K],
  ): void => {
    for (const f of listeners[type]) f(value);
  };
  const setState = (next: ContainerSourceState): void => {
    if (next === state || state === "closed" || state === "error") return;
    state = next;
    emit("state", next);
  };
  const poke = (): void => {
    const w = wake;
    wake = null;
    w?.();
  };
  const post = (message: object, transfer: Transferable[] = []): void =>
    node?.port.postMessage(message, transfer);
  const frames = (s: IState, ticks: number): number =>
    Math.round((ticks * s.rate) / s.t.timescale);
  /** Amorçage, fin et rayon du filtre, à la fréquence décodée. */
  const timing = (s: IState): void => {
    const scale = s.rate / s.cfg.sampleRate;
    const delay = s.t.delay;
    s.prim = Math.round((delay?.primingFrames ?? 0) * scale);
    s.last =
      s.t.durationTicks === null
        ? Infinity
        : frames(s, s.t.durationTicks) -
          s.prim -
          Math.round((delay?.paddingFrames ?? 0) * scale);
    s.half = halfTaps(s.rate, R);
  };
  const fail = (e: unknown): void => {
    if (state === "closed" || state === "error") return;
    failure = e instanceof Error ? e : new ContainerSourceError("decoder");
    for (const s of states) if (s.dec?.state !== "closed") s.dec?.close();
    video?.close();
    post({ t: "stop" });
    for (const [, , reject] of request.splice(0)) reject(failure);
    setState("error");
    emit("error", failure);
    poke();
  };
  /** Envoie au processeur ce que son anneau peut prendre, puis la fin. */
  const send = (s: IState): void => {
    if (node === null || !acked) return;
    for (let b = s.pending.at(0); b; b = s.pending.at(0)) {
      const end = b[0] + b[1].length / s.channels;
      if (end - s.start > s.cap) return;
      s.pending.shift();
      post({ t: "data", k: s.k, at: b[0], d: b[1], e: epoch }, [b[1].buffer]);
    }
    if (s.endAt !== null) {
      post({ t: "end", k: s.k, at: s.endAt, e: epoch });
      s.endAt = null;
    }
  };
  const decoder = (s: IState): AudioDecoder => {
    const mine = epoch;
    const dec = new AudioDecoder({
      output: (a) => {
        try {
          if (mine !== epoch) return;
          if (s.outputs++ === 0 && node === null) {
            s.rate = a.sampleRate;
            s.channels = a.numberOfChannels;
            timing(s);
          }
          if (a.sampleRate !== s.rate || a.numberOfChannels !== s.channels)
            throw new ContainerSourceError("unsupported");
          const n = a.numberOfFrames;
          // Premier bloc : ce que le décodeur a retiré lui-même du premier
          // morceau (le pré-saut d'Opus dans Chrome) se lit ici.
          const [pts, dur] = s.first ?? [0, 0];
          const media =
            s.next ?? frames(s, pts) + Math.max(0, frames(s, dur) - n);
          s.next = media + n;
          const at = media - s.prim;
          const lo = Math.max(at, s.from);
          const hi = Math.min(at + n, s.last);
          if (hi > lo) {
            const len = hi - lo;
            const d = new Float32Array(s.channels * len);
            for (let c = 0; c < s.channels; c++)
              a.copyTo(d.subarray(c * len, (c + 1) * len), {
                planeIndex: s.perm?.[c] ?? c,
                format: "f32-planar",
                frameOffset: lo - at,
                frameCount: len,
              });
            s.pending.push([lo, d]);
            s.got = hi;
          }
          send(s);
          poke();
        } catch (e) {
          fail(e);
        } finally {
          a.close();
        }
      },
      error: (e) => fail(new ContainerSourceError("decoder", { cause: e })),
    });
    dec.configure(s.cfg);
    return dec;
  };
  for (const s of states) {
    timing(s);
    s.dec = decoder(s);
  }

  const needMore = (): boolean => {
    for (const s of states)
      if (s.queued - s.start > (aheadS + SKEW_S) * s.rate)
        throw new ContainerSourceError("limit");
    return (
      states.some(
        (s) => s.queued < s.last && s.queued - s.start < aheadS * s.rate,
      ) ||
      (video?.hungry(aheadS) ?? false)
    );
  };
  const submit = (sample: ISample): void => {
    if (sample.trackId === videoId) {
      video?.submit(sample);
      return;
    }
    const s = byId.get(sample.trackId);
    if (s?.dec == null) return;
    const pts = sample.pts ?? sample.dts ?? 0;
    s.first ??= [pts, sample.durationTicks];
    s.queued = Math.max(
      s.queued,
      frames(s, pts + sample.durationTicks) - s.prim,
    );
    s.dec.decode(
      new EncodedAudioChunk({
        type: sample.key ? "key" : "delta",
        timestamp: Math.round((pts * 1e6) / s.t.timescale),
        duration: Math.round((sample.durationTicks * 1e6) / s.t.timescale),
        data: sample.data,
      }),
    );
  };
  const reseek = async (seconds: number): Promise<number> => {
    // D'abord le lecteur : une source qui ne se relit pas refuse ici, rien
    // n'a changé.
    await demuxer.seek(Math.max(0, seconds - PREROLL_S), signal);
    epoch++;
    const n = Math.round(seconds * R);
    acked = node === null;
    post({ t: "seek", n, e: epoch });
    anchor = { n, at: 0, run: false };
    for (const s of states) {
      s.dec?.close();
      s.from = Math.max(0, Math.floor((n * s.rate) / R) - s.half + 1);
      s.queued = s.got = s.start = s.from;
      s.first = s.next = s.endAt = null;
      s.pending = [];
      s.dec = decoder(s);
    }
    video?.reset();
    it = demuxer.samples({ tracks: ids, ...(signal ? { signal } : {}) });
    eof = flushed = false;
    return n / R;
  };

  // Le fil de lecture : seul à toucher au lecteur et aux décodeurs, d'un
  // échantillon à l'autre — un saut attend son tour, jamais au milieu.
  const loop = async (): Promise<void> => {
    try {
      for (;;) {
        if (state === "closed" || state === "error") return;
        const asked = request.shift();
        if (asked !== undefined) {
          try {
            asked[1](await reseek(asked[0]));
            video?.wake();
          } catch (e) {
            asked[2](e);
          }
          continue;
        }
        if (!eof && needMore()) {
          const r = await it.next();
          if (request.length > 0) continue;
          if (r.done === true) {
            eof = true;
            video?.end();
          } else submit(r.value);
          continue;
        }
        if (eof && !flushed) {
          flushed = true;
          const mine = epoch;
          await Promise.all(
            states.map((s) => s.dec?.flush() ?? Promise.resolve()),
          );
          if (mine === epoch)
            for (const s of states) {
              s.endAt = Math.max(
                s.from,
                Math.min(s.last, (s.next ?? s.from + s.prim) - s.prim),
              );
              send(s);
            }
          continue;
        }
        await new Promise<void>((resolve) => (wake = resolve));
      }
    } catch (e) {
      if (state !== "closed") fail(e);
    }
  };
  void loop();

  // La première fenêtre décodée : la fréquence et les canaux que rend le
  // décodeur (un AAC HE peut doubler la fréquence annoncée) fixent le processeur.
  // Une piste qui a reçu un morceau attend son premier bloc ; une piste
  // sans morceau encore garde ce que dit le conteneur.
  // (Lus par fonctions : le fil de lecture les change entre deux attentes.)
  const failed = (): Error | null => failure;
  const filling = (): boolean =>
    !flushed &&
    (needMore() || states.some((s) => s.outputs === 0 && s.first !== null));
  while (failed() === null && filling())
    await new Promise((resolve) => setTimeout(resolve, 5));
  try {
    const early = failed();
    if (early !== null) throw early;
    await loadWorklet(
      ctx,
      CONTAINER_PROCESSOR,
      containerWorkletSource,
      () => new URL("./container.processor.ts", import.meta.url),
    );
  } catch (e) {
    fail(new ContainerSourceError("unsupported", { cause: e }));
    await demuxer.close();
    throw failed() ?? new ContainerSourceError("unsupported", { cause: e });
  }
  for (const s of states) s.cap = Math.ceil((aheadS + 1) * s.rate);
  node = new AudioWorkletNode(ctx, CONTAINER_PROCESSOR, {
    numberOfInputs: 0,
    numberOfOutputs: states.length,
    outputChannelCount: states.map((s) => s.channels),
    processorOptions: {
      tracks: states.map((s) => ({
        channels: s.channels,
        sampleRate: s.rate,
        capacity: s.cap,
      })) satisfies readonly IContainerTrackOptions[],
      tau: RAMP_TAU_S,
      again: (options.resumeS ?? 0.125) * R,
    },
  });
  const worklet = node;
  worklet.onprocessorerror = () => fail(new ContainerSourceError("decoder"));
  // oxlint-disable-next-line unicorn/prefer-add-event-listener -- `onmessage` démarre le port ; `addEventListener` demanderait `start()`
  worklet.port.onmessage = (e: MessageEvent<unknown>) => {
    const v = e.data;
    if (!isRecord(v) || v.e !== epoch) return;
    if (v.t === "ended") {
      want = false;
      setState("ended");
      return;
    }
    if (v.t === "seeked") acked = true;
    if (v.t === "pos" && typeof v.n === "number" && typeof v.at === "number") {
      const was = anchor.run;
      anchor = { n: v.n, at: v.at, run: v.run === true };
      if (was !== anchor.run) video?.wake();
      const starts = Array.isArray(v.s) ? v.s : [];
      states.forEach((s, i) => {
        const at: unknown = starts[i];
        if (typeof at === "number") s.start = at;
      });
      if (state !== "ended")
        setState(want ? (anchor.run ? "playing" : "waiting") : "paused");
    }
    for (const s of states) send(s);
    poke();
  };
  const tracks: IContainerTrack[] = states.map((s) => {
    const out = ctx.createGain();
    worklet.connect(out, s.k);
    const { label, language } = s.t;
    return {
      id: s.t.id,
      node: out,
      ...(label === undefined ? {} : { label }),
      ...(language === undefined ? {} : { language }),
      // Un ordre ÉTABLI (celui de Chromium) se NOMME : la console en fait une
      // tranche multicanale (ADR D21, point 1) ; un ordre inconnu reste un
      // nombre de canaux, replié.
      layout:
        s.channels === 1
          ? "mono"
          : s.channels === 2
            ? "stereo"
            : s.order === "chromium" && s.channels === 6
              ? "5.1"
              : s.order === "chromium" && s.channels === 8
                ? "7.1"
                : s.channels,
      channels: s.channels,
      sampleRate: s.rate,
      codec: s.cfg.codec,
      order: s.order,
      track: s.t,
    };
  });
  for (const s of states) send(s);
  signal?.addEventListener("abort", () => void handle.close(), { once: true });

  const alive = (): void => {
    if (state === "closed" || state === "error")
      throw new ContainerSourceError("state", { cause: failure });
  };
  const lasts = states.map((s) => s.last / s.rate);
  const clockEnd = Math.max(...lasts);
  const shownEnd = videoTrack?.endS;
  const handle: IContainerSource = {
    info,
    tracks,
    skipped,
    video,
    durationS:
      info.durationS ??
      (lasts.every(Number.isFinite) ? Math.max(...lasts) : null),
    endS:
      video === null
        ? Number.isFinite(clockEnd)
          ? clockEnd
          : null
        : shownEnd === undefined
          ? null
          : Math.min(shownEnd, clockEnd),
    get state() {
      return state;
    },
    get positionS() {
      return handle.timeAt(ctx.currentTime);
    },
    get buffered() {
      return Math.max(
        0,
        Math.min(...states.map((s) => (s.got - s.start) / s.rate)),
      );
    },
    timeAt,
    contextTimeAt(seconds) {
      return anchor.run ? (anchor.at + seconds * R - anchor.n) / R : Number.NaN;
    },
    play(atContextTime) {
      alive();
      want = true;
      const go = {
        t: "play",
        ...(atContextTime === undefined
          ? {}
          : { at: Math.round(atContextTime * R) }),
      };
      if (state === "ended") void handle.seek(0).then(() => post(go), fail);
      else post(go);
      setState(anchor.run ? "playing" : "waiting");
    },
    pause() {
      alive();
      want = false;
      post({ t: "pause" });
      if (state !== "ended") setState("paused");
    },
    seek(seconds) {
      alive();
      if (!(seconds >= 0)) return Promise.reject(new RangeError("seek"));
      if (state === "ended") setState("paused");
      const done = new Promise<number>((resolve, reject) =>
        request.push([seconds, resolve, reject]),
      );
      poke();
      return done;
    },
    async close() {
      if (state === "closed") return;
      state = "closed";
      post({ t: "stop" });
      // Un port qui écoute garde tout ce que son écouteur atteint.
      worklet.port.close();
      worklet.disconnect();
      for (const t of tracks) t.node.disconnect();
      for (const s of states) if (s.dec?.state !== "closed") s.dec?.close();
      video?.close();
      for (const [, , reject] of request.splice(0))
        reject(new ContainerSourceError("state"));
      poke();
      await demuxer.close();
      emit("state", "closed");
      listeners.state.clear();
      listeners.error.clear();
    },
    on(type, listener) {
      const set = listeners[type];
      set.add(listener);
      return () => set.delete(listener);
    },
  };
  return handle;
}
