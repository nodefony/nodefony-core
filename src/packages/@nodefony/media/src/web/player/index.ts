/**
 * `media/web/player` — le moteur de lecture de streaming, sans framework (ADR
 * `0035-media-lecteur-generique.md`, D0, D1, D4) : `createPlayer`, `IStreamEngine` et
 * ses adaptateurs `hlsjs` et `native`, l'essai de capacité PAFF, le contrat
 * d'URL avec le serveur. hls.js se charge à la demande, hors budget ; la
 * console son et le désentrelaceur se branchent par `attach`, jamais importés
 * ici. Aucun effet à l'import, aucun accès au DOM avant l'appel.
 */
export { PlayerError } from "./types";
export type {
  IPlayerAudioTrack,
  IPlayerEvents,
  IPlayerLevel,
  IPlayerSource,
  IPlayerState,
  IPlayerTextTrack,
  IPlayerTimeline,
  PaffCapability,
  PlayerEmptyingReason,
  PlayerEngineKind,
  PlayerErrorCode,
  PlayerPhase,
  PlayerStage,
} from "./types";
export { entryUrl, isHlsSource, manifestUrl, withQuery } from "./contract";
export type { IEngineHost, IEngineLoad, IStreamEngine } from "./StreamEngine";
export { createHlsEngine, loadHls } from "./engines/hlsjs";
export type { HlsAttach, HlsClass, HlsSettings } from "./engines/hlsjs";
export { createNativeEngine } from "./engines/native";
export { createPlayer } from "./createPlayer";
export type { IPlayer, IPlayerOptions, PlayerAttach } from "./createPlayer";
/** @internal */
export type { IPlayerClock } from "./createPlayer";
export { probePaff } from "./probePaff";
/** @internal */
export { forgetPaffProbes } from "./probePaff";
export type { IPaffSample } from "./probePaff";
export { createFileEngine } from "./engines/file";
export type { IFileEngineOptions, IFileTextModule } from "./engines/file";
export type { IFileText, IFileTextOptions } from "./fileText";
export { hlsAudioFeed, hlsAudioRelay, hlsVideoFeed } from "./hlsAudioFeed";
export type {
  IAudioAppendTarget,
  IAudioRelayTarget,
  IHlsAudioRelay,
} from "./hlsAudioFeed";
