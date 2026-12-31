/**
 * Caler plusieurs lecteurs d'une même source — nodefony-core#1099. Les
 * langues d'une chaîne (VF, VO, audiodescription) arrivent en flux séparés,
 * lus chacun par son lecteur : ils démarrent à des instants différents et
 * dérivent. Or ils partagent leur fond (musique, effets) : une bascule entre
 * deux lecteurs décalés ferait sauter ce fond, ou le doublerait en écho
 * pendant le fondu.
 *
 * Deux mesures, indépendantes :
 *  - l'HORLOGE du flux (PTS) : ce que les lecteurs disent de leur position ;
 *    {@link driftStep} en tire la correction à appliquer ;
 *  - le SON lui-même : {@link crossLag} retrouve le décalage du fond commun
 *    par intercorrélation. C'est la preuve : une horloge mal interprétée se
 *    voit là.
 *
 * Fonctions pures : aucun nœud, aucun navigateur.
 */

export interface ICrossLag {
  /**
   * Décalage en échantillons : positif, `b` est EN RETARD sur `a`
   * (`b[i + lag] ≈ a[i]`).
   */
  readonly lag: number;
  /** Corrélation normalisée au meilleur décalage, de −1 à 1. */
  readonly rho: number;
}

/**
 * Le décalage qui fait le mieux coïncider `b` avec `a`, cherché dans
 * `[−maxLag, maxLag]`. Normalisé par l'énergie des parties qui se
 * recouvrent : un fond commun sous des voix différentes donne une
 * corrélation partielle (0,3 à 0,8), deux signaux sans rapport une valeur
 * proche de 0.
 */
export function crossLag(
  a: Float32Array,
  b: Float32Array,
  maxLag: number,
): ICrossLag {
  const n = Math.min(a.length, b.length);
  let best: ICrossLag = { lag: 0, rho: 0 };
  for (let lag = -maxLag; lag <= maxLag; lag++) {
    const from = Math.max(0, -lag);
    const to = Math.min(n, n - lag);
    if (to - from < n / 2) continue;
    let ab = 0;
    let aa = 0;
    let bb = 0;
    for (let i = from; i < to; i++) {
      const x = a[i] ?? 0;
      const y = b[i + lag] ?? 0;
      ab += x * y;
      aa += x * x;
      bb += y * y;
    }
    const rho = aa > 0 && bb > 0 ? ab / Math.sqrt(aa * bb) : 0;
    if (rho > best.rho) best = { lag, rho };
  }
  return best;
}

/**
 * La correction à appliquer à un lecteur ({@link driftStep}) : un saut OU une
 * vitesse, jamais les deux.
 */
export interface IDriftStep {
  /** Saut à faire (s), à AJOUTER à la position du lecteur ; 0 : aucun. */
  readonly seek: number;
  /** Vitesse de lecture à appliquer (1 : normale). */
  readonly playbackRate: number;
}

/** Au-delà, on saute ; en deçà, on rattrape en douceur. */
const SEEK_ABOVE_S = 0.25;
/** Tolérance : un écart plus petit ne s'entend pas dans un fondu de 40 ms. */
const TOLERANCE_S = 0.008;
/** Vitesse au plus écartée de 1 : ±2 %, inaudible sur un lecteur qu'on n'écoute pas. */
const MAX_RATE_DELTA = 0.02;
/** Écart rattrapé en ~2 s : vitesse = 1 − écart/2, bornée. */
const CATCH_UP_S = 2;

/**
 * La correction d'un lecteur en avance (`drift > 0`) ou en retard
 * (`drift < 0`) sur la référence, en secondes de flux. Un grand écart
 * (démarrage) se règle d'un saut ; un petit (dérive) en jouant un peu plus
 * lentement ou plus vite, sans coupure. On ne corrige JAMAIS le lecteur
 * écouté : c'est lui la référence.
 */
export function driftStep(drift: number): IDriftStep {
  if (!Number.isFinite(drift)) return { seek: 0, playbackRate: 1 };
  if (Math.abs(drift) > SEEK_ABOVE_S) return { seek: -drift, playbackRate: 1 };
  if (Math.abs(drift) <= TOLERANCE_S) return { seek: 0, playbackRate: 1 };
  const delta = Math.max(
    -MAX_RATE_DELTA,
    Math.min(MAX_RATE_DELTA, drift / CATCH_UP_S),
  );
  return { seek: 0, playbackRate: 1 - delta };
}
