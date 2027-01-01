/**
 * Loi du fader — la course d'un fader de console n'est pas linéaire en dB :
 * le 0 dB (« unité ») se trouve aux trois quarts, la zone utile (−10 … +10)
 * occupe la moitié haute, et le bas plonge vers −∞.
 *
 * Isomorphe (aucun DOM) : la même loi dessine l'échelle d'une tranche dans le
 * navigateur et celle d'une page de boîtier.
 */
import type { Gain } from "./types";

/** Points de la loi : position (0 = en bas, 1 = en haut) → dB. Entre deux points, linéaire. */
const LAW: readonly (readonly [position: number, db: number])[] = [
  [0, -90],
  [0.07, -60],
  [0.15, -40],
  [0.25, -30],
  [0.375, -20],
  [0.5, -10],
  [0.625, -5],
  [0.75, 0],
  [0.875, 5],
  [1, 10],
];

/** Le haut de la course, en dB : `faderToDb` ne rend jamais plus. */
export const FADER_MAX_DB = 10;
/** Position du 0 dB sur la course. */
export const FADER_UNITY = 0.75;
/** Graduations à dessiner le long de la course (`-Infinity` = tout en bas). */
export const FADER_MARKS: readonly Gain[] = [
  10,
  5,
  0,
  -5,
  -10,
  -20,
  -30,
  -40,
  -60,
  -Infinity,
];

/** Position (0…1) → dB. Tout en bas : `-Infinity` (coupé). */
export function faderToDb(position: number): Gain {
  if (Number.isNaN(position) || position <= 0) return -Infinity;
  if (position >= 1) return FADER_MAX_DB;
  for (let i = 1; i < LAW.length; i++) {
    const [p1, d1] = LAW[i] ?? [1, FADER_MAX_DB];
    if (position > p1) continue;
    const [p0, d0] = LAW[i - 1] ?? [0, -90];
    return d0 + ((position - p0) / (p1 - p0)) * (d1 - d0);
  }
  return FADER_MAX_DB;
}

/** dB → position (0…1). `-Infinity` (et tout ce qui est sous −90 dB) : tout en bas. */
export function dbToFader(db: Gain): number {
  if (Number.isNaN(db) || db <= -90) return 0;
  if (db >= FADER_MAX_DB) return 1;
  for (let i = 1; i < LAW.length; i++) {
    const [p1, d1] = LAW[i] ?? [1, FADER_MAX_DB];
    if (db > d1) continue;
    const [p0, d0] = LAW[i - 1] ?? [0, -90];
    return p0 + ((db - d0) / (d1 - d0)) * (p1 - p0);
  }
  return 1;
}
