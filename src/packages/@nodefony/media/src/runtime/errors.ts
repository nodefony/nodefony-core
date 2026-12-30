/** Pourquoi le socle média refuse : un code stable, à tester à la place du message. */
export type MediaRuntimeErrorCode =
  /** Page servie en http hors de localhost : le navigateur retire AudioWorklet. */
  | "insecure-context"
  /** Fichier introuvable, réseau coupé, ou refusé par `connect-src`. */
  | "unreachable"
  /** La politique de contenu interdit de compiler du WebAssembly. */
  | "wasm-blocked"
  /** Les octets reçus ne sont pas un module WebAssembly valide. */
  | "wasm-invalid"
  /** Le module ne respecte pas le contrat des noyaux audio. */
  | "kernel-incompatible"
  /** Ni le fichier du processeur audio, ni son repli, n'a pu être chargé. */
  | "processor-refused";

/** Refus du socle média, avec sa cause d'origine dans `cause`. */
export class MediaRuntimeError extends Error {
  /**
   * Cause du refus.
   *
   * @experimental
   */
  readonly code: MediaRuntimeErrorCode;

  constructor(
    reason: MediaRuntimeErrorCode,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "MediaRuntimeError";
    this.code = reason;
  }
}
