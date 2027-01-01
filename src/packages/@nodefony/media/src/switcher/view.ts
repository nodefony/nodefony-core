/**
 * Lire un état du mélangeur d'images (`ISwitcherState`, `media/switcher`) :
 * la part d'une source dans l'image, le gain de son son qui suit, son témoin.
 * Des fonctions de l'état seul, à part de la classe `Switcher` : une page qui
 * ne fait que LIRE l'état reçu de son Worker (`createMixer`, `followImage`)
 * n'en charge rien d'autre.
 */
import type { SourceKind } from "../model/types";

export { AFV_POINTS, afvLead } from "../model/units";
import { layered } from "./layers";
import type { ILayer } from "./layers";
import { shareAlong } from "./transitions";
import type { ISwitcherState, Tally } from "./switcher";

/**
 * Le son suit-il l'image par défaut ? Oui pour une source `broadcast` (une
 * chaîne, un fichier : son image et son son vont ensemble) ; non pour une
 * voix (on entend tous ceux qui parlent, quelle que soit l'image) ni pour une
 * musique (le fond reste). Un défaut, jamais une règle : chaque tranche le
 * règle (ADR D16, revu le 2026-12-13).
 */
export const afvDefault = (kind: SourceKind | null): boolean =>
  kind === "broadcast";

/** Borne à 0 … 1 (aussi pour le `Switcher`). */
export const clamp01 = (x: number): number => (x < 0 ? 0 : x > 1 ? 1 : x);

/**
 * Ce qu'il faut lire pour la part, le gain et le témoin d'une source : un
 * état reçu (`ISwitcherState`) comme le `Switcher` lui-même, qui le donne par
 * ses accesseurs — sans copier son état à chaque lecture (elles se font à
 * chaque image).
 */
export type ISwitcherView = Pick<
  ISwitcherState,
  | "program"
  | "preview"
  | "layers"
  | "scenes"
  | "position"
  | "shares"
  | "black"
  | "autoSince"
>;

const NONE: readonly ILayer[] = [];
type IScenes = Pick<ISwitcherView, "scenes">;

/** Les calques de la composition `at` ; vide (toujours le même tableau) pour une source. Lu à chaque image : rien d'alloué. */
export const sceneOf = (s: IScenes, at: string | null): readonly ILayer[] =>
  s.scenes.get(at ?? "") ?? NONE;

/** `at` montre-t-elle `id` : elle-même, ou une composition où elle est vue ? */
export const shows = (s: IScenes, at: string | null, id: string): boolean =>
  at === id || layered(sceneOf(s, at), id);

/** `id` est-elle à l'antenne : montrée par la source à l'antenne, un calque, ou l'entrante d'une transition ? */
export const onAir = (s: ISwitcherView, id: string): boolean =>
  shows(s, s.program, id) ||
  layered(s.layers, id) ||
  ((s.position > 0 || !Number.isNaN(s.autoSince)) && shows(s, s.preview, id));

/** `at` porte-t-elle le son de `id` ? Une composition a celui de sa première source vue. */
export function sounds(s: IScenes, at: string | null, id: string): boolean {
  for (const l of sceneOf(s, at))
    if (l.source !== null && l.opacity > 0) return l.source === id;
  return at === id;
}

/**
 * La part d'une source dans l'image de l'antenne, 0 … 1, avant le fondu au
 * noir, lue dans un état : celle que la transition en cours annonce
 * (`shares`). Fondu enchaîné et volet : 1 − p pour la sortante, p pour
 * l'entrante (le volet en surface) ; passage par le noir : la sortante
 * s'éteint sur la première moitié, l'entrante s'allume sur la seconde. Une fonction de l'état seul : l'état qu'un compositeur renvoie
 * d'un autre fil se lit comme celui du `Switcher`.
 */
export function shareIn(s: ISwitcherView, id: string): number {
  return shareOf(s, id, s.position);
}

/** {@link shareIn} à l'instant `t` : la part de l'image à `positionAt`. */
export function shareAt(
  s: ISwitcherView & ISwitcherMotion,
  id: string,
  t: number,
): number {
  return shareOf(s, id, positionAt(s, t));
}

/** La part de `id` à la position `p` de la transition (pour {@link shareIn} et {@link afvGainAt}). */
function shareOf(s: ISwitcherView, id: string, p: number): number {
  const out = sounds(s, s.program, id);
  if (p === 0) return out ? 1 : 0;
  // Des deux côtés (d'une composition à une autre) : ses deux parts, sans creux dans un fondu.
  return clamp01(
    (out ? shareAlong(s.shares, false, p) : 0) +
      (sounds(s, s.preview, id) ? shareAlong(s.shares, true, p) : 0),
  );
}

/**
 * Le gain du son d'une source qui suit l'image : sa part, à puissance
 * constante (deux sources sans rapport l'une avec l'autre gardent le même
 * niveau perçu au milieu d'un fondu : sin et cos, −3 dB chacune), puis le
 * fondu au noir.
 */
export function afvGainIn(s: ISwitcherView, id: string): number {
  return gainOf(shareIn(s, id), s.black);
}

const gainOf = (share: number, black: number): number =>
  Math.sin((share * Math.PI) / 2) * (1 - black);

/**
 * Ce qu'il faut lire pour dire la position et le noir à TOUT instant, sans
 * attendre l'état suivant (ADR D18, F7) : le départ de l'AUTO et celui du
 * fondu au noir, avec la durée réglée.
 */
export type ISwitcherMotion = Pick<
  ISwitcherState,
  | "position"
  | "autoFrom"
  | "autoSince"
  | "durationS"
  | "toBlack"
  | "blackFrom"
  | "blackSince"
>;

/**
 * La position de la transition à l'instant `t` (sur l'horloge des gestes :
 * le temps de régie dans la console). Hors AUTO, celle de l'état (le levier
 * ne bouge qu'à la main) ; un AUTO avance seul depuis son départ, borné à 1
 * — la prise, qui échange PRÊT et ANTENNE, garde la même part à chacun.
 * Le calcul même du `Switcher` à chaque image.
 */
export function positionAt(s: ISwitcherMotion, t: number): number {
  return Number.isNaN(s.autoSince)
    ? s.position
    : clamp01(s.autoFrom + (t - s.autoSince) / s.durationS);
}

/** Le fondu au noir à l'instant `t`, 0 … 1 : le calcul même du `Switcher` à chaque image. */
export function blackAt(s: ISwitcherMotion, t: number): number {
  return fade(s.toBlack, s.blackFrom, (t - s.blackSince) / s.durationS);
}

/** Le fondu au noir parti de `from`, à `p` de sa durée ; arrivé (1 et plus) : le bout EXACT (`moving` le compare). */
export const fade = (toBlack: boolean, from: number, p: number): number => {
  const end = toBlack ? 1 : 0;
  return p >= 1 ? end : from + (end - from) * Math.max(p, 0);
};

/** {@link afvGainIn} à l'instant `t` : la part de l'image à `positionAt`, le noir à `blackAt`. */
export function afvGainAt(
  s: ISwitcherView & ISwitcherMotion,
  id: string,
  t: number,
): number {
  return gainOf(shareOf(s, id, positionAt(s, t)), blackAt(s, t));
}

/**
 * Le témoin : à l'antenne pour les DEUX sources d'une transition (les deux
 * sont vues) — un AUTO dès son instant, même à la position 0 : son état de
 * départ est le seul que la page reçoit avant la prise. Une source vue dans un
 * calque est à l'antenne aussi. Son SON qui suit l'image, lui, reste coupé (la
 * part est celle du plein écran) : le son est celui de l'image principale —
 * d'une composition, sa première source.
 */
export function tallyIn(s: ISwitcherView, id: string): Tally {
  if (onAir(s, id)) return "program";
  return shows(s, s.preview, id) ? "preview" : null;
}
