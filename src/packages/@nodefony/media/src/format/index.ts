/**
 * `media/format` — les formats au niveau des octets, isomorphe : en-têtes
 * H.264, réassemblage PAFF en MP4 fragmenté, paquets MPEG-TS et segment
 * d'entrée, manifestes HLS. Aucun DOM, aucun module Node : un serveur qui
 * relaie des segments et un navigateur qui les inspecte importent le même code.
 * Entrée séparée de `media` : son poids n'est payé que par qui s'en sert.
 */
export * from "./h264";
export * from "./paff";
export * from "./fragmentDates";
export * from "./mpegts";
export * from "./hls";
