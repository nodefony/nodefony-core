/**
 * L'hôte du cœur dans un fil du navigateur (Worker ou page) : le rendu WebGL
 * mesuré, l'horloge, le minuteur, l'image de sortie tirée du canvas. Commun
 * au Worker et au cœur sur place : les deux mesurent pareil.
 */
import { createMixerCore } from "./core";
import type { IGeneratedImage, IGeneratedSources } from "./generated";
import type { IMixerCore, IMixerCoreOptions } from "./core";
import type { IDraw, IRenderer } from "./gl";
import type { Fault } from "../../switcher/watchdog";
import type { IMixerStats } from "./protocol";
import type { IArmedEnd, ISwitcherState, ITake } from "../../switcher/switcher";
import { timings } from "./timing";

export interface IBrowserCore {
  readonly core: IMixerCore<VideoFrame>;
  /** Une image d'une source, envoyée à `sent` (ms, même horloge que `now`) ; `when` : son instant de régie (s), si elle en a un. */
  frame(
    id: string,
    frame: VideoFrame,
    at: number,
    sent: number,
    when?: number,
  ): void;
  /** L'image générée d'une source (la mire, D19), faite ici ; `null` : plus d'image générée. */
  generate(id: string, image: IGeneratedImage | null): void;
  stats(): Omit<IMixerStats, "pageDropped" | "pipeDropped">;
  /** Tirer une image de sortie à chaque dessin (quelqu'un la lit) ; `repeats` : combler les cases sans image neuve (quelqu'un veut les répétitions). */
  /** `joined` : un lecteur de plus — la prochaine case lui ressort l'image tenue. */
  want(on: boolean, repeats: boolean, joined?: boolean): void;
  /**
   * L'écran PRÊT : un canvas (le sien, ou celui de la page transféré ici)
   * où le cœur montre la source PRÊTE ; `null` le débranche. Faux : pas de
   * WebGL pour lui (l'antenne n'en souffre pas).
   */
  preview(canvas: OffscreenCanvas | HTMLCanvasElement | null): boolean;
  stop(): void;
}

export function browserCore(
  canvas: OffscreenCanvas | HTMLCanvasElement,
  renderer: IRenderer,
  options: IMixerCoreOptions,
  shown: boolean,
  now: () => number,
  io: {
    output(frame: VideoFrame, at: number, repeat: boolean): void;
    state(s: ISwitcherState): void;
    take(t: ITake): void;
    armed(e: IArmedEnd): void;
    fault(id: string, fault: Fault): void;
  },
  /** Un rendu de plus, pour l'écran PRÊT (le même WebGL que l'antenne). */
  makeRenderer: (
    canvas: OffscreenCanvas | HTMLCanvasElement,
  ) => IRenderer | null = () => null,
): IBrowserCore {
  const draw = timings();
  const out = timings();
  const transit = timings();
  let spent = 0;
  let wanted = false;
  /** Quelqu'un veut les répétitions : le cœur comble les cases. */
  let repeats = false;
  /** La dernière sortie, gardée (personne ne veut de répétitions : aucune) pour combler une case. */
  let still: VideoFrame | null = null;
  // Les images générées (la mire, D19), à la taille de la sortie : le
  // passage direct les prend telles quelles. Leur code — le gestionnaire et
  // le calcul — est un morceau chargé au premier besoin : le Worker d'un
  // mélangeur sans mire n'en paie que cet aiguillage.
  let generated: IGeneratedSources | null = null;
  let generating: Promise<IGeneratedSources | null> | null = null;
  let stopped = false;
  const loadGenerated = (): Promise<IGeneratedSources | null> =>
    (generating ??= import("./generated").then(
      ({ browserGenerated }) => {
        if (stopped) return null;
        generated = browserGenerated(
          canvas.width,
          canvas.height,
          // Données au cœur datées de leur envoi ; une image d'amorce porte
          // SON instant de régie (`when`) : le cœur la sert à sa case.
          (id, frame, when, at) => core.frame(id, frame, at ?? now(), when),
          // Aucune image ne viendra : dite comme une source figée (le
          // secours ne la surveille pas, rien d'autre ne le dirait).
          (id) => io.fault(id, "stalled"),
          now,
        );
        // Aucun état à rattraper : chaque image est donnée au cœur à sa
        // naissance, l'état ne sert qu'à ses changements suivants.
        return generated;
      },
      () => null,
    ));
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
        define: (kind, blend) => renderer.define(kind, blend),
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
      // Quelqu'un veut les répétitions : le cœur comble les cases sans image neuve.
      get wanted() {
        return repeats;
      },
      output(at, direct, repeat) {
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
          // Une case comblée : l'image de la source, sinon la dernière
          // sortie gardée — jamais le canvas relu plus tard (son tampon de
          // dessin n'est pas garanti après composition).
          //
          // L'image du canvas est datée 0 : tirée du canvas de la PAGE avec une
          // autre date, puis enveloppée par l'enregistreur, elle fait tomber
          // Safari 27.2 de la même façon (2026-12-31, à la première image ;
          // depuis un `OffscreenCanvas`, ou datée 0, elle passe).
          const from = repeat === true ? (direct ?? still) : direct;
          if (repeat === true && from === null) return;
          frame =
            from === null
              ? new VideoFrame(canvas, { timestamp: 0 })
              : from.clone();
          if (repeat !== true && repeats) {
            still?.close();
            still = frame.clone();
          }
        } catch {
          // Contexte perdu, image déjà fermée : pas d'image ce tic-ci.
          return;
        }
        out.add(performance.now() - t0);
        io.output(frame, at, repeat === true);
      },
      state(s) {
        io.state(s);
        generated?.state(s);
      },
      take: (t) => io.take(t),
      armed: (e) => io.armed(e),
      fault: (id, f) => io.fault(id, f),
    },
    options,
  );
  let screen: IRenderer | null = null;
  /** Le dessin de l'écran PRÊT, réutilisé : une source, sans transition ni noir. */
  const pvw: { -readonly [K in keyof IDraw]: IDraw[K] } = {
    a: null,
    b: null,
    kind: "mix",
    position: 0,
    black: 0,
    sceneA: [],
    sceneB: [],
    layers: [],
  };
  return {
    core,
    frame(id, frame, at, sent, when) {
      // Un seul relevé d'horloge par image : le trajet, et l'instant où elle est vue.
      const seen = now();
      transit.add(seen - sent);
      core.frame(id, frame, at, when, seen);
    },
    generate(id, image) {
      if (generated !== null) {
        generated.set(id, image);
        return;
      }
      // Avant le chargement : dans l'ordre des demandes (une seule promesse).
      void loadGenerated().then((g) => {
        if (g !== null) g.set(id, image);
        else if (!stopped && image !== null) io.fault(id, "stalled");
      });
    },
    stats: () => ({
      ...core.stats,
      drawMs: draw.median,
      outputMs: out.median,
      inMs: transit.median,
    }),
    want(on, rep, joined) {
      wanted = on;
      repeats = on && rep;
      // Un lecteur arrive : l'image tenue lui ressort. Une mire à l'antenne
      // redonne une copie de son image (exacte, passage direct) ; sinon le
      // cœur ressort ce qu'il tient — la poignée de la source si elle n'est
      // pas encore partie au GPU, le dessin sinon.
      if (
        on &&
        joined === true &&
        generated?.refresh(core.state.program) !== true
      )
        core.renew();
      if (repeats) return;
      still?.close();
      still = null;
    },
    preview(target) {
      core.preview(null);
      screen?.destroy();
      screen = null;
      if (target === null) return true;
      const r = makeRenderer(target);
      if (r === null) return false;
      screen = r;
      core.preview({
        upload: (id, image, width, height) =>
          r.upload(id, image, width, height),
        show(id, scene) {
          pvw.a = id;
          pvw.sceneA = scene;
          r.draw(pvw);
        },
        forget: (id) => r.forget(id),
      });
      // Une mire PRÊTE n'envoie rien d'elle-même : son image, maintenant.
      generated?.refresh(core.state.preview);
      return true;
    },
    stop() {
      stopped = true;
      generated?.stop();
      generated = null;
      core.stop();
      still?.close();
      still = null;
      screen?.destroy();
      screen = null;
      renderer.destroy();
    },
  };
}
