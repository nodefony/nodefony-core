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
import { measureInto } from "../../../model/units";
import type { ITap } from "./Tap";

export interface ILevelTap extends ITap {
  /** Mesure l'instant présent dans `out` (aucune allocation). */
  read(out: IStereoLevel): void;
}

export function createLevelTap(
  ctx: BaseAudioContext,
  from: AudioNode,
  fftSize = 2048,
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
  const buffer = new Float32Array(fftSize);
  from.connect(splitter);
  return {
    read(out) {
      const at = ctx.currentTime * 1000;
      left.getFloatTimeDomainData(buffer);
      measureInto(buffer, at, out.left);
      right.getFloatTimeDomainData(buffer);
      measureInto(buffer, at, out.right);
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
    left: { peak: -Infinity, rms: -Infinity, at: 0 },
    right: { peak: -Infinity, rms: -Infinity, at: 0 },
  };
}
