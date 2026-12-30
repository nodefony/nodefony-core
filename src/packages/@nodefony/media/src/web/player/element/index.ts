/**
 * `media/web/player/element` — le Web Component `<nodefony-player>` (ADR
 * `0035-media-lecteur-generique.md`, D2), au-dessus du moteur `media/web/player`. Rien
 * n'est déclaré à l'import : `defineNodefonyPlayer(tag?)` le fait, une fois.
 */
export {
  NODEFONY_PLAYER_ATTRIBUTES,
  NODEFONY_PLAYER_EVENTS,
  NODEFONY_PLAYER_MEDIA_EVENTS,
  NODEFONY_PLAYER_TAG,
  defineNodefonyPlayer,
} from "./defineNodefonyPlayer";
export type {
  INodefonyFullscreenHost,
  INodefonyPlayerElement,
  INodefonyPlayerEventMap,
  INodefonyPlayerOptions,
  NodefonyCanvasRenderer,
} from "./defineNodefonyPlayer";
export { playerKeyAction } from "./keys";
export type { IPlayerKeyContext, PlayerKeyAction, PlayerKeyZone } from "./keys";
export {
  NODEFONY_PLAYER_LABELS,
  NODEFONY_PLAYER_LANGUAGES,
  clock,
  playerLabels,
} from "./labels";
export type { INodefonyPlayerLabels } from "./labels";
export { fullscreenOnRotate } from "./rotate";
export type { IRotatable } from "./rotate";
export { NODEFONY_PLAYER_PARTS } from "./template";
