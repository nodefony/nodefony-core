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
export {
  AMBISONIC_ORDER,
  DEFAULT_STEREO_WIDTH,
  FRONT,
  FRONT_SECTOR,
  HEADPHONE_BUS_CHANNELS,
  HEADPHONE_DIRECT,
  HEIGHT_ELEVATION,
  LFE_BUTTERWORTH_Q_DB,
  LFE_CUTOFF_HZ,
  LFE_SEND_DB,
  MAX_CHANNELS,
  MAX_EXTENT,
  REFERENCE_DISTANCE_M,
  SIDE_SECTOR,
  SPEAKER_LAYOUTS,
  SURROUND_WEIGHT,
  SpatialError,
  activePair,
  assertChannels,
  busChannels,
  carriesDiffusion,
  centreChannel,
  discreteRoute,
  distanceGain,
  downmixMatrix,
  fromItuAzimuth,
  frontPair,
  isPlaneSpeaker,
  layoutChannels,
  layoutPreset,
  lfeChannel,
  loudnessWeights,
  matrixSettings,
  modeChannels,
  nextPosition,
  normalizeAzimuth,
  rendersHeight,
  resolveLayout,
  sphericalHarmonics,
  stereoPair,
  stereoPan,
  toCartesian,
  toItuAzimuth,
  vbapGains,
  vbapPanner,
} from "../../model/spatial";
export type {
  Diffusion,
  HeadphonesRender,
  IBinauralFilters,
  IDiscreteRoute,
  ILayoutPresetOptions,
  IMatrixOptions,
  IMatrixSettings,
  IPlacementSpec,
  ISourcePosition,
  ISpeaker,
  LayoutPreset,
  ListeningMode,
  SpatialReason,
  SpeakerLayoutName,
  StageShape,
} from "../../model/spatial";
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
export {
  SPATIAL_GLIDE_S,
  SPATIAL_SPEED_DEG_S,
  createDiffusion,
  createSpatializer,
} from "./Spatializer";
export type {
  IDiffusion,
  ISpatializer,
  ISpatializerOptions,
} from "./Spatializer";
export {
  binauralFiltersAt,
  createBinauralDecoder,
  createVirtualSpeakers,
} from "./Binaural";
export type { IBinauralDecoder, IVirtualSpeakers } from "./Binaural";
export {
  consolePlacement,
  createDiscrete,
  createScene,
  createStereoRoute,
  meterChannels,
} from "./ConsolePlacement";
export type {
  IAudioStage,
  IChannelMeters,
  IPeakSlot,
  IPlacementStage,
} from "./ConsolePlacement";
