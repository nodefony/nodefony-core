/**
 * Boucle de mesure à PLUSIEURS points — celle d'une console : un vumètre par
 * tranche, par bus, pour le master. (`MeterFeed`, lui, sert le lecteur TV :
 * un seul point, avec son spectre.)
 *
 * Une seule boucle `requestAnimationFrame` pour tous les points ; elle ne
 * tourne que s'il y a au moins un point ET que l'onglet est visible. Chaque
 * point est une dérivation, qui ne change pas un échantillon : une entrée de
 * la banque de crêtes (un processeur du fil audio pour tous les points, voir
 * {@link createPeakLevelFeed}) ou, à défaut, un `LevelTap` (deux analyseurs).
 *
 * Onglet caché, la banque de {@link createPeakLevelFeed} se tait : elle
 * posterait 62 fois par seconde à une page qui ne lit pas, et le maximum
 * cumulé s'afficherait au retour, voyant d'écrêtage compris.
 */
import { holdInto, settleInto } from "../../model/ballistics";
import type { IStereoLevel } from "../../model/types";
import { CLIP_DBFS, METER_FLOOR_DBFS } from "../../model/units";

/** Le seuil d'écrêtage en simple précision, comme les crêtes lues. */
const CLIP_DBFS_F32 = Math.fround(CLIP_DBFS);
import { createLevelTap, silentStereo } from "../engine/taps/LevelTap";
import type { ILevelTap } from "../engine/taps/LevelTap";
import { openPeakBank } from "../engine/taps/PeakBank";
import type { IPeakBank, IPeakReader } from "../engine/taps/PeakBank";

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

/**
 * Reçoit chaque mesure. L'objet est RÉUTILISÉ d'une image à l'autre : le lire,
 * ne pas le garder.
 */
export type LevelListener = (frame: ILevelFrame) => void;

/** Une seule boucle de mesure pour tous les vumètres d'une console. */
export interface ILevelFeed {
  /** Pose un point de mesure sur `node` ; rend de quoi le retirer. */
  watch(node: AudioNode, listener: LevelListener): () => void;
  /** Points de mesure en place. */
  readonly size: number;
  /** Ce qui mesure : la banque du fil audio, ou deux analyseurs par point. */
  readonly engine: "worklet" | "analysers";
}

interface IPoint {
  /** Crêtes : entrée de la banque ou analyseurs. */
  tap: IPeakReader;
  /** Les analyseurs, quand le flux mesure aussi la valeur efficace. */
  full: ILevelTap | null;
  listener: LevelListener;
  frame: ILevelFrame;
  since: Float64Array;
  clipUntil: number;
}

const CLIP_HOLD_MS = 1200;
/** Fenêtre des analyseurs : 43 ms à 48 kHz, elle couvre deux images à 60 Hz. */
const FFT_SIZE = 2048;

/** Réglages de la boucle de mesure. */
export interface ILevelFeedOptions {
  /**
   * Intervalle minimal entre deux mesures, en ms (0 : chaque image). 33 sur
   * un Pi : la moitié du travail, et aucune crête perdue tant que l'intervalle
   * reste sous la fenêtre (43 ms) — la retombée suit `dt`, elle reste juste.
   */
  readonly everyMs?: number | undefined;
  /**
   * Mesurer la valeur efficace (défaut). `false` : crête seule — un vumètre
   * à LED n'affiche rien d'autre ; `frame.rms` reste alors au plancher.
   */
  readonly rms?: boolean | undefined;
  /** Banque de crêtes du fil audio : remplace les analyseurs (crête seule). */
  readonly peaks?: IPeakBank | undefined;
}

/**
 * Ouvre la boucle de mesure d'une console, avec deux analyseurs par point.
 * {@link createPeakLevelFeed} mesure tout dans le fil audio : à préférer dès
 * quelques tranches.
 */
export function createLevelFeed(
  ctx: BaseAudioContext,
  options: ILevelFeedOptions = {},
): ILevelFeed {
  return openLevelFeed(ctx, options);
}

/**
 * {@link createLevelFeed} ; `mute` fait taire la banque page cachée. Jamais
 * celle de l'appelant (`options.peaks`) : d'autres que nous peuvent la lire.
 */
function openLevelFeed(
  ctx: BaseAudioContext,
  options: ILevelFeedOptions,
  mute?: (on: boolean) => void,
): ILevelFeed {
  const everyMs = Math.max(0, options.everyMs ?? 0);
  const bank = options.peaks ?? null;
  const withRms = bank === null && (options.rms ?? true);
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
      if (p.full !== null) {
        p.full.read(levels);
        measured[0] = levels.left.rms;
        measured[1] = levels.right.rms;
        settleInto(p.frame.rms, measured, dt, METER_FLOOR_DBFS);
        measured[0] = levels.left.peak;
        measured[1] = levels.right.peak;
      } else p.tap.readPeak(measured);
      // `measured` est en simple précision, où −0,3 s'arrondit juste SOUS
      // le seuil : on compare au seuil arrondi de la même façon.
      for (let c = 0; c < measured.length; c++)
        if ((measured[c] ?? METER_FLOOR_DBFS) >= CLIP_DBFS_F32)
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
    mute?.(document.hidden);
    if (document.hidden) stop();
    else start();
  };

  return {
    get size() {
      return points.size;
    },
    engine: bank === null ? "analysers" : "worklet",
    watch(node, listener) {
      let tap: IPeakReader;
      let full: ILevelTap | null = null;
      if (bank === null) {
        full = createLevelTap(ctx, node, FFT_SIZE, buffer);
        tap = full;
      } else tap = bank.attach(node);
      const point: IPoint = {
        tap,
        full: withRms ? full : null,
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
        mute?.(document.hidden);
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

/**
 * La boucle la plus légère disponible : la banque de crêtes du fil audio (un
 * nœud pour tous les vumètres, chaque échantillon vu une fois, rien à
 * parcourir côté page), sinon deux analyseurs par point — page non sécurisée
 * (HTTP hors `localhost`) ou module refusé. Crête seule dans les deux cas.
 */
export async function createPeakLevelFeed(
  ctx: BaseAudioContext,
  options: Omit<ILevelFeedOptions, "rms" | "peaks"> = {},
): Promise<ILevelFeed> {
  const everyMs = Math.max(0, options.everyMs ?? 0);
  // Un envoi du processeur par image au moins (16 ms), ou par `everyMs`.
  const every = Math.max(
    1,
    Math.round((ctx.sampleRate * Math.max(16, everyMs)) / 1000 / 128),
  );
  try {
    const peaks = await openPeakBank(ctx, every);
    return openLevelFeed(ctx, { ...options, rms: false, peaks }, (on) => {
      peaks.mute(on);
    });
  } catch {
    return createLevelFeed(ctx, { ...options, rms: false });
  }
}
