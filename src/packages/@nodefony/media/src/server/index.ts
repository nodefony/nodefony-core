/**
 * `media/server` — l'assistant serveur du lecteur (ADR `0035-media-lecteur-generique.md`,
 * § d) : une VOD HLS tirée d'un fichier MPEG-TS et de ses images clés, et le
 * relais d'un direct qu'un encodeur écrit, servis au contrat de
 * `media/web/player` (`paff`, `entry`, `at`). Sans framework :
 * des valeurs simples en entrée, une réponse simple ou une `Response` Fetch
 * en sortie. Aucun module Node : les octets viennent de l'application.
 */
export {
  DEFAULT_FIRST_SEGMENT_MS,
  DEFAULT_SEGMENT_MS,
  openTsVod,
  readTsVodSegment,
  tsVodSegment,
} from "./tsVod";
export type { ITsVod, ITsVodOptions, ITsVodSource } from "./tsVod";
export { createHlsAssistant } from "./hlsAssistant";
export type { IHlsAssistant, IHlsAssistantOptions } from "./hlsAssistant";
export type { HlsQuery, IHlsReply, PaffCapability } from "./reply";
export {
  LIVE_ENTRY,
  createHlsLiveRelay,
  liveEntrySegment,
  liveFieldCoded,
  relayPlaylist,
} from "./liveRelay";
export type {
  IHlsLiveRelay,
  IHlsLiveRelayOptions,
  ILiveSource,
} from "./liveRelay";
export { createTsLive } from "./tsLive";
export type {
  ITsLive,
  ITsLiveNames,
  ITsLiveOptions,
  ITsLiveSound,
  ITsLiveSoundLayout,
} from "./tsLive";
export type { ITsStream } from "../format/mpegts";
export { createRtpOrder } from "./rtp";
export type { IRtpOrderOptions } from "./rtp";
export { fileByteSink, fileByteSource } from "./fileSource";
export type { IFileHandle } from "./fileSource";
export type { IByteSink, IByteSource } from "../format/core/types";
