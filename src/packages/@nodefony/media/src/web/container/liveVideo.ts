/**
 * L'image d'un direct MSE décodée par la lib (ADR `0034-media-contrat.md`, D27).
 * Pourquoi : page cachée, Firefox ne rend presque plus l'image d'une `<video>`
 * (0,2 image/s, mesuré : `tests/tvImage.mjs`) ; une régie recouverte par une
 * autre fenêtre y perd son antenne (Chrome a `captureStream`, `fromVideo`). Le pendant de `openLiveAudio` : les
 * octets que le lecteur ajoute à son `SourceBuffer` (fMP4) sont relus ici,
 * décodés par WebCodecs (`videoLane`) et datés sur l'horloge de l'élément, qui
 * continue de donner le son et l'heure. Rien n'est téléchargé deux fois.
 *
 * Jamais pire que l'élément : tant que le décodage ne rend rien (ouverture,
 * flux refusé, erreurs répétées), l'image est celle de `fallback`.
 *
 * Les échantillons restent dans l'ordre de DÉCODAGE (celui du fichier) :
 * `LiveMp4Demuxer` les trie par instant d'affichage, ce qui convient au son
 * seulement. Un décodage part de la première image clé reçue (celle que le
 * serveur a réparée, ADR `0035-media-lecteur-generique.md`) ; après un saut, un vidage ou
 * une reprise, de la dernière clé avant l'instant de l'élément ; après une
 * erreur, de la suivante.
 *
 * Mémoire : l'image encodée d'avance du lecteur (son `maxBufferLength`), une
 * fois de plus ; et les images décodées de `videoLane`, bornées.
 */
import type { ISample, IVideoTrack } from "../../format/core/types";
import { bytesSource } from "../../format/core/window";
import { Mp4Demuxer } from "../../format/mp4/demux";
import type { IImageSource } from "../mixer/sources";
import { videoDecoderConfig, videoLane } from "./video";
import type { IVideoDecoderLike, IVideoLane } from "./video";
import { createWake } from "./wake";

/**
 * `opening` : rien de décodé, ou plus rien depuis {@link SILENT_MS} — l'image
 * de secours ; `error` : le décodage est abandonné jusqu'à `restart()`.
 */
export type LiveVideoState = "opening" | "playing" | "error" | "closed";

export interface ILiveVideoOptions {
  /** L'élément qui joue le flux : son horloge date les images. */
  readonly element: HTMLVideoElement;
  /** L'image tant que le décodage n'en donne pas (`fromVideo(element)`). */
  readonly fallback: IImageSource;
  /** Images décodées vivantes au plus (`videoLane`) ; 4 par défaut. */
  readonly maxFrames?: number;
  /** Pour le banc : un faux décodeur. */
  readonly decoder?: (init: VideoDecoderInit) => IVideoDecoderLike;
}

export interface ILiveVideo {
  /** À donner au mélangeur : la même pour toute la vie du pont. */
  readonly image: IImageSource;
  readonly state: LiveVideoState;
  /** Un ajout du lecteur à son `SourceBuffer`, avec son `timestampOffset`. Copié. */
  append(bytes: Uint8Array, offsetS?: number): void;
  /** `SourceBuffer.remove(fromS, toS)`, en instants de l'élément. */
  flush(fromS: number, toS: number): void;
  /** Une autre lecture commence (nouvelle instance du lecteur) : tout est oublié. */
  restart(): void;
  close(): void;
}

/** Image encodée donnée d'avance (s) : le décodeur n'en prend que ce qu'il montre. */
const AHEAD_S = 3;
/** Période du pilote (ms) : nourrir, juger, choisir l'image. */
const EVERY_MS = 100;
/** Sans image décodée depuis (ms), en lecture : celle de l'élément. */
const SILENT_MS = 1000;
/** Écart d'horloge au-delà duquel elle est reprise d'un coup (s) ; en deçà, lissée. */
const JUMP_S = 0.1;
/** Le décodeur a tant de retard (s) : il saute à la dernière image clé due. */
const LAG_S = 2;
/** Erreurs du décodeur tolérées par minute. */
const ERRORS_PER_MIN = 5;
/** Une image due a commencé depuis tant (s) au plus : 10 par seconde. */
const FRAME_S = 0.1;
/** Deux arrondis d'un même instant (s). */
const EPS_S = 1e-3;
/** `HTMLMediaElement.HAVE_FUTURE_DATA` (HTML §4.8.11.7). */
const HAVE_FUTURE_DATA = 3;

const isInit = (b: Uint8Array): boolean => {
  const type = String.fromCharCode(...b.subarray(4, 8));
  return type === "ftyp" || type === "moov";
};

interface IWaiting {
  readonly track: IVideoTrack;
  readonly sample: ISample;
  /** Instant d'affichage, et sa fin, sur l'élément (s). */
  readonly at: number;
  readonly end: number;
}

export function openLiveVideo(options: ILiveVideoOptions): ILiveVideo {
  const { element: el, fallback } = options;
  const make =
    options.decoder ??
    ((init: VideoDecoderInit): IVideoDecoderLike => new VideoDecoder(init));

  let state: LiveVideoState = "opening";
  let init: Uint8Array | null = null;
  let track: IVideoTrack | null = null;
  /** L'instant de l'élément (s) qui vaut 0 pour le décodeur. */
  let base: number | null = null;
  /**
   * Les échantillons reçus, dans l'ordre de décodage, depuis la dernière image
   * clé due (de quoi reprendre) ; `read` : le prochain à donner.
   */
  let queue: IWaiting[] = [];
  let read = 0;
  let lane: IVideoLane | null = null;
  let laneTrack: IVideoTrack | null = null;
  /** Fin de ce qui a été donné au décodeur (s de l'élément). */
  let laneEnd = -Infinity;
  /** Dernière image MONTRABLE rendue par le décodeur (`performance`, ms). */
  let lastOut = -Infinity;
  /** L'instant sur l'élément (s) de la dernière image rendue, montrable ou non. */
  let outS = -Infinity;
  let errors: number[] = [];
  let epoch = 0;
  let chain: Promise<unknown> = Promise.resolve();
  let out: {
    push: Parameters<IImageSource["start"]>[0];
    wants: Parameters<IImageSource["start"]>[1];
  } | null = null;
  let shown: IImageSource | null = null;
  /** Une reprise décode depuis l'image clé : ce qui précède (s) ne se montre pas. */
  let showFrom = -Infinity;
  /** La dernière date donnée au mélangeur (ms). */
  let lastAt = -Infinity;

  // ── L'horloge de l'élément, lissée ──
  let seenAt = performance.now();
  let seenS = el.currentTime;
  /** Le dernier instant lu hors d'un saut (s) : d'où part le suivant. */
  let playedS = seenS;
  const running = (): boolean =>
    !el.paused && !el.ended && !el.seeking && el.readyState >= HAVE_FUTURE_DATA;
  const mediaAt = (perfMs: number): number =>
    running()
      ? seenS + ((perfMs - seenAt) / 1000) * el.playbackRate
      : el.currentTime;
  const mediaNow = (): number => mediaAt(performance.now());
  const look = (): void => {
    const now = performance.now();
    const guess = mediaAt(now);
    const error = el.currentTime - guess;
    seenS = Math.abs(error) > JUMP_S ? el.currentTime : guess + error / 10;
    seenAt = now;
    if (!el.seeking) playedS = seenS;
  };

  // ── Le décodage ──
  const shut = (): void => {
    lane?.close();
    lane = laneTrack = null;
    laneEnd = outS = -Infinity;
  };
  const openLane = (t: IVideoTrack): void => {
    shut();
    const origin = base ?? 0;
    showFrom = mediaNow();
    laneTrack = t;
    lane = videoLane(t, videoDecoderConfig(t), {
      clock: (perfMs) => mediaAt(perfMs) - origin,
      running,
      ...(options.maxFrames === undefined
        ? {}
        : { maxFrames: options.maxFrames }),
      decoder: (handlers) =>
        make({
          output: (frame) => {
            outS = frame.timestamp / 1e6 + origin;
            // Le rattrapage depuis l'image clé ne se montre pas : le secours tient.
            if (outS >= showFrom - FRAME_S) lastOut = performance.now();
            handlers.output(frame);
          },
          error: handlers.error,
        }),
    });
    // Son minuteur bat dès maintenant : c'est lui qui voit qu'un décodeur garde
    // plus d'images qu'on ne lui en a donné, et lui en donne d'autres.
    lane.wake();
  };
  /** Le rang de la dernière image clé due à `t` ; −1 : aucune. */
  const keyBefore = (t: number): number => {
    let found = -1;
    for (let i = 0; i < queue.length; i++) {
      const x = queue.at(i);
      if (x?.sample.key !== true) continue;
      if (x.at > t + EPS_S) break;
      found = i;
    }
    return found;
  };
  /** Reprend à la dernière image clé due : celle qu'il faut montrer en dépend. */
  const rewind = (): void => {
    showFrom = mediaNow();
    read = Math.max(0, keyBefore(showFrom));
    lane?.reset();
    laneEnd = outS = lastOut = -Infinity;
  };
  /** Le décodeur a lâché : repartir de la prochaine image clé à montrer. */
  const recover = (): void => {
    shut();
    lastOut = -Infinity;
    const now = performance.now();
    errors = errors.filter((t) => now - t < 60_000);
    errors.push(now);
    if (errors.length > ERRORS_PER_MIN) {
      state = "error";
      queue = [];
      read = 0;
      return;
    }
    const t = mediaAt(now);
    while (read < queue.length) {
      const next = queue.at(read);
      if (next?.sample.key === true && next.at >= t) break;
      read++;
    }
  };
  const feed = (): void => {
    if ((lane?.failed ?? null) !== null) recover();
    const t = mediaNow();
    const key = keyBefore(t);
    if (out === null) {
      // Personne ne regarde : pas de décodeur, de quoi reprendre.
      if (lane !== null) shut();
      lastOut = -Infinity;
      read = Math.max(0, key);
    } else {
      if (key > read && t - (queue.at(read)?.at ?? t) > LAG_S) rewind();
      // Il décode plus lentement que le temps réel : comme une erreur, bornée.
      if (outS > -Infinity && running() && t - outS > LAG_S) recover();
      for (; read < queue.length; read++) {
        const next = queue.at(read);
        if (next === undefined) break;
        if (lane === null) {
          if (!next.sample.key) continue;
          openLane(next.track);
        } else if (laneTrack !== next.track) {
          // Une autre configuration : après la dernière image de celle-ci,
          // qui reste montrée jusqu'à la première de la nouvelle.
          lane.end();
          if (mediaNow() < laneEnd) break;
          openLane(next.track);
        }
        if (lane?.hungry(AHEAD_S) !== true) break;
        lane.submit(next.sample);
        laneEnd = Math.max(laneEnd, next.end);
      }
    }
    const past = Math.min(key, read);
    if (past > 0) {
      queue = queue.slice(past);
      read -= past;
    }
  };

  // ── L'image choisie : la décodée, sinon celle de l'élément ──
  const route = (): void => {
    const live =
      lane !== null &&
      lastOut > -Infinity &&
      (!running() || performance.now() - lastOut < SILENT_MS);
    if (state === "opening" || state === "playing")
      state = live ? "playing" : "opening";
    const next = out === null ? null : live ? (lane?.image ?? null) : fallback;
    if (next === shown) return;
    shown?.stop();
    shown = next;
    if (next === null || out === null) return;
    // D'une image à l'autre, jamais une date qui recule.
    const { push, wants } = out;
    const floor = lastAt;
    next.start((frame, at, contextS) => {
      if (
        next !== fallback &&
        frame.timestamp / 1e6 + (base ?? 0) < showFrom - FRAME_S
      ) {
        frame.close();
        return;
      }
      lastAt = at > floor ? at : floor + 1;
      push(frame, lastAt, contextS);
    }, wants);
  };
  const tick = (): void => {
    if (state === "closed") return;
    look();
    if (state !== "error") feed();
    route();
  };
  const changed = (): void => {
    tick();
    lane?.wake();
  };
  const seeked = (): void => {
    const from = playedS;
    look();
    // Un petit saut en avant : l'image est déjà décodée.
    const t = mediaNow();
    if (t < from - EPS_S || t > outS) rewind();
    changed();
  };

  // ── Les octets ──
  const samplesOf = async (
    bytes: Uint8Array,
    offsetS: number,
    head: Uint8Array,
    mine: IVideoTrack,
  ): Promise<IWaiting[]> => {
    const whole = new Uint8Array(head.length + bytes.length);
    whole.set(head);
    whole.set(bytes, head.length);
    const reader = new Mp4Demuxer(bytesSource(whole));
    const fresh: IWaiting[] = [];
    const start = mine.startTicks ?? 0;
    try {
      await reader.open();
      for await (const sample of reader.samples({ tracks: [mine.id] })) {
        const ticks = sample.pts ?? sample.dts;
        if (ticks === null) continue;
        const at = (ticks - start) / mine.timescale + offsetS;
        const end = at + sample.durationTicks / mine.timescale;
        fresh.push({ track: mine, sample, at, end });
      }
    } finally {
      await reader.close();
    }
    return fresh;
  };
  const videoOf = async (bytes: Uint8Array): Promise<IVideoTrack | null> => {
    const reader = new Mp4Demuxer(bytesSource(bytes));
    try {
      const { tracks } = await reader.open();
      return tracks.find((t) => t.kind === "video") ?? null;
    } finally {
      await reader.close();
    }
  };
  /**
   * `first` continue le groupe d'images en cours : pas une image clé, décodée
   * après la dernière reçue. Coupé là (un « part » LL-HLS, RFC 8216bis
   * §4.4.4.9), ses images B s'affichent avant la fin de ce qui précède : ce
   * n'est pas un recouvrement.
   */
  const follows = (first: IWaiting | undefined, shift: number): boolean => {
    const last = queue.at(-1);
    return (
      first !== undefined &&
      last !== undefined &&
      !first.sample.key &&
      first.track === last.track &&
      first.sample.dts !== null &&
      last.sample.dts !== null &&
      first.sample.dts + shift > last.sample.dts
    );
  };
  const take = async (
    bytes: Uint8Array,
    offsetS: number,
    mine: number,
  ): Promise<void> => {
    if (mine !== epoch || state === "error") return;
    if (isInit(bytes)) {
      const found = await videoOf(bytes);
      if (mine !== epoch || found === null) return;
      init = bytes;
      // La même configuration se poursuit dans le même décodeur.
      const same =
        track !== null &&
        track.id === found.id &&
        track.timescale === found.timescale &&
        track.startTicks === found.startTicks &&
        String(track.config.description) === String(found.config.description);
      if (!same) track = found;
      return;
    }
    if (init === null || track === null) return;
    const fresh = await samplesOf(bytes, offsetS, init, track);
    if (mine !== epoch || fresh.length === 0) return;
    let from = Infinity;
    for (const x of fresh) if (x.at < from) from = x.at;
    base ??= Math.floor(from);
    // Un ajout écrase ce qu'il recouvre (W3C MSE, « Coded Frame Processing »).
    // Ici, tout ce qui le suit aussi : le lecteur le redonne à la suite.
    const tail = Math.max(laneEnd, queue.at(-1)?.end ?? -Infinity);
    const shift = Math.round((offsetS - base) * track.timescale);
    if (from < tail - EPS_S && !follows(fresh.at(0), shift))
      forget(from, Infinity);
    for (const x of fresh) {
      const { sample } = x;
      queue.push({
        ...x,
        sample: {
          ...sample,
          pts: sample.pts === null ? null : sample.pts + shift,
          dts: sample.dts === null ? null : sample.dts + shift,
        },
      });
    }
    tick();
  };
  /** Retire ce qui n'est pas encore montré entre `fromS` et `toS`. */
  function forget(fromS: number, toS: number): void {
    if (toS <= mediaNow()) return;
    const before = queue.slice(0, read);
    const kept = (x: IWaiting): boolean => x.at < fromS || x.at >= toS;
    const gone = before.length - before.filter(kept).length;
    queue = queue.filter(kept);
    read -= gone;
    // Déjà donné au décodeur : il repart sans.
    if (fromS < laneEnd - EPS_S) rewind();
  }

  const EVENTS = ["playing", "pause", "waiting", "ratechange"];
  for (const e of EVENTS) el.addEventListener(e, changed);
  el.addEventListener("seeked", seeked);
  const beat = createWake(() => {
    beat.set(EVERY_MS);
    tick();
  });
  beat.set(EVERY_MS);

  return {
    image: {
      // Surveillée par le secours du mélangeur : un direct a toujours une image neuve.
      kind: "video",
      start(push, wants) {
        if (state === "closed") return;
        shown?.stop();
        shown = null;
        out = { push, wants };
        tick();
      },
      stop() {
        out = null;
        route();
      },
      refresh() {
        shown?.refresh?.();
      },
      suspended: () => shown === fallback && fallback.suspended?.() === true,
    },
    get state() {
      return state;
    },
    append(bytes, offsetS = 0) {
      if (state === "closed" || state === "error") return;
      const own = bytes.slice();
      const mine = epoch;
      // Un fragment illisible : le suivant repart.
      chain = chain.then(() => take(own, offsetS, mine)).catch(() => undefined);
    },
    flush(fromS, toS) {
      const mine = epoch;
      // Dans l'ordre des ajouts : ceux d'avant sont encore en lecture.
      chain = chain.then(() => {
        if (mine === epoch) forget(fromS, toS);
        return undefined;
      });
    },
    restart() {
      if (state === "closed") return;
      epoch++;
      shut();
      lastOut = -Infinity;
      init = track = base = null;
      queue = [];
      read = 0;
      errors = [];
      state = "opening";
      route();
    },
    close() {
      if (state === "closed") return;
      state = "closed";
      epoch++;
      beat.off();
      for (const e of EVENTS) el.removeEventListener(e, changed);
      el.removeEventListener("seeked", seeked);
      shown?.stop();
      shown = out = init = track = null;
      shut();
      queue = [];
    },
  };
}
