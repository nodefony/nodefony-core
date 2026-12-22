/**
 * `media/web/sources` — les sources de la console (ADR `0034-media-contrat.md`,
 * D26) : une source est un objet, un type de source est un pilote. Aucun
 * effet à l'import, et aucun pilote : chacun se charge à la demande.
 */
export { createSources } from "./createSources";
export { settleOnAbort } from "./settleOnAbort";
export * from "./types";
