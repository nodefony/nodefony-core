import { addProcessor, compileWasm } from "../../../src/runtime";
import { double } from "./shared";

export { compileWasm, double };

export interface IGainOptions {
  readonly module: WebAssembly.Module;
  readonly channels: number;
  readonly gain: number;
}

export function startEcho(): Worker {
  return new Worker(new URL("./echo.worker.ts", import.meta.url), {
    type: "module",
  });
}

export function loadGain(): Promise<WebAssembly.Module> {
  return compileWasm(new URL("./native/gain.wasm", import.meta.url));
}

/** Un noyau Rust dans un AudioWorklet chargé en FICHIER. */
export async function createGain(
  context: BaseAudioContext,
  options: IGainOptions,
): Promise<AudioWorkletNode> {
  await addProcessor(context, new URL("./gain.processor.ts", import.meta.url));
  return new AudioWorkletNode(context, "fixture-gain", {
    outputChannelCount: [options.channels],
    processorOptions: options,
  });
}

/** Fichier absent : seul le repli en texte peut enregistrer le processeur. */
export async function createFallback(
  context: BaseAudioContext,
): Promise<AudioWorkletNode> {
  await addProcessor(
    context,
    "/absent.processor.js",
    () =>
      'registerProcessor("fixture-fallback", class extends AudioWorkletProcessor {' +
      'process() { this.port.postMessage("alive"); return false; } });',
  );
  return new AudioWorkletNode(context, "fixture-fallback");
}
