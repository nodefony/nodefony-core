/**
 * Le cycle de vie commun à toutes les sources (ADR `0034-media-contrat.md`, D26) :
 * une phase, des écouteurs, une fermeture annoncée et rendue une seule fois.
 * Chaque pilote le COMPOSE au lieu de l'écrire.
 */
import type { IConsoleSource, SourceFact, SourceState } from "./types";

/**
 * Prévient chaque écouteur. La faute de l'un n'arrête ni les autres ni ce
 * qui prévient : elle sort à part, comme une erreur non rattrapée.
 */
export const tellAll = <A extends readonly unknown[]>(
  runs: Iterable<(...args: A) => void>,
  ...args: A
): void => {
  for (const run of runs)
    try {
      run(...args);
    } catch (e) {
      queueMicrotask(() => {
        throw e;
      });
    }
};

/**
 * Le cycle de vie d'une source, à étaler dans l'objet qu'un pilote rend :
 * `state`, `onChange` et `close` y sont faits.
 */
export interface ISourceLife extends Pick<
  IConsoleSource,
  "state" | "onChange" | "close"
> {
  /** Un fait a changé : à relire. Muet une fois fermée. */
  readonly tell: (fact: SourceFact) => void;
  /** Change de phase, et le dit. Sans effet une fois fermée. */
  readonly become: (
    state: Exclude<SourceState, { readonly phase: "closed" }>,
  ) => void;
}

/**
 * `undo` rend tout ce que la source tient : appelé une fois, dans l'appel
 * même de `close`, après l'annonce ; sa promesse est celle de `close`.
 */
export function sourceLife(undo: () => void | Promise<void>): ISourceLife {
  const runs = new Set<(fact: SourceFact) => void>();
  let state: SourceState = { phase: "ready" };
  let leaving: Promise<void> | null = null;
  const tell = (fact: SourceFact): void => {
    if (leaving === null) tellAll(runs, fact);
  };
  const leave = async (): Promise<void> => {
    state = { phase: "closed" };
    tellAll(runs, "state");
    runs.clear();
    await undo();
  };
  return {
    get state() {
      return state;
    },
    onChange(run) {
      runs.add(run);
      return () => {
        runs.delete(run);
      };
    },
    tell,
    become(next) {
      if (leaving !== null) return;
      state = next;
      tell("state");
    },
    close() {
      if (leaving !== null) return leaving;
      // Posée AVANT l'annonce : un écouteur qui referme reçoit la même promesse.
      let settle: (work: Promise<void>) => void = () => undefined;
      leaving = new Promise<void>((resolve) => {
        settle = resolve;
      });
      settle(leave());
      return leaving;
    },
  };
}
