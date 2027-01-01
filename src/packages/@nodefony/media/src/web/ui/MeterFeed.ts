/**
 * La boucle de mesure : UNE lecture des points d'écoute par image, la
 * balistique, puis les abonnés (le panneau, le mini-barre-graphe).
 *
 * Elle ne tourne que s'il y a un abonné ET que l'onglet est visible ; sans
 * abonné, les points d'écoute sont RETIRÉS (plus rien ne mesure). Aucune
 * allocation par image : tous les tableaux sont créés à l'ouverture.
 */
import { holdInto, settleInto } from "../../model/ballistics";
import type { IBandLayout } from "../../model/bands";
import type { IStereoLevel } from "../../model/types";
import { CLIP_DBFS, METER_FLOOR_DBFS } from "../../model/units";
import { silentStereo } from "../engine/taps/LevelTap";
import type { IMeterOptions, IPlayerAudio } from "../console/PlayerAudio";
import { SPECTRUM_FLOOR_DB } from "./MeterPainter";
import type { IMeterFrame } from "./MeterPainter";

/** La finesse et la cadence des mesures d'un lecteur. */
export interface IMeterProfile extends IMeterOptions {
  /** Intervalle minimal entre deux mesures, en ms (0 : chaque image de l'écran). */
  readonly everyMs: number;
}

/** Ordinateur : tiers d'octave, FFT fine, au rythme de l'écran. */
export const FULL_PROFILE: Readonly<IMeterProfile> = Object.freeze({
  resolution: "third",
  spectrumFft: 8192,
  levelFft: 2048,
  everyMs: 0,
});

/**
 * Allégé (kiosque TV, Raspberry Pi 3B+) : 10 bandes d'octave, FFT quatre fois
 * plus courte, 12 mesures par seconde. La fenêtre du vumètre (4096
 * échantillons, 85 ms) couvre l'intervalle : aucune crête ne passe entre deux lectures.
 */
export const LITE_PROFILE: Readonly<IMeterProfile> = Object.freeze({
  resolution: "octave",
  spectrumFft: 2048,
  levelFft: 4096,
  everyMs: 80,
});

/** Mouvement réduit demandé : 5 mesures par seconde, fenêtre de 341 ms. */
export const CALM_PROFILE: Readonly<IMeterProfile> = Object.freeze({
  resolution: "octave",
  spectrumFft: 2048,
  levelFft: 16384,
  everyMs: 200,
});

const CLIP_HOLD_MS = 1200;

/** Coût de la mesure et du dessin, pour le diagnostic (lu par le panneau). */
export interface IMeterStats {
  /** Durée de la dernière image (mesure + dessin), en ms. */
  lastMs: number;
  /** Moyenne glissante, en ms. */
  meanMs: number;
  /** La plus longue image, en ms. */
  maxMs: number;
  /** Images mesurées depuis l'ouverture. */
  frames: number;
  /** Images mesurées par seconde (moyenne glissante). */
  fps: number;
}

/**
 * Reçoit chaque image de mesure, et si le son écrête. L'objet est RÉUTILISÉ :
 * le lire, ne pas le garder.
 */
export type MeterListener = (frame: IMeterFrame, clipping: boolean) => void;

/** La boucle de mesure d'un lecteur. Sans abonné, plus rien ne mesure. */
export interface IMeterFeed {
  /** La finesse et la cadence choisies à l'ouverture. */
  readonly profile: Readonly<IMeterProfile>;
  /** Bandes mesurées, ou `null` tant que rien n'est ouvert. */
  readonly layout: IBandLayout | null;
  /** Ce que coûte la mesure ; le même objet, tenu à jour. */
  readonly stats: Readonly<IMeterStats>;
  /** S'abonne aux images ; rend de quoi se désabonner. */
  subscribe(listener: MeterListener): () => void;
}

/**
 * Ouvre la boucle de mesure d'un lecteur ; elle ne tourne qu'avec un abonné et
 * l'onglet visible. Pour une console, `createLevelFeed`.
 */
export function createMeterFeed(
  audio: IPlayerAudio,
  profile: Readonly<IMeterProfile>,
): IMeterFeed {
  const listeners = new Set<MeterListener>();
  const stats: IMeterStats = {
    lastMs: 0,
    meanMs: 0,
    maxMs: 0,
    frames: 0,
    fps: 0,
  };
  const levels: IStereoLevel = silentStereo();
  const measured = new Float32Array(2);
  const frame: IMeterFrame = {
    rms: new Float32Array(2).fill(METER_FLOOR_DBFS),
    peak: new Float32Array(2).fill(METER_FLOOR_DBFS),
    peakHold: new Float32Array(2).fill(METER_FLOOR_DBFS),
    bands: new Float32Array(0),
    bandHold: new Float32Array(0),
  };
  const peakSince = new Float64Array(2);
  let raw = new Float32Array(0);
  let bandSince = new Float64Array(0);
  let handle = 0;
  let last = 0;
  let clipUntil = 0;
  let opened = false;

  const open = (): boolean => {
    if (opened) return true;
    if (!audio.active) return false;
    audio.openMeters(profile);
    const layout = audio.bands;
    if (layout === null) return false;
    raw = new Float32Array(layout.count);
    frame.bands = new Float32Array(layout.count).fill(SPECTRUM_FLOOR_DB);
    frame.bandHold = new Float32Array(layout.count).fill(SPECTRUM_FLOOR_DB);
    bandSince = new Float64Array(layout.count);
    opened = true;
    return true;
  };

  const tick = (now: number) => {
    handle = requestAnimationFrame(tick);
    if (now - last < profile.everyMs) return;
    // L'élément a pu partir (zap, démontage) : on rouvrira quand il reviendra.
    if (opened && audio.bands === null) opened = false;
    if (!open()) return;
    const started = performance.now();
    const dt = last === 0 ? 0 : Math.min(0.5, (now - last) / 1000);
    last = now;
    if (!audio.levels(levels) || !audio.spectrum(raw)) return;

    measured[0] = levels.left.rms;
    measured[1] = levels.right.rms;
    settleInto(frame.rms, measured, dt, METER_FLOOR_DBFS);
    measured[0] = levels.left.peak;
    measured[1] = levels.right.peak;
    // Le seuil se compare aux mesures elles-mêmes : `measured` est en simple
    // précision, où −0,3 s'arrondit juste SOUS le seuil.
    if (levels.left.peak >= CLIP_DBFS || levels.right.peak >= CLIP_DBFS)
      clipUntil = now + CLIP_HOLD_MS;
    settleInto(frame.peak, measured, dt, METER_FLOOR_DBFS);
    holdInto(frame.peakHold, peakSince, measured, now, dt, METER_FLOOR_DBFS);
    settleInto(frame.bands, raw, dt, SPECTRUM_FLOOR_DB);
    holdInto(frame.bandHold, bandSince, raw, now, dt, SPECTRUM_FLOOR_DB);

    const clipping = now < clipUntil;
    for (const l of listeners) l(frame, clipping);

    const cost = performance.now() - started;
    stats.lastMs = cost;
    stats.meanMs =
      stats.frames === 0 ? cost : stats.meanMs * 0.95 + cost * 0.05;
    if (cost > stats.maxMs) stats.maxMs = cost;
    stats.frames++;
    if (dt > 0)
      stats.fps = stats.fps === 0 ? 1 / dt : stats.fps * 0.9 + 0.1 / dt;
  };

  const start = () => {
    if (handle !== 0 || listeners.size === 0 || document.hidden) return;
    last = 0;
    handle = requestAnimationFrame(tick);
  };
  const stop = (removeTaps: boolean) => {
    if (handle !== 0) cancelAnimationFrame(handle);
    handle = 0;
    if (removeTaps && opened) {
      audio.closeMeters();
      opened = false;
    }
  };
  // Onglet caché : `requestAnimationFrame` s'arrête de lui-même, mais les
  // points d'écoute resteraient branchés pour personne. Posé au premier
  // abonné seulement : construire la boucle ne touche pas au document.
  // Rendu au dernier désabonnement : sans cela le document retiendrait la
  // boucle (et le lecteur qu'elle tient) pour toujours.
  let watching = false;
  const onVisibility = () => {
    if (document.hidden) stop(true);
    else start();
  };
  const watchVisibility = () => {
    if (watching) return;
    watching = true;
    document.addEventListener("visibilitychange", onVisibility);
  };

  return {
    profile,
    get layout() {
      return opened ? audio.bands : null;
    },
    stats,
    subscribe(listener) {
      listeners.add(listener);
      watchVisibility();
      start();
      return () => {
        listeners.delete(listener);
        if (listeners.size > 0) return;
        stop(true);
        if (!watching) return;
        watching = false;
        document.removeEventListener("visibilitychange", onVisibility);
      };
    },
  };
}
