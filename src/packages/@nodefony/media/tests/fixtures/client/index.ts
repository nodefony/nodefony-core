import { double } from "./shared";

export { double };

export function startEcho(): Worker {
  return new Worker(new URL("./echo.worker.ts", import.meta.url), {
    type: "module",
  });
}

export async function loadAdd(): Promise<WebAssembly.Exports> {
  const url = new URL("./native/add.wasm", import.meta.url);
  const { instance } = await WebAssembly.instantiateStreaming(fetch(url));
  return instance.exports;
}

/** Même forme que la lib : le processeur est une fonction mise en texte. */
function processor(scope: {
  AudioWorkletProcessor: new () => { port: MessagePort };
  registerProcessor(name: string, ctor: unknown): void;
}): void {
  class Probe extends scope.AudioWorkletProcessor {
    process(): boolean {
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- un MessagePort n'a pas de targetOrigin
      this.port.postMessage("alive");
      return false;
    }
  }
  scope.registerProcessor("probe", Probe);
}

export async function startWorklet(
  context: BaseAudioContext,
): Promise<AudioWorkletNode> {
  const url = URL.createObjectURL(
    new Blob([`(${processor.toString()})(globalThis);`], {
      type: "text/javascript",
    }),
  );
  try {
    await context.audioWorklet.addModule(url);
  } finally {
    URL.revokeObjectURL(url);
  }
  return new AudioWorkletNode(context, "probe");
}
