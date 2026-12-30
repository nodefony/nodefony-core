/**
 * `media` — le MODÈLE, isomorphe (epic nodefony-core#459 §5 et §9) : types,
 * unités, politique par `kind`, bandes, balistique, intensité. Aucun DOM.
 * L'implémentation Web Audio vit dans `./web`.
 */
export type {
  ChannelLayout,
  Gain,
  IDuckingSpec,
  ILatencyReport,
  ILevel,
  ILoudness,
  IMixMinusSpec,
  IProgram,
  IStereoLevel,
  ITrackDescriptor,
  LoudnessStatus,
  SessionState,
  SourceKind,
  TrackRole,
} from "./model/types";
export { fireMedia, listenMedia } from "./model/events";
export type { IMediaBus, IMediaEventMap, MediaEvent } from "./model/events";
export {
  AFV_POINTS,
  ALIGNMENT_DBFS,
  CLIP_DBFS,
  METER_FLOOR_DBFS,
  PERMITTED_MAX_DBFS,
  RAMP_TAU_S,
  afvLead,
  clampDb,
  dbToGain,
  formatDb,
  gainToDb,
  levelOf,
  measureInto,
  meterFraction,
  peakOf,
  powerToDb,
} from "./model/units";
export {
  FADER_MARKS,
  FADER_MAX_DB,
  FADER_UNITY,
  dbToFader,
  faderToDb,
} from "./model/faderLaw";
export {
  MediaPolicyError,
  POLICY,
  allows,
  assertAllowed,
} from "./model/policy";
export type { Treatment } from "./model/policy";
export {
  PEAK_HOLD_MS,
  RETURN_DB_PER_S,
  holdInto,
  settle,
  settleInto,
} from "./model/ballistics";
export {
  BLACKMAN_MEAN_SQUARE,
  bandLayout,
  binsToBands,
  foldToOctaves,
  mapBins,
} from "./model/bands";
export type { BandResolution, IBandLayout, IBandMap } from "./model/bands";
export { LOUDNESS, TARGET_LUFS, loudnessKernel } from "./model/loudness";
export type {
  IBiquadCoefficients,
  IKWeighting,
  ILoudnessKernel,
  ILoudnessMeter,
} from "./model/loudness";
export { voiceActivityKernel } from "./model/voiceActivity";
export type {
  IVoiceActivityDetector,
  IVoiceActivityKernel,
  IVoiceActivityOptions,
  VoiceEnvelope,
} from "./model/voiceActivity";
export {
  canonicalLang,
  preferredTrack,
  toProgram,
  trackLabel,
  trackRole,
} from "./model/tracks";
export type { IAudioTrackOption, IAudioTrackSelector } from "./model/tracks";
export { findProgram, listPrograms } from "./model/programs";
export type { IProgramSource } from "./model/programs";
export { crossLag, driftStep } from "./model/sync";
export type { ICrossLag, IDriftStep } from "./model/sync";
export { parseAudioRenditions } from "./model/hlsRenditions";
export type { IAudioRendition } from "./model/hlsRenditions";
