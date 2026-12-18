/**
 * Une FFT complexe en place, base 2 (Cooley-Tukey itérative) : pour faire un
 * bruit d'un spectre EXACT (`noise.ts`) et le vérifier dans les tests. Hors de
 * l'entrée publique : un outil du calcul, pas une API.
 */

/**
 * Transforme `re` + i·`im` sur place ; `inverse` : la transformée inverse,
 * divisée par N. N, la longueur, est une puissance de deux.
 */
export function fft(re: Float64Array, im: Float64Array, inverse = false): void {
  const n = re.length;
  // Permutation par renversement des bits.
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; (j & bit) !== 0; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      const r = re[i] ?? 0;
      re[i] = re[j] ?? 0;
      re[j] = r;
      const m = im[i] ?? 0;
      im[i] = im[j] ?? 0;
      im[j] = m;
    }
  }
  const sign = inverse ? 1 : -1;
  for (let size = 2; size <= n; size <<= 1) {
    const half = size >> 1;
    const step = (sign * Math.PI) / half;
    for (let k = 0; k < half; k++) {
      // Chaque facteur calculé directement : aucune erreur cumulée sur 2^20 points.
      const wr = Math.cos(step * k);
      const wi = Math.sin(step * k);
      for (let i = k; i < n; i += size) {
        const j = i + half;
        const xr = re[j] ?? 0;
        const xi = im[j] ?? 0;
        const tr = wr * xr - wi * xi;
        const ti = wr * xi + wi * xr;
        const ur = re[i] ?? 0;
        const ui = im[i] ?? 0;
        re[i] = ur + tr;
        im[i] = ui + ti;
        re[j] = ur - tr;
        im[j] = ui - ti;
      }
    }
  }
  if (inverse)
    for (let i = 0; i < n; i++) {
      re[i] = (re[i] ?? 0) / n;
      im[i] = (im[i] ?? 0) / n;
    }
}
