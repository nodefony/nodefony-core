/**
 * Rampes — epic §9 `engine/Ramp.ts`. Tout réglage passe par
 * `AudioParam.setTargetAtTime` (Web Audio API §1.6.3 : approche exponentielle
 * de la cible, jamais de discontinuité, donc jamais de clic).
 */
import { RAMP_TAU_S } from "../../model/units";

/** Fondu entre deux voies qui n'ont pas le même retard : plus long. */
export const CROSSFADE_TAU_S = 0.03;

/**
 * Mène un paramètre vers `target`, en partant de sa valeur de l'instant.
 *
 * @param tau - constante de temps, en s : 63 % du chemin en `tau`, −60 dB en ≈ 7 `tau`
 * @param delay - attente avant de partir, en s (la valeur est tenue jusque-là)
 */
export function rampTo(
  ctx: BaseAudioContext,
  param: AudioParam,
  target: number,
  tau = RAMP_TAU_S,
  delay = 0,
): void {
  rampAt(param, target, ctx.currentTime + delay, tau);
}

/**
 * Firefox : un ordre donné « maintenant » arrive parfois après que ce son est
 * calculé (5,3 ms relevées, banc `inserts`, Firefox 162, 2026-12-30) ; la rampe
 * commençait dans le passé, et sautait d'autant. Elle part un peu plus tard.
 */
const LATE_ORDER_S = 0.02;

/**
 * {@link rampTo} à un instant `at` (temps du contexte) déjà lu : plusieurs
 * paramètres menés ensemble lisent l'horloge une fois — une lecture de
 * `currentTime` n'est pas gratuite partout (sous Node, ≈ 1 µs).
 */
export function rampAt(
  param: AudioParam,
  target: number,
  at: number,
  tau = RAMP_TAU_S,
): void {
  if (typeof param.cancelAndHoldAtTime === "function") {
    param.cancelAndHoldAtTime(at);
    param.setTargetAtTime(target, at, tau);
    return;
  }
  // Sans lui (Firefox), une approche enchaînée repart d'elle-même de la valeur
  // à son départ (Web Audio API §1.6.3) — ne pas y poser `param.value`, qui
  // est celle de maintenant.
  const start = at + LATE_ORDER_S;
  param.cancelScheduledValues(start);
  param.setTargetAtTime(target, start, tau);
}
