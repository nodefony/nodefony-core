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
 *  - deux sorties vers le même appareil s'additionnent (le système mixe) ;
 *  - un appareil débranché ne ferme rien : `watchOutputs` le dit.
 *
 * Rien n'est lu au chargement du module : le DOM n'est touché qu'à l'appel.
 */
import type { IInlet } from "./AudioGraph";
import { watchDevices } from "./Devices";
import type { IDeviceEvents, IDeviceLister } from "./Devices";
import { DEFAULT_DEVICE, deviceEntry } from "./deviceEntry";
export { DEFAULT_DEVICE };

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

/**
 * Une liste d'appareils ({@link listAudioDevices}), et si le navigateur en
 * cache.
 */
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
  /** Identifiant, propre au site ; vide tant que l'accès n'est pas accordé. */
  readonly deviceId: string;
  /** `audioinput`, `audiooutput` ou `videoinput` (`MediaDeviceKind`). */
  readonly kind: MediaDeviceKind;
  /** Nom de l'appareil ; vide tant que l'accès n'est pas accordé. */
  readonly label: string;
  /** Commun aux entrées et sorties d'un même appareil physique. */
  readonly groupId?: string;
}

/** Une piste ouverte le temps de l'accès au micro. */
export interface IProbeTrack {
  /** Rend l'appareil. */
  stop(): void;
}

/**
 * Ce que ce module lit de `navigator.mediaDevices` — rien de plus, pour
 * qu'un faux s'écrive sans transtypage.
 */
export interface IDeviceDirectory {
  /** Tous les appareils, entrées et sorties. */
  enumerateDevices(): Promise<readonly IDeviceInfo[]>;
  /** Demande le micro, le temps de lever le secret sur les noms. */
  getUserMedia(constraints: {
    audio: true;
  }): Promise<{ getTracks(): readonly IProbeTrack[] }>;
}

/** Ce que ce module demande à un élément `<audio>` (un faux, en test). */
export interface ISinkElement {
  /** Le flux joué ; `null` : rien. */
  srcObject: MediaProvider | null;
  /** Choisit l'appareil ; `""` : celui du système. */
  setSinkId(sinkId: string): Promise<void>;
  /** Lance la lecture ; rejetée si le navigateur exige un geste. */
  play(): Promise<void>;
  /** Arrête la lecture. */
  pause(): void;
}

/** Ce que ce module demande au contexte pour une sortie en flux. */
export interface IStreamContext {
  /** Le nœud dont le flux nourrit l'élément. */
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

// ───────────────────────── La surveillance (ADR D25, décision 4) ─────────────────────────

/** L'identifiant, dans la surveillance, de la sortie du contexte (la régie). */
export const CONTEXT_OUTPUT = "context";

/**
 * Pourquoi une sortie ne sonne plus (ou plus entière) :
 *  - `device` : son appareil n'est plus dans la liste du navigateur. Un
 *    `<audio>` continue alors de jouer dans le vide, sans événement (W3C Audio
 *    Output Devices API §2.1.1) ;
 *  - `error` : le contexte a perdu la carte (`error`, Web Audio §1.2.2 et
 *    §2.8) et s'est arrêté ;
 *  - `interrupted` : le système a pris la sortie (Web Audio §1.1) ;
 *  - `stopped` : le contexte est arrêté alors qu'il devrait tourner ;
 *  - `channels` : la carte a moins de canaux (`maxChannelCount`, Web Audio
 *    §1.10.1) que la console n'en envoie.
 */
export type OutputFaultReason =
  "device" | "error" | "interrupted" | "stopped" | "channels";

/** Une sortie en défaut. */
export interface IOutputFault {
  /** L'identifiant de la sortie, ou {@link CONTEXT_OUTPUT}. */
  readonly id: string;
  /** L'appareil qu'elle vise ({@link DEFAULT_DEVICE} : celui du système). */
  readonly deviceId: string;
  /** Ce qui ne va pas. */
  readonly reason: OutputFaultReason;
}

/** Ce que la surveillance lit du contexte (un `AudioContext` y suffit). */
export interface IWatchedContext {
  /** L'état du contexte, tel que le navigateur le dit. */
  readonly state: AudioContextState;
  /** Les canaux demandés à l'appareil, et ceux qu'il sait rendre. */
  readonly destination: {
    readonly channelCount: number;
    readonly maxChannelCount: number;
  };
  /**
   * Relance le contexte après une coupure ; absent : la surveillance ne fait
   * que dire.
   */
  resume?(): Promise<void>;
  /** Écoute `statechange`. */
  addEventListener(type: string, listener: () => void): void;
  /** Cesse d'écouter. */
  removeEventListener(type: string, listener: () => void): void;
}

/** Réglages de {@link watchOutputs}. */
export interface IOutputWatchOptions {
  /** Les sorties en flux en service (`IDeviceOutput`), relues à chaque contrôle. */
  readonly outputs?:
    | (() => Iterable<{
        readonly id: string;
        readonly deviceId: string;
      }>)
    | undefined;
  /**
   * Le contexte DOIT-il tourner ? Une veille demandée n'est pas une panne :
   * passer `() => session.wanted`. Défaut : oui.
   */
  readonly wanted?: (() => boolean) | undefined;
  /** Les défauts ont changé ; liste vide : tout est revenu. */
  readonly onChange?: ((faults: readonly IOutputFault[]) => void) | undefined;
  /** Un écart plus court est ignoré (ms). Défaut : {@link OUTPUT_HOLD_MS}. */
  readonly holdMs?: number | undefined;
  /** Défaut : `navigator.mediaDevices` ; `null` : le contexte seul est surveillé. */
  readonly media?: (IDeviceLister & IDeviceEvents) | null | undefined;
}

/** La surveillance des sorties, rendue par {@link watchOutputs}. */
export interface IOutputWatch {
  /** L'état lisible : les sorties en défaut, vide quand tout va. */
  readonly faults: readonly IOutputFault[];
  /** Relit tout : à appeler après avoir branché ou changé une sortie. */
  check(): Promise<void>;
  /** Rend les écouteurs et le minuteur. */
  stop(): void;
}

/**
 * L'anti-rebond : changer d'appareil suspend le contexte puis le relance
 * (Web Audio §1.2.3, `setSinkId`), et ce n'est pas une panne. La durée est un
 * choix de la lib, pas une valeur de norme.
 */
export const OUTPUT_HOLD_MS = 500;

const sinkOf = (ctx: object): string =>
  "sinkId" in ctx && typeof ctx.sinkId === "string"
    ? ctx.sinkId
    : DEFAULT_DEVICE;

/**
 * Surveille la sortie du contexte et les sorties en flux : l'appareil disparu
 * (`devicechange`, W3C Media Capture and Streams §9.2, puis
 * `enumerateDevices()` : le chemin que donne Audio Output Devices API
 * §2.1.1), le contexte arrêté (`statechange`, `error`) ou passé sur une autre
 * carte (`sinkchange`, Web Audio §1.2.2). Aucun sondage : rien ne tourne
 * entre deux événements.
 *
 * AUCUNE sortie de secours (ADR D25) : le son ne part jamais ailleurs de
 * lui-même. Au retour du MÊME appareil, un `<audio>` y rejoue seul (§2.1.2) ;
 * pour le contexte, aucune norme ne le prévoit, la surveillance le relance.
 * Sur l'appareil par défaut, elle ne relance rien : le système a pu en
 * désigner un autre.
 */
export function watchOutputs(
  ctx: IWatchedContext,
  options: IOutputWatchOptions = {},
): IOutputWatch {
  const { outputs, wanted = () => true, onChange } = options;
  const media =
    options.media === undefined
      ? "mediaDevices" in navigator
        ? navigator.mediaDevices
        : null
      : options.media;
  /** Les sorties du système ; `null` : le navigateur les cache, on ne juge pas. */
  let known: ReadonlySet<string> | null = null;
  let faults: readonly IOutputFault[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let failed = false;
  let away = false;
  let turn = 0;
  let stopped = false;

  const lost = (id: string): boolean =>
    id !== DEFAULT_DEVICE && known !== null && !known.has(id);
  const contextFault = (): OutputFaultReason | null => {
    if (lost(sinkOf(ctx))) return "device";
    if (wanted() && ctx.state !== "running") {
      if (failed) return "error";
      return ctx.state === "interrupted" ? "interrupted" : "stopped";
    }
    const d = ctx.destination;
    return d.channelCount > d.maxChannelCount ? "channels" : null;
  };
  const judge = (): IOutputFault[] => {
    const out: IOutputFault[] = [];
    const reason = contextFault();
    if (reason !== null)
      out.push({ id: CONTEXT_OUTPUT, deviceId: sinkOf(ctx), reason });
    for (const { id, deviceId } of outputs?.() ?? [])
      if (lost(deviceId)) out.push({ id, deviceId, reason: "device" });
    return out;
  };
  const differs = (now: readonly IOutputFault[]): boolean =>
    JSON.stringify(now) !== JSON.stringify(faults);
  const look = (): void => {
    if (stopped || timer !== undefined || !differs(judge())) return;
    timer = setTimeout(() => {
      timer = undefined;
      const now = judge();
      if (!differs(now)) return;
      faults = now;
      onChange?.(now);
    }, options.holdMs ?? OUTPUT_HOLD_MS);
  };
  const check = async (): Promise<void> => {
    const mine = ++turn;
    const all = await media?.enumerateDevices().catch(() => null);
    if (stopped || mine !== turn) return;
    if (all) {
      const ids = new Set<string>();
      for (const d of all) if (d.kind === "audiooutput") ids.add(d.deviceId);
      known = ids.has(DEFAULT_DEVICE) ? null : ids;
    }
    if (lost(sinkOf(ctx))) away = true;
    else if (away) {
      away = false;
      if (wanted() && ctx.state === "suspended")
        ctx.resume?.().catch(() => undefined);
    }
    look();
  };
  const onState = (): void => {
    if (ctx.state === "running") failed = false;
    look();
  };
  const onError = (): void => {
    failed = true;
    void check();
  };
  const onSink = (): void => {
    void check();
  };
  ctx.addEventListener("statechange", onState);
  ctx.addEventListener("error", onError);
  ctx.addEventListener("sinkchange", onSink);
  const unwatch = media === null ? null : watchDevices(onSink, media);
  void check();

  return {
    get faults() {
      return faults;
    },
    check,
    stop() {
      stopped = true;
      clearTimeout(timer);
      ctx.removeEventListener("statechange", onState);
      ctx.removeEventListener("error", onError);
      ctx.removeEventListener("sinkchange", onSink);
      unwatch?.();
    },
  };
}
