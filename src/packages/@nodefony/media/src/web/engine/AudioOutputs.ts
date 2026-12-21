/**
 * Sorties physiques — choisir l'APPAREIL où part un bus : haut-parleurs
 * intégrés, casque filaire, casque Bluetooth, carte son USB (ADR #624, D6,
 * « sorties en flux »).
 *
 * Deux chemins, parce que le navigateur en offre deux :
 *
 *  - la RÉGIE (`ctx.destination`, les « haut-parleurs » du graphe) change
 *    d'appareil par `AudioContext.setSinkId()` (Chrome 110+) : aucune
 *    latence ajoutée. Un seul appareil à la fois ;
 *  - une SORTIE EN FLUX, une par bus de plus (un auxiliaire, le solo isolé) :
 *
 *      bus ── MediaStreamAudioDestinationNode ── <audio> ── setSinkId(appareil)
 *
 *    L'élément `<audio>` joue le flux sur l'appareil choisi. Le navigateur
 *    rééchantillonne vers l'horloge de cet appareil ; le chemin ajoute
 *    quelques dizaines de millisecondes, ce qui convient à un casque de
 *    contrôle, pas à deux appareils qu'on entendrait EN MÊME TEMPS.
 *
 * Contraintes du navigateur, constatées :
 *  - contexte SÉCURISÉ exigé (HTTPS ou localhost) : `canChooseOutput()` ;
 *  - Chrome CACHE les appareils — pas seulement leurs noms — tant que
 *    l'accès au micro n'est pas accordé : `enumerateDevices()` ne rend alors
 *    qu'une entrée anonyme, sans identifiant, par sens (constaté, Chrome sur
 *    macOS, 2026-12-04). `revealDevices()` ouvre le micro un instant et le
 *    referme ; la liste dit `hidden` tant que ce n'est pas fait ;
 *  - deux sorties vers le même appareil s'additionnent (le système mixe).
 *
 * Rien n'est lu au chargement du module : le DOM n'est touché qu'à l'appel.
 */
import type { IInlet } from "./AudioGraph";
import { deviceEntry } from "./deviceEntry";

/** L'appareil par défaut du système (valeur `""` de la spécification). */
export const DEFAULT_DEVICE = "";

/** Un appareil de sortie, tel que le navigateur le nomme. */
export interface IOutputDevice {
  /** Identifiant à passer à `setSinkId` (propre à l'origine de la page). */
  readonly id: string;
  /** Nom affiché ; « Entrée n » / « Sortie n » si le navigateur le tait. */
  readonly label: string;
  /**
   * Le même appareil physique (W3C Media Capture §9.3, `groupId`) : le micro
   * d'une webcam, l'entrée et la sortie d'un casque. Absent si le navigateur le tait.
   */
  readonly groupId?: string;
}

/** Le sens d'un appareil audio. */
export type AudioDeviceKind = "audioinput" | "audiooutput";

export interface IDeviceList {
  /** Les appareils réels, sans les pseudo-appareils du navigateur. */
  readonly devices: readonly IOutputDevice[];
  /** Le navigateur cache les appareils : `revealDevices()` d'abord. */
  readonly hidden: boolean;
  /** Le nom de l'appareil par défaut du système, s'il est connu (sinon `""`). */
  readonly defaultLabel: string;
}

/** Ce que ce module lit d'un appareil (`MediaDeviceInfo` y suffit). */
export interface IDeviceInfo {
  readonly deviceId: string;
  readonly kind: string;
  readonly label: string;
  readonly groupId?: string;
}

/** Une piste ouverte le temps de l'accès au micro. */
export interface IProbeTrack {
  stop(): void;
}

/**
 * Ce que ce module lit de `navigator.mediaDevices` — rien de plus, pour
 * qu'un faux s'écrive sans transtypage.
 */
export interface IDeviceDirectory {
  enumerateDevices(): Promise<readonly IDeviceInfo[]>;
  getUserMedia(constraints: {
    audio: true;
  }): Promise<{ getTracks(): readonly IProbeTrack[] }>;
}

/** Ce que ce module demande à un élément `<audio>` (un faux, en test). */
export interface ISinkElement {
  srcObject: MediaProvider | null;
  setSinkId(sinkId: string): Promise<void>;
  play(): Promise<void>;
  pause(): void;
}

/** Ce que ce module demande au contexte pour une sortie en flux. */
export interface IStreamContext {
  createMediaStreamDestination(): MediaStreamAudioDestinationNode;
}

/** Une sortie en flux : un point d'entrée du graphe, joué sur un appareil. */
export interface IDeviceOutput extends IInlet {
  /** Le flux : ce qui part vers l'appareil (enregistrable, envoyable). */
  readonly stream: MediaStream;
  /** L'appareil en service. */
  readonly deviceId: string;
  /** Change d'appareil ; le flux continue. */
  setDevice(deviceId: string): Promise<void>;
  /** Arrête la lecture et défait le nœud. Débrancher le bus avant. */
  dispose(): void;
}

/** Peut-on choisir l'appareil de sortie dans cette page ? */
export function canChooseOutput(): boolean {
  return (
    globalThis.isSecureContext &&
    typeof HTMLMediaElement !== "undefined" &&
    "setSinkId" in HTMLMediaElement.prototype &&
    "mediaDevices" in navigator
  );
}

/** Pseudo-appareils de Chrome, doublons d'un vrai : on donne le nôtre. */
const PSEUDO = new Set([DEFAULT_DEVICE, "default", "communications"]);

/** « Par défaut - OpenRun by Shokz (Bluetooth) » → « OpenRun by Shokz (Bluetooth) ». */
const DEFAULT_PREFIX = /^[^-]*-\s*/;

/** Les appareils audio d'un sens, sans les pseudo-appareils. */
export async function listAudioDevices(
  kind: AudioDeviceKind,
  media: IDeviceDirectory = navigator.mediaDevices,
): Promise<IDeviceList> {
  const all = (await media.enumerateDevices()).filter((d) => d.kind === kind);
  const real = all.filter((d) => !PSEUDO.has(d.deviceId));
  const fallback = kind === "audioinput" ? "Entrée" : "Sortie";
  const byDefault = all.find((d) => d.deviceId === "default")?.label ?? "";
  return {
    devices: real.map((d, i) =>
      deviceEntry(d, d.label === "" ? `${fallback} ${String(i + 1)}` : d.label),
    ),
    hidden: all.some((d) => d.deviceId === DEFAULT_DEVICE),
    defaultLabel: byDefault.replace(DEFAULT_PREFIX, ""),
  };
}

/**
 * Ouvre le micro un instant, puis le referme : c'est ce qui fait montrer au
 * navigateur ses appareils (entrées et sorties) et leurs noms. Le micro ouvert est celui par défaut du système — un casque
 * Bluetooth choisi comme ENTRÉE passerait en mode appel (mono, qualité
 * téléphone) le temps de l'accès.
 *
 * @returns `false` si l'accès est refusé
 */
export async function revealDevices(
  media: IDeviceDirectory = navigator.mediaDevices,
): Promise<boolean> {
  try {
    const probe = await media.getUserMedia({ audio: true });
    for (const t of probe.getTracks()) t.stop();
    return true;
  } catch {
    return false;
  }
}

/**
 * Les contraintes d'une ENTRÉE de console : l'appareil choisi (`exact` : pas
 * de repli silencieux sur un autre micro), et aucun traitement du navigateur.
 * Par défaut, `getUserMedia` applique ceux d'une visio — annulation d'écho,
 * réduction de bruit, gain automatique — qui pompent le niveau et colorent
 * le son ; une tranche de console veut le signal brut, elle a ses propres
 * réglages.
 *
 * Canaux : traitements coupés, Chrome ouvre l'entrée en STÉRÉO (constaté,
 * 2026-12-04 : 2 canaux, contre 1 avec les traitements) — une voix arriverait
 * sur une tranche stéréo. Mono demandé par défaut (`ideal` : un appareil qui
 * ne sait faire que l'autre n'est pas refusé).
 *
 * @param channels - 1 (une voix, défaut) ou 2 (micro stéréo, carte son)
 */
export function inputConstraints(
  deviceId: string,
  channels: 1 | 2 = 1,
): MediaStreamConstraints {
  return {
    audio: {
      ...(deviceId === DEFAULT_DEVICE ? {} : { deviceId: { exact: deviceId } }),
      channelCount: { ideal: channels },
      echoCancellation: false,
      noiseSuppression: false,
      autoGainControl: false,
    },
  };
}

/** Un contexte qui sait changer d'appareil (Chrome 110+). */
interface ISinkContext {
  setSinkId(sinkId: string): Promise<void>;
}
/** `in` rétrécit à `{ setSinkId: unknown }` : aucun `any` ne passe. */
const hasSink = (ctx: object): ctx is ISinkContext =>
  "setSinkId" in ctx && typeof ctx.setSinkId === "function";

/** La régie (`ctx.destination`) sait-elle changer d'appareil ? */
export function canChooseSpeakers(ctx: BaseAudioContext): boolean {
  return hasSink(ctx);
}

/**
 * Envoie la régie (`ctx.destination`) vers un appareil.
 *
 * @returns `false` si ce navigateur ne le permet pas
 */
export async function setSpeakersDevice(
  ctx: BaseAudioContext,
  deviceId: string,
): Promise<boolean> {
  if (!hasSink(ctx)) return false;
  await ctx.setSinkId(deviceId);
  return true;
}

/**
 * Crée une sortie en flux jouée sur `deviceId`. Le bus s'y branche comme sur
 * tout point d'entrée : `graph.connect(bus, sortie)`.
 *
 * @param element - l'élément qui joue le flux (un `<audio>` par défaut)
 */
export async function createDeviceOutput(
  ctx: IStreamContext,
  id: string,
  deviceId: string,
  element: () => ISinkElement = () => new Audio(),
): Promise<IDeviceOutput> {
  const node = ctx.createMediaStreamDestination();
  const player = element();
  player.srcObject = node.stream;
  await player.setSinkId(deviceId);
  await player.play();
  let current = deviceId;
  return {
    id,
    input: node,
    stream: node.stream,
    get deviceId() {
      return current;
    },
    async setDevice(next) {
      if (next === current) return;
      await player.setSinkId(next);
      current = next;
    },
    dispose() {
      player.pause();
      player.srcObject = null;
      node.disconnect();
    },
  };
}
