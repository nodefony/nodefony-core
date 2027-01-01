/**
 * Le bruit de réglage (ADR `0034-media-contrat.md`, D19) : rose (même énergie par
 * octave) ou blanc (même énergie par hertz), calculé une fois, à lire EN
 * BOUCLE — comme le son d'alignement (`lineup.ts`).
 *
 * Référence : SMPTE ST 2095-1:2023 (bruit rose à bande limitée, Table 1) —
 * bande 10 Hz à 22,4 kHz (points à −3 dB), facteur de crête 11,5 à 12 dB,
 * niveau −21,5 dBFS RMS (= −18,5 dBFS AES17), période unique d'au moins
 * 10 s, chaque tiers d'octave de 20 Hz à 16 kHz à ±0,25 dB.
 *
 * Fait dans le domaine des fréquences [A] : chaque raie a l'amplitude exacte
 * du spectre voulu, une phase tirée d'un générateur déterministe (le même
 * signal partout, aucun hasard), puis une FFT inverse. D'où un bruit
 * PÉRIODIQUE dont la période est le tampon : la boucle n'a pas de jointure,
 * et les tiers d'octave tombent juste par construction — un filtre rose
 * temporel ne les tient qu'à un tirage près. La norme donne un générateur
 * d'exemple (annexe D, informative) : non repris, le signal se juge à la
 * Table 1, que les tests vérifient.
 */
import { GenerateError } from "./errors";
import { fft } from "./fft";

/** Niveau du bruit rose de SMPTE ST 2095-1:2023, Table 1 : −21,5 dBFS RMS (−18,5 dBFS AES17). */
export const ST2095_RMS_DBFS = -21.5;
/**
 * Le « niveau du signal d'alignement » en valeur efficace, pour le niveau
 * d'écoute de référence (UER Tech 3276 §2.5 ; UIT-R BS.1116-3 §8.4.1) :
 * −18 dB sous la pleine échelle. Ni l'un ni l'autre ne dit si ce dBFS est
 * RMS ou AES17 (3 dB d'écart, ST 2095-1 §4.6-4.8) : RMS ici [A].
 */
export const ALIGNMENT_RMS_DBFS = -18;

/** Réglages d'un bruit ; seule `sampleRate` est requise. */
export interface INoiseOptions {
  /** Fréquence d'échantillonnage du contexte audio, Hz (ST 2095-1 : 48 ou 96 kHz ; les autres, au mieux [A]). */
  readonly sampleRate: number;
  /** `pink` (défaut) ou `white`. */
  readonly color?: "pink" | "white" | undefined;
  /** Valeur efficace, dBFS RMS (pleine échelle = crête 1) ; défaut {@link ST2095_RMS_DBFS}. */
  readonly rmsDbfs?: number | undefined;
  /** Voies DÉCORRÉLÉES (un tirage chacune) ; 1 par défaut. */
  readonly channels?: number | undefined;
  /** Bord bas de la bande (−3 dB, Butterworth d'ordre 4), Hz ; 10 par défaut. */
  readonly lowHz?: number | undefined;
  /**
   * Bord haut (−3 dB, Butterworth d'ordre 4 par transformée bilinéaire, comme
   * l'exemple de ST 2095-1) ; 22 400 par défaut. Au-delà de la moitié de la
   * fréquence d'échantillonnage (44,1 kHz), aucun : Nyquist borne [A].
   */
  readonly highHz?: number | undefined;
  /** Graine du tirage des phases ; 1 par défaut. */
  readonly seed?: number | undefined;
}

/** Un bruit à lire en boucle. */
export interface INoise {
  /** En Hz, celle demandée. */
  readonly sampleRate: number;
  /** Durée d'un tour, s : la période, au moins 10 s (ST 2095-1, Table 1). */
  readonly seconds: number;
  /** À copier dans un `AudioBuffer` (`copyToChannel`). */
  readonly channels: readonly Float32Array<ArrayBuffer>[];
  /** La valeur efficace demandée, dBFS. */
  readonly rmsDbfs: number;
}

/** Facteur de crête visé, dB : le haut de 11,5 à 12 dB (ST 2095-1, Table 1). */
const CREST_DB = 12;

/** Générateur déterministe (mulberry32) : des phases reproductibles. */
const random = (seed: number): (() => number) => {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
};

/**
 * Le bruit. Lève {@link GenerateError} `option` : fréquence, niveau, bande
 * ou nombre de voies hors bornes.
 */
export function calibrationNoise(options: INoiseOptions): INoise {
  const rate = options.sampleRate;
  const rmsDbfs = options.rmsDbfs ?? ST2095_RMS_DBFS;
  const count = options.channels ?? 1;
  const low = options.lowHz ?? 10;
  const high = options.highHz ?? 22_400;
  const pink = (options.color ?? "pink") === "pink";
  if (
    !(Number.isInteger(rate) && rate >= 8000 && rate <= 384_000) ||
    !(rmsDbfs <= -CREST_DB && Number.isFinite(rmsDbfs)) ||
    !(Number.isInteger(count) && count >= 1 && count <= 32) ||
    !(low > 0 && high > low) ||
    !["pink", "white"].includes(options.color ?? "pink")
  )
    throw new GenerateError("option", "bruit : réglage hors de ses bornes");
  // La période : la plus petite puissance de deux d'au moins 10 s
  // (2^19 à 48 kHz : 10,92 s, comme l'exemple de la norme, annexe G).
  let n = 1;
  while (n < 10 * rate) n <<= 1;
  const half = n / 2;
  const target = 10 ** (rmsDbfs / 20);
  const ceiling = target * 10 ** (CREST_DB / 20);
  // Bande : |H|² de deux Butterworth d'ordre 4 ; le haut par transformée
  // bilinéaire (tan), aucun au-delà de Nyquist.
  const wh = high < rate / 2 ? Math.tan((Math.PI * high) / rate) : Infinity;
  const gain = new Float64Array(half);
  for (let k = 1; k < half; k++) {
    const f = (k * rate) / n;
    const hp = 1 / (1 + (low / f) ** 8);
    const lp = 1 / (1 + (Math.tan((Math.PI * f) / rate) / wh) ** 8);
    // Rose : puissance en 1/f, amplitude en 1/√f.
    gain[k] = Math.sqrt((hp * lp) / (pink ? f : 1));
  }
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  const channels: Float32Array<ArrayBuffer>[] = [];
  for (let c = 0; c < count; c++) {
    const next = random((options.seed ?? 1) + 7919 * c);
    re.fill(0);
    im.fill(0);
    for (let k = 1; k < half; k++) {
      const a = gain[k] ?? 0;
      const phi = 2 * Math.PI * next();
      re[k] = a * Math.cos(phi);
      im[k] = a * Math.sin(phi);
      // Spectre hermitien : un signal réel.
      re[n - k] = re[k] ?? 0;
      im[n - k] = -(im[k] ?? 0);
    }
    fft(re, im, true);
    // Au niveau, puis les crêtes ramenées à 12 dB au-dessus de la valeur
    // efficace (≈ 4 écarts-types : quelques dizaines d'échantillons par
    // période) — deux tours, l'écrêtage baissant un peu la valeur efficace.
    let k = 0;
    for (let pass = 0; pass < 3; pass++) {
      let sum = 0;
      for (let i = 0; i < n; i++) sum += (re[i] ?? 0) ** 2;
      k = target / Math.sqrt(sum / n);
      if (pass === 2) break;
      const clip = ceiling / k;
      for (let i = 0; i < n; i++) {
        const v = re[i] ?? 0;
        re[i] = v > clip ? clip : v < -clip ? -clip : v;
      }
    }
    const out = new Float32Array(n);
    for (let i = 0; i < n; i++) out[i] = (re[i] ?? 0) * k;
    channels.push(out);
  }
  return { sampleRate: rate, seconds: n / rate, channels, rmsDbfs };
}
