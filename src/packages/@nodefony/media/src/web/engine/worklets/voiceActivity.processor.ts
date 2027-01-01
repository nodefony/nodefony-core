/** Le détecteur de parole en FICHIER, une entrée du build : voir `addProcessor`. */
import { voiceActivityKernel } from "../../../model/voiceActivity";
import {
  VOICE_ACTIVITY_PROCESSOR,
  voiceActivityWorkletMain,
} from "./voiceActivity.worklet";
import { workletScope } from "./scope";

voiceActivityWorkletMain(
  workletScope(),
  voiceActivityKernel(),
  VOICE_ACTIVITY_PROCESSOR,
);
