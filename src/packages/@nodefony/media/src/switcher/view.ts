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
  | "position"
  | "shares"
  | "black"
  | "autoSince"
>;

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
  const out = id === s.program;
  const inc = id === s.preview && p > 0;
  if (!out && !inc) return 0;
  if (p === 0) return out ? 1 : 0;
  return shareAlong(s.shares, !out, p);
}

/**
 * Le gain du son d'une source qui suit l'image : sa part, à puissance
 * constante (deux sources sans rapport l'une avec l'autre gardent le même
 * niveau perçu au milieu d'un fondu : sin et cos, −3 dB chacune), puis le
 * fondu au noir.
 */
export function afvGainIn(s: ISwitcherView, id: string): number {
  return Math.sin((shareIn(s, id) * Math.PI) / 2) * (1 - s.black);
}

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
  const p = clamp01((t - s.blackSince) / s.durationS);
  return s.toBlack
    ? s.blackFrom + (1 - s.blackFrom) * p
    : s.blackFrom * (1 - p);
}

/** {@link afvGainIn} à l'instant `t` : la part de l'image à `positionAt`, le noir à `blackAt`. */
export function afvGainAt(
  s: ISwitcherView & ISwitcherMotion,
  id: string,
  t: number,
): number {
  return (
    Math.sin((shareOf(s, id, positionAt(s, t)) * Math.PI) / 2) *
    (1 - blackAt(s, t))
  );
}

/**
 * Le témoin : à l'antenne pour les DEUX sources d'une transition (les deux
 * sont vues) — un AUTO dès son instant, même à la position 0 : son état de
 * départ est le seul que la page reçoit avant la prise. Une source vue dans un
 * calque est à l'antenne aussi. Son SON qui suit l'image, lui, reste coupé (la
 * part est celle du plein écran) : le son est celui de l'image principale.
 */
export function tallyIn(s: ISwitcherView, id: string): Tally {
  if (id === s.program || layered(s.layers, id)) return "program";
  if (id === s.preview)
    return s.position > 0 || !Number.isNaN(s.autoSince) ? "program" : "preview";
  return null;
}
