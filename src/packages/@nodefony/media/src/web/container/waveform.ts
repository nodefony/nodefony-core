/**
 * L'onde des pistes d'un fichier, pour les têtes de tranche (ADR
 * `0034-media-contrat.md` D16, tranche fichier) : calculée UNE fois, hors du
 * fil de la page (un Worker, sinon sur place), en ne prenant qu'une part
 * d'un cœur ; dessinée une fois par l'application, le curseur de lecture
 * étant une `transform` (le compositeur, pas un redessin). Le calcul est
 * chargé à la demande : une page qui ne demande pas d'onde ne le paie pas.
 *
 *   const [wave] = await computeWaveform(file, { columns: 400 });
 *   // wave.low, wave.mid, wave.high : 400 crêtes 0 … 255
 */
import type { IWaveform } from "./peaks";
import type { IWaveformOptions } from "./waveformCore";

export type { IWaveform } from "./peaks";
export type { IWaveformOptions } from "./waveformCore";

/**
 * Les ondes des pistes audio de `source` (une par piste décodable, dans
 * l'ordre du fichier), graves sous 250 Hz, aigus au-dessus de 2,5 kHz ;
 * `worker: false` : sur place. Lève l'erreur du décodeur ou du lecteur ;
 * `signal` l'arrête (le Worker est fermé).
 */
export async function computeWaveform(
  source: Blob,
  options: IWaveformOptions & { readonly worker?: boolean } = {},
): Promise<IWaveform[]> {
  const run = await import("./waveformRun");
  return run.computeWaveform(source, options);
}
