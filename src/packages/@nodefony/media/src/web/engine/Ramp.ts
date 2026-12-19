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
  holdAt(param, at);
  param.setTargetAtTime(target, at, tau);
}

/**
 * Fige `param` à l'instant `at` : la suite de son automatisation part de
 * la valeur qu'il a alors.
 */
export function holdAt(param: AudioParam, at: number): void {
  // `cancelAndHoldAtTime` fige la valeur en cours ; sans lui (Firefox), on
  // repart de la valeur lue, ce qui revient au même à l'instant présent.
  if (typeof param.cancelAndHoldAtTime === "function")
    param.cancelAndHoldAtTime(at);
  else {
    param.cancelScheduledValues(at);
    param.setValueAtTime(param.value, at);
  }
}
