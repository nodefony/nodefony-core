/**
 * `createPlayer` — le moteur de lecture (ADR `0035-media-lecteur-generique.md`, D0, D1,
 * D4) : il porte toute l'intelligence de lecture, sans framework.
 *
 * - **Choix du moteur**, par la capacité (D1) : hls.js (chargé à la demande)
 *   dès que MSE ou MMS est là (`Hls.isSupported()`), le HLS natif de
 *   l'élément seulement sans eux ; jamais d'après le nom du navigateur.
 * - **Capacité PAFF** déclarée au serveur sur l'URL du manifeste (`paff=`,
 *   contrat § d), mesurée par `probePaff`, jamais déduite du navigateur.
 * - **Déplacements** : sur une source à segment réparé (`entry`), un lecteur
 *   neuf qui part de l'instant visé ; ailleurs, `currentTime`.
 * - **Pistes son** : changées à chaud dans le moteur en cours (D5) ; la
 *   langue retenue vaut aussi pour les relances suivantes.
 * - **Reprises bornées** : `retries` relances (5 par défaut, `Infinity` pour
 *   un kiosque sans personne devant), attente de 1 s × n plafonnée à 30 s,
 *   puis une erreur codée. Un `decode` avant toute image de la source n'a
 *   droit qu'à une relance (le segment suivant) : un flux que le navigateur
 *   ne sait pas décoder (PAFF dans Chrome) ne se décode pas mieux au
 *   cinquième essai — mesuré : 28 s d'attente pour rien sur un enregistrement.
 * - **Chien de garde** (D4) : aucune image en `firstFrameMs` (10 s), ou la
 *   lecture demandée qui n'avance plus pendant `stallMs` (15 s) — ni le temps
 *   ni les images —, ou qui ne fait que sauter sans jouer (`progress.ts`), ou
 *   le temps qui avance sans image (flux muet) : relance. Le compte des
 *   relances ne revient à zéro qu'après `STEADY_MS` de lecture réelle : une
 *   image par essai ne doit pas donner une boucle sans fin.
 *
 * - **Retour du réseau ou de la page** : une relance en attente part tout de
 *   suite (`online`, `pageshow` d'une page gardée en mémoire, onglet revenu
 *   visible) ; une erreur survenue hors ligne est effacée par `online`. Une
 *   vidéo mise en pause le reste.
 *
 * La console son (`createPlayerAudio`) et le désentrelaceur (`deinterlace`)
 * ne sont pas importés ici (budget, garde 3) : l'application les branche par
 * `attach`.
 */
import { isHlsSource, manifestUrl } from "./contract";
import { createFileEngine } from "./engines/file";
import type { IFileTextModule } from "./engines/file";
import { createHlsEngine, loadHls } from "./engines/hlsjs";
import type { HlsAttach, HlsClass, HlsSettings } from "./engines/hlsjs";
import { createNativeEngine } from "./engines/native";
import type { IEngineHost, IStreamEngine } from "./StreamEngine";
import { PlaybackProgress } from "./progress";
import type {
  IPlayerAudioTrack,
  IPlayerEvents,
  IPlayerLevel,
  IPlayerSource,
  IPlayerState,
  IPlayerTextTrack,
  IPlayerTimeline,
  PaffCapability,
  PlayerEmptyingReason,
  PlayerEngineKind,
  PlayerPhase,
  PlayerStage,
} from "./types";
import { PlayerError } from "./types";

/**
 * Une horloge, remplaçable par les tests.
 * @internal
 */
export interface IPlayerClock {
  /** Maintenant, en ms. */
  now(): number;
  /** Programme `run` dans `ms` ; rend de quoi l'annuler. */
  schedule(run: () => void, ms: number): () => void;
}

/** Ce que l'application branche sur la `<video>` (désentrelaceur, console son). */
export type PlayerAttach = (
  video: HTMLVideoElement,
  engine: PlayerEngineKind,
) => { stop(): void } | null;

/** Ce qu'il faut à {@link createPlayer} ; seule `source` est requise. */
export interface IPlayerOptions {
  /**
   * Quoi lire. Fixe : pour en changer, détruire le lecteur et en refaire un.
   */
  readonly source: IPlayerSource;
  /** Capacité PAFF déclarée au serveur ; absente : le serveur choisit seul. */
  readonly paff?: PaffCapability | undefined;
  /**
   * Forcer un moteur ; `auto` par défaut : pour un HLS (`isHlsSource`),
   * hls.js si MSE ou MMS est là, le HLS natif sinon ; pour un fichier,
   * `file`. `native` pour une source que seul le natif sait lire.
   */
  readonly engine?: "auto" | PlayerEngineKind | undefined;
  /** Langue son préférée (`fr`, `qaa`…), prise dès le départ. */
  readonly audioLang?: string | undefined;
  /**
   * Sous-titres montrés d'office (id ou langue, `fra`…). Sans ce choix (ni
   * `setTextTrack`) : ceux que la source marque par défaut — la piste activée
   * (`tkhd`, ISO/IEC 14496-12 §8.3.2) d'un fichier ; aucun sinon.
   */
  readonly textLang?: string | undefined;
  /** Lire les sous-titres d'un fichier (moteur `file`) ; `true` par défaut. */
  readonly texts?: boolean | undefined;
  /**
   * Charger autrement le module des sous-titres d'un fichier.
   * @internal
   */
  readonly loadFileTexts?: (() => Promise<IFileTextModule>) | undefined;
  /** Lancer la lecture dès le chargement ; `true` par défaut. */
  readonly autoplay?: boolean | undefined;
  /**
   * Différé du direct, en secondes ; 0 par défaut. Pendant une pause, le
   * moteur continue de charger la suite jusqu'à cette durée, et la reprise
   * repart où l'image s'était arrêtée ; au-delà, retour au direct. Mémoire :
   * le débit × la durée (HD : ~1 Mo/s). Moteur hls.js seulement — le HLS
   * natif (Safari) garde sa propre politique.
   */
  readonly timeshift?: number | undefined;
  /** Relances avant l'erreur définitive ; 5 par défaut, `Infinity` pour un kiosque. */
  readonly retries?: number | undefined;
  /** Délai de la première image, en ms ; 10 000 par défaut. */
  readonly firstFrameMs?: number | undefined;
  /** Lecture demandée qui n'avance plus, en ms ; 15 000 par défaut. */
  readonly stallMs?: number | undefined;
  /** Charger hls.js autrement (autre version, autre découpage) ; `import("hls.js")` par défaut. */
  readonly loadHls?: (() => Promise<HlsClass>) | undefined;
  /** Réglages hls.js de l'application (latence du direct, tampons, politiques de chargement). */
  readonly hlsConfig?: HlsSettings | undefined;
  /**
   * Images montrées par l'application quand l'image ne vient pas de la
   * `<video>` (décodeur logiciel : la `<video>` ne reçoit que le son). Ce
   * compteur, qui ne fait que croître, remplace celui de la vidéo pour la
   * première image et pour le chien de garde (D4) ; `null` : inconnu.
   */
  readonly frames?: (() => number | null) | undefined;
  /** Branchement sur chaque instance hls.js (moteur hls.js seulement), débranché à sa destruction. */
  readonly hlsAttach?: HlsAttach | undefined;
  /** Branchements sur la `<video>`, arrêtés par `destroy`. */
  readonly attach?: readonly PlayerAttach[] | undefined;
  /** @internal */
  readonly clock?: IPlayerClock | undefined;
}

/**
 * Un lecteur en service : ses commandes, son état observable et ses événements.
 */
export interface IPlayer {
  /** L'élément reçu. */
  readonly video: HTMLVideoElement;
  /** L'état courant ; pour suivre ses changements, `subscribe`. */
  readonly state: IPlayerState;
  /**
   * Lit. Rejetée si le navigateur refuse (lecture avec son hors d'un geste).
   */
  play(): Promise<void>;
  /** Met en pause ; un direct garde la suite selon `timeshift`. */
  pause(): void;
  /** Se déplacer à `t` secondes. */
  seek(t: number): void;
  /** Revenir au bord du direct. */
  seekToLive(): void;
  /**
   * En direct, pause longue : cesse de charger, la dernière image reste
   * (le serveur peut libérer la source). `reload()` reprend ; une lecture
   * relancée sans `reload()` est rattrapée par le chien de garde.
   */
  suspend(): void;
  /**
   * Choisir une piste son, par `id` ou par langue : bascule à chaud, sans
   * relance. `null` : plus de langue préférée au prochain chargement ; la
   * piste jouée reste.
   */
  setAudioTrack(idOrLang: string | null): void;
  /**
   * Garder une qualité, par son rang dans `levels` ; `null` : au débit. Sans
   * coupure ; gardée par `reload()` et les relances.
   */
  setLevel(rank: number | null): void;
  /** Choisir les sous-titres montrés, par `id` ou par langue ; `null` : aucun. */
  setTextTrack(idOrLang: string | null): void;
  /** Relancer, compteur de relances à zéro (« Réessayer »). */
  reload(): void;
  /** Observe l'état ; appelé tout de suite avec l'état courant. */
  subscribe(listener: (state: IPlayerState) => void): () => void;
  /** Écoute un événement ; rend de quoi se désabonner. */
  on<K extends keyof IPlayerEvents>(
    type: K,
    listener: (event: IPlayerEvents[K]) => void,
  ): () => void;
  /** Arrête tout, débranche `attach` et vide la `<video>`. Définitif. */
  destroy(): void;
}

const RETRIES = 5;
/** Relances d'un `decode` avant toute image de la source : le segment suivant, une fois. */
const BLIND_DECODE_RETRIES = 1;
const FIRST_FRAME_MS = 10_000;
const STALL_MS = 15_000;
const MAX_RETRY_DELAY_MS = 30_000;
/** En deçà, une attente ne s'affiche pas (Safari repasse par `waiting` 25 à 430 ms juste après `playing`). */
const WAITING_MS = 300;
const TICK_MS = 1000;
/** Au-delà (ms), le minuteur dormait (veille, onglet gelé) : ce temps ne compte pas. */
const MAX_TICK_MS = 3000;
/** Lecture réelle (ms) après laquelle une panne est une autre panne. */
const STEADY_MS = 30_000;
/** Lectures perdues redemandées, par chargement. */
const MAX_REPLAYS = 3;
/** Une `MediaError` dont le moteur ne fait rien au-delà : relance (jamais d'attente sans fin). */
const MEDIA_ERROR_GRACE_MS = 2000;
/** `HTMLMediaElement.HAVE_CURRENT_DATA`, en clair : la constante n'existe pas sans DOM. */
const HAVE_CURRENT_DATA = 2;
const HAVE_FUTURE_DATA = 3;
/** Écart toléré entre la position lue et l'instant visé, pendant un déplacement. */
const SEEK_SLACK_S = 2;
const VIDEO_EVENTS = [
  "timeupdate",
  "durationchange",
  "loadeddata",
  "play",
  "pause",
  "playing",
  "waiting",
  "ended",
] as const;

const SYSTEM_CLOCK: IPlayerClock = {
  now: () => performance.now(),
  schedule(run, ms) {
    const handle = setTimeout(run, ms);
    return () => clearTimeout(handle);
  },
};

/** Images décodées depuis le dernier chargement ; `null` si le navigateur ne le dit pas. */
function decodedFrames(video: HTMLVideoElement): number | null {
  return typeof video.getVideoPlaybackQuality === "function"
    ? video.getVideoPlaybackQuality().totalVideoFrames
    : null;
}

/** Le navigateur se sait hors ligne (HTML, `navigator.onLine` : seul `false` est sûr). */
function offline(): boolean {
  return (
    "navigator" in globalThis && "onLine" in navigator && !navigator.onLine
  );
}

/** Onglet caché : Chrome y suspend le décodage de l'image, le son continue. */
function hidden(): boolean {
  return "document" in globalThis && document.visibilityState === "hidden";
}

/**
 * Lit une source HLS ou un fichier dans `video`, avec choix du moteur, reprises
 * et chien de garde.
 * ```ts
 * const player = createPlayer(video, { source: { url: "/live/index.m3u8", live: true } });
 * player.on("error", ({ reason }) => show(reason));
 * player.destroy();
 * ```
 */
export function createPlayer(
  video: HTMLVideoElement,
  options: IPlayerOptions,
): IPlayer {
  const { source } = options;
  const clock = options.clock ?? SYSTEM_CLOCK;
  const retries = options.retries ?? RETRIES;
  const firstFrameMs = options.firstFrameMs ?? FIRST_FRAME_MS;
  const stallMs = options.stallMs ?? STALL_MS;

  let engine: IStreamEngine | null = null;
  let destroyed = false;
  let wantPlay = options.autoplay ?? true;
  /** Lectures redemandées depuis le chargement (cf `tick`). */
  let replays = 0;
  let audioLang = options.audioLang ?? null;
  /** La qualité gardée d'un chargement à l'autre ; `null` : au débit. */
  let level: number | null = null;
  /** `undefined` : aucun choix, la source décide (cf `textLang`). */
  let textLang: string | null | undefined = options.textLang;
  const attached: { stop(): void }[] = [];

  // Le chargement en cours.
  let loadToken = 0;
  let loadAt = 0;
  let firstFrame = false;
  let frameBudget = firstFrameMs;
  let lastTick = 0;
  let lastTime = -1;
  let lastFrames = -1;
  let stillMs = 0;
  let blindMs = 0;
  const progress = new PlaybackProgress(stallMs);
  let waitingSince: number | null = null;
  let mediaErrorMs = 0;
  let seekTarget: number | null = null;

  // L'état publié.
  let tracks: readonly IPlayerAudioTrack[] = [];
  let selected: string | null = null;
  let texts: readonly IPlayerTextTrack[] = [];
  let shownText: string | null = null;
  let levels: readonly IPlayerLevel[] = [];
  let attempt = 0;
  /** Une image a été décodée sur cette source, à un chargement ou un autre. */
  let everDecoded = false;
  let firstFrameMsSeen: number | null = null;
  const EMPTY_TIMELINE: IPlayerTimeline = {
    manifestMs: null,
    segmentMs: null,
    bufferedMs: null,
    firstFrameMs: null,
  };
  /** La chronologie du chargement en cours. */
  let timeline: IPlayerTimeline = EMPTY_TIMELINE;
  const STAGE_FIELD = {
    manifest: "manifestMs",
    segment: "segmentMs",
    buffered: "bufferedMs",
  } as const satisfies Record<PlayerStage, keyof IPlayerTimeline>;
  let error: PlayerError | null = null;
  /** L'erreur définitive est venue hors ligne : le retour du réseau l'efface. */
  let failedOffline = false;

  // Minuteurs.
  let cancelRetry: (() => void) | null = null;
  /** Où repart la relance en attente. */
  let retryAt = -1;
  let cancelWaiting: (() => void) | null = null;
  let cancelTick: (() => void) | null = null;

  const subscribers = new Set<(state: IPlayerState) => void>();
  const listeners: {
    [K in keyof IPlayerEvents]: Set<(event: IPlayerEvents[K]) => void>;
  } = {
    error: new Set(),
    retry: new Set(),
    emptying: new Set(),
    firstframe: new Set(),
  };

  const phase = (): PlayerPhase => {
    if (error !== null) return "error";
    if (cancelRetry !== null) return "retrying";
    if (!firstFrame) return "loading";
    if (video.ended) return "ended";
    if (video.paused) return "paused";
    if (waitingSince !== null && clock.now() - waitingSince >= WAITING_MS)
      return "waiting";
    return "playing";
  };
  const snapshot = (): IPlayerState => ({
    phase: phase(),
    engine: engine?.kind ?? null,
    live: source.live,
    currentTime: seekTarget ?? video.currentTime,
    duration: Number.isNaN(video.duration) ? 0 : video.duration,
    paused: video.paused,
    audioTracks: tracks,
    audioTrack: selected,
    textTracks: texts,
    textTrack: shownText,
    levels,
    latency: source.live ? (engine?.latency() ?? null) : null,
    bitrate: engine?.bitrate() ?? null,
    attempt,
    firstFrameMs: firstFrameMsSeen,
    timeline,
    error,
  });
  const notify = (): void => {
    if (destroyed) return;
    const state = snapshot();
    for (const fn of subscribers) fn(state);
  };
  const emit = <K extends keyof IPlayerEvents>(
    type: K,
    event: IPlayerEvents[K],
  ): void => {
    for (const fn of listeners[type]) fn(event);
  };

  /** La vidéo va être vidée : l'annoncer tant que son image se lit encore (D6). */
  const emptying = (reason: PlayerEmptyingReason): void => {
    if (engine !== null && video.readyState >= HAVE_CURRENT_DATA)
      emit("emptying", { reason });
  };

  const stopRetry = (): void => {
    cancelRetry?.();
    cancelRetry = null;
  };
  const stopWaiting = (): void => {
    cancelWaiting?.();
    cancelWaiting = null;
    waitingSince = null;
  };

  const markFirstFrame = (token: number): void => {
    if (token !== loadToken || firstFrame || destroyed) return;
    firstFrame = true;
    everDecoded = true;
    firstFrameMsSeen = Math.round(clock.now() - loadAt);
    timeline = { ...timeline, firstFrameMs: firstFrameMsSeen };
    emit("firstframe", { ms: firstFrameMsSeen, timeline });
    notify();
  };
  /** Une image décodée depuis le chargement ? La retient ; rend `firstFrame`. */
  /** Le compteur d'images : celui de l'application (`frames`), sinon celui de la `<video>`. */
  const shownFrames = (): number | null =>
    options.frames === undefined ? decodedFrames(video) : options.frames();
  /** Le compteur au chargement : celui de l'application ne repart pas de zéro. */
  let framesAtLoad = 0;
  const checkFirstFrame = (): boolean => {
    if (firstFrame) return true;
    const frames = shownFrames();
    if (
      frames !== null &&
      frames > framesAtLoad &&
      video.readyState >= HAVE_CURRENT_DATA
    )
      markFirstFrame(loadToken);
    return firstFrame;
  };

  const start = (at: number): void => {
    if (engine === null || destroyed) return;
    loadToken++;
    firstFrame = false;
    framesAtLoad = options.frames?.() ?? 0;
    frameBudget = firstFrameMs;
    loadAt = lastTick = clock.now();
    timeline = EMPTY_TIMELINE;
    mediaErrorMs = 0;
    lastTime = lastFrames = -1;
    stillMs = blindMs = 0;
    progress.restart();
    replays = 0;
    stopWaiting();
    emptying("load");
    engine.load({
      url:
        engine.kind === "file"
          ? source.url
          : manifestUrl(source.url, options.paff),
      startS: at,
      entry: source.entry === true && engine.kind === "hlsjs",
      audioLang,
      level,
      text: textLang,
      timeshift: source.live ? Math.max(0, options.timeshift ?? 0) : 0,
    });
    const token = loadToken;
    if (
      options.frames === undefined &&
      typeof video.requestVideoFrameCallback === "function"
    )
      video.requestVideoFrameCallback(() => markFirstFrame(token));
    if (wantPlay) video.play().catch(() => undefined);
    notify();
  };

  /** Où reprendre : le bord du direct, ou la position (le segment suivant si l'arrivée a été refusée). */
  const resumePoint = (cause: PlayerError): number => {
    if (source.live || engine === null) return -1;
    const t = seekTarget ?? video.currentTime;
    if (cause.reason === "decode" && source.entry === true)
      return engine.nextSegment(t) ?? t;
    return t;
  };

  /** La relance en attente, maintenant ; sans relance en attente, rien. */
  const retryNow = (): void => {
    if (cancelRetry === null) return;
    stopRetry();
    start(retryAt);
  };

  const fault = (cause: PlayerError): void => {
    if (destroyed || error !== null || cancelRetry !== null) return;
    const allowed =
      cause.reason === "decode" && !everDecoded
        ? Math.min(retries, BLIND_DECODE_RETRIES)
        : retries;
    if (cause.reason === "unsupported" || attempt >= allowed) {
      error = cause;
      failedOffline = offline();
      emptying("error");
      engine?.unload();
      emit("error", cause);
      notify();
      return;
    }
    attempt++;
    const delayMs = Math.min(MAX_RETRY_DELAY_MS, 1000 * attempt);
    const at = resumePoint(cause);
    if (at > 0) seekTarget = at;
    retryAt = at;
    emptying("retry");
    engine?.unload();
    cancelRetry = clock.schedule(retryNow, delayMs);
    emit("retry", { attempt, delayMs, cause });
    notify();
  };

  /** Le chien de garde (D4), une fois par seconde. */
  const tick = (): void => {
    cancelTick = clock.schedule(tick, TICK_MS);
    const now = clock.now();
    const elapsed = now - lastTick;
    lastTick = now;
    const asleep = elapsed > MAX_TICK_MS;
    const dt = asleep ? 0 : elapsed;
    if (engine === null || error !== null || cancelRetry !== null) return;
    // Filet sous tout moteur : une vidéo en erreur est en pause, aucun autre
    // délai ne court plus pour elle.
    if (video.error === null) mediaErrorMs = 0;
    else if ((mediaErrorMs += dt) >= MEDIA_ERROR_GRACE_MS) {
      fault(
        new PlayerError(
          "decode",
          "la vidéo est en erreur",
          `media:${video.error.code}`,
        ),
      );
      return;
    }
    // Lecture voulue, données là, et vidéo pourtant en pause sans que personne
    // l'ait demandé : le premier `play()` s'est perdu (un chargement qui le
    // suit l'annule sans évènement, HTML § media element load algorithm).
    // Redemandée, sans insister : un refus du navigateur reste un refus.
    // Muette et page cachée, rien ne s'est perdu : le navigateur la suspend
    // pour économiser l'énergie. La relancer la ferait jouer un instant, et
    // ceux qui écoutent la croiraient repartie : elle attend le retour.
    if (
      wantPlay &&
      video.paused &&
      !video.ended &&
      video.readyState >= HAVE_CURRENT_DATA &&
      replays < MAX_REPLAYS &&
      !(video.muted && hidden())
    ) {
      replays++;
      video.play().catch(() => undefined);
    }
    const playing = !video.paused && !video.ended;
    const frames = shownFrames();
    if (!firstFrame) {
      if (checkFirstFrame() || !playing || hidden()) return;
      frameBudget -= dt;
      if (frameBudget <= 0)
        fault(
          new PlayerError(
            "no-picture",
            `aucune image en ${firstFrameMs} ms`,
            "first-frame",
          ),
        );
      return;
    }
    const step = video.currentTime - lastTime;
    const drawn = frames === null ? null : frames - lastFrames;
    const moved = step !== 0;
    const drew = drawn !== null && drawn !== 0;
    lastTime = video.currentTime;
    lastFrames = frames ?? -1;
    if (!playing || asleep || hidden() || video.playbackRate === 0) {
      stillMs = blindMs = 0;
      progress.forget();
      return;
    }
    // Une VOD qui attend ses données n'est pas en panne : le gel complet la juge.
    const judged = source.live || video.readyState >= HAVE_FUTURE_DATA;
    const jumping =
      judged &&
      progress.add({ dt, moved: step, rate: video.playbackRate, drawn });
    if (progress.playedMs >= STEADY_MS) attempt = 0;
    stillMs = moved || drew ? 0 : stillMs + dt;
    if (drew) blindMs = 0;
    else if (moved && frames !== null) blindMs += dt;
    if (stillMs >= stallMs)
      fault(
        new PlayerError(
          "stalled",
          `lecture figée depuis ${stallMs} ms`,
          "stall",
        ),
      );
    else if (blindMs >= stallMs)
      fault(
        new PlayerError("no-picture", "le temps avance sans image", "blind"),
      );
    else if (jumping)
      fault(
        new PlayerError("stalled", "la lecture saute sans jouer", "jumping"),
      );
  };

  const onVideo = (event: Event): void => {
    switch (event.type) {
      case "waiting":
        if (waitingSince === null) {
          waitingSince = clock.now();
          cancelWaiting = clock.schedule(notify, WAITING_MS);
        }
        break;
      case "playing":
        stopWaiting();
        if (
          shownFrames() === null &&
          typeof video.requestVideoFrameCallback !== "function"
        )
          markFirstFrame(loadToken);
        else checkFirstFrame();
        break;
      case "timeupdate":
        // Arrivé : la position LUE rejoint l'instant visé — celle d'une
        // vidéo qui a des données. Une vidéo vidée par une relance lit 0
        // sans rien montrer : à moins de `SEEK_SLACK_S` du début, ce 0
        // effaçait l'instant de reprise, et la relance suivante repartait
        // du début.
        if (
          seekTarget !== null &&
          video.readyState >= HAVE_CURRENT_DATA &&
          Math.abs(video.currentTime - seekTarget) <= SEEK_SLACK_S
        )
          seekTarget = null;
        checkFirstFrame();
        break;
      case "loadeddata":
        checkFirstFrame();
        break;
      case "play":
        wantPlay = true;
        break;
      case "pause":
        // Une relance ou une erreur vide la vidéo : ce n'est pas l'utilisateur
        // qui met en pause.
        if (firstFrame && cancelRetry === null && error === null)
          wantPlay = false;
        break;
    }
    notify();
  };

  const host: IEngineHost = {
    tracks(list, current) {
      tracks = list;
      selected =
        current ?? (list.some((t) => t.id === selected) ? selected : null);
      notify();
    },
    texts(list, current) {
      texts = list;
      shownText = current;
      notify();
    },
    levels(list) {
      levels = list;
      notify();
    },
    fatal: fault,
    stage(stage) {
      const field = STAGE_FIELD[stage];
      if (firstFrame || destroyed || timeline[field] !== null) return;
      timeline = { ...timeline, [field]: Math.round(clock.now() - loadAt) };
    },
  };

  /** Relance volontaire : erreur et compteur effacés. */
  const restart = (at: number): void => {
    stopRetry();
    error = null;
    attempt = 0;
    seekTarget = at > 0 ? at : null;
    start(at);
  };

  /**
   * Le réseau est revenu (HTML, évènement `online`) : les essais faits sans
   * lui ne comptent pas. Avec `retries: 0`, l'application relance elle-même :
   * son erreur lui reste.
   */
  const onOnline = (): void => {
    if (cancelRetry !== null) {
      attempt = 0;
      retryNow();
    } else if (
      error !== null &&
      failedOffline &&
      retries > 0 &&
      engine !== null
    )
      restart(source.live ? -1 : (seekTarget ?? video.currentTime));
  };
  /** Page tirée du cache avant/arrière : ses minuteurs étaient suspendus (HTML, `persisted`). */
  const onPageShow = (event: PageTransitionEvent): void => {
    if (event.persisted) retryNow();
  };
  /** Onglet revenu : le navigateur y ralentit les minuteurs, l'attente a pu s'étirer. */
  const onVisibility = (): void => {
    if (!hidden()) retryNow();
  };
  const page = "window" in globalThis ? window : null;
  const doc = "document" in globalThis ? document : null;

  const choose = async (): Promise<IStreamEngine | null> => {
    const forced = options.engine ?? "auto";
    if (forced === "native") return createNativeEngine(video, host);
    if (forced === "file" || (forced === "auto" && !isHlsSource(source)))
      return createFileEngine(video, host, {
        ...(options.texts === undefined ? {} : { texts: options.texts }),
        ...(options.loadFileTexts === undefined
          ? {}
          : { loadTexts: options.loadFileTexts }),
      });
    const HlsCtor = await (options.loadHls ?? loadHls)();
    if (destroyed) return null;
    if (HlsCtor.isSupported())
      return createHlsEngine(
        video,
        host,
        HlsCtor,
        options.hlsConfig,
        options.hlsAttach,
      );
    if (
      forced === "auto" &&
      video.canPlayType("application/vnd.apple.mpegurl") !== ""
    )
      return createNativeEngine(video, host);
    return null;
  };

  /** Le moteur choisi entre en service (ou est rendu, si le lecteur est déjà détruit). */
  const adopt = (chosen: IStreamEngine | null): void => {
    if (destroyed) {
      chosen?.destroy();
      return;
    }
    if (chosen === null) {
      fault(
        new PlayerError(
          "unsupported",
          "ce navigateur ne lit ni HLS ni MSE",
          "no-engine",
        ),
      );
      return;
    }
    engine = chosen;
    for (const plug of options.attach ?? []) {
      const handle = plug(video, chosen.kind);
      if (handle !== null) attached.push(handle);
    }
    start(-1);
  };

  for (const type of VIDEO_EVENTS) video.addEventListener(type, onVideo);
  page?.addEventListener("online", onOnline);
  page?.addEventListener("pageshow", onPageShow);
  doc?.addEventListener("visibilitychange", onVisibility);
  cancelTick = clock.schedule(tick, TICK_MS);
  void (async () => {
    let chosen: IStreamEngine | null;
    try {
      chosen = await choose();
    } catch (cause: unknown) {
      error = new PlayerError(
        "network",
        "le moteur de lecture n'a pas pu être chargé",
        "engine-load",
        { cause },
      );
      emit("error", error);
      notify();
      return;
    }
    adopt(chosen);
  })();

  return {
    video,
    get state() {
      return snapshot();
    },
    play() {
      wantPlay = true;
      return video.play();
    },
    pause() {
      wantPlay = false;
      video.pause();
    },
    seek(t) {
      if (engine === null || destroyed) return;
      const target = Math.max(0, t);
      if (!source.live && source.entry === true && engine.kind === "hlsjs") {
        restart(target);
        return;
      }
      progress.forget();
      engine.seek(target);
    },
    suspend() {
      engine?.suspend();
    },
    seekToLive() {
      const edge = engine?.liveEdge() ?? null;
      progress.forget();
      if (edge !== null) engine?.seek(edge);
    },
    setAudioTrack(idOrLang) {
      if (idOrLang === null) {
        audioLang = null;
        return;
      }
      const track =
        tracks.find((t) => t.id === idOrLang) ??
        tracks.find((t) => t.lang === idOrLang);
      if (track === undefined || track.id === selected || engine === null)
        return;
      // Retenue pour les relances (reprise, déplacement réparé), qui
      // repartent d'un moteur neuf sur cette langue.
      audioLang = track.lang;
      engine.selectAudio(track.id);
    },
    setLevel(rank) {
      level = rank;
      engine?.selectLevel(rank);
    },
    setTextTrack(idOrLang) {
      const track =
        texts.find((t) => t.id === idOrLang) ??
        texts.find((t) => t.lang === idOrLang);
      // Retenu pour les relances, comme la langue son ; avant la lecture
      // des pistes, la demande attend qu'elles arrivent.
      textLang = track?.id ?? idOrLang;
      engine?.selectText(textLang);
    },
    reload() {
      restart(source.live ? -1 : (seekTarget ?? video.currentTime));
    },
    subscribe(listener) {
      subscribers.add(listener);
      listener(snapshot());
      return () => subscribers.delete(listener);
    },
    on(type, listener) {
      listeners[type].add(listener);
      return () => listeners[type].delete(listener);
    },
    destroy() {
      if (destroyed) return;
      emptying("destroy");
      destroyed = true;
      stopRetry();
      stopWaiting();
      cancelTick?.();
      cancelTick = null;
      for (const type of VIDEO_EVENTS) video.removeEventListener(type, onVideo);
      page?.removeEventListener("online", onOnline);
      page?.removeEventListener("pageshow", onPageShow);
      doc?.removeEventListener("visibilitychange", onVisibility);
      for (const handle of attached.splice(0)) handle.stop();
      engine?.destroy();
      engine = null;
      subscribers.clear();
      for (const set of Object.values(listeners)) set.clear();
    },
  };
}
