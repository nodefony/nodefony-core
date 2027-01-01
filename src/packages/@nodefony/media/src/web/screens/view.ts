/**
 * Une VUE : l'image d'une sortie dans une fenêtre, par le chemin le moins
 * cher que le navigateur offre (ADR `0034-media-contrat.md`, D25, étape 4).
 *
 * - un flux d'images (`feed`, l'antenne) : un canvas 2D. L'image reçue est
 *   tenue, dessinée au rafraîchissement suivant de LA fenêtre
 *   (`requestAnimationFrame`, HTML, « animation frames »), puis fermée. Un dessin par image
 *   neuve, un par rafraîchissement au plus, aucun quand rien n'arrive ni
 *   quand la fenêtre est cachée. Aucun objet alloué par image ;
 * - une piste, ou une `<video>` qui sait donner son flux (`captureStream`,
 *   W3C Media Capture from DOM Elements §2) : une `<video>` de la fenêtre.
 *   Le navigateur compose seul : AUCUN dessin de la lib, aucun code par image ;
 * - une `<video>` sans `captureStream` (Safari) : un canvas, dessiné à
 *   chaque image qu'elle montre (`requestVideoFrameCallback`, WICG
 *   video-rvfc §2.2). Ce rappel s'arrête quand la page de la régie est
 *   cachée : l'écran garde alors sa dernière image.
 */
import { ScreenError } from "./types";
import type { IScreenStats, ScreenImage } from "./types";

export interface IImageView {
  /** L'élément à poser dans la fenêtre. */
  readonly el: HTMLElement;
  /** Par où passe l'image. */
  readonly via: "canvas" | "stream" | "element";
  stop(): void;
}

/** `captureStream()` : absent de `lib.dom` ; Firefox ne l'a que préfixé (non employé). */
interface IStreamable {
  captureStream(): MediaStream;
}
const streamable = (
  el: HTMLVideoElement,
): el is HTMLVideoElement & IStreamable =>
  "captureStream" in el && typeof el.captureStream === "function";

const FILL =
  "position:absolute;inset:0;width:100%;height:100%;object-fit:contain;background:#000";

function canvas2d(doc: Document): {
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
} {
  const canvas = doc.createElement("canvas");
  canvas.style.cssText = FILL;
  const ctx = canvas.getContext("2d", { alpha: false });
  if (ctx === null)
    throw new ScreenError("unsupported", "écran : pas de canvas 2D");
  return { canvas, ctx };
}

function feedView(
  win: Window,
  image: Extract<ScreenImage, { kind: "feed" }>,
  stats: IScreenStats,
): IImageView {
  const { canvas, ctx } = canvas2d(win.document);
  let width = 0;
  let height = 0;
  let held: VideoFrame | null = null;
  let raf = 0;
  let stopped = false;
  const draw = (): void => {
    raf = 0;
    const frame = held;
    if (frame === null) return;
    held = null;
    try {
      const w = frame.displayWidth;
      const h = frame.displayHeight;
      if (w !== width || h !== height) {
        canvas.width = width = w;
        canvas.height = height = h;
      }
      ctx.drawImage(frame, 0, 0);
      stats.draws++;
    } finally {
      frame.close();
    }
  };
  const onFrame = (frame: VideoFrame): void => {
    if (stopped) {
      frame.close();
      return;
    }
    stats.frames++;
    if (held !== null) {
      held.close();
      stats.skipped++;
    }
    held = frame;
    if (raf === 0) raf = win.requestAnimationFrame(draw);
  };
  const off = image.feed.subscribe(onFrame);
  return {
    el: canvas,
    via: "canvas",
    stop() {
      if (stopped) return;
      stopped = true;
      off();
      if (raf !== 0) win.cancelAnimationFrame(raf);
      raf = 0;
      held?.close();
      held = null;
    },
  };
}

function streamView(
  doc: Document,
  stream: MediaStream,
  /** Le flux est à la vue (tiré d'une `<video>`) : ses pistes sont arrêtées avec elle. */
  owned: boolean,
): IImageView {
  const video = doc.createElement("video");
  video.style.cssText = FILL;
  video.muted = true;
  video.playsInline = true;
  video.autoplay = true;
  video.srcObject = stream;
  // Muette : la lecture ne demande aucun geste (HTML, « autoplay »).
  video.play().catch(() => undefined);
  let stopped = false;
  return {
    el: video,
    via: "stream",
    stop() {
      if (stopped) return;
      stopped = true;
      video.pause();
      video.srcObject = null;
      if (owned) for (const t of stream.getTracks()) t.stop();
    },
  };
}

function elementView(
  doc: Document,
  source: HTMLVideoElement,
  stats: IScreenStats,
): IImageView {
  const { canvas, ctx } = canvas2d(doc);
  let width = 0;
  let height = 0;
  let callback = 0;
  let stopped = false;
  const onShown = (): void => {
    if (stopped) return;
    callback = source.requestVideoFrameCallback(onShown);
    const w = source.videoWidth;
    const h = source.videoHeight;
    if (w === 0 || h === 0) return;
    if (w !== width || h !== height) {
      canvas.width = width = w;
      canvas.height = height = h;
    }
    try {
      ctx.drawImage(source, 0, 0);
      stats.draws++;
    } catch {
      // Une image qu'on ne peut tirer (source vidée pendant un zap) : la précédente tient.
    }
  };
  callback = source.requestVideoFrameCallback(onShown);
  return {
    el: canvas,
    via: "element",
    stop() {
      if (stopped) return;
      stopped = true;
      source.cancelVideoFrameCallback(callback);
    },
  };
}

/**
 * Fait la vue d'une image dans la fenêtre `win`.
 *
 * @throws ScreenError `unsupported` : pas de canvas 2D, pas de `MediaStream`
 */
export function createView(
  win: Window,
  image: ScreenImage,
  stats: IScreenStats,
): IImageView {
  const doc = win.document;
  if (image.kind === "feed") return feedView(win, image, stats);
  if (image.kind === "track") {
    if (typeof MediaStream === "undefined")
      throw new ScreenError("unsupported", "écran : pas de MediaStream");
    return streamView(doc, new MediaStream([image.track]), false);
  }
  const source = image.element;
  if (streamable(source)) {
    let captured: MediaStream | null = null;
    try {
      captured = source.captureStream();
    } catch {
      // Refusé (source d'une autre origine, contenu protégé) : par le canvas.
    }
    if (captured !== null) {
      // Le son de la source ne passe pas par l'écran : il a sa sortie.
      for (const t of captured.getAudioTracks()) t.stop();
      return streamView(doc, captured, true);
    }
  }
  return elementView(doc, source, stats);
}
