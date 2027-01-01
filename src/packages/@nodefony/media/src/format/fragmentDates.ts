/**
 * La date de l'image clé en tête d'un segment fMP4, remise à sa place.
 *
 * Le muxeur HLS de ffmpeg, en segments fMP4 (`-f hls -hls_segment_type fmp4`,
 * mesuré avec la 9.0.1 le 2026-12-22), donne à la PREMIÈRE image de chaque
 * segment le décalage de composition (`sample_composition_time_offset`,
 * ISO/IEC 14496-12 §8.8.8) de la toute première image du flux, pas le sien.
 * En GOP ouvert ce décalage varie (80, 120, 160 ms) : l'image clé tombe à
 * l'instant d'une autre, et laisse un trou à sa vraie place — une saccade.
 * Aucune option du muxeur ne l'évite ; `-f mp4` et le TS sont justes.
 *
 * La trace est sans équivoque : deux images au même instant, un seul trou.
 */
import { isoBoxes } from "./paff";

// Drapeaux de `tfhd` et `trun` (ISO/IEC 14496-12 §8.8.7 et §8.8.8).
const TFHD_BEFORE_DURATION = [
  [0x1, 8],
  [0x2, 4],
] as const;
const TFHD_DURATION = 0x8;
const TRUN_BEFORE_SAMPLES = [0x1, 0x4] as const;
const TRUN_DURATION = 0x100;
const TRUN_SIZE = 0x200;
const TRUN_FLAGS = 0x400;
const TRUN_CTO = 0x800;

/**
 * Sans trou, l'image clé est la première MONTRÉE du segment — sauf si tout le
 * reste la précède à l'affichage : impossible à dire sur moins d'images.
 */
const ENOUGH = 17;

/** Où écrire le décalage de la première image d'un `trun`, et sa valeur ; `null` : rien à changer. */
function firstOffset(
  dv: DataView,
  run: { readonly body: number; readonly end: number },
  fallback: number,
): { at: number; value: number } | null {
  const flags = dv.getUint32(run.body) & 0xffffff;
  if ((flags & TRUN_CTO) === 0) return null;
  const count = dv.getUint32(run.body + 4);
  let at = run.body + 8;
  for (const f of TRUN_BEFORE_SAMPLES) if ((flags & f) !== 0) at += 4;
  const before = [TRUN_DURATION, TRUN_SIZE, TRUN_FLAGS].filter(
    (f) => (flags & f) !== 0,
  ).length;
  const stride = (before + 1) * 4;
  if (count < 3 || at + count * stride > run.end) return null;
  const signed = dv.getUint8(run.body) !== 0;
  const slot = at + before * 4;
  const step = (flags & TRUN_DURATION) === 0 ? fallback : dv.getUint32(at);
  if (step === 0) return null;
  /** Les instants montrés, depuis le décodage de la première image. */
  const shown = new Float64Array(count - 1);
  const cto = (i: number): number =>
    signed ? dv.getInt32(slot + i * stride) : dv.getUint32(slot + i * stride);
  const first = cto(0);
  let clock = step;
  let twin = false;
  for (let i = 1; i < count; i++) {
    const t = clock + cto(i);
    if (Math.abs(t - first) < step / 4) twin = true;
    shown[i - 1] = t;
    clock +=
      (flags & TRUN_DURATION) === 0 ? fallback : dv.getUint32(at + i * stride);
  }
  if (!twin) return null;
  shown.sort();
  let hole = NaN;
  /** La première montrée des autres images. */
  let low = NaN;
  let last = NaN;
  for (const t of shown) {
    if (Number.isNaN(low)) low = last = t;
    const steps = (t - last) / step;
    if (steps > 1.5) {
      // Un trou plus large, ou un second : des images manquent aussi.
      if (steps > 2.5 || !Number.isNaN(hole)) return null;
      hole = (t + last) / 2;
    }
    last = t;
  }
  if (Number.isNaN(hole)) {
    if (count < ENOUGH) return null;
    hole = low - step;
  }
  const value = Math.round(hole);
  // Une image ne se montre pas avant d'être décodée.
  return value < 0 ? null : { at: slot, value };
}

/**
 * Remet à sa place la première image de chaque piste d'un segment fMP4.
 *
 * @param segment - le segment (`.m4s`), laissé intact
 * @returns une copie réparée, ou `null` si rien n'est à réparer (dates
 *   justes, trace ambiguë, segment tronqué ou illisible)
 */
export function repairFirstDate(
  segment: Uint8Array,
): Uint8Array<ArrayBuffer> | null {
  const dv = new DataView(
    segment.buffer,
    segment.byteOffset,
    segment.byteLength,
  );
  const writes: { at: number; value: number }[] = [];
  try {
    for (const moof of isoBoxes(segment, 0, segment.length)) {
      if (moof.type !== "moof") continue;
      for (const traf of isoBoxes(segment, moof.body, moof.end)) {
        if (traf.type !== "traf") continue;
        const inside = isoBoxes(segment, traf.body, traf.end);
        const tfhd = inside.find((x) => x.type === "tfhd");
        const run = inside.find((x) => x.type === "trun");
        if (tfhd === undefined || run === undefined) continue;
        const flags = dv.getUint32(tfhd.body) & 0xffffff;
        let at = tfhd.body + 8;
        for (const [f, size] of TFHD_BEFORE_DURATION)
          if ((flags & f) !== 0) at += size;
        const duration = (flags & TFHD_DURATION) === 0 ? 0 : dv.getUint32(at);
        const fix = firstOffset(dv, run, duration);
        if (fix !== null) writes.push(fix);
      }
    }
  } catch {
    // Segment tronqué (écriture en cours) : servi tel quel.
    return null;
  }
  if (writes.length === 0) return null;
  const out = new Uint8Array(segment);
  const to = new DataView(out.buffer);
  for (const { at, value } of writes) to.setUint32(at, value);
  return out;
}
