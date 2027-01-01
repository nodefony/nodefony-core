/**
 * Un direct en MP4 fragmenté lu au fil de ses AJOUTS, tels qu'un lecteur MSE
 * les donne à son `SourceBuffer` : un segment d'initialisation (`ftyp` +
 * `moov`), puis des fragments (`moof` + `mdat`, ISO/IEC 14496-12 §8.8), chacun
 * avec le décalage que le lecteur applique (`timestampOffset`, W3C Media
 * Source Extensions §3.5.8 : instant de présentation = instant de
 * l'échantillon + décalage). Les instants rendus sont donc ceux de
 * l'ÉLÉMENT, moins une origine fixe ({@link LiveMp4Demuxer.base}) : une
 * lecture qui commence près de 0, même au bout de plusieurs heures de direct.
 *
 * Ce que le lecteur fait du direct, il le fait comme MSE :
 * - un fragment qui recouvre des échantillons déjà reçus les REMPLACE (MSE
 *   §3.5.8, « coded frame processing » : un ajout écrase ce qu'il recouvre) ;
 * - `flush` retire une plage, comme `SourceBuffer.remove()` ;
 * - la liste de montage et l'amorçage du `moov` ne sont PAS appliqués (MSE ne
 *   les applique pas à la présentation [NV : comportement des navigateurs non
 *   mesuré ici] ; hls.js n'en écrit pas) : `delay` vaut `null`.
 * - ce qui a plus de `retainS` secondes de retard sur l'endroit JOUÉ
 *   (`playedS`) est oublié, jamais ce qui reste à jouer : un lecteur prend
 *   l'avance qu'il veut, et c'est elle qui borne la mémoire. Sans `playedS`,
 *   le retard se compte du plus récent.
 *
 * `samples()` attend les ajouts : l'itération ne finit qu'à `close()`.
 * Aucun accès au DOM : le même code tourne sous Node.
 */
import { FormatError } from "../core/error";
import type {
  IDemuxer,
  IFormatLimits,
  IMediaInfo,
  ISample,
  ITrack,
} from "../core/types";
import { bytesSource } from "../core/window";
import { Mp4Demuxer } from "./demux";

/** Ce qu'un ajout a été. */
export type LiveAppend =
  /** Premier segment d'initialisation. */
  | "init"
  /** Nouveau segment d'initialisation, mêmes pistes, même configuration. */
  | "same-init"
  /**
   * Nouveau segment d'initialisation qui change les pistes ou leur
   * configuration : ce lecteur ne la suit pas, il faut en ouvrir un autre.
   */
  | "reconfigure"
  /** Un fragment, lu. */
  | "media"
  /** Un fragment arrivé avant toute initialisation, ou après `close()`. */
  | "skipped";

export interface ILiveMp4Options {
  /** Mémoire du direct, en s de retard sur ce qui est joué (`playedS`) ; 30 par défaut. */
  readonly retainS?: number;
  /** L'instant de l'élément (s) qui se joue ; absent : le plus récent reçu. */
  readonly playedS?: () => number;
  /**
   * Les pistes à garder ; toutes par défaut. Un direct où son et image
   * voyagent ensemble ne garde que ce qu'on lit : 30 s d'image HD pèsent
   * des dizaines de Mo.
   */
  readonly keep?: (track: ITrack) => boolean;
  readonly limits?: Partial<IFormatLimits>;
}

interface IKept {
  /** Instant de présentation rebasé, en s (l'ordre de la liste). */
  readonly t: number;
  readonly sample: ISample;
}

const RETAIN_S = 30;
/** Au-delà, deux échantillons ne se suivent plus (s) ; un AAC en dure 0,02 à 0,04. */
const HOLE_S = 0.1;

/**
 * Les échantillons lus sont des VUES sur leur fragment : en garder un garde
 * tout, image comprise (41 Mo pour 0,9 Mo de son, mesuré sur 60 s mêlées à
 * 6 Mbit/s). S'ils en sont la petite part, ils sont recopiés ensemble.
 */
const packed = (fresh: IKept[], fragment: number): IKept[] => {
  let size = 0;
  for (const { sample } of fresh) size += sample.data.byteLength;
  if (size * 2 > fragment) return fresh;
  const all = new Uint8Array(size);
  let at = 0;
  return fresh.map(({ t, sample }) => {
    all.set(sample.data, at);
    const data = all.subarray(at, (at += sample.data.byteLength));
    return { t, sample: { ...sample, data } };
  });
};

const kind = (bytes: Uint8Array): string =>
  bytes.length < 8 ? "" : String.fromCharCode(...bytes.subarray(4, 8));

/** Ordre de la liste : instant, puis piste (deux pistes au même instant). */
const after = (a: IKept, t: number, id: number): boolean =>
  a.t > t || (a.t === t && a.sample.trackId > id);

/**
 * Ce que le DOM, Node et les workers ajoutent à `AbortSignal` : l'écouter.
 * Le contrat des conteneurs n'en lit que `aborted` (l'API commune du WinterTC,
 * ECMAScript seul ailleurs) ; quand l'hôte sait l'écouter, l'attente se
 * réveille dès l'abandon, sinon à l'octet suivant ou à la fermeture.
 */
interface IAbortListening {
  addEventListener(
    type: "abort",
    listener: () => void,
    options?: { readonly once?: boolean },
  ): void;
  removeEventListener(type: "abort", listener: () => void): void;
}
const canListen = (
  signal: AbortSignal,
): signal is AbortSignal & IAbortListening =>
  "addEventListener" in signal && "removeEventListener" in signal;
const listening = (
  signal: AbortSignal | undefined,
): (AbortSignal & IAbortListening) | null =>
  signal !== undefined && canListen(signal) ? signal : null;

/** Ce qui décrit une piste pour son décodeur : deux inits égales sur ce point se suivent. */
const signature = (t: ITrack): string =>
  t.kind === "audio" || t.kind === "video"
    ? JSON.stringify([
        t.id,
        t.kind,
        t.timescale,
        { ...t.config, description: Array.from(t.config.description ?? []) },
      ])
    : JSON.stringify([t.id, t.kind, t.timescale]);

const fail = (reason: "state" | "aborted"): FormatError =>
  new FormatError(reason, "mp4", 0);

export class LiveMp4Demuxer implements IDemuxer {
  readonly #retainS: number;
  readonly #playedS: () => number;
  readonly #limits: Partial<IFormatLimits>;
  readonly #keep: (track: ITrack) => boolean;
  #init: Uint8Array | null = null;
  #info: IMediaInfo | null = null;
  #signature = "";
  #base: number | null = null;
  #kept: IKept[] = [];
  /** Où commence le prochain itérateur (s rebasées) ; posé par `seek`. */
  #from = -Infinity;
  #closed = false;
  readonly #wake: (() => void)[] = [];
  /** Les lectures de fragments, une à la fois, dans l'ordre des ajouts. */
  #chain: Promise<unknown> = Promise.resolve();

  constructor(options: ILiveMp4Options = {}) {
    this.#retainS = options.retainS ?? RETAIN_S;
    this.#playedS = options.playedS ?? (() => Infinity);
    this.#limits = options.limits ?? {};
    this.#keep = options.keep ?? (() => true);
  }

  /**
   * L'instant de l'élément (s) qui vaut 0 ici : fixé par le premier fragment
   * (sa seconde entière), `null` avant. Instant de l'élément = instant d'ici
   * + `base`.
   */
  get base(): number | null {
    return this.#base;
  }

  /** Secondes reçues : de l'échantillon le plus ancien gardé à la fin du plus récent. */
  get span(): readonly [number, number] | null {
    const first = this.#kept.at(0);
    const last = this.#kept.at(-1);
    if (first === undefined || last === undefined) return null;
    const tracks = this.#info?.tracks ?? [];
    const scale =
      tracks.find((x) => x.id === last.sample.trackId)?.timescale ?? 1;
    return [first.t, last.t + last.sample.durationTicks / scale];
  }

  /** Rang du premier gardé qui vient après `(t, id)` (dichotomie : la liste est triée). */
  #after(t: number, id: number): number {
    let lo = 0;
    let hi = this.#kept.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      const k = this.#kept.at(mid);
      if (k !== undefined && after(k, t, id)) hi = mid;
      else lo = mid + 1;
    }
    return lo;
  }

  #isClosed(): boolean {
    return this.#closed;
  }

  #notify(): void {
    for (const w of this.#wake.splice(0)) w();
  }

  /**
   * Un ajout, tel que le lecteur le donne au `SourceBuffer`. `offsetS` : le
   * `timestampOffset` qu'il applique à CET ajout (0 par défaut). Les octets
   * sont lus plus tard : une copie est gardée, l'appelant en reste maître.
   */
  append(bytes: Uint8Array, offsetS = 0): Promise<LiveAppend> {
    const own = bytes.slice();
    const done = this.#chain.then(() => this.#append(own, offsetS));
    this.#chain = done.catch(() => undefined);
    return done;
  }

  async #append(bytes: Uint8Array, offsetS: number): Promise<LiveAppend> {
    if (this.#closed) return "skipped";
    const type = kind(bytes);
    if (type === "ftyp" || type === "moov") return this.#takeInit(bytes);
    const init = this.#init;
    const info = this.#info;
    if (init === null || info === null) return "skipped";
    const whole = new Uint8Array(init.length + bytes.length);
    whole.set(init);
    whole.set(bytes, init.length);
    const reader = new Mp4Demuxer(bytesSource(whole), { limits: this.#limits });
    const fresh: IKept[] = [];
    const ids = info.tracks.map((t) => t.id);
    try {
      await reader.open();
      for await (const s of reader.samples({ tracks: ids })) {
        const track = info.tracks.find((x) => x.id === s.trackId);
        const at = s.pts ?? s.dts;
        if (track === undefined || at === null) continue;
        const element = at / track.timescale + offsetS;
        this.#base ??= Math.floor(element);
        const shift = Math.round((offsetS - this.#base) * track.timescale);
        const t = element - this.#base;
        fresh.push({
          t,
          sample: {
            ...s,
            pts: at + shift,
            dts: s.dts === null ? null : s.dts + shift,
          },
        });
      }
    } finally {
      await reader.close();
    }
    // `close()` a pu tomber pendant la lecture.
    if (this.#isClosed() || fresh.length === 0) return "media";
    this.#merge(packed(fresh, whole.length));
    this.#notify();
    return "media";
  }

  async #takeInit(bytes: Uint8Array): Promise<LiveAppend> {
    const reader = new Mp4Demuxer(bytesSource(bytes), { limits: this.#limits });
    let read: IMediaInfo;
    try {
      read = await reader.open();
    } finally {
      await reader.close();
    }
    // Un direct n'a ni durée ni amorçage appliqué (voir l'en-tête).
    const tracks: ITrack[] = [];
    for (const t of read.tracks)
      if (this.#keep(t))
        tracks.push(
          t.kind === "audio"
            ? { ...t, durationTicks: null, delay: null }
            : { ...t, durationTicks: null },
        );
    const info: IMediaInfo = {
      ...read,
      durationS: null,
      seekable: true,
      tracks,
    };
    const sig = tracks.map(signature).join("|");
    const first = this.#info === null;
    if (!first && sig !== this.#signature) return "reconfigure";
    this.#init = bytes;
    this.#info = info;
    this.#signature = sig;
    this.#notify();
    return first ? "init" : "same-init";
  }

  /** Les échantillons d'un fragment remplacent ce qu'ils recouvrent, piste par piste. */
  #merge(fresh: IKept[]): void {
    const tracks = this.#info?.tracks ?? [];
    const ranges = new Map<number, [number, number]>();
    for (const k of fresh) {
      const scale =
        tracks.find((x) => x.id === k.sample.trackId)?.timescale ?? 1;
      const end = k.t + k.sample.durationTicks / scale;
      const r = ranges.get(k.sample.trackId);
      ranges.set(
        k.sample.trackId,
        r === undefined
          ? [k.t, end]
          : [Math.min(r[0], k.t), Math.max(r[1], end)],
      );
    }
    // Un demi-échantillon de marge : deux arrondis d'un même instant restent le même.
    const EPS = 1e-4;
    const kept = this.#kept.filter((k) => {
      const r = ranges.get(k.sample.trackId);
      return r === undefined || k.t < r[0] - EPS || k.t >= r[1] - EPS;
    });
    kept.push(...fresh);
    kept.sort((a, b) => a.t - b.t || a.sample.trackId - b.sample.trackId);
    const newest = kept.at(-1)?.t ?? 0;
    const played = this.#playedS() - (this.#base ?? 0);
    const oldest = Math.min(newest, played) - this.#retainS;
    const cut = kept.findIndex((k) => k.t >= oldest);
    this.#kept = cut > 0 ? kept.slice(cut) : kept;
  }

  /**
   * Retire ce qui est entre `fromS` et `toS`, en instants de l'ÉLÉMENT
   * (`SourceBuffer.remove`, MSE §3.2).
   */
  flush(fromS: number, toS: number): void {
    const base = this.#base;
    if (base === null) return;
    const a = fromS - base;
    const b = toS - base;
    this.#kept = this.#kept.filter((k) => k.t < a || k.t >= b);
  }

  async open(signal?: AbortSignal): Promise<IMediaInfo> {
    for (;;) {
      if (this.#closed) throw fail("state");
      if (signal?.aborted === true) throw fail("aborted");
      // Une piste a besoin d'au moins un fragment : l'origine des temps en vient.
      if (this.#info !== null && this.#kept.length > 0) return this.#info;
      await this.#wait(signal);
    }
  }

  #wait(signal?: AbortSignal): Promise<void> {
    const events = listening(signal);
    return new Promise<void>((resolve) => {
      const done = (): void => {
        events?.removeEventListener("abort", done);
        resolve();
      };
      this.#wake.push(done);
      events?.addEventListener("abort", done, { once: true });
    });
  }

  async *samples(options?: {
    readonly tracks?: readonly number[];
    readonly signal?: AbortSignal;
  }): AsyncIterableIterator<ISample> {
    const only = options?.tracks;
    const signal = options?.signal;
    const from = this.#from;
    // Le dernier rendu : le suivant est le premier de la liste qui vient après.
    let lastT = -Infinity;
    let lastId = -Infinity;
    for (;;) {
      if (this.#closed) return;
      if (signal?.aborted === true) throw fail("aborted");
      let next: IKept | undefined;
      /** Le dernier regardé, retenu ou non : on ne le relira pas. */
      let seen: IKept | undefined;
      // Le premier à partir de `from` (`after(from, −∞)` : t ≥ from), puis
      // le premier après le dernier rendu.
      const start =
        lastT === -Infinity
          ? this.#after(from, -Infinity)
          : this.#after(lastT, lastId);
      for (let i = start; i < this.#kept.length; i++) {
        const k = this.#kept.at(i);
        if (k === undefined) continue;
        seen = k;
        if (only === undefined || only.includes(k.sample.trackId)) {
          next = k;
          break;
        }
      }
      if (seen !== undefined) {
        lastT = seen.t;
        lastId = seen.sample.trackId;
      }
      if (next === undefined) {
        await this.#wait(signal);
        continue;
      }
      yield next.sample;
    }
  }

  /**
   * Le prochain itérateur part du dernier point d'accès ≤ `seconds` (s
   * rebasées) d'où l'on y arrive SANS TROU ; sinon (rien là encore, un saut
   * plus loin que le reçu) de `seconds`, et il attend. Franchir un trou
   * daterait trop tôt tout ce qui suit : le décodé se pose bout à bout.
   * Rend l'instant de départ.
   */
  seek(seconds: number): Promise<number> {
    if (this.#closed) return Promise.reject(fail("state"));
    const scales = new Map(this.#info?.tracks.map((t) => [t.id, t.timescale]));
    let from = seconds;
    let reach = -Infinity;
    for (const { t, sample } of this.#kept) {
      if (t > seconds) break;
      if (sample.key || t - reach > HOLE_S) from = t;
      const end = t + sample.durationTicks / (scales.get(sample.trackId) ?? 1);
      reach = Math.max(reach, end);
    }
    this.#from = seconds - reach > HOLE_S ? seconds : from;
    return Promise.resolve(this.#from);
  }

  close(): Promise<void> {
    this.#closed = true;
    this.#kept = [];
    this.#notify();
    return Promise.resolve();
  }
}
