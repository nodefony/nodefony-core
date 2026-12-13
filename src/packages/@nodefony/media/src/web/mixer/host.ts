/**
 * L'hôte du cœur dans un fil du navigateur (Worker ou page) : le rendu WebGL
 * mesuré, l'horloge, le minuteur, l'image de sortie tirée du canvas. Commun
 * au Worker et au cœur sur place : les deux mesurent pareil.
 */
import { createMixerCore } from "./core";
import type { IMixerCore, IMixerCoreOptions } from "./core";
import type { IRenderer } from "./gl";
import type { IMixerStats } from "./protocol";
import type { ISwitcherState, ITake } from "../../switcher/switcher";
import { timings } from "./timing";

export interface IBrowserCore {
  readonly core: IMixerCore<VideoFrame>;
  /** Une image d'une source, envoyée à `sent` (ms, même horloge que `now`). */
  frame(id: string, frame: VideoFrame, at: number, sent: number): void;
  stats(): Omit<IMixerStats, "pageDropped" | "pipeDropped">;
  /** Tirer une image de sortie à chaque dessin (quelqu'un la lit). */
  want(on: boolean): void;
  stop(): void;
}

export function browserCore(
  canvas: OffscreenCanvas | HTMLCanvasElement,
  renderer: IRenderer,
  options: IMixerCoreOptions,
  shown: boolean,
  now: () => number,
  io: {
    output(frame: VideoFrame, at: number): void;
    state(s: ISwitcherState): void;
    take(t: ITake): void;
  },
): IBrowserCore {
  const draw = timings();
  const out = timings();
  const transit = timings();
  let spent = 0;
  let wanted = false;
  const core = createMixerCore<VideoFrame>(
    {
      renderer: {
        width: canvas.width,
        height: canvas.height,
        shown,
        upload(id, image, width, height) {
          const t0 = performance.now();
          renderer.upload(id, image, width, height);
          spent += performance.now() - t0;
        },
        forget: (id) => renderer.forget(id),
        draw(d) {
          const t0 = performance.now();
          renderer.draw(d);
          spent += performance.now() - t0;
          draw.add(spent);
          spent = 0;
        },
      },
      now,
      // Dans un Worker comme dans la page, la poignée d'un minuteur est un nombre.
      later: (fn, ms) => Number(setTimeout(fn, ms)),
      cancel: (handle) => clearTimeout(handle),
      output(at, direct) {
        // Personne ne la lit : la relire du GPU coûterait 9 à 13 ms dans
        // Safari (mesuré le 2026-12-13), pour rien. Écartés au banc : une
        // `ImageBitmap` (le dessin suivant passait de 5 à 25 ms, la copie
        // montrait une image PÉRIMÉE), la relecture asynchrone par tampons de
        // pixels (Safari 23 ms contre 12 ; Chrome 42 ms la page chargée).
        if (!wanted) return;
        const t0 = performance.now();
        let frame: VideoFrame;
        try {
          // Passage direct : une copie de la POIGNÉE de la source (mêmes
          // points, aucune copie), son `timestamp` gardé — la date de la
          // sortie est `at`, donnée à part. Pas `new VideoFrame(direct, …)` :
          // Safari 27.2 tue la page qui encode une image d'une `<video>`
          // enveloppée deux fois à des dates DIFFÉRENTES (même d'1 µs ;
          // SIGILL dans `SharedVideoFrameWriter::writeBuffer`, reproduit le
          // 2026-12-13, WebKit #335907 ; une enveloppe, ou deux à la même
          // date, ou `clone()` passent) — et l'enregistreur enveloppe
          // chaque image pour la dater. Sinon le canvas dessiné.
          frame =
            direct === null
              ? new VideoFrame(canvas, { timestamp: Math.round(at * 1000) })
              : direct.clone();
        } catch {
          // Contexte perdu, image déjà fermée : pas d'image ce tic-ci.
          return;
        }
        out.add(performance.now() - t0);
        io.output(frame, at);
      },
      state: (s) => io.state(s),
      take: (t) => io.take(t),
    },
    options,
  );
  return {
    core,
    frame(id, frame, at, sent) {
      transit.add(now() - sent);
      core.frame(id, frame, at);
    },
    stats: () => ({
      ...core.stats,
      drawMs: draw.median,
      outputMs: out.median,
      inMs: transit.median,
    }),
    want(on) {
      wanted = on;
    },
    stop() {
      core.stop();
      renderer.destroy();
    },
  };
}
