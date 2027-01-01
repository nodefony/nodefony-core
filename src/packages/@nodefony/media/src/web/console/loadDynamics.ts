/**
 * Le compresseur et le limiteur prêts (`dynamics.ts`), chargés à la demande :
 * `const { LIMITER } = await loadDynamics()`, puis `inserts(id).add("lim", LIMITER)`.
 */
export const loadDynamics = (): Promise<typeof import("./dynamics")> =>
  import("./dynamics");
