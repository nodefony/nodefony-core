/**
 * Signaux de référence — epic §9 `testing/signals.ts`. Purs (aucun DOM) :
 * servent aux tests Node comme au banc `OfflineAudioContext` du navigateur.
 */
import { dbToGain } from "../../model/units";

/** Sinus de crête `dbfs`, `seconds` de long. */
export function sine(
  hz: number,
  dbfs: number,
  seconds: number,
  sampleRate: number,
): Float32Array<ArrayBuffer> {
  const n = Math.round(seconds * sampleRate);
  const out = new Float32Array(n);
  const a = dbToGain(dbfs);
  const w = (2 * Math.PI * hz) / sampleRate;
  for (let i = 0; i < n; i++) out[i] = a * Math.sin(w * i);
  return out;
}

/**
 * Bruit blanc DÉTERMINISTE (générateur congruentiel de Park-Miller) : deux
 * exécutions donnent les mêmes échantillons.
 */
export function noise(
  amplitude: number,
  seconds: number,
  sampleRate: number,
  seed = 1,
): Float32Array<ArrayBuffer> {
  const n = Math.round(seconds * sampleRate);
  const out = new Float32Array(n);
  let s = seed;
  for (let i = 0; i < n; i++) {
    s = (s * 48271) % 2147483647;
    out[i] = amplitude * ((s / 2147483647) * 2 - 1);
  }
  return out;
}

/** Met bout à bout plusieurs signaux. */
export function concat(...parts: Float32Array[]): Float32Array<ArrayBuffer> {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Plus grand écart entre deux échantillons voisins : une discontinuité s'y voit. */
export function maxStep(samples: ArrayLike<number>): number {
  let max = 0;
  for (let i = 1; i < samples.length; i++) {
    const d = Math.abs((samples[i] ?? 0) - (samples[i - 1] ?? 0));
    if (d > max) max = d;
  }
  return max;
}

/** Plus grand écart, échantillon par échantillon, entre deux signaux. */
export function maxDifference(
  a: ArrayLike<number>,
  b: ArrayLike<number>,
): number {
  let max = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    const d = Math.abs((a[i] ?? 0) - (b[i] ?? 0));
    if (d > max) max = d;
  }
  return max;
}
