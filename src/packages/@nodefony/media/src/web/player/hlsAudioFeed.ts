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
  append(bytes: Uint8Array, offsetS?: number): void;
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

/** Le branchement : `createPlayer(el, { hlsAttach: hlsAudioFeed(cible) })`. */
export const hlsAudioFeed = feed(carriesAudio);
/** Le même pour l'image (`openLiveVideo`) : la cible ne garde que la piste vidéo. */
export const hlsVideoFeed = feed(carriesVideo);
