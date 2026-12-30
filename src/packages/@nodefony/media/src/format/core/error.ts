import type { ContainerFormat, FormatReason, IFormatLimits } from "./types";

/**
 * Le refus d'un lecteur ou d'un écrivain de conteneur (D11, D15). Seul `reason`
 * fait partie du contrat ; `format` et `offset` (l'adresse, dans la source ou
 * la cible, où le refus a été constaté) servent au diagnostic. Le message
 * n'est pas du contrat : une application traduit à partir du code.
 */
export class FormatError extends Error {
  override readonly name = "FormatError";
  constructor(
    readonly reason: FormatReason,
    readonly format: ContainerFormat,
    readonly offset: number,
  ) {
    super(`${format} : ${reason} @${offset}`);
  }
}

/** Les bornes par défaut de D15. */
export const DEFAULT_LIMITS: IFormatLimits = {
  maxHeaderBytes: 64 * 1024 * 1024,
  maxSampleBytes: 64 * 1024 * 1024,
  maxTagBytes: 1024 * 1024,
  maxDepth: 32,
  maxEntries: 2 ** 24,
};
