/**
 * `media/format/core` — le socle commun des conteneurs (D15), sans rien de
 * propre à un format : le contrat (`IByteSource`, `IDemuxer`, `IMuxer`,
 * `ITrack`, `ISample`…), les refus codés (`FormatError`) et les bornes, la
 * lecture par fenêtre, la lecture bornée de structures binaires, les chaînes
 * de codec de WebCodecs, l'ordre des canaux des codecs, le multiplexage par
 * morceaux. Isomorphe : ni DOM, ni module Node, ni `Buffer`.
 */
export type {
  ContainerFormat,
  FormatNote,
  FormatReason,
  IAudioConfig,
  IAudioTrack,
  IByteSink,
  IByteSource,
  IDemuxer,
  IFormatLimits,
  IMediaInfo,
  IMetadataTrack,
  IMuxer,
  INewTrack,
  IRecordedSegment,
  ISample,
  ISegmentSink,
  ITextCue,
  ITextTrack,
  ITrack,
  ITrackBase,
  ITrackRole,
  IVideoColorSpace,
  IVideoConfig,
  IVideoTrack,
  Speaker,
  VideoMatrix,
  VideoPrimaries,
  VideoTransfer,
} from "./types";
export { DEFAULT_LIMITS, FormatError } from "./error";
export { ByteWindow, WINDOW_BYTES, bytesSource } from "./window";
export { bounded, bytesOf, fourcc, u64, viewOf, vint, within } from "./bytes";
export {
  aacConfig,
  av1Codec,
  avcCodec,
  colorCodes,
  colorSpace,
  flacStreamInfo,
  hevcCodec,
  inWebCodecs,
  opusHead,
  pcmCodec,
  vp9Codec,
} from "./codecs";
export { flacChannelOrder, isSpeaker, vorbisChannelOrder } from "./channels";
export { ChunkedMuxer } from "./mux";
export type { IChunkOptions, IMuxSample, IMuxTrack } from "./mux";
