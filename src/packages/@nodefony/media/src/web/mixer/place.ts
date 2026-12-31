/**
 * Où tombe une image dans la sortie du mélangeur : du calcul seul, à part du
 * rendu (`gl.ts`) — la page, dont le rendu est dans un Worker, ne charge que lui.
 */
import type { ILayer } from "../../switcher/layers";

/**
 * Le rectangle d'une image de `w` × `h` (taille AFFICHÉE) posée entière dans
 * une sortie de `W` × `H`, centrée : (x0, y0, x1, y1) en part de la sortie.
 */
export function fitRect(
  w: number,
  h: number,
  W: number,
  H: number,
): readonly [number, number, number, number] {
  if (!(w > 0 && h > 0 && W > 0 && H > 0)) return [0, 0, 1, 1];
  const r = w / h / (W / H);
  if (r >= 1) {
    const k = 1 / r;
    return [0, (1 - k) / 2, 1, (1 + k) / 2];
  }
  return [(1 - r) / 2, 0, (1 + r) / 2, 1];
}

const WHOLE = { x: 0, y: 0, w: 1, h: 1 } as const;
const CENTER = { x: 0.5, y: 0.5 } as const;
/** Un rien ajouté : deux calculs du même bord, à 1e-13 l'un de l'autre, tombent du même côté. */
const even = (v: number): number => 2 * Math.round(v / 2 + 1e-6);

/**
 * Où dessiner un calque montrant une image de `w` × `h` dans une sortie de
 * `W` × `H`, écrit sans rien allouer (il se dessine à chaque image) :
 * `px` reçoit sa place (x, y, largeur, hauteur) en pixels, l'origine en BAS à
 * gauche (WebGL) ; `r`, le rectangle de l'image ENTIÈRE en part de cette place
 * — plus grand qu'elle quand l'image est coupée (`crop`, `cover`). Les bords
 * sont arrondis, pas les tailles : deux cases voisines se touchent. Arrondis
 * au point PAIR : la sortie est encodée en 4:2:0, où un échantillon de couleur
 * couvre 2 × 2 points (W3C WebCodecs, § 9.9, `I420`).
 */
export function placeLayer(
  l: ILayer,
  w: number,
  h: number,
  W: number,
  H: number,
  px: [number, number, number, number],
  r: Float32Array,
): void {
  const crop = l.crop ?? WHOLE;
  const align = l.align ?? CENTER;
  const cw = crop.w * w;
  const ch = crop.h * h;
  const bw = l.rect.w * W;
  const bh = l.rect.h * H;
  const kx = bw / cw;
  const ky = bh / ch;
  const k = l.fit === "cover" ? Math.max(kx, ky) : Math.min(kx, ky);
  // Ce qu'on voit de l'image, en points de la sortie, puis en part de l'image.
  const iw = Math.min(bw, cw * k);
  const ih = Math.min(bh, ch * k);
  const x = l.rect.x * W + (bw - iw) * align.x;
  const y = l.rect.y * H + (bh - ih) * align.y;
  const left = even(x);
  const bottom = even(y + ih);
  px[0] = left;
  px[1] = H - bottom;
  px[2] = Math.max(2, even(x + iw) - left);
  px[3] = Math.max(2, bottom - even(y));
  const u = iw / k / w;
  const v = ih / k / h;
  const u0 = crop.x + (crop.w - u) * align.x;
  const v0 = crop.y + (crop.h - v) * align.y;
  r[0] = -u0 / u;
  r[1] = -v0 / v;
  r[2] = (1 - u0) / u;
  r[3] = (1 - v0) / v;
}
