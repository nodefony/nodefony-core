/**
 * Le code des appareils (`capture.ts`), chargé à la demande.
 *
 * Chaque appel au navigateur part DANS l'appel d'`open` (le geste) ; ce qui
 * arrive après une annulation est arrêté (`settleOnAbort`).
 */
import { listAudioDevices } from "../engine/AudioOutputs";
import type { IDeviceList } from "../engine/AudioOutputs";
import { DEFAULT_DEVICE, exclusiveCapture } from "../engine/deviceEntry";
import { listVideoDevices, openCamera, watchDevices } from "../engine/Devices";
import { fromTrack } from "../mixer/sources";
import type {
  ICameraAsk,
  ICameraSettings,
  ICameraSource,
  IMicAsk,
  IMicSettings,
  IMicSource,
  IShareAsk,
  IShareSource,
} from "./capture";
import { captures } from "./captureCount";
import { FADED_MS, fadeTo, pause } from "./fades";
import { sourceLife } from "./lifecycle";
import type { ISourceLife } from "./lifecycle";
import { patched } from "./patched";
import { refusalOf } from "./refusal";
import { settleOnAbort } from "./settleOnAbort";
import { SourceError } from "./types";
import type {
  ISourceHost,
  ISourceImage,
  ISourceOffer,
  SourceRefusal,
  SourceTracks,
} from "./types";

const stop = (stream: MediaStream): void => {
  for (const t of stream.getTracks()) t.stop();
};
const live = (track: MediaStreamTrack | undefined): boolean =>
  track?.readyState === "live";
/** La piste d'un flux qu'on vient d'ouvrir ; sans elle, le flux est rendu. */
const trackIn = (
  stream: MediaStream,
  kind: "audio" | "video",
): MediaStreamTrack => {
  const track = stream.getTracks().find((t) => t.kind === kind);
  if (track !== undefined) return track;
  stop(stream);
  throw new SourceError("missing", "l'appareil ne donne rien");
};
/** Ce que la piste dit d'elle-même fait relire son état : aucun événement ne porte la décision. */
const follower = (check: () => void) => {
  let now: MediaStreamTrack | null = null;
  /** Suit cette piste, et lâche celle d'avant : l'écouter la garderait en mémoire. */
  return (next: MediaStreamTrack | null): void => {
    for (const type of ["ended", "mute", "unmute"]) {
      now?.removeEventListener(type, check);
      next?.addEventListener(type, check);
    }
    now = next;
  };
};
/** Vivante, elle parle ou se tait : la phase de la source le suit. */
const breathe = (life: ISourceLife, track: MediaStreamTrack): void => {
  const phase = track.muted ? "waiting" : "ready";
  if (life.state.phase !== phase) life.become({ phase });
};
/** « Micro (1234:5678) » : le numéro du matériel n'est pas un nom. */
const nameOf = (track: MediaStreamTrack, otherwise: string): string =>
  track.label.replace(/\s*\([^)]*\)$/u, "") || otherwise;

/** Celui du système d'abord ; les autres sont cachés tant que rien n'est accordé. */
const offersOf = (
  { devices, defaultLabel }: IDeviceList,
  byDefault: string,
): readonly ISourceOffer<{
  readonly settings: { readonly device: string };
}>[] => [
  {
    label: byDefault,
    detail: defaultLabel,
    ask: { settings: { device: DEFAULT_DEVICE } },
  },
  ...devices.map((d) => ({
    label: d.label,
    detail: "",
    ask: { settings: { device: d.id } },
  })),
];
export const micOffers = async (): Promise<readonly ISourceOffer<IMicAsk>[]> =>
  offersOf(await listAudioDevices("audioinput"), "Micro du système");
export const cameraOffers = async (): Promise<
  readonly ISourceOffer<ICameraAsk>[]
> => offersOf(await listVideoDevices(), "Caméra du système");

/** Prend une place ; rend de quoi la rendre, une fois. `mine` : celles que la nouvelle remplace. */
const take = (what: keyof typeof captures, mine = 0): (() => void) => {
  if (exclusiveCapture() && captures[what] > mine)
    throw new SourceError("limit", "ce navigateur n'en ouvre qu'un à la fois");
  captures[what]++;
  let held = true;
  return () => {
    if (held) captures[what]--;
    held = false;
  };
};

const micStream = (s: IMicSettings, channels: 1 | 2): Promise<MediaStream> =>
  navigator.mediaDevices.getUserMedia({
    audio: {
      // `exact` : jamais un autre micro que celui choisi, en silence.
      ...(s.device === DEFAULT_DEVICE ? {} : { deviceId: { exact: s.device } }),
      channelCount: { ideal: channels },
      echoCancellation: s.echoCancellation,
      noiseSuppression: s.noiseSuppression,
      autoGainControl: s.autoGainControl,
    },
  });

/** Un son dont le flux change en fondu, derrière un nœud qui ne change pas. */
const soundOf = (host: ISourceHost, channels: 1 | 2) => {
  const { context } = host;
  const node = context.createGain();
  node.channelCount = channels;
  node.channelCountMode = "explicit";
  interface IDeck {
    readonly stream: MediaStream;
    readonly from: AudioNode;
    readonly gain: GainNode;
  }
  let now: IDeck | null = null;
  const leaving = new Set<Promise<void>>();
  const retire = (d: IDeck): void => {
    fadeTo(context, d.gain, 0);
    const go = async (): Promise<void> => {
      await pause(FADED_MS);
      d.from.disconnect();
      d.gain.disconnect();
      stop(d.stream);
      leaving.delete(gone);
    };
    const gone = go();
    leaving.add(gone);
  };
  return {
    node,
    get track(): MediaStreamTrack | undefined {
      return now?.stream.getAudioTracks()[0];
    },
    /** Prend le flux : refusé par le moteur, il est rendu. */
    put(stream: MediaStream | null): void {
      const old = now;
      if (stream === null) now = null;
      else {
        let from: AudioNode;
        try {
          from = host.input({ stream });
        } catch (e) {
          stop(stream);
          throw e;
        }
        const gain = context.createGain();
        gain.gain.value = 0;
        from.connect(gain).connect(node);
        fadeTo(context, gain, 1);
        now = { stream, from, gain };
      }
      if (old !== null) retire(old);
    },
    async close(): Promise<void> {
      if (now !== null) retire(now);
      now = null;
      await Promise.all(leaving);
      node.disconnect();
    },
  };
};

/**
 * Les réglages à chaud d'un appareil : UN à la fois (deux ouvertures ensemble
 * se couperaient l'une l'autre sous WebKit), la dernière demande gagne, et
 * chacune s'ajoute à la précédente. `apply` ouvre, puis ne pose que si
 * `current()` ; il rend `false` après avoir rendu ce qu'il a ouvert.
 * `check` relit l'état des pistes quand tout est retombé : ce qui a fini
 * PENDANT un réglage ne s'est pas perdu.
 */
const turnsOf = <S extends { readonly device: string }>(
  first: S,
  host: ISourceHost,
  life: ISourceLife,
  apply: (next: S, current: () => boolean) => Promise<boolean>,
  check: () => void,
) => {
  let settings = first;
  let wanted = first;
  let turn = 0;
  let busy = 0;
  let last: Promise<unknown> = Promise.resolve();
  const closing = new Promise<void>((resolve) => {
    life.onChange(() => {
      if (life.state.phase === "closed") resolve();
    });
  });
  const run = async (next: S): Promise<"applied" | "superseded"> => {
    if (life.state.phase === "closed") return "superseded";
    // Refusée (`busy`), elle ne change rien : ni la demande, ni son tour.
    const conclude =
      next.device === settings.device ? null : host.rekey(next.device);
    wanted = next;
    const mine = ++turn;
    const current = (): boolean =>
      mine === turn && life.state.phase !== "closed";
    busy++;
    try {
      // Seul : l'appel au navigateur part tout de suite, dans le geste. À la
      // suite d'un autre : fermée, la source n'attend plus sa réponse.
      if (busy > 1) await Promise.race([last, closing]);
      const done = current() && (await apply(next, current));
      if (done) settings = next;
      conclude?.(done);
      if (done) life.tell("settings");
      return done ? "applied" : "superseded";
    } catch (e) {
      conclude?.(false);
      if (!current()) return "superseded";
      wanted = settings;
      throw refusalOf(e);
    } finally {
      busy--;
      check();
    }
  };
  /** Met à la suite : la prochaine attend TOUTES les précédentes. */
  const queue = (next: S): Promise<"applied" | "superseded"> => {
    const mine = run(next);
    last = Promise.allSettled([last, mine]);
    return mine;
  };
  return {
    get settings(): S {
      return settings;
    },
    /** Un réglage est en cours : une piste qui finit peut être la sienne (WebKit). */
    get busy(): boolean {
      return busy > 0;
    },
    /** Tenue quand les réglages déjà demandés sont finis. */
    idle: (): Promise<unknown> => last,
    tune: (patch: Partial<S>) => queue(patched(wanted, patch)),
    /** Rouvre ce qui manque, aux mêmes réglages. */
    again: () => queue(wanted),
  };
};

/** Entre deux regards sans branchement, au moins (ms). */
const GLANCE_MS = 10_000;

/**
 * Suit les appareils tant qu'il en manque un ; revenu, il est rouvert.
 * `missing` dit ce qu'on attend (`null` : plus rien).
 */
const waitBack = (
  missing: () => { kind: MediaDeviceKind; device: string } | null,
  turns: {
    readonly busy: boolean;
    readonly idle: () => Promise<unknown>;
    readonly again: () => Promise<unknown>;
  },
) => {
  let off: (() => void) | null = null;
  let looking = false;
  let stale = false;
  /** Le dernier regard sans branchement (ms). */
  let glanced = -Infinity;
  const watching = (): boolean => off !== null;
  const rest = (): void => {
    off?.();
    off = null;
  };
  const look = async (): Promise<void> => {
    await turns.idle();
    const all = await navigator.mediaDevices.enumerateDevices();
    // Un réglage de la personne est parti entre-temps : le sien d'abord.
    if (turns.busy) {
      stale = true;
      return;
    }
    const what = missing();
    const back =
      what !== null &&
      all.some(
        (d) =>
          d.kind === what.kind &&
          (what.device === DEFAULT_DEVICE || d.deviceId === what.device),
      );
    if (back) await turns.again();
    if (missing() === null) rest();
  };
  /** Un regard à la fois ; un branchement pendant ce temps en vaut un de plus. */
  const wake = async (): Promise<void> => {
    stale = true;
    if (looking) return;
    looking = true;
    while (stale && watching()) {
      stale = false;
      // Un refus (pas encore prêt, permission reprise) : au prochain branchement.
      await look().catch(() => undefined);
    }
    looking = false;
  };
  return {
    /**
     * Regarde aussi TOUT DE SUITE : le branchement a pu précéder la fin de la
     * piste. Une fois : un appareil qui meurt sitôt rouvert attend ensuite un
     * vrai branchement, sinon il se rouvrirait sans fin.
     */
    watch(): void {
      if (watching()) return;
      off = watchDevices(() => void wake());
      const now = performance.now();
      if (now - glanced < GLANCE_MS) return;
      glanced = now;
      void wake();
    },
    rest,
  };
};

const imageOf = (track: MediaStreamTrack): ISourceImage => ({
  // Lus à la demande : une fenêtre partagée change de taille.
  get width() {
    return track.getSettings().width ?? 0;
  },
  get height() {
    return track.getSettings().height ?? 0;
  },
  get frameRate() {
    return track.getSettings().frameRate ?? null;
  },
  mixer: fromTrack(track),
  screen: { kind: "track", track },
  thumbnail: null,
});

export async function openMic(
  ask: IMicAsk,
  host: ISourceHost,
): Promise<IMicSource> {
  const layout = ask.layout ?? "mono";
  const channels = layout === "mono" ? 1 : 2;
  const first: IMicSettings = {
    device: DEFAULT_DEVICE,
    echoCancellation: false,
    noiseSuppression: false,
    autoGainControl: false,
    ...ask.settings,
  };
  const free = take("mic");
  const out = soundOf(host, channels);
  let track: MediaStreamTrack;
  try {
    const stream = await settleOnAbort(
      micStream(first, channels),
      host.signal,
      stop,
    );
    track = trackIn(stream, "audio");
    out.put(stream);
  } catch (e) {
    free();
    await out.close();
    throw refusalOf(e);
  }
  const named = (): string => ask.label ?? nameOf(track, "Micro");
  let label = named();

  const life = sourceLife(async () => {
    back.rest();
    follow(null);
    await out.close();
    free();
  });
  const check = (): void => {
    if (turns.busy || life.state.phase === "closed") return;
    if (live(track)) breathe(life, track);
    else if (life.state.phase !== "lost") {
      life.become({ phase: "lost", loss: "gone" });
      back.watch();
    }
  };
  const follow = follower(check);
  const turns = turnsOf(
    first,
    host,
    life,
    async (next, current) => {
      const stream = await micStream(next, channels);
      if (!current()) {
        stop(stream);
        return false;
      }
      const opened = trackIn(stream, "audio");
      out.put(stream);
      track = opened;
      follow(track);
      label = named();
      life.tell("label");
      return true;
    },
    check,
  );
  const back = waitBack(
    () =>
      life.state.phase === "lost"
        ? { kind: "audioinput", device: turns.settings.device }
        : null,
    turns,
  );
  follow(track);
  check();
  const sound: SourceTracks = [
    { id: "main", label: "Micro", lang: null, layout, node: out.node },
  ];
  return {
    id: host.id,
    type: host.type,
    kind: ask.kind ?? "voice",
    get label() {
      return label;
    },
    sound,
    image: null,
    transport: null,
    get track() {
      return track;
    },
    get settings() {
      return turns.settings;
    },
    tune: turns.tune,
    get state() {
      return life.state;
    },
    onChange: life.onChange,
    close: life.close,
  };
}

/** Le micro d'une caméra : celui du même appareil (Media Capture, `groupId`), sinon celui du système. */
const deviceFor = async (
  sound: ICameraSettings["sound"],
  camera: MediaStreamTrack,
): Promise<string> => {
  if (typeof sound === "object") return sound.device;
  const { groupId } = camera.getSettings();
  if (groupId === undefined || groupId === "") return DEFAULT_DEVICE;
  const all = await navigator.mediaDevices.enumerateDevices();
  return (
    all.find((d) => d.kind === "audioinput" && d.groupId === groupId)
      ?.deviceId ?? DEFAULT_DEVICE
  );
};

const sameSound = (
  a: ICameraSettings["sound"],
  b: ICameraSettings["sound"],
): boolean =>
  typeof a === "object" && typeof b === "object"
    ? a.device === b.device
    : a === b;

export async function openCameraSource(
  ask: ICameraAsk,
  host: ISourceHost,
): Promise<ICameraSource> {
  const first: ICameraSettings = {
    device: DEFAULT_DEVICE,
    sound: "own",
    width: 1280,
    height: 720,
    frameRate: 25,
    ...ask.settings,
  };
  interface IEar {
    readonly stream: MediaStream;
    readonly free: () => void;
  }
  const free = take("camera");
  const out = soundOf(host, 1);
  const tracks: SourceTracks = [
    { id: "main", label: "Micro", lang: null, layout: "mono", node: out.node },
  ];
  let view: MediaStreamTrack;
  try {
    view = trackIn(
      await settleOnAbort(openCamera(first.device, first), host.signal, stop),
      "video",
    );
  } catch (e) {
    free();
    await out.close();
    throw refusalOf(e);
  }
  const named = (): string => ask.label ?? nameOf(view, "Caméra");
  let label = named();
  let image = imageOf(view);
  let ear: IEar | null = null;
  let soundRefusal: SourceRefusal | null = null;

  /** Ouvre le micro voulu ; un refus se rend, il ne ferme pas l'image. */
  const listen = async (
    s: ICameraSettings,
    camera: MediaStreamTrack,
  ): Promise<IEar | SourceError | null> => {
    if (s.sound === "none") return null;
    let release: (() => void) | null = null;
    try {
      const device = await deviceFor(s.sound, camera);
      release = take("mic", ear === null ? 0 : 1);
      const stream = await micStream(
        {
          device,
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
        },
        1,
      );
      trackIn(stream, "audio");
      return { stream, free: release };
    } catch (e) {
      release?.();
      return refusalOf(e);
    }
  };
  const drop = (heard: IEar | SourceError | null): void => {
    if (heard === null || heard instanceof SourceError) return;
    stop(heard.stream);
    heard.free();
  };
  const hear = (heard: IEar | SourceError | null): void => {
    const refused = heard instanceof SourceError;
    const next = refused ? null : heard;
    try {
      out.put(next?.stream ?? null);
    } catch (e) {
      next?.free();
      throw e;
    }
    ear?.free();
    ear = next;
    soundRefusal = refused ? heard.reason : null;
    followEar(out.track ?? null);
    life.tell("sound");
  };

  const life = sourceLife(async () => {
    back.rest();
    followView(null);
    followEar(null);
    view.stop();
    await out.close();
    ear?.free();
    free();
  });
  const check = (): void => {
    if (turns.busy || life.state.phase === "closed") return;
    // Son micro parti, l'image continue ; il reviendra avec l'appareil.
    if (ear !== null && !live(out.track))
      hear(new SourceError("missing", "micro débranché"));
    if (soundRefusal === "missing") back.watch();
    if (live(view)) breathe(life, view);
    else if (life.state.phase !== "lost") {
      life.become({ phase: "lost", loss: "gone" });
      back.watch();
    }
  };
  const followView = follower(check);
  const followEar = follower(check);
  const turns = turnsOf(
    first,
    host,
    life,
    async (next, current) => {
      const was = turns.settings;
      const sameCamera = live(view) && next.device === was.device;
      const sameView =
        sameCamera &&
        next.width === was.width &&
        next.height === was.height &&
        next.frameRate === was.frameRate;
      const sameEar =
        sameSound(next.sound, was.sound) &&
        (next.sound === "none" || live(out.track)) &&
        (next.sound !== "own" || sameCamera);
      const seen = sameView
        ? null
        : trackIn(await openCamera(next.device, next), "video");
      try {
        const heard =
          sameEar || !current() ? null : await listen(next, seen ?? view);
        if (!current()) {
          seen?.stop();
          drop(heard);
          return false;
        }
        // Le micro seul était demandé : refusé, l'ancien continue.
        if (sameView && heard instanceof SourceError) throw heard;
        if (!sameEar) hear(heard);
      } catch (e) {
        seen?.stop();
        throw e;
      }
      if (seen !== null) {
        const old = view;
        view = seen;
        followView(view);
        image = imageOf(view);
        label = named();
        life.tell("image");
        life.tell("label");
        // Après l'annonce : qui la montrait est déjà passé à la neuve.
        old.stop();
      }
      return true;
    },
    check,
  );
  const back = waitBack(() => {
    const { device, sound } = turns.settings;
    if (life.state.phase === "lost") return { kind: "videoinput", device };
    if (life.state.phase === "closed" || soundRefusal !== "missing")
      return null;
    return {
      kind: "audioinput",
      device: typeof sound === "object" ? sound.device : DEFAULT_DEVICE,
    };
  }, turns);

  followView(view);
  try {
    hear(await settleOnAbort(listen(first, view), host.signal, drop));
  } catch (e) {
    await life.close();
    throw refusalOf(e);
  }
  check();
  return {
    id: host.id,
    type: host.type,
    kind: ask.kind ?? "voice",
    get label() {
      return label;
    },
    get sound() {
      return ear === null ? null : tracks;
    },
    get image() {
      return image;
    },
    transport: null,
    get soundRefusal() {
      return soundRefusal;
    },
    get micTrack() {
      return ear === null ? null : (out.track ?? null);
    },
    get settings() {
      return turns.settings;
    },
    tune: turns.tune,
    get state() {
      return life.state;
    },
    onChange: life.onChange,
    close: life.close,
  };
}

/** `suppressLocalAudioPlayback` (Screen Capture) : absent de `lib.dom`. */
interface IDisplayAudio extends MediaTrackConstraints {
  readonly suppressLocalAudioPlayback: boolean;
}
/** Le son d'un onglet, coupé dans l'onglet : on ne l'entend qu'une fois, par la console. */
const SHARE_AUDIO: IDisplayAudio = {
  suppressLocalAudioPlayback: true,
  echoCancellation: false,
  noiseSuppression: false,
  autoGainControl: false,
};
/** Au plus : l'image d'une antenne, pas celle d'un écran 5K. */
const SHARE_VIDEO: MediaTrackConstraints = {
  width: { max: 1920 },
  height: { max: 1080 },
  frameRate: { ideal: 25, max: 25 },
};
const SURFACE = {
  monitor: "Écran",
  window: "Fenêtre",
  browser: "Onglet",
} as const;

export async function openShare(
  ask: IShareAsk,
  host: ISourceHost,
): Promise<IShareSource> {
  const media = navigator.mediaDevices;
  // Safari ne rend jamais sa réponse à une demande chargée (mesuré, 27.2) : le
  // son, seulement là où le navigateur sait le prendre ; la taille, après.
  const audio =
    ask.sound !== false &&
    "suppressLocalAudioPlayback" in media.getSupportedConstraints();
  let stream: MediaStream;
  try {
    stream = await settleOnAbort(
      media.getDisplayMedia({
        video: true,
        ...(audio ? { audio: SHARE_AUDIO } : {}),
      }),
      host.signal,
      stop,
    );
  } catch (e) {
    // Choisi, mais aucune image n'est venue à temps (`AbortError`, W3C Media
    // Capture and Streams, `getUserMedia`) : souvent une demande du système,
    // restée sans réponse derrière une fenêtre.
    if (e instanceof DOMException && e.name === "AbortError")
      throw new SourceError(
        "failed",
        "l'écran choisi n'a pas démarré à temps : ordinateur trop chargé, ou autorisation du système en attente derrière une fenêtre",
        { cause: e },
      );
    throw refusalOf(e);
  }
  const out = soundOf(host, 2);
  try {
    const view = trackIn(stream, "video");
    // Refusée : la taille native, le mélangeur met au cadre.
    await settleOnAbort(
      view.applyConstraints(SHARE_VIDEO).catch(() => undefined),
      host.signal,
      () => undefined,
    );
    const ears = stream.getAudioTracks();
    if (ears.length > 0) out.put(new MediaStream(ears));
    const { displaySurface } = view.getSettings();
    const surface =
      displaySurface === "monitor" ||
      displaySurface === "window" ||
      displaySurface === "browser"
        ? displaySurface
        : null;
    const sound: SourceTracks | null =
      ears.length === 0
        ? null
        : [
            {
              id: "main",
              label: "Son",
              lang: null,
              layout: "stereo",
              node: out.node,
            },
          ];
    const image = imageOf(view);
    const life = sourceLife(async () => {
      follow(null);
      view.stop();
      await out.close();
    });
    const follow = follower(() => {
      if (!live(view)) void life.close();
      else if (life.state.phase !== "closed") breathe(life, view);
    });
    follow(view);
    if (!live(view)) throw new SourceError("aborted", "partage déjà arrêté");
    return {
      id: host.id,
      type: host.type,
      kind: ask.kind ?? "music",
      label: ask.label ?? (surface === null ? "Partage" : SURFACE[surface]),
      sound,
      image,
      transport: null,
      surface,
      get state() {
        return life.state;
      },
      onChange: life.onChange,
      close: life.close,
    };
  } catch (e) {
    stop(stream);
    await out.close();
    throw refusalOf(e);
  }
}
