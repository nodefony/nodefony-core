/**
 * Le son d'un direct MSE décodé par la lib, calé sur l'image de l'élément
 * (ADR `0034-media-contrat.md`, D15). Pourquoi : dans Safari (WebKit, mesuré sur
 * 27.2), `createMediaElementSource` sur une `<video>` lue en MSE rend un
 * SILENCE absolu (−180 dB), alors que l'élément joue — bugs WebKit 266922,
 * 256445, 180696. Le son passe donc à côté de l'élément : les octets que le
 * lecteur ajoute à son `SourceBuffer` (fMP4) sont relus ici
 * ({@link LiveMp4Demuxer}), décodés par WebCodecs et joués par le processeur
 * de la source « fichier » ({@link openContainerSource}) ; l'élément est rendu
 * muet. Rien de propre à un navigateur ici : c'est un réglage de
 * l'application (`rien d'interdit, tout est un réglage`).
 *
 * L'horloge : le son suit l'IMAGE. À chaque image montrée
 * (`requestVideoFrameCallback`, sinon `currentTime` à chaque tour du pilote),
 * l'écart entre le son que le graphe calcule à cet instant (`graphTimeAt` :
 * la même heure que celle dont la prise REC MP4 date ses images) et l'image ;
 * au-delà de `toleranceS` (médiane des dernières lectures), un recalage :
 * fondu de sortie, saut, puis départ PROGRAMMÉ à la trame du contexte où
 * l'image atteint la cible (fondu d'entrée, τ = 10 ms, D5). Tolérance par
 * défaut : 45 ms, seuil où un son EN AVANCE sur l'image devient décelable
 * (ITU-R BT.1359 [NV : valeur citée de mémoire]).
 *
 * Ce que ça NE fait PAS : suivre une vitesse de lecture ≠ 1 (chaque écart
 * déclenche un recalage) ; garder les trous du direct (le décodé est posé bout
 * à bout : un fragment perdu décale le son, que le pilote recale).
 */
import { LiveMp4Demuxer } from "../../format/mp4/live";
import type { IByteSource } from "../../format/core/types";
import { graphTimeAt } from "../engine/clock";
import { openContainerSource } from "./source";
import type { IContainerSource } from "./source";

/** Où en est le son d'un direct. */
export type LiveAudioState =
  /** Pas encore d'initialisation et de premier fragment, ou décodage en route. */
  | "opening"
  /** L'élément ne joue pas (pause, attente, saut). */
  | "paused"
  /** Recalage ou données en route. */
  | "waiting"
  | "playing"
  | "error"
  | "closed";

/** Réglages de {@link openLiveAudio} ; `context` et `element` sont requis. */
export interface ILiveAudioOptions {
  /** Le contexte de la console. */
  readonly context: BaseAudioContext;
  /** L'élément dont l'IMAGE donne l'heure. */
  readonly element: HTMLMediaElement;
  /** Fenêtre décodée d'avance, en s ; 2 par défaut. */
  readonly aheadS?: number | undefined;
  /** Mémoire du direct, en s derrière l'image ; 30 par défaut. */
  readonly retainS?: number | undefined;
  /** Écart son/image toléré avant recalage, en s ; 0,045 par défaut. */
  readonly toleranceS?: number | undefined;
  /** Rendre l'élément muet tant que le pont tourne ; `true` par défaut. */
  readonly mute?: boolean | undefined;
  /** Période du pilote, en ms ; 200 par défaut. */
  readonly everyMs?: number | undefined;
}

/** Ce que le pilote a vu : pour le banc et le journal. */
export interface ILiveAudioStats {
  /** Écart son − image, médiane des dernières lectures, en ms ; `null` hors lecture. */
  readonly driftMs: number | null;
  /** Recalages depuis l'ouverture (le premier départ compris). */
  readonly resyncs: number;
  /** L'avance apprise d'un départ, en ms. */
  readonly leadMs: number;
  /** Réouvertures (nouvelle configuration, ou erreur du décodeur). */
  readonly reopens: number;
}

/** Les événements du pont : le nom donne la charge. */
export interface ILiveAudioEvents {
  /** Le nouvel état. */
  readonly state: LiveAudioState;
  /** L'échec qui arrête le pont. */
  readonly error: Error;
}

/**
 * Le son décodé d'un direct, à nourrir des octets du lecteur (`append`,
 * `flush`) — `createHlsAudioRelay` le fait pour hls.js.
 */
export interface ILiveAudio {
  /** Le son, à brancher sur une tranche : le même nœud pour toute la vie du pont. */
  readonly node: AudioNode;
  /** Où il en est. */
  readonly state: LiveAudioState;
  /** L'écart mesuré et les recalages. */
  readonly stats: ILiveAudioStats;
  /**
   * L'instant de l'élément (s) que le son calcule à l'instant `perfMs` de
   * `performance` (`graphTimeAt`) ; `null` hors lecture. Pour caler autre
   * chose sur ce son (un banc, des sous-titres).
   */
  heardAt(perfMs: number): number | null;
  /**
   * Un ajout du lecteur à son `SourceBuffer` : initialisation ou fragment,
   * avec le `timestampOffset` qu'il lui applique. Copié : l'appelant garde
   * ses octets.
   */
  append(bytes: Uint8Array, offsetS?: number): void;
  /** `SourceBuffer.remove(fromS, toS)`, en instants de l'élément. */
  flush(fromS: number, toS: number): void;
  /** Arrête tout et rend le son à l'élément. */
  close(): Promise<void>;
  /** S'abonne ; rend de quoi se désabonner. */
  on<K extends keyof ILiveAudioEvents>(
    type: K,
    listener: (value: ILiveAudioEvents[K]) => void,
  ): () => void;
}

/** La source ne lit pas d'octets : le lecteur du direct les reçoit par `append`. */
const NO_BYTES: IByteSource = {
  size: 0,
  read: () => Promise.resolve(new Uint8Array(0)),
};

/** Lectures gardées pour la médiane de l'écart (une par image montrée). */
const WINDOW = 9;
/** Lectures exigées avant de juger un écart. */
const MIN_READS = 5;
/** Avance d'un départ : la cible doit être décodée avant que l'image l'atteigne (s). */
const LEAD_S = 0.25;
const LEAD_MAX_S = 1;
/** Après un départ, pas de jugement avant ce délai (ms) : les lectures se remplissent. */
const SETTLE_MS = 500;
/** Une `expectedDisplayTime` à plus d'1 s du rappel est sur une autre horloge (Safari 27.2, MSE). */
const SANE_CLOCK_MS = 1000;
/** Une image vue il y a plus longtemps ne date plus l'élément (ms). */
const FRESH_MS = 250;
/** Un départ dont les données ne viennent pas se vise de nouveau après ce délai (ms). */
const STUCK_MS = 2000;
/** Réouvertures tolérées par minute avant de rendre l'erreur. */
const REOPENS_PER_MIN = 5;
/** `HTMLMediaElement.HAVE_FUTURE_DATA` (HTML §4.8.11.7). */
const HAVE_FUTURE_DATA = 3;

const median = (values: readonly number[]): number => {
  // ES2022 (lib du paquet) : `toSorted` (ES2023) n'existe pas ; trié sur une copie.
  // oxlint-disable-next-line unicorn/no-array-sort -- `toSorted` est ES2023, hors de la lib ES2022 du paquet
  const s = [...values].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 === 1 ? (s[m] ?? 0) : ((s[m - 1] ?? 0) + (s[m] ?? 0)) / 2;
};

/**
 * Ouvre le pont : rien ne sonne avant la première initialisation, le premier
 * fragment et la première fenêtre décodée. Le nœud rendu est branchable tout
 * de suite.
 */
export function openLiveAudio(options: ILiveAudioOptions): ILiveAudio {
  const { context: ctx, element: el } = options;
  const toleranceS = options.toleranceS ?? 0.045;
  const mute = options.mute ?? true;
  const wasMuted = el.muted;
  if (mute) el.muted = true;
  const out = ctx.createGain();

  let state: LiveAudioState = "opening";
  let demuxer = fresh();
  let source: IContainerSource | null = null;
  let opening = false;
  /** Le dernier segment d'initialisation : une réouverture repart de lui. */
  let lastInit: Uint8Array | null = null;
  /** Les ajouts, un à la fois et dans l'ordre (une réouverture change de lecteur). */
  let chain: Promise<unknown> = Promise.resolve();
  let want = false;
  let busy = false;
  let reads: number[] = [];
  let driftMs: number | null = null;
  let resyncs = 0;
  let lead = LEAD_S;
  let startedAt = 0;
  /** La dernière image montrée : instant de `performance` (ms) et instant du média (s). */
  let lastFrame: { perf: number; media: number } | null = null;
  let reopens = 0;
  let recent: number[] = [];
  const listeners: {
    [K in keyof ILiveAudioEvents]: Set<(value: ILiveAudioEvents[K]) => void>;
  } = { state: new Set(), error: new Set() };

  function fresh(): LiveMp4Demuxer {
    return new LiveMp4Demuxer({
      ...(options.retainS === undefined ? {} : { retainS: options.retainS }),
      playedS: () => el.currentTime,
      keep: (t) => t.kind === "audio",
    });
  }
  const emit = <K extends keyof ILiveAudioEvents>(
    type: K,
    value: ILiveAudioEvents[K],
  ): void => {
    for (const f of listeners[type]) f(value);
  };
  const setState = (next: LiveAudioState): void => {
    if (next === state || state === "closed" || state === "error") return;
    state = next;
    emit("state", next);
  };
  /** Lu par fonction : une attente a pu tout fermer. */
  const ended = (): boolean => state === "closed" || state === "error";
  const failWith = (e: unknown): void => {
    if (state === "closed" || state === "error") return;
    setState("error");
    emit("error", e instanceof Error ? e : new Error(String(e)));
  };

  /** Ferme la source et le lecteur en place ; le suivant repart de l'initialisation. */
  const reopen = (init: Uint8Array | null): void => {
    const now = Date.now();
    recent = recent.filter((t) => now - t < 60_000);
    if (recent.length >= REOPENS_PER_MIN) {
      failWith(new Error("le son du direct se rouvre sans cesse"));
      return;
    }
    recent.push(now);
    reopens++;
    const was = source;
    source = null;
    want = false;
    reads = [];
    driftMs = null;
    void was?.close();
    void demuxer.close();
    demuxer = fresh();
    if (state !== "closed" && state !== "error") setState("opening");
    if (init !== null) void demuxer.append(init);
  };

  const ensureOpen = (): void => {
    if (source !== null || opening || state === "closed" || state === "error")
      return;
    opening = true;
    const mine = demuxer;
    const open = async (): Promise<void> => {
      let src: IContainerSource;
      try {
        src = await openContainerSource(NO_BYTES, {
          context: ctx,
          ...(options.aheadS === undefined ? {} : { aheadS: options.aheadS }),
          demuxer: () => mine,
        });
      } catch (e) {
        if (mine === demuxer) failWith(e);
        return;
      } finally {
        opening = false;
      }
      if (mine !== demuxer || ended()) {
        await src.close();
        return;
      }
      source = src;
      src.tracks[0]?.node.connect(out);
      src.on("error", () => reopen(lastInit));
      setState("paused");
      tick();
    };
    void open();
  };

  /**
   * Une lecture de l'écart son − image, à l'instant `perfMs` où l'image
   * `mediaTime` est montrée : le son qu'y CALCULE le graphe (`graphTimeAt`,
   * la même heure que la prise REC MP4) contre l'image.
   */
  const measure = (perfMs: number, mediaTime: number): void => {
    if (busy || !want) return;
    const heard = handle.heardAt(perfMs);
    if (heard === null) return;
    reads.push(heard - mediaTime);
    if (reads.length > WINDOW) reads.shift();
  };

  /** L'instant du média montré à `perfMs` : par la dernière image, sinon `currentTime`. */
  const mediaAt = (perfMs: number): number => {
    const rate = el.playbackRate > 0 ? el.playbackRate : 1;
    const f = lastFrame;
    return f !== null && perfMs - f.perf < FRESH_MS
      ? f.media + ((perfMs - f.perf) / 1000) * rate
      : el.currentTime;
  };

  /**
   * Départ PROGRAMMÉ : vise l'instant que l'élément montrera dans `lead`
   * secondes, décode jusque-là, et dit au processeur à quelle trame du
   * contexte partir — celle que le graphe calcule quand l'image y arrive.
   * Le temps de décodage n'entre plus dans l'accord ; un départ en retard
   * (données pas encore là) se lit dans l'écart et allonge `lead`.
   */
  const start = (src: IContainerSource): void => {
    const base = demuxer.base;
    if (base === null) return;
    busy = true;
    reads = [];
    driftMs = null;
    resyncs++;
    startedAt = performance.now();
    setState("waiting");
    const target = mediaAt(performance.now()) + lead;
    const go = async (): Promise<void> => {
      try {
        await src.seek(Math.max(0, target - base));
        if (source !== src) return;
        const rate = el.playbackRate > 0 ? el.playbackRate : 1;
        const now = performance.now();
        const shownAt = now + ((target - mediaAt(now)) * 1000) / rate;
        want = true;
        src.play(graphTimeAt(ctx, shownAt));
      } catch {
        // Source fermée entre-temps : sa réouverture repartira.
      } finally {
        busy = false;
      }
    };
    void go();
  };

  /** Le pilote : suit l'élément, juge l'écart, recale au-delà de la tolérance. */
  const tick = (): void => {
    const src = source;
    if (src === null || busy) return;
    const running =
      !el.paused && !el.seeking && el.readyState >= HAVE_FUTURE_DATA;
    if (!running) {
      if (want) src.pause();
      want = false;
      reads = [];
      driftMs = null;
      setState("paused");
      return;
    }
    // Contexte suspendu : son heure n'avance pas, tout départ viserait à côté.
    if (ctx.state !== "running") return;
    if (!want) {
      start(src);
      return;
    }
    if (!frames) measure(performance.now(), el.currentTime);
    if (src.state === "playing") setState("playing");
    const since = performance.now() - startedAt;
    if (src.state === "waiting" && since > STUCK_MS) {
      start(src);
      return;
    }
    if (reads.length < MIN_READS || since < SETTLE_MS) return;
    const d = median(reads);
    driftMs = Math.round(d * 1000);
    if (Math.abs(d) > toleranceS) {
      // Son en retard : le départ n'a pas trouvé ses données à temps.
      if (d < 0) lead = Math.min(LEAD_MAX_S, lead * 1.5);
      start(src);
    }
  };

  // L'image, quand l'élément en montre (`requestVideoFrameCallback`, WICG) :
  // une lecture par image, à l'instant où elle est montrée.
  const video = el instanceof HTMLVideoElement ? el : null;
  const frames =
    video !== null && typeof video.requestVideoFrameCallback === "function";
  let frameRequest = 0;
  const onFrame = (now: number, meta: VideoFrameCallbackMetadata): void => {
    if (ended() || video === null) return;
    // Pendant un saut, c'est encore l'image d'avant.
    if (!video.seeking) {
      const expected = meta.expectedDisplayTime;
      const shown = Math.abs(expected - now) < SANE_CLOCK_MS ? expected : now;
      lastFrame = { perf: shown, media: meta.mediaTime };
      measure(shown, meta.mediaTime);
    }
    frameRequest = video.requestVideoFrameCallback(onFrame);
  };
  if (frames) frameRequest = video.requestVideoFrameCallback(onFrame);

  const EVENTS = [
    "play",
    "playing",
    "pause",
    "waiting",
    "seeking",
    "seeked",
    "emptied",
  ] as const;
  for (const e of EVENTS) el.addEventListener(e, tick);
  /** Un saut ou un rechargement : l'image d'avant ne date plus rien. */
  const forget = (): void => {
    lastFrame = null;
  };
  el.addEventListener("seeking", forget);
  el.addEventListener("emptied", forget);
  const timer = setInterval(tick, options.everyMs ?? 200);

  const handle: ILiveAudio = {
    node: out,
    get state() {
      return state;
    },
    heardAt(perfMs) {
      const src = source;
      const base = demuxer.base;
      if (src === null || base === null || src.state !== "playing") return null;
      return src.timeAt(graphTimeAt(ctx, perfMs)) + base;
    },
    get stats() {
      return { driftMs, resyncs, leadMs: Math.round(lead * 1000), reopens };
    },
    append(bytes, offsetS = 0) {
      if (state === "closed" || state === "error") return;
      const own = bytes.slice();
      const step = async (): Promise<void> => {
        try {
          const r = await demuxer.append(own, offsetS);
          if (r === "init" || r === "same-init") lastInit = own;
          if (r === "reconfigure") {
            lastInit = own;
            reopen(own);
          } else if (r === "media") ensureOpen();
        } catch (e) {
          // Un fragment illisible : le suivant repart, le pilote recale.
          if (!(e instanceof Error && e.name === "FormatError")) failWith(e);
        }
      };
      chain = chain.then(step);
    },
    flush(fromS, toS) {
      demuxer.flush(fromS, toS);
    },
    async close() {
      if (state === "closed") return;
      state = "closed";
      clearInterval(timer);
      if (frames) video.cancelVideoFrameCallback(frameRequest);
      for (const e of EVENTS) el.removeEventListener(e, tick);
      el.removeEventListener("seeking", forget);
      el.removeEventListener("emptied", forget);
      if (mute) el.muted = wasMuted;
      const src = source;
      source = null;
      out.disconnect();
      await src?.close();
      await demuxer.close();
      emit("state", "closed");
    },
    on(type, listener) {
      const set = listeners[type];
      set.add(listener);
      return () => set.delete(listener);
    },
  };
  return handle;
}
