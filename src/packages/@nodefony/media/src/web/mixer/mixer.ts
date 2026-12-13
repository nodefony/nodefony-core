/**
 * Le mélangeur d'images de la console (ADR `0034-media-contrat.md`, D16) : des
 * sources (`fromVideo`, `fromTrack`, `fromCanvas`), UNE sortie — l'image de
 * l'antenne, le « master image » — que l'enregistreur lit
 * (`createMp4Capture({ video: mixer.output })`) et qu'un canvas de la page
 * peut montrer.
 *
 * Le cœur et le rendu WebGL tournent dans un Worker (`mixer.worker.ts`) ; là
 * où il ne démarre pas (pas de Worker, pas d'`OffscreenCanvas`, script
 * refusé), sur place, sans le dire (`inWorker`). L'ÉTAT de la régie
 * (`media/switcher`) vit avec le cœur : une transition avance image par image
 * là où les images se font ; la page en reçoit chaque changement et le lit
 * (`state`, `tally`, `share`, `afvGain`).
 *
 * Aucun effet à l'import, aucun geste requis : le mélangeur ne lance aucune
 * lecture. Ce qui exige le geste de la personne (lancer une `<video>`,
 * `getDisplayMedia`) reste à la page.
 */
import { afvGainIn, shareIn, tallyIn } from "../../switcher/switcher";
import type {
  ISwitcherState,
  ITake,
  Tally,
  TransitionKind,
} from "../../switcher/switcher";
import type { IFrameFeed } from "../engine/frames";
import type { IMixerCoreOptions, MixerGesture } from "./core";
import { createRenderer } from "./gl";
import { browserCore } from "./host";
import type { IBrowserCore } from "./host";
import { createOutlets } from "./outlets";
import { tagged } from "./protocol";
import type { FromMixer, IMixerStats, ToMixer } from "./protocol";
import { MixerError } from "./sources";
import type { IImageSource } from "./sources";

export interface IMixerOptions {
  /** Taille de l'image de sortie ; 1920 × 1080 par défaut. */
  readonly width?: number;
  readonly height?: number;
  /** Cadence de la sortie, images/s ; 25 par défaut. */
  readonly rate?: number;
  readonly transition?: TransitionKind;
  /** Durée d'AUTO et du fondu au noir, en s ; 1 par défaut. */
  readonly durationS?: number;
  /**
   * Le canvas de la page qui MONTRE l'antenne. Dans un Worker, son contrôle
   * lui passe (`transferControlToOffscreen`, HTML §4.12.5) : la page ne
   * dessine plus dedans. Absent : la sortie n'est pas montrée.
   */
  readonly canvas?: HTMLCanvasElement;
  /** Dans un Worker là où il démarre ; `true` par défaut. */
  readonly worker?: boolean;
  /** WebGL 1 même là où WebGL 2 existe (essais). */
  readonly webgl1?: boolean;
}

export interface IMixerEvents {
  readonly state: ISwitcherState;
  readonly take: ITake;
}

export interface IMixer {
  readonly inWorker: boolean;
  readonly api: "webgl2" | "webgl1";
  /** La sortie : l'image de l'antenne, pour l'enregistreur. */
  readonly output: IFrameFeed;
  /** Images de sortie reçues par la page. */
  readonly outputs: number;

  /**
   * Une source entre ; la première va à l'antenne, la seconde en PRÊT. Une
   * entrée déjà là CHANGE de source (un zap) : elle garde sa place, et sa
   * dernière image tient jusqu'à la première de la nouvelle ; l'ancienne
   * source est arrêtée.
   */
  add(id: string, source: IImageSource): void;
  remove(id: string): void;
  readonly sources: readonly string[];

  // Les gestes — appliqués là où vit l'état ; leur effet revient par `state`.
  cut(): void;
  cutTo(id: string): void;
  auto(): void;
  setLever(lever: number): void;
  fadeToBlack(): void;
  setPreview(id: string): void;
  setTransition(kind: TransitionKind): void;
  setDuration(s: number): void;

  /** Le dernier état reçu. */
  readonly state: ISwitcherState;
  tally(id: string): Tally;
  share(id: string): number;
  afvGain(id: string): number;

  on<K extends keyof IMixerEvents>(
    type: K,
    listener: (value: IMixerEvents[K]) => void,
  ): () => void;
  /** Ce que le mélangeur a fait (images reçues, sorties, coûts) ; `null` fermé. */
  stats(): Promise<IMixerStats | null>;
  close(): void;
}

/**
 * Images d'une source en route vers le Worker au-delà desquelles la suivante
 * est fermée dans la page : un Worker en retard ne doit pas les accumuler
 * (une `VideoFrame` tient un tampon du décodeur ; une file, c'est du retard —
 * mesuré : 400 à 800 ms dans Safari sans cette borne).
 */
const IN_FLIGHT = 2;

/**
 * Une source hors de l'image de l'antenne (la PRÊTE hors transition
 * comprise) donne une image par tant de ms : sa texture reste fraîche (une
 * transition vers elle ne part pas du noir), sans tirer 25 images/s qu'on
 * ne verra pas — une `VideoFrame` d'un canvas est une relecture du GPU dans
 * Safari, et chaque image envoyée au GPU y coûte.
 */
const WARM_MS = 1000;

/** Le Worker qui ne s'est pas dit prêt dans ce délai (ms) : sur place. */
const WORKER_READY_MS = 5000;

const initialState = (options: IMixerOptions): ISwitcherState => ({
  program: null,
  preview: null,
  position: 0,
  lever: 0,
  direction: 1,
  transition: options.transition ?? "mix",
  durationS: options.durationS ?? 1,
  auto: false,
  black: 0,
  toBlack: false,
  programSince: 0,
});

/** Ce que la page dit au cœur, où qu'il soit. */
interface IEngineLink {
  readonly inWorker: boolean;
  readonly api: "webgl2" | "webgl1";
  add(id: string): void;
  remove(id: string): void;
  frame(id: string, frame: VideoFrame, at: number): void;
  gesture(g: MixerGesture): void;
  want(on: boolean): void;
  /** Un canal direct vers un autre fil (`output.pipe`), désigné par `n`. */
  pipe(n: number, port: MessagePort): void;
  unpipe(n: number): void;
  stats(): Promise<IMixerStats | null>;
  stop(): void;
}

interface IEngineIo {
  state(s: ISwitcherState): void;
  take(t: ITake): void;
  /** Une image de sortie, datée sur l'horloge de la page (ms). */
  output(frame: VideoFrame, at: number): void;
}

const epoch = (pageMs: number): number => performance.timeOrigin + pageMs;
const page = (epochMs: number): number => epochMs - performance.timeOrigin;

/** Le cœur dans un Worker ; `null` s'il ne démarre pas. */
const workerLink = async (
  canvas: OffscreenCanvas,
  options: IMixerCoreOptions,
  webgl1: boolean,
  shown: boolean,
  io: IEngineIo,
): Promise<IEngineLink | null> => {
  let worker: Worker;
  try {
    // La forme que Vite reconnaît et livre à part (le Worker est un module).
    worker = new Worker(new URL("./mixer.worker.ts", import.meta.url), {
      type: "module",
      name: "nodefony-mixer",
    });
  } catch {
    return null;
  }
  const tell = (message: ToMixer, transfer: Transferable[] = []): void => {
    worker.postMessage(message, transfer);
  };
  let n = 0;
  const asked = new Map<number, (s: IMixerStats | null) => void>();
  const inFlight = new Map<string, number>();
  let pageDropped = 0;
  const api = await new Promise<"webgl2" | "webgl1" | null>((resolve) => {
    const timer = setTimeout(() => resolve(null), WORKER_READY_MS);
    worker.addEventListener("error", () => {
      clearTimeout(timer);
      resolve(null);
    });
    worker.addEventListener("message", (e: MessageEvent<unknown>) => {
      const m = e.data;
      if (!tagged<FromMixer>(m)) return;
      switch (m.t) {
        case "ready":
          clearTimeout(timer);
          resolve(m.api);
          return;
        case "refused":
          clearTimeout(timer);
          resolve(null);
          return;
        case "state":
          io.state(m.state);
          return;
        case "take":
          io.take(m.take);
          return;
        case "output":
          io.output(m.frame, page(m.at));
          return;
        case "took":
          inFlight.set(m.id, Math.max(0, (inFlight.get(m.id) ?? 0) - 1));
          return;
        case "stats":
          asked.get(m.n)?.({ ...m.stats, pageDropped });
          asked.delete(m.n);
          return;
        case "done":
          return;
      }
    });
    tell({ t: "start", canvas, options, webgl1, shown }, [canvas]);
  });
  if (api === null) {
    worker.terminate();
    return null;
  }
  return {
    inWorker: true,
    api,
    add: (id) => tell({ t: "add", id }),
    remove: (id) => tell({ t: "remove", id }),
    frame(id, frame, at) {
      const flying = inFlight.get(id) ?? 0;
      if (flying >= IN_FLIGHT) {
        pageDropped++;
        frame.close();
        return;
      }
      inFlight.set(id, flying + 1);
      tell(
        {
          t: "frame",
          id,
          frame,
          at: epoch(at),
          sent: epoch(performance.now()),
        },
        [frame],
      );
    },
    want: (on) => tell({ t: "want", on }),
    // Le port part au Worker : les images iront de lui au fil d'en face.
    pipe: (k, port) => tell({ t: "pipe", n: k, port }, [port]),
    unpipe: (k) => tell({ t: "unpipe", n: k }),
    gesture: (gesture) => tell({ t: "gesture", n: ++n, gesture }),
    stats: () =>
      new Promise((resolve) => {
        const id = ++n;
        asked.set(id, resolve);
        tell({ t: "stats", n: id });
        setTimeout(() => {
          if (asked.delete(id)) resolve(null);
        }, 1000);
      }),
    stop: () => {
      for (const resolve of asked.values()) resolve(null);
      asked.clear();
      tell({ t: "stop" });
      // Le Worker se ferme lui-même après avoir rendu ses images ; filet.
      setTimeout(() => worker.terminate(), 1000);
    },
  };
};

/** Le cœur sur place, sur un canvas de la page (ou à elle). */
const localLink = (
  canvas: HTMLCanvasElement | OffscreenCanvas,
  options: IMixerCoreOptions,
  webgl1: boolean,
  shown: boolean,
  io: IEngineIo,
): IEngineLink => {
  const renderer = createRenderer(canvas, { webgl1 });
  if (renderer === null) throw new MixerError("webgl");
  const now = (): number => performance.now();
  let mixer: IBrowserCore | null = null;
  const outlets = createOutlets(
    (frame, at) => io.output(frame, at),
    epoch,
    (on) => mixer?.want(on),
  );
  const core = browserCore(canvas, renderer, options, shown, now, {
    state: (st) => io.state(st),
    take: (t) => io.take(t),
    output: (frame, at) => outlets.send(frame, at),
  });
  mixer = core;
  return {
    inWorker: false,
    api: renderer.api,
    add: (id) => core.core.add(id),
    remove: (id) => core.core.remove(id),
    frame: (id, frame, at) => core.frame(id, frame, at, now()),
    want: (on) => outlets.setPage(on),
    pipe: (k, port) => outlets.pipe(k, port),
    unpipe: (k) => outlets.unpipe(k),
    gesture: (g) => {
      core.core.gesture(g);
    },
    stats: () =>
      Promise.resolve({
        ...core.stats(),
        pageDropped: 0,
        pipeDropped: outlets.dropped,
      }),
    stop: () => {
      outlets.close();
      core.stop();
    },
  };
};

/**
 * Le mélangeur, prêt : son cœur démarré (dans un Worker là où il le peut).
 * `MixerError` `unsupported` sans `VideoFrame` (W3C WebCodecs), `webgl` sans
 * WebGL.
 */
export async function createMixer(
  options: IMixerOptions = {},
): Promise<IMixer> {
  if (typeof VideoFrame === "undefined") throw new MixerError("unsupported");
  const width = options.width ?? 1920;
  const height = options.height ?? 1080;
  const core: IMixerCoreOptions = {
    ...(options.rate === undefined ? {} : { rate: options.rate }),
    ...(options.transition === undefined
      ? {}
      : { transition: options.transition }),
    ...(options.durationS === undefined
      ? {}
      : { durationS: options.durationS }),
  };
  const webgl1 = options.webgl1 === true;
  let state = initialState(options);
  let outputs = 0;
  let pipes = 0;
  let closed = false;
  const listeners: {
    [K in keyof IMixerEvents]: Set<(value: IMixerEvents[K]) => void>;
  } = { state: new Set(), take: new Set() };
  const feeds = new Set<(frame: VideoFrame, at: number) => void>();
  const io: IEngineIo = {
    state(s) {
      state = s;
      for (const l of listeners.state) l(s);
    },
    take(t) {
      for (const l of listeners.take) l(t);
    },
    output(frame, at) {
      outputs++;
      if (closed || feeds.size === 0) {
        frame.close();
        return;
      }
      // Chaque abonné a SA image (il la ferme) ; l'original va au dernier.
      // Un seul abonné (l'enregistreur, le cas courant) : sans clone.
      let left = feeds.size;
      for (const feed of feeds) feed(--left === 0 ? frame : frame.clone(), at);
    },
  };

  const display = options.canvas;
  if (display !== undefined) {
    display.width = width;
    display.height = height;
  }
  let link: IEngineLink | null = null;
  const canWork =
    options.worker !== false &&
    typeof Worker !== "undefined" &&
    typeof OffscreenCanvas !== "undefined" &&
    (display === undefined ||
      typeof display.transferControlToOffscreen === "function");
  if (canWork) {
    // Sans canvas de la page : un `OffscreenCanvas` à lui, transféré au Worker.
    const target =
      display === undefined
        ? new OffscreenCanvas(width, height)
        : display.transferControlToOffscreen();
    link = await workerLink(target, core, webgl1, display !== undefined, io);
    // Un canvas de la page déjà transféré ne revient pas : sans Worker, rien
    // ne le montrera — le mélangeur reprend sur un canvas à lui.
  }
  if (link === null) {
    const own =
      display !== undefined && !canWork
        ? display
        : typeof OffscreenCanvas !== "undefined"
          ? new OffscreenCanvas(width, height)
          : Object.assign(document.createElement("canvas"), { width, height });
    link = localLink(own, core, webgl1, own === display, io);
  }
  const engine = link;
  const sources = new Map<string, IImageSource>();

  const mixer: IMixer = {
    get inWorker() {
      return engine.inWorker;
    },
    get api() {
      return engine.api;
    },
    output: {
      width,
      height,
      subscribe(listener) {
        feeds.add(listener);
        if (feeds.size === 1) engine.want(true);
        return () => {
          if (feeds.delete(listener) && feeds.size === 0 && !closed)
            engine.want(false);
        };
      },
      pipe(port) {
        if (closed) throw new MixerError("state");
        const k = ++pipes;
        engine.pipe(k, port);
        return () => {
          if (!closed) engine.unpipe(k);
        };
      },
    },
    get outputs() {
      return outputs;
    },
    add(id, source) {
      if (closed) throw new MixerError("state");
      const previous = sources.get(id);
      // `start` refuse une source non « origin-clean » AVANT qu'elle n'entre
      // (une entrée déjà là garde alors sa source).
      let sentAt = -Infinity;
      source.start(
        (frame, at) => {
          if (closed || sources.get(id) !== source) {
            frame.close();
            return;
          }
          sentAt = performance.now();
          engine.frame(id, frame, at);
        },
        // Lu à chaque image : l'état reçu, sans copie ni allocation.
        () =>
          state.program === id ||
          (state.preview === id && state.position > 0) ||
          performance.now() - sentAt >= WARM_MS,
      );
      sources.set(id, source);
      // Une entrée déjà là change de source sans quitter l'antenne : sa
      // dernière image tient jusqu'à la première de la nouvelle (un zap).
      if (previous === undefined) engine.add(id);
      else previous.stop();
    },
    remove(id) {
      const source = sources.get(id);
      if (source === undefined) return;
      sources.delete(id);
      source.stop();
      engine.remove(id);
    },
    get sources() {
      return [...sources.keys()];
    },
    cut: () => engine.gesture({ g: "cut" }),
    cutTo: (id) => engine.gesture({ g: "cutTo", id }),
    auto: () => engine.gesture({ g: "auto" }),
    setLever: (lever) => engine.gesture({ g: "lever", lever }),
    fadeToBlack: () => engine.gesture({ g: "ftb" }),
    setPreview: (id) => engine.gesture({ g: "preview", id }),
    setTransition: (kind) => engine.gesture({ g: "transition", kind }),
    setDuration(s) {
      if (!Number.isFinite(s) || s <= 0)
        throw new RangeError(`durée de transition invalide : ${String(s)}`);
      engine.gesture({ g: "duration", s });
    },
    get state() {
      return state;
    },
    tally: (id) => tallyIn(state, id),
    share: (id) => shareIn(state, id),
    afvGain: (id) => afvGainIn(state, id),
    stats: () => (closed ? Promise.resolve(null) : engine.stats()),
    on(type, listener) {
      const set: Set<(value: IMixerEvents[typeof type]) => void> =
        listeners[type];
      set.add(listener);
      return () => set.delete(listener);
    },
    close() {
      if (closed) return;
      closed = true;
      for (const s of sources.values()) s.stop();
      sources.clear();
      feeds.clear();
      listeners.state.clear();
      listeners.take.clear();
      engine.stop();
    },
  };
  return mixer;
}
