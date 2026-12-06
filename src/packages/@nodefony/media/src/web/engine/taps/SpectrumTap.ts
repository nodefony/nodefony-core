/**
 * Barre-graphe spectral — un `AnalyserNode` (FFT native, fenêtre de Blackman,
 * Web Audio API §1.8.6) sur la somme mono, puis les raies rangées par bandes
 * d'octave ou de tiers d'octave (`model/bands.ts`).
 *
 * `smoothingTimeConstant = 0` : le lissage de l'analyseur est écarté, la
 * retombée et le maintien de crête sont ceux de `model/ballistics.ts`,
 * identiques partout et vérifiables.
 */
import { bandLayout, binsToBands, mapBins } from "../../../model/bands";
import type { BandResolution, IBandLayout } from "../../../model/bands";
import type { ITap } from "./Tap";

export interface ISpectrumTap extends ITap {
  readonly layout: IBandLayout;
  /** Niveau de chaque bande, en dBFS efficaces, dans `out` (longueur `layout.count`). */
  read(out: Float32Array): void;
}

export interface ISpectrumOptions {
  resolution: BandResolution;
  /** Puissance de 2. 8192 : raies de 5,9 Hz à 48 kHz ; 2048 : 23 Hz, quatre fois moins de calcul. */
  fftSize: number;
}

export function createSpectrumTap(
  ctx: BaseAudioContext,
  from: AudioNode,
  options: ISpectrumOptions,
): ISpectrumTap {
  const analyser = ctx.createAnalyser();
  analyser.fftSize = options.fftSize;
  analyser.smoothingTimeConstant = 0;
  // Somme mono normalisée : 0,5 × (G + D) (Web Audio API §4.2).
  analyser.channelCount = 1;
  analyser.channelCountMode = "explicit";
  analyser.channelInterpretation = "speakers";
  // Bornes de `getByteFrequencyData` seulement ; sans effet sur les flottants.
  const layout = bandLayout(options.resolution);
  const map = mapBins(layout, ctx.sampleRate, options.fftSize);
  const bins = new Float32Array(analyser.frequencyBinCount);
  from.connect(analyser);
  return {
    layout,
    read(out) {
      analyser.getFloatFrequencyData(bins);
      binsToBands(bins, map, out);
    },
    remove() {
      // Le point mesuré a pu quitter le graphe avant son spectre (source
      // retirée, tous ses câbles avec), ou `remove()` être appelé deux fois :
      // `disconnect(cible)` lèverait alors (`InvalidAccessError`).
      try {
        from.disconnect(analyser);
      } catch {
        // Déjà débranché : rien à défaire.
      }
    },
  };
}
