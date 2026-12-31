/**
 * `media/web/capture` — enregistrer en MP4 depuis le navigateur (ADR
 * `0034-media-contrat.md`, D15) : le son d'un nœud Web Audio, l'image d'une
 * `<video>` ou d'un `<canvas>`, des phrases tapées pendant la prise, encodés
 * par WebCodecs (AAC, Opus en repli ; H.264) et écrits par `Mp4Muxer`, sur
 * UNE horloge, celle du contexte audio. Entrée séparée, sur
 * `media/format/mp4/mux` : seule une page qui enregistre la paie. Aucun effet
 * à l'import, aucun accès au DOM avant l'appel.
 */
export { CaptureError, HOLD_S, createMp4Capture } from "./capture";
export type {
  CaptureReason,
  CaptureSource,
  CaptureState,
  ICaptureEvents,
  IDroppedFrames,
  IMp4Capture,
  IMp4CaptureOptions,
  IMp4CaptureResult,
} from "./capture";
export type { ICaptureText } from "./encoder";
export { fileSystemSink, memorySink } from "./sinks";
export type { IMemorySink, IWritableFileHandle } from "./sinks";
export {
  CAPTURE_PROCESSOR,
  captureWorkletMain,
  captureWorkletSource,
} from "./capture.worklet";
export type { ICaptureScope } from "./capture.worklet";
