/** Le processeur de crêtes en FICHIER, une entrée du build : voir `loadWorklet`. */
import { LEVELS_PROCESSOR, levelsWorkletMain } from "./levels.worklet";
import type { ILevelsScope } from "./levels.worklet";

// La page n'a pas ces globales : les déclarer mentirait à toute la lib.
levelsWorkletMain(globalThis as unknown as ILevelsScope, LEVELS_PROCESSOR);
