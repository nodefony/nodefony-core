/**
 * Prendre les images d'une source du navigateur, datées sur l'horloge de la
 * page (`performance`, ms) — le dedans commun au mélangeur d'images
 * (`media/web/mixer`) et à l'enregistreur (`media/web/capture`, ADR
 * `0034-media-contrat.md`, D15 et D16).
 *
 * - une `<video>` : chaque image qu'elle MONTRE (`requestVideoFrameCallback`,
 *   WICG video-rvfc §2.2), ou, page cachée, son flux décodé
 *   (`captureStream()`, W3C Media Capture from DOM Elements §2, lu par
 *   `MediaStreamTrackProcessor`, W3C mediacapture-transform §3) ;
 * - un canvas : chaque image d'affichage (`requestAnimationFrame`) ;
 * - une piste vidéo (`MediaStreamTrack`) : son flux, là où la page a
 *   `MediaStreamTrackProcessor` (Chrome).
 *
 * Chaque image est une `VideoFrame` (W3C WebCodecs §9.4.2) que le
 * destinataire FERME. Aucun effet à l'import.
 */

/** Un saut d'instant de média au-delà duquel l'image repart de l'horloge observée (s). */
export const JUMP_S = 0.1;
/** Écart au-delà duquel une date d'image n'est pas sur l'horloge de la page (`shownAt`). */
export const SANE_CLOCK_MS = 1000;

/** `HTMLMediaElement.captureStream()` (W3C Media Capture from DOM Elements §2) : absent de `lib.dom`. */
export interface IStreamElement {
  captureStream(): MediaStream;
}
export const streamable = (
  el: HTMLVideoElement,
): el is HTMLVideoElement & IStreamElement =>
  "captureStream" in el && typeof el.captureStream === "function";

/**
 * `MediaStreamTrackProcessor` (W3C mediacapture-transform §3) : une piste en
 * flux de `VideoFrame`. La norme le réserve aux Workers ; Chrome l'expose
 * aussi à la page — c'est là qu'il sert ici.
 */
export interface ITrackProcessor {
  new (init: { track: MediaStreamTrack }): {
    readonly readable: ReadableStream<VideoFrame>;
  };
}
const isProcessor = (v: unknown): v is ITrackProcessor =>
  typeof v === "function";
export const trackProcessor = (): ITrackProcessor | null => {
  const ctor: unknown = Reflect.get(globalThis, "MediaStreamTrackProcessor");
  return isProcessor(ctor) ? ctor : null;
};

/** Ce qu'une source du navigateur donne d'images. */
export type FrameElement =
  HTMLVideoElement | HTMLCanvasElement | OffscreenCanvas;

/** Une `<video>` (et non un canvas) : elle seule a des images datées. */
export const isVideo = (el: FrameElement): el is HTMLVideoElement =>
  "videoWidth" in el;

/**
 * L'init d'une image tirée d'une `<video>` : sa taille AFFICHÉE
 * (`videoWidth` × `videoHeight`, HTML §4.8.11, rapport d'aspect des points
 * compris ; W3C WebCodecs §9.4.2 la laisse fixer). Safari 27.2 rend une image
 * d'une `<video>` anamorphosée SANS ce rapport (mesuré le 2026-12-13) : sans
 * elle, l'image sort écrasée. Un canvas : instant 0 (il n'a pas d'instant de
 * média).
 */
export const frameInit = (el: FrameElement): VideoFrameInit => {
  if (!isVideo(el)) return { timestamp: 0 };
  return el.videoWidth > 0 && el.videoHeight > 0
    ? { displayWidth: el.videoWidth, displayHeight: el.videoHeight }
    : {};
};

/**
 * L'instant de média (s) d'une image tirée d'une `<video>` : sa date
 * (`timestamp`, µs), sauf quand le navigateur n'en met pas une vraie —
 * l'instant du rappel d'image (`shown`, s) en tient lieu.
 * - Safari 27.2 date à 0 TOUTE image (fichier progressif, mesuré le
 *   2026-12-13 : 0, 0, 0… quand `mediaTime` dit 0,04, 0,08…) ;
 * - Firefox 162 y met des SECONDES entières (21, 21… 22, mesuré le
 *   2026-12-22 sur une `<video>` MSE, le 2027-01-01 sur un fichier) quand la
 *   norme veut des µs (W3C WebCodecs) : 24 images sur 25 passaient pour la même.
 *
 * Une date en µs n'est jamais sous l'instant en s, sauf à 0.
 */
export const mediaInstant = (timestamp: number, shown: number): number =>
  timestamp <= shown ? shown : timestamp / 1e6;

/**
 * Une image prise, passée en arguments (aucun objet alloué par image ; un
 * instant absent vaut `NaN`, un nombre comme les autres) :
 * - `frame` : l'image, que le destinataire FERME ;
 * - `at` : l'instant où elle est vue, horloge de la page (ms) ;
 * - `shown` : l'instant de média de l'image que la page MONTRAIT à `at` (s ;
 *   le rappel d'image le dit ; un rappel en retard trouve déjà la suivante) —
 *   NaN aussi quand il n'est pas sur la ligne des instants de `media` (à
 *   plus de {@link JUMP_S} : l'image prise date alors seule) ;
 * - `media` : l'instant de média de l'image prise (s), si la source en a un.
 */
export type FrameListener = (
  frame: VideoFrame,
  at: number,
  shown: number,
  media: number,
) => void;

export interface IFrameWatchOptions {
  /**
   * Comment une `<video>` donne ses images :
   * - `"display"` : chaque image AFFICHÉE — s'arrête page cachée ;
   * - `"stream"` : le flux décodé, qui CONTINUE page cachée, mais que Chrome
   *   échantillonne à son rythme ;
   * - `"auto"` (défaut là où la page a les deux) : l'affichage page visible,
   *   le flux page cachée (`visibilitychange`).
   */
  readonly mode?: "auto" | "stream" | "display";
  /**
   * Une image est-elle voulue maintenant ? Sinon, elle n'est même pas tirée
   * (une `VideoFrame` d'un canvas est une relecture du GPU dans Safari) ;
   * celle d'un flux, déjà faite, est fermée aussitôt. Absent : toutes.
   */
  readonly wants?: () => boolean;
}

export interface IFrameWatch {
  /** D'où viennent les images en ce moment. */
  readonly via: "display" | "stream" | null;
  stop(): void;
  /** L'image montrée maintenant, même déjà donnée (`display` seulement ; datée de maintenant). */
  refresh?(): void;
}

/**
 * L'instant d'affichage d'une image, sur l'horloge de la page : son
 * `expectedDisplayTime` (WICG video-rvfc §2.2), sinon `at`. Une date à plus
 * de {@link SANE_CLOCK_MS} de `at` n'est pas de cette horloge : Safari 27.2,
 * sur une `<video>` MSE, donne un `expectedDisplayTime` en retard de
 * 110 375 089 ms (mesuré le 2026-12-12).
 */
export const shownAt = (
  at: number,
  meta?: VideoFrameCallbackMetadata,
): number => {
  const expected = meta?.expectedDisplayTime;
  return expected !== undefined && Math.abs(expected - at) < SANE_CLOCK_MS
    ? expected
    : at;
};

/**
 * Ramène les instants de capture d'un flux sur la grille de sa cadence :
 * Chrome date une image du flux à sa CAPTURE (pas de 38,2 à 41,9 ms pour 40,
 * mesuré) ; la grille est estimée par petites touches, une image manquée
 * comptant pour deux pas.
 */
export function regularGrid(): (ts: number) => number {
  let lastTs = NaN;
  let grid = NaN;
  let period = NaN;
  return (ts) => {
    const step = ts - lastTs;
    if (!(step > 0)) {
      // Le premier, ou un instant qui ne progresse pas : la grille repart de lui.
      if (Number.isNaN(lastTs) || step < 0) grid = ts;
      lastTs = ts;
      return grid;
    }
    lastTs = ts;
    if (!(period > 0)) period = step;
    const k = Math.max(1, Math.round(step / period));
    if (k === 1 && Math.abs(step - period) < period / 4)
      period += (step - period) / 16;
    const predicted = grid + k * period;
    const error = ts - predicted;
    grid = Math.abs(error) < period / 2 ? predicted + error / 32 : ts;
    return grid;
  };
}

/**
 * La date d'une image d'une source à instants de média, sur une horloge
 * (s) : l'instant de média + un écart qui suit l'instant OBSERVÉ par petites
 * touches (1/32 de l'écart par image : moins d'1 ms pour une gigue de
 * 17 ms), et repart de lui sur un saut de plus de {@link JUMP_S}
 * (changement de chaîne, rattrapage du direct, recherche, reprise). Les
 * images gardent ainsi l'écart de leurs instants de média — régulier — et
 * l'ancrage de l'horloge.
 */
export function mediaDating(): (
  seen: number,
  shown: number,
  media: number,
) => number {
  let offset = NaN;
  return (seen, shown, media) => {
    const observed = seen - shown;
    const gap = observed - offset;
    offset = Math.abs(gap) < JUMP_S ? offset + gap / 32 : observed;
    return media + offset;
  };
}

/**
 * Suit les images d'une source jusqu'à `stop()`. Une `<video>` ne donne pas
 * deux fois la même image (même instant de média) ; un canvas en donne une
 * à chaque image d'affichage. Une image qu'on ne peut tirer (élément vidé
 * pendant un changement de source, canvas devenu non « origin-clean ») est
 * passée : la précédente tient chez le destinataire.
 */
export function watchFrames(
  el: FrameElement,
  onFrame: FrameListener,
  options: IFrameWatchOptions = {},
): IFrameWatch {
  const mode = options.mode ?? "auto";
  const wants = options.wants;
  const processor = mode === "display" ? null : trackProcessor();
  let stopped = false;
  let via: "display" | "stream" | null = null;
  let callback = 0;
  let raf = 0;
  let lastMedia = NaN;
  let lastPresented = NaN;
  let stream: MediaStream | null = null;
  let reader: ReadableStreamDefaultReader<VideoFrame> | null = null;
  let reading = 0;
  let onVisibility: (() => void) | null = null;

  const take = (shown: number, at: number, presented: number): void => {
    if (wants !== undefined && !wants()) return;
    let frame: VideoFrame;
    try {
      frame = new VideoFrame(el, frameInit(el));
    } catch {
      return;
    }
    if (!isVideo(el)) {
      onFrame(frame, at, NaN, NaN);
      return;
    }
    const stamped = frame.timestamp / 1e6;
    const media = mediaInstant(frame.timestamp, shown);
    if (media === lastMedia) {
      // Le même instant : la même image (un rappel en retard avait déjà
      // pris celle-ci) — sauf quand l'instant n'est que celui du RAPPEL
      // (l'image n'en porte pas) et que le navigateur compte une AUTRE image
      // (`presentedFrames`, WICG video-rvfc §2.1). Safari 27.2 laisse à 0
      // l'instant du rappel ET celui de l'image d'un flux sans dates
      // (`srcObject` d'un `canvas.captureStream()`, mesuré le 2026-12-22) :
      // la source n'a pas d'instant de média, chaque image est datée de
      // l'instant où elle est vue — au lieu d'une seule image à jamais.
      if (
        stamped !== 0 ||
        Number.isNaN(presented) ||
        presented === lastPresented
      ) {
        frame.close();
        return;
      }
      lastPresented = presented;
      onFrame(frame, at, NaN, NaN);
      return;
    }
    lastMedia = media;
    lastPresented = presented;
    // L'instant du rappel ne vaut que sur la ligne des instants de l'image.
    // Safari 27.2 date l'image d'un flux en direct (`srcObject` d'une piste
    // de visio, d'une webcam) sur l'horloge de la MACHINE (760 012 s, mesuré
    // le 2026-12-22) quand son rappel dit 0 : daté de l'écart des deux,
    // l'image partait des JOURS dans le futur, et l'antenne se figeait sans
    // défaut dès qu'on la quittait.
    onFrame(frame, at, Math.abs(media - shown) < JUMP_S ? shown : NaN, media);
  };

  const ask = (): void => {
    if (isVideo(el)) callback = el.requestVideoFrameCallback(onShown);
    else raf = requestAnimationFrame(onShown);
  };
  const onShown = (at: number, meta?: VideoFrameCallbackMetadata): void => {
    if (stopped) return;
    ask();
    if (meta === undefined) take(NaN, at, NaN);
    else take(meta.mediaTime, shownAt(at, meta), meta.presentedFrames);
  };

  const follow = (
    video: HTMLVideoElement & IStreamElement,
    make: ITrackProcessor,
  ): void => {
    const captured = video.captureStream();
    stream = captured;
    let seen = NaN;
    const read = (track: MediaStreamTrack): void => {
      const generation = ++reading;
      const regular = regularGrid();
      void reader?.cancel().catch(() => undefined);
      const r = new make({ track }).readable.getReader();
      reader = r;
      const pump = async (): Promise<void> => {
        for (;;) {
          const { value, done } = await r.read();
          if (done) return;
          if (generation !== reading) {
            value.close();
            return;
          }
          // Le flux redonne la MÊME image tant que la `<video>` n'avance pas.
          const t = video.currentTime;
          if (t === seen || (wants !== undefined && !wants())) {
            value.close();
            continue;
          }
          seen = t;
          onFrame(
            value,
            performance.now(),
            NaN,
            regular(value.timestamp / 1e6),
          );
        }
      };
      pump().catch(() => undefined);
    };
    captured.addEventListener("addtrack", (e: MediaStreamTrackEvent) => {
      if (stream !== captured) return;
      if (e.track.kind === "video") read(e.track);
      else e.track.stop();
    });
    for (const t of captured.getAudioTracks()) t.stop();
    const first = captured.getVideoTracks().at(0);
    if (first !== undefined) read(first);
  };
  const unfollow = (): void => {
    reading++;
    void reader?.cancel().catch(() => undefined);
    reader = null;
    for (const t of stream?.getTracks() ?? []) t.stop();
    stream = null;
  };

  if (isVideo(el) && processor !== null && streamable(el)) {
    if (mode === "stream") {
      via = "stream";
      follow(el, processor);
    } else {
      const pick = (): void => {
        if (stopped) return;
        el.cancelVideoFrameCallback(callback);
        unfollow();
        if (document.visibilityState === "hidden") {
          via = "stream";
          follow(el, processor);
        } else {
          via = "display";
          ask();
        }
      };
      onVisibility = pick;
      document.addEventListener("visibilitychange", pick);
      pick();
    }
  } else {
    via = isVideo(el) ? "display" : null;
    ask();
  }

  return {
    get via() {
      return via;
    },
    refresh() {
      if (stopped || via !== "display" || !isVideo(el)) return;
      if (el.readyState < 2 || (wants !== undefined && !wants())) return;
      let frame: VideoFrame;
      try {
        frame = new VideoFrame(el, frameInit(el));
      } catch {
        return;
      }
      // Sans instant de média : le destinataire la date de maintenant.
      onFrame(frame, performance.now(), NaN, NaN);
    },
    stop() {
      if (stopped) return;
      stopped = true;
      if (isVideo(el)) el.cancelVideoFrameCallback(callback);
      cancelAnimationFrame(raf);
      unfollow();
      if (onVisibility !== null)
        document.removeEventListener("visibilitychange", onVisibility);
      onVisibility = null;
      via = null;
    },
  };
}

/**
 * Suit les images d'une piste vidéo (webcam, partage d'écran, visio) par
 * `MediaStreamTrackProcessor` dans la page ; `null` là où la page ne l'a
 * pas (le destinataire passe alors par une `<video>` qui la montre). Chaque
 * image est datée à sa lecture, son `timestamp` ramené sur la grille de sa
 * cadence tenant lieu d'instant de média.
 */
export function watchTrack(
  track: MediaStreamTrack,
  onFrame: FrameListener,
  wants?: () => boolean,
): IFrameWatch | null {
  const make = trackProcessor();
  if (make === null) return null;
  const r = new make({ track }).readable.getReader();
  const regular = regularGrid();
  let stopped = false;
  const pump = async (): Promise<void> => {
    for (;;) {
      const { value, done } = await r.read();
      if (done) return;
      if (stopped) {
        value.close();
        return;
      }
      if (wants !== undefined && !wants()) {
        value.close();
        continue;
      }
      onFrame(value, performance.now(), NaN, regular(value.timestamp / 1e6));
    }
  };
  pump().catch(() => undefined);
  return {
    get via() {
      return stopped ? null : "stream";
    },
    stop() {
      stopped = true;
      void r.cancel().catch(() => undefined);
    },
  };
}

/**
 * Un flux d'images toutes faites — la sortie d'un mélangeur — tel que
 * l'enregistreur (`createMp4Capture`, `video`) le lit : sa taille, et chaque
 * image datée sur l'horloge de la page (ms), que l'abonné FERME.
 */
export interface IFrameFeed {
  /** Largeur des images, en pixels. */
  readonly width: number;
  /** Hauteur des images, en pixels. */
  readonly height: number;
  /** S'abonne aux images ; rend de quoi se désabonner. */
  subscribe(
    listener: (frame: VideoFrame, at: number) => void,
    options?: IFeedOptions,
  ): () => void;
  /**
   * Les images envoyées DROIT au fil qui tient l'autre bout de `port` (un
   * Worker d'encodage), sans passer par la page : moins de latence, et le
   * fil de la page — occupé par l'interface — n'est plus sur le chemin.
   * Protocole : {@link pipeSender} / {@link pipeReceiver} ; les dates y sont
   * en ms depuis l'époque Unix (`performance.timeOrigin + now()`), la seule
   * horloge que deux fils partagent. Rend de quoi arrêter. Absent : la
   * source ne sait faire que `subscribe`.
   */
  pipe?(port: MessagePort, options?: IFeedOptions): () => void;
}

/** Ce qu'un lecteur d'un flux d'images en veut. */
export interface IFeedOptions {
  /**
   * Les images RÉPÉTÉES (une case sans image neuve comblée par la dernière,
   * ADR D18) : faux par défaut — un enregistreur n'en a pas besoin, la durée
   * de l'image précédente s'allonge d'elle-même (`trun`, ISO/IEC 14496-12),
   * sans rien encoder ni envoyer. Vrai : une sortie à cadence fixe (un bus
   * vidéo, un fichier à cadence constante).
   */
  readonly repeats?: boolean | undefined;
}

/**
 * Images envoyées par un canal sans accusé de réception, au plus. L'accusé
 * part aussitôt, mais Safari 27.2 ne le remet à un Worker chargé qu'après ses
 * autres messages, jusqu'à 1 s plus tard : à 3, une prise d'une composition y
 * perdait 4 à 18 images en 11 s ; à 6, aucune (4 passages sur 4, banc
 * `composition`, 2026-12-31). L'encodeur en garde 12 : ce n'est pas lui qu'on
 * protège ici, mais un fil d'en face bloqué.
 */
export const PIPE_IN_FLIGHT = 6;

/** Ce qui passe dans un canal d'images (`IFrameFeed.pipe`). */
type PipeMessage =
  | {
      readonly t: "frame";
      readonly frame: VideoFrame;
      readonly at: number;
      /** Images fermées par l'envoyeur jusqu'ici (le fil d'en face en retard). */
      readonly dropped: number;
    }
  | { readonly t: "took" };

/** Un message du canal (le seul contrôle : il vient de notre propre fil). */
const isPipeMessage = (v: unknown): v is PipeMessage =>
  typeof v === "object" && v !== null && "t" in v;

/**
 * Le bout qui ENVOIE : chaque image TRANSFÉRÉE (la poignée passe, pas les
 * points). Au-delà de {@link PIPE_IN_FLIGHT} images sans accusé, le fil d'en
 * face est en retard : l'image est fermée ici (`dropped`) plutôt qu'empilée.
 */
export interface IPipeSender {
  /** Envoie (ou ferme) l'image ; `at` en ms depuis l'époque Unix. Rend vrai si elle est partie. */
  send(frame: VideoFrame, at: number): boolean;
  readonly dropped: number;
  close(): void;
}

export function pipeSender(port: MessagePort): IPipeSender {
  let inFlight = 0;
  let dropped = 0;
  let closed = false;
  const onMessage = (e: MessageEvent<unknown>): void => {
    if (isPipeMessage(e.data) && e.data.t === "took" && inFlight > 0)
      inFlight--;
  };
  port.addEventListener("message", onMessage);
  port.start();
  return {
    send(frame, at) {
      if (closed || inFlight >= PIPE_IN_FLIGHT) {
        if (!closed) dropped++;
        frame.close();
        return false;
      }
      inFlight++;
      const message: PipeMessage = { t: "frame", frame, at, dropped };
      port.postMessage(message, [frame]);
      return true;
    },
    get dropped() {
      return dropped;
    },
    close() {
      if (closed) return;
      closed = true;
      port.removeEventListener("message", onMessage);
      port.close();
    },
  };
}

/**
 * Le bout qui REÇOIT : `onFrame` reçoit chaque image (il la FERME), sa
 * date (ms depuis l'époque Unix) et les images que l'envoyeur a dû fermer
 * jusqu'ici ; l'accusé part aussitôt. Rend de quoi
 * fermer le canal (les images encore en route sont alors perdues pour lui :
 * un canal fermé ne délivre plus rien).
 */
export function pipeReceiver(
  port: MessagePort,
  onFrame: (frame: VideoFrame, at: number, dropped: number) => void,
): () => void {
  const took: PipeMessage = { t: "took" };
  const onMessage = (e: MessageEvent<unknown>): void => {
    const m = e.data;
    if (!isPipeMessage(m) || m.t !== "frame") return;
    port.postMessage(took);
    onFrame(m.frame, m.at, m.dropped);
  };
  port.addEventListener("message", onMessage);
  port.start();
  return () => {
    port.removeEventListener("message", onMessage);
    port.close();
  };
}
