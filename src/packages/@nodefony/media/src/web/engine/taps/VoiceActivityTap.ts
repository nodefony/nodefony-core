/**
 * Détection de parole — un point de mesure (ADR média D7) : une dérivation,
 * la retirer ne change pas le signal. Le calcul vit dans un `AudioWorklet`
 * (`voiceActivity.worklet.ts`), qui ne parle au fil principal qu'à chaque
 * changement d'état.
 *
 * Usage : surligner l'orateur, allumer un témoin « parle ». La détection
 * locale sert l'AFFICHAGE, jamais le choix de qui entendre (ADR D9).
 */
import type { IVoiceActivityOptions } from "../../../model/voiceActivity";
import {
  VOICE_ACTIVITY_PROCESSOR,
  voiceActivityWorkletSource,
} from "../worklets/voiceActivity.worklet";
import type { IVoiceActivityMessage } from "../worklets/voiceActivity.worklet";
import { loadWorklet } from "../worklets/loadWorklet";
import type { ITap } from "./Tap";

/** Une détection de parole posée sur un nœud. */
export interface IVoiceActivityTap extends ITap {
  /** La voix parle (dernier état reçu du fil audio). */
  readonly speaking: boolean;
  /** Appelé à chaque changement d'état, avec l'instant (s, horloge du contexte). */
  onChange: ((speaking: boolean, at: number) => void) | null;
}

/** Charge le processeur dans ce contexte, une seule fois. */
export function loadVoiceActivityWorklet(ctx: BaseAudioContext): Promise<void> {
  return loadWorklet(
    ctx,
    VOICE_ACTIVITY_PROCESSOR,
    voiceActivityWorkletSource,
    () => new URL("../worklets/voiceActivity.processor.ts", import.meta.url),
  );
}

const isMessage = (data: unknown): data is IVoiceActivityMessage =>
  typeof data === "object" && data !== null && "s" in data && "atS" in data;

/**
 * Crée le processeur, sans le brancher. `outputs` : 0 pour une mesure, 1 pour
 * une commande de ducking (la présence, 0 à 1).
 */
export function createVoiceActivityNode(
  ctx: BaseAudioContext,
  options: IVoiceActivityOptions = {},
  outputs: 0 | 1 = 0,
): AudioWorkletNode {
  return new AudioWorkletNode(ctx, VOICE_ACTIVITY_PROCESSOR, {
    numberOfInputs: 1,
    numberOfOutputs: outputs,
    ...(outputs === 1 ? { outputChannelCount: [1] } : {}),
    // Mono : la voix est mélangée avant l'analyse (le noyau fait la moyenne).
    channelCount: 2,
    channelCountMode: "explicit",
    channelInterpretation: "speakers",
    processorOptions: options,
  });
}

/**
 * Pose une détection de parole sur `from`, le temps de charger son
 * `AudioWorklet`. Pour baisser une musique quand on parle, `IDuckingSpec` (la
 * console).
 *
 * @throws si `AudioWorklet` manque ou si le module est refusé : l'appelant
 * continue sans détection (rien d'autre n'en dépend).
 */
export async function createVoiceActivityTap(
  ctx: BaseAudioContext,
  from: AudioNode,
  options: IVoiceActivityOptions = {},
): Promise<IVoiceActivityTap> {
  await loadVoiceActivityWorklet(ctx);
  const node = createVoiceActivityNode(ctx, options, 0);
  let speaking = false;
  const tap: IVoiceActivityTap = {
    get speaking() {
      return speaking;
    },
    onChange: null,
    remove() {
      node.port.removeEventListener("message", onMessage);
      // Le calcul s'arrête, le nœud peut être libéré (avant de fermer le port).
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- un `MessagePort` n'a pas d'origine cible
      node.port.postMessage("stop");
      node.port.close();
      // Le point mesuré a pu quitter le graphe avant sa mesure (source
      // retirée, tous ses câbles avec), ou `remove()` être appelé deux fois :
      // `disconnect(cible)` lèverait alors (`InvalidAccessError`).
      try {
        from.disconnect(node);
      } catch {
        // Déjà débranché : rien à défaire.
      }
    },
  };
  function onMessage(e: MessageEvent<unknown>): void {
    const d = e.data;
    if (!isMessage(d)) return;
    speaking = d.s;
    tap.onChange?.(d.s, d.atS);
  }
  node.port.addEventListener("message", onMessage);
  node.port.start();
  from.connect(node);
  return tap;
}
