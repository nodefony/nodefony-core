/**
 * Le témoin de ce qui sort, canal par canal (ADR D25, retour multicanal) :
 * un `AnalyserNode` (Web Audio §1.8) par canal, derrière un séparateur. Le
 * vumètre stéréo (`LevelTap`) ne lit que les deux premiers canaux : un canal
 * muet ou mal câblé d'un 5.1 ne s'y verrait pas.
 *
 * Chargé À LA DEMANDE par `IConsoleOutput.openMeter` : une console stéréo n'en
 * paie rien. Les poids de la sonie d'une disposition viennent avec lui.
 */
import { gainToDb } from "../../../model/units";
import { isHalted } from "./Tap";
import type { ITap } from "./Tap";

export { loudnessWeights } from "../../../model/spatial";

/** Le niveau de chaque canal d'une sortie, multicanale comprise. */
export interface IChannelLevels extends ITap {
  /** Canaux mesurés, dans l'ordre de la sortie. */
  readonly count: number;
  /**
   * Crête et valeur efficace de la dernière fenêtre, par canal, en dBFS
   * (`-Infinity` : rien n'y sort), dans `peak` et `rms`. Aucune allocation.
   */
  read(peak: Float32Array, rms: Float32Array): void;
}

/**
 * Pose une mesure canal par canal sur `from`. En stéréo, {@link createLevelTap}
 * suffit.
 * @param count - canaux à mesurer (1 à 32)
 *
 * @param buffer - tampon de lecture à partager (cf `createLevelTap`), de
 * longueur `fftSize`
 */
export function createChannelLevels(
  ctx: BaseAudioContext,
  from: AudioNode,
  count: number,
  fftSize = 2048,
  buffer = new Float32Array(fftSize),
): IChannelLevels {
  const split = ctx.createChannelSplitter(count);
  const taps: AnalyserNode[] = [];
  for (let c = 0; c < count; c++) {
    const a = ctx.createAnalyser();
    a.fftSize = fftSize;
    split.connect(a, c);
    taps.push(a);
  }
  from.connect(split);
  return {
    count,
    read(peak, rms) {
      for (let c = 0; c < count; c++) {
        // Contexte arrêté : le silence, pas la dernière fenêtre.
        if (isHalted(ctx)) buffer.fill(0);
        else taps[c]?.getFloatTimeDomainData(buffer);
        let top = 0;
        let sum = 0;
        for (let i = 0; i < fftSize; i++) {
          const v = buffer[i] ?? 0;
          const a = v < 0 ? -v : v;
          if (a > top) top = a;
          sum += v * v;
        }
        peak[c] = gainToDb(top);
        rms[c] = gainToDb(Math.sqrt(sum / fftSize));
      }
    },
    remove() {
      // Le point mesuré a pu quitter le graphe avant sa mesure.
      try {
        from.disconnect(split);
      } catch {
        // Déjà débranché : rien à défaire.
      }
      split.disconnect();
    },
  };
}
