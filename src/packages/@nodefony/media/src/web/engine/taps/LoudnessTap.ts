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
import type { ILoudnessMessage } from "../worklets/loudness.worklet";
import type { ITap } from "./Tap";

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

const modules = new WeakMap<BaseAudioContext, Promise<void>>();

/** Charge le processeur dans ce contexte, une seule fois. */
export function loadLoudnessWorklet(ctx: BaseAudioContext): Promise<void> {
  let ready = modules.get(ctx);
  if (ready === undefined) {
    const url = URL.createObjectURL(
      new Blob([loudnessWorkletSource()], { type: "text/javascript" }),
    );
    ready = ctx.audioWorklet.addModule(url).finally(() => {
      URL.revokeObjectURL(url);
    });
    modules.set(ctx, ready);
    // Un échec (CSP, navigateur ancien) ne doit pas rester en cache.
    ready.catch(() => modules.delete(ctx));
  }
  return ready;
}

const isMessage = (data: unknown): data is ILoudnessMessage =>
  typeof data === "object" && data !== null && "m" in data && "n" in data;

/**
 * @throws si `AudioWorklet` manque ou si le module est refusé : l'appelant
 *   continue sans LUFS (le vumètre et le spectre n'en dépendent pas).
 */
export async function createLoudnessTap(
  ctx: BaseAudioContext,
  from: AudioNode,
): Promise<ILoudnessTap> {
  await loadLoudnessWorklet(ctx);
  const node = new AudioWorkletNode(ctx, LOUDNESS_PROCESSOR, {
    numberOfInputs: 1,
    numberOfOutputs: 0,
    // Toujours deux canaux : un programme mono y est copié à gauche et à
    // droite, et se lit comme le même programme diffusé en double mono.
    channelCount: 2,
    channelCountMode: "explicit",
    channelInterpretation: "speakers",
  });
  const reading: ILoudness = {
    momentary: -Infinity,
    shortTerm: -Infinity,
    integrated: -Infinity,
    maxPeak: -Infinity,
    at: 0,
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
      // oxlint-disable-next-line unicorn/require-post-message-target-origin
      node.port.postMessage("reset");
      blocks = 0;
      reading.momentary = -Infinity;
      reading.shortTerm = -Infinity;
      reading.integrated = -Infinity;
      reading.maxPeak = -Infinity;
    },
    remove() {
      node.port.removeEventListener("message", onMessage);
      from.disconnect(node);
    },
  };
  function onMessage(e: MessageEvent<unknown>): void {
    const d = e.data;
    if (!isMessage(d)) return;
    reading.momentary = d.m;
    reading.shortTerm = d.s;
    reading.integrated = d.i;
    reading.maxPeak = d.p;
    reading.at = ctx.currentTime * 1000;
    blocks = d.n;
    tap.onReading?.(reading, blocks);
  }
  node.port.addEventListener("message", onMessage);
  node.port.start();
  from.connect(node);
  return tap;
}
