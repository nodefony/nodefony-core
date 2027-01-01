/**
 * `media/format` — les formats au niveau des octets, isomorphe : en-têtes
 * H.264, réassemblage PAFF en MP4 fragmenté, paquets MPEG-TS et segment
 * d'entrée, manifestes HLS. Aucun DOM, aucun module Node : un serveur qui
 * relaie des segments et un navigateur qui les inspecte importent le même code.
 * Entrée séparée de `media` : son poids n'est payé que par qui s'en sert.
 */
export {
  NalBitReader,
  hasFieldPictures,
  isCleanEntry,
  patchedBytes,
  planEntry,
  readPps,
  readSliceMarking,
  readSps,
  splitNals,
} from "./h264";
/** @internal */
export { ueBits } from "./h264";
export type {
  IBitPatch,
  IEntryPlan,
  IMmco,
  INal,
  IPps,
  ISliceMarking,
  ISps,
} from "./h264";
export { mergePaffSegment, paffMerge, readPaffTrack } from "./paff";
/** @internal */
export {
  fieldPresentationTimes,
  isFieldPair,
  isoBoxes,
  readSliceInfo,
} from "./paff";
export type { IPaffTrack } from "./paff";
/** @internal */
export type { ISliceInfo } from "./paff";
export { repairFirstDate } from "./fragmentDates";
export {
  M2TS_PACKET,
  NULL_PID,
  TS_PACKET,
  alignAdts,
  elementaryStream,
  entrySegment,
  mapElementaryStream,
  nullPacket,
  pidOf,
  prepareEntry,
  psiOf,
  stripM2ts,
  videoPidOf,
} from "./mpegts";
/** @internal */
export {
  findEntry,
  isAdtsOnly,
  mapNalHeads,
  payloadAt,
  pesTimes,
  pmtPidOf,
  ptsGap,
  streamsOf,
  u16,
  u8,
} from "./mpegts";
export type { IElementaryStreamMap, ITsStream } from "./mpegts";
/** @internal */
export type { IEntryFix } from "./mpegts";
export {
  DESCRIBES_VIDEO,
  EventPlaylist,
  countSegments,
  entryKeys,
  eventPlaylist,
  masterPlaylist,
  nextSequence,
  planSegments,
  vodPlaylist,
} from "./hls";
export type {
  IAudioRenditionSpec,
  IEventSegment,
  IKeyframe,
  ISegment,
  IVariantSpec,
} from "./hls";
