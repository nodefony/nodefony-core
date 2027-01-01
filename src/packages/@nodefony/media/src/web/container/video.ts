/**
 * L'image d'un fichier, sur l'horloge de SON son (ADR `0034-media-contrat.md`,
 * D15 « Symbiose console ↔ conteneur », D16) : la piste vidéo est lue par le
 * MÊME lecteur que les pistes son (`openContainerSource`), décodée par
 * WebCodecs (`VideoDecoder`, matériel quand le navigateur le peut), et
 * chaque image est DATÉE de l'instant où le graphe calcule le son de cette
 * image (`graphTimeAt`, l'heure dont la prise REC MP4 date ses images). Pas
 * de `<video>` : pas de seconde lecture du fichier, pas de seconde horloge à
 * recaler — l'image et le son ne peuvent pas dériver.
 *
 * Donnée D'AVANCE (ADR D18, « L'image d'un fichier sur les cases de la
 * régie ») : un fichier connaît ses images avant leur instant. Chacune part
 * au mélangeur dès qu'elle est à moins de {@link AHEAD_MAX_MS} de son instant
 * ({@link AHEAD_FRAMES} au plus), avec sa date à venir et son instant EXACT
 * sur l'horloge du son (`contextAt`, des échantillons : aucun relevé
 * d'horloge dedans). Le mélangeur la garde jusqu'à sa case : le choix de
 * l'image d'une case ne dépend plus du trajet d'un message (page → Worker),
 * ni du retard d'un minuteur de la page. L'horloge du fichier change (pause,
 * attente de données, saut) : l'image tenue repart, datée de maintenant et
 * sans instant du son — le mélangeur jette ce qu'il gardait d'avance.
 *
 * Coût (le chemin chaud) :
 *  - au plus `maxFrames` images décodées d'avance (4 par défaut : une image
 *    1080p ≈ 3 Mo de mémoire graphique), ce que le décodeur a REÇU sans
 *    l'avoir rendu compris (`decodeQueueSize`, W3C WebCodecs §4.2, ne
 *    compte que ce qu'il n'a pas encore pris : Chrome prend tout aussitôt —
 *    il rendait d'un coup plus que l'anneau, et l'image la plus proche de
 *    son instant était jetée) ; ce qu'il GARDE pour réordonner (images B)
 *    s'apprend et ne compte pas ; l'anneau est FIXE, rien ne grandit ;
 *  - par image, rien d'autre que ce que WebCodecs impose : le morceau encodé
 *    (`EncodedVideoChunk`) et le `clone()` donné au mélangeur (une
 *    référence, pas une copie de pixels) ; un seul minuteur, une seule
 *    fonction, réarmé à l'échéance de l'image suivante ;
 *  - une image non voulue par le mélangeur (hors antenne et hors PRÊT) n'est
 *    pas poussée ; la vignette d'une tête est dessinée au plus 4 fois par s ;
 *  - chaque `VideoFrame` est fermée sur tous les chemins : remplacée, sautée,
 *    décodée avant le point d'un saut, à la fermeture, sur erreur.
 *
 * Ce que ça ne fait pas encore : la rotation de la piste (`rotation`), le
 * désentrelacement d'une piste à trames (`interlaced: "fields"`, rendue
 * telle que décodée), une piste vidéo sans aucune piste son.
 */
import type {
  ISample,
  IVideoTrack,
  VideoMatrix,
  VideoPrimaries,
  VideoTransfer,
} from "../../format/core/types";
import type { IFrameFeed } from "../engine/frames";
import type { IImageSource } from "../mixer/sources";
import { createWake } from "./wake";

/**
 * `VideoDecoderConfig`, avec TOUS les noms de couleur de WebCodecs : les types
 * DOM de TypeScript n'ont pas encore ceux de BT.2020 ni du HDR.
 */
export interface IVideoDecoderConfig extends Omit<
  VideoDecoderConfig,
  "colorSpace"
> {
  /** Les couleurs dites par le conteneur ; absent : au décodeur de les lire. */
  readonly colorSpace?:
    | {
        readonly primaries?: VideoPrimaries | null | undefined;
        readonly transfer?: VideoTransfer | null | undefined;
        readonly matrix?: VideoMatrix | null | undefined;
        readonly fullRange?: boolean | null | undefined;
      }
    | undefined;
}

/** La surface d'un `VideoDecoder` dont la lib se sert (un faux, au banc Node). */
export interface IVideoDecoderLike {
  readonly state: CodecState;
  /** Morceaux que le décodeur n'a pas encore pris. */
  readonly decodeQueueSize: number;
  configure(config: IVideoDecoderConfig): void;
  decode(chunk: EncodedVideoChunk): void;
  flush(): Promise<void>;
  reset(): void;
  close(): void;
  addEventListener(type: "dequeue", listener: () => void): void;
  removeEventListener(type: "dequeue", listener: () => void): void;
}

/** L'image d'un fichier : sa piste, sa taille, la source du mélangeur. */
export interface IContainerVideo {
  /** La piste telle que le conteneur la décrit. */
  readonly track: IVideoTrack;
  /** Taille d'affichage (rapport d'aspect de la piste appliqué), en pixels. */
  readonly width: number;
  /** Voir `width`. */
  readonly height: number;
  /** La source du mélangeur (`mixer.add(id, video.image)`). */
  readonly image: IImageSource;
  /**
   * L'image du fichier SEULE, hors du mélangeur (ADR D25, étape 4 : une
   * tranche sur un écran — `screens.output({ image: { kind: "feed", feed } })`
   * de `media/web/screens`) : chaque image MONTRÉE, à son instant sur
   * l'horloge du son, datée sur l'horloge de la page (ms). L'abonné reçoit
   * une copie de la POIGNÉE (`clone()`, mêmes points) et la FERME ; il
   * reçoit d'abord l'image tenue (un fichier en pause montre la sienne).
   * Sans abonné : rien. Elle ne passe ni par `image` ni par `wants` : le
   * mélangeur n'en sait rien.
   */
  readonly feed: IFrameFeed;
  /**
   * Une vignette : l'image montrée dessinée dans `canvas` (2D), au plus
   * toutes les `everyMs` ms en lecture, tout de suite à l'arrêt ou après un
   * saut. `null` l'arrête. Coût : un `drawImage` (GPU) par dessin.
   */
  thumbnail(
    canvas: HTMLCanvasElement | OffscreenCanvas | null,
    everyMs?: number,
  ): void;
  /** L'erreur du décodeur d'image ; le son, lui, continue. */
  readonly failed: Error | null;
}

/** Ce que la source fichier pilote (interne à `media/web/container`). */
export interface IVideoLane extends IContainerVideo {
  /** Un échantillon de la piste, dans l'ordre du fichier. */
  submit(sample: ISample): void;
  /** Moins de `aheadS` s d'image attendent : lire plus loin. */
  hungry(aheadS: number): boolean;
  /** Après un saut du lecteur : tout ce qui attendait est jeté ; la dernière image tient. */
  reset(): void;
  /** Plus rien à lire : le décodeur rend ses dernières images. */
  end(): void;
  /** L'horloge a changé (lecture, pause, saut) : regarder maintenant. */
  wake(): void;
  close(): void;
}

export interface IVideoLaneOptions {
  /** L'instant du fichier (s) que le graphe calcule à l'instant `perfMs`. */
  readonly clock: (perfMs: number) => number;
  /**
   * L'instant du contexte audio (s) où l'instant `seconds` du fichier joue,
   * à l'échantillon ; NaN quand le son n'avance pas. Absent : les images ne
   * portent que leur date sur l'horloge de la page.
   */
  readonly contextAt?: (seconds: number) => number;
  /** Le son avance (sinon : à l'arrêt, l'image tient). */
  readonly running: () => boolean;
  /** Images décodées vivantes au plus ; 4 par défaut. */
  readonly maxFrames?: number;
  /** Pour le banc : un faux décodeur. */
  readonly decoder?: (init: VideoDecoderInit) => IVideoDecoderLike;
}

/** Images qu'un décodeur garde au plus pour les réordonner : 16 en H.264 comme en HEVC [NV : UIT-T H.264 et H.265, annexe A, non relues ici]. */
const KEPT_MAX = 16;
/** À l'arrêt : regarder si le mélangeur veut l'image (une touche PRÊT, une sortie). */
const IDLE_MS = 250;
/** En lecture, sans image décodée encore : le décodeur réveille avant. */
const STARVED_MS = 100;
const THUMB_MS = 250;
/** Une image part au mélangeur au plus tant de ms avant son instant… */
export const AHEAD_MAX_MS = 100;
/** … au moins tant (un fichier lent : un réveil exprès)… */
export const AHEAD_MIN_MS = 20;
/** … et jamais plus de tant d'images d'avance (la file du mélangeur est bornée). */
export const AHEAD_FRAMES = 3;

/** Ce navigateur décode-t-il `config` ? (`isConfigSupported`, W3C WebCodecs §4.4). */
export const decodesVideo = async (
  config: IVideoDecoderConfig,
): Promise<boolean> => {
  const decoder: {
    isConfigSupported(
      config: IVideoDecoderConfig,
    ): Promise<{ readonly supported?: boolean }>;
  } = VideoDecoder;
  try {
    return (await decoder.isConfigSupported(config)).supported === true;
  } catch {
    return false;
  }
};

/** La configuration WebCodecs d'une piste (W3C WebCodecs §7.3, `VideoDecoderConfig`). */
export function videoDecoderConfig(track: IVideoTrack): IVideoDecoderConfig {
  const c = track.config;
  return {
    codec: c.codec,
    codedWidth: c.codedWidth,
    codedHeight: c.codedHeight,
    ...(c.description === undefined ? {} : { description: c.description }),
    ...(c.displayAspectWidth === undefined ||
    c.displayAspectHeight === undefined
      ? {}
      : {
          displayAspectWidth: c.displayAspectWidth,
          displayAspectHeight: c.displayAspectHeight,
        }),
    ...(c.colorSpace === undefined ? {} : { colorSpace: c.colorSpace }),
  };
}

export function videoLane(
  track: IVideoTrack,
  config: IVideoDecoderConfig,
  options: IVideoLaneOptions,
): IVideoLane {
  const { clock, running } = options;
  const whenOf = (us: number): number =>
    options.contextAt?.(us / 1e6) ?? Number.NaN;
  const max = Math.max(1, options.maxFrames ?? 4);
  const scale = 1e6 / track.timescale;
  const start = track.startTicks ?? 0;
  const make =
    options.decoder ??
    ((init: VideoDecoderInit): IVideoDecoderLike => new VideoDecoder(init));
  const c = track.config;
  const height = c.codedHeight;
  const width =
    c.displayAspectWidth !== undefined && c.displayAspectHeight !== undefined
      ? Math.round((height * c.displayAspectWidth) / c.displayAspectHeight)
      : c.codedWidth;

  // L'anneau des images décodées, dans l'ordre d'affichage (WebCodecs les rend
  // ainsi). On ne DONNE au décodeur que tant que `count + inside − hold < max` ;
  // il reste la place de ce qu'il garde et rend d'un coup, à la fin du fichier
  // surtout. À deux fois `max`, les plus anciennes étaient jetées : Firefox
  // 162 y perdait de 1 à 5 images par fichier (mesuré le 2027-01-01).
  const cap = max + KEPT_MAX;
  const ring: (VideoFrame | null)[] = Array.from(
    { length: cap },
    (): VideoFrame | null => null,
  );
  let head = 0;
  let count = 0;
  // Les échantillons en attente de décodage, lus dans l'ordre ; compactés par paquets.
  // Donné au décodeur, un échantillon n'est plus retenu : il tient la fenêtre
  // de lecture du fichier (256 Kio) d'où il vient.
  const waiting: (ISample | null)[] = [];
  let read = 0;
  /** Le dernier instant (µs) mis en attente : de quoi dire si l'on a assez d'avance. */
  let lastUs = -Infinity;
  /** Après un saut, les morceaux jusqu'à la prochaine image clé sont jetés. */
  let needKey = true;
  /** Morceaux donnés au décodeur dont l'image n'est pas encore rendue. */
  let inside = 0;
  /**
   * Ce que le décodeur GARDE sans le rendre (il réordonne) : le plus petit
   * reste vu après une image rendue ; relevé quand l'anneau reste vide alors
   * qu'il a tout pris (il en garde plus).
   */
  let hold = 0;
  let primed = false;
  /** Une image rendue depuis le dernier passage du minuteur. */
  let outs = false;
  /** L'instant (µs) de la dernière image donnée au mélangeur ; `given` : l'une l'a été d'avance, pas encore échue. */
  let sentUs = -Infinity;
  let given = false;

  let held: VideoFrame | null = null;
  /** `held` n'a pas encore été donnée au mélangeur. */
  let fresh = false;
  let heldAt = 0;
  let lastAt = -Infinity;
  let push:
    ((frame: VideoFrame, at: number, contextS?: number) => void) | null = null;
  let wants: (() => boolean) | null = null;
  /** Le réveil est posé. */
  let armed = false;
  let closed = false;
  let eof = false;
  let flushing = false;
  let failed: Error | null = null;
  let epoch = 0;

  /** Les abonnés de `feed`, en tableau : parcouru sans itérateur à chaque image. */
  const subs: ((frame: VideoFrame, at: number) => void)[] = [];
  /** L'image tenue n'a pas encore été donnée aux abonnés. */
  let feedDirty = false;

  let thumbCanvas: HTMLCanvasElement | OffscreenCanvas | null = null;
  let thumbCtx:
    CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D | null = null;
  let thumbEvery = THUMB_MS;
  let thumbLast = -Infinity;
  let thumbDirty = false;
  let thumbW = 0;
  let thumbH = 0;
  // Le rectangle de l'image dans la vignette (proportions gardées), recalculé si la taille change.
  let tx = 0;
  let ty = 0;
  let tw = 0;
  let th = 0;

  const drop = (f: VideoFrame | null): void => {
    f?.close();
  };
  const clearRing = (): void => {
    for (let i = 0; i < cap; i++) {
      drop(ring[i] ?? null);
      ring[i] = null;
    }
    head = 0;
    count = 0;
  };

  const drawThumb = (now: number, force: boolean): void => {
    const g = thumbCtx;
    const cv = thumbCanvas;
    if (g === null || cv === null || held === null || !thumbDirty) return;
    if (!force && now - thumbLast < thumbEvery) return;
    if (cv.width !== thumbW || cv.height !== thumbH) {
      thumbW = cv.width;
      thumbH = cv.height;
      const k = Math.min(thumbW / width, thumbH / height);
      tw = Math.round(width * k);
      th = Math.round(height * k);
      tx = (thumbW - tw) >> 1;
      ty = (thumbH - th) >> 1;
      g.fillStyle = "#000";
      g.fillRect(0, 0, thumbW, thumbH);
    }
    g.drawImage(held, tx, ty, tw, th);
    thumbLast = now;
    thumbDirty = false;
  };

  /**
   * Montre l'image due à `now`, la donne au mélangeur s'il la veut ; en
   * lecture, lui donne d'avance celles qui suivent.
   */
  const advance = (now: number): void => {
    const t = clock(now) * 1e6;
    const on = running();
    while (count > 0) {
      const f = ring[head] ?? null;
      if (f === null || f.timestamp > t) break;
      ring[head] = null;
      head = (head + 1) % cap;
      count--;
      drop(held);
      held = f;
      // Donnée d'avance : le mélangeur l'a déjà, à sa date.
      fresh = f.timestamp > sentUs;
      if (!fresh && f.timestamp === sentUs) given = false;
      thumbDirty = feedDirty = true;
      // L'instant de `performance` où le graphe calcule cette image.
      heldAt = on ? now - (t - f.timestamp) / 1000 : now;
    }
    // À l'arrêt (après un saut), l'image tenue n'est sûrement LA bonne que si
    // la suivante est déjà là (après le point), ou si rien ne vient plus :
    // sinon chaque image décodée depuis l'image clé défilerait à l'écran.
    if (!on && count === 0 && !drained()) return;
    drawThumb(now, !on);
    if (feedDirty) {
      feedDirty = false;
      if (held !== null)
        for (let i = 0; i < subs.length; i++)
          subs.at(i)?.(held.clone(), heldAt);
    }
    if (push === null) return;
    if (held !== null && fresh && (wants === null || wants())) {
      // Jamais une date qui recule : le mélangeur et la prise les ordonnent.
      const at = heldAt > lastAt ? heldAt : now;
      lastAt = at;
      fresh = false;
      if (held.timestamp > sentUs) sentUs = held.timestamp;
      push(held.clone(), at, on ? whenOf(held.timestamp) : Number.NaN);
    }
    if (!on) return;
    // D'avance : l'horloge court droit, l'instant de chacune est connu.
    for (let i = 0; i < count && i < AHEAD_FRAMES; i++) {
      const f = ring[(head + i) % cap] ?? null;
      if (f === null) break;
      if (f.timestamp <= sentUs) continue;
      const lead = (f.timestamp - t) / 1000;
      if (lead > AHEAD_MAX_MS || (wants !== null && !wants())) break;
      sentUs = f.timestamp;
      given = true;
      push(f.clone(), now + lead, whenOf(f.timestamp));
    }
  };

  let decoder: IVideoDecoderLike | null = null;
  /** Plus rien ne viendra du décodeur sans nouvel échantillon. */
  function drained(): boolean {
    const d = decoder;
    return d === null || (read >= waiting.length && d.decodeQueueSize === 0);
  }
  const feed = (): void => {
    const d = decoder;
    if (d?.state !== "configured" || closed) return;
    while (read < waiting.length && count + inside - hold < max) {
      // `at` : `undefined` possible sous les deux configurations (paquet, appli).
      const s = waiting.at(read);
      if (s === undefined || s === null) break;
      waiting[read++] = null;
      if (needKey && !s.key) continue;
      needKey = false;
      const pts = s.pts ?? s.dts ?? 0;
      inside++;
      d.decode(
        new EncodedVideoChunk({
          type: s.key ? "key" : "delta",
          timestamp: Math.round((pts - start) * scale),
          duration: Math.round(s.durationTicks * scale),
          data: s.data,
        }),
      );
    }
    if (read > 64) {
      waiting.splice(0, read);
      read = 0;
    }
    if (eof && read >= waiting.length && !flushing) {
      flushing = true;
      d.flush().catch(() => undefined);
    }
  };

  const tick = (): void => {
    armed = false;
    if (closed) return;
    advance(performance.now());
    // L'anneau vide, rien de rendu depuis le dernier passage, et le décodeur
    // a tout pris : il garde ses images (il réordonne plus qu'on ne croyait).
    if (count === 0 && !outs && inside > hold && decoder?.decodeQueueSize === 0)
      hold = inside;
    outs = false;
    feed();
    schedule();
  };
  const wake = createWake(tick);
  function schedule(): void {
    if (closed || armed) return;
    let delay = IDLE_MS;
    if (running()) {
      const f = count > 0 ? (ring[head] ?? null) : null;
      if (f === null) delay = STARVED_MS;
      else {
        const t = clock(performance.now()) * 1e6;
        let dueMs = (f.timestamp - t) / 1000;
        // La première image trop loin encore pour partir d'avance : un
        // réveil exprès, AHEAD_MIN_MS avant son instant (un fichier lent).
        for (let i = 0; i < count && i < AHEAD_FRAMES; i++) {
          const u = ring[(head + i) % cap] ?? null;
          if (u === null || u.timestamp <= sentUs) continue;
          const lead = (u.timestamp - t) / 1000;
          if (lead > AHEAD_MAX_MS && lead - AHEAD_MIN_MS < dueMs)
            dueMs = lead - AHEAD_MIN_MS;
          break;
        }
        delay = dueMs <= 0 ? 0 : dueMs < STARVED_MS ? dueMs : STARVED_MS;
      }
    }
    armed = true;
    // Un minuteur compte en millisecondes ENTIÈRES (WHATWG HTML §8.7, `long
    // timeout`) : 39,6 sonnait à 39, avant l'échéance, et se reposait à 0,6
    // — soit 0 — jusqu'à elle.
    wake.set(Math.ceil(delay));
  }
  const rearm = (): void => {
    armed = false;
    schedule();
  };

  const onDequeue = (): void => {
    feed();
  };
  const open = (): void => {
    const mine = epoch;
    const d = make({
      output: (frame) => {
        if (closed || mine !== epoch) {
          frame.close();
          return;
        }
        inside--;
        outs = true;
        // Ce qu'il garde : ce qu'il a pris sans le rendre, au plus bas vu.
        const kept = inside - d.decodeQueueSize;
        if (!primed || kept < hold) hold = kept > 0 ? kept : 0;
        primed = true;
        if (count === cap) {
          // Ne devrait pas arriver (on ne décode pas au-delà) : la plus ancienne cède.
          drop(ring[head] ?? null);
          ring[head] = null;
          head = (head + 1) % cap;
          count--;
        }
        ring[(head + count) % cap] = frame;
        count++;
        // Une image passée (le décodage depuis l'image clé d'un saut) cède tout de suite.
        const now = performance.now();
        advance(now);
        feed();
        if (running() || fresh) rearm();
      },
      error: (e) => {
        if (closed || mine !== epoch) return;
        failed = e instanceof Error ? e : new Error("video decoder");
        clearRing();
        // Plus rien ne sera décodé : ce qui attendait ne sert plus.
        waiting.length = 0;
        read = 0;
      },
    });
    d.addEventListener("dequeue", onDequeue);
    d.configure(config);
    decoder = d;
    inside = hold = 0;
    primed = false;
  };
  const shut = (): void => {
    const d = decoder;
    decoder = null;
    if (d === null) return;
    d.removeEventListener("dequeue", onDequeue);
    if (d.state !== "closed") d.close();
  };
  open();

  const image: IImageSource = {
    kind: "container",
    start(p, w) {
      push = p;
      wants = w ?? null;
      // Le mélangeur repart (un autre mélangeur, un zap) : l'image tenue lui est due.
      fresh = held !== null;
      lastAt = sentUs = -Infinity;
      given = false;
      advance(performance.now());
      rearm();
    },
    stop() {
      push = null;
      wants = null;
    },
    // Le mélangeur la veut maintenant (PRÊT, antenne) : un fichier en pause
    // ne fait aucune image nouvelle, l'image tenue lui est donc due.
    refresh() {
      if (held === null || push === null) return;
      fresh = true;
      advance(performance.now());
    },
  };

  const alone: IFrameFeed = {
    width,
    height,
    subscribe(listener) {
      if (closed || subs.includes(listener)) return () => undefined;
      subs.push(listener);
      if (held !== null && !feedDirty) listener(held.clone(), heldAt);
      return () => {
        const at = subs.indexOf(listener);
        if (at >= 0) subs.splice(at, 1);
      };
    },
  };

  return {
    track,
    width,
    height,
    image,
    feed: alone,
    get failed() {
      return failed;
    },
    thumbnail(canvas, everyMs = THUMB_MS) {
      thumbCanvas = canvas;
      thumbEvery = everyMs;
      thumbW = thumbH = 0;
      thumbCtx = canvas === null ? null : canvas.getContext("2d");
      thumbDirty = held !== null;
      drawThumb(performance.now(), true);
    },
    submit(sample) {
      if (closed || failed !== null) return;
      waiting.push(sample);
      const pts = sample.pts ?? sample.dts ?? 0;
      const us = (pts - start + sample.durationTicks) * scale;
      if (us > lastUs) lastUs = us;
      feed();
    },
    hungry(aheadS) {
      if (closed || failed !== null || eof) return false;
      return lastUs - clock(performance.now()) * 1e6 < aheadS * 1e6;
    },
    reset() {
      if (closed) return;
      epoch++;
      shut();
      clearRing();
      waiting.length = 0;
      read = 0;
      lastUs = -Infinity;
      needKey = true;
      eof = flushing = false;
      lastAt = sentUs = -Infinity;
      if (failed === null) open();
      rearm();
    },
    end() {
      eof = true;
      feed();
    },
    wake() {
      // L'horloge du fichier n'est plus celle des images données d'avance :
      // l'image tenue repart, et les retire du mélangeur.
      if (given) fresh = held !== null;
      given = false;
      sentUs = held === null ? -Infinity : held.timestamp;
      // Tout de suite : attendre l'échéance de l'image suivante la donnerait
      // à son instant, plus d'avance (et un arrêt laisserait courir les
      // images données).
      wake.off();
      tick();
    },
    close() {
      if (closed) return;
      closed = true;
      wake.off();
      armed = false;
      shut();
      clearRing();
      drop(held);
      held = null;
      waiting.length = 0;
      push = null;
      wants = null;
      subs.length = 0;
      thumbCanvas = null;
      thumbCtx = null;
    },
  };
}
