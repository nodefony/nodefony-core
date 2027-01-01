/**
 * Les appareils de la personne comme sources (ADR `0034-media-contrat.md`, D26) :
 * micro, caméra (W3C Media Capture and Streams), partage d'écran (W3C Screen
 * Capture). Ici leurs types et leurs pilotes ; le code (`captureLive.ts`) se
 * charge à la demande.
 *
 * Un appareil débranché met la source en `lost` (`gone`) ; rebranché, elle se
 * reprend seule. Le nœud du son ne change pas quand on change d'appareil.
 */
import type { SourceKind } from "../../model/types";
import { DEFAULT_DEVICE, exclusiveCapture } from "../engine/deviceEntry";
import { watchDevices } from "../engine/Devices";
import { captures } from "./captureCount";
import { lazyDriver } from "./lazyDriver";
import type {
  IConsoleSource,
  ISourceDriver,
  ISourceImage,
  ITunable,
  SourceRefusal,
  SourceTracks,
} from "./types";

/** Les réglages d'un micro, nommés comme la norme (Media Capture, `MediaTrackConstraints`). */
export interface IMicSettings {
  /** L'identifiant de l'appareil ; vide : celui du système. */
  readonly device: string;
  /** Les traitements du navigateur : tous coupés par défaut, la tranche a les siens. */
  readonly echoCancellation: boolean;
  /** Réduction de bruit du navigateur. */
  readonly noiseSuppression: boolean;
  /** Gain automatique du navigateur. */
  readonly autoGainControl: boolean;
}
/** Ce qu'on demande pour ouvrir un micro (`sources.types.mic.open`). */
export interface IMicAsk {
  /** Absent : le nom de l'appareil. */
  readonly label?: string | undefined;
  /** `voice` par défaut ; `music` pour un instrument. */
  readonly kind?: SourceKind | undefined;
  /** `mono` par défaut : un micro stéréo y est sommé ½(G + D). */
  readonly layout?: "mono" | "stereo" | undefined;
  /** Ce qui manque : l'appareil du système, aucun traitement. */
  readonly settings?: Partial<IMicSettings> | undefined;
}
/**
 * Un micro ouvert, dont l'appareil et les traitements se changent à chaud
 * (`tune`).
 */
export interface IMicSource extends IConsoleSource, ITunable<IMicSettings> {
  /** Une seule piste. */
  readonly sound: SourceTracks;
  /** Un micro n'a pas d'image. */
  readonly image: null;
  /** Un direct ne se déplace pas. */
  readonly transport: null;
  /** La piste ouverte : `inputQuality` en dit la fréquence et les canaux. */
  readonly track: MediaStreamTrack;
}

/** Le son d'une caméra : le micro du même appareil (sinon celui du système), un autre, ou aucun. */
export type CameraSound = "own" | "none" | { readonly device: string };
/** Les réglages d'une caméra. */
export interface ICameraSettings {
  /** L'identifiant de l'appareil ; vide : celui du système. */
  readonly device: string;
  /** Son micro. */
  readonly sound: CameraSound;
  /** En pixels, au plus ; l'offre la plus proche si l'appareil n'a rien dessous. */
  readonly width: number;
  /** Au plus, comme `width`, en pixels. */
  readonly height: number;
  /** Images par seconde, au plus. */
  readonly frameRate: number;
}
/** Ce qu'on demande pour ouvrir une caméra. */
export interface ICameraAsk {
  /** Absent : le nom de l'appareil. */
  readonly label?: string | undefined;
  /** `voice` par défaut. */
  readonly kind?: SourceKind | undefined;
  /** Ce qui manque : caméra du système, son micro, 1280 × 720 à 25 images/s. */
  readonly settings?: Partial<ICameraSettings> | undefined;
}
/**
 * Une caméra ouverte, avec ou sans son micro ; appareil, taille et son se
 * changent à chaud (`tune`).
 */
export interface ICameraSource
  extends IConsoleSource, ITunable<ICameraSettings> {
  /** Toujours là : c'est le micro qui peut manquer. */
  readonly image: ISourceImage;
  /** Un direct ne se déplace pas. */
  readonly transport: null;
  /**
   * Pourquoi le micro voulu manque (`missing` : il reviendra seul une fois
   * rebranché) ; l'image, elle, est là. Toujours `null` tant que `sound` ne
   * l'est pas. Annoncé par le fait `sound`.
   */
  readonly soundRefusal: SourceRefusal | null;
  /**
   * La piste du micro ouvert ; `null` : aucun. Change au fait `sound`. Elle
   * est à la source : ne pas l'arrêter, la cloner pour l'écouter ailleurs.
   */
  readonly micTrack: MediaStreamTrack | null;
}

/**
 * Ce qu'on demande pour partager un écran, une fenêtre ou un onglet ; la
 * personne choisit lequel.
 */
export interface IShareAsk {
  /** Absent : le nom que donne le navigateur. */
  readonly label?: string | undefined;
  /** `music` par défaut. */
  readonly kind?: SourceKind | undefined;
  /** Demander aussi le son, là où le navigateur sait le prendre ; vrai par défaut. */
  readonly sound?: boolean | undefined;
}
/** Un partage arrêté par la personne ou le navigateur est FERMÉ : lui seul peut en rouvrir un. */
export interface IShareSource extends IConsoleSource {
  /** L'image partagée. */
  readonly image: ISourceImage;
  /** Un direct ne se déplace pas. */
  readonly transport: null;
  /** Ce qui est partagé (Screen Capture, `DisplayCaptureSurfaceType`) ; `null` : le navigateur ne le dit pas. */
  readonly surface: "monitor" | "window" | "browser" | null;
}

/** Une seule capture par type là où le navigateur n'en tient qu'une (WebKit). */
const roomFor = (what: keyof typeof captures) => (): number | null =>
  exclusiveCapture() ? (captures[what] === 0 ? 1 : 0) : null;

/** Un appareil branché ou débranché change la liste ; sans `mediaDevices` (page non sûre), elle est vide et le reste. */
const onDevices = (run: () => void): (() => void) =>
  "mediaDevices" in navigator ? watchDevices(run) : () => undefined;

/** Les listes d'appareils ne se chargent qu'avec le code du type. */
const code = () => import("./captureLive");

/** Les noms des appareils sont cachés tant que rien n'est accordé : reste alors celui du système. */
export const micDriver = (
  label = "Micro",
): ISourceDriver<IMicAsk, IMicSource> =>
  lazyDriver({
    label,
    keyOf: (ask) => ask.settings?.device ?? DEFAULT_DEVICE,
    room: roomFor("mic"),
    offers: async () => (await code()).micOffers(),
    onOffers: onDevices,
    load: async () => (await code()).openMic,
  });

/** Le pilote des caméras, à donner à `createSources`. Ouvrir dans un geste. */
export const cameraDriver = (
  label = "Caméra",
): ISourceDriver<ICameraAsk, ICameraSource> =>
  lazyDriver({
    label,
    keyOf: (ask) => ask.settings?.device ?? DEFAULT_DEVICE,
    room: roomFor("camera"),
    offers: async () => (await code()).cameraOffers(),
    onOffers: onDevices,
    load: async () => (await code()).openCameraSource,
  });

/** Le navigateur montre lui-même le choix : rien à proposer d'avance. */
export const shareDriver = (
  label = "Partage d'écran",
): ISourceDriver<IShareAsk, IShareSource> =>
  lazyDriver({
    label,
    load: async () => (await code()).openShare,
  });
