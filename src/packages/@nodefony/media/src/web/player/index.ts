/**
 * `media/web/player` — le moteur de lecture de streaming, sans framework (ADR
 * `0035-media-lecteur-generique.md`, D0, D1, D4) : `createPlayer`, `IStreamEngine` et
 * ses adaptateurs `hlsjs` et `native`, l'essai de capacité PAFF, le contrat
 * d'URL avec le serveur. hls.js se charge à la demande, hors budget ; la
 * console son et le désentrelaceur se branchent par `attach`, jamais importés
 * ici. Aucun effet à l'import, aucun accès au DOM avant l'appel.
 */
export * from "./types";
export * from "./contract";
export type * from "./StreamEngine";
export * from "./engines/hlsjs";
export * from "./engines/native";
export * from "./createPlayer";
export * from "./probePaff";
export * from "./engines/file";
export * from "./hlsAudioFeed";
