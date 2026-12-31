/**
 * Point d'écoute — epic §3 « Vumètre : mesure sans toucher », §9 `taps/Tap.ts`.
 * Un tap est une DÉRIVATION : il se branche sur un nœud et ne renvoie rien
 * dans le graphe. Le retirer ne change pas un échantillon du son.
 */
export interface ITap {
  /** Retire la mesure ; le son n'en change pas. Peut être rappelé. */
  remove(): void;
}
