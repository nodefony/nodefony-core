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
  /**
   * Démarre ; `onData` à chaque morceau (toutes les `timesliceMs` ms), `onStop`
   * une fois, à la fin, demandée ou non.
   */
  start(
    timesliceMs: number,
    onData: (chunk: Blob) => void,
    onStop: () => void,
  ): void;
  /** Demande la fin ; `onStop` la confirme. */
  stop(): void;
  /** Libère le nœud d'entrée. */
  close(): void;
}

/** Réglages d'une prise. */
export interface IRecorderOptions {
  /** Format demandé ; défaut : le premier que le navigateur sait produire ({@link recordingType}). */
  readonly mimeType?: string | undefined;
  /** Canaux enregistrés. Défaut 2. */
  readonly channels?: 1 | 2 | undefined;
  /** Fabrique l'enregistreur ; défaut : `MediaRecorder` sur un `MediaStreamAudioDestinationNode`. */
  readonly open?:
    | ((
        ctx: BaseAudioContext,
        channels: number,
        mimeType: string,
      ) => IRecordingDevice)
    | undefined;
}

/**
 * Une prise de son par `MediaRecorder`, posée sur un nœud. Pour un MP4 avec
 * l'image, ou un format garanti, `createMp4Capture`.
 */
export interface IRecorderTap extends ITap {
  /** Une prise est en cours. */
  readonly recording: boolean;
  /** Le format réellement produit. */
  readonly mimeType: string;
  /**
   * Démarre une prise. `timesliceMs` : un morceau toutes les n ms (défaut
   * 1 000) — un arrêt brutal de la page ne perd pas tout. Sans effet si une
   * prise est en cours.
   *
   * @throws ce que lève l'enregistreur s'il refuse de démarrer (format non
   *   pris en charge, flux terminé) ; rien n'est alors « en cours »
   */
  start(timesliceMs?: number): void;
  /**
   * Arrête et rend la prise — y compris celle que l'enregistreur a finie de
   * lui-même (flux terminé). Vide si rien n'a été démarré, ou si la prise a
   * déjà été rendue.
   */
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
  /**
   * Les prises dont le « stop » n'est pas encore passé, dans l'ordre. Les
   * événements d'un `MediaRecorder` sortent dans l'ordre des prises (derniers
   * morceaux, « stop », puis ceux de la prise suivante) : chacun revient à la
   * plus ancienne. Deux écouteurs posés une fois — en poser à chaque `start()`
   * livrerait chaque morceau autant de fois qu'il y a eu de prises.
   */
  const takes: { onData: (chunk: Blob) => void; onStop: () => void }[] = [];
  recorder.addEventListener("dataavailable", (e) => {
    if (e.data.size > 0) takes.at(0)?.onData(e.data);
  });
  recorder.addEventListener("stop", () => {
    takes.shift()?.onStop();
  });
  return {
    input: node,
    get mimeType() {
      return recorder.mimeType;
    },
    start(timesliceMs, onData, onStop) {
      const take = { onData, onStop };
      takes.push(take);
      try {
        recorder.start(timesliceMs);
      } catch (error) {
        // Refusé : cette prise n'aura ni morceau ni « stop ».
        takes.splice(takes.indexOf(take), 1);
        throw error;
      }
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
  let recording = false;
  /** La prise en cours ou finie, tant que `stop()` ne l'a pas rendue. */
  let pending: Promise<Blob> | null = null;
  let removed = false;
  const tap: IRecorderTap = {
    get recording() {
      return recording;
    },
    get mimeType() {
      return device.mimeType;
    },
    start(timesliceMs = 1000) {
      if (recording) return;
      // Chaque prise a SES morceaux et SA promesse : une prise relancée avant
      // que l'arrêt de la précédente soit livré ne lui prend ni les uns ni
      // l'autre (la précédente n'aboutirait jamais).
      const chunks: Blob[] = [];
      let finish = (): void => undefined;
      const take = new Promise<Blob>((resolve) => {
        finish = () => resolve(new Blob(chunks, { type: device.mimeType }));
      });
      // Si l'appareil refuse, il lève ici : rien n'est encore « en cours ».
      device.start(
        timesliceMs,
        (chunk) => chunks.push(chunk),
        () => {
          // Arrêt venu de l'enregistreur lui-même (flux terminé).
          if (pending === take) recording = false;
          finish();
        },
      );
      recording = true;
      pending = take;
    },
    stop() {
      const take = pending;
      if (take === null)
        return Promise.resolve(new Blob([], { type: device.mimeType }));
      pending = null;
      if (recording) {
        recording = false;
        device.stop();
      }
      return take;
    },
    remove() {
      if (removed) return;
      removed = true;
      if (recording) void tap.stop();
      // Le point mesuré a pu quitter le graphe avant son enregistreur (source
      // retirée, tous ses câbles avec) : `disconnect(cible)` lèverait alors,
      // et l'appareil ne serait jamais fermé.
      try {
        from.disconnect(device.input);
      } catch {
        // Déjà débranché : rien à défaire.
      }
      device.close();
    },
  };
  return tap;
}
