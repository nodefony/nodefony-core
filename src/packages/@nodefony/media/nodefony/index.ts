/**
 * `media/nodefony` — les services Nodefony de la lib média, pour le module
 * d'accueil : le direct partagé entre spectateurs, et la lecture
 * d'enregistrements. Ils appellent `server/`, qui reste sans framework.
 *
 * Exports NOMMÉS, un par un (exigence du module d'accueil).
 */
export { MediaLiveService } from "./MediaLiveService";
export { MediaRecordingsService } from "./MediaRecordingsService";
export { mediaLiveConfigSchema, mediaRecordingsConfigSchema } from "./config";
export type { IMediaLiveConfig, IMediaRecordingsConfig } from "./config";
export type {
  IMediaClock,
  IMediaLive,
  IMediaLiveEnd,
  IMediaLiveGroup,
  IMediaLiveOpenOptions,
  IMediaLiveOpening,
  IMediaLiveProcess,
  IMediaLiveProducer,
  IMediaLiveProgress,
  IMediaLiveRun,
  IMediaLiveStatus,
  MediaLiveClosing,
  MediaLiveEvent,
} from "./IMediaLive";
export type { IMediaRecordings } from "./IMediaRecordings";
