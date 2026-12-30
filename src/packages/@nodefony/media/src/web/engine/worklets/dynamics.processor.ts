/** Le compresseur et le limiteur en FICHIER, une entrée du build : voir `loadWorklet`. */
import {
  COMPRESSOR_PROCESSOR,
  LIMITER_PROCESSOR,
  dynamicsKernel,
  dynamicsWorkletMain,
} from "./dynamics.worklet";
import type { IDynamicsScope } from "./dynamics.worklet";

// La page n'a pas ces globales : les déclarer mentirait à toute la lib.
dynamicsWorkletMain(
  globalThis as unknown as IDynamicsScope,
  dynamicsKernel(),
  COMPRESSOR_PROCESSOR,
  LIMITER_PROCESSOR,
);
