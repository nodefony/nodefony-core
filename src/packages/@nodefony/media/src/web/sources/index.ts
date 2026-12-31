/**
 * `media/web/sources` — les sources de la console (ADR `0034-media-contrat.md`,
 * D26) : une source est un objet, un type de source est un pilote. Aucun
 * effet à l'import ; le code de chaque pilote se charge à la demande.
 */
export { cameraDriver, micDriver, shareDriver } from "./capture";
export type {
  CameraSound,
  ICameraAsk,
  ICameraSettings,
  ICameraSource,
  IMicAsk,
  IMicSettings,
  IMicSource,
  IShareAsk,
  IShareSource,
} from "./capture";
export {
  embedDriver,
  embedSupported,
  mountEmbedStage,
  restrictionsOf,
  youtubeEmbed,
} from "./embed/driver";
export type {
  IEmbedStage,
  IEmbedStageOptions,
  IEmbedStageTexts,
} from "./embed/stage";
export type {
  EmbedControls,
  EmbedPlayerEvent,
  EmbedPlayerState,
  EmbedRefusal,
  IEmbedAsk,
  IEmbedDriverOptions,
  IEmbedFault,
  IEmbedMedia,
  IEmbedPlayer,
  IEmbedProvider,
  IEmbedProviderEntry,
  IEmbedSource,
  IEmbedStatus,
  ISourceRestrictions,
} from "./embed/types";
export { fileDriver } from "./file";
export type { FileContent, IFileAsk, IFileSource } from "./file";
export { createSources } from "./createSources";
export { barsDriver, noiseDriver, plugeDriver } from "./generated";
export type {
  BarsSound,
  IBarsAsk,
  IBarsSettings,
  IBarsSource,
  INoiseAsk,
  INoiseSettings,
  INoiseSource,
  IPlugeAsk,
  IPlugeSource,
} from "./generated";
export { hlsDriver, hlsParts } from "./hls";
export type {
  IHlsAddress,
  IHlsAsk,
  IHlsAudioRendition,
  IHlsDriverOptions,
  IHlsHandle,
  IHlsOptions,
  IHlsParts,
  IHlsSettings,
  IHlsSource,
  IHlsVariant,
} from "./hls";
export { httpStreamDriver } from "./http";
export type {
  IHttpStreamAddress,
  IHttpStreamAsk,
  IHttpStreamDriverOptions,
  IHttpStreamOptions,
  IHttpStreamSource,
} from "./http";
export { lazyDriver } from "./lazyDriver";
export type { ILazyDriver } from "./lazyDriver";
export { sourceLife } from "./lifecycle";
export type { ISourceLife } from "./lifecycle";
export { settleOnAbort } from "./settleOnAbort";
export { channelMemory, openStrip } from "./strips";
export type {
  IChannelMemory,
  ISourceStrip,
  IStripOptions,
  StripFact,
} from "./strips";
export { SourceError, isSourceError } from "./types";
export type {
  DriverAsk,
  IAnySourceDriver,
  IChannelInput,
  IConsoleSource,
  IEmptyChannelSpec,
  IReloadable,
  ISourceDriver,
  ISourceHost,
  ISourceImage,
  ISourceOffer,
  ISourceShelf,
  ISourceTrack,
  ISources,
  ITunable,
  DriverSource,
  SourceDrivers,
  SourceFact,
  SourceLoss,
  SourceRefusal,
  SourceState,
  SourceTracks,
  SourceTransport,
  SourcesHost,
} from "./types";
