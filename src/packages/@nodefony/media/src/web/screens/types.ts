/**
 * Les types des sorties vers un écran (ADR `0034-media-contrat.md`, D25, étape 4)
 * et ce que la lib demande au navigateur — nommé ici parce que `lib.dom` ne
 * connaît pas Window Management (W3C, brouillon de l'éditeur du 2026-12-11).
 */
import type { IFrameFeed } from "../engine/frames";

/**
 * Pourquoi une sortie vers un écran est refusée :
 * - `unsupported` : le navigateur n'a pas ce qu'il faut (`setSinkId`, canvas 2D) ;
 * - `blocked` : la fenêtre n'a pas pu s'ouvrir (bloqueur de fenêtres, pas de geste) ;
 * - `duplicate` / `unknown` : un identifiant déjà pris, ou absent ;
 * - `closed` : la sortie, ou le gestionnaire, est fermé.
 */
export type ScreenReason =
  "unsupported" | "blocked" | "duplicate" | "unknown" | "closed";

export class ScreenError extends Error {
  override readonly name = "ScreenError";
  /** Le code seul est du contrat. */
  constructor(
    readonly reason: ScreenReason,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

/**
 * L'image d'une sortie :
 * - `feed` : un flux d'images toutes faites, chacune dessinée une fois puis
 *   fermée — l'ANTENNE (`mixer.output`), avec ses transitions ; l'image
 *   d'un FICHIER seule (`source.video.feed` de `media/web/container`) ;
 *   une source GÉNÉRÉE seule, mire, PLUGE ou amorce (`generatedFeed` de
 *   `media/web/mixer`) ;
 * - `track` : une piste vidéo (webcam, partage d'écran, participant) ;
 * - `video` : la `<video>` d'une tranche (la TV).
 *
 * Toute tranche à image a donc sa forme (D25, étape 4, décision 3).
 *
 * Une piste ou une `<video>` sont l'image de la SOURCE, sans les titres du
 * master : le retour caméra d'une régie (D25, décision 5).
 */
export type ScreenImage =
  | { readonly kind: "feed"; readonly feed: IFrameFeed }
  | { readonly kind: "track"; readonly track: MediaStreamTrack }
  | { readonly kind: "video"; readonly element: HTMLVideoElement };

/** Un écran (W3C Window Management §3.4, `ScreenDetailed`). */
export interface IScreenDetailed {
  readonly label: string;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly availLeft: number;
  readonly availTop: number;
  readonly availWidth: number;
  readonly availHeight: number;
  readonly isPrimary: boolean;
  readonly isInternal: boolean;
  readonly devicePixelRatio: number;
}

/** La liste des écrans (W3C Window Management §3.3, `ScreenDetails`). */
export interface IScreenDetails {
  readonly screens: readonly IScreenDetailed[];
  readonly currentScreen: IScreenDetailed;
  addEventListener(type: "screenschange", listener: () => void): void;
  removeEventListener(type: "screenschange", listener: () => void): void;
}

/**
 * Ce que la lib demande à la page : ouvrir une fenêtre, fabriquer un
 * `<audio>`, lire les écrans. C'est `window` ; un test en donne un faux.
 */
export interface IScreensHost {
  open(url?: string, target?: string, features?: string): Window | null;
  readonly document: Document;
  /** W3C Window Management §3.2.1 ; absent hors de Chromium. */
  getScreenDetails?(): Promise<IScreenDetails>;
  /** Le départ de la page de la régie (rechargée, quittée) : ses écrans se ferment avec elle. */
  addEventListener(type: "pagehide", listener: () => void): void;
  removeEventListener(type: "pagehide", listener: () => void): void;
}

/** Un écran, tel que la lib le montre. */
export interface IScreenInfo {
  /**
   * Une clé stable tant que l'écran garde son nom et sa place :
   * `nom@gauche,haut,largeur×hauteur`. L'API ne donne aucun identifiant.
   */
  readonly id: string;
  readonly label: string;
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly isPrimary: boolean;
  readonly isInternal: boolean;
  /** L'écran où se trouve la page de la régie. */
  readonly current: boolean;
  /** L'objet du navigateur, pour `requestFullscreen({ screen })` (§3.5). */
  readonly detailed: IScreenDetailed;
}

/**
 * Le son d'une sortie vers un écran : une sortie de la console
 * (`IConsoleOutput`, D25 étapes 1 à 3) — nommée par sa forme, `web/screens`
 * n'importe pas la console.
 */
export interface IScreenSound {
  readonly id: string;
  /** Vrai : des canaux de la carte, calés à l'échantillon ; faux : un flux. */
  readonly aligned: boolean;
  readonly stream: MediaStream | null;
  readonly delayMs: number;
  delay(ms: number): void;
}

/** Les compteurs d'une fenêtre : ce que la lib a fait, lus sur un geste ou par un banc. */
export interface IScreenStats {
  /** Images reçues d'un flux (`feed`). */
  frames: number;
  /** Dessins faits par la lib (un par image neuve au plus, par rafraîchissement de l'écran). */
  draws: number;
  /** Images remplacées avant d'être dessinées (deux dans le même rafraîchissement, fenêtre cachée). */
  skipped: number;
}
