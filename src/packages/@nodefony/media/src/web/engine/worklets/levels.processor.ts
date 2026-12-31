/** Le processeur de crêtes en FICHIER, une entrée du build : voir `loadWorklet`. */
import { LEVELS_PROCESSOR, levelsWorkletMain } from "./levels.worklet";
import { workletScope } from "./scope";

levelsWorkletMain(workletScope(), LEVELS_PROCESSOR);
