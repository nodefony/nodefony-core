/**
 * Le PLUGE (« Picture Line-Up Generating Equipment », UIT-R BT.814-4,
 * annexe 2, normative) : le signal qui règle un ÉCRAN — le relèvement du noir
 * (ex-« luminosité ») et le gain (ex-« contraste ») — en SDR BT.709, plage
 * réduite. Construit en Y'CbCr, comme la mire (`bars.ts`) : ses bandes à
 * ±2 % autour du noir (Y 8 bits 12 et 20) sont hors de ce qu'un dessin RGB
 * porte.
 *
 * Fond noir ; au centre, un carré au niveau haut (blanc 100 %) ; à droite,
 * deux grandes plages, un peu plus claire (en haut) et un peu plus sombre
 * (en bas) que le noir ; à gauche, de fines bandes de 10 lignes allant du
 * plus clair au plus sombre (Tables 2, 4 et 5 ; Figure 2).
 *
 * Ce que le texte ne dit pas, choisi ici [A] : l'ordre des fines bandes (le
 * texte : elles « s'étendent » de +2 % à −2 % ; la Figure 2 : plus claires en
 * haut, plus sombres en bas) — ici, alternées clair / sombre, la première
 * claire ; la chrominance, au neutre ; une taille autre que 1920 × 1080 (la
 * norme ne donne pas le 720p) : les coordonnées mises à l'échelle.
 */
import { GenerateError } from "./errors";
import { yuvImage } from "./bars";
import type { IYuvImage } from "./bars";

/** Tables 4 et 5 (HD progressif) : échantillons de 0, lignes de BT.709 (la première active : 42), bornes INCLUSES. */
const S = { b: 312, c: 599, d: 888, e: 1031, f: 1320, g: 1607 } as const;
const L = {
  a: 42,
  b: 366,
  c: 387,
  d: 509,
  e: 510,
  f: 653,
  g: 654,
  h: 776,
  i: 797,
} as const;

/** Réglages du PLUGE. */
export interface IPlugeOptions {
  /** En pixels, paire. */
  readonly width: number;
  /** En pixels, paire. */
  readonly height: number;
  /** Profondeur : 8 (défaut), 10 ou 12 bits (Table 2). */
  readonly bits?: 8 | 10 | 12 | undefined;
}

/** Le PLUGE de BT.814-4 en I420. Lève {@link GenerateError} `size` ou `option`. */
export function pluge(options: IPlugeOptions): IYuvImage {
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
      `PLUGE : ${a} × ${b}, dimensions paires attendues`,
    );
  if (![8, 10, 12].includes(bits))
    throw new GenerateError("option", "PLUGE : réglage hors de ses bornes");
  const k = 2 ** (bits - 8);
  // Table 2 (8 bits) : niveau haut 235, noir 16, plus clair 20, plus sombre 12.
  const high = 235 * k;
  const black = 16 * k;
  const lighter = 20 * k;
  const darker = 12 * k;
  // Une borne de la table mise à l'échelle [A] (en 1920 × 1080 : la table
  // elle-même). La chrominance est neutre partout : une borne impaire ne
  // touche que la luminance, aucun arrondi au pair n'est dû.
  const x = (s: number): number => Math.round((s * a) / 1920);
  const y = (l: number): number => Math.round(((l - L.a) * b) / 1080);
  // Bornes inclusives des tables : [début, fin + 1[.
  const span = (from: number, to: number): [number, number] => [
    x(from),
    x(to + 1),
  ];
  const data =
    bits === 8 ? new Uint8Array(a * b * 1.5) : new Uint16Array(a * b * 1.5);
  data.fill(black, 0, a * b);
  data.fill(128 * k, a * b);
  const box = (
    x0: number,
    x1: number,
    y0: number,
    y1: number,
    v: number,
  ): void => {
    for (let r = y0; r < y1; r++) data.fill(v, r * a + x0, r * a + x1);
  };
  const [lx0, lx1] = span(S.b, S.c);
  const [cx0, cx1] = span(S.d, S.e);
  const [rx0, rx1] = span(S.f, S.g);
  box(cx0, cx1, y(L.e), y(L.f + 1), high);
  box(rx0, rx1, y(L.b), y(L.d + 1), lighter);
  box(rx0, rx1, y(L.g), y(L.i + 1), darker);
  // Les fines bandes : 10 lignes de la HD, à l'échelle (une au moins).
  const stripe = Math.max(1, Math.round((10 * b) / 1080));
  const top = y(L.c);
  const bottom = y(L.h + 1);
  for (let r = top, n = 0; r < bottom; r += stripe, n++)
    box(
      lx0,
      lx1,
      r,
      Math.min(bottom, r + stripe),
      n % 2 === 0 ? lighter : darker,
    );
  return yuvImage(a, b, bits, data);
}
