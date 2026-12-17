/**
 * Les ENTRÉES — micros et caméras — et ce que chaque navigateur en fait
 * (ADR média D16 : la régie d'une webcam, changer de micro en direct).
 *
 * Ce que la lib prend en charge, pour qu'aucune application ne le
 * redécouvre :
 *  - les listes : `listAudioDevices("audioinput")` (`AudioOutputs.ts`) et
 *    `listVideoDevices()` — sans pseudo-appareil, avec un nom de repli, et
 *    `hidden` tant que le navigateur cache ses appareils (Chrome : aucun
 *    identifiant avant l'accord ; W3C Media Capture and Streams §9.2.2,
 *    « Device information exposure ») ;
 *  - les branchements en direct : `watchDevices` (`devicechange`, même
 *    spécification §9.5, DeviceChangeEvent) ;
 *  - la CAPTURE EXCLUSIVE de WebKit : `exclusiveCapture()`. Sous Safari, ouvrir
 *    un 2ᵉ micro TERMINE ou COUPE le premier (WebKit bugs 179964, 235713 ;
 *    sur iPhone, 180748) : tester un micro pendant qu'un autre est à
 *    l'antenne le couperait. Repéré par `navigator.vendor`, dont la norme
 *    HTML fixe la valeur (`"Apple Computer, Inc."` pour WebKit, HTML Living
 *    Standard §8.10.1.1, Client identification) — aucune analyse du User-Agent ;
 *  - ce qu'un micro donne VRAIMENT : `inputQuality(piste)` — fréquence et
 *    canaux lus sur la piste (`getSettings()`, MediaTrackSettings,
 *    Media Capture §4.3.8), et le mode téléphone d'un
 *    casque Bluetooth (micro à 16 kHz ou moins : le profil mains libres, qui
 *    dégrade aussi l'écoute du casque) ;
 *  - une caméra à la taille et à la cadence voulues, jamais au-delà :
 *    `openCamera` (bornes `max`, puis l'offre la plus proche si l'appareil
 *    n'a rien dessous — `OverconstrainedError`).
 *
 * Rien n'est lu au chargement du module : le DOM n'est touché qu'à l'appel.
 */
import { DEFAULT_DEVICE } from "./AudioOutputs";
import { deviceEntry } from "./deviceEntry";
import type { IDeviceInfo, IDeviceList, IOutputDevice } from "./AudioOutputs";

/** La valeur de `navigator.vendor` sous WebKit (HTML Living Standard). */
const WEBKIT_VENDOR = "Apple Computer, Inc.";

/** Ce que `listVideoDevices` lit de `navigator.mediaDevices`. */
export interface IDeviceLister {
  enumerateDevices(): Promise<readonly IDeviceInfo[]>;
}

/** Les caméras, sans les cacher ni les inventer (même forme que `listAudioDevices`). */
export async function listVideoDevices(
  media: IDeviceLister = navigator.mediaDevices,
): Promise<IDeviceList> {
  const all = (await media.enumerateDevices()).filter(
    (d) => d.kind === "videoinput",
  );
  // Caméras cachées (pas encore d'accord) : une entrée sans identifiant.
  const real = all.filter((d) => d.deviceId !== DEFAULT_DEVICE);
  return {
    devices: real.map((d, i) =>
      deviceEntry(d, d.label === "" ? `Caméra ${String(i + 1)}` : d.label),
    ),
    hidden: all.length > real.length,
    defaultLabel: "",
  };
}

/**
 * L'appareil RÉEL derrière une piste ouverte : son identifiant s'il est dans
 * la liste, sinon celui du même `groupId` (W3C Media Capture §9.3). Chrome,
 * à qui l'on demande l'appareil par défaut, ouvre le pseudo-appareil
 * `"default"` — que les listes de la lib ne montrent pas. `null` : introuvable.
 */
export function deviceOf(
  track: { getSettings(): MediaTrackSettings },
  devices: readonly IOutputDevice[],
): string | null {
  const s = track.getSettings();
  if (s.deviceId !== undefined && devices.some((d) => d.id === s.deviceId))
    return s.deviceId;
  if (s.groupId === undefined || s.groupId === "") return null;
  return devices.find((d) => d.groupId === s.groupId)?.id ?? null;
}

/** Ce que `watchDevices` écoute (`navigator.mediaDevices` l'est). */
export interface IDeviceEvents {
  addEventListener(type: "devicechange", listener: () => void): void;
  removeEventListener(type: "devicechange", listener: () => void): void;
}

/**
 * Appelle `onChange` à chaque appareil branché ou débranché (un casque, une
 * webcam USB). Rend de quoi cesser d'écouter.
 */
export function watchDevices(
  onChange: () => void,
  media: IDeviceEvents = navigator.mediaDevices,
): () => void {
  const listener = (): void => {
    onChange();
  };
  media.addEventListener("devicechange", listener);
  return () => {
    media.removeEventListener("devicechange", listener);
  };
}

/**
 * Le navigateur ne tient-il qu'UNE capture par type à la fois (WebKit) ? Vrai :
 * n'ouvrir aucun 2ᵉ micro (ni 2ᵉ caméra) pendant que le premier sert — un
 * essai couperait celui qui est à l'antenne.
 */
export function exclusiveCapture(
  nav: { readonly vendor: string } = navigator,
): boolean {
  return nav.vendor === WEBKIT_VENDOR;
}

/** Ce qu'un micro donne vraiment, lu sur sa piste. */
export interface IInputQuality {
  /** Fréquence d'échantillonnage (Hz), `null` si le navigateur la tait. */
  readonly sampleRate: number | null;
  /** Canaux, `null` si le navigateur les tait. */
  readonly channels: number | null;
  /**
   * Qualité téléphone (16 kHz ou moins) : le profil mains libres d'un casque
   * Bluetooth — le micro est bridé, et l'écoute du même casque aussi.
   */
  readonly telephone: boolean;
  /**
   * Le nom dit « Bluetooth » (Chrome l'écrit entre parenthèses) : un INDICE,
   * pas une norme — un autre navigateur peut le taire.
   */
  readonly bluetooth: boolean;
}

/** Au-dessus, ce n'est plus le profil téléphone (8 ou 16 kHz). */
const TELEPHONE_HZ = 16_000;

export function inputQuality(track: {
  readonly label: string;
  getSettings(): MediaTrackSettings;
}): IInputQuality {
  const s = track.getSettings();
  const sampleRate = s.sampleRate ?? null;
  return {
    sampleRate,
    channels: s.channelCount ?? null,
    telephone: sampleRate !== null && sampleRate <= TELEPHONE_HZ,
    bluetooth: /bluetooth/i.test(track.label),
  };
}

/** La taille et la cadence d'une caméra. */
export interface ICameraSize {
  /** Défaut 1280. */
  readonly width?: number;
  /** Défaut 720. */
  readonly height?: number;
  /** Défaut 25 (la cadence de l'antenne). */
  readonly frameRate?: number;
}

/**
 * Les contraintes d'une caméra : l'appareil (`exact`), la taille et la
 * cadence voulues — en BORNES (`max`) si `strict`, en souhait sinon. Chaque
 * pixel de trop se paie au GPU et au fil de la page.
 */
export function cameraConstraints(
  deviceId: string,
  size: ICameraSize = {},
  strict = true,
): MediaStreamConstraints {
  const width = size.width ?? 1280;
  const height = size.height ?? 720;
  const frameRate = size.frameRate ?? 25;
  const bound = (n: number): ConstrainULong =>
    strict ? { ideal: n, max: n } : { ideal: n };
  return {
    video: {
      ...(deviceId === DEFAULT_DEVICE ? {} : { deviceId: { exact: deviceId } }),
      width: bound(width),
      height: bound(height),
      frameRate: strict
        ? { ideal: frameRate, max: frameRate }
        : { ideal: frameRate },
    },
  };
}

/** Ce que `openCamera` demande à `navigator.mediaDevices`. */
export interface ICameraOpener {
  getUserMedia(constraints: MediaStreamConstraints): Promise<MediaStream>;
}

/**
 * Ouvre une caméra à la taille voulue au plus ; un appareil qui n'offre rien
 * sous ces bornes (`OverconstrainedError`) est ouvert au plus proche. Les
 * autres refus (permission, appareil occupé) sont levés tels quels.
 */
export async function openCamera(
  deviceId: string,
  size: ICameraSize = {},
  media: ICameraOpener = navigator.mediaDevices,
): Promise<MediaStream> {
  try {
    return await media.getUserMedia(cameraConstraints(deviceId, size, true));
  } catch (e) {
    if (!(e instanceof DOMException && e.name === "OverconstrainedError"))
      throw e;
    return media.getUserMedia(cameraConstraints(deviceId, size, false));
  }
}
