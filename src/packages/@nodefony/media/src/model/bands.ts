/**
 * Bandes de fréquences du barre-graphe : octave et tiers d'octave.
 *
 * Fréquences centrales EXACTES en base 10 (CEI 61260-1:2014, §5.2-5.4) :
 * `fm = 1000 × G^(n/b)`, `G = 10^(3/10)`, bornes `fm × G^(±1/(2b))`, avec
 * `b = 1` (octave) ou `3` (tiers). Les ÉTIQUETTES sont les fréquences normales
 * de l'ISO 266 (31,5 ; 40 ; 50 ; 63 … 16 000 Hz).
 *
 * La répartition des raies de la FFT dans les bandes est une addition de
 * PUISSANCES, pondérée par la part de chaque raie qui tombe dans la bande ; ce
 * n'est pas un banc de filtres de classe 1 au sens de la CEI 61260-1 (cf les
 * limites dans le rapport : les bandes plus étroites qu'une raie bavent).
 */
import { powerToDb } from "./units";

/** La finesse du barre-graphe : 10 bandes d'octave, ou 28 de tiers d'octave. */
export type BandResolution = "octave" | "third";

/** Fréquences normales ISO 266, de 31,5 Hz à 16 kHz (tiers d'octave). */
const ISO_266_THIRD = [
  31.5, 40, 50, 63, 80, 100, 125, 160, 200, 250, 315, 400, 500, 630, 800, 1000,
  1250, 1600, 2000, 2500, 3150, 4000, 5000, 6300, 8000, 10000, 12500, 16000,
] as const;

const G = 10 ** 0.3;

/**
 * Les bandes d'un barre-graphe, de 31,5 Hz à 16 kHz ({@link bandLayout}) ; tous
 * les tableaux ont `count` cases, du grave à l'aigu.
 */
export interface IBandLayout {
  /** Octave ou tiers d'octave. */
  readonly resolution: BandResolution;
  /** Nombre de bandes : 10 ou 28. */
  readonly count: number;
  /** Fréquences centrales exactes, en Hz. */
  readonly centers: Float64Array;
  /** Borne basse de chaque bande, en Hz. */
  readonly lower: Float64Array;
  /** Borne haute de chaque bande, en Hz. */
  readonly upper: Float64Array;
  /** Fréquences normales ISO 266, en Hz. */
  readonly nominal: readonly number[];
  /** Étiquettes courtes : « 31 », « 1k », « 16k ». */
  readonly labels: readonly string[];
}

const label = (hz: number): string =>
  hz >= 1000 ? `${String(hz / 1000)}k` : String(Math.floor(hz));

/** Les bandes de 31,5 Hz à 16 kHz : 10 en octave, 28 en tiers d'octave. */
export function bandLayout(resolution: BandResolution): IBandLayout {
  const b = resolution === "octave" ? 1 : 3;
  // n = −15 … 12 en tiers (31,6 Hz … 15,8 kHz) ; un sur trois en octave.
  const nominal = ISO_266_THIRD.filter((_, i) => i % (3 / b) === 0);
  const count = nominal.length;
  const centers = new Float64Array(count);
  const lower = new Float64Array(count);
  const upper = new Float64Array(count);
  for (let i = 0; i < count; i++) {
    const fm = 1000 * G ** ((i * (3 / b) - 15) / 3);
    centers[i] = fm;
    lower[i] = fm * G ** (-1 / (2 * b));
    upper[i] = fm * G ** (1 / (2 * b));
  }
  return {
    resolution,
    count,
    centers,
    lower,
    upper,
    nominal,
    labels: nominal.map(label),
  };
}

/**
 * Fenêtre de Blackman de l'`AnalyserNode` (Web Audio API §1.8.6, α = 0,16) :
 * carré moyen de `0,42 − 0,5 cos + 0,08 cos`.
 */
export const BLACKMAN_MEAN_SQUARE = 0.42 ** 2 + 0.5 ** 2 / 2 + 0.08 ** 2 / 2;

/** Table raies → bandes, calculée une fois par (fréquence d'échantillonnage, taille de FFT). */
export interface IBandMap {
  /** Les bandes que cette table remplit. */
  readonly layout: IBandLayout;
  /** Première raie de chaque bande. */
  readonly first: Int32Array;
  /** Position du premier poids de chaque bande dans `weights` (longueur `count + 1`). */
  readonly offset: Int32Array;
  /** Part de chaque raie dans sa bande (0…1), bandes mises bout à bout. */
  readonly weights: Float32Array;
  /** Facteur puissance de raie → carré moyen du signal. */
  readonly scale: number;
  /** Une bande au-delà de Nyquist n'a aucune raie : elle reste au plancher. */
  readonly binCount: number;
}

/**
 * Prépare la répartition des raies d'une FFT de `fftSize` points dans les
 * bandes. Une raie `k` couvre `[(k − ½)Δ, (k + ½)Δ]`, `Δ = sampleRate / fftSize`.
 *
 * @param windowMeanSquare - carré moyen de la fenêtre d'analyse ; par défaut
 *   celle de l'`AnalyserNode`. Un sinus d'amplitude A y laisse une puissance
 *   totale `A²/4 × windowMeanSquare`, d'où l'échelle `2 / windowMeanSquare`
 *   pour retrouver son carré moyen `A²/2`.
 */
export function mapBins(
  layout: IBandLayout,
  sampleRate: number,
  fftSize: number,
  windowMeanSquare = BLACKMAN_MEAN_SQUARE,
): IBandMap {
  const binCount = fftSize / 2;
  const delta = sampleRate / fftSize;
  const first = new Int32Array(layout.count);
  const offset = new Int32Array(layout.count + 1);
  const all: number[] = [];
  for (let b = 0; b < layout.count; b++) {
    const lo = layout.lower[b] ?? 0;
    const hi = layout.upper[b] ?? 0;
    const k0 = Math.max(0, Math.floor(lo / delta + 0.5));
    const k1 = Math.min(binCount - 1, Math.floor(hi / delta + 0.5));
    first[b] = k0;
    offset[b] = all.length;
    for (let k = k0; k <= k1; k++) {
      const from = Math.max(lo, (k - 0.5) * delta);
      const to = Math.min(hi, (k + 0.5) * delta);
      all.push(Math.max(0, to - from) / delta);
    }
  }
  offset[layout.count] = all.length;
  return {
    layout,
    first,
    offset,
    weights: Float32Array.from(all),
    scale: 2 / windowMeanSquare,
    binCount,
  };
}

/**
 * Niveau de chaque bande, en dBFS efficaces (même convention que `ILevel.rms` :
 * un sinus de crête −20 dBFS y lit −23,01), à partir des raies en dB de
 * `AnalyserNode.getFloatFrequencyData()`. Écrit dans `out`, sans allocation.
 */
export function binsToBands(
  binsDb: Float32Array,
  map: IBandMap,
  out: Float32Array,
): void {
  const { first, offset, weights, scale } = map;
  const n = Math.min(out.length, first.length);
  for (let b = 0; b < n; b++) {
    const from = offset[b] ?? 0;
    const to = offset[b + 1] ?? from;
    const k0 = first[b] ?? 0;
    let power = 0;
    for (let w = from; w < to; w++) {
      const db = binsDb[k0 + w - from] ?? -Infinity;
      // Raie → puissance : 10^(dB/10). Sous −160 dB, rien à ajouter.
      if (db > -160) power += (weights[w] ?? 0) * 10 ** (db / 10);
    }
    out[b] = powerToDb(power * scale);
  }
}

/**
 * Replie des tiers d'octave en octaves : la puissance d'une octave est la
 * somme de celles de ses trois tiers (deux aux extrémités de l'échelle).
 * `thirds` et `out` suivent {@link bandLayout} (28 → 10 valeurs, en dB). Un
 * tiers au plancher (`≤ floor`) ne compte pas : trois bandes éteintes ne
 * doivent pas en allumer une.
 */
export function foldToOctaves(
  thirds: Float32Array,
  out: Float32Array,
  floor = -160,
): void {
  const n = Math.min(out.length, Math.ceil(thirds.length / 3));
  for (let o = 0; o < n; o++) {
    let power = 0;
    for (let i = o * 3 - 1; i <= o * 3 + 1; i++) {
      const db =
        i >= 0 && i < thirds.length ? (thirds[i] ?? -Infinity) : -Infinity;
      if (db > floor) power += 10 ** (db / 10);
    }
    out[o] = powerToDb(power);
  }
}
