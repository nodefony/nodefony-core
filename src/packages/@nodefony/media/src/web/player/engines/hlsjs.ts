/**
 * L'adaptateur `hlsjs` : hls.js 1.7.x, pour tout navigateur à MSE (ADR
 * `0035-media-lecteur-generique.md`, D1). Seul fichier de la lib qui nomme hls.js ;
 * le module se charge à la demande, hors budget (b).
 *
 * Repris des deux lecteurs de l'application :
 *
 * - un lecteur hls.js **neuf** par chargement : après un déplacement réparé
 *   d'une VOD, le tampon est vide, Chrome repart forcément de l'image clé
 *   réparée. Un direct garde le sien : il part du début du tampon ;
 * - le **segment d'arrivée** reconnu par ce que le décodeur y fait, pas par son
 *   URL : tout segment vidéo qui ne suit pas le dernier chargé (numéro, qualité,
 *   discontinuité, tampon vidé), ou où la lecture se déplace. Les segments des pistes son séparées (`EXT-X-MEDIA`) n'en sont jamais : leurs
 *   numéros sont une autre suite, et la réparation ne concerne que l'image ;
 * - une erreur de décodage se rattrape **une fois** sur place
 *   (`recoverMediaError`) ; si la lecture n'en
 *   repart pas, le lecteur décide. Elle vient de hls.js
 *   **ou de la `<video>`** : sur un flux en trames séparées, Chrome lève
 *   `PIPELINE_ERROR_DECODE` sans que hls.js ne dise rien (mesuré au banc le
 *   2026-12-07) ;
 * - un segment d'arrivée commencé un peu plus loin que prévu : on saute le trou.
 */
import type Hls from "hls.js";
import type {
  Fragment,
  FragmentLoaderConstructor,
  FragmentLoaderContext,
  HlsConfig,
  LevelDetails,
  Loader,
  LoaderCallbacks,
  LoaderConfiguration,
  LoaderContext,
  LoaderStats,
} from "hls.js";
import { entryUrl } from "../contract";
import type { IEngineHost, IStreamEngine } from "../StreamEngine";
import type { IPlayerAudioTrack } from "../types";
import { PlayerError } from "../types";

/** La classe hls.js, injectable (tests) ; `loadHls` la charge à la demande. */
export type HlsClass = typeof Hls;

/** Les réglages hls.js qu'une application peut passer (`hlsConfig`). */
export type HlsSettings = Partial<HlsConfig>;

/**
 * Un branchement sur chaque instance hls.js que le moteur crée (une par
 * chargement) : écouter ses événements — l'origine des temps
 * (`INIT_PTS_FOUND`) pour caler une image décodée ailleurs sur l'horloge du
 * son, par exemple. Rend de quoi se débrancher ; appelé à la destruction de
 * l'instance. Ne pas piloter hls.js par là : le moteur en reste maître.
 * Second argument : la classe chargée (`Hls.Events`), pour écouter sans
 * importer hls.js soi-même.
 */
export type HlsAttach = (hls: Hls, Hls: HlsClass) => (() => void) | void;

/** Charge hls.js (version complète : la « light » ignore les pistes son alternatives). */
export async function loadHls(): Promise<HlsClass> {
  return (await import("hls.js")).default;
}

/** Les segments vidéo chargés, et l'arrivée en cours ; relu à chaque segment. */
interface IEntryPlan {
  hls: Hls | null;
  /** Un direct : ouvert sans instant demandé. */
  readonly live: boolean;
  /** Le numéro du dernier segment chargé. */
  lastSn: number;
  /** Sa qualité et sa discontinuité. */
  lastCoding: string;
  /** Ce qui est en tampon d'images, son mis à part ; `null` : rien. */
  picture: TimeRanges | null;
  /** L'instant (s) que visait la dernière arrivée ; −1 : aucun. */
  aim: number;
  /** Une arrivée est demandée, la lecture n'y est pas encore. */
  arriving: boolean;
}

/**
 * Ce qui reste derrière la lecture (s). hls.js garde TOUT par défaut
 * (`backBufferLength: Infinity`, 1.7.5) : la mémoire monte jusqu'au quota du
 * navigateur, qui évince alors à sa façon (W3C MSE, « Coded Frame Eviction »).
 * 30 s : trois retours de 10 s au clavier sans rien redemander, ~30 Mo en HD
 * à 8 Mbit/s. Au-delà, un retour recharge le segment.
 */
const BACK_BUFFER_S = 30;

/** Avant tout segment, ou tampon vidé : le prochain est une arrivée. */
const NO_SEGMENT = -2;

/** Ce qui fait que deux segments voisins se décodent d'une traite. */
const codingOf = (frag: Fragment): string => `${frag.level}/${frag.cc}`;

/** Un segment de la vidéo (`main`), pas d'une piste son ou de sous-titres. */
function isVideo(frag: Fragment): boolean {
  const type: string = frag.type;
  return type === "main";
}

/** La durée (s) qu'écrit la liste (`EXTINF`, RFC 8216 §4.3.2.1) : hls.js recale `duration`. */
function listed({ tagList, duration }: Fragment): number {
  const inf = tagList.find(([name]) => name === "INF")?.at(1);
  return inf === undefined ? duration : Number(inf);
}

/** Les attributs client (`X-…`) d'un rendu `EXT-X-MEDIA` ; `null` s'il n'y en a pas. */
function clientAttributes(
  attrs: Readonly<Record<string, unknown>>,
): Readonly<Record<string, string>> | null {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(attrs))
    if (key.startsWith("X-") && typeof value === "string") out[key] = value;
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * Marge (s) ajoutée à l'instant visé par un déplacement en direct : la liste et
 * les images ne sont pas datées au même instant près. Une image clé au ras de la
 * cible est alors celle qu'on répare, et la lecture part d'elle ; sans marge, ce
 * serait la précédente, et Chrome repartirait de celle-ci.
 */
const ENTRY_MARGIN_S = 0.2;

/** Plus loin que ce trou (s), ce n'est plus un segment d'arrivée décalé : hls.js s'en charge. */
const MAX_ENTRY_GAP_S = 12;

/**
 * Un chargeur de segments qui enveloppe celui de hls.js et réécrit l'URL d'une
 * arrivée (`entryUrl`). Par composition : hériter du chargeur par défaut
 * mélangerait ses types de contexte.
 *
 * Une arrivée : le décodeur repart de ce segment. C'est le cas s'il ne suit pas
 * le dernier chargé (numéro, qualité, discontinuité), ou si la lecture vient de
 * se déplacer dedans. L'instant visé se lit dans hls.js au moment de charger :
 * en direct, lui seul le connaît.
 */
function entryLoader(
  HlsCtor: HlsClass,
  video: HTMLVideoElement,
  plan: IEntryPlan,
): FragmentLoaderConstructor {
  const Base = HlsCtor.DefaultConfig.loader;
  return class EntryLoader implements Loader<FragmentLoaderContext> {
    private readonly inner: Loader<LoaderContext>;
    context: FragmentLoaderContext | null = null;
    constructor(config: HlsConfig) {
      this.inner = new Base(config);
    }
    get stats(): LoaderStats {
      return this.inner.stats;
    }
    load(
      context: FragmentLoaderContext,
      config: LoaderConfiguration,
      callbacks: LoaderCallbacks<FragmentLoaderContext>,
    ): void {
      this.context = context;
      const { frag } = context;
      if (isVideo(frag) && typeof frag.sn === "number") {
        const { hls } = plan;
        const target =
          hls === null || hls.hasEnoughToStart
            ? video.currentTime
            : hls.startPosition;
        const { start, duration } = frag;
        const inside = target >= start && target < start + duration;
        if (
          frag.sn !== plan.lastSn + 1 ||
          codingOf(frag) !== plan.lastCoding ||
          (inside && video.seeking)
        ) {
          plan.arriving = true;
          plan.aim = -1;
          // Déjà chargé une fois, son début a été recalé par hls.js sur la
          // première image reçue, l'image clé réparée. Sa fin n'a pas bougé :
          // l'instant se compte depuis elle, avec la durée de la liste.
          const margin = plan.live && video.seeking ? ENTRY_MARGIN_S : 0;
          if (inside) plan.aim = target + margin;
          const at = inside
            ? target + margin - start - duration + listed(frag)
            : null;
          context.url = entryUrl(context.url, at === null ? null : at * 1000);
        }
      }
      const relay: LoaderCallbacks<LoaderContext> = {
        onSuccess: (response, stats, _c, details) =>
          callbacks.onSuccess(response, stats, context, details),
        onError: (error, _c, details, stats) =>
          callbacks.onError(error, context, details, stats),
        onTimeout: (stats, _c, details) =>
          callbacks.onTimeout(stats, context, details),
      };
      const { onAbort, onProgress } = callbacks;
      if (onAbort !== undefined)
        relay.onAbort = (stats, _c, details) =>
          onAbort(stats, context, details);
      if (onProgress !== undefined)
        relay.onProgress = (stats, _c, data, details) =>
          onProgress(stats, context, data, details);
      this.inner.load(context, config, relay);
    }
    abort(): void {
      this.inner.abort();
    }
    destroy(): void {
      this.inner.destroy();
    }
  };
}

/** Le détail d'une `MediaError` : le code de Chrome s'il y en a un, sinon le début du message. */
function mediaDetail(error: MediaError): string {
  const chrome = /PIPELINE_ERROR_\w+/.exec(error.message);
  return `media:${error.code}${chrome === null ? "" : ` ${chrome[0]}`}`;
}

/**
 * L'arrivée est-elle finie ? Saute le trou entre la position et le premier
 * tampon qui suit, s'il est proche : la vidéo d'avant l'image clé d'entrée
 * n'existe pas.
 *
 * @returns `true` dès que la position est dans le tampon
 */
function skipEntryGap(video: HTMLVideoElement): boolean {
  const now = video.currentTime;
  const b = video.buffered;
  let next = Number.POSITIVE_INFINITY;
  for (let i = 0; i < b.length; i++) {
    const start = b.start(i);
    if (start <= now && now < b.end(i)) return true;
    if (start > now && start < next) next = start;
  }
  if (next - now < MAX_ENTRY_GAP_S) video.currentTime = next + 0.05;
  return false;
}

/** Si près (s) du début d'un tampon, le décodeur part de son image clé de tête, réparée. */
const ENTRY_NEAR_S = 0.1;

/**
 * Le décodeur, posé à `t`, partirait-il d'une image clé que rien n'a réparée ?
 * Non au début du tampon vidéo. Oui s'il reste ailleurs un tampon, que la
 * lecture rejoindrait.
 */
function isUnsafe(picture: TimeRanges | null, t: number): boolean {
  if (picture === null) return false;
  for (let i = 0; i < picture.length; i++) {
    const start = picture.start(i);
    if (start <= t && t < picture.end(i)) return t - start > ENTRY_NEAR_S;
  }
  return picture.length > 0;
}

/** Écart (s) à la dernière reprise au-delà duquel une erreur est une autre erreur. */
const RECOVERED_AFTER_S = 2;

/** Débit supposé tant qu'aucun segment n'est mesuré : 16 Mb/s, une HD généreuse. */
const FALLBACK_BYTES_PER_S = 2_000_000;

/**
 * Le direct en pause, et le différé.
 *
 * hls.js recale au direct, MÊME en pause, dès que le retard dépasse
 * `liveMaxLatencyDuration` (`synchronizeToLiveEdge`, voulu : issue hls.js
 * #5678) — l'image figée changeait sous les yeux. Pendant la pause, la limite
 * est levée.
 *
 * Sans différé (`seconds` = 0), elle revient à la reprise : passé la limite,
 * hls.js repart au direct. Avec un différé, hls.js continue pendant la pause
 * de charger la suite, gardée en mémoire jusqu'à `seconds` (tampon élargi,
 * plafond d'octets estimé au débit mesuré) ; la reprise repart là où la
 * pause avait arrêté l'image, et la limite ne revient qu'une fois le retard
 * redescendu sous elle (retour au direct demandé) ou passé le différé (ce
 * qui est derrière n'est plus au serveur : hls.js recale).
 *
 * @returns de quoi retirer les écouteurs posés sur la vidéo
 */
function timeshift(
  hls: Hls,
  video: HTMLVideoElement,
  seconds: number,
  measured: { bps: () => number; target: () => number },
): () => void {
  const c = hls.config;
  const base = {
    latency: c.liveMaxLatencyDuration,
    length: c.maxBufferLength,
    maxLength: c.maxMaxBufferLength,
    size: c.maxBufferSize,
  };
  /** Le retard toléré hors différé, en secondes. */
  const limit = (): number =>
    base.latency ?? c.liveMaxLatencyDurationCount * measured.target();
  let lifted = false;
  const lift = (on: boolean): void => {
    if (on === lifted) return;
    lifted = on;
    if (on) {
      c.liveMaxLatencyDuration = Number.POSITIVE_INFINITY;
      if (seconds <= 0) return;
      const ahead = seconds + base.length;
      const rate =
        measured.bps() > 0 ? measured.bps() / 8 : FALLBACK_BYTES_PER_S;
      c.maxBufferLength = Math.max(base.length, ahead);
      c.maxMaxBufferLength = Math.max(base.maxLength, ahead);
      c.maxBufferSize = Math.max(base.size, Math.ceil(rate * ahead * 1.25));
      return;
    }
    if (base.latency === undefined) delete c.liveMaxLatencyDuration;
    else c.liveMaxLatencyDuration = base.latency;
    c.maxBufferLength = base.length;
    c.maxMaxBufferLength = base.maxLength;
    c.maxBufferSize = base.size;
  };
  const onPause = (): void => lift(true);
  const onPlay = (): void => {
    if (seconds <= 0) lift(false);
  };
  /** En différé : la limite revient au direct, ou passé le différé. */
  const onTime = (): void => {
    if (!lifted || video.paused || seconds <= 0) return;
    const late = hls.latency;
    if (late <= limit() || late > seconds + limit()) lift(false);
  };
  video.addEventListener("pause", onPause);
  video.addEventListener("play", onPlay);
  video.addEventListener("timeupdate", onTime);
  return () => {
    video.removeEventListener("pause", onPause);
    video.removeEventListener("play", onPlay);
    video.removeEventListener("timeupdate", onTime);
  };
}

/**
 * Les départs de lecture d'un direct réparé : ouverture, retour au direct,
 * télécommande, rattrapage de hls.js. Chrome part de l'image clé qui précède la
 * position ; il ne doit donc y avoir, avant elle, que celle que le serveur a
 * réparée ({@link isUnsafe}). Sinon les images sont d'abord vidées, puis le
 * segment redemandé en arrivée. Vider APRÈS le déplacement ne suffit pas :
 * Chrome a déjà commencé à décoder (mesuré le 2026-12-30). Un segment sorti de
 * la liste (différé) n'est plus au serveur : le tampon est gardé.
 *
 * @returns de quoi se déplacer
 */
function repairedMoves(
  hls: Hls,
  { Events }: HlsClass,
  video: HTMLVideoElement,
  plan: IEntryPlan,
): (t: number) => void {
  let details: LevelDetails | null = null;
  /** Où aller, une fois les images vidées ; `null` : rien en cours. */
  let target: number | null = null;
  /** D'où part le vidage demandé (s). */
  let from = 0;
  const moveTo = (t: number): void => {
    // Vidage en cours : le dernier déplacement demandé compte.
    if (target !== null) {
      target = t;
      return;
    }
    const first = details?.fragments.at(0)?.start ?? Number.POSITIVE_INFINITY;
    if (t < first || !isUnsafe(plan.picture, t)) {
      video.currentTime = t;
      return;
    }
    target = t;
    from = first;
    plan.lastSn = NO_SEGMENT;
    hls.stopLoad();
    hls.trigger(Events.BUFFER_FLUSHING, {
      startOffset: first,
      endOffset: Number.POSITIVE_INFINITY,
      type: "video",
    });
  };
  hls.on(Events.BUFFER_FLUSHED, (_e, { type, start, end, error }) => {
    // Le nôtre seul : hls.js vide aussi le son (langue) et des images (qualité).
    if (target === null || type !== "video") return;
    if (
      error === undefined &&
      (start !== from || end !== Number.POSITIVE_INFINITY)
    )
      return;
    const t = target;
    target = null;
    plan.picture = null;
    video.currentTime = t;
    hls.startLoad(t);
  });
  hls.on(Events.MEDIA_DETACHING, () => {
    target = null;
    plan.picture = null;
  });
  hls.on(Events.BUFFER_APPENDED, (_e, { timeRanges }) => {
    plan.picture = timeRanges.video ?? null;
    // Ouverture : la lecture part où image ET son existent. Un son en retard la
    // ferait partir plus loin que l'image clé réparée.
    if (hls.hasEnoughToStart || target !== null) return;
    const { buffered } = video;
    const start = buffered.length > 0 ? buffered.start(0) : -1;
    if (start > plan.aim && isUnsafe(plan.picture, start)) moveTo(start);
  });
  hls.on(Events.LEVEL_UPDATED, (_e, data) => {
    ({ details } = data);
  });
  return moveTo;
}

/** Avancée (s) à partir de laquelle la lecture est repartie : une image isolée n'en est pas une. */
const RESTARTED_S = 0.5;

/** Marge (s) laissée à un appareil au-delà du temps qu'il met à repartir. */
const RESTART_MARGIN_S = 1;

/**
 * Le rattrapage d'un direct en retard, au rythme de l'appareil.
 *
 * hls.js saute au direct dès que le retard passe la limite, sans regarder si la
 * lecture est repartie du saut d'avant (`synchronizeToLiveEdge`). Un appareil
 * qui met plus longtemps à repartir que l'écart entre la position de
 * synchronisation et la limite est de nouveau en retard avant d'avoir joué : il
 * saute sans fin, une image par saut et aucun son (reproduit le 2026-12-30).
 *
 * Donc : pas de nouveau saut tant que la lecture n'est pas repartie, puis une
 * limite qui laisse à l'appareil le temps qu'il vient de mettre. Jamais plus que
 * la longueur de la liste : au-delà, le serveur n'a plus la suite.
 *
 * @param moveTo - le déplacement d'un direct réparé ; `null` : hls.js saute lui-même
 * @returns de quoi retirer les écouteurs posés sur la vidéo
 */
function catchUp(
  hls: Hls,
  { Events }: HlsClass,
  video: HTMLVideoElement,
  moveTo: ((t: number) => void) | null,
): () => void {
  /** Depuis quand (ms) la lecture doit repartir ; `null` : elle est repartie. */
  let since: number | null = null;
  /** D'où elle doit repartir (s). */
  let from = 0;
  /** Le temps (s) du dernier départ ; `null` : aucun mesuré. */
  let restartS: number | null = null;
  const onSeeking = (): void => {
    if (!video.paused) since ??= performance.now();
    from = video.currentTime;
  };
  const onTime = (): void => {
    if (since === null || video.seeking) return;
    if (video.currentTime < from + RESTARTED_S) return;
    restartS = (performance.now() - since) / 1000;
    since = null;
  };
  const onPause = (): void => {
    since = null;
  };
  video.addEventListener("seeking", onSeeking);
  video.addEventListener("timeupdate", onTime);
  video.addEventListener("pause", onPause);

  // hls.js juge le retard juste après LEVEL_UPDATED, et LEVEL_LOADED suit : la
  // limite n'est changée que le temps de ce jugement.
  const { config } = hls;
  let restore: (() => void) | null = null;
  hls.on(Events.LEVEL_UPDATED, (_e, { details }) => {
    const sync = hls.liveSyncPosition;
    if (sync === null || !hls.hasEnoughToStart) return;
    const own = config.liveMaxLatencyDuration;
    const asked =
      own ?? config.liveMaxLatencyDurationCount * details.targetduration;
    const { edge } = details;
    let needed = 0;
    if (since !== null) needed = Number.POSITIVE_INFINITY;
    else if (restartS !== null)
      needed = edge - sync + restartS + RESTART_MARGIN_S;
    const limit = Math.max(
      asked,
      Math.min(needed, edge - details.fragmentStart),
    );
    const late = video.currentTime < Math.min(sync, edge - limit);
    const mine = late && moveTo !== null;
    if (!mine && limit === asked) return;
    config.liveMaxLatencyDuration = mine ? Number.POSITIVE_INFINITY : limit;
    restore = () => {
      if (own === undefined) delete config.liveMaxLatencyDuration;
      else config.liveMaxLatencyDuration = own;
    };
    if (mine) moveTo(sync);
  });
  hls.on(Events.LEVEL_LOADED, () => {
    restore?.();
    restore = null;
  });
  return () => {
    video.removeEventListener("seeking", onSeeking);
    video.removeEventListener("timeupdate", onTime);
    video.removeEventListener("pause", onPause);
  };
}

/**
 * Le moteur hls.js sur `video`. `HlsCtor` vient de l'appelant : la lib ne
 * l'importe pas ici. `createPlayer` le choisit de lui-même.
 */
export function createHlsEngine(
  video: HTMLVideoElement,
  host: IEngineHost,
  HlsCtor: HlsClass,
  config: HlsSettings = {},
  attachHls?: HlsAttach,
): IStreamEngine {
  let hls: Hls | null = null;
  /** Débranche l'application de l'instance courante (`hlsAttach`). */
  let detachHls: (() => void) | null = null;
  let onMediaError: (() => void) | null = null;
  /** Retire les écouteurs du différé posés sur la `<video>`. */
  let detachTimeshift: (() => void) | null = null;
  /** Retire ceux du rattrapage du direct. */
  let detachCatchUp: (() => void) | null = null;
  /** Se déplacer dans un direct réparé ; `null` : `currentTime` suffit. */
  let moveTo: ((t: number) => void) | null = null;
  /** La liste de la qualité en cours, celle de hls.js : jamais recopiée. */
  let details: LevelDetails | null = null;
  let tracks: readonly IPlayerAudioTrack[] = [];
  /** Le rang gardé (`IEngineLoad.level`), changé à chaud ou non. */
  let level: number | null = null;
  /** Débit mesuré (moyenne glissante, 1/5 par segment) ; 0 : rien reçu. */
  let bps = 0;
  /** Durée cible des segments du direct (`#EXT-X-TARGETDURATION`). */
  let targetDuration = 1;
  const { Events, ErrorTypes } = HlsCtor;

  const unload = (): void => {
    if (onMediaError !== null) video.removeEventListener("error", onMediaError);
    onMediaError = null;
    detachTimeshift?.();
    detachTimeshift = null;
    detachCatchUp?.();
    detachCatchUp = null;
    moveTo = null;
    detachHls?.();
    detachHls = null;
    hls?.destroy();
    hls = null;
    details = null;
  };

  return {
    kind: "hlsjs",
    load(request) {
      unload();
      bps = 0;
      ({ level } = request);
      const plan: IEntryPlan = {
        hls: null,
        live: request.startS < 0,
        lastSn: NO_SEGMENT,
        lastCoding: "",
        picture: null,
        aim: -1,
        arriving: false,
      };
      const own: HlsSettings = { startPosition: request.startS };
      if (request.audioLang !== null)
        own.audioPreference = { lang: request.audioLang };
      if (request.entry) {
        own.fLoader = entryLoader(HlsCtor, video, plan);
        // Sans instant demandé (un direct), la lecture part du début du tampon, donc de l'image clé
        // réparée : posée plus loin, Chrome pourrait repartir d'une suivante,
        // que rien n'a réparée. Une VOD ouverte à un instant le garde : l'index
        // des images clés du serveur suffit à le servir.
        if (plan.live)
          own.startOnSegmentBoundary = config.startOnSegmentBoundary ?? true;
      }
      const p = new HlsCtor({
        // Un différé plus long garde sa durée derrière lui aussi.
        backBufferLength: Math.max(BACK_BUFFER_S, request.timeshift),
        ...config,
        ...own,
      });
      hls = p;
      plan.hls = p;
      detachHls = attachHls?.(p, HlsCtor) ?? null;
      /** Où la dernière reprise a eu lieu (s) ; `null` : aucune. */
      let recoveredAt: number | null = null;
      /**
       * Erreur de décodage : une reprise sur place, puis le lecteur décide.
       * Une reprise dont la lecture s'est éloignée (avancée, ou déplacement
       * dans un sens ou l'autre) est finie : l'erreur suivante a la sienne.
       */
      const decodeFailed = (detail: string): void => {
        const now = video.currentTime;
        if (
          recoveredAt === null ||
          Math.abs(now - recoveredAt) > RECOVERED_AFTER_S
        ) {
          recoveredAt = now;
          p.recoverMediaError();
          return;
        }
        host.fatal(
          new PlayerError("decode", "le décodeur refuse le flux", detail),
        );
      };
      p.on(Events.ERROR, (_e, data) => {
        if (!data.fatal) return;
        if (data.type === ErrorTypes.NETWORK_ERROR)
          host.fatal(
            new PlayerError("network", "flux injoignable", data.details),
          );
        else decodeFailed(data.details);
      });
      const mediaError = (): void => {
        if (video.error !== null) decodeFailed(mediaDetail(video.error));
      };
      onMediaError = mediaError;
      video.addEventListener("error", mediaError);
      detachTimeshift = timeshift(p, video, request.timeshift, {
        bps: () => bps,
        target: () => targetDuration,
      });
      p.on(Events.MANIFEST_PARSED, (_e, data) => {
        if (level !== null) p.loadLevel = level;
        host.levels(
          data.levels.map((l) => ({ height: l.height, bitrate: l.bitrate })),
        );
      });
      p.on(Events.LEVEL_LOADED, (_e, data) => {
        host.stage("manifest");
        targetDuration = data.details.targetduration;
        ({ details } = data);
      });
      // Tampon vidé (reprise, vidéo détachée) : plus rien ne précède.
      p.on(Events.MEDIA_DETACHING, () => {
        plan.lastSn = NO_SEGMENT;
      });
      if (request.entry && plan.live)
        moveTo = repairedMoves(p, HlsCtor, video, plan);
      if (plan.live) detachCatchUp = catchUp(p, HlsCtor, video, moveTo);
      p.on(Events.FRAG_LOADED, (_e, data) => {
        if (!isVideo(data.frag)) return;
        host.stage("segment");
        if (typeof data.frag.sn === "number") {
          plan.lastSn = data.frag.sn;
          plan.lastCoding = codingOf(data.frag);
        }
        const { duration } = data.frag;
        if (duration > 0) {
          const sample = (data.frag.stats.loaded * 8) / duration;
          bps = bps === 0 ? sample : bps * 0.8 + sample * 0.2;
        }
      });
      p.on(Events.FRAG_BUFFERED, (_e, data) => {
        if (isVideo(data.frag)) host.stage("buffered");
        if (plan.arriving && skipEntryGap(video)) plan.arriving = false;
      });
      p.on(Events.AUDIO_TRACKS_UPDATED, (_e, data) => {
        tracks = data.audioTracks.map((t, i) => {
          const attributes = clientAttributes(t.attrs);
          return {
            id: String(i),
            lang: t.lang ?? "",
            label: t.name,
            ...(attributes === null ? {} : { attributes }),
          };
        });
        host.tracks(tracks, null);
      });
      // La piste de départ est choisie APRÈS cet événement, annoncée par
      // AUDIO_TRACK_SWITCHING ; SWITCHED ne vient qu'une fois le tampon basculé,
      // et pas toujours au départ (vu au banc de l'élément, sous charge).
      p.on(Events.AUDIO_TRACK_SWITCHING, (_e, data) => {
        host.tracks(tracks, String(data.id));
      });
      p.on(Events.AUDIO_TRACK_SWITCHED, (_e, data) => {
        host.tracks(tracks, String(data.id));
      });
      p.loadSource(request.url);
      p.attachMedia(video);
    },
    unload,
    liveEdge: () => hls?.liveSyncPosition ?? null,
    seek(t) {
      if (moveTo === null) video.currentTime = t;
      else moveTo(t);
    },
    bitrate: () => (bps > 0 ? bps : null),
    suspend: () => hls?.stopLoad(),
    // hls.js vide son tampon son puis charge la piste : aucun fondu. Une piste
    // inconnue (index hors liste) est ignorée par hls.js lui-même.
    //
    // En direct, la liste gardée d'une piste déjà écoutée est OUBLIÉE avant
    // d'y revenir : hls.js 1.7.4 y recale la liste neuve, que la fenêtre du
    // direct ne recouvre plus — le son est cherché des dizaines de secondes
    // trop loin, l'image attend (constaté au banc : jamais revenu en 5 s ;
    // ADR lecteur, D5). Sans elle, la piste est recalée sur celle qui joue,
    // comme à la première écoute.
    selectAudio(id) {
      if (hls === null) return;
      const all = hls.audioTracks;
      const track = all.at(Number(id));
      if (track?.details?.live === true) {
        delete track.details;
        // Le contrôleur du son garde sa propre copie : il la refait de la liste des pistes.
        hls.trigger(Events.AUDIO_TRACKS_UPDATED, { audioTracks: all });
      }
      hls.audioTrack = Number(id);
    },
    selectLevel(rank) {
      level = rank;
      if (hls !== null) hls.nextLevel = rank ?? -1;
    },
    latency: () => (hls === null ? null : hls.latency),
    // Les sous-titres d'un HLS (`EXT-X-MEDIA TYPE=SUBTITLES`) : pas encore (D7).
    selectText: () => undefined,
    nextSegment(t) {
      if (details === null) return null;
      for (const f of details.fragments)
        if (typeof f.sn === "number" && f.start > t + 0.5) return f.start;
      return null;
    },
    destroy: unload,
  };
}
