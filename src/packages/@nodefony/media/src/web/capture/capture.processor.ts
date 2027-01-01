/** Le processeur de prise en FICHIER, une entrée du build : voir `addProcessor`. */
import { CAPTURE_PROCESSOR, captureWorkletMain } from "./capture.worklet";
import { workletScope } from "../engine/worklets/scope";

captureWorkletMain(workletScope(), CAPTURE_PROCESSOR);
