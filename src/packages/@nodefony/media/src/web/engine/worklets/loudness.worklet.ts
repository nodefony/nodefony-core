/**
 * Processeur d'intensité (LUFS) du fil audio — epic §9 `worklets/`.
 *
 * Il n'y a PAS de fichier servi à part : le module est fabriqué à partir du
 * texte de deux fonctions closes ({@link loudnessKernel} et
 * {@link loudnessWorkletMain}) et chargé par une adresse `blob:` (la CSP de
 * l'application le permet, constaté). Aucune des deux ne doit référencer un
 * symbole de module : seul leur texte voyage.
 */
import { loudnessKernel } from "../../../model/loudness";
import type { ILoudnessKernel, ILoudnessMeter } from "../../../model/loudness";
import type { IWorkletProcessor } from "./scope";

/** Le nom du processeur LUFS auprès de l'`AudioWorklet`. */
export const LOUDNESS_PROCESSOR = "nodefony-loudness";

/** Relevé envoyé au fil principal, un par bloc de 100 ms. */
export interface ILoudnessMessage {
  /** Momentary (400 ms), en LUFS. */
  readonly m: number;
  /** Short-term (3 s), en LUFS. */
  readonly s: number;
  /** Intégrée, en LUFS. */
  readonly i: number;
  /** Crête d'échantillon, en dBFS. */
  readonly p: number;
  /** Blocs de 100 ms depuis la remise à zéro. */
  readonly n: number;
}

/** Ce que le nœud passe au processeur (`processorOptions`). */
export interface ILoudnessProcessorOptions {
  /** Poids de chaque canal (BS.1770-4) ; absent : deux canaux de poids 1. */
  readonly weights?: Float64Array | undefined;
}

/** Ce que le processeur lit de l'`AudioWorkletGlobalScope` (Web Audio API §1.32.2). */
export interface IWorkletScope {
  /** En Hz. */
  readonly sampleRate: number;
  /** La classe de base du processeur. */
  readonly AudioWorkletProcessor: new () => IWorkletProcessor;
  /** Déclare le processeur sous ce nom. */
  registerProcessor(name: string, processor: new () => IWorkletProcessor): void;
}

/**
 * Le programme du fil audio pour les LUFS : son texte y voyage, elle n'appelle
 * rien d'extérieur. À employer par `createLoudnessTap`, jamais dans la page.
 */
export function loudnessWorkletMain(
  scope: IWorkletScope,
  kernel: ILoudnessKernel,
  name: string,
): void {
  class LoudnessProcessor extends scope.AudioWorkletProcessor {
    meter: ILoudnessMeter;
    sent: number;
    alive: boolean;
    constructor(options?: { processorOptions?: unknown }) {
      super();
      const o = options?.processorOptions;
      const weights =
        typeof o === "object" &&
        o !== null &&
        "weights" in o &&
        o.weights instanceof Float64Array
          ? o.weights
          : undefined;
      this.meter = kernel.createMeter(
        scope.sampleRate,
        weights?.length ?? 2,
        weights,
      );
      this.sent = 0;
      this.alive = true;
      // `onmessage` démarre le port de lui-même ; `addEventListener` exigerait `start()`.
      // oxlint-disable-next-line unicorn/prefer-add-event-listener -- `onmessage` démarre le port ; `addEventListener` demanderait `start()`
      this.port.onmessage = (e: MessageEvent<unknown>) => {
        if (e.data === "reset") {
          this.meter.reset();
          this.sent = 0;
        }
        // « stop » : `process` rend `false`, le nœud peut être libéré. Sans
        // lui, un nœud débranché calculerait jusqu'à la fin du contexte.
        if (e.data === "stop") this.alive = false;
      };
    }
    process(inputs: Float32Array[][]): boolean {
      // Entrée débranchée : aucun canal. Le temps passe quand même (silence).
      const channels = inputs[0] ?? [];
      const frames = channels[0]?.length ?? 128;
      this.meter.process(channels, frames);
      const n = this.meter.blocks;
      if (n !== this.sent) {
        this.sent = n;
        const message = {
          m: this.meter.momentary,
          s: this.meter.shortTerm,
          i: this.meter.integrated,
          p: this.meter.maxPeak,
          n,
        };
        // Un `MessagePort` n'a pas d'origine cible (ce n'est pas `window.postMessage`).
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- un `MessagePort` n'a pas d'origine cible
        this.port.postMessage(message);
      }
      return this.alive;
    }
  }
  scope.registerProcessor(name, LoudnessProcessor);
}

/** Le texte du module à charger par `audioWorklet.addModule()`. */
export function loudnessWorkletSource(): string {
  return `(${loudnessWorkletMain.toString()})(globalThis, (${loudnessKernel.toString()})(), ${JSON.stringify(LOUDNESS_PROCESSOR)});`;
}
