/**
 * `media/web/sources` — les sources de la console (ADR `0034-media-contrat.md`,
 * D26) : une source est un objet, un type de source est un pilote. Aucun
 * effet à l'import ; le code de chaque pilote se charge à la demande.
 */
export * from "./capture";
export * from "./file";
export { createSources } from "./createSources";
export * from "./generated";
export * from "./hls";
export * from "./http";
export { lazyDriver } from "./lazyDriver";
export type { ILazyDriver } from "./lazyDriver";
export { sourceLife } from "./lifecycle";
export type { ISourceLife } from "./lifecycle";
export { settleOnAbort } from "./settleOnAbort";
export { openStrip } from "./strips";
export type { ISourceStrip, IStripOptions, StripFact } from "./strips";
export * from "./types";
