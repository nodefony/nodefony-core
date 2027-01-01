import { SourceError } from "./types";

/**
 * Attend `work`, que le navigateur ne sait pas annuler (`getUserMedia`,
 * `getDisplayMedia`, `play()`) : `signal` levé, la demande échoue tout de
 * suite (`aborted`), et ce qui arrive ensuite est rendu par `undo`.
 */
export function settleOnAbort<T>(
  work: Promise<T>,
  signal: AbortSignal,
  undo: (late: T) => void | Promise<void>,
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    let left = false;
    const leave = (): void => {
      left = true;
      reject(new SourceError("aborted", "ouverture annulée"));
    };
    if (signal.aborted) leave();
    else signal.addEventListener("abort", leave, { once: true });
    const settle = async (): Promise<void> => {
      try {
        const value = await work;
        if (left) await undo(value);
        else resolve(value);
      } catch (e) {
        // Partie : la demande a déjà sa réponse, ce refus ne change plus rien.
        reject(e instanceof Error ? e : new Error(String(e)));
      } finally {
        signal.removeEventListener("abort", leave);
      }
    };
    void settle();
  });
}
