import { createAudioKernel } from "../../../src/runtime";
import type { IAudioKernel } from "../../../src/runtime";
import type { IGainOptions } from "./index";

/** Ce que l'AudioWorklet fournit, et que la bibliothèque DOM ne décrit pas. */
declare class AudioWorkletProcessor {
  readonly port: MessagePort;
}
declare function registerProcessor(
  name: string,
  processor: new (options: {
    processorOptions: IGainOptions;
  }) => AudioWorkletProcessor,
): void;

const BLOCK = 128;

class GainProcessor extends AudioWorkletProcessor {
  readonly #kernel: IAudioKernel;

  constructor(options: { processorOptions: IGainOptions }) {
    super();
    const { module, channels, gain } = options.processorOptions;
    this.#kernel = createAudioKernel(module, { channels, maxFrames: BLOCK });
    this.#kernel.setParameter(0, gain);
  }

  process(
    [input = []]: Float32Array[][],
    [output = []]: Float32Array[][],
  ): boolean {
    input.forEach((samples, channel) => {
      this.#kernel.inputs[channel]?.set(samples);
    });
    this.#kernel.process(BLOCK);
    output.forEach((samples, channel) => {
      const from = this.#kernel.outputs[channel];
      if (from !== undefined) samples.set(from);
    });
    return true;
  }
}

registerProcessor("fixture-gain", GainProcessor);
