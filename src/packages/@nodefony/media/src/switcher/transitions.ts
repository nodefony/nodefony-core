/**
 * Les transitions du mélangeur d'images (ADR `socle-et-kits.md`, § 3.4). Une
 * transition se dit deux fois, et les deux doivent s'accorder : son DESSIN (un
 * bout de GLSL, au rendu) et ses PARTS — combien on voit de chaque image, que
 * le son qui suit l'image reprend. Les parts sont ici, en données : le
 * mélangeur vit dans un Worker, où une fonction ne se transmet pas.
 */

import { unit } from "./layers";

/**
 * Les parts d'une transition, en points à relier : l'avancement (0 … 1), la
 * part de la sortante, celle de l'entrante. Le premier point est `[0, 1, 0]`,
 * le dernier `[1, 0, 1]` : au bout, une prise ne fait aucun saut.
 */
export type TransitionShares = readonly (readonly [
  position: number,
  outgoing: number,
  incoming: number,
])[];

/** Une transition à soi. */
export interface ITransitionSpec {
  /**
   * Une fonction GLSL ES 1.00 :
   * `vec3 blend(vec3 a, vec3 b, vec2 uv, float p)` — `a` la sortante, `b`
   * l'entrante, `uv` le point de l'image (0 … 1, l'origine en HAUT à gauche),
   * `p` l'avancement. `size` (`vec2`) y donne la taille de la sortie, en
   * pixels. Elle rend `a` à 0 et `b` à 1.
   */
  readonly glsl: string;
  /**
   * Ses parts, que le son qui suit reprend : elles doivent dire ce que `glsl`
   * montre.
   */
  readonly shares: TransitionShares;
}

const LINEAR: TransitionShares = [
  [0, 1, 0],
  [1, 0, 1],
];

/** Les transitions livrées : fondu enchaîné, passage par le noir, volet (en surface). */
export const TRANSITIONS: ReadonlyMap<string, TransitionShares> = new Map([
  ["mix", LINEAR],
  [
    "dip",
    [
      [0, 1, 0],
      [0.5, 0, 0],
      [1, 0, 1],
    ],
  ],
  ["wipe", LINEAR],
]);

/** Des parts utilisables : de `[0, 1, 0]` à `[1, 0, 1]`, l'avancement croissant. */
export function validShares(shares: TransitionShares): boolean {
  if (String(shares.at(0)) !== "0,1,0" || String(shares.at(-1)) !== "1,0,1")
    return false;
  let before = -1;
  return shares.every(([at, out, inc]) => {
    const ok = at > before && unit(out) && unit(inc);
    before = at;
    return ok;
  });
}

/** La part de la sortante, ou de l'entrante, à l'avancement `p`. Lue à chaque image : rien d'alloué. */
export function shareAlong(
  shares: TransitionShares,
  incoming: boolean,
  p: number,
): number {
  let at0 = 0;
  let v0 = incoming ? 0 : 1;
  for (const [at, out, inc] of shares) {
    const v = incoming ? inc : out;
    if (p <= at)
      return at === at0 ? v : v0 + ((v - v0) * (p - at0)) / (at - at0);
    at0 = at;
    v0 = v;
  }
  return v0;
}
