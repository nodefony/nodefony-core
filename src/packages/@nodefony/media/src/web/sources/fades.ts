/**
 * Le fondu commun aux sources qui changent de matière derrière un nœud stable
 * (radio, micro) : la rampe de l'ADR D5, partie juste après l'avance du rendu.
 */

/** Constante de temps du fondu (s) ; à 8 τ, −70 dB : on peut couper. */
const TAU_S = 0.01;
/** Le rendu a pris de l'avance sur `currentTime` (s) : un fondu ne part jamais dans son passé. */
const LEAD_S = 0.02;
/** Au bout de ce temps, ce qui se tait est muet : on peut le débrancher (ms). */
export const FADED_MS = 110;

export const fadeTo = (
  ctx: BaseAudioContext,
  { gain }: GainNode,
  to: 0 | 1,
): void => {
  gain.setTargetAtTime(to, ctx.currentTime + LEAD_S, TAU_S);
};

/** Attend `ms`, ou l'annulation. */
export const pause = (ms: number, signal?: AbortSignal): Promise<void> =>
  new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal?.addEventListener("abort", done);
    if (signal?.aborted === true) done();
  });
