/**
 * Le calage son/image d'une sortie vers un écran (ADR `0034-media-contrat.md`,
 * D25, décision 5) — un calcul pur.
 *
 * Aucune API ne donne la latence d'un écran externe : on la MESURE au flash
 * et au blip du décompte (D19), comme le prescrit EBU R 37 (un blip de 1 kHz
 * et un flash blanc d'une image), puis on retarde le SON de la sortie.
 *
 * Convention de signe, celle d'ITU-R BT.1359-1 : un écart POSITIF est un son
 * en AVANCE sur l'image.
 *
 * Limite écrite : la lib ne retarde pas l'IMAGE. Un son en retard sur
 * l'image (un casque Bluetooth, 230 à 280 ms) ne se corrige pas ici ;
 * {@link IAvSync.imageDelayMs} dit de combien il faudrait la retarder.
 */

/** EBU R 37, de bout en bout : le son a au plus 40 ms d'avance sur l'image. */
export const R37_EARLY_MS = 40;
/** EBU R 37, de bout en bout : le son a au plus 60 ms de retard sur l'image. */
export const R37_LATE_MS = 60;
/** Le retard maximal d'une sortie de la console (D25, décision 1). */
export const SYNC_DELAY_MAX_MS = 1000;

/** `in` : dans la cible d'EBU R 37 ; sinon le sens du défaut. */
export type AvVerdict = "in" | "audio-early" | "audio-late";

/** Juge un écart son − image (ms, positif : son en avance) contre EBU R 37. */
export const judgeAvSync = (offsetMs: number): AvVerdict =>
  offsetMs > R37_EARLY_MS
    ? "audio-early"
    : offsetMs < -R37_LATE_MS
      ? "audio-late"
      : "in";

/** Le calage d'une sortie : ce qu'on pose, ce qu'il reste. */
export interface IAvSync {
  /** Le retard à poser sur le son de la sortie (ms, entier, 0 … {@link SYNC_DELAY_MAX_MS}). */
  readonly delayMs: number;
  /** L'écart qui reste avec ce retard (ms, positif : son en avance). */
  readonly residualMs: number;
  /** Le reste jugé contre EBU R 37. */
  readonly verdict: AvVerdict;
  /**
   * Ce qu'il faudrait retarder l'IMAGE pour annuler le reste (ms) ; 0 quand
   * le retard du son suffit. La lib ne le fait pas : à dire à l'écran.
   */
  readonly imageDelayMs: number;
}

/**
 * Le retard qui cale une sortie : `measuredMs` est l'écart son − image
 * MESURÉ à l'écran (positif : le blip avant le flash) pendant que la sortie
 * avait `currentDelayMs` de retard.
 *
 * @throws RangeError si une valeur n'est pas un nombre fini
 */
export function alignDelay(
  currentDelayMs: number,
  measuredMs: number,
  maxMs: number = SYNC_DELAY_MAX_MS,
): IAvSync {
  if (!Number.isFinite(currentDelayMs) || !Number.isFinite(measuredMs))
    throw new RangeError("calage : un écart et un retard finis");
  const delayMs = Math.min(
    maxMs,
    Math.max(0, Math.round(currentDelayMs + measuredMs)),
  );
  return residualOf(currentDelayMs, measuredMs, delayMs);
}

/** L'écart qui reste quand la sortie a `delayMs` de retard, la mesure ayant été faite à `measuredAtMs`. */
export function residualOf(
  measuredAtMs: number,
  measuredMs: number,
  delayMs: number,
): IAvSync {
  const residualMs = measuredMs - (delayMs - measuredAtMs);
  return {
    delayMs,
    residualMs,
    verdict: judgeAvSync(residualMs),
    // Un son encore en retard alors que son retard est nul : seule l'image
    // pourrait attendre.
    imageDelayMs: residualMs < 0 && delayMs === 0 ? -residualMs : 0,
  };
}
