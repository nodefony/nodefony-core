/** Le compresseur et le limiteur en FICHIER, une entrée du build : voir `addProcessor`. */
import {
  COMPRESSOR_PROCESSOR,
  LIMITER_PROCESSOR,
  dynamicsKernel,
  dynamicsWorkletMain,
} from "./dynamics.worklet";
import { workletScope } from "./scope";

dynamicsWorkletMain(
  workletScope(),
  dynamicsKernel(),
  COMPRESSOR_PROCESSOR,
  LIMITER_PROCESSOR,
);
