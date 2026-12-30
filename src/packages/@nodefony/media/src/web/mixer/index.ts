/**
 * `media/web/mixer` — le mélangeur d'images de la console (ADR
 * `0034-media-contrat.md`, D16) : des sources de trois formes (`fromVideo`,
 * `fromTrack`, `fromCanvas`), mêlées par le GPU (WebGL) dans un Worker, en
 * UNE image de sortie — l'antenne — que l'enregistreur lit. L'état de la
 * régie est celui de `media/switcher`. Entrée séparée : seule une page qui
 * mêle des images la paie. Aucun effet à l'import.
 */
export * from "./mixer";
export * from "./sources";
export * from "./follow";
export { fitRect } from "./gl";
export type { IDraw } from "./gl";
export type { ITransitionSpec } from "../../switcher/transitions";
export type { IFrameFeed } from "../engine/frames";
export type { IGeneratedFeed, IGeneratedFeedOptions } from "./solo";
export type { IMixerCoreStats, IMixerSourceStats, MixerGesture } from "./core";
export type { IMixerStats } from "./protocol";
