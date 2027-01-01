/**
 * Les refus de `media/generate` (ADR `0034-media-contrat.md`, D11 : un code
 * stable, le message pour l'humain).
 */

/**
 * - `size` : une image de taille nulle, non entière ou impaire (le 4:2:0
 *   demande des dimensions paires) ;
 * - `option` : un réglage hors de ses bornes, ou une combinaison que la
 *   norme ne définit pas (BLITS hors 5.1).
 */
export type GenerateReason = "size" | "option";

/** Une source générée impossible à calculer. Code stable : {@link GenerateError.reason}. */
export class GenerateError extends Error {
  /** Pourquoi ; le code seul est du contrat. */
  readonly reason: GenerateReason;
  constructor(reason: GenerateReason, message: string) {
    super(message);
    this.name = "GenerateError";
    this.reason = reason;
  }
}
