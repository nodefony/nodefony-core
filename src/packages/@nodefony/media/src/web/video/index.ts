/**
 * `media/web/video` — la vidéo dans le navigateur : désentrelacement `bwdif`
 * sur le GPU (WebGL 2, repli WebGL 1). Entrée séparée de `media/web` : un
 * lecteur audio n'en paie pas le poids.
 */
export {
  BWDIF,
  bwdifReference,
  createRenderer,
  deinterlace,
  keptParity,
  lumaCoefficients,
} from "./deinterlace";
/** @internal */
export {
  chooseClock,
  degrade,
  fieldDue,
  freshParity,
  isDiscontinuity,
  isHalfFrame,
  levelFor,
} from "./deinterlace";
export type {
  IDeinterlaceHandle,
  IDeinterlaceOptions,
  IDeinterlaceRenderer,
  IDeinterlaceStatus,
  TActiveClock,
  TDeinterlaceAlgorithm,
  TDeinterlaceFailure,
  TFieldOrder,
  TFrameClock,
  TFrameSource,
  TGl,
} from "./deinterlace";
/** @internal */
export type { IDeinterlaceLevel } from "./deinterlace";
