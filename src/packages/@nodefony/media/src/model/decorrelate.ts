/**
 * Les filtres de DÉCORRÉLATION de l'ITU-R BS.2127-1 §7.4 (ADR
 * `0034-media-contrat.md`, D23 bis) : un filtre passe-tout par enceinte, à phase
 * aléatoire, pour le chemin `diffuse` d'un objet. Même amplitude à toutes
 * les fréquences (aucune coloration), une phase différente par enceinte : les
 * signaux des enceintes ne se ressemblent plus, et un son étalé entoure au
 * lieu de se fondre en une image au centre. Isomorphe, aucun nœud audio.
 *
 * Calculés comme le renderer de référence de l'UER (`ear`,
 * `decorrelate.py`) et comparés à lui (`tests/bs2127/decorrelate.json`) :
 *  - 512 coefficients ; les phases des fréquences 1 … 255 tirées par un
 *    MT19937 initialisé par le RANG du canal dans la liste triée des noms
 *    BS.2051 de la disposition (LFE compris) ; continu et Nyquist à phase 0 ;
 *  - le filtre est la transformée de Fourier inverse réelle de `e^{iφ}` ;
 *  - le chemin direct est retardé de (512 − 1) / 2 = 255 échantillons pour
 *    rester aligné (`DECORRELATION_DELAY`).
 */
import { normalizeAzimuth, resolveLayout } from "./spatial";
import type { ISpeaker, SpeakerLayoutName } from "./spatial";

/** Longueur d'un filtre, en échantillons (référence : `size` = 512). */
export const DECORRELATION_SIZE = 512;
/** Retard du chemin direct, en échantillons : (taille − 1) / 2, arrondi en dessous. */
export const DECORRELATION_DELAY = (DECORRELATION_SIZE - 1) >> 1;

const MT_N = 624;
const MT_M = 397;

/**
 * Les `n` premiers tirages 32 bits d'un MT19937 initialisé par `seed`
 * (`init_genrand`, Matsumoto et Nishimura 1998 ; c'est l'initialisation de
 * `numpy.random.RandomState(seed)` pour un entier).
 */
export function mt19937(seed: number, n: number): Uint32Array {
  const mt = new Uint32Array(MT_N);
  mt[0] = seed >>> 0;
  for (let i = 1; i < MT_N; i++) {
    const p = mt[i - 1] ?? 0;
    mt[i] = (Math.imul(1812433253, p ^ (p >>> 30)) + i) >>> 0;
  }
  const out = new Uint32Array(n);
  let index = MT_N;
  for (let k = 0; k < n; k++) {
    if (index >= MT_N) {
      for (let i = 0; i < MT_N; i++) {
        const y =
          ((mt[i] ?? 0) & 0x80000000) |
          ((mt[(i + 1) % MT_N] ?? 0) & 0x7fffffff);
        mt[i] =
          (mt[(i + MT_M) % MT_N] ?? 0) ^ (y >>> 1) ^ (y & 1 ? 0x9908b0df : 0);
      }
      index = 0;
    }
    let y = mt[index++] ?? 0;
    y ^= y >>> 11;
    y ^= (y << 7) & 0x9d2c5680;
    y ^= (y << 15) & 0xefc60000;
    y ^= y >>> 18;
    out[k] = y >>> 0;
  }
  return out;
}

/**
 * Le filtre de décorrélation `id` (§7.4) : `size` coefficients, la
 * transformée inverse réelle d'une amplitude 1 à phase aléatoire. Calculée
 * directement par une table de cosinus et sinus (taille²/2 multiplications) :
 * une fois par disposition.
 */
export function decorrelationFilter(
  id: number,
  size = DECORRELATION_SIZE,
): Float64Array {
  const half = size >> 1;
  const rand = mt19937(id, half - 1);
  const cosPhi = new Float64Array(half);
  const sinPhi = new Float64Array(half);
  for (let k = 1; k < half; k++) {
    const phi = (2 * Math.PI * (rand[k - 1] ?? 0)) / 2 ** 32;
    cosPhi[k] = Math.cos(phi);
    sinPhi[k] = Math.sin(phi);
  }
  const cosT = new Float64Array(size);
  const sinT = new Float64Array(size);
  for (let m = 0; m < size; m++) {
    cosT[m] = Math.cos((2 * Math.PI * m) / size);
    sinT[m] = Math.sin((2 * Math.PI * m) / size);
  }
  // x[n] = (1/N)·(X₀ + X_{N/2}·(−1)ⁿ + 2·Σₖ cos(φₖ + 2πkn/N)), X₀ = X_{N/2} = 1.
  const h = new Float64Array(size);
  for (let n = 0; n < size; n++) {
    let s = 1 + (n & 1 ? -1 : 1);
    let m = 0;
    for (let k = 1; k < half; k++) {
      m += n;
      if (m >= size) m -= size;
      s +=
        2 *
        ((cosPhi[k] ?? 0) * (cosT[m] ?? 0) - (sinPhi[k] ?? 0) * (sinT[m] ?? 0));
    }
    h[n] = s / size;
  }
  return h;
}

/**
 * Le nom BS.2051 d'une enceinte de la couche du milieu, à partir de son
 * azimut (la lib compte à droite, l'ADM à gauche) : -30° → « M+030 »,
 * 110° → « M-110 », 180° → « M+180 » ; le LFE : « LFE1 ».
 */
export function bs2051Name(s: ISpeaker): string {
  if (s.lfe) return "LFE1";
  const adm = -normalizeAzimuth(s.azimuth);
  const a = adm === -180 ? 180 : Math.round(adm);
  return `M${a < 0 ? "-" : "+"}${String(Math.abs(a)).padStart(3, "0")}`;
}

/** Un filtre par canal de la disposition. */
export interface IDecorrelationFilter {
  /** Le canal de la disposition qu'il décorrèle. */
  readonly channel: number;
  /** Sa réponse impulsionnelle : 512 coefficients. */
  readonly filter: Float64Array;
}

const CACHE = new Map<string, readonly IDecorrelationFilter[]>();

/**
 * Les filtres d'une disposition, un par canal (LFE compris, comme la
 * référence ; à la console de ne pas l'employer) : le filtre d'un canal est
 * celui du RANG de son nom BS.2051 dans la liste triée des noms (à égalité,
 * l'ordre des canaux). Gardés en mémoire par jeu de noms.
 */
export function decorrelationFilters(
  layout: SpeakerLayoutName | readonly ISpeaker[],
): readonly IDecorrelationFilter[] {
  const speakers = resolveLayout(layout);
  const names = speakers.map(bs2051Name);
  const key = names.join(",");
  const cached = CACHE.get(key);
  if (cached !== undefined) return cached;
  // Tri des chaînes par unités de code : celui de Python pour ces noms ASCII.
  // oxlint-disable-next-line unicorn/no-array-sort -- `toSorted` est ES2023, le paquet compile en ES2022 ; le tableau vient de `slice`.
  const sorted = names.slice().sort();
  const made = speakers.map((s, i) => ({
    channel: s.channel,
    filter: decorrelationFilter(sorted.indexOf(names[i] ?? "")),
  }));
  CACHE.set(key, made);
  return made;
}
