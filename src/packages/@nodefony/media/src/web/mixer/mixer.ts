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
 * là où les images se font ; la page en reçoit chaque CHANGEMENT — un AUTO,
 * un fondu au noir : leur départ et leur fin, jamais une image (ADR D18, F7,
 * critère 7) — et lit la position à tout instant (`now`, `positionAt`,
 * `tally`, `share`, `afvGain`).
 *
 * Aucun effet à l'import, aucun geste requis : le mélangeur ne lance aucune
 * lecture. Ce qui exige le geste de la personne (lancer une `<video>`,
 * `getDisplayMedia`) reste à la page.
 */
import { layersRefusal } from "../../switcher/layers";
import type { ILayer, LayersRefusal } from "../../switcher/layers";
import { TRANSITIONS } from "../../switcher/transitions";
import type {
  ITransitionSpec,
  TransitionShares,
} from "../../switcher/transitions";
import { afvGainAt, onAir, shareAt, shows, tallyIn } from "../../switcher/view";
import type {
  DatedGesture,
  IArmOptions,
  IArmedEnd,
  ISwitcherState,
  ITake,
  Tally,
  TransitionKind,
} from "../../switcher/switcher";
import type { IFrameFeed } from "../engine/frames";
import type { Fault } from "../../switcher/watchdog";
import type { IMixerCoreOptions } from "./core";
import type { IGeneratedImage } from "./generated";
import type { IEngineIo, IEngineLink } from "./link";
import { tagged } from "./protocol";
import type { FromMixer, IMixerStats, ToMixer } from "./protocol";
import { MixerError } from "./sources";
import type { FaultCause, IImageSource } from "./sources";

/** Réglages de {@link createMixer} ; tous facultatifs. */
export interface IMixerOptions {
  /** Taille de l'image de sortie, en pixels ; 1920 × 1080 par défaut. */
  readonly width?: number | undefined;
  /** Voir `width`. */
  readonly height?: number | undefined;
  /** Cadence de la sortie, images/s ; 25 par défaut. */
  readonly fps?: number | undefined;
  /** Celle d'AUTO et du levier ; `mix` par défaut. */
  readonly transition?: TransitionKind | undefined;
  /** Durée d'AUTO et du fondu au noir, en s ; 1 par défaut. */
  readonly durationS?: number | undefined;
  /**
   * Le canvas de la page qui MONTRE l'antenne. Dans un Worker, son contrôle
   * lui passe (`transferControlToOffscreen`, HTML §4.12.5) : la page ne
   * dessine plus dedans. Absent : la sortie n'est pas montrée.
   */
  readonly canvas?: HTMLCanvasElement | undefined;
  /** Dans un Worker là où il démarre ; `true` par défaut. */
  readonly worker?: boolean | undefined;
  /** WebGL 1 même là où WebGL 2 existe (essais). */
  readonly webgl1?: boolean | undefined;
  /** Une source surveillée sans image depuis tant de s : en défaut ; 2 par défaut. */
  readonly stallS?: number | undefined;
}

/** Les événements du mélangeur : le nom donne la charge. */
export interface IMixerEvents {
  /** Un changement d'état, jamais une image d'un mouvement en cours. */
  readonly state: ISwitcherState;
  /** Une source est passée à l'antenne. */
  readonly take: ITake;
  /** La fin d'un geste armé : parti, désarmé, débordé par un geste à la main, sans objet. */
  readonly armed: IArmedEnd;
  /**
   * Une source surveillée (vidéo, piste) entre en défaut (`stalled`), ou en
   * sort (`null`) ; `cause` : pourquoi, quand la source le sait (`hidden` :
   * mise en pause par le navigateur, page cachée), à l'instant du défaut.
   */
  readonly fault: {
    readonly id: string;
    readonly fault: Fault;
    readonly cause: FaultCause | null;
  };
}

/**
 * Un mélangeur d'images : des sources, une ANTENNE, une source PRÊTE, et les
 * gestes d'une régie. Ouvert par {@link createMixer}.
 */
export interface IMixer {
  /** Il tourne dans un Worker ; faux : sur le fil de la page. */
  readonly inWorker: boolean;
  /** La version de WebGL obtenue. */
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
  /** Retire une source ; à l'antenne, le noir la remplace. */
  remove(id: string): void;
  /** Les noms des sources présentes. */
  readonly sources: readonly string[];

  // Les gestes — appliqués là où vit l'état ; leur effet revient par `state`.
  /** PRÊT passe à l'antenne d'un coup. */
  cut(): void;
  /** Coupe directement sur `id`. */
  cutTo(id: string): void;
  /** La transition se joue seule, à la durée réglée. */
  auto(): void;
  /** Tire le levier, 0 (haut) … 1 (bas) ; ignoré pendant un AUTO. */
  setLever(lever: number): void;
  /** Mène tout l'écran au noir, ou l'en ramène. */
  fadeToBlack(): void;
  /** Met `id` en PRÊT ; sans effet pendant une transition. */
  setPreview(id: string): void;
  /**
   * Pose des calques sur l'antenne, du dessous vers le dessus (`cornerLayer`,
   * `gridLayers` de `media/switcher`, ou les siens) ; la liste remplace la
   * précédente, vide elle les retire. Refusée, rien ne change : la raison est
   * rendue. Acceptée : `null`, l'effet revient par `state`.
   */
  setLayers(layers: readonly ILayer[]): LayersRefusal | null;
  /**
   * Une COMPOSITION : une source faite de calques (`layoutLayers`), sur du
   * noir, qui se met en PRÊT et passe à l'antenne comme une autre. Redonnée,
   * sa liste est remplacée aussitôt — à l'antenne comprise : pour aller d'une
   * disposition à une autre par une transition, composer la seconde sous un
   * autre nom. `null` la retire. Rend la raison d'un refus, ou `null`.
   */
  compose(id: string, layers: readonly ILayer[] | null): LayersRefusal | null;
  /** La transition d'AUTO et du levier ; `MixerError` `transition` : inconnue. */
  setTransition(kind: TransitionKind): void;
  /**
   * Ajoute une transition à soi, à choisir ensuite par son nom. Son GLSL est
   * compilé ici, sur la vraie carte graphique : à faire avant le direct.
   * Refusée (nom déjà pris, parts invalides, GLSL refusé), `MixerError`
   * `transition`, le détail en `cause` — jamais une antenne noire plus tard.
   */
  addTransition(name: string, spec: ITransitionSpec): Promise<void>;
  /** Durée d'AUTO et du fondu au noir, en s. */
  setDuration(s: number): void;
  /**
   * Arme un geste daté (ADR D18) : `gesture` part seul sur la première image
   * de sortie dont l'instant de régie atteint `at` (s, `regie.now()` de
   * `createRegie`) — dans le Worker, sans minuteur de la page (bridé, en
   * retard sous charge). Vers `options.to` (la PRÊTE de l'instant par
   * défaut : fixée à l'armement) ; `options.end` : `at` est la FIN du
   * geste (la sortie calée : une autre durée d'AUTO déplace son départ, pas
   * sa fin). Un nom déjà armé est remplacé. Une coupe, un AUTO, le levier à
   * la main avant l'échéance le désarment. Il se voit dans `state.armed` ;
   * sa fin vient par l'événement `armed`. Rien n'est armé (`state.armed`
   * le dit) sans temps de régie (`clock`), au-delà de `ARMED_MAX` gestes,
   * ni vers une source absente ou à l'antenne.
   */
  arm(
    name: string,
    gesture: DatedGesture,
    at: number,
    options?: IArmOptions,
  ): void;
  /** Désarme le geste `name` ; sans nom, tous. */
  disarm(name?: string): void;
  /**
   * Bat le mélangeur au temps de la régie (ADR D18) : la droite que rend
   * `createRegie(ctx).onLine` (`@nodefony/media/web/clock`) —
   * `régie(p) = regieS + (p − perfMs) / 1000 × rate`, `p` en ms de
   * `performance`. Les tics tombent sur ses cases, une transition finit sur
   * la sienne ; le son perd du temps : l'image l'attend (tic tenu). `perfMs`
   * NaN : l'horloge du système, comme sans régie. `offset` : régie −
   * contexte audio (s, `IRegie.offsetS`, le quatrième nombre d'`onLine`) —
   * avec lui, l'image d'un fichier lu sur ce contexte tombe sur SA case de
   * régie, à l'échantillon (elle porte l'instant du son, pas un relevé
   * d'horloge) ; absent ou NaN : à sa date, au bruit des relevés près.
   */
  clock(perfMs: number, regieS: number, rate: number, offset?: number): void;

  /**
   * Le dernier état reçu : un AUTO, un fondu au noir y sont dits par leur
   * départ (`autoSince`, `blackSince`…) ; `position` et `black` y sont
   * ceux de l'instant de l'état, pas de maintenant — `positionAt(state,
   * now())`, `blackAt(state, now())`.
   */
  readonly state: ISwitcherState;
  /**
   * Maintenant sur l'horloge des gestes (s) : le temps de régie de la
   * droite reçue par `clock`, l'horloge du système sans elle. Le cœur
   * avance sur la case de la régie (`k / cadence`) : il s'écarte de cet
   * instant d'une image au plus (plus, si une case est tenue). Une droite
   * qui passe du système à la régie (ou l'inverse) est adoptée avec l'état
   * qui en suit (son `rebase`) : jamais un état lu sur l'autre horloge.
   */
  now(): number;
  /** Le témoin, à cet instant. */
  tally(id: string): Tally;
  /** La part de l'image, à cet instant. */
  share(id: string): number;
  /** Le gain du son qui suit, à cet instant. */
  afvGain(id: string): number;
  /** Le défaut d'une source : `stalled` (aucune image depuis `stallS`), `null` sinon — un canvas, l'image d'un fichier ne sont jamais en défaut ; une mire seulement si son image n'a pu être faite. */
  fault(id: string): Fault;
  /** La cause du défaut d'une source, lue maintenant (`hidden` : sa `<video>` en pause, page cachée) ; `null` sinon, et sans défaut. */
  cause(id: string): FaultCause | null;
  /**
   * Au repos : hors de l'image, la source ne donne qu'une image par seconde
   * (sa texture reste fraîche) — une cadence basse VOULUE, pas un défaut.
   */
  resting(id: string): boolean;
  /**
   * L'écran PRÊT : un canvas de la page où le mélangeur montre la source
   * PRÊTE (dessinée par lui, dans son Worker : la page ne copie rien ; une
   * composition s'y montrera comme une source). Sa taille est celle que la
   * page lui a donnée. Un canvas donné ne revient pas (son contrôle passe au
   * Worker) ; `null` débranche l'écran. Faux : pas d'écran PRÊT possible ici.
   */
  showPreview(canvas: HTMLCanvasElement | null): Promise<boolean>;

  /** Écoute un événement ; rend de quoi se désabonner. */
  on<K extends keyof IMixerEvents>(
    type: K,
    listener: (value: IMixerEvents[K]) => void,
  ): () => void;
  /** Ce que le mélangeur a fait (images reçues, sorties, coûts) ; `null` fermé. */
  stats(): Promise<IMixerStats | null>;
  /** Arrête tout et rend le Worker et la carte graphique. */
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
 * Une image datée d'avance (un fichier, ADR D18) n'est pas du retard : sa
 * source en donne trois au plus, plus l'image tenue, d'un coup à un départ —
 * la borne est celle-là, avec deux de marge.
 */
const IN_FLIGHT_AHEAD = 6;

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

/** Les parts d'une transition livrée. */
const sharesOf = (kind: TransitionKind): TransitionShares => {
  const shares = TRANSITIONS.get(kind);
  if (shares === undefined) throw new MixerError("transition");
  return shares;
};

const initialState = (options: IMixerOptions): ISwitcherState => ({
  program: null,
  preview: null,
  layers: [],
  scenes: new Map(),
  position: 0,
  lever: 0,
  direction: 1,
  transition: options.transition ?? "mix",
  shares: sharesOf(options.transition ?? "mix"),
  durationS: options.durationS ?? 1,
  auto: false,
  autoFrom: 0,
  autoSince: Number.NaN,
  black: 0,
  toBlack: false,
  blackFrom: 0,
  blackSince: 0,
  programSince: 0,
  armed: [],
});

const epoch = (pageMs: number): number => performance.timeOrigin + pageMs;
const page = (epochMs: number): number => epochMs - performance.timeOrigin;

/** Le cœur dans un Worker ; `null` s'il ne démarre pas. */
const workerLink = async (
  canvas: OffscreenCanvas,
  options: IMixerCoreOptions,
  webgl1: boolean,
  shown: boolean,
  io: IEngineIo,
  /** Un contexte WebGL perdu est revenu, sans ses textures. */
  restored: () => void,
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
  /** Les transitions ajoutées en attente de réponse, dans l'ordre. */
  const defining: ((refusal: string | null) => void)[] = [];
  /** Les branchements de l'écran PRÊT en attente de réponse, dans l'ordre. */
  const previewing: ((ok: boolean) => void)[] = [];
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
        case "armed":
          io.armed(m.e);
          return;
        case "fault":
          io.fault(m.id, m.fault);
          return;
        case "defined":
          defining.shift()?.(m.refusal);
          return;
        case "previewed":
          previewing.shift()?.(m.ok);
          return;
        case "output":
          // L'accusé part même si un abonné échoue : sans lui, plus d'image.
          try {
            io.output(m.frame, page(m.at), m.repeat);
          } finally {
            tell({ t: "got" });
          }
          return;
        case "restored":
          restored();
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
    add: (id, watched) => tell({ t: "add", id, watched }),
    remove: (id) => tell({ t: "remove", id }),
    generate: (id, image) => tell({ t: "generate", id, image }),
    preview(display) {
      if (
        display !== null &&
        typeof display.transferControlToOffscreen !== "function"
      )
        return Promise.resolve(false);
      const target =
        display === null ? null : display.transferControlToOffscreen();
      return new Promise((resolve) => {
        previewing.push(resolve);
        tell({ t: "preview", canvas: target }, target === null ? [] : [target]);
      });
    },
    frame(id, frame, at, when) {
      const flying = inFlight.get(id) ?? 0;
      if (flying >= (when === undefined ? IN_FLIGHT : IN_FLIGHT_AHEAD)) {
        pageDropped++;
        frame.close();
        return;
      }
      try {
        tell(
          {
            t: "frame",
            id,
            frame,
            at: epoch(at),
            sent: epoch(performance.now()),
            when,
          },
          [frame],
        );
      } catch (e) {
        // Pas partie : elle est à fermer ici, et aucun accusé ne viendra.
        frame.close();
        throw e;
      }
      inFlight.set(id, flying + 1);
    },
    want: (on, repeats, joined) =>
      tell({ t: "want", on, repeats, joined: joined === true }),
    // Le port part au Worker : les images iront de lui au fil d'en face.
    pipe: (k, port, repeats) =>
      tell({ t: "pipe", n: k, port, repeats }, [port]),
    unpipe: (k) => tell({ t: "unpipe", n: k }),
    gesture: (gesture) => tell({ t: "gesture", n: ++n, gesture }),
    define: (kind, spec) =>
      new Promise((resolve) => {
        defining.push(resolve);
        tell({ t: "define", kind, spec });
      }),
    clock: (perfMs, regieS, rate) =>
      tell({ t: "clock", at: epoch(perfMs), regieS, rate }),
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
      for (const resolve of previewing.splice(0)) resolve(false);
      for (const resolve of defining.splice(0)) resolve("arrêté");
      tell({ t: "stop" });
      // Le Worker se ferme lui-même après avoir rendu ses images ; filet.
      setTimeout(() => worker.terminate(), 1000);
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
    ...(options.fps === undefined ? {} : { rate: options.fps }),
    ...(options.transition === undefined
      ? {}
      : { transition: options.transition }),
    ...(options.durationS === undefined
      ? {}
      : { durationS: options.durationS }),
    ...(options.stallS === undefined ? {} : { stallS: options.stallS }),
  };
  const webgl1 = options.webgl1 === true;
  /** Les défauts dits par le cœur ; l'écran PRÊT branché (la PRÊTE vient alors à pleine cadence). */
  const faults = new Map<string, Fault>();
  const sources = new Map<string, IImageSource>();
  /** Les transitions qu'on peut choisir : livrées, puis ajoutées. */
  const transitions = new Set(TRANSITIONS.keys());
  /** Les sources qui disent elles-mêmes leur santé : de quoi les débrancher. */
  const health = new Map<string, () => void>();
  /** La cause d'un défaut : la source est-elle suspendue par le navigateur (`IImageSource.suspended`) ? */
  const causeOf = (id: string): FaultCause | null =>
    faults.has(id) && sources.get(id)?.suspended?.() === true ? "hidden" : null;
  let previewShown = false;
  let state = initialState(options);
  /** La droite de régie lue par `now` (ms de `performance` ; NaN : le système), et celle qui attend l'état de son `rebase`. */
  let lineAt = Number.NaN;
  let lineS = 0;
  let lineRate = 1;
  let nextLine: readonly [number, number, number] | null = null;
  /** régie − contexte audio (s) ; NaN : inconnu. */
  let offset = Number.NaN;
  let outputs = 0;
  let pipes = 0;
  let closed = false;
  const listeners: {
    [K in keyof IMixerEvents]: Set<(value: IMixerEvents[K]) => void>;
  } = { state: new Set(), take: new Set(), armed: new Set(), fault: new Set() };
  /** Les abonnés de la page, et s'ils veulent les répétitions. */
  const feeds = new Map<(frame: VideoFrame, at: number) => void, boolean>();
  /** Ceux qui veulent les répétitions, comptés (pas de parcours à chaque image). */
  let repeatFeeds = 0;
  /** Voir `IMixer.now` : le cœur, dans un Worker, compte en ms d'époque ; sur place, en ms de la page. */
  const now = (): number =>
    Number.isNaN(lineAt)
      ? (engine.inWorker ? epoch(performance.now()) : performance.now()) / 1000
      : lineS + ((performance.now() - lineAt) / 1000) * lineRate;
  /**
   * Un geste armé part vers `id` dans moins de {@link WARM_MS} : elle est
   * voulue à pleine cadence — à sa case, son image sera fraîche.
   */
  const armedSoon = (id: string): boolean => {
    for (const a of state.armed)
      if (shows(state, a.to, id)) return a.atS - now() < WARM_MS / 1000;
    return false;
  };
  /** Voulue à pleine cadence : à l'antenne, dans un calque, montrée en PRÊT, ou sur le point d'y passer. */
  const wanted = (id: string): boolean =>
    onAir(state, id) ||
    (previewShown && shows(state, state.preview, id)) ||
    armedSoon(id);
  /** Les sources voulues ou PRÊTES au dernier état. */
  let awake = new Set<string>();
  /**
   * Une source qui devient voulue, ou PRÊTE, donne son image MAINTENANT (la
   * cible d'un geste armé tout proche aussi) : une source immobile (un écran
   * partagé fixe) ne rappelle sinon qu'au prochain changement, et l'écran
   * restait noir. `all` : toutes celles-là, l'antenne a changé.
   */
  const awaken = (all: boolean): void => {
    const was = awake;
    awake = new Set();
    for (const [id, source] of sources)
      if (wanted(id) || shows(state, state.preview, id)) {
        awake.add(id);
        if (all || !was.has(id)) source.refresh?.();
      }
  };
  const known = (id: string): boolean => sources.has(id);
  const wantNow = (joined = false): void => {
    if (!closed) engine.want(feeds.size > 0, repeatFeeds > 0, joined);
  };
  const io: IEngineIo = {
    state(s) {
      const was = state;
      state = s;
      if (nextLine !== null) {
        [lineAt, lineS, lineRate] = nextLine;
        nextLine = null;
      }
      awaken(s.program !== was.program);
      for (const l of listeners.state) l(s);
    },
    take(t) {
      for (const l of listeners.take) l(t);
    },
    armed(e) {
      for (const l of listeners.armed) l(e);
    },
    fault(id, fault) {
      if (fault === null) faults.delete(id);
      else faults.set(id, fault);
      const cause = causeOf(id);
      for (const l of listeners.fault) l({ id, fault, cause });
    },
    output(frame, at, repeat) {
      outputs++;
      let left = repeat ? repeatFeeds : feeds.size;
      if (closed || left === 0) {
        frame.close();
        return;
      }
      // Chaque abonné a SA image (il la ferme) ; l'original va au dernier.
      // Un seul abonné (l'enregistreur, le cas courant) : sans clone.
      for (const [feed, rep] of feeds)
        if (rep || !repeat) feed(--left === 0 ? frame : frame.clone(), at);
    },
  };

  /** L'image générée d'une source : le cœur la fait. */
  const generate = (id: string, g: IGeneratedImage): void => {
    if (g.type !== "countdown") {
      engine.generate(id, g);
      return;
    }
    // L'amorce : la cadence, et l'instant du 0 sur l'horloge du cœur —
    // pour PRÉPARER ses images à temps (leur case, elle, vient de `zeroS`).
    const t = performance.now();
    engine.generate(id, {
      ...g,
      fps: options.fps ?? 25,
      zeroAtMs: (engine.inWorker ? epoch(t) : t) + (g.zeroS - now()) * 1000,
    });
  };
  /**
   * Un contexte WebGL revenu n'a plus ses textures : une source immobile (une
   * `<video>` en pause, une mire) ne redonne rien d'elle-même, et l'antenne
   * restait noire (Chrome 159, mesuré le 2027-01-01).
   */
  const restored = (): void => {
    if (closed) return;
    for (const [id, { generated: g }] of sources)
      // Une amorce LANCÉE donne son chiffre suivant ; refaite, elle montrerait « 10 ».
      if (
        g !== undefined &&
        !(g.type === "countdown" && !Number.isNaN(g.zeroS))
      )
        generate(id, g);
    awaken(true);
  };
  /** Cesse d'écouter les canvas de la page (le cœur sur place). */
  const watching = new AbortController();
  const watchContext = (canvas: HTMLCanvasElement | OffscreenCanvas): void =>
    canvas.addEventListener("webglcontextrestored", restored, {
      signal: watching.signal,
    });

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
    link = await workerLink(
      target,
      core,
      webgl1,
      display !== undefined,
      io,
      restored,
    );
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
    const { localLink } = await import("./local");
    link = localLink(own, core, webgl1, own === display, io);
    watchContext(own);
  }
  const engine = link;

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
      subscribe(listener, opts) {
        const rep = opts?.repeats === true;
        if (feeds.has(listener)) return () => undefined;
        feeds.set(listener, rep);
        if (rep) repeatFeeds++;
        // Il reçoit l'image tenue : une antenne immobile (la mire) ne sort
        // sinon plus rien, et une prise lancée dessus restait sans image.
        wantNow(true);
        return () => {
          if (!feeds.delete(listener)) return;
          if (rep) repeatFeeds--;
          wantNow();
        };
      },
      pipe(port, opts) {
        if (closed) throw new MixerError("state");
        const k = ++pipes;
        engine.pipe(k, port, opts?.repeats === true);
        return () => {
          if (!closed) engine.unpipe(k);
        };
      },
    },
    get outputs() {
      return outputs;
    },
    add(id, source) {
      if (closed || state.scenes.has(id)) throw new MixerError("state");
      // Une image générée est faite à la taille de la sortie, en 4:2:0 :
      // des dimensions paires (`colorBars`, `GenerateError` `size`).
      if (
        source.generated !== undefined &&
        (width % 2 !== 0 || height % 2 !== 0)
      )
        throw new MixerError("unsupported");
      const previous = sources.get(id);
      // `start` refuse une source non « origin-clean » AVANT qu'elle n'entre
      // (une entrée déjà là garde alors sa source).
      let sentAt = -Infinity;
      source.start(
        (frame, at, contextS) => {
          if (closed || sources.get(id) !== source) {
            frame.close();
            return;
          }
          sentAt = performance.now();
          // L'instant du son devient un instant de régie (NaN sans l'un des deux).
          // Sans lui (une source vue maintenant) : rien de daté d'avance.
          engine.frame(
            id,
            frame,
            at,
            contextS === undefined ? undefined : contextS + offset,
          );
        },
        // Lu à chaque image : l'état reçu, sans copie ni allocation.
        () => wanted(id) || performance.now() - sentAt >= WARM_MS,
      );
      sources.set(id, source);
      // Une entrée déjà là change de source sans quitter l'antenne : sa
      // dernière image tient jusqu'à la première de la nouvelle (un zap).
      // Surveillée par le secours sauf un canvas et l'image d'un fichier :
      // immobiles sans être en défaut (un fichier en pause TIENT son image ;
      // sa panne, c'est son décodeur, dite par `video.failed`).
      health.get(id)?.();
      health.delete(id);
      if (previous === undefined)
        engine.add(
          id,
          source.kind !== "canvas" &&
            source.kind !== "container" &&
            source.kind !== "generated" &&
            source.health === undefined,
        );
      else previous.stop();
      // Une image générée : le cœur la fait ; une source qui en remplace une
      // ne la fait plus (avant ses images, sur le même fil de messages).
      const g = source.generated;
      if (g !== undefined) generate(id, g);
      else if (previous?.generated !== undefined) engine.generate(id, null);
      // Une source qui dit sa santé (un écran partagé) : son défaut vient
      // d'elle, pas du rythme de ses images.
      const off = source.health?.((f) => {
        if (
          !closed &&
          sources.get(id) === source &&
          f !== (faults.get(id) ?? null)
        )
          io.fault(id, f);
      });
      if (off !== undefined) health.set(id, off);
    },
    remove(id) {
      const source = sources.get(id);
      if (source === undefined) return;
      sources.delete(id);
      source.stop();
      if (source.generated !== undefined) engine.generate(id, null);
      health.get(id)?.();
      health.delete(id);
      if (faults.has(id)) io.fault(id, null);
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
    setLayers(layers) {
      const refusal = layersRefusal(layers, known, state.program);
      if (refusal === null) engine.gesture({ g: "layers", layers });
      return refusal;
    },
    compose(id, layers) {
      const refusal =
        id === "" || known(id)
          ? "id"
          : layersRefusal(layers ?? [], known, null);
      if (refusal === null) engine.gesture({ g: "compose", id, layers });
      return refusal;
    },
    setTransition(kind) {
      if (!transitions.has(kind)) throw new MixerError("transition");
      engine.gesture({ g: "transition", kind });
    },
    async addTransition(name, spec) {
      if (closed) throw new MixerError("state");
      const refusal = await engine.define(name, spec);
      if (refusal !== null)
        throw new MixerError("transition", { cause: new Error(refusal) });
      transitions.add(name);
    },
    arm: (name, gesture, at, opts = {}) =>
      engine.gesture({ g: "arm", name, gesture, atS: at, options: opts }),
    disarm: (name) => engine.gesture({ g: "disarm", name: name ?? null }),
    clock: (perfMs, regieS, rate, off = Number.NaN) => {
      if (closed) return;
      offset = off;
      // Même horloge (système, ou régie recalée) : adoptée d'un coup ; une
      // autre : à l'état de son `rebase`, qui suit (synchrone sur place).
      if (Number.isNaN(perfMs) === Number.isNaN(lineAt)) {
        lineAt = perfMs;
        lineS = regieS;
        lineRate = rate;
        nextLine = null;
      } else nextLine = [perfMs, regieS, rate];
      engine.clock(perfMs, regieS, rate);
    },
    setDuration(s) {
      if (!Number.isFinite(s) || s <= 0)
        throw new RangeError(`durée de transition invalide : ${String(s)}`);
      engine.gesture({ g: "duration", s });
    },
    get state() {
      return state;
    },
    now,
    tally: (id) => tallyIn(state, id),
    share: (id) => shareAt(state, id, now()),
    afvGain: (id) => afvGainAt(state, id, now()),
    fault: (id) => faults.get(id) ?? null,
    cause: causeOf,
    resting: (id) => sources.has(id) && !wanted(id),
    async showPreview(canvas) {
      if (closed) throw new MixerError("state");
      const ok = await engine.preview(canvas);
      if (canvas !== null && !engine.inWorker) watchContext(canvas);
      const shown = ok && canvas !== null;
      if (shown && !previewShown) awaken(true);
      previewShown = shown;
      return ok;
    },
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
      watching.abort();
      for (const s of sources.values()) s.stop();
      sources.clear();
      for (const off of health.values()) off();
      health.clear();
      feeds.clear();
      listeners.state.clear();
      listeners.take.clear();
      listeners.armed.clear();
      listeners.fault.clear();
      engine.stop();
    },
  };
  return mixer;
}
