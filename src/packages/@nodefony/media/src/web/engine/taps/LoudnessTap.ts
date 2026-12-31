/**
 * Intensité perçue (LUFS) — un `AudioWorkletNode` (Web Audio API §1.32) sans
 * sortie, qui avale TOUS les échantillons (filtre K, blocs de 100 ms) et rend
 * un relevé dix fois par seconde. HORS epic (§11) : extension proposée.
 */
import type { ILoudness } from "../../../model/types";
import {
  LOUDNESS_PROCESSOR,
  loudnessWorkletSource,
} from "../worklets/loudness.worklet";
import type {
  ILoudnessMessage,
  ILoudnessProcessorOptions,
} from "../worklets/loudness.worklet";
import { loadWorklet } from "../worklets/loadWorklet";
import type { ITap } from "./Tap";

/** Une mesure d'intensité (LUFS) posée sur un nœud. */
export interface ILoudnessTap extends ITap {
  /** Le dernier relevé (objet réutilisé, mis à jour en place). */
  readonly reading: ILoudness;
  /** Blocs de 100 ms mesurés depuis la remise à zéro. */
  readonly blocks: number;
  /** Appelé à chaque relevé (10 Hz). */
  onReading: ((reading: ILoudness, blocks: number) => void) | null;
  /** Repart de zéro (changement de chaîne) : l'intégrée ne mélange pas deux programmes. */
  reset(): void;
}

/** Charge le processeur dans ce contexte, une seule fois. */
export function loadLoudnessWorklet(ctx: BaseAudioContext): Promise<void> {
  return loadWorklet(
    ctx,
    LOUDNESS_PROCESSOR,
    loudnessWorkletSource,
    () => new URL("../worklets/loudness.processor.ts", import.meta.url),
  );
}

const isMessage = (data: unknown): data is ILoudnessMessage =>
  typeof data === "object" && data !== null && "m" in data && "n" in data;

/**
 * Pose une mesure LUFS sur `from`, le temps de charger son `AudioWorklet`.
 *
 * @param weights - poids de chaque canal mesuré (ITU-R BS.1770-4 ; pour une
 * disposition d'enceintes, `loudnessWeights` de `media/web/spatial`).
 * Absent : deux canaux de poids 1, un mono copié à gauche et à droite.
 * @throws si `AudioWorklet` manque ou si le module est refusé : l'appelant
 * continue sans LUFS (le vumètre et le spectre n'en dépendent pas).
 */
export async function createLoudnessTap(
  ctx: BaseAudioContext,
  from: AudioNode,
  weights?: ArrayLike<number>,
): Promise<ILoudnessTap> {
  await loadLoudnessWorklet(ctx);
  const count = weights?.length ?? 2;
  const options: AudioWorkletNodeOptions = {
    numberOfInputs: 1,
    numberOfOutputs: 0,
    // Deux canaux par défaut : un programme mono y est copié à gauche et à
    // droite, et se lit comme le même programme diffusé en double mono. Au
    // delà, chaque canal reste le sien (« discrete »).
    channelCount: count,
    channelCountMode: "explicit",
    channelInterpretation: count > 2 ? "discrete" : "speakers",
  };
  if (weights !== undefined) {
    const processorOptions: ILoudnessProcessorOptions = {
      // Copiés : l'appelant garde les siens (le port les clone de toute façon).
      weights: Float64Array.from(weights),
    };
    options.processorOptions = processorOptions;
  }
  const node = new AudioWorkletNode(ctx, LOUDNESS_PROCESSOR, options);
  const reading: ILoudness = {
    momentary: -Infinity,
    shortTerm: -Infinity,
    integrated: -Infinity,
    maxPeak: -Infinity,
    atMs: 0,
  };
  let blocks = 0;
  const tap: ILoudnessTap = {
    reading,
    get blocks() {
      return blocks;
    },
    onReading: null,
    reset() {
      // Un `MessagePort` n'a pas d'origine cible (ce n'est pas `window.postMessage`).
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- un `MessagePort` n'a pas d'origine cible
      node.port.postMessage("reset");
      blocks = 0;
      reading.momentary = -Infinity;
      reading.shortTerm = -Infinity;
      reading.integrated = -Infinity;
      reading.maxPeak = -Infinity;
    },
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
    reading.momentary = d.m;
    reading.shortTerm = d.s;
    reading.integrated = d.i;
    reading.maxPeak = d.p;
    reading.atMs = ctx.currentTime * 1000;
    blocks = d.n;
    tap.onReading?.(reading, blocks);
  }
  node.port.addEventListener("message", onMessage);
  node.port.start();
  from.connect(node);
  return tap;
}
