/** Le détecteur de parole en FICHIER, une entrée du build : voir `loadWorklet`. */
import { voiceActivityKernel } from "../../../model/voiceActivity";
import {
  VOICE_ACTIVITY_PROCESSOR,
  voiceActivityWorkletMain,
} from "./voiceActivity.worklet";
import type { IVoiceWorkletScope } from "./voiceActivity.worklet";

// La page n'a pas ces globales : les déclarer mentirait à toute la lib.
voiceActivityWorkletMain(
  globalThis as unknown as IVoiceWorkletScope,
  voiceActivityKernel(),
  VOICE_ACTIVITY_PROCESSOR,
);
