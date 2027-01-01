/**
 * `media/web/spatial/ui` — la FENÊTRE DE PLACEMENT (ADR `0034-media-contrat.md`,
 * D14 ; nodefony-core#1098) : le dessin (une tête vue de dessus, le fond du
 * mode d'écoute, les palets des tranches) et les gestes (glisser, double-clic,
 * clavier, curseurs ARIA), sans framework. L'application fournit la fenêtre
 * (dialogue), le canvas, les curseurs et les champs numériques, et relie les
 * intentions (`onPlace`, `onSelect`) à sa console.
 *
 * Entrée séparée : une console qui place sans montrer la fenêtre, ou qui ne
 * place rien, n'en paie pas le poids. La géométrie (conversions, proximité,
 * clavier, textes, rangements) est PURE : elle se charge sans DOM.
 */
export {
  DEFAULT_PLACEMENT_GRIP,
  DEFAULT_PLACEMENT_KEYMAP,
  DEFAULT_PLACEMENT_STEPS,
  PLACEMENT_LABELS_FR,
  PLACEMENT_MAX_DISTANCE,
  PLACEMENT_MAX_ELEVATION,
  PLACEMENT_MIN_DISTANCE,
  PLACEMENT_MIN_ELEVATION,
  arrangePlacement,
  azimuthAt,
  azimuthText,
  crowdText,
  distanceAt,
  distanceText,
  elevationActive,
  elevationText,
  foldFront,
  groupPoints,
  nearestPoint,
  neighbourId,
  placementGeometry,
  placementGrip,
  placementKeyAction,
  placementLimits,
  placementSteps,
  placementText,
  pointOf,
  prepareSpeakerRing,
  radiusOf,
  ringPair,
  sliderKeyAction,
  snapAzimuth,
  speakerMark,
  speakerName,
  stepPlacement,
  stepSlider,
} from "../../../model/placement";
export type {
  IPlacementGeometry,
  IPlacementGeometryOptions,
  IPlacementGrip,
  IPlacementKeymap,
  IPlacementLabels,
  IPlacementLimits,
  IPlacementPatch,
  IPlacementPoint,
  IPlacementSteps,
  ISpeakerRing,
  PlacementAction,
  PlacementAxis,
  PlacementBackdrop,
  PlacementSliderAction,
} from "../../../model/placement";
export {
  PLACEMENT_THEME,
  createPlacementPainter,
  readPlacementTheme,
} from "./PlacementPainter";
export type {
  IPlacementFrame,
  IPlacementPainter,
  IPlacementPainterOptions,
  IPlacementSprite,
  IPlacementTheme,
} from "./PlacementPainter";
export { createPlacementController } from "./PlacementController";
export type {
  IPlacementController,
  IPlacementControllerOptions,
  IPlacementElements,
  IPlacementSource,
} from "./PlacementController";
