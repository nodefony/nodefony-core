/**
 * La lecture avance-t-elle vraiment ? (chien de garde de `createPlayer`, D4)
 *
 * Un temps qui change ne prouve rien : le rattrapage d'un direct déplace la
 * lecture sans la jouer. Une lecture figée qui saute toutes les 3 s, une image
 * par saut, passait pour saine (constaté le 2026-12-30). On compte donc le temps
 * JOUÉ : celui où la position avance au rythme attendu, ou assez d'images
 * passent (vidéo dont l'horloge est ailleurs).
 */

/** Pas (s) toléré en plus du rythme : les coups de pouce de hls.js, l'écart du minuteur. */
const STEP_SLACK_S = 0.25;
/** Marge sur le rythme : le rattrapage par la vitesse, un minuteur irrégulier. */
const STEP_RATIO = 1.5;
/** Images par seconde à partir desquelles l'image bouge : sous toute vidéo réelle. */
const MOVING_FPS = 5;
/** Part de la fenêtre à jouer pour être une lecture. */
const MIN_PLAYED = 1 / 3;

/** Ce qui s'est passé depuis le contrôle précédent. */
export interface IPlaybackStep {
  /** Durée écoulée (ms). */
  readonly dt: number;
  /** Avancée de la position (s) ; négative : un recul. */
  readonly moved: number;
  /** Vitesse demandée. */
  readonly rate: number;
  /** Images montrées ; `null` : le navigateur ne le dit pas. */
  readonly drawn: number | null;
}

/** La position a-t-elle avancé d'elle-même, sans saut ? */
export function isPlayedStep({
  dt,
  moved,
  rate,
  drawn,
}: IPlaybackStep): boolean {
  const s = dt / 1000;
  return (
    (moved > 0 && moved <= s * rate * STEP_RATIO + STEP_SLACK_S) ||
    (drawn !== null && drawn >= s * MOVING_FPS)
  );
}

/** Le temps joué sur une fenêtre glissante, et depuis le chargement. */
export class PlaybackProgress {
  #steps: { dt: number; played: boolean }[] = [];
  #total = 0;

  constructor(private readonly windowMs: number) {}

  /** Temps joué (ms) depuis `restart`. */
  get playedMs(): number {
    return this.#total;
  }

  /** @returns `true` : sur la fenêtre entière, moins d'un tiers a été joué */
  add(step: IPlaybackStep): boolean {
    const played = isPlayedStep(step);
    if (played) this.#total += step.dt;
    this.#steps.push({ dt: step.dt, played });
    let span = 0;
    let done = 0;
    for (const s of this.#steps) {
      span += s.dt;
      if (s.played) done += s.dt;
    }
    const stuck = span >= this.windowMs && done < span * MIN_PLAYED;
    // La fenêtre suivante : assez de pas pour la couvrir, pas un de plus.
    for (;;) {
      const first = this.#steps.at(0);
      if (first === undefined || span - first.dt < this.windowMs) break;
      span -= first.dt;
      this.#steps.shift();
    }
    return stuck;
  }

  /** La mesure recommence (pause, déplacement voulu, onglet caché) ; le total reste. */
  forget(): void {
    this.#steps = [];
  }

  /** Un nouveau chargement. */
  restart(): void {
    this.#steps = [];
    this.#total = 0;
  }
}
