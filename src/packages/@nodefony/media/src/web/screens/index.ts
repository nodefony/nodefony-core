/**
 * `media/web/screens` — les sorties IMAGE + SON vers un écran (ADR
 * `0034-media-contrat.md`, D25, étape 4) : l'ANTENNE, le PRÊT ou l'image d'une
 * tranche en plein écran sur l'écran choisi (USB-C, HDMI), le multiview, et
 * le calage du son sur l'image (EBU R 37). Entrée séparée, à charger À LA
 * DEMANDE (`import()`) quand une sortie vers un écran s'ouvre : une console
 * sans écran n'en paie rien. Aucun effet à l'import.
 */
export { mountGrid } from "./grid";
export type { IGrid, IGridOptions, IGridTile } from "./grid";
export * from "./screens";
export * from "./sync";
export { ScreenError } from "./types";
export type {
  IScreenDetailed,
  IScreenDetails,
  IScreenInfo,
  IScreenSound,
  IScreenStats,
  IScreensHost,
  ScreenReason,
  ScreenImage,
} from "./types";
export { SCREEN_TEXTS } from "./window";
export type {
  IScreenTexts,
  IScreenWindow,
  ScreenHint,
  ScreenState,
  ScreenTally,
} from "./window";
