/** Le processeur de lecture d'un conteneur en FICHIER, une entrée du build : voir `loadWorklet`. */
import { CONTAINER_PROCESSOR, containerWorkletMain } from "./container.worklet";
import type { IContainerScope } from "./container.worklet";

// La page n'a pas ces globales : les déclarer mentirait à toute la lib.
containerWorkletMain(
  globalThis as unknown as IContainerScope,
  CONTAINER_PROCESSOR,
);
