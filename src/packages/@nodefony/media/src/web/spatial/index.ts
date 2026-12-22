/**
 * `media/web/spatial` — la spatialisation (ADR `0034-media-contrat.md`, D14 ;
 * nodefony-core#1098) : placer une source au casque (HRTF), sur une stéréo, ou
 * sur des enceintes 5.1, 7.1 ou déclarées (VBAP), et diffuser une stéréo sur
 * un ampli multicanal. Entrée séparée de `media/web` : une console qui ne
 * place rien n'en paie pas le poids.
 *
 * La géométrie (angles, dispositions, gains, refus codés) est PURE : elle se
 * charge sans DOM, et un serveur peut vérifier une scène avec les mêmes codes
 * que le navigateur. Le rendu ne touche au Web Audio qu'à l'appel.
 */
export * from "../../model/spatial";
export {
  BS2127_LAYER_ELEVATION,
  admDistance,
  bs2127Panner,
  extentMod,
} from "../../model/bs2127";
export type { IBs2127Panner } from "../../model/bs2127";
export {
  DECORRELATION_DELAY,
  DECORRELATION_SIZE,
  bs2051Name,
  decorrelationFilter,
  decorrelationFilters,
} from "../../model/decorrelate";
export type { IDecorrelationFilter } from "../../model/decorrelate";
export * from "./Spatializer";
export {
  binauralFiltersAt,
  createBinauralDecoder,
  createVirtualSpeakers,
} from "./Binaural";
export type { IBinauralDecoder, IVirtualSpeakers } from "./Binaural";
export * from "./ConsolePlacement";
