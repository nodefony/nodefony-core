/**
 * Le processeur de PRISE du son : il recopie ce qui entre, par paquets de
 * `frames` trames, avec l'indice de la première dans l'horloge du contexte
 * (`currentFrame` de l'`AudioWorkletGlobalScope`, Web Audio API §1.32.3.1).
 * Aucune autre horloge : c'est celle sur laquelle l'image et les phrases sont
 * ramenées.
 *
 * Comme les autres processeurs de la lib : le module est le TEXTE de
 * {@link captureWorkletMain}, chargé par une adresse `blob:`. La fonction ne
 * référence aucun symbole de module.
 *
 * Messages : le processeur poste `{ frame, data }` (`data` : les canaux bout
 * à bout, `Float32Array` transféré) ; il reçoit `"end"`, poste le paquet
 * entamé puis `"end"`, et s'arrête.
 */
import type { IWorkletProcessor } from "../engine/worklets/scope";

/** Le nom du processeur de prise de son auprès de l'`AudioWorklet`. */
export const CAPTURE_PROCESSOR = "nodefony-capture";

/** Ce que le processeur lit de l'`AudioWorkletGlobalScope`. */
export interface ICaptureScope {
  /** La trame du contexte où commence le bloc. */
  readonly currentFrame: number;
  /** La classe de base du navigateur. */
  readonly AudioWorkletProcessor: new () => IWorkletProcessor;
  /** Range un processeur sous un nom. */
  registerProcessor(
    name: string,
    processor: new (options: {
      processorOptions?: unknown;
    }) => IWorkletProcessor,
  ): void;
}

/**
 * Le corps du processeur de prise. Sa source est chargée en texte : il ne lit
 * rien hors de lui.
 */
export function captureWorkletMain(scope: ICaptureScope, name: string): void {
  const read = (o: unknown, key: string, fallback: number): number => {
    if (typeof o !== "object" || o === null) return fallback;
    const v: unknown = Reflect.get(o, key);
    return typeof v === "number" ? v : fallback;
  };
  class CaptureProcessor extends scope.AudioWorkletProcessor {
    channels: number;
    frames: number;
    buffer: Float32Array;
    fill: number;
    first: number;
    alive: boolean;
    /** Le canal des paquets vers le Worker d'encodage ; `null` : le port du nœud. */
    data: MessagePort | null;
    started: boolean;
    constructor(options: { processorOptions?: unknown }) {
      super();
      this.channels = read(options.processorOptions, "channels", 2);
      this.frames = read(options.processorOptions, "frames", 2048);
      this.buffer = new Float32Array(this.channels * this.frames);
      this.fill = 0;
      this.first = 0;
      this.alive = true;
      this.data = null;
      this.started = false;
      const onMessage = (e: MessageEvent<unknown>): void => {
        // Un canal vers le Worker d'encodage : les paquets y vont tout droit,
        // sans passer par le fil principal ; l'arrêt en vient aussi.
        if (e.data instanceof MessagePort) {
          this.data = e.data;
          // oxlint-disable-next-line unicorn/prefer-add-event-listener -- `onmessage` démarre le port ; `addEventListener` demanderait `start()`
          this.data.onmessage = onMessage;
          return;
        }
        if (e.data !== "end" || !this.alive) return;
        this.send();
        this.alive = false;
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- un `MessagePort` n'a pas d'origine cible
        (this.data ?? this.port).postMessage("end");
      };
      // oxlint-disable-next-line unicorn/prefer-add-event-listener -- `onmessage` démarre le port ; `addEventListener` demanderait `start()`
      this.port.onmessage = onMessage;
    }
    send(): void {
      const n = this.fill;
      if (n === 0) return;
      const out = new Float32Array(this.channels * n);
      for (let c = 0; c < this.channels; c++)
        out.set(
          this.buffer.subarray(c * this.frames, c * this.frames + n),
          c * n,
        );
      this.fill = 0;
      const to = this.data ?? this.port;
      to.postMessage({ frame: this.first, data: out }, [out.buffer]);
      // Les paquets partis au Worker : le fil principal apprend seulement
      // que le rendu passe par le fil du worklet (voir `start`).
      if (this.data !== null && !this.started) {
        this.started = true;
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- un `MessagePort` n'a pas d'origine cible
        this.port.postMessage("started");
      }
    }
    process(inputs: Float32Array[][]): boolean {
      if (!this.alive) return false;
      const input = inputs[0] ?? [];
      const length = input[0]?.length ?? 128;
      let i = 0;
      while (i < length) {
        if (this.fill === 0) this.first = scope.currentFrame + i;
        const k = Math.min(length - i, this.frames - this.fill);
        for (let c = 0; c < this.channels; c++) {
          const at = c * this.frames + this.fill;
          // Canal absent (entrée sans câble) : du silence.
          const data = input.at(c);
          if (data === undefined) this.buffer.fill(0, at, at + k);
          else this.buffer.set(data.subarray(i, i + k), at);
        }
        this.fill += k;
        i += k;
        if (this.fill === this.frames) this.send();
      }
      return true;
    }
  }
  scope.registerProcessor(name, CaptureProcessor);
}

/** Le texte du module à charger par `audioWorklet.addModule()`. */
export function captureWorkletSource(): string {
  return `(${captureWorkletMain.toString()})(globalThis, ${JSON.stringify(CAPTURE_PROCESSOR)});`;
}
