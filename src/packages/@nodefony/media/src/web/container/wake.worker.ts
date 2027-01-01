/**
 * Le réveil de la page cachée (`wake.ts`). Reçoit `[numéro, délai]` — un délai
 * négatif annule —, rend le numéro à l'échéance. Un seul minuteur par numéro.
 */
const timers = new Map<number, ReturnType<typeof setTimeout>>();

self.addEventListener(
  "message",
  (e: MessageEvent<readonly [number, number]>) => {
    const [id, ms] = e.data;
    clearTimeout(timers.get(id));
    timers.delete(id);
    if (ms < 0) return;
    timers.set(
      id,
      setTimeout(() => {
        timers.delete(id);
        self.postMessage(id, { transfer: [] });
      }, ms),
    );
  },
);
