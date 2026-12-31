/**
 * `media/web/mixer` — le mélangeur d'images de la console (ADR
 * `0034-media-contrat.md`, D16) : des sources de trois formes (`fromVideo`,
 * `fromTrack`, `fromCanvas`), mêlées par le GPU (WebGL) dans un Worker, en
 * UNE image de sortie — l'antenne — que l'enregistreur lit. L'état de la
 * régie est celui de `media/switcher`. Entrée séparée : seule une page qui
 * mêle des images la paie. Aucun effet à l'import.
 */
export { createMixer } from "./mixer";
export type { IMixer, IMixerEvents, IMixerOptions } from "./mixer";
export {
  MixerError,
  colorBarsSource,
  countdownSource,
  fromCanvas,
  fromTrack,
  fromVideo,
  generatedFeed,
  plugeSource,
} from "./sources";
export type {
  FaultCause,
  ICountdownOptions,
  IImageSource,
  MixerReason,
} from "./sources";
export { AFV_HORIZON_S, AFV_MESSAGE_MS, followImage } from "./follow";
export type {
  IFollowClock,
  IFollowImage,
  IFollowSource,
  IFollowTarget,
} from "./follow";
export type { IGeneratedImage } from "./generated";
export { fitRect } from "./place";
export type { IDraw } from "./gl";
export type { ITransitionSpec } from "../../switcher/transitions";
export type { IFeedOptions, IFrameFeed } from "../engine/frames";
export type { IGeneratedFeed, IGeneratedFeedOptions } from "./solo";
export type { IMixerCoreStats, IMixerSourceStats, MixerGesture } from "./core";
export type { IMixerStats } from "./protocol";
