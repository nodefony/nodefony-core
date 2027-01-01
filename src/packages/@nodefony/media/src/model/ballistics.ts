/**
 * Balistique des indicateurs : montée immédiate, retombée à vitesse constante,
 * maintien de crête. Fonctions pures sur des tableaux fournis (aucune
 * allocation : elles tournent à chaque image).
 *
 * Retombée : 20 dB en 1,7 s, celle du crête-mètre de type I de la CEI 60268-10
 * (reprise par les crête-mètres numériques ; la CEI TR 60268-18, rapport
 * technique de 1995, ne fixe pas de valeur à notre connaissance). La montée,
 * elle, n'est PAS celle de la norme (intégration de 5 ms) : c'est la crête
 * d'échantillon, immédiate. Le maintien (1,5 s) est un choix, non une norme.
 */

/** Retombée normalisée, en dB par seconde (20 dB / 1,7 s). */
export const RETURN_DB_PER_S = 20 / 1.7;
/** Durée du maintien de crête, en ms. */
export const PEAK_HOLD_MS = 1500;

/**
 * Valeur affichée après `dtS` secondes : la mesure si elle monte, sinon
 * l'ancienne valeur diminuée de la retombée, jamais sous le plancher.
 */
export function settle(
  shown: number,
  measured: number,
  dtS: number,
  floor: number,
  rate = RETURN_DB_PER_S,
): number {
  const fallen = shown - rate * dtS;
  const m = Number.isNaN(measured) ? floor : measured;
  const v = m > fallen ? m : fallen;
  return v > floor ? v : floor;
}

/** {@link settle} sur N valeurs à la fois : `shown` est mis à jour en place. */
export function settleInto(
  shown: Float32Array,
  measured: Float32Array,
  dtS: number,
  floor: number,
  rate = RETURN_DB_PER_S,
): void {
  const n = Math.min(shown.length, measured.length);
  for (let i = 0; i < n; i++)
    shown[i] = settle(
      shown[i] ?? floor,
      measured[i] ?? floor,
      dtS,
      floor,
      rate,
    );
}

/**
 * Maintien de crête : `held[i]` garde le maximum pendant `holdMs`, puis retombe.
 *
 * @param held - valeurs retenues (mises à jour en place)
 * @param since - instant (ms) de la dernière crête de chaque valeur (mis à jour en place)
 */
export function holdInto(
  held: Float32Array,
  since: Float64Array,
  measured: Float32Array,
  nowMs: number,
  dtS: number,
  floor: number,
  holdMs = PEAK_HOLD_MS,
  rate = RETURN_DB_PER_S,
): void {
  const n = Math.min(held.length, measured.length, since.length);
  for (let i = 0; i < n; i++) {
    const m = measured[i] ?? floor;
    const h = held[i] ?? floor;
    if (m >= h) {
      held[i] = m > floor ? m : floor;
      since[i] = nowMs;
    } else if (nowMs - (since[i] ?? 0) > holdMs) {
      held[i] = settle(h, m, dtS, floor, rate);
    }
  }
}
