/**
 * `media/switcher` — le mélangeur d'images, son état et ses automatismes
 * (ADR `0034-media-contrat.md`, D16). Isomorphe, sans DOM ni horloge : le
 * compositeur du navigateur le lit, l'interface le pilote, un serveur peut le
 * tenir (témoins, télécommande).
 */
export * from "./switcher";
export { LAYERS_MAX, cornerLayer, gridLayers, layersRefusal } from "./layers";
export type { ILayer, IRect, LayerCorner, LayersRefusal } from "./layers";
export { TRANSITIONS } from "./transitions";
export type { ITransitionSpec, TransitionShares } from "./transitions";
export * from "./director";
export * from "./watchdog";
