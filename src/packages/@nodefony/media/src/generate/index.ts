/**
 * `media/generate` — les sources générées (ADR `0034-media-contrat.md`, D19) :
 * la mire de barres en Y'CbCr (SMPTE RP 219-1, UER 100/0/75/0) et le son
 * d'alignement (UER R 68, R 49, Tech 3304 ; SMPTE RP 155). Isomorphe, des
 * tableaux typés et rien d'autre : la page, le Worker du mélangeur ou un
 * serveur l'emploient de même.
 */
export { GenerateError } from "./errors";
export type { GenerateReason } from "./errors";
export { checkColorBarsLook } from "./look";
export type { IColorBarsLook } from "./look";
export { colorBars, yuvImage } from "./bars";
export type { IColorBarsOptions, IPlaneLayout, IYuvImage } from "./bars";
export { pluge } from "./pluge";
export type { IPlugeOptions } from "./pluge";
export {
  EBU_R68_CREST,
  LEADER_FLASH_S,
  LEADER_LAST_DIGIT,
  LEADER_S,
  SMPTE_RP155_CREST,
  blip,
  lineup,
} from "./lineup";
export type { IBlipOptions, ILineup, ILineupOptions } from "./lineup";
export { ALIGNMENT_RMS_DBFS, ST2095_RMS_DBFS, calibrationNoise } from "./noise";
export type { INoise, INoiseOptions } from "./noise";
