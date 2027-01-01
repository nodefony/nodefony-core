/**
 * Le calcul de l'onde, chargé à la demande par `computeWaveform`
 * (`waveform.ts`) : le Worker, ou sur place.
 */
import type { IWaveform } from "./peaks";
import type { IWaveformOptions } from "./waveformCore";
import type { FromWaveform, ToWaveform } from "./waveform.worker";

const local = async (
  blob: Blob,
  options: IWaveformOptions,
): Promise<IWaveform[]> => {
  const [{ analyseWaveforms }, { blobByteSource }] = await Promise.all([
    import("./waveformCore"),
    import("./bytes"),
  ]);
  return analyseWaveforms(blobByteSource(blob), options);
};

/**
 * Les ondes des pistes audio de `source` (une par piste décodable, dans
 * l'ordre du fichier) ; `worker: false` : sur place. Lève l'erreur du
 * décodeur ou du lecteur ; `signal` l'arrête (le Worker est fermé).
 */
export async function computeWaveform(
  source: Blob,
  options: IWaveformOptions & { readonly worker?: boolean } = {},
): Promise<IWaveform[]> {
  const { worker: inWorker = true, signal, ...rest } = options;
  signal?.throwIfAborted();
  if (!inWorker || typeof Worker === "undefined") return local(source, options);
  let worker: Worker;
  try {
    // La forme que Vite reconnaît et livre à part (le Worker est un module).
    worker = new Worker(new URL("./waveform.worker.ts", import.meta.url), {
      type: "module",
      name: "nodefony-waveform",
    });
  } catch {
    return local(source, options);
  }
  return new Promise<IWaveform[]>((resolve, reject) => {
    let started = false;
    const end = (): void => {
      signal?.removeEventListener("abort", onAbort);
      worker.terminate();
    };
    const onAbort = (): void => {
      end();
      const why: unknown = signal?.reason;
      reject(
        why instanceof Error ? why : new DOMException("aborted", "AbortError"),
      );
    };
    signal?.addEventListener("abort", onAbort, { once: true });
    worker.addEventListener("message", (e: MessageEvent<FromWaveform>) => {
      started = true;
      end();
      const m = e.data;
      if (m.t === "done") resolve(m.waves);
      else reject(Object.assign(new Error(m.message), { name: m.name }));
    });
    // Le script refusé (CSP), ou le décodeur absent du fil d'un Worker : sur place.
    worker.addEventListener("error", (e) => {
      e.preventDefault();
      end();
      if (started) return;
      local(source, options).then(resolve, reject);
    });
    const run: ToWaveform = { t: "run", blob: source, options: rest };
    worker.postMessage(run, []);
  });
}
