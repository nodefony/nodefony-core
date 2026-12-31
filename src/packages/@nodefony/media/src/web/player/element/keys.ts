/**
 * Clavier et télécommande de `<nodefony-player>` (ADR `0035-media-lecteur-generique.md`,
 * D2) : une fonction pure, de la touche à l'action. La navigation reste en
 * JavaScript (CSS Spatial Navigation n'est qu'un brouillon).
 *
 * Pensé pour une télécommande qui n'a que les flèches, OK et Retour :
 *
 * - sur l'**écran** : OK lit ou met en pause, gauche et droite reculent ou
 *   avancent de 10 s (VOD), bas descend dans les commandes ;
 * - dans les **commandes** : gauche et droite passent d'une commande à
 *   l'autre, haut remonte à l'écran ; sur la barre de position, gauche et
 *   droite reculent ou avancent de 10 s, bas va aux boutons ;
 * - partout : touches média, `m` (muet), `f` (plein écran), `a` (langue
 *   suivante), `c` (sous-titres suivants), Échap ou Retour sortent du plein écran — hors plein écran,
 *   Retour est laissé à l'application.
 *
 * Le volume ne passe pas par les flèches : sur une télévision, il est au
 * téléviseur ; au clavier, `+` et `-`.
 */

/** Où se trouve le focus. */
export type PlayerKeyZone = "screen" | "button" | "seek" | "volume";

/** Ce qu'une touche demande au lecteur. */
export type PlayerKeyAction =
  | "toggle"
  | "play"
  | "pause"
  | "back"
  | "forward"
  | "volume-up"
  | "volume-down"
  | "mute"
  | "fullscreen"
  | "exit-fullscreen"
  | "next-audio"
  | "next-text"
  | "focus-controls"
  | "focus-screen"
  | "focus-previous"
  | "focus-next";

/** Où en est le lecteur quand la touche arrive. */
export interface IPlayerKeyContext {
  /** Où est le focus. */
  readonly zone: PlayerKeyZone;
  /** Un direct : reculer et avancer n'y ont pas de sens. */
  readonly live: boolean;
  /** Les commandes sont montrées. */
  readonly controls: boolean;
  /** Le lecteur remplit l'écran. */
  readonly fullscreen: boolean;
}

/** Retour, selon les télécommandes et les navigateurs. */
const BACK_KEYS = new Set(["Escape", "GoBack", "BrowserBack"]);

/** L'action d'une touche ; `null` : la touche est laissée au navigateur ou à l'application. */
export function playerKeyAction(
  key: string,
  context: IPlayerKeyContext,
): PlayerKeyAction | null {
  if (BACK_KEYS.has(key)) return context.fullscreen ? "exit-fullscreen" : null;
  switch (key) {
    case "MediaPlayPause":
      return "toggle";
    case "MediaPlay":
      return "play";
    case "MediaPause":
    case "MediaStop":
      return "pause";
    case "m":
      return "mute";
    case "f":
      return "fullscreen";
    case "a":
      return "next-audio";
    case "c":
      return "next-text";
    case "+":
      return "volume-up";
    case "-":
      return "volume-down";
  }
  if (context.zone === "screen") {
    switch (key) {
      case "Enter":
      case " ":
      case "k":
        return "toggle";
      case "ArrowLeft":
      case "j":
        return context.live ? null : "back";
      case "ArrowRight":
      case "l":
        return context.live ? null : "forward";
      case "ArrowDown":
        return context.controls ? "focus-controls" : null;
      default:
        return null;
    }
  }
  if (context.zone === "button") {
    switch (key) {
      case "ArrowLeft":
        return "focus-previous";
      case "ArrowRight":
        return "focus-next";
      case "ArrowUp":
        return "focus-screen";
      default:
        // OK et Espace : le clic natif du bouton.
        return null;
    }
  }
  if (key === "ArrowUp") return "focus-screen";
  if (key === "ArrowDown") return "focus-controls";
  // Barre de position : le pas de l'écran — celui du curseur est trop fin.
  // Volume : gauche et droite restent au curseur.
  if (context.zone === "volume") return null;
  if (key === "ArrowLeft") return "back";
  return key === "ArrowRight" ? "forward" : null;
}
