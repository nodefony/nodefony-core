/**
 * `media/web/container` — un fichier comme source de la console (ADR
 * `0034-media-contrat.md`, D15, « Symbiose console ↔ conteneur ») : chaque piste
 * audio d'un MP4 devient un `AudioNode`, toutes lues à l'échantillon près sur
 * un compteur commun, décodées par WebCodecs, avec lecture, pause et saut
 * exact. Entrée séparée, sur `media/format/mp4/demux` : seule une page qui
 * joue un fichier dans la console la paie. Aucun effet à l'import, aucun
 * accès au DOM avant l'appel.
 */
export {
  ContainerSourceError,
  PREROLL_S,
  SKEW_S,
  blobByteSource,
  decodedOrder,
  openContainerSource,
} from "./source";
export type {
  ContainerSourceReason,
  ContainerSourceState,
  IContainerSource,
  IContainerSourceEvents,
  IContainerSourceOptions,
  IContainerTrack,
} from "./source";
// L'onde des pistes (têtes de tranche) est une entrée à part,
// `media/web/container/waveform` : une page qui ne la demande pas ne la paie pas.
// L'image d'un fichier (`video: true`) : chargée à la demande par la source.
export type {
  IContainerVideo,
  IVideoDecoderConfig,
  IVideoDecoderLike,
} from "./video";
// Le son d'un direct MSE (`openLiveAudio`) est une entrée à part,
// `media/web/container/live` : une page qui joue un fichier ne la paie pas.
export {
  CONTAINER_PROCESSOR,
  HALF_TAPS,
  containerWorkletMain,
  containerWorkletSource,
  halfTaps,
} from "./container.worklet";
export type {
  IContainerScope,
  IContainerTrackOptions,
} from "./container.worklet";
