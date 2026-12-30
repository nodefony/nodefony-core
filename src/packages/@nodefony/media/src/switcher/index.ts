/**
 * `media/switcher` — le mélangeur d'images, son état et ses automatismes
 * (ADR `0034-media-contrat.md`, D16). Isomorphe, sans DOM ni horloge : le
 * compositeur du navigateur le lit, l'interface le pilote, un serveur peut le
 * tenir (témoins, télécommande).
 */
export {
  AFV_POINTS,
  ARMED_MAX,
  INSTANT_EPS,
  Switcher,
  afvDefault,
  afvGainAt,
  afvGainIn,
  afvLead,
  blackAt,
  positionAt,
  shareIn,
  tallyIn,
} from "./switcher";
export type {
  ArmedOutcome,
  DatedGesture,
  IArmOptions,
  IArmed,
  IArmedEnd,
  ISwitcherMotion,
  ISwitcherOptions,
  ISwitcherState,
  ISwitcherView,
  ITake,
  Tally,
  TransitionKind,
} from "./switcher";
export { LAYERS_MAX, cornerLayer, gridLayers, layersRefusal } from "./layers";
export type { ILayer, IRect, LayerCorner, LayersRefusal } from "./layers";
export { TRANSITIONS } from "./transitions";
export type { ITransitionSpec, TransitionShares } from "./transitions";
export { Director } from "./director";
export type {
  DirectorReason,
  IDirectorDecision,
  IDirectorOptions,
  IDirectorView,
} from "./director";
export { Watchdog } from "./watchdog";
export type { Fault, IWatchdogOptions } from "./watchdog";
