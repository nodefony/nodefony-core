/**
 * Une image générée SEULE, hors du mélangeur (ADR `0034-media-contrat.md`, D25,
 * étape 4, décision 3 : la mire, le PLUGE ou l'amorce sur un écran sans
 * passer par l'antenne). Un morceau chargé à la demande par
 * `generatedFeed` (`sources.ts`), dans la PAGE : le Worker du mélangeur
 * n'en charge rien, une page sans écran de mire non plus.
 */
import type { IFrameFeed } from "../engine/frames";
import { barsFrame, generatedSources } from "./generated";
import type { IGeneratedImage, IGeneratedIo } from "./generated";

/** Une image générée SEULE, hors du mélangeur : ses images, à qui s'abonne. */
export interface ISoloGenerated<F> {
  /** L'abonné reçoit SA copie de la poignée, datée sur l'horloge de `io.now` (ms), et la ferme ; d'abord l'image montrée. */
  subscribe(listener: (frame: F, at: number) => void): () => void;
  /** L'image n'a pas pu être faite (taille impaire, pas de canvas 2D) : rien ne viendra. */
  readonly failed: boolean;
  /** Rend tout : images tenues, images à venir, réveils. Sans effet si c'est fait. */
  close(): void;
}

/**
 * Une image générée seule (ADR D25, étape 4 : la mire ou l'amorce sur un
 * écran, sans passer par l'antenne) : le même gestionnaire que le cœur
 * (`generatedSources`), dont les images vont aux abonnés au lieu du
 * cœur. Une mire, un PLUGE : UNE image, faite une fois, donnée à chaque abonné
 * à son arrivée — rien ensuite, aucun minuteur. Une amorce lancée : chaque
 * image, faite `LEAD_S` d'avance, est tenue jusqu'à SON instant par un
 * réveil (trois au plus en attente : « 3 », le flash, le noir), puis donnée ;
 * sa précision est celle d'un minuteur et du rafraîchissement de l'écran, pas
 * celle d'une case de régie.
 */
export function soloGenerated<F>(
  image: IGeneratedImage,
  io: Pick<IGeneratedIo<F>, "make" | "clone" | "close" | "now" | "later">,
): ISoloGenerated<F> {
  /** En tableau : parcouru sans itérateur à chaque image. */
  const subs: ((frame: F, at: number) => void)[] = [];
  let shown: F | null = null;
  let shownAt = 0;
  /** Les images à venir, et de quoi annuler leur réveil. */
  const ahead = new Map<F, () => void>();
  let failed = false;
  let closed = false;
  const show = (frame: F, at: number): void => {
    if (shown !== null) io.close(shown);
    shown = frame;
    shownAt = at;
    for (let i = 0; i < subs.length; i++) subs.at(i)?.(io.clone(frame), at);
  };
  const forget = (): void => {
    for (const [frame, cancel] of ahead) {
      cancel();
      io.close(frame);
    }
    ahead.clear();
  };
  const sources = generatedSources<F>({
    make: io.make,
    clone: io.clone,
    close: io.close,
    now: io.now,
    later: io.later,
    push(_id, frame, when, at) {
      if (closed) {
        io.close(frame);
        return;
      }
      const now = io.now();
      if (at === undefined || at <= now) {
        // Vue maintenant, sans instant (une amorce relancée) : ce qui attendait est retiré.
        if (when !== undefined && Number.isNaN(when)) forget();
        show(frame, now);
        return;
      }
      ahead.set(
        frame,
        io.later(() => {
          ahead.delete(frame);
          show(frame, at);
        }, at - now),
      );
    },
    fail() {
      failed = true;
    },
  });
  sources.set("", image);
  return {
    subscribe(listener) {
      if (closed || subs.includes(listener)) return () => undefined;
      subs.push(listener);
      if (shown !== null) listener(io.clone(shown), shownAt);
      return () => {
        const at = subs.indexOf(listener);
        if (at >= 0) subs.splice(at, 1);
      };
    },
    get failed() {
      return failed;
    },
    close() {
      if (closed) return;
      closed = true;
      sources.stop();
      forget();
      if (shown !== null) io.close(shown);
      shown = null;
      subs.length = 0;
    },
  };
}

/** Réglages d'une image générée montrée hors du mélangeur. */
export interface IGeneratedFeedOptions {
  /** La taille de l'image, en pixels, paire (4:2:0) ; 1920 × 1080 par défaut. */
  readonly width?: number | undefined;
  /** Voir `width`. */
  readonly height?: number | undefined;
  /** Cadence (i/s) : le flash d'une amorce dure une image ; 25 par défaut. */
  readonly fps?: number | undefined;
  /**
   * Le temps de régie, maintenant (s ; `IMixer.now`, ou `IRegie.now`) : il
   * situe le 0 d'une amorce LANCÉE. Lu une fois, à la création.
   */
  readonly now?: (() => number) | undefined;
}

/** Une image générée en flux d'images (`{ kind: "feed", feed }` de `media/web/screens`), à fermer. */
export interface IGeneratedFeed extends IFrameFeed {
  /** L'image n'a pas pu être faite : le flux reste vide. */
  readonly failed: boolean;
  /** Arrête le flux et ferme son image. */
  close(): void;
}

/**
 * {@link soloGenerated} dans la page : des `VideoFrame`, `performance`,
 * `setTimeout`.
 *
 * @throws RangeError une amorce lancée (`zeroS`) sans `now`
 */
export function generatedFeed(
  image: IGeneratedImage,
  options: IGeneratedFeedOptions = {},
): IGeneratedFeed {
  const width = options.width ?? 1920;
  const height = options.height ?? 1080;
  let described = image;
  if (image.type === "countdown" && !Number.isNaN(image.zeroS)) {
    if (options.now === undefined)
      throw new RangeError("amorce lancée : le temps de régie (now) manque");
    described = {
      ...image,
      fps: options.fps ?? 25,
      zeroAtMs: performance.now() + (image.zeroS - options.now()) * 1000,
    };
  }
  const solo = soloGenerated<VideoFrame>(described, {
    make: barsFrame(width, height),
    clone: (frame) => frame.clone(),
    close: (frame) => {
      frame.close();
    },
    now: () => performance.now(),
    later(fn, ms) {
      const t = setTimeout(fn, ms);
      return () => {
        clearTimeout(t);
      };
    },
  });
  return {
    width,
    height,
    subscribe: (listener) => solo.subscribe(listener),
    get failed() {
      return solo.failed;
    },
    close: () => {
      solo.close();
    },
  };
}
