/**
 * Un réveil à l'heure, page cachée comprise. Un navigateur peut retarder les
 * minuteurs d'une page cachée (HTML §8.7, « run steps after a timeout » : une
 * attente de plus, au choix du navigateur) — Chrome les ramène à un par
 * seconde, pas ceux d'un Worker (mesuré, `tests/tvImage.mjs` ; la norme ne le
 * promet pas) : une image par seconde se perdait. Page visible : `setTimeout`,
 * et pas de Worker ; il s'ouvre au premier réveil posé page cachée, et se
 * ferme quand elle revient. Le minuteur de la page reste armé à côté : un
 * Worker refusé ou lent ne fait rien perdre.
 *
 * Un `IWake` se repose sans rien allouer : il l'est à chaque image.
 */
export interface IWake {
  /** Réveille dans `ms` ; remplace le réveil précédent. */
  set(ms: number): void;
  off(): void;
}

/** Les réveils posés, par numéro : leur échéance (`performance`, ms) et leur appel. */
const waiting = new Map<number, { due: number; readonly ring: () => void }>();
let last = 0;
let worker: Worker | null = null;
let refused = false;
let listening = false;

const hidden = (): boolean =>
  typeof document !== "undefined" && document.visibilityState === "hidden";

const shut = (): void => {
  worker?.terminate();
  worker = null;
};
const ask = (id: number, ms: number): void => {
  worker?.postMessage([id, ms], { transfer: [] });
};
const open = (): void => {
  if (worker !== null || refused || typeof Worker === "undefined") return;
  try {
    // La forme que Vite reconnaît et livre à part (le Worker est un module).
    worker = new Worker(new URL("./wake.worker.ts", import.meta.url), {
      type: "module",
      name: "nodefony-wake",
    });
  } catch {
    refused = true;
    return;
  }
  worker.addEventListener("message", (e: MessageEvent<number>) => {
    waiting.get(e.data)?.ring();
  });
  worker.addEventListener("error", () => {
    refused = true;
    shut();
  });
};

const turn = (): void => {
  if (!hidden()) {
    shut();
    return;
  }
  if (waiting.size === 0) return;
  open();
  const now = performance.now();
  for (const [id, w] of waiting) ask(id, Math.max(0, w.due - now));
};

export const createWake = (run: () => void): IWake => {
  if (!listening && typeof document !== "undefined") {
    listening = true;
    document.addEventListener("visibilitychange", turn);
  }
  const id = ++last;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const off = (): void => {
    clearTimeout(timer);
    if (waiting.delete(id)) ask(id, -1);
  };
  const mine = {
    due: 0,
    ring: (): void => {
      off();
      run();
    },
  };
  return {
    set(ms) {
      clearTimeout(timer);
      timer = setTimeout(mine.ring, ms);
      mine.due = performance.now() + ms;
      waiting.set(id, mine);
      if (!hidden()) return;
      open();
      ask(id, ms);
    },
    off,
  };
};
