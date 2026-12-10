/**
 * Une VOD HLS tirée d'un fichier MPEG-TS (ou M2TS) et de ses images clés,
 * sans ré-encodage : le serveur ne fait que découper et recopier des octets
 * (ADR `0035-media-lecteur-generique.md`, § d).
 *
 * D'où viennent les octets ne regarde pas la lib : l'application fournit une
 * {@link IByteSource} (un fichier local, un disque réseau, un stockage objet)
 * et l'index des images clés (celui de l'enregistreur, ou un balayage).
 *
 * Isomorphe : ECMAScript seul, aucun module Node.
 */
import { hasFieldPictures } from "../format/h264";
import { entryKeys, planSegments } from "../format/hls";
import type { IKeyframe, ISegment } from "../format/hls";
import {
  M2TS_PACKET,
  TS_PACKET,
  elementaryStream,
  entrySegment,
  prepareEntry,
  psiOf,
  stripM2ts,
  videoPidOf,
} from "../format/mpegts";

/** Des octets lus par plages. */
export interface IByteSource {
  /** Taille totale, en octets. */
  readonly size: number;
  /** Les octets `[from, to)`, entiers. */
  read(from: number, to: number): Promise<Uint8Array>;
}

/** Ce que l'application donne d'un enregistrement. */
export interface ITsVodSource {
  readonly bytes: IByteSource;
  /** Les images clés : temps et positions croissants, positions alignées sur les paquets. */
  readonly keyframes: readonly IKeyframe[];
  /** 188 : TS ; 192 : M2TS (4 octets d'horodatage devant chaque paquet). */
  readonly packet: typeof TS_PACKET | typeof M2TS_PACKET;
}

export interface ITsVodOptions {
  /** Durée visée d'un segment, en ms ; 6000 par défaut. */
  readonly segmentMs?: number;
  /**
   * Durée visée du PREMIER segment, en ms ; 2000 par défaut. Démarrage
   * rapide (D0) : moins d'octets avant la première image.
   */
  readonly firstSegmentMs?: number;
}

/** Une VOD prête à servir. */
export interface ITsVod {
  readonly source: ITsVodSource;
  readonly segments: readonly ISegment[];
  /** PAT + PMT, remises en tête de chaque segment. */
  readonly psi: Uint8Array<ArrayBuffer>;
  /** PID de la vidéo H.264 ; `null` : pas de vidéo, pas de réparation d'entrée. */
  readonly videoPid: number | null;
  /**
   * La vidéo code des images en trames séparées (PAFF), vu sur le début du
   * fichier ; `null` : pas su le lire.
   */
  readonly fieldCoded: boolean | null;
}

export const DEFAULT_SEGMENT_MS = 6000;
export const DEFAULT_FIRST_SEGMENT_MS = 2000;
/** Paquets lus en tête : la PAT/PMT et assez de vidéo pour juger le PAFF. */
const HEAD_PACKETS = 4000;

/**
 * Des paquets de 188 octets, dans un tampon à soi (réécrit en place ensuite).
 *
 * @param reserve - octets laissés libres DEVANT les paquets, dans le même
 *   tampon : la place de la PAT/PMT, que {@link tsVodSegment} y pose sans
 *   recopier le segment (une copie de plusieurs Mo de moins par segment)
 */
function asTs(
  bytes: Uint8Array,
  packet: ITsVodSource["packet"],
  reserve = 0,
): Uint8Array<ArrayBuffer> {
  if (packet === M2TS_PACKET) {
    if (reserve === 0) return stripM2ts(bytes);
    const n = Math.floor(bytes.length / M2TS_PACKET);
    const out = new Uint8Array(reserve + n * TS_PACKET);
    for (let i = 0; i < n; i++)
      out.set(
        bytes.subarray(i * M2TS_PACKET + 4, (i + 1) * M2TS_PACKET),
        reserve + i * TS_PACKET,
      );
    return out.subarray(reserve);
  }
  const whole = bytes.length - (bytes.length % TS_PACKET);
  const out = new Uint8Array(reserve + whole);
  out.set(bytes.subarray(0, whole), reserve);
  return out.subarray(reserve);
}

/**
 * Prépare une VOD : PAT/PMT, PID vidéo, PAFF, segments.
 *
 * @throws si le début du fichier n'a ni PAT ni PMT
 */
export async function openTsVod(
  source: ITsVodSource,
  options: ITsVodOptions = {},
): Promise<ITsVod> {
  const { size } = source.bytes;
  const head = asTs(
    await source.bytes.read(0, Math.min(size, source.packet * HEAD_PACKETS)),
    source.packet,
  );
  const psi = psiOf(head);
  if (psi === null) throw new Error("flux illisible (ni PAT ni PMT)");
  const videoPid = videoPidOf(psi);
  const fieldCoded =
    videoPid === null
      ? null
      : hasFieldPictures(elementaryStream(head, videoPid, head.length));
  const segmentMs = options.segmentMs ?? DEFAULT_SEGMENT_MS;
  return {
    source,
    segments: planSegments(
      source.keyframes,
      size,
      segmentMs,
      Math.min(segmentMs, options.firstSegmentMs ?? DEFAULT_FIRST_SEGMENT_MS),
    ),
    psi,
    videoPid,
    fieldCoded,
  };
}

/**
 * Les octets du segment `n`, en paquets de 188, sans la PAT/PMT : une vue
 * sur un tampon à soi, que {@link tsVodSegment} réécrit. Le tampon garde
 * devant la vue la place de la PAT/PMT (`vod.psi`).
 *
 * @throws RangeError pour un segment inconnu
 */
export async function readTsVodSegment(
  vod: ITsVod,
  n: number,
): Promise<Uint8Array<ArrayBuffer>> {
  const seg = vod.segments.at(n);
  if (seg === undefined || n < 0) throw new RangeError("segment inconnu");
  return asTs(
    await vod.source.bytes.read(seg.start, seg.end),
    vod.source.packet,
    vod.psi.length,
  );
}

/**
 * Le segment `n` à servir : la PAT/PMT, puis ses paquets.
 *
 * @param raw - ses octets ({@link readTsVodSegment}), réécrits en place
 * @param entry - `null`, ou le lecteur ARRIVE sur ce segment sans le
 *   précédent (début, déplacement) pour y voir l'instant `entry` (ms depuis
 *   le début du segment) : la vidéo commence alors à l'image clé lisible la
 *   plus proche avant lui ({@link entryKeys}, {@link prepareEntry})
 */
export function tsVodSegment(
  vod: ITsVod,
  n: number,
  raw: Uint8Array<ArrayBuffer>,
  entry: number | null,
): Uint8Array<ArrayBuffer> {
  const seg = vod.segments.at(n);
  if (seg === undefined || n < 0) throw new RangeError("segment inconnu");
  if (entry !== null && vod.videoPid !== null) {
    const { packet } = vod.source;
    const keys = entryKeys(vod.source.keyframes, seg, entry).map(
      (offset) => ((offset - seg.start) / packet) * TS_PACKET,
    );
    const k = prepareEntry(raw, vod.videoPid, keys);
    entrySegment(raw, vod.videoPid, k ?? 0);
  }
  const head = vod.psi.length;
  // Lu par `readTsVodSegment` : la place de la PAT/PMT est déjà devant, dans
  // le même tampon — on l'y pose, sans recopier le segment.
  if (raw.byteOffset === head && raw.buffer.byteLength === head + raw.length) {
    const out = new Uint8Array(raw.buffer);
    out.set(vod.psi);
    return out;
  }
  const out = new Uint8Array(head + raw.length);
  out.set(vod.psi);
  out.set(raw, head);
  return out;
}
