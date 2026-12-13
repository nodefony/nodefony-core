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
export * from "../../../model/placement";
export * from "./PlacementPainter";
export * from "./PlacementController";
