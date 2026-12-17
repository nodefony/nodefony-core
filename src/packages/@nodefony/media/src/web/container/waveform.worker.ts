/**
 * Le Worker de l'onde (`computeWaveform`) : le calcul hors du fil de la
 * page. Reçoit le fichier (un `Blob` passe sans copie d'octets), rend les
 * ondes (tampons transférés).
 */
import { blobByteSource } from "./bytes";
import { analyseWaveforms } from "./waveformCore";
import type { IWaveformOptions } from "./waveformCore";

export type ToWaveform =
  | {
      readonly t: "run";
      readonly blob: Blob;
      readonly options: Omit<IWaveformOptions, "signal">;
    }
  | { readonly t: "abort" };
export type FromWaveform =
  | { readonly t: "done"; readonly waves: import("./peaks").IWaveform[] }
  | { readonly t: "error"; readonly name: string; readonly message: string };

const abort = new AbortController();
const post = (m: FromWaveform, transfer: Transferable[] = []): void => {
  self.postMessage(m, { transfer });
};
self.addEventListener("message", (e: MessageEvent<ToWaveform>) => {
  const m = e.data;
  if (m.t === "abort") {
    abort.abort();
    return;
  }
  analyseWaveforms(blobByteSource(m.blob), {
    ...m.options,
    signal: abort.signal,
  }).then(
    (waves) => {
      post(
        { t: "done", waves },
        waves.flatMap((w) => [w.low.buffer, w.mid.buffer, w.high.buffer]),
      );
    },
    (err: unknown) => {
      post({
        t: "error",
        name: err instanceof Error ? err.name : "Error",
        message: err instanceof Error ? err.message : String(err),
      });
    },
  );
});
