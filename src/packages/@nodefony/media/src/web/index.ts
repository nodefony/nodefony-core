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
export * from "./engine/Ramp";
export * from "./engine/worklets/loadWorklet";
export * from "./engine/AudioSession";
export * from "./engine/AudioGraph";
export * from "./engine/AudioEngine";
export * from "./engine/AudioOutputs";
export * from "./engine/Devices";
export * from "./engine/ProgramSelector";
export * from "./engine/Monitor";
export type * from "./engine/taps/Tap";
export * from "./engine/taps/LevelTap";
export * from "./engine/taps/PeakBank";
export * from "./engine/taps/SpectrumTap";
export * from "./engine/taps/LoudnessTap";
export * from "./engine/taps/VoiceActivityTap";
export * from "./engine/taps/RecorderTap";
export * from "./engine/worklets/loudness.worklet";
export * from "./engine/worklets/voiceActivity.worklet";
export * from "./engine/worklets/levels.worklet";
export * from "./console/presets";
export * from "./console/ChannelStrip";
export * from "./console/afv";
export * from "./console/SoloLogic";
export * from "./console/Console";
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
export * from "./ui/LedMeter";
export * from "./ui/LevelFeed";
export * from "./console/PlayerAudio";
export * from "./ui/MeterPainter";
export * from "./ui/MeterFeed";
export * from "./nodefony/MediaService";
