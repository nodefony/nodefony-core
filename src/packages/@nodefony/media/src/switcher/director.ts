/**
 * La régie auto : couper sur la personne qui parle (ADR D16, maquette
 * `regie-tv.html`). Une DÉCISION, jamais un geste : elle dit quelle source
 * mettre en PRÊT et s'il est temps de la passer à l'antenne ; l'appelant
 * applique (`Switcher.setPreview`, `auto`). Isomorphe, sans horloge : chaque
 * appel reçoit `now` (s).
 *
 * Les règles, toutes réglables : une voix compte après `speakS` de parole
 * continue ; un plan tient au moins `minShotS` ; deux voix ensemble donnent
 * le plan large (`wide`, la Composition) s'il existe ; un geste à la main la
 * suspend `pauseS`. La parole vient de la détection déjà dans la tranche
 * (`model/voiceActivity`).
 */

export interface IDirectorOptions {
  /** Parole continue avant qu'une voix compte, en s ; 1 par défaut. */
  readonly speakS?: number | undefined;
  /** Durée minimale d'un plan, en s ; 3 par défaut. */
  readonly minShotS?: number | undefined;
  /** Suspension après un geste à la main, en s ; 10 par défaut. */
  readonly pauseS?: number | undefined;
  /** Le plan large quand plusieurs voix parlent ensemble (la Composition). */
  readonly wide?: string | undefined;
}

/** Ce que la régie auto voit de l'antenne. */
export interface IDirectorView {
  /** La source à l'ANTENNE ; `null` : le noir. */
  readonly program: string | null;
  /** Depuis quand, en s, sur l'horloge de `now`. */
  readonly programSince: number;
  /** Une transition est en cours. */
  readonly transitioning: boolean;
}

/** Pourquoi la régie auto propose, attend ou se tait. */
export type DirectorReason =
  | "paused" // suspendue par un geste à la main
  | "busy" // une transition est en cours
  | "hold" // rien à changer
  | "held" // une source est proposée, le plan en cours tient encore
  | "take"; // il est temps de passer à l'antenne

/** Ce que la régie auto propose ; l'appelant l'applique. */
export interface IDirectorDecision {
  /** Pourquoi. */
  readonly reason: DirectorReason;
  /** La source à mettre en PRÊT ; `null` : ne rien toucher. */
  readonly preview: string | null;
  /** Passer PRÊT à l'antenne maintenant. */
  readonly take: boolean;
  /** Les voix qui comptent, la plus ancienne d'abord. */
  readonly speakers: readonly string[];
  /** `held` : ce que le plan en cours doit encore tenir ; `paused` : avant la reprise (s). */
  readonly waitS: number;
}

/**
 * La régie auto : lui dire qui parle (`voice`), puis lire sa décision
 * (`decide`). Elle n'agit jamais elle-même.
 */
export class Director {
  readonly #speakS: number;
  readonly #minShotS: number;
  readonly #pauseS: number;
  readonly #wide: string | null;
  /** Les voix qui parlent, et depuis quand. */
  readonly #talking = new Map<string, number>();
  #pausedUntil = -Infinity;

  constructor(options: IDirectorOptions = {}) {
    this.#speakS = options.speakS ?? 1;
    this.#minShotS = options.minShotS ?? 3;
    this.#pauseS = options.pauseS ?? 10;
    this.#wide = options.wide ?? null;
  }

  /** Une voix parle, ou se tait. Les répétitions de l'état en cours ne changent rien. */
  voice(id: string, talking: boolean, now: number): void {
    if (!talking) this.#talking.delete(id);
    else if (!this.#talking.has(id)) this.#talking.set(id, now);
  }

  /** Une source qui part : sa voix ne compte plus. */
  forget(id: string): void {
    this.#talking.delete(id);
  }

  /** Un geste à la main : la régie auto se suspend. */
  manual(now: number): void {
    this.#pausedUntil = now + this.#pauseS;
  }

  /**
   * La décision à `now` (s) ; à appeler quand une voix change et quand `waitS`
   * est écoulé.
   */
  decide(view: IDirectorView, now: number): IDirectorDecision {
    const speakers = [...this.#talking]
      .filter(([, since]) => now - since >= this.#speakS)
      // ES2022 (lib du paquet) : pas de `toSorted`.
      // oxlint-disable-next-line unicorn/no-array-sort -- copie triée, ES2022
      .sort((a, b) => a[1] - b[1])
      .map(([id]) => id);
    const decision = (
      reason: DirectorReason,
      preview: string | null = null,
      waitS = 0,
    ): IDirectorDecision => ({
      reason,
      preview,
      take: reason === "take",
      speakers,
      waitS,
    });
    if (now < this.#pausedUntil)
      return decision("paused", null, this.#pausedUntil - now);
    if (view.transitioning) return decision("busy");
    // Celle à l'antenne reste si elle parle encore ; sinon la dernière venue.
    const last =
      view.program !== null && speakers.includes(view.program)
        ? view.program
        : (speakers.at(-1) ?? null);
    const want = speakers.length >= 2 ? (this.#wide ?? last) : last;
    if (want === null || want === view.program) return decision("hold");
    const held = this.#minShotS - (now - view.programSince);
    return held > 0 ? decision("held", want, held) : decision("take", want);
  }
}
