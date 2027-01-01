/**
 * Point d'écoute — epic §3 « Vumètre : mesure sans toucher », §9 `taps/Tap.ts`.
 * Un tap est une DÉRIVATION : il se branche sur un nœud et ne renvoie rien
 * dans le graphe. Le retirer ne change pas un échantillon du son.
 */
export interface ITap {
  /** Retire la mesure ; le son n'en change pas. Peut être rappelé. */
  remove(): void;
}

/**
 * Plus un bloc n'est rendu : ce que tient un point de mesure date d'avant, et
 * s'afficherait sans fin. Hors ligne, non : un contexte y est suspendu à un
 * instant choisi, pour lire.
 */
export function isHalted(ctx: BaseAudioContext): boolean {
  // `interrupted` (Safari) manque au type du DOM.
  const state: string = ctx.state;
  return (
    (state === "suspended" || state === "interrupted") &&
    !("startRendering" in ctx)
  );
}
