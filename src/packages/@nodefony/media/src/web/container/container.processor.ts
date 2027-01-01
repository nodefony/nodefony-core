/** Le processeur de lecture d'un conteneur en FICHIER, une entrée du build : voir `addProcessor`. */
import { CONTAINER_PROCESSOR, containerWorkletMain } from "./container.worklet";
import { workletScope } from "../engine/worklets/scope";

containerWorkletMain(workletScope(), CONTAINER_PROCESSOR);
