/** Le processeur d'intensité en FICHIER, une entrée du build : voir `loadWorklet`. */
import { loudnessKernel } from "../../../model/loudness";
import { LOUDNESS_PROCESSOR, loudnessWorkletMain } from "./loudness.worklet";
import type { IWorkletScope } from "./loudness.worklet";

// La page n'a pas ces globales : les déclarer mentirait à toute la lib.
loudnessWorkletMain(
  globalThis as unknown as IWorkletScope,
  loudnessKernel(),
  LOUDNESS_PROCESSOR,
);
