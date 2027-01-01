/**
 * Le secours : une image qui cale ou reste noire à l'antenne (ADR D16 ; le
 * direct qui cale, mesuré ici même : un trou de 17 s machine saturée, D15).
 * Le compositeur, qui voit passer les images, signale chaque image NOUVELLE
 * d'une source et, s'il la mesure, si elle est noire ; le chien de garde dit
 * quelle source est en défaut. Isomorphe, sans horloge : chaque appel reçoit
 * `now` (s).
 *
 * Seules les sources surveillées comptent : un canvas (un tableau blanc
 * immobile) ne produit pas d'image tant que rien ne bouge, sans être en
 * défaut. Le retour d'une source après un secours reste une décision
 * humaine : le chien de garde ne dit que l'état.
 */

export interface IWatchdogOptions {
  /** Plus d'image nouvelle depuis tant de s : figée ; 2 par défaut. */
  readonly stallS?: number | undefined;
  /** Noire depuis tant de s : en défaut ; 5 par défaut (un fondu au noir voulu en dure moins). */
  readonly blackS?: number | undefined;
}

/** Le défaut d'une source : figée, noire, ou aucun (`null`). */
export type Fault = "stalled" | "black" | null;

interface IWatched {
  lastFrame: number;
  blackSince: number;
}

/**
 * Le secours : lui signaler chaque image nouvelle (`frame`), puis lire le
 * défaut (`fault`). `now` : des secondes, d'une même horloge monotone.
 */
export class Watchdog {
  readonly #stallS: number;
  readonly #blackS: number;
  readonly #watched = new Map<string, IWatched>();

  constructor(options: IWatchdogOptions = {}) {
    this.#stallS = options.stallS ?? 2;
    this.#blackS = options.blackS ?? 5;
  }

  /** Surveiller une source (une vidéo, une caméra, un participant), à partir de `now`. */
  watch(id: string, now: number): void {
    if (!this.#watched.has(id))
      this.#watched.set(id, { lastFrame: now, blackSince: Infinity });
  }

  /** Ne plus la surveiller (un canvas, une source partie). */
  unwatch(id: string): void {
    this.#watched.delete(id);
  }

  /** Une image NOUVELLE de la source ; `black` : le compositeur l'a mesurée noire. */
  frame(id: string, now: number, black = false): void {
    const w = this.#watched.get(id);
    if (w === undefined) return;
    w.lastFrame = now;
    w.blackSince = black ? Math.min(w.blackSince, now) : Infinity;
  }

  /** Le défaut d'une source à `now` ; `null` : en bon état, ou pas surveillée. */
  fault(id: string, now: number): Fault {
    const w = this.#watched.get(id);
    if (w === undefined) return null;
    if (now - w.lastFrame >= this.#stallS) return "stalled";
    return now - w.blackSince >= this.#blackS ? "black" : null;
  }
}
