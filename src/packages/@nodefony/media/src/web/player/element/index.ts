/**
 * `media/web/player/element` — le Web Component `<nodefony-player>` (ADR
 * `0035-media-lecteur-generique.md`, D2), au-dessus du moteur `media/web/player`. Rien
 * n'est déclaré à l'import : `defineNodefonyPlayer(tag?)` le fait, une fois.
 */
export * from "./defineNodefonyPlayer";
export * from "./keys";
export * from "./labels";
export * from "./rotate";
export { NODEFONY_PLAYER_PARTS } from "./template";
