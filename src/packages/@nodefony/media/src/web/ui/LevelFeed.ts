/**
 * Boucle de mesure à PLUSIEURS points — celle d'une console : un vumètre par
 * tranche, par bus, pour le master. (`MeterFeed`, lui, sert le lecteur TV :
 * un seul point, avec son spectre.)
 *
 * Une seule boucle `requestAnimationFrame` pour tous les points ; elle ne
 * tourne que s'il y a au moins un point ET que l'onglet est visible. Chaque
 * point est un `LevelTap` : une dérivation, qui ne change pas un échantillon.
 */
import { holdInto, settleInto } from "../../model/ballistics";
import type { IStereoLevel } from "../../model/types";
import { CLIP_DBFS, METER_FLOOR_DBFS } from "../../model/units";
import { createLevelTap, silentStereo } from "../engine/taps/LevelTap";
import type { ILevelTap } from "../engine/taps/LevelTap";

/** Ce qu'un vumètre affiche. Les tableaux sont RÉUTILISÉS d'une image à l'autre. */
export interface ILevelFrame {
  /** Crête G, D, en dBFS, retombée appliquée. */
  peak: Float32Array;
  /** Valeur efficace G, D ; au plancher si le flux est en crête seule (`rms: false`). */
  rms: Float32Array;
  /** Crête maintenue G, D. */
  hold: Float32Array;
  /** Une crête a touché le plafond il y a moins d'une seconde. */
  clip: boolean;
}

export type LevelListener = (frame: ILevelFrame) => void;

export interface ILevelFeed {
  /** Pose un point de mesure sur `node` ; rend de quoi le retirer. */
  watch(node: AudioNode, listener: LevelListener): () => void;
  /** Points de mesure en place. */
  readonly size: number;
}

interface IPoint {
  tap: ILevelTap;
  listener: LevelListener;
  frame: ILevelFrame;
  since: Float64Array;
  clipUntil: number;
}

const CLIP_HOLD_MS = 1200;
/** Fenêtre des analyseurs : 43 ms à 48 kHz, elle couvre deux images à 60 Hz. */
const FFT_SIZE = 2048;

export interface ILevelFeedOptions {
  /**
   * Intervalle minimal entre deux mesures, en ms (0 : chaque image). 33 sur
   * un Pi : la moitié du travail, et aucune crête perdue tant que l'intervalle
   * reste sous la fenêtre (43 ms) — la retombée suit `dt`, elle reste juste.
   */
  everyMs?: number;
  /**
   * Mesurer la valeur efficace (défaut). `false` : crête seule — un vumètre
   * à LED n'affiche rien d'autre ; `frame.rms` reste alors au plancher.
   */
  rms?: boolean;
}

export function createLevelFeed(
  ctx: BaseAudioContext,
  options: ILevelFeedOptions = {},
): ILevelFeed {
  const everyMs = Math.max(0, options.everyMs ?? 0);
  const withRms = options.rms ?? true;
  const points = new Set<IPoint>();
  const levels: IStereoLevel = silentStereo();
  const measured = new Float32Array(2);
  /** Un seul tampon de lecture pour tous les points : il reste en cache. */
  const buffer = new Float32Array(FFT_SIZE);
  let handle = 0;
  let last = 0;
  let watching = false;

  const tick = (now: number) => {
    handle = requestAnimationFrame(tick);
    if (last !== 0 && now - last < everyMs) return;
    const dt = last === 0 ? 0 : Math.min(0.5, (now - last) / 1000);
    last = now;
    for (const p of points) {
      if (withRms) {
        p.tap.read(levels);
        measured[0] = levels.left.rms;
        measured[1] = levels.right.rms;
        settleInto(p.frame.rms, measured, dt, METER_FLOOR_DBFS);
        measured[0] = levels.left.peak;
        measured[1] = levels.right.peak;
      } else p.tap.readPeak(measured);
      if (measured[0] >= CLIP_DBFS || measured[1] >= CLIP_DBFS)
        p.clipUntil = now + CLIP_HOLD_MS;
      settleInto(p.frame.peak, measured, dt, METER_FLOOR_DBFS);
      holdInto(p.frame.hold, p.since, measured, now, dt, METER_FLOOR_DBFS);
      p.frame.clip = now < p.clipUntil;
      p.listener(p.frame);
    }
  };
  const start = () => {
    if (handle !== 0 || points.size === 0 || document.hidden) return;
    last = 0;
    handle = requestAnimationFrame(tick);
  };
  const stop = () => {
    if (handle !== 0) cancelAnimationFrame(handle);
    handle = 0;
  };
  const onVisibility = () => {
    if (document.hidden) stop();
    else start();
  };

  return {
    get size() {
      return points.size;
    },
    watch(node, listener) {
      const point: IPoint = {
        tap: createLevelTap(ctx, node, FFT_SIZE, buffer),
        listener,
        frame: {
          peak: new Float32Array(2).fill(METER_FLOOR_DBFS),
          rms: new Float32Array(2).fill(METER_FLOOR_DBFS),
          hold: new Float32Array(2).fill(METER_FLOOR_DBFS),
          clip: false,
        },
        since: new Float64Array(2),
        clipUntil: 0,
      };
      points.add(point);
      if (!watching) {
        watching = true;
        document.addEventListener("visibilitychange", onVisibility);
      }
      start();
      return () => {
        if (!points.delete(point)) return;
        point.tap.remove();
        if (points.size > 0) return;
        stop();
        watching = false;
        document.removeEventListener("visibilitychange", onVisibility);
      };
    },
  };
}
