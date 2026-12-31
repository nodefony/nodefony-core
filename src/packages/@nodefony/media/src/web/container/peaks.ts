/**
 * L'onde d'une piste, par bandes (ADR `0034-media-contrat.md` D16, tranche
 * fichier) : par colonne, le crête des graves, des médiums et des aigus —
 * la lecture d'un DJ (rekordbox « RGB » : graves, médiums, aigus) pour voir
 * d'un coup d'œil une voix, un battement, un silence. Calcul pur, sans DOM.
 *
 * Coût : par échantillon, la moyenne des canaux et deux filtres passe-bas à
 * un pôle (deux multiplications-additions) ; aucune allocation après la
 * création ; trois `Float32Array` de `columns` places.
 */

/** Graves sous {@link LOW_HZ}, aigus au-dessus de {@link HIGH_HZ}, médiums entre. */
export const LOW_HZ = 250;
export const HIGH_HZ = 2500;

/** L'onde d'une piste : `columns` crêtes par bande, 0 … 255 (255 : le plus fort de la piste, toutes bandes). */
export interface IWaveform {
  /** L'`id` de la piste dans le fichier. */
  readonly trackId: number;
  /** Longueur des trois tableaux. */
  readonly columns: number;
  /** La durée couverte, s (la colonne `i` couvre `[i, i + 1) × durationS / columns`). */
  readonly durationS: number;
  /** Crêtes sous {@link LOW_HZ}. */
  readonly low: Uint8Array<ArrayBuffer>;
  /** Crêtes entre {@link LOW_HZ} et {@link HIGH_HZ}. */
  readonly mid: Uint8Array<ArrayBuffer>;
  /** Crêtes au-dessus de {@link HIGH_HZ}. */
  readonly high: Uint8Array<ArrayBuffer>;
}

export interface IPeaks {
  /**
   * Des trames décodées : `planes[c]` le canal `c`, `frames` trames lues,
   * la première à la trame `at` de la présentation.
   */
  push(
    planes: readonly Float32Array[],
    channels: number,
    frames: number,
    at: number,
  ): void;
  result(trackId: number): IWaveform;
}

/** Le coefficient d'un passe-bas à un pôle de coupure `hz` (y += a (x − y)). */
const pole = (hz: number, rate: number): number =>
  1 - Math.exp((-2 * Math.PI * hz) / rate);

export function createPeaks(
  rate: number,
  columns: number,
  totalFrames: number,
): IPeaks {
  const n = Math.max(1, Math.floor(columns));
  const total = Math.max(1, totalFrames);
  const low = new Float32Array(n);
  const mid = new Float32Array(n);
  const high = new Float32Array(n);
  const a1 = pole(LOW_HZ, rate);
  const a2 = pole(HIGH_HZ, rate);
  let lp1 = 0;
  let lp2 = 0;
  return {
    push(planes, channels, frames, at) {
      const p0 = planes.at(0);
      if (p0 === undefined || channels < 1) return;
      // Mono et stéréo, le cas courant : sans boucle sur les canaux.
      const p1 = channels === 2 ? (planes.at(1) ?? p0) : p0;
      const many = channels > 2;
      const inv = 1 / channels;
      let i = 0;
      while (i < frames) {
        const f = at + i;
        if (f < 0) {
          i = Math.min(frames, -at);
          continue;
        }
        // En entiers (`f × n`, `(col + 1) × total` : exacts) : `f × (n / total)`
        // en flottant manque une frontière exacte (8 997 × 40 / 44 985 = 8 rendait
        // 7,999…, la fin de colonne retombait sur `f` : boucle sans fin).
        const col = Math.floor((f * n) / total);
        if (col >= n) return;
        // La fin de la colonne, en trames du bloc (au moins une trame : la
        // boucle avance toujours) ; la boucle intérieure ne calcule plus d'indice.
        const end = Math.min(
          frames,
          Math.max(i + 1, Math.ceil(((col + 1) * total) / n) - at),
        );
        let pl = low[col] ?? 0;
        let pm = mid[col] ?? 0;
        let ph = high[col] ?? 0;
        for (; i < end; i++) {
          let x: number;
          if (many) {
            x = 0;
            for (let c = 0; c < channels; c++) x += planes[c]?.[i] ?? 0;
            x *= inv;
          } else x = ((p0[i] ?? 0) + (p1[i] ?? 0)) * 0.5;
          lp1 += a1 * (x - lp1);
          lp2 += a2 * (x - lp2);
          const l = lp1 < 0 ? -lp1 : lp1;
          const m = lp2 - lp1 < 0 ? lp1 - lp2 : lp2 - lp1;
          const h = x - lp2 < 0 ? lp2 - x : x - lp2;
          if (l > pl) pl = l;
          if (m > pm) pm = m;
          if (h > ph) ph = h;
        }
        low[col] = pl;
        mid[col] = pm;
        high[col] = ph;
      }
    },
    result(trackId) {
      let max = 0;
      for (let i = 0; i < n; i++) {
        max = Math.max(max, low[i] ?? 0, mid[i] ?? 0, high[i] ?? 0);
      }
      const k = max > 0 ? 255 / max : 0;
      const q = (src: Float32Array): Uint8Array<ArrayBuffer> => {
        const out = new Uint8Array(n);
        for (let i = 0; i < n; i++) out[i] = Math.round((src[i] ?? 0) * k);
        return out;
      };
      return {
        trackId,
        columns: n,
        durationS: total / rate,
        low: q(low),
        mid: q(mid),
        high: q(high),
      };
    },
  };
}
