/**
 * Vumètre stéréo — epic §9 `taps/LevelTap.ts`. Deux `AnalyserNode` (Web Audio
 * API §1.8) lus dans le domaine temporel : crête d'échantillon et valeur
 * efficace de la dernière fenêtre, par canal.
 *
 * La fenêtre (`fftSize` échantillons) doit couvrir l'intervalle entre deux
 * lectures, sinon des crêtes passent entre les mailles : 2048 (43 ms à
 * 48 kHz) pour une lecture à 60 Hz, 8192 (171 ms) pour le mode allégé.
 */
import type { IStereoLevel } from "../../../model/types";
import { gainToDb, measureInto, peakOf } from "../../../model/units";
import { isHalted } from "./Tap";
import type { ITap } from "./Tap";

/** Un vumètre stéréo posé sur un nœud. À lire à chaque image d'écran. */
export interface ILevelTap extends ITap {
  /** Mesure l'instant présent dans `out` (aucune allocation). */
  read(out: IStereoLevel): void;
  /** Crêtes seules, G puis D, en dBFS, dans `out` (longueur 2). */
  readPeak(out: Float32Array): void;
}

/**
 * Pose un vumètre stéréo sur `from`. Pour une console entière,
 * `createMeterFeed` mesure tout d'un seul processeur.
 *
 * @param buffer - tampon de lecture ; plusieurs points peuvent PARTAGER le
 * même (les lectures se suivent) : un seul tampon reste dans le cache L1,
 * trente de 8 Ko non (32 Ko de L1 sur le Pi). Longueur : `fftSize`.
 */
export function createLevelTap(
  ctx: BaseAudioContext,
  from: AudioNode,
  fftSize = 2048,
  buffer = new Float32Array(fftSize),
): ILevelTap {
  const splitter = ctx.createChannelSplitter(2);
  const make = (channel: number) => {
    const a = ctx.createAnalyser();
    a.fftSize = fftSize;
    a.smoothingTimeConstant = 0;
    splitter.connect(a, channel);
    return a;
  };
  const left = make(0);
  const right = make(1);
  from.connect(splitter);
  /** La fenêtre d'un canal ; contexte arrêté, le silence et non la dernière. */
  const load = (analyser: AnalyserNode): void => {
    if (isHalted(ctx)) buffer.fill(0);
    else analyser.getFloatTimeDomainData(buffer);
  };
  return {
    read(out) {
      const at = ctx.currentTime * 1000;
      load(left);
      measureInto(buffer, at, out.left);
      load(right);
      measureInto(buffer, at, out.right);
    },
    readPeak(out) {
      load(left);
      out[0] = gainToDb(peakOf(buffer));
      load(right);
      out[1] = gainToDb(peakOf(buffer));
    },
    remove() {
      // Le point mesuré a pu quitter le graphe avant son vumètre (source
      // retirée, tous ses câbles avec) : `disconnect(cible)` lèverait alors.
      try {
        from.disconnect(splitter);
      } catch {
        // Déjà débranché : rien à défaire.
      }
      splitter.disconnect();
    },
  };
}

/** Un `IStereoLevel` au silence, à remplir par `read()`. */
export function silentStereo(): IStereoLevel {
  return {
    left: { peak: -Infinity, rms: -Infinity, atMs: 0 },
    right: { peak: -Infinity, rms: -Infinity, atMs: 0 },
  };
}
