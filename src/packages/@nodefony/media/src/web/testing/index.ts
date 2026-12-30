/**
 * `media/testing` — signaux de référence DÉTERMINISTES (sinus, bruit, mesures
 * de saut) pour qu'une application teste sa propre chaîne de son : purs,
 * aucun DOM, sous Node comme dans un `OfflineAudioContext`.
 */
export { concat, maxDifference, maxStep, noise, sine } from "./signals";
