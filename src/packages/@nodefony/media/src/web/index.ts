/**
 * `media/web` — l'implémentation Web Audio, navigateur seulement (epic §9).
 * Moteur + session, sources typées, bus et connexions (sous-ticket 4), la
 * console (tranches, sous-groupes, master, solo), trois points de mesure, la
 * façade du lecteur TV, sorties en flux et mix-minus (#1095), détection de
 * parole, ducking et enregistrement (#1097), programmes et mode contrôle
 * (#1099). La spatialisation (#1098) est une entrée à part,
 * `media/web/spatial` : une console qui ne place rien n'en paie pas le poids.
 * Pas encore de conférence (#1100).
 */
export { CROSSFADE_TAU_S, rampAt, rampTo } from "./engine/Ramp";
export { loadWorklet } from "./engine/worklets/loadWorklet";
export {
  CARRIER_DBFS,
  createAudioSession,
  deriveSessionState,
  hasAudioContext,
  latencyOf,
  startCarrier,
} from "./engine/AudioSession";
export type {
  IAudioSession,
  IAudioSessionOptions,
} from "./engine/AudioSession";
export {
  INPUT_SWAP_S,
  MediaGraphError,
  checkPatch,
  createAudioGraph,
} from "./engine/AudioGraph";
export type {
  GraphReason,
  GraphRole,
  IAudioGraph,
  IAudioGraphOptions,
  IBus,
  IBusBirth,
  IBusTwin,
  IConnectOptions,
  IConnection,
  IElementPort,
  IElementSource,
  IGraphDump,
  IGraphEdge,
  IGraphFollower,
  IGraphNode,
  IGraphWire,
  IInlet,
  INodeSource,
  IOutlet,
  ISource,
  ISourceLayout,
  ISpeakers,
  IStreamSource,
  ITrackSource,
  MediaTransport,
  OneOrigin,
  SourceInput,
  SourceOrigin,
  SourceSpec,
} from "./engine/AudioGraph";
export {
  MediaRouteError,
  createAudioEngine,
  routeRefusal,
} from "./engine/AudioEngine";
export type {
  IAudioEngine,
  IRouteProbe,
  ISourceOptions,
  RefusalCode,
} from "./engine/AudioEngine";
export {
  DEFAULT_DEVICE,
  canChooseOutput,
  canChooseSpeakers,
  createDeviceOutput,
  inputConstraints,
  listAudioDevices,
  revealDevices,
  CONTEXT_OUTPUT,
  OUTPUT_HOLD_MS,
  setSpeakersDevice,
  watchOutputs,
} from "./engine/AudioOutputs";
export type {
  AudioDeviceKind,
  IDeviceDirectory,
  IDeviceInfo,
  IDeviceList,
  IDeviceOutput,
  IOutputDevice,
  IOutputFault,
  IOutputWatch,
  IOutputWatchOptions,
  IProbeTrack,
  ISinkElement,
  IStreamContext,
  IWatchedContext,
  OutputFaultReason,
} from "./engine/AudioOutputs";
export {
  cameraConstraints,
  deviceOf,
  exclusiveCapture,
  inputQuality,
  listVideoDevices,
  openCamera,
  watchDevices,
} from "./engine/Devices";
export type {
  ICameraOpener,
  ICameraSize,
  IDeviceEvents,
  IDeviceLister,
  IInputQuality,
} from "./engine/Devices";
export { createProgramSelector } from "./engine/ProgramSelector";
export type {
  CrossfadeLaw,
  IProgramSelector,
  IProgramSelectorOptions,
} from "./engine/ProgramSelector";
export { createMonitor } from "./engine/Monitor";
export type {
  IMonitor,
  IMonitorOptions,
  IMonitorProgram,
} from "./engine/Monitor";
export type { ITap } from "./engine/taps/Tap";
export { createLevelTap, silentStereo } from "./engine/taps/LevelTap";
export type { ILevelTap } from "./engine/taps/LevelTap";
export type {
  IChannelLevels,
  createChannelLevels,
  loudnessWeights,
} from "./engine/taps/ChannelLevels";
export { BANK_INPUTS, createPeakBank } from "./engine/taps/PeakBank";
export type { IPeakBank, IPeakReader } from "./engine/taps/PeakBank";
export { createSpectrumTap } from "./engine/taps/SpectrumTap";
export type { ISpectrumOptions, ISpectrumTap } from "./engine/taps/SpectrumTap";
export {
  createLoudnessTap,
  loadLoudnessWorklet,
} from "./engine/taps/LoudnessTap";
export type { ILoudnessTap } from "./engine/taps/LoudnessTap";
export {
  createVoiceActivityNode,
  createVoiceActivityTap,
  loadVoiceActivityWorklet,
} from "./engine/taps/VoiceActivityTap";
export type { IVoiceActivityTap } from "./engine/taps/VoiceActivityTap";
export { createRecorderTap, recordingType } from "./engine/taps/RecorderTap";
export type {
  IRecorderOptions,
  IRecorderTap,
  IRecordingDevice,
} from "./engine/taps/RecorderTap";
export type { IWorkletProcessor } from "./engine/worklets/scope";
export {
  LOUDNESS_PROCESSOR,
  loudnessWorkletMain,
  loudnessWorkletSource,
} from "./engine/worklets/loudness.worklet";
export type {
  ILoudnessMessage,
  ILoudnessProcessorOptions,
  IWorkletScope,
} from "./engine/worklets/loudness.worklet";
export {
  VOICE_ACTIVITY_PROCESSOR,
  voiceActivityWorkletMain,
  voiceActivityWorkletSource,
} from "./engine/worklets/voiceActivity.worklet";
export type {
  IVoiceActivityMessage,
  IVoiceWorkletScope,
} from "./engine/worklets/voiceActivity.worklet";
export {
  LEVELS_PROCESSOR,
  levelsWorkletMain,
  levelsWorkletSource,
} from "./engine/worklets/levels.worklet";
export type {
  ILevelsProcessorOptions,
  ILevelsScope,
} from "./engine/worklets/levels.worklet";
export {
  DIALOGUE,
  GAIN_MAX_DB,
  GAIN_MIN_DB,
  GAIN_STEP_DB,
  LOW_CUT,
  NEUTRAL_SETTINGS,
  NIGHT_MODE,
  NORMALIZER,
  clampGainDb,
  isNeutral,
  normalizerGain,
  sanitizeSettings,
} from "./console/presets";
export type {
  ICompressorPreset,
  IDialoguePreset,
  INormalizerPreset,
  IStripSettings,
} from "./console/presets";
export {
  EQ_GAIN_MAX_DB,
  EQ_HIGH_HZ,
  EQ_HIGH_SHELF_HZ,
  EQ_LOW_HZ,
  EQ_LOW_SHELF_HZ,
  EQ_MID_MAX_HZ,
  EQ_MID_MIN_HZ,
  EQ_MID_Q,
  FLAT_EQ,
  TRIM_MAX_DB,
  TRIM_MIN_DB,
  createChannelStrip,
  nextEq,
} from "./console/ChannelStrip";
export type {
  IChannelStrip,
  IChannelStripOptions,
  IEqSettings,
  StripFactory,
} from "./console/ChannelStrip";
export { AFV_POINTS, afvBetween, createAfv } from "./console/afv";
export type { IAfv, IAfvHost } from "./console/afv";
export { monitorSource, soloFeeds } from "./console/SoloLogic";
export type { ISoloPoint, MonitorSource, SoloMode } from "./console/SoloLogic";
export {
  CLOSED_SEND,
  LISTEN_DIP_S,
  MASTER_BUS,
  MONITOR_SOURCE,
  OUTPUT_DELAY_MAX_MS,
  SEND_MAX_DB,
  SOLO_BUS,
  createConsole,
} from "./console/Console";
export type {
  CardFormat,
  IBinauralOutput,
  IBinauralOutputSpec,
  ICardDestination,
  ICardOutputSpec,
  IChannelState,
  IConsole,
  IConsoleChannel,
  IConsoleOptions,
  IConsoleOutput,
  IConsoleStage,
  IContextOutputSpec,
  IListenOptions,
  IMixMinus,
  IOutputMeter,
  IOutputMeterOptions,
  ISendState,
  ISpatialKit,
  IStreamOutputSpec,
  MixMinusOptions,
  OutputDestination,
  OutputFormat,
  OutputSource,
  OutputSpec,
  SoloRoute,
  StreamFormat,
} from "./console/Console";
export type {
  IInsert,
  IInsertDriver,
  IInsertOptions,
  IInsertPlace,
  IInsertRack,
  IInsertSlot,
  ITunedInsertSlot,
  InsertState,
} from "./console/inserts";
export type { IInsertDelays } from "./console/insertPoint";
export { loadDelivery } from "./engine/loadDelivery";
export type {
  DeliveryState,
  IDelivery,
  IDeliveryDriver,
  IDeliveryFeed,
  IDeliveryHost,
  IDeliveryLink,
  IDeliveryOptions,
} from "./engine/delivery";
export { loadDynamics } from "./console/loadDynamics";
export type {
  ICompressorSettings,
  ILimiterSettings,
  InsertRanges,
} from "./console/dynamics";
export {
  LED_THEME,
  ledSignature,
  ledThreshold,
  ledZone,
  litSegments,
  paintLedMeter,
} from "./ui/LedMeter";
export type {
  ILedTheme,
  LedCanvas,
  LedZone,
  MeterChannels,
} from "./ui/LedMeter";
export { createLevelFeed, createPeakLevelFeed } from "./ui/LevelFeed";
export type {
  ILevelFeed,
  ILevelFeedOptions,
  ILevelFrame,
  LevelListener,
} from "./ui/LevelFeed";
export { createPlayerAudio } from "./console/PlayerAudio";
export type {
  IMeterOptions,
  IPlayerAudio,
  TapPoint,
} from "./console/PlayerAudio";
export {
  SPECTRUM_FLOOR_DB,
  SPECTRUM_TOP_DB,
  createMeterPainter,
  readTheme,
} from "./ui/MeterPainter";
export type {
  IMeterFrame,
  IMeterPainter,
  IMeterPainterOptions,
  IMeterTheme,
} from "./ui/MeterPainter";
export {
  CALM_PROFILE,
  FULL_PROFILE,
  LITE_PROFILE,
  createMeterFeed,
} from "./ui/MeterFeed";
export type {
  IMeterFeed,
  IMeterProfile,
  IMeterStats,
  MeterListener,
} from "./ui/MeterFeed";
export {
  MEDIA_SERVICE,
  MediaService,
  composeMedia,
} from "./nodefony/MediaService";
export type { IMediaServiceOptions } from "./nodefony/MediaService";
