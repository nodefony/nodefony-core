/** Le processeur d'intensité en FICHIER, une entrée du build : voir `addProcessor`. */
import { loudnessKernel } from "../../../model/loudness";
import { LOUDNESS_PROCESSOR, loudnessWorkletMain } from "./loudness.worklet";
import { workletScope } from "./scope";

loudnessWorkletMain(workletScope(), loudnessKernel(), LOUDNESS_PROCESSOR);
