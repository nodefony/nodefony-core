/**
 * Les octets de son qu'hls.js ajoute à son `SourceBuffer`, recopiés vers une
 * cible (`openLiveAudio` de `media/web/container`, le plus souvent) : un
 * branchement `hlsAttach` de `createPlayer`, qui ne pilote rien. hls.js donne
 * avec chaque ajout le `timestampOffset` qu'il applique (`offset`) : celui-ci
 * est passé tel quel ; sans valeur, le dernier connu (le `SourceBuffer` garde
 * le sien, W3C MSE §3.2). Un `remove` du tampon son est passé aussi.
 *
 * Seuls les tampons `audio` (piste son séparée) et `audiovideo` (son et image
 * ensemble) portent du son ; la cible ne garde que les pistes audio.
 */
import type { BufferAppendingData, BufferFlushingData } from "hls.js";
import type { HlsAttach } from "./engines/hlsjs";

/** Ce qui reçoit les ajouts. */
export interface IAudioAppendTarget {
  /** Des octets ajoutés, et le `timestampOffset` appliqué, en s. */
  append(bytes: Uint8Array, offsetS?: number): void;
  /** Un passage retiré, en s. */
  flush(fromS: number, toS: number): void;
}

const carriesAudio = (type: string | null): boolean =>
  type === null || type === "audio" || type === "audiovideo";

const carriesVideo = (type: string | null): boolean =>
  type === null || type === "video" || type === "audiovideo";

const feed =
  (carries: (type: string | null) => boolean) =>
  (target: IAudioAppendTarget): HlsAttach =>
  (hls, Hls) => {
    const { Events } = Hls;
    const offsets = new Map<string, number>();
    const onAppending = (_e: unknown, d: BufferAppendingData): void => {
      if (!carries(d.type)) return;
      const offset = d.offset ?? offsets.get(d.type) ?? 0;
      if (d.offset !== undefined) offsets.set(d.type, d.offset);
      target.append(d.data, offset);
    };
    const onFlushing = (_e: unknown, d: BufferFlushingData): void => {
      if (carries(d.type)) target.flush(d.startOffset, d.endOffset);
    };
    hls.on(Events.BUFFER_APPENDING, onAppending);
    hls.on(Events.BUFFER_FLUSHING, onFlushing);
    return () => {
      hls.off(Events.BUFFER_APPENDING, onAppending);
      hls.off(Events.BUFFER_FLUSHING, onFlushing);
    };
  };

/** Ajouts gardés pour une cible qui arrive en cours de route : ~40 s à un segment par seconde. */
const KEPT = 40;

/** Une cible, et sa fin. */
export interface IAudioRelayTarget extends IAudioAppendTarget {
  /** Rend la cible ; ce que ça rend est ignoré. */
  close(): unknown;
}

/**
 * Recopie le son d'un lecteur hls.js vers des cibles, branchées et débranchées
 * à volonté.
 */
export interface IHlsAudioRelay {
  /** Le branchement : `createPlayer(el, { hlsAttach: relay.attach })`. */
  readonly attach: HlsAttach;
  /**
   * Une cible NEUVE par instance hls.js (ses dates repartent de zéro) :
   * maintenant, avec l'initialisation et ce qui est gardé, puis à chaque
   * chargement. Rend l'arrêt.
   */
  connect(make: () => IAudioRelayTarget): () => void;
}

/**
 * Le même son, pour une cible branchée EN COURS de lecture (un panneau qu'on
 * ouvre) : elle a manqué l'initialisation. Les derniers ajouts sont donc
 * recopiés et rejoués. La cible ne suit pas une vitesse ≠ 1 : tant qu'elle est
 * là, hls.js ne rattrape plus le direct en accélérant.
 */
export function hlsAudioRelay(): IHlsAudioRelay {
  type Op = (target: IAudioAppendTarget) => void;
  /** Une initialisation commence par `ftyp` (W3C, « ISO BMFF Byte Stream Format », §3). */
  const isInit = (b: Uint8Array): boolean =>
    String.fromCharCode(...b.subarray(4, 8)) === "ftyp";
  let init: Op | null = null;
  let kept: { readonly op: Op; readonly init: boolean }[] = [];
  let make: (() => IAudioRelayTarget) | null = null;
  let target: IAudioRelayTarget | null = null;
  let steady: (() => void) | null = null;
  const keep = (op: Op, first: boolean): void => {
    kept.push({ op, init: first });
    if (kept.length > KEPT) {
      const old = kept.shift();
      if (old?.init === true) init = old.op;
    }
    if (target !== null) op(target);
  };
  const open = (): void => {
    target?.close();
    target = make?.() ?? null;
    if (target === null) return;
    steady?.();
    init?.(target);
    for (const k of kept) k.op(target);
  };
  return {
    attach(hls, Hls) {
      init = null;
      kept = [];
      steady = () => {
        hls.config.maxLiveSyncPlaybackRate = 1;
        if (hls.media !== null && hls.media.playbackRate > 1)
          hls.media.playbackRate = 1;
      };
      open();
      const off = hlsAudioFeed({
        append(bytes, offsetS) {
          const copy = bytes.slice();
          keep((t) => t.append(copy, offsetS), isInit(copy));
        },
        flush: (from, to) => keep((t) => t.flush(from, to), false),
      })(hls, Hls);
      return () => {
        off?.();
        steady = null;
      };
    },
    connect(next) {
      make = next;
      open();
      return () => {
        if (make !== next) return;
        make = null;
        open();
      };
    },
  };
}

/** Le branchement : `createPlayer(el, { hlsAttach: hlsAudioFeed(cible) })`. */
export const hlsAudioFeed = feed(carriesAudio);
/** Le même pour l'image (`openLiveVideo`) : la cible ne garde que la piste vidéo. */
export const hlsVideoFeed = feed(carriesVideo);
