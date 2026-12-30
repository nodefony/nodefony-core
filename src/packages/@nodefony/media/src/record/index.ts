/**
 * `media/record` — ranger un enregistrement découpé sur un support (ADR
 * `0034-media-contrat.md`, D17) : l'enregistreur de segments (file d'attente
 * bornée, reprise après coupure), l'organisation des objets
 * (`IRecordingLayout` ; HLS + fMP4 par défaut) et les supports
 * (`IRecordingTarget`) ; ici le dépôt HTTP. Le découpage est dans le socle
 * des écrivains (`ChunkedMuxer` vers une `ISegmentSink`). Isomorphe ; aucun
 * effet à l'import.
 */
export {
  RECORDING_INDEX,
  RECORDING_INIT,
  RecordError,
  hlsLayout,
  segmentKey,
  segmentRecorder,
} from "./recorder";
export type {
  IRecorderState,
  IRecordingIndex,
  IRecordingLayout,
  IRecordingTarget,
  ISegmentRecorder,
  ISegmentRecorderOptions,
  RecordReason,
} from "./recorder";
export { httpTarget } from "./http";
export type { IHttpTargetOptions } from "./http";
