/**
 * Tourner le téléphone met la vidéo en plein écran, le remettre droit l'en
 * sort : l'usage de tous les lecteurs mobiles. W3C Screen Orientation
 * (`ScreenOrientation`, événement `change`) ; sans elle, la requête média
 * `orientation`. Sur Android, le standard Fullscreen (WHATWG, §4) admet une
 * rotation à la place d'un geste ; ailleurs, `toggle` a son propre repli.
 */

/** Petit côté de l'écran, en pixels CSS, sous lequel l'appareil se tient à la main. */
const PHONE_MAX = 600;

/** Ce que la rotation pilote. */
export interface IRotatable {
  /** La vidéo joue : sinon, tourner ne fait rien. */
  playing(): boolean;
  /** Le lecteur est en plein écran. */
  fullscreen(): boolean;
  /** Entre en plein écran, ou en sort. */
  toggle(): void;
}

/** Suit la rotation du téléphone ; rend l'arrêt. Sans effet ailleurs que sur un téléphone. */
export function fullscreenOnRotate(target: IRotatable): () => void {
  const query = matchMedia("(orientation: landscape)");
  // Absente avant Safari 16.4.
  const orientation = "orientation" in screen ? screen.orientation : undefined;
  const source: EventTarget = orientation ?? query;
  const onChange = (): void => {
    if (
      !matchMedia("(pointer: coarse)").matches ||
      Math.min(screen.width, screen.height) >= PHONE_MAX
    )
      return;
    const landscape =
      orientation === undefined
        ? query.matches
        : orientation.type.startsWith("landscape");
    const full = target.fullscreen();
    if (landscape ? !full && target.playing() : full) target.toggle();
  };
  source.addEventListener("change", onChange);
  return () => source.removeEventListener("change", onChange);
}
