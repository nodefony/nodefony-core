/**
 * L'HORLOGE TÉMOIN du processus du test : elle dit quelle part du temps la
 * machine a REFUSÉE à ce processus sur une fenêtre.
 *
 * Elle bat toutes les {@link PERIOD_MS} ms ; un battement en retard de plus de
 * {@link SLACK_MS} ms ajoute son retard à un cumul. La part refusée est
 * `retard cumulé / durée` : ≈ 0 sur une machine libre. Au-delà de
 * {@link STARVED_SHARE}, la machine est dite SATURÉE.
 *
 * Une seule définition, deux lecteurs : le témoin de charge des bancs
 * (`machineWitness.ts`) et le lancement de Chrome (`headlessChrome.ts`), qui
 * ne relance un Chrome muet que sur une machine saturée. Ce fichier n'importe
 * pas vitest : les scripts hors test (`*.mts`) lancent Chrome eux aussi.
 *
 * Ce fichier n'est pas un test (`*.test.ts`) : vitest ne le ramasse pas.
 */

/** La période des horloges témoins. */
export const PERIOD_MS = 10;
/**
 * Ce qu'un battement peut avoir de retard sans que rien ne lui soit refusé :
 * les minuteries de Chrome et de Node battent à la milliseconde près, et se
 * recalent d'un battement sur l'autre.
 */
export const SLACK_MS = 10;
/** Au-delà de cette part de temps refusée, la machine est dite saturée. */
export const STARVED_SHARE = 0.1;

/** La part du temps refusée (0 à 1) : `lateMs` de retard cumulé sur `ms`. */
export const refusedShare = (lateMs: number, ms: number): number =>
  ms > 0 ? Math.min(1, lateMs / ms) : 0;

/** Ce que la machine a refusé au processus du test sur une fenêtre. */
export interface INodeLoad {
  /** La part du temps refusée (0 à 1). */
  readonly share: number;
  /** La durée de la fenêtre (ms). */
  readonly ms: number;
  /** La part refusée dépasse {@link STARVED_SHARE}. */
  readonly starved: boolean;
  /** « machine libre (temps refusé au test : 1 % sur 80 000 ms) ». */
  readonly text: string;
}

export interface INodeClock {
  /** Le retard cumulé (ms) et l'instant présent (ms, `performance`). */
  read(): { readonly late: number; readonly now: number };
  /** Ce qui a été refusé depuis la pose de l'horloge. */
  load(): INodeLoad;
  stop(): void;
}

/** Dit une fenêtre : sa part refusée, son verdict et son texte. */
export function nodeLoad(lateMs: number, ms: number): INodeLoad {
  const share = refusedShare(lateMs, ms);
  const starved = share > STARVED_SHARE;
  return {
    share,
    ms,
    starved,
    text: `machine ${starved ? "SATURÉE" : "libre"} (temps refusé au test : ${(share * 100).toFixed(0)} % sur ${ms.toFixed(0)} ms)`,
  };
}

/** Pose l'horloge témoin du processus ; `stop()` la rend (son minuteur ne retient pas le processus). */
export function nodeClock(): INodeClock {
  const t0 = performance.now();
  let late = 0;
  let last = t0;
  const timer = setInterval(() => {
    const now = performance.now();
    const d = now - last - PERIOD_MS;
    if (d > SLACK_MS) late += d;
    last = now;
  }, PERIOD_MS);
  timer.unref();
  return {
    read: () => ({ late, now: performance.now() }),
    load: () => nodeLoad(late, performance.now() - t0),
    stop: () => {
      clearInterval(timer);
    },
  };
}
