/** Le processeur de prise en FICHIER, une entrée du build : voir `loadWorklet`. */
import { CAPTURE_PROCESSOR, captureWorkletMain } from "./capture.worklet";
import type { ICaptureScope } from "./capture.worklet";

// La page n'a pas ces globales : les déclarer mentirait à toute la lib.
captureWorkletMain(globalThis as unknown as ICaptureScope, CAPTURE_PROCESSOR);
