/**
 * Erreur du module langchain.
 *
 * Deux champs qui font la différence en production :
 *  - `code` : identifiant MACHINE (stable, grep-able, consommé par Studio et
 *    l'audit) — le message, lui, peut changer sans rien casser ;
 *  - `context` : payload structuré joint au log (jamais de secret ici).
 */
export class LangchainError extends Error {
  /**
   * Identifiant MACHINE de l'erreur.
   *
   * @remarks Champ propre à cette classe : cette balise empêche la redéclaration
   *   d'hériter la dépréciation du `code` que Nodefony ajoute à toute `Error`.
   */
  public override readonly code: string;

  constructor(
    message: string,
    errorCode: string = "LANGCHAIN_ERROR",
    public readonly context?: Record<string, unknown>,
  ) {
    super(message);
    this.code = errorCode;
    this.name = "LangchainError";
  }
}

export default LangchainError;
