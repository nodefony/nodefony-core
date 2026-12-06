/**
 * Enregistrer un bus — un point de mesure au sens de l'ADR média D7 : une
 * DÉRIVATION vers un `MediaStreamAudioDestinationNode`, dont le flux est
 * confié à `MediaRecorder`. Le retirer ne change pas le signal (écart nul).
 *
 * C'est la même construction que les sorties en flux de la console
 * (nodefony-core#1095), sans le bus : on enregistre ce qui passe, tel quel.
 *
 * `MediaRecorder` n'existe pas sous Node : l'appareil d'enregistrement est
 * injectable (`open`), pour qu'un test prouve la dérivation ; l'enregistrement
 * réel se prouve dans un navigateur (#631).
 */
import type { ITap } from "./Tap";

/** Ce que le point de mesure demande à un enregistreur : `MediaRecorder`, ou un faux. */
export interface IRecordingDevice {
  /** Où brancher le signal à enregistrer. */
  readonly input: AudioNode;
  /** Le format réellement produit (`audio/webm;codecs=opus`…). */
  readonly mimeType: string;
  start(
    timesliceMs: number,
    onData: (chunk: Blob) => void,
    onStop: () => void,
  ): void;
  stop(): void;
  /** Libère le nœud d'entrée. */
  close(): void;
}

export interface IRecorderOptions {
  /** Format demandé ; défaut : le premier que le navigateur sait produire ({@link recordingType}). */
  readonly mimeType?: string;
  /** Canaux enregistrés. Défaut 2. */
  readonly channels?: 1 | 2;
  /** Fabrique l'enregistreur ; défaut : `MediaRecorder` sur un `MediaStreamAudioDestinationNode`. */
  readonly open?: (
    ctx: BaseAudioContext,
    channels: number,
    mimeType: string,
  ) => IRecordingDevice;
}

export interface IRecorderTap extends ITap {
  readonly recording: boolean;
  readonly mimeType: string;
  /**
   * Démarre. `timesliceMs` : un morceau toutes les n ms (défaut 1 000) — un
   * arrêt brutal de la page ne perd pas tout.
   */
  start(timesliceMs?: number): void;
  /** Arrête et rend l'enregistrement (vide si rien n'a été démarré). */
  stop(): Promise<Blob>;
}

/**
 * Les formats essayés, dans l'ordre :
 *  1. Opus en MP4 (Chrome ≥ 126) : la prise se relit partout — l'iPhone
 *     (WebKit) lit le WebM de `MediaRecorder` en saccades et en clics, même
 *     réindexé, mais le MP4 fragmenté que Chrome écrit sans défaut (constaté,
 *     iOS 27, 2026-12-06). Même codec : rien n'est réencodé ;
 *  2. MP4 au codec du navigateur (Safari : AAC) ;
 *  3. Opus en WebM, en secours (Firefox).
 */
const TYPES = [
  { mimeType: "audio/mp4;codecs=opus", ext: "m4a" },
  { mimeType: "audio/mp4", ext: "m4a" },
  { mimeType: "audio/webm;codecs=opus", ext: "webm" },
] as const;

/** Le premier format que ce navigateur sait enregistrer, ou `null` (pas de `MediaRecorder`). */
export function recordingType(): { mimeType: string; ext: string } | null {
  if (typeof MediaRecorder === "undefined") return null;
  for (const t of TYPES)
    if (MediaRecorder.isTypeSupported(t.mimeType)) return t;
  return null;
}

/** L'enregistreur du navigateur. */
function openMediaRecorder(
  ctx: BaseAudioContext,
  channels: number,
  mimeType: string,
): IRecordingDevice {
  if (!(typeof AudioContext !== "undefined" && ctx instanceof AudioContext))
    throw new Error(
      "enregistrer exige un AudioContext (pas de flux hors ligne)",
    );
  const node = ctx.createMediaStreamDestination();
  node.channelCount = channels;
  node.channelCountMode = "explicit";
  node.channelInterpretation = "speakers";
  const recorder = new MediaRecorder(
    node.stream,
    mimeType === "" ? {} : { mimeType },
  );
  return {
    input: node,
    get mimeType() {
      return recorder.mimeType;
    },
    start(timesliceMs, onData, onStop) {
      recorder.addEventListener("dataavailable", (e) => {
        if (e.data.size > 0) onData(e.data);
      });
      recorder.addEventListener("stop", onStop, { once: true });
      recorder.start(timesliceMs);
    },
    stop() {
      if (recorder.state !== "inactive") recorder.stop();
    },
    close() {
      node.disconnect();
    },
  };
}

/** Enregistre `from` par dérivation. Rien ne démarre avant `start()`. */
export function createRecorderTap(
  ctx: BaseAudioContext,
  from: AudioNode,
  options: IRecorderOptions = {},
): IRecorderTap {
  const channels = options.channels ?? 2;
  const mimeType = options.mimeType ?? recordingType()?.mimeType ?? "";
  const device = (options.open ?? openMediaRecorder)(ctx, channels, mimeType);
  from.connect(device.input);
  const chunks: Blob[] = [];
  let recording = false;
  let stopped: Promise<Blob> | null = null;
  let finish: (() => void) | null = null;
  const tap: IRecorderTap = {
    get recording() {
      return recording;
    },
    get mimeType() {
      return device.mimeType;
    },
    start(timesliceMs = 1000) {
      if (recording) return;
      chunks.length = 0;
      recording = true;
      stopped = new Promise<Blob>((resolve) => {
        finish = () => resolve(new Blob(chunks, { type: device.mimeType }));
      });
      device.start(
        timesliceMs,
        (chunk) => chunks.push(chunk),
        () => finish?.(),
      );
    },
    stop() {
      if (!recording || stopped === null)
        return Promise.resolve(new Blob([], { type: device.mimeType }));
      recording = false;
      device.stop();
      return stopped;
    },
    remove() {
      if (recording) void tap.stop();
      from.disconnect(device.input);
      device.close();
    },
  };
  return tap;
}
