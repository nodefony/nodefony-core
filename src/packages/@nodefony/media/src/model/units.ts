/**
 * Unités — epic §9 `model/units.ts`. dB ↔ linéaire, dBFS ; aucune dépendance DOM.
 */
import type { ILevel } from "./types";

/** Constante de temps des rampes (epic §2 : `setTargetAtTime` ≈ 10 ms). */
export const RAMP_TAU_S = 0.01;
/** Bas de l'échelle des vumètres. */
export const METER_FLOOR_DBFS = -60;
/** Au-delà, on signale l'écrêtage. */
export const CLIP_DBFS = -0.3;
/**
 * Niveau d'alignement : −18 dBFS (EBU R 68). Sous lui le vumètre est vert ;
 * l'ambre s'arrête à −9 dBFS, crête maximale permise d'un programme mesurée au
 * crête-mètre quasi-crête (même recommandation).
 */
export const ALIGNMENT_DBFS = -18;
/**
 * Crête maximale permise d'un programme, en dBFS, au crête-mètre quasi-crête
 * (EBU R 68) : l'ambre du vumètre s'arrête là.
 */
export const PERMITTED_MAX_DBFS = -9;

/** dB → gain linéaire ; `-Infinity` (et tout non-nombre) → 0. */
export function dbToGain(db: number): number {
  if (Number.isNaN(db) || db === -Infinity) return 0;
  return 10 ** (db / 20);
}

/** Gain linéaire → dB ; 0 (ou moins) → `-Infinity`. */
export function gainToDb(gain: number): number {
  return gain > 0 ? 20 * Math.log10(gain) : -Infinity;
}

/** Puissance (carré moyen) → dB ; 0 (ou moins) → `-Infinity`. */
export function powerToDb(power: number): number {
  return power > 0 ? 10 * Math.log10(power) : -Infinity;
}

/** Borne un gain en dB ; `-Infinity` (coupé) reste permis, tout autre non-fini vaut 0. */
export function clampDb(db: number, min: number, max: number): number {
  if (db === -Infinity) return db;
  if (!Number.isFinite(db)) return 0;
  return Math.min(max, Math.max(min, db));
}

/**
 * Crête et valeur efficace d'un bloc d'échantillons (−1…1), écrites dans `out`
 * (aucune allocation : c'est appelé à chaque image).
 */
export function measureInto(
  samples: ArrayLike<number>,
  at: number,
  out: ILevel,
): ILevel {
  let peak = 0;
  let sum = 0;
  const n = samples.length;
  for (let i = 0; i < n; i++) {
    const s = samples[i] ?? 0;
    const a = Math.abs(s); // sans branchement sur le signe
    if (a > peak) peak = a;
    sum += s * s;
  }
  out.peak = gainToDb(peak);
  out.rms = powerToDb(n === 0 ? 0 : sum / n);
  out.atMs = at;
  return out;
}

/**
 * Crête d'un bloc en gain LINÉAIRE (0 … 1+), sans valeur efficace : un
 * vumètre à LED n'affiche que la crête. Sans somme des carrés, la boucle est
 * plus courte (mesuré : 15 à 25 % de moins) ; le passage en dB se fait une
 * fois par bloc, après. Typé `Float32Array` : c'est ce que rend
 * `getFloatTimeDomainData`, et un site d'appel d'un seul type reste rapide.
 */
export function peakOf(samples: Float32Array): number {
  let hi = 0;
  let lo = 0;
  const n = samples.length;
  for (let i = 0; i < n; i++) {
    const s = samples[i] ?? 0;
    if (s > hi) hi = s;
    else if (s < lo) lo = s;
  }
  return hi >= -lo ? hi : -lo;
}

/** Crête et valeur efficace d'un bloc, dans un nouvel objet. */
export function levelOf(samples: ArrayLike<number>, at = 0): ILevel {
  return measureInto(samples, at, {
    peak: -Infinity,
    rms: -Infinity,
    atMs: at,
  });
}

/** Position d'un niveau sur une échelle : 0 (plancher) … 1 (sommet). */
export function meterFraction(
  db: number,
  floor = METER_FLOOR_DBFS,
  top = 0,
): number {
  if (Number.isNaN(db) || db <= floor) return 0;
  return Math.min(1, (db - floor) / (top - floor));
}

/** « +2 dB », « −3 dB », « 0 dB », « coupé » — le signe moins est typographique. */
export function formatDb(db: number, digits = 0): string {
  if (db === -Infinity) return "coupé";
  if (!Number.isFinite(db)) return "—";
  const abs = Math.abs(db).toFixed(digits);
  const zero = Number(abs) === 0;
  return `${zero ? "" : db > 0 ? "+" : "−"}${abs} dB`;
}

/**
 * Points d'une courbe du son qui suit, posée d'avance (ADR D18, F7) : 64
 * segments, ≈ −82 dB d'erreur sur un AUTO d'une seconde.
 */
export const AFV_POINTS = 65;

/**
 * L'avance d'une pose sur le temps du contexte (s) : le fil de rendu calcule
 * par rafales d'un tampon de rappel (`baseLatency`) ; au moins 20 ms, là où
 * le moteur ne le dit pas. Large ne coûte rien (le gain est tenu, le premier
 * segment rejoint la trajectoire) ; court, une courbe tomberait dans le passé.
 */
export const afvLead = (sampleRate: number, baseLatency: number): number =>
  Math.max(0.02, (baseLatency || 0) + 256 / sampleRate);
