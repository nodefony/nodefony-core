/**
 * Banc du rendu binaural (ADR D22, étape 1) — le calcul, hors de la lib :
 * lecture des HRIR de SADIE II v2-2 (un WAV par direction), harmoniques
 * sphériques réelles (AmbiX : ordre ACN, normalisation SN3D, sans phase de
 * Condon-Shortley), décodeur binaural fixe par moindres carrés pondérés et
 * par MagLS (Schörkhuber, Zaunschirm, Höldrich, « Binaural Rendering of
 * Ambisonic Signals via Magnitude Least Squares », DAGA 2018), mesures
 * d'écart à la HRIR mesurée.
 *
 * Azimut de la LIB : degrés, positif à DROITE (D14). SADIE et AmbiX comptent
 * à gauche (« Azimuth is measured anti-clockwise ») : le signe change.
 */
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { runInThisContext } from "node:vm";
import { fft } from "../src/generate/fft";

export const SADIE_DIR_ENV = "NODEFONY_SADIE_DIR";
const RAD = Math.PI / 180;

/** Le dossier de SADIE II v2-2 (Zenodo 12092466, `D1.zip` décompressé), ou `null`. */
export function sadieDir(): string | null {
  const dir =
    process.env[SADIE_DIR_ENV] ??
    join(homedir(), ".cache/nodefony-media/sadie-ii-v2-2");
  return existsSync(join(dir, "D1/D1_HRIR_WAV/48K_24bit")) ? dir : null;
}

/** Un WAV PCM 16/24 bits ou flottant 32 bits, voies séparées. */
export function readWav(bytes: Uint8Array): {
  rate: number;
  channels: Float32Array[];
} {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const id = (at: number): string =>
    String.fromCharCode(
      v.getUint8(at),
      v.getUint8(at + 1),
      v.getUint8(at + 2),
      v.getUint8(at + 3),
    );
  if (id(0) !== "RIFF" || id(8) !== "WAVE") throw new Error("pas un WAV");
  let format = 0;
  let count = 0;
  let rate = 0;
  let bits = 0;
  let at = 12;
  while (at + 8 <= v.byteLength) {
    const size = v.getUint32(at + 4, true);
    const body = at + 8;
    if (id(at) === "fmt ") {
      format = v.getUint16(body, true);
      count = v.getUint16(body + 2, true);
      rate = v.getUint32(body + 4, true);
      bits = v.getUint16(body + 14, true);
      if (format === 0xfffe) format = v.getUint16(body + 24, true);
    } else if (id(at) === "data") {
      const width = bits / 8;
      const frames = Math.floor(size / (width * count));
      const channels = Array.from(
        { length: count },
        () => new Float32Array(frames),
      );
      for (let i = 0; i < frames; i++)
        for (let c = 0; c < count; c++) {
          const p = body + (i * count + c) * width;
          let x: number;
          if (format === 3 && bits === 32) x = v.getFloat32(p, true);
          else if (bits === 16) x = v.getInt16(p, true) / 32768;
          else if (bits === 24)
            x =
              (v.getUint8(p) |
                (v.getUint8(p + 1) << 8) |
                (v.getInt8(p + 2) << 16)) /
              8388608;
          else throw new Error(`WAV : ${bits} bits non lus`);
          (channels[c] as Float32Array)[i] = x;
        }
      return { rate, channels };
    }
    at = body + size + (size & 1);
  }
  throw new Error("WAV sans données");
}

/** Un WAV PCM 16 bits. */
export function writeWav(
  rate: number,
  channels: readonly Float32Array[],
): Uint8Array {
  const frames = channels[0]?.length ?? 0;
  const n = channels.length;
  const out = new Uint8Array(44 + frames * n * 2);
  const v = new DataView(out.buffer);
  const put = (at: number, s: string): void => {
    for (let i = 0; i < 4; i++) v.setUint8(at + i, s.charCodeAt(i));
  };
  put(0, "RIFF");
  v.setUint32(4, 36 + frames * n * 2, true);
  put(8, "WAVE");
  put(12, "fmt ");
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, n, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * n * 2, true);
  v.setUint16(32, n * 2, true);
  v.setUint16(34, 16, true);
  put(36, "data");
  v.setUint32(40, frames * n * 2, true);
  for (let i = 0; i < frames; i++)
    for (let c = 0; c < n; c++) {
      const x = Math.max(-1, Math.min(1, channels[c]?.[i] ?? 0));
      v.setInt16(44 + (i * n + c) * 2, Math.round(x * 32767), true);
    }
  return out;
}

/**
 * Les harmoniques sphériques réelles, en JavaScript nu : la MÊME source sert
 * au calcul (Node) et au graphe du banc (Node et Chrome).
 * `sh(order, az, el, out)` : az, el en radians, convention AmbiX (azimut à
 * gauche) ; `out[n² + n + m]`, SN3D, sans phase de Condon-Shortley.
 */
export const SH_JS = `function sh(order, az, el, out) {
  const x = Math.sin(el);
  const c = Math.cos(el);
  for (let m = 0; m <= order; m++) {
    let pmm = 1;
    for (let i = 1; i <= m; i++) pmm *= (2 * i - 1) * c;
    let prev = 0;
    let cur = pmm;
    for (let n = m; n <= order; n++) {
      let p = pmm;
      if (n === m + 1) p = x * (2 * m + 1) * pmm;
      else if (n > m + 1) p = ((2 * n - 1) * x * cur - (n + m - 1) * prev) / (n - m);
      if (n > m) { prev = cur; cur = p; }
      let ratio = 1;
      for (let i = n - m + 1; i <= n + m; i++) ratio /= i;
      const norm = Math.sqrt((m === 0 ? 1 : 2) * ratio);
      if (m === 0) out[n * n + n] = norm * p;
      else {
        out[n * n + n + m] = norm * p * Math.cos(m * az);
        out[n * n + n - m] = norm * p * Math.sin(m * az);
      }
    }
  }
  return out;
}`;

type ShFn = (
  order: number,
  az: number,
  el: number,
  out: Float64Array,
) => Float64Array;

/** Les harmoniques d'une direction de la LIB (degrés, azimut à droite). */
export function shOf(
  order: number,
  azimuth: number,
  elevation = 0,
): Float64Array {
  return sh(
    order,
    -azimuth * RAD,
    elevation * RAD,
    new Float64Array((order + 1) ** 2),
  );
}

/** +1 si l'harmonique est paire en azimut (m ≥ 0), −1 sinon : la symétrie gauche/droite. */
export function mirrorSign(acn: number): number {
  const n = Math.floor(Math.sqrt(acn));
  return acn - n * n - n >= 0 ? 1 : -1;
}

/** Un jeu de HRIR : directions (convention AmbiX, degrés), réponses, poids de quadrature. */
export interface IHrirSet {
  readonly rate: number;
  readonly taps: number;
  readonly az: Float64Array;
  readonly el: Float64Array;
  readonly left: Float32Array[];
  readonly right: Float32Array[];
  /** Angle solide de chaque direction (sr), somme 4π. */
  readonly weight: Float64Array;
}

/** Les HRIR de la tête KU100 (D1) de SADIE II, à 44,1 ou 48 kHz. */
export function readSadie(dir: string, rate: 44100 | 48000): IHrirSet {
  const sub = join(
    dir,
    "D1/D1_HRIR_WAV",
    rate === 48000 ? "48K_24bit" : "44K_16bit",
  );
  const names = readdirSync(sub)
    .filter((n) => n.endsWith(".wav"))
    .toSorted();
  const az = new Float64Array(names.length);
  const el = new Float64Array(names.length);
  const left: Float32Array[] = [];
  const right: Float32Array[] = [];
  names.forEach((name, q) => {
    const m = /^azi_(-?[\d,]+)_ele_(-?[\d,]+)\.wav$/.exec(name);
    if (m === null) throw new Error(`nom inattendu : ${name}`);
    az[q] = Number.parseFloat((m.at(1) ?? "").replace(",", "."));
    el[q] = Number.parseFloat((m.at(2) ?? "").replace(",", "."));
    const w = readWav(readFileSync(join(sub, name)));
    if (w.rate !== rate) throw new Error(`${name} : ${w.rate} Hz`);
    left.push(w.channels[0] ?? new Float32Array(0));
    right.push(w.channels[1] ?? new Float32Array(0));
  });
  return {
    rate,
    taps: left[0]?.length ?? 0,
    az,
    el,
    left,
    right,
    weight: ringWeights(az, el),
  };
}

/**
 * Poids de quadrature d'une grille en anneaux : la bande de chaque anneau va
 * jusqu'au milieu des anneaux voisins ; dans l'anneau, chaque point prend la
 * moitié des écarts à ses voisins (les pas ne sont pas réguliers).
 */
export function ringWeights(az: Float64Array, el: Float64Array): Float64Array {
  const rings = new Map<number, number[]>();
  el.forEach((e, q) => {
    const key = Math.round(e * 10) / 10;
    const list = rings.get(key) ?? [];
    list.push(q);
    rings.set(key, list);
  });
  const levels = [...rings.keys()].toSorted((a, b) => a - b);
  const w = new Float64Array(az.length);
  levels.forEach((e, i) => {
    const lo = i === 0 ? -90 : (e + (levels[i - 1] ?? e)) / 2;
    const hi = i === levels.length - 1 ? 90 : (e + (levels[i + 1] ?? e)) / 2;
    const band = 2 * Math.PI * (Math.sin(hi * RAD) - Math.sin(lo * RAD));
    const list = (rings.get(e) ?? []).toSorted(
      (a, b) => (az[a] ?? 0) - (az[b] ?? 0),
    );
    const k = list.length;
    list.forEach((q, j) => {
      if (k === 1) {
        w[q] = band;
        return;
      }
      const a = az[q] ?? 0;
      const before = az[list[(j - 1 + k) % k] ?? q] ?? 0;
      const after = az[list[(j + 1) % k] ?? q] ?? 0;
      const gap = (((a - before + 360) % 360) + ((after - a + 360) % 360)) / 2;
      w[q] = (band * gap) / 360;
    });
  });
  return w;
}

/** Inverse d'une matrice symétrique définie positive (Gauss-Jordan, pivot partiel). */
function invert(a: Float64Array, k: number): Float64Array {
  const m = Float64Array.from(a);
  const inv = new Float64Array(k * k);
  for (let i = 0; i < k; i++) inv[i * k + i] = 1;
  for (let col = 0; col < k; col++) {
    let piv = col;
    for (let r = col + 1; r < k; r++)
      if (Math.abs(m[r * k + col] ?? 0) > Math.abs(m[piv * k + col] ?? 0))
        piv = r;
    for (let j = 0; j < k; j++) {
      const t = m[col * k + j] ?? 0;
      m[col * k + j] = m[piv * k + j] ?? 0;
      m[piv * k + j] = t;
      const u = inv[col * k + j] ?? 0;
      inv[col * k + j] = inv[piv * k + j] ?? 0;
      inv[piv * k + j] = u;
    }
    const d = m[col * k + col] ?? 1;
    for (let j = 0; j < k; j++) {
      m[col * k + j] = (m[col * k + j] ?? 0) / d;
      inv[col * k + j] = (inv[col * k + j] ?? 0) / d;
    }
    for (let r = 0; r < k; r++) {
      if (r === col) continue;
      const f = m[r * k + col] ?? 0;
      if (f === 0) continue;
      for (let j = 0; j < k; j++) {
        m[r * k + j] = (m[r * k + j] ?? 0) - f * (m[col * k + j] ?? 0);
        inv[r * k + j] = (inv[r * k + j] ?? 0) - f * (inv[col * k + j] ?? 0);
      }
    }
  }
  return inv;
}

/**
 * Le retard d'arrivée commun du jeu (échantillons) : la plus précoce des
 * attaques (premier échantillon à −20 dB de la crête), moins 2 de marge.
 */
export function commonOnset(set: IHrirSet): number {
  let first = set.taps;
  for (const ears of [set.left, set.right])
    for (const x of ears) {
      let peak = 0;
      for (const v of x) peak = Math.max(peak, Math.abs(v));
      for (let i = 0; i < x.length; i++)
        if (Math.abs(x[i] ?? 0) >= 0.1 * peak) {
          first = Math.min(first, i);
          break;
        }
    }
  return Math.max(0, first - 2);
}

/** Un décodeur binaural fixe : un filtre par canal ambisonique et par oreille. */
export interface IDecoder {
  readonly order: number;
  readonly rate: number;
  readonly taps: number;
  /** MagLS au-dessus de cette fréquence (Hz) ; `null` : moindres carrés partout. */
  readonly cutoff: number | null;
  readonly symmetric: boolean;
  readonly left: Float32Array[];
  readonly right: Float32Array[];
  /** Part d'énergie coupée en tronquant à `taps` (la pire des voies). */
  readonly truncation: number;
}

export interface IDesign {
  readonly order: number;
  readonly cutoff: number | null;
  /** Données rendues symétriques (oreille gauche + droite miroir) : `right = signe · left`. */
  readonly symmetric: boolean;
  readonly taps?: number;
  readonly nfft?: number;
}

/**
 * Le décodeur : par fréquence, les coefficients c qui minimisent
 * Σ_q w_q |Σ_k Y_qk c_k − H_q|² (moindres carrés pondérés) ; au-dessus de
 * `cutoff`, MagLS : la cible garde le module mesuré et prend la phase de la
 * reconstruction à la fréquence précédente (DAGA 2018, §3).
 */
export function designDecoder(set: IHrirSet, d: IDesign): IDecoder {
  const { order, cutoff, symmetric } = d;
  const taps = d.taps ?? set.taps;
  const nfft = d.nfft ?? 512;
  const bins = nfft / 2 + 1;
  const K = (order + 1) ** 2;
  // Les points : chaque direction ; en symétrique, l'oreille droite y est
  // l'oreille gauche de la direction miroir.
  const Q = set.az.length;
  const pts = symmetric ? 2 * Q : Q;
  const Y = new Float64Array(pts * K);
  const w = new Float64Array(pts);
  const y = new Float64Array(K);
  for (let p = 0; p < pts; p++) {
    const q = p % Q;
    const mirror = p >= Q;
    sh(
      order,
      (mirror ? -1 : 1) * (set.az[q] ?? 0) * RAD,
      (set.el[q] ?? 0) * RAD,
      y,
    );
    Y.set(y, p * K);
    w[p] = (set.weight[q] ?? 0) / (symmetric ? 2 : 1);
  }
  // G = Yᵀ W Y, régularisée d'un millionième de sa trace ; P = G⁻¹ Yᵀ W.
  const G = new Float64Array(K * K);
  for (let p = 0; p < pts; p++)
    for (let i = 0; i < K; i++)
      for (let j = 0; j < K; j++)
        G[i * K + j] =
          (G[i * K + j] ?? 0) +
          (w[p] ?? 0) * (Y[p * K + i] ?? 0) * (Y[p * K + j] ?? 0);
  let trace = 0;
  for (let i = 0; i < K; i++) trace += G[i * K + i] ?? 0;
  for (let i = 0; i < K; i++)
    G[i * K + i] = (G[i * K + i] ?? 0) + (1e-6 * trace) / K;
  const Gi = invert(G, K);
  const P = new Float64Array(K * pts);
  for (let k = 0; k < K; k++)
    for (let p = 0; p < pts; p++) {
      let s = 0;
      for (let j = 0; j < K; j++)
        s += (Gi[k * K + j] ?? 0) * (Y[p * K + j] ?? 0);
      P[k * pts + p] = s * (w[p] ?? 0);
    }
  // Le retard d'arrivée commun est retiré avant le calcul et rendu après :
  // au-dessus de `cutoff`, MagLS fige la phase ; sans ce retrait, l'aigu
  // tomberait AVANT l'instant zéro (repli circulaire, filtres tronqués).
  const d0 = commonOnset(set);
  const ears = symmetric ? (["left"] as const) : (["left", "right"] as const);
  const out: Record<"left" | "right", Float32Array[]> = { left: [], right: [] };
  let truncation = 0;
  const re = new Float64Array(nfft);
  const im = new Float64Array(nfft);
  for (const ear of ears) {
    // Spectres mesurés, [bin][point].
    const hr = new Float64Array(bins * pts);
    const hi = new Float64Array(bins * pts);
    for (let p = 0; p < pts; p++) {
      const q = p % Q;
      const src = (p < Q && ear === "left" ? set.left : set.right).at(q);
      if (src === undefined) throw new Error(`réponse ${q} absente`);
      re.fill(0);
      im.fill(0);
      for (let i = 0; i < src.length; i++)
        re[(i - d0 + nfft) % nfft] = src[i] ?? 0;
      fft(re, im);
      for (let b = 0; b < bins; b++) {
        hr[b * pts + p] = re[b] ?? 0;
        hi[b * pts + p] = im[b] ?? 0;
      }
    }
    const cr = new Float64Array(bins * K);
    const ci = new Float64Array(bins * K);
    const tr = new Float64Array(pts);
    const ti = new Float64Array(pts);
    const kMag = cutoff === null ? bins : Math.ceil((cutoff * nfft) / set.rate);
    for (let b = 0; b < bins; b++) {
      if (b < kMag || b === 0) {
        tr.set(hr.subarray(b * pts, (b + 1) * pts));
        ti.set(hi.subarray(b * pts, (b + 1) * pts));
      } else {
        for (let p = 0; p < pts; p++) {
          let xr = 0;
          let xi = 0;
          for (let k = 0; k < K; k++) {
            xr += (Y[p * K + k] ?? 0) * (cr[(b - 1) * K + k] ?? 0);
            xi += (Y[p * K + k] ?? 0) * (ci[(b - 1) * K + k] ?? 0);
          }
          const mag = Math.hypot(hr[b * pts + p] ?? 0, hi[b * pts + p] ?? 0);
          const ph = Math.atan2(xi, xr);
          tr[p] = mag * Math.cos(ph);
          ti[p] = mag * Math.sin(ph);
        }
      }
      for (let k = 0; k < K; k++) {
        let sr = 0;
        let si = 0;
        for (let p = 0; p < pts; p++) {
          const f = P[k * pts + p] ?? 0;
          sr += f * (tr[p] ?? 0);
          si += f * (ti[p] ?? 0);
        }
        cr[b * K + k] = sr;
        ci[b * K + k] = b === 0 || b === bins - 1 ? 0 : si;
        if (b === 0 || b === bins - 1) cr[b * K + k] = sr;
      }
    }
    for (let k = 0; k < K; k++) {
      re.fill(0);
      im.fill(0);
      for (let b = 0; b < bins; b++) {
        re[b] = cr[b * K + k] ?? 0;
        im[b] = ci[b * K + k] ?? 0;
        if (b > 0 && b < bins - 1) {
          re[nfft - b] = re[b] ?? 0;
          im[nfft - b] = -(im[b] ?? 0);
        }
      }
      fft(re, im, true);
      // Le retard rendu : ce qui précède l'instant zéro revient avant lui.
      const shifted = new Float64Array(nfft);
      for (let i = 0; i < nfft; i++)
        shifted[i] = re[(i - d0 + nfft) % nfft] ?? 0;
      re.set(shifted);
      let all = 0;
      let kept = 0;
      for (let i = 0; i < nfft; i++) {
        const e = (re[i] ?? 0) ** 2;
        all += e;
        if (i < taps) kept += e;
      }
      if (all > 0) truncation = Math.max(truncation, 1 - kept / all);
      const filt = new Float32Array(taps);
      const fade = Math.min(32, taps >> 3);
      for (let i = 0; i < taps; i++) {
        const t = i - (taps - fade);
        const g =
          t < 0 ? 1 : 0.5 * (1 + Math.cos((Math.PI * (t + 1)) / (fade + 1)));
        filt[i] = (re[i] ?? 0) * g;
      }
      out[ear].push(filt);
    }
  }
  if (symmetric)
    out.right = out.left.map((f, k) => {
      const s = mirrorSign(k);
      return s === 1 ? f : f.map((x) => -x);
    });
  return {
    order,
    rate: set.rate,
    taps,
    cutoff,
    symmetric,
    left: out.left,
    right: out.right,
    truncation,
  };
}

/** La HRIR que rend le décodeur pour une direction de la LIB : Σ_k y_k W_k. */
export function decodedHrir(
  dec: IDecoder,
  azimuth: number,
  elevation = 0,
): [Float64Array, Float64Array] {
  const y = shOf(dec.order, azimuth, elevation);
  const l = new Float64Array(dec.taps);
  const r = new Float64Array(dec.taps);
  y.forEach((g, k) => {
    const fl = dec.left.at(k);
    const fr = dec.right.at(k);
    if (fl === undefined || fr === undefined)
      throw new Error(`filtre ${k} absent`);
    for (let i = 0; i < dec.taps; i++) {
      l[i] = (l[i] ?? 0) + g * (fl[i] ?? 0);
      r[i] = (r[i] ?? 0) + g * (fr[i] ?? 0);
    }
  });
  return [l, r];
}

/** L'indice de la direction mesurée la plus proche d'une direction de la LIB. */
export function nearest(set: IHrirSet, azimuth: number, elevation = 0): number {
  const a = -azimuth * RAD;
  const e = elevation * RAD;
  const v = [Math.cos(e) * Math.cos(a), Math.cos(e) * Math.sin(a), Math.sin(e)];
  let best = 0;
  let dot = -2;
  for (let q = 0; q < set.az.length; q++) {
    const qa = (set.az[q] ?? 0) * RAD;
    const qe = (set.el[q] ?? 0) * RAD;
    const d =
      (v[0] ?? 0) * Math.cos(qe) * Math.cos(qa) +
      (v[1] ?? 0) * Math.cos(qe) * Math.sin(qa) +
      (v[2] ?? 0) * Math.sin(qe);
    if (d > dot) {
      dot = d;
      best = q;
    }
  }
  return best;
}

const EVAL_N = 8192;
/** Les tiers d'octave de 100 Hz à 16 kHz (centres nominaux base 10, CEI 61260-1). */
export const THIRDS = Array.from(
  { length: 23 },
  (_, i) => 100 * 10 ** (i / 10),
);

function spectrum(x: ArrayLike<number>): {
  re: Float64Array;
  im: Float64Array;
} {
  const re = new Float64Array(EVAL_N);
  const im = new Float64Array(EVAL_N);
  for (let i = 0; i < x.length && i < EVAL_N; i++) re[i] = x[i] ?? 0;
  fft(re, im);
  return { re, im };
}

/** Énergie par tiers d'octave (dB). */
export function thirdOctaves(x: ArrayLike<number>, rate: number): Float64Array {
  const { re, im } = spectrum(x);
  return Float64Array.from(THIRDS, (fc) => {
    const lo = Math.ceil((fc * 2 ** (-1 / 6) * EVAL_N) / rate);
    const hi = Math.floor((fc * 2 ** (1 / 6) * EVAL_N) / rate);
    let e = 0;
    for (let b = lo; b <= hi; b++) e += (re[b] ?? 0) ** 2 + (im[b] ?? 0) ** 2;
    return 10 * Math.log10(e + 1e-30);
  });
}

/**
 * Retard interaural (µs, positif : la gauche est en avance) : crête de
 * l'intercorrélation des deux oreilles filtrées sous 1,5 kHz, à ±1 ms,
 * affinée par une parabole.
 */
export function itdOf(
  l: ArrayLike<number>,
  r: ArrayLike<number>,
  rate: number,
): number {
  const a = spectrum(l);
  const b = spectrum(r);
  const re = new Float64Array(EVAL_N);
  const im = new Float64Array(EVAL_N);
  const top = Math.floor((1500 * EVAL_N) / rate);
  for (let k = 0; k <= top; k++) {
    // R · conj(L) : la crête tombe au retard de la droite sur la gauche.
    const xr =
      (b.re[k] ?? 0) * (a.re[k] ?? 0) + (b.im[k] ?? 0) * (a.im[k] ?? 0);
    const xi =
      (b.im[k] ?? 0) * (a.re[k] ?? 0) - (b.re[k] ?? 0) * (a.im[k] ?? 0);
    re[k] = xr;
    im[k] = xi;
    if (k > 0) {
      re[EVAL_N - k] = xr;
      im[EVAL_N - k] = -xi;
    }
  }
  fft(re, im, true);
  const span = Math.ceil(rate / 1000);
  let best = 0;
  for (let lag = -span; lag <= span; lag++)
    if (
      (re[(lag + EVAL_N) % EVAL_N] ?? 0) > (re[(best + EVAL_N) % EVAL_N] ?? 0)
    )
      best = lag;
  const at = (lag: number): number => re[(lag + EVAL_N) % EVAL_N] ?? 0;
  const y0 = at(best - 1);
  const y1 = at(best);
  const y2 = at(best + 1);
  const den = y0 - 2 * y1 + y2;
  const frac = den === 0 ? 0 : (0.5 * (y0 - y2)) / den;
  return ((best + frac) / rate) * 1e6;
}

/** L'écart d'un décodeur à la mesure, pour une direction de la LIB. */
export interface IDirectionError {
  readonly azimuth: number;
  readonly elevation: number;
  /** Écart par tiers d'octave (dB), oreille gauche puis droite. */
  readonly left: Float64Array;
  readonly right: Float64Array;
  readonly itdMeasured: number;
  readonly itdDecoded: number;
}

export function directionError(
  set: IHrirSet,
  dec: IDecoder,
  azimuth: number,
  elevation = 0,
): IDirectionError {
  const q = nearest(set, azimuth, elevation);
  // La direction exacte de la mesure (la grille a des pas de 0,9°).
  const az = -(set.az[q] ?? 0);
  const el = set.el[q] ?? 0;
  const [l, r] = decodedHrir(dec, az, el);
  const ml = set.left[q] ?? new Float32Array(0);
  const mr = set.right[q] ?? new Float32Array(0);
  const dl = thirdOctaves(l, set.rate);
  const dr = thirdOctaves(r, set.rate);
  const rl = thirdOctaves(ml, set.rate);
  const rr = thirdOctaves(mr, set.rate);
  return {
    azimuth: az,
    elevation: el,
    left: dl.map((x, i) => x - (rl[i] ?? 0)),
    right: dr.map((x, i) => x - (rr[i] ?? 0)),
    itdMeasured: itdOf(ml, mr, set.rate),
    itdDecoded: itdOf(l, r, set.rate),
  };
}

/**
 * L'écart moyen sur toute la sphère (moyenne pondérée des énergies par tiers
 * d'octave, les deux oreilles) : le timbre que le décodeur ajoute en champ
 * diffus.
 */
export function diffuseError(
  set: IHrirSet,
  dec: IDecoder,
  step = 7,
): Float64Array {
  const sumD = new Float64Array(THIRDS.length);
  const sumM = new Float64Array(THIRDS.length);
  for (let q = 0; q < set.az.length; q += step) {
    const w = set.weight[q] ?? 0;
    const [l, r] = decodedHrir(dec, -(set.az[q] ?? 0), set.el[q] ?? 0);
    for (const [d, m] of [
      [l, set.left.at(q)],
      [r, set.right.at(q)],
    ] as const) {
      if (m === undefined) throw new Error(`réponse ${q} absente`);
      const a = thirdOctaves(d, set.rate);
      const b = thirdOctaves(m, set.rate);
      for (let i = 0; i < THIRDS.length; i++) {
        sumD[i] = (sumD[i] ?? 0) + w * 10 ** ((a[i] ?? 0) / 10);
        sumM[i] = (sumM[i] ?? 0) + w * 10 ** ((b[i] ?? 0) / 10);
      }
    }
  }
  return sumD.map((x, i) => 10 * Math.log10(x / (sumM[i] ?? 1)));
}

/**
 * Le processeur de l'encodeur en `AudioWorklet` : une entrée mono, `(N+1)²`
 * voies ; azimut et élévation (degrés, LIB) lus au début du bloc, les gains
 * glissent linéairement du bloc précédent à celui-ci, échantillon par
 * échantillon.
 */
export const WORKLET_JS = `${SH_JS}
class AmbiEncoder extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: "azimuth", defaultValue: 0, automationRate: "k-rate" },
      { name: "elevation", defaultValue: 0, automationRate: "k-rate" },
    ];
  }
  constructor(options) {
    super();
    this.order = options.processorOptions.order;
    const k = (this.order + 1) ** 2;
    this.prev = new Float64Array(k);
    this.next = new Float64Array(k);
    this.first = true;
  }
  process(inputs, outputs, parameters) {
    const input = inputs[0][0];
    const out = outputs[0];
    const az = parameters.azimuth[0];
    const el = parameters.elevation[0];
    sh(this.order, (-az * Math.PI) / 180, (el * Math.PI) / 180, this.next);
    if (this.first) { this.prev.set(this.next); this.first = false; }
    const n = out[0].length;
    for (let k = 0; k < out.length; k++) {
      const ch = out[k];
      const a = this.prev[k];
      const step = (this.next[k] - a) / n;
      if (input === undefined) { ch.fill(0); continue; }
      for (let i = 0; i < n; i++) ch[i] = input[i] * (a + step * (i + 1));
    }
    this.prev.set(this.next);
    return true;
  }
}
registerProcessor("ambi-encoder", AmbiEncoder);`;

/**
 * Le graphe du banc, en JavaScript nu : la même source dans Node et dans
 * Chrome. `(ctx, spec) => void`, la sortie stéréo sur `ctx.destination`.
 *
 * - `spec.render` : `"C"` (ambisonie + décodeur fixe), `"A"` (`PannerNode`
 *   HRTF du moteur), `"ref"` (la HRIR mesurée de chaque source, immobile) ;
 * - `spec.layout` : `"full"` (un convolveur à réponse stéréo par canal
 *   ambisonique) ou `"sym"` (symétrie gauche/droite : une paire de canaux par
 *   convolveur stéréo, puis somme et différence) ;
 * - `spec.encoder` : `"gain"` (`GainNode` par canal) ou `"worklet"` ;
 * - `spec.sources[i]` : `{ samples, loop, gain, path: [[t, az, el], …], hrir }`.
 */
export const GRAPH_JS = `(ctx, spec) => {
  ${SH_JS}
  const RAD = Math.PI / 180;
  const out = ctx.destination;
  const sources = spec.sources.map((s) => {
    const b = ctx.createBuffer(1, s.samples.length, ctx.sampleRate);
    b.copyToChannel(s.samples, 0);
    const n = ctx.createBufferSource();
    n.buffer = b;
    n.loop = !!s.loop;
    n.start(0);
    if (s.gain === undefined || s.gain === 1) return n;
    const g = ctx.createGain();
    g.gain.value = s.gain;
    n.connect(g);
    return g;
  });
  const ramp = (param, path, value) => {
    path.forEach((p, i) => {
      const v = value(p);
      if (i === 0) param.setValueAtTime(v, p[0]);
      else param.linearRampToValueAtTime(v, p[0]);
    });
  };
  if (spec.render === "A") {
    spec.sources.forEach((s, i) => {
      const p = ctx.createPanner();
      p.panningModel = "HRTF";
      ramp(p.positionX, s.path, (q) => Math.sin(q[1] * RAD) * Math.cos(q[2] * RAD));
      ramp(p.positionY, s.path, (q) => Math.sin(q[2] * RAD));
      ramp(p.positionZ, s.path, (q) => -Math.cos(q[1] * RAD) * Math.cos(q[2] * RAD));
      sources[i].connect(p).connect(out);
    });
    return;
  }
  const stereo = (a, b) => {
    const buf = ctx.createBuffer(2, a.length, ctx.sampleRate);
    buf.copyToChannel(a, 0);
    buf.copyToChannel(b, 1);
    const c = ctx.createConvolver();
    c.normalize = false;
    c.buffer = buf;
    return c;
  };
  if (spec.render === "ref") {
    spec.sources.forEach((s, i) => sources[i].connect(stereo(s.hrir[0], s.hrir[1])).connect(out));
    return;
  }
  const K = (spec.order + 1) ** 2;
  const bus = ctx.createGain();
  bus.channelCount = K;
  bus.channelCountMode = "explicit";
  bus.channelInterpretation = "discrete";
  if (spec.encoder === "worklet") {
    spec.sources.forEach((s, i) => {
      const e = new AudioWorkletNode(ctx, "ambi-encoder", {
        numberOfInputs: 1, numberOfOutputs: 1, outputChannelCount: [K],
        channelCount: 1, channelCountMode: "explicit",
        processorOptions: { order: spec.order },
      });
      ramp(e.parameters.get("azimuth"), s.path, (q) => q[1]);
      ramp(e.parameters.get("elevation"), s.path, (q) => q[2]);
      sources[i].connect(e).connect(bus);
    });
  } else {
    const merger = ctx.createChannelMerger(K);
    merger.connect(bus);
    const y = new Float64Array(K);
    spec.sources.forEach((s, i) => {
      const coef = s.path.map((q) => Array.from(sh(spec.order, -q[1] * RAD, q[2] * RAD, y)));
      for (let k = 0; k < K; k++) {
        const g = ctx.createGain();
        s.path.forEach((q, j) => {
          if (j === 0) g.gain.setValueAtTime(coef[j][k], q[0]);
          else g.gain.linearRampToValueAtTime(coef[j][k], q[0]);
        });
        sources[i].connect(g).connect(merger, 0, k);
      }
    });
  }
  const split = ctx.createChannelSplitter(K);
  bus.connect(split);
  if (spec.layout === "full") {
    for (let k = 0; k < K; k++) split.connect(stereo(spec.left[k], spec.right[k]), k).connect(out);
    return;
  }
  const sign = (k) => { const n = Math.floor(Math.sqrt(k)); return k - n * n - n >= 0 ? 1 : -1; };
  const sum = { 1: ctx.createGain(), "-1": ctx.createGain() };
  for (const s of [1, -1]) {
    const list = [];
    for (let k = 0; k < K; k++) if (sign(k) === s) list.push(k);
    for (let i = 0; i < list.length; i += 2) {
      const a = list[i];
      const b = list[i + 1];
      if (b === undefined) {
        const c = stereo(spec.left[a], new Float32Array(spec.left[a].length));
        split.connect(c, a);
        const sp = ctx.createChannelSplitter(2);
        c.connect(sp);
        sp.connect(sum[s], 0);
        continue;
      }
      const m = ctx.createChannelMerger(2);
      split.connect(m, a, 0);
      split.connect(m, b, 1);
      const c = stereo(spec.left[a], spec.left[b]);
      const sp = ctx.createChannelSplitter(2);
      m.connect(c).connect(sp);
      sp.connect(sum[s], 0);
      sp.connect(sum[s], 1);
    }
  }
  for (const g of [sum[1], sum[-1]]) {
    g.channelCount = 1;
    g.channelCountMode = "explicit";
  }
  const neg = ctx.createGain();
  neg.gain.value = -1;
  const lr = ctx.createChannelMerger(2);
  sum[1].connect(lr, 0, 0);
  sum[1].connect(lr, 0, 1);
  sum[-1].connect(lr, 0, 0);
  sum[-1].connect(neg).connect(lr, 0, 1);
  lr.connect(out);
}`;

/** Une source du graphe du banc. */
export interface IBenchSource {
  readonly samples: Float32Array;
  readonly path: readonly (readonly [number, number, number])[];
  readonly loop?: boolean;
  readonly gain?: number;
  readonly hrir?: readonly [Float32Array, Float32Array];
}
export interface IBenchSpec {
  readonly render: "A" | "C" | "ref";
  readonly layout?: "full" | "sym";
  readonly encoder?: "gain" | "worklet";
  readonly order?: number;
  readonly left?: readonly Float32Array[];
  readonly right?: readonly Float32Array[];
  readonly sources: readonly IBenchSource[];
}
type BuildFn = (ctx: BaseAudioContext, spec: IBenchSpec) => void;
/**
 * Les mêmes sources JavaScript, côté Node (`vm` : dans ce contexte-ci, pour
 * que les tableaux typés soient ceux de `node-web-audio-api`).
 */
const loaded = runInThisContext(
  `(() => { ${SH_JS}; return { sh, build: ${GRAPH_JS} }; })()`,
) as { sh: ShFn; build: BuildFn };
export const sh: ShFn = loaded.sh;
export const buildGraph: BuildFn = loaded.build;

/** Plus grande dérivée seconde après `from` (critère de D5). */
export function curve(x: ArrayLike<number>, from: number): number {
  let m = 0;
  for (let i = Math.max(1, from); i < x.length - 1; i++)
    m = Math.max(
      m,
      Math.abs((x[i + 1] ?? 0) - 2 * (x[i] ?? 0) + (x[i - 1] ?? 0)),
    );
  return m;
}
/** La dérivée seconde d'un sinus de crête `peak` : la référence de D5. */
export function sineCurve(peak: number, freq: number, rate: number): number {
  return peak * (2 * Math.sin((Math.PI * freq) / rate)) ** 2;
}
/** Dérivée seconde rapportée à celle du sinus de même crête, après `from`. */
export function clickRatio(
  x: ArrayLike<number>,
  from: number,
  freq: number,
  rate: number,
): number {
  let peak = 0;
  for (let i = from; i < x.length; i++)
    peak = Math.max(peak, Math.abs(x[i] ?? 0));
  return peak === 0 ? 0 : curve(x, from) / sineCurve(peak, freq, rate);
}
/** Un sinus. */
export function sine(
  freq: number,
  dbfs: number,
  seconds: number,
  rate: number,
  phase = 0,
): Float32Array {
  const a = 10 ** (dbfs / 20);
  return Float32Array.from(
    { length: Math.round(seconds * rate) },
    (_, i) => a * Math.sin((2 * Math.PI * freq * i) / rate + phase),
  );
}
/** Un trajet : de `from` à `to` (degrés d'azimut) entre `t0` et `t1`, un point par `step` s. */
export function sweep(
  from: number,
  to: number,
  t0: number,
  t1: number,
  step = 0.01,
  elevation = 0,
): [number, number, number][] {
  const path: [number, number, number][] = [[0, from, elevation]];
  for (let t = t0; t <= t1 + 1e-9; t += step)
    path.push([t, from + ((to - from) * (t - t0)) / (t1 - t0), elevation]);
  return path;
}
