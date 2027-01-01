/**
 * La mire de barres (ADR `0034-media-contrat.md`, D19), calculée en Y'CbCr — pas
 * dessinée en RGB : le PLUGE −2 % et les options « sous le noir » et « au-dessus
 * du blanc » sont hors de ce qu'un R'G'B' 0–255 donne une fois converti en plage
 * réduite ; un dessin les ramènerait au noir et au blanc, la mire mentirait.
 *
 * Par défaut, SMPTE RP 219-1:2014 (reprise d'ARIB STD-B28) ; en variante, les
 * barres UER 100/0/75/0 (UIT-R BT.471-1). Le résultat : les trois plans I420
 * d'une image (8 bits, ou 10 et 12 bits dans 16), avec la disposition en
 * octets qu'attend `new VideoFrame(data, { format, layout, colorSpace })`
 * (W3C WebCodecs) — sans rien du DOM : le calcul tourne aussi sous Node.
 *
 * Calculée une fois : rien ici n'est sur un chemin chaud.
 */
import { GenerateError } from "./errors";
import { checkColorBarsLook } from "./look";
import type { IColorBarsLook } from "./look";

/** La mire : sa taille, sa profondeur, et son allure ({@link IColorBarsLook}). */
export interface IColorBarsOptions extends IColorBarsLook {
  /** Largeur de l'image, en pixels, paire. */
  readonly width: number;
  /** Hauteur de l'image, en pixels, paire. */
  readonly height: number;
  /** Profondeur : 8 (défaut), 10 ou 12 bits (annexe B). */
  readonly bits?: 8 | 10 | 12 | undefined;
  /**
   * Fréquence d'échantillonnage de la luminance, Hz : 74,25 MHz pour 1920 et
   * 1280 de large (SMPTE ST 274, ST 296) ; pour une autre largeur, la même
   * fréquence rapportée à 1920 (le front garde la même part de la ligne) [A].
   */
  readonly sampleRateHz?: number | undefined;
}

/** Disposition d'un plan, en OCTETS (WebCodecs `PlaneLayout`). */
export interface IPlaneLayout {
  /** Début du plan, en octets depuis le début de `data`. */
  readonly offset: number;
  /** Longueur d'une ligne, en octets. */
  readonly stride: number;
}

/** Une image Y'CbCr 4:2:0 : Y, puis Cb, puis Cr, dans un seul tableau. */
export interface IYuvImage {
  /**
   * Le `VideoPixelFormat` de WebCodecs, à donner à `new VideoFrame`. En 8 bits,
   * `I420`. `I420P10` et `I420P12` manquent aux types DOM de TypeScript 6 :
   * tester `format === "I420"` d'abord, et garder 10 et 12 bits pour écrire ou
   * comparer les échantillons.
   */
  readonly format: "I420" | "I420P10" | "I420P12";
  /** En pixels, paire. */
  readonly width: number;
  /** En pixels, paire. */
  readonly height: number;
  /** Bits par échantillon. */
  readonly bits: 8 | 10 | 12;
  /** 8 bits : un octet par échantillon ; 10 et 12 bits : un `Uint16` (boutisme de la machine). */
  readonly data: Uint8Array<ArrayBuffer> | Uint16Array<ArrayBuffer>;
  /** Y, Cb, Cr. */
  readonly layout: readonly [IPlaneLayout, IPlaneLayout, IPlaneLayout];
  /** BT.709, plage réduite : le `VideoColorSpaceInit` de WebCodecs. */
  readonly colorSpace: {
    readonly primaries: "bt709";
    readonly transfer: "bt709";
    readonly matrix: "bt709";
    readonly fullRange: false;
  };
}

// UIT-R BT.709-6, tableau 3, items 3.2 à 3.5 ; quantification de SMPTE
// ST 274 (citée par RP 219-1, annexe B) : Y = (219·E'Y + 16)·2^(n−8),
// C = (224·E'C + 128)·2^(n−8). Les codes de l'annexe B en sortent tous, à
// l'arrondi près (le test les compare un à un).
const KR = 0.2126;
const KB = 0.0722;
const KG = 1 - KR - KB;

/** Codes [Y, Cb, Cr] (non arrondis) d'une couleur R'G'B' (0 à 1). */
const ycc = (r: number, g: number, b: number, scale: number): Zone => {
  const y = KR * r + KG * g + KB * b;
  return [
    (219 * y + 16) * scale,
    (224 * ((b - y) / (2 * (1 - KB))) + 128) * scale,
    (224 * ((r - y) / (2 * (1 - KR))) + 128) * scale,
  ];
};

/**
 * +I, −I, +Q : définis par leurs seuls codes (« shall have the component
 * values shown », §4.1) — Tables B.4, B.5, B.7 ; colonnes 8, 10, 12 bits.
 */
const PLUS_I = [
  [61, 245, 982],
  [103, 412, 1648],
  [157, 629, 2516],
] as const;
const MINUS_I = [
  [61, 244, 976],
  [153, 612, 2448],
  [99, 395, 1580],
] as const;
const PLUS_Q = [
  [35, 141, 564],
  [174, 697, 2787],
  [152, 606, 2425],
] as const;

/** [Y, Cb, Cr] d'une zone unie. */
type Zone = readonly [number, number, number];

/**
 * Un morceau de ligne : `w` échantillons de luminance ; `shape` 0 = uni,
 * 1 = rampe de `y` à `y2`, 2 = pointe (de `y` aux bords à `y2` au milieu).
 */
interface ISpan {
  readonly w: number;
  readonly shape: 0 | 1 | 2;
  readonly y: number;
  readonly y2: number;
  readonly cb: number;
  readonly cr: number;
}

const flat = (w: number, z: Zone): ISpan => ({
  w,
  shape: 0,
  y: z[0],
  y2: z[0],
  cb: z[1],
  cr: z[2],
});

/**
 * Largeurs des motifs 1 et 4, jeu « entiers pairs » (le 4:2:2 l'exige,
 * §C.1) : Tables C.1 et C.2 (b) pour 1920, C.3 et C.4 (b) pour 1280.
 * Motif 4 : d, k, g, h, PLUGE −2 / 0 / +2, 0 / +4, m, d.
 */
const TABLES: Readonly<
  Record<number, { p1: readonly number[]; p4: readonly number[] }>
> = {
  1920: {
    p1: [240, 206, 206, 206, 204, 206, 206, 206, 240],
    p4: [240, 308, 412, 170, 68, 70, 68, 70, 68, 206, 240],
  },
  1280: {
    p1: [160, 138, 136, 138, 136, 138, 136, 138, 160],
    p4: [160, 206, 274, 116, 46, 44, 46, 46, 44, 138, 160],
  },
};

/**
 * Une autre largeur : les fractions de la ligne (§C.1, « scalable » : d = a/8,
 * sept colonnes c = 3a/28 ; motif 4 : k = 3c/2, g = 2c, h = 5c/6, PLUGE c/3
 * chacun, m = c — Figure 1), chaque FRONTIÈRE arrondie au pair : largeurs
 * paires, somme exacte [A]. Pour 1920 (motif 1), on retrouve la Table C.1 (b).
 */
const widths = (a: number, fractions: readonly number[]): number[] => {
  const out: number[] = [];
  let at = 0;
  let edge = 0;
  for (const f of fractions) {
    at += f * a;
    const next = Math.min(a, 2 * Math.round(at / 2));
    out.push(next - edge);
    edge = next;
  }
  out[out.length - 1] = (out.at(-1) ?? 0) + a - edge;
  return out;
};

/** Hauteurs : douzièmes (Table C.5), frontières au pair (le 4:2:0 l'exige) [A]. */
const heights = (b: number, twelfths: readonly number[]): number[] =>
  widths(
    b,
    twelfths.map((t) => t / 12),
  );

/**
 * Le rapport entre le front de 10 à 90 % d'un échelon « sinus carré
 * intégré » et la demi-largeur T de son impulsion : l'échelon vaut
 * 1/2 + x/2 + sin(πx)/(2π) en x = t/T, et 0,9 pour x + sin(πx)/π = 0,8,
 * x = 0,482188 ; le front fait 2x·T.
 */
const RISE_PER_T = 0.9643766556594728;

/**
 * Le noyau de mise en forme (§4.2) : l'impulsion sinus carré cos²(πt/2T),
 * |t| < T, échantillonnée et normée — un échelon filtré par elle est
 * l'échelon « sinus carré intégré ». Positif : aucun dépassement.
 */
const kernel = (t: number): Float64Array => {
  const half = Math.max(0, Math.ceil(t) - 1);
  const k = new Float64Array(2 * half + 1);
  if (half === 0) {
    // Un front plus court qu'un échantillon : l'échelon tel quel.
    k[0] = 1;
    return k;
  }
  let sum = 0;
  for (let n = -half; n <= half; n++) {
    const c = Math.cos((Math.PI * n) / (2 * t));
    k[n + half] = c * c;
    sum += c * c;
  }
  for (let i = 0; i < k.length; i++) k[i] = (k[i] ?? 0) / sum;
  return k;
};

/**
 * `src` arrondi et borné, écrit dans `dst` à `at` ; filtré par `k` (bords
 * prolongés) aux seuls abords des frontières `edges` (début de chaque
 * morceau) : un front se met en forme, l'intérieur d'une rampe ou d'une
 * pointe reste tel que la norme le dessine (la pointe touche son extrême).
 */
const shape = (
  src: Float64Array,
  k: Float64Array,
  dst: Uint8Array | Uint16Array,
  at: number,
  max: number,
  edges: readonly number[],
): void => {
  const half = (k.length - 1) / 2;
  const last = src.length - 1;
  let e = 0;
  for (let i = 0; i <= last; i++) {
    while (e < edges.length && (edges[e] ?? 0) + half <= i) e++;
    const near = e < edges.length && (edges[e] ?? 0) - half <= i;
    let v = src[i] ?? 0;
    if (near) {
      v = 0;
      for (let j = 0; j < k.length; j++) {
        const s = i + j - half;
        v += (k[j] ?? 0) * (src[s < 0 ? 0 : s > last ? last : s] ?? 0);
      }
    }
    const q = Math.round(v);
    dst[at + i] = q < 0 ? 0 : q > max ? max : q;
  }
};

/**
 * La mire, en I420. Lève {@link GenerateError} `size` (dimensions nulles,
 * non entières ou impaires) ou `option` (réglage hors bornes).
 */
export function colorBars(options: IColorBarsOptions): IYuvImage {
  const { width: a, height: b } = options;
  const bits = options.bits ?? 8;
  if (
    !Number.isInteger(a) ||
    !Number.isInteger(b) ||
    a < 2 ||
    b < 2 ||
    a % 2 !== 0 ||
    b % 2 !== 0
  )
    throw new GenerateError(
      "size",
      `mire : ${a} × ${b}, dimensions paires attendues`,
    );
  checkColorBarsLook(options);
  const gray1 = options.gray1 ?? 40;
  const gray4 = options.gray4 ?? 15;
  const riseNs = options.riseNs ?? 55;
  const rate =
    options.sampleRateHz ??
    (a === 1920 || a === 1280 ? 74.25e6 : (74.25e6 * a) / 1920);
  if (
    // Le type ne protège pas l'appelant JavaScript : la profondeur se vérifie.
    ![8, 10, 12].includes(bits) ||
    !(rate > 0 && Number.isFinite(rate))
  )
    throw new GenerateError("option", "mire : réglage hors de ses bornes");

  const scale = 2 ** (bits - 8);
  const col = (r: number, g: number, bl: number): Zone => ycc(r, g, bl, scale);
  const at = (t: readonly (readonly [number, number, number])[]): Zone => {
    const i = (bits - 8) / 2;
    return [t[0]?.[i] ?? 0, t[1]?.[i] ?? 0, t[2]?.[i] ?? 0];
  };
  const black = col(0, 0, 0);
  const white = col(1, 1, 1);
  const gray = (p: number): Zone => col(p / 100, p / 100, p / 100);
  // Bas et haut permis : 1 et 254 en 8 bits, 4 et 1019 en 10, 16 et 4079 en
  // 12 (Table B.8, « sub-black valley », « super-white peak »).
  const floor = scale;
  const ceil = 2 ** bits - 1 - scale;

  const bands: { h: number; spans: ISpan[] }[] = [];
  if (options.pattern === "ebu") {
    // BT.471-1, Fig. 1 b : 100/0/75/0 — blanc, jaune, cyan, vert, magenta,
    // rouge, bleu, noir ; huit barres égales.
    const w = widths(
      a,
      Array.from({ length: 8 }, () => 1 / 8),
    );
    const z = [
      white,
      col(0.75, 0.75, 0),
      col(0, 0.75, 0.75),
      col(0, 0.75, 0),
      col(0.75, 0, 0.75),
      col(0.75, 0, 0),
      col(0, 0, 0.75),
      black,
    ];
    bands.push({ h: b, spans: w.map((wi, i) => flat(wi, z[i] ?? black)) });
  } else {
    const table = b === 1080 || b === 720 ? TABLES[a] : undefined;
    const c = 3 / 28;
    const p1 = table?.p1 ?? widths(a, [1 / 8, c, c, c, c, c, c, c, 1 / 8]);
    const p4 =
      table?.p4 ??
      widths(a, [
        1 / 8,
        1.5 * c,
        2 * c,
        (5 / 6) * c,
        c / 3,
        c / 3,
        c / 3,
        c / 3,
        c / 3,
        c,
        1 / 8,
      ]);
    // Table C.5 : 7/12, 1/12, 1/12, puis le motif 4 en trois tiers de 1/12.
    const hs =
      b === 1080
        ? [630, 90, 90, 90, 90, 90]
        : b === 720
          ? [420, 60, 60, 60, 60, 60]
          : heights(b, [7, 1, 1, 1, 1, 1]);
    const w = (i: number): number => p1[i] ?? 0;
    const sum = (from: number, to: number): number =>
      p1.slice(from, to + 1).reduce((s, x) => s + x, 0);
    const v = (i: number): number => p4[i] ?? 0;

    // Motif 1 (Figure 2, Table B.1).
    const g1 = gray(gray1);
    bands.push({
      h: hs[0] ?? 0,
      spans: [
        flat(w(0), g1),
        flat(w(1), col(0.75, 0.75, 0.75)),
        flat(w(2), col(0.75, 0.75, 0)),
        flat(w(3), col(0, 0.75, 0.75)),
        flat(w(4), col(0, 0.75, 0)),
        flat(w(5), col(0.75, 0, 0.75)),
        flat(w(6), col(0.75, 0, 0)),
        flat(w(7), col(0, 0, 0.75)),
        flat(w(8), g1),
      ],
    });
    // Motif 2 (Figures 3 à 6, Tables B.2 à B.5) : le blanc 75 % court sous
    // les barres, du jaune au bleu.
    const chroma = options.chroma ?? "white75";
    const sub2: Zone =
      chroma === "white100"
        ? white
        : chroma === "+I"
          ? at(PLUS_I)
          : chroma === "-I"
            ? at(MINUS_I)
            : col(0.75, 0.75, 0.75);
    bands.push({
      h: hs[1] ?? 0,
      spans: [
        flat(w(0), col(0, 1, 1)),
        flat(w(1), sub2),
        flat(sum(2, 7), col(0.75, 0.75, 0.75)),
        flat(w(8), col(0, 0, 1)),
      ],
    });
    // Motif 3 (Figures 7 et 8, Tables B.6 et B.7) : la rampe sous les cinq
    // barres du jaune au rouge, le blanc 100 % sous le bleu (Figure 1 ; les
    // versions d'avant 2014 n'en fixaient pas la largeur, note du §4.1).
    const sub3 = chroma === "-I" ? at(PLUS_Q) : black;
    bands.push({
      h: hs[2] ?? 0,
      spans: [
        flat(w(0), col(1, 1, 0)),
        flat(w(1), sub3),
        {
          w: sum(2, 6),
          shape: 1,
          y: black[0],
          y2: white[0],
          cb: black[1],
          cr: black[2],
        },
        flat(w(7), white),
        flat(w(8), col(1, 0, 0)),
      ],
    });
    // Motif 4 (Figures 9 et 10, Table B.8), en trois tiers : le tiers du
    // milieu porte `*5` et `*6` quand ils sont choisis.
    const g4 = gray(gray4);
    const pluge = (p: number): Zone => col(p / 100, p / 100, p / 100);
    const row = (mid: boolean): ISpan[] => [
      flat(v(0), g4),
      mid
        ? {
            w: v(1),
            shape: 2,
            y: black[0],
            y2: floor,
            cb: black[1],
            cr: black[2],
          }
        : flat(v(1), black),
      mid
        ? {
            w: v(2),
            shape: 2,
            y: white[0],
            y2: ceil,
            cb: white[1],
            cr: white[2],
          }
        : flat(v(2), white),
      flat(v(3), black),
      flat(v(4), pluge(-2)),
      flat(v(5), black),
      flat(v(6), pluge(2)),
      flat(v(7), black),
      flat(v(8), pluge(4)),
      flat(v(9), black),
      flat(v(10), g4),
    ];
    const extremes = options.extremes === true;
    bands.push({ h: hs[3] ?? 0, spans: row(false) });
    bands.push({ h: hs[4] ?? 0, spans: row(extremes) });
    bands.push({ h: hs[5] ?? 0, spans: row(false) });
  }

  // Le front (§4.2), même durée pour Y et pour Cb/Cr — deux fois moins
  // d'échantillons de chrominance.
  const t = (riseNs * 1e-9 * rate) / RISE_PER_T;
  const ky = kernel(t);
  const kc = kernel(t / 2);
  const cw = a / 2;
  const ch = b / 2;
  const ySize = a * b;
  const cSize = cw * ch;
  const data =
    bits === 8
      ? new Uint8Array(ySize + 2 * cSize)
      : new Uint16Array(ySize + 2 * cSize);
  const max = 2 ** bits - 1;
  const lineY = new Float64Array(a);
  const lineB = new Float64Array(cw);
  const lineR = new Float64Array(cw);
  let row0 = 0;
  for (const band of bands) {
    // La ligne idéale, échantillon par échantillon ; la chrominance prise
    // sur les échantillons pairs de la luminance (co-située, ST 274).
    let x = 0;
    const edges: number[] = [];
    const cEdges: number[] = [];
    for (const s of band.spans) {
      if (x > 0) {
        edges.push(x);
        cEdges.push(x / 2);
      }
      for (let i = 0; i < s.w; i++, x++) {
        const p = s.w > 1 ? i / (s.w - 1) : 0;
        lineY[x] =
          s.shape === 0
            ? s.y
            : s.shape === 1
              ? s.y + (s.y2 - s.y) * p
              : s.y + (s.y2 - s.y) * (1 - Math.abs(2 * p - 1));
        if (x % 2 === 0) {
          lineB[x / 2] = s.cb;
          lineR[x / 2] = s.cr;
        }
      }
    }
    if (band.h > 0) {
      shape(lineY, ky, data, row0 * a, max, edges);
      for (let r = 1; r < band.h; r++)
        data.copyWithin((row0 + r) * a, row0 * a, (row0 + 1) * a);
      const c0 = row0 / 2;
      shape(lineB, kc, data, ySize + c0 * cw, max, cEdges);
      shape(lineR, kc, data, ySize + cSize + c0 * cw, max, cEdges);
      for (let r = 1; r < band.h / 2; r++) {
        const at0 = ySize + c0 * cw;
        data.copyWithin(at0 + r * cw, at0, at0 + cw);
        const at1 = ySize + cSize + c0 * cw;
        data.copyWithin(at1 + r * cw, at1, at1 + cw);
      }
    }
    row0 += band.h;
  }

  return yuvImage(a, b, bits, data);
}

/** Les plans I420 `data` (Y, Cb, Cr) d'une image `a` × `b`, décrits pour WebCodecs. */
export function yuvImage(
  a: number,
  b: number,
  bits: 8 | 10 | 12,
  data: Uint8Array<ArrayBuffer> | Uint16Array<ArrayBuffer>,
): IYuvImage {
  const ySize = a * b;
  const cw = a / 2;
  const cSize = cw * (b / 2);
  const bytes = bits === 8 ? 1 : 2;
  return {
    format: bits === 8 ? "I420" : bits === 10 ? "I420P10" : "I420P12",
    width: a,
    height: b,
    bits,
    data,
    layout: [
      { offset: 0, stride: a * bytes },
      { offset: ySize * bytes, stride: cw * bytes },
      { offset: (ySize + cSize) * bytes, stride: cw * bytes },
    ],
    colorSpace: {
      primaries: "bt709",
      transfer: "bt709",
      matrix: "bt709",
      fullRange: false,
    },
  };
}
