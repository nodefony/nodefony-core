/**
 * L'image d'un fichier, sur l'horloge de SON son (ADR `0034-media-contrat.md`,
 * D15 « Symbiose console ↔ conteneur », D16) : la piste vidéo est lue par le
 * MÊME lecteur que les pistes son (`openContainerSource`), décodée par
 * WebCodecs (`VideoDecoder`, matériel quand le navigateur le peut), et
 * chaque image est donnée au mélangeur à l'instant où le graphe calcule le
 * son de cette image (`graphTimeAt`, l'heure dont la prise REC MP4 date ses
 * images). Pas de `<video>` : pas de seconde lecture du fichier, pas de
 * seconde horloge à recaler — l'image et le son ne peuvent pas dériver.
 *
 * Coût (le chemin chaud) :
 *  - au plus `maxFrames` images décodées d'avance (4 par défaut : une image
 *    1080p ≈ 3 Mo de mémoire graphique) — plus, un instant, ce qu'un décodeur
 *    qui réordonne rend d'un coup ; l'anneau est FIXE, rien ne grandit ;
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
import type { ISample, IVideoTrack } from "../../format/core/types";
import type { IImageSource } from "../mixer/sources";

/** La surface d'un `VideoDecoder` dont la lib se sert (un faux, au banc Node). */
export interface IVideoDecoderLike {
  readonly state: CodecState;
  readonly decodeQueueSize: number;
  configure(config: VideoDecoderConfig): void;
  decode(chunk: EncodedVideoChunk): void;
  flush(): Promise<void>;
  reset(): void;
  close(): void;
  addEventListener(type: "dequeue", listener: () => void): void;
  removeEventListener(type: "dequeue", listener: () => void): void;
}

/** L'image d'un fichier : sa piste, sa taille, la source du mélangeur. */
export interface IContainerVideo {
  readonly track: IVideoTrack;
  /** Taille d'affichage (rapport d'aspect de la piste appliqué), en pixels. */
  readonly width: number;
  readonly height: number;
  /** La source du mélangeur (`mixer.add(id, video.image)`). */
  readonly image: IImageSource;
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
  /** Le son avance (sinon : à l'arrêt, l'image tient). */
  readonly running: () => boolean;
  /** Images décodées vivantes au plus ; 4 par défaut. */
  readonly maxFrames?: number;
  /** Pour le banc : un faux décodeur. */
  readonly decoder?: (init: VideoDecoderInit) => IVideoDecoderLike;
}

/** À l'arrêt : regarder si le mélangeur veut l'image (une touche PRÊT, une sortie). */
const IDLE_MS = 250;
/** En lecture, sans image décodée encore : le décodeur réveille avant. */
const STARVED_MS = 100;
const THUMB_MS = 250;

/** La configuration WebCodecs d'une piste (W3C WebCodecs §7.3, `VideoDecoderConfig`). */
export function videoDecoderConfig(track: IVideoTrack): VideoDecoderConfig {
  const c = track.config;
  const cs = c.colorSpace;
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
    ...(cs === undefined
      ? {}
      : {
          colorSpace: {
            primaries: cs.primaries as VideoColorPrimaries | null,
            transfer: cs.transfer as VideoTransferCharacteristics | null,
            matrix: cs.matrix as VideoMatrixCoefficients | null,
            fullRange: cs.fullRange,
          },
        }),
  };
}

export function videoLane(
  track: IVideoTrack,
  config: VideoDecoderConfig,
  options: IVideoLaneOptions,
): IVideoLane {
  const { clock, running } = options;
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
  // ainsi) ; deux fois `max` de place : un décodeur qui réordonne (images B)
  // peut rendre d'un coup ce qu'il tenait. On ne lui DONNE à décoder que
  // tant que `count + decodeQueueSize < max`.
  const cap = max * 2;
  const ring: (VideoFrame | null)[] = Array.from(
    { length: cap },
    (): VideoFrame | null => null,
  );
  let head = 0;
  let count = 0;
  // Les échantillons en attente de décodage, lus dans l'ordre ; compactés par paquets.
  const waiting: ISample[] = [];
  let read = 0;
  /** Le dernier instant (µs) mis en attente : de quoi dire si l'on a assez d'avance. */
  let lastUs = -Infinity;
  /** Après un saut, les morceaux jusqu'à la prochaine image clé sont jetés. */
  let needKey = true;

  let held: VideoFrame | null = null;
  /** `held` n'a pas encore été donnée au mélangeur. */
  let fresh = false;
  let heldAt = 0;
  let lastAt = -Infinity;
  let push: ((frame: VideoFrame, at: number) => void) | null = null;
  let wants: (() => boolean) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;
  let eof = false;
  let flushing = false;
  let failed: Error | null = null;
  let epoch = 0;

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

  /** Montre l'image due à `now`, la donne au mélangeur s'il la veut. */
  const advance = (now: number): void => {
    const t = clock(now) * 1e6;
    while (count > 0) {
      const f = ring[head] ?? null;
      if (f === null || f.timestamp > t) break;
      ring[head] = null;
      head = (head + 1) % cap;
      count--;
      drop(held);
      held = f;
      fresh = true;
      thumbDirty = true;
      // L'instant de `performance` où le graphe calcule cette image.
      heldAt = running() ? now - (t - f.timestamp) / 1000 : now;
    }
    const on = running();
    // À l'arrêt (après un saut), l'image tenue n'est sûrement LA bonne que si
    // la suivante est déjà là (après le point), ou si rien ne vient plus :
    // sinon chaque image décodée depuis l'image clé défilerait à l'écran.
    if (!on && count === 0 && !drained()) return;
    drawThumb(now, !on);
    if (held === null || !fresh || push === null) return;
    if (wants !== null && !wants()) return;
    // Jamais une date qui recule : le mélangeur et la prise les ordonnent.
    const at = heldAt > lastAt ? heldAt : now;
    lastAt = at;
    fresh = false;
    push(held.clone(), at);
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
    while (read < waiting.length && count + d.decodeQueueSize < max) {
      // `at` : `undefined` possible sous les deux configurations (paquet, appli).
      const s = waiting.at(read++);
      if (s === undefined) break;
      if (needKey && !s.key) continue;
      needKey = false;
      const pts = s.pts ?? s.dts ?? 0;
      d.decode(
        new EncodedVideoChunk({
          type: s.key ? "key" : "delta",
          timestamp: Math.round((pts - start) * scale),
          duration: Math.round(s.duration * scale),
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
    timer = null;
    if (closed) return;
    advance(performance.now());
    feed();
    schedule();
  };
  function schedule(): void {
    if (closed || timer !== null) return;
    let delay = IDLE_MS;
    if (running()) {
      const f = count > 0 ? (ring[head] ?? null) : null;
      if (f === null) delay = STARVED_MS;
      else {
        const dueMs = (f.timestamp - clock(performance.now()) * 1e6) / 1000;
        delay = dueMs <= 0 ? 0 : dueMs < STARVED_MS ? dueMs : STARVED_MS;
      }
    }
    timer = setTimeout(tick, delay);
  }
  const rearm = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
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
      },
    });
    d.addEventListener("dequeue", onDequeue);
    d.configure(config);
    decoder = d;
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
      lastAt = -Infinity;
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

  return {
    track,
    width,
    height,
    image,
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
      const us = (pts - start + sample.duration) * scale;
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
      lastAt = -Infinity;
      if (failed === null) open();
      rearm();
    },
    end() {
      eof = true;
      feed();
    },
    wake() {
      rearm();
    },
    close() {
      if (closed) return;
      closed = true;
      if (timer !== null) clearTimeout(timer);
      timer = null;
      shut();
      clearRing();
      drop(held);
      held = null;
      waiting.length = 0;
      push = null;
      wants = null;
      thumbCanvas = null;
      thumbCtx = null;
    },
  };
}
