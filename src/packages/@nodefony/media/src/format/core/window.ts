import { FormatError } from "./error";
import type { ContainerFormat, IByteSource } from "./types";

const EMPTY = new Uint8Array(0);

/** Relu à chaque appel : le signal change pendant qu'une lecture attend. */
const isAborted = (signal?: AbortSignal): boolean => signal?.aborted === true;

/**
 * Fenêtre de lecture par défaut. 256 Kio : 15 à 30 % plus rapide que 64 Kio
 * pour 256 Kio de mémoire par fichier ouvert (mesuré, D15, « Lire par blocs » ;
 * tranché par l'auteur le 2026-12-11).
 */
export const WINDOW_BYTES = 262_144;

/** Une source qui rend les octets d'un tableau déjà en mémoire, sans copie. */
export const bytesSource = (
  data: Uint8Array,
): IByteSource & { readonly size: number } => ({
  size: data.length,
  read: (offset, length) =>
    Promise.resolve(data.subarray(offset, offset + length)),
});

/**
 * Lit une {@link IByteSource} par FENÊTRE : jamais un fichier entier en
 * mémoire. Une demande qui tient dans la dernière fenêtre lue est servie par
 * `subarray` (zéro copie, zéro lecture) ; sinon une seule lecture repart de
 * l'adresse demandée — jamais de recollage, donc jamais de copie. Chaque
 * fenêtre est un tableau NEUF rendu par la source : ce qui a été rendu avant
 * reste valide, et le garder retient sa fenêtre entière.
 */
export class ByteWindow {
  /** Nombre d'appels à `source.read` : le banc borne ce compteur. */
  reads = 0;
  #buffer: Uint8Array = EMPTY;
  #at = 0;
  /** Fin de la source, une fois constatée par une lecture courte. */
  #end: number;

  constructor(
    readonly source: IByteSource,
    readonly format: ContainerFormat,
    readonly windowBytes: number = WINDOW_BYTES,
  ) {
    this.#end = source.size ?? Infinity;
  }

  /** Vrai si la source se relit à une adresse quelconque (taille connue). */
  get seekable(): boolean {
    return this.source.size !== null;
  }

  /** Fin de la source, en octets, si elle est connue (annoncée ou constatée), sinon `Infinity`. */
  get endByte(): number {
    return this.#end;
  }

  /**
   * Au plus `length` octets depuis `offset` ; moins = fin de la source.
   * `ahead` : octets lus d'avance (la fenêtre) ; 0 pour un parcours qui saute
   * de structure en structure et ne relira pas la suite.
   */
  async upTo(
    offset: number,
    length: number,
    signal?: AbortSignal,
    ahead: number = this.windowBytes,
  ): Promise<Uint8Array> {
    if (isAborted(signal))
      throw new FormatError("aborted", this.format, offset);
    const from = offset - this.#at;
    if (from >= 0 && from + length <= this.#buffer.length)
      return this.#buffer.subarray(from, from + length);
    // Fin déjà constatée : ce que la fenêtre a encore, sans relire.
    const want = Math.min(Math.max(length, ahead), this.#end - offset);
    if (want <= 0) return EMPTY;
    if (from >= 0 && this.#at + this.#buffer.length >= this.#end)
      return this.#buffer.subarray(from);
    this.reads++;
    let got: Uint8Array;
    try {
      got = await this.source.read(offset, want, signal);
    } catch (error) {
      // Une source interrompue lève ce qu'elle veut : le contrat dit `aborted`.
      if (isAborted(signal))
        throw new FormatError("aborted", this.format, offset);
      throw error;
    }
    if (got.length > want) got = got.subarray(0, want);
    else if (got.length < want) this.#end = offset + got.length;
    this.#buffer = got;
    this.#at = offset;
    return got.length > length ? got.subarray(0, length) : got;
  }

  /** Exactement `length` octets depuis `offset`, ou le refus `truncated`. */
  async bytes(
    offset: number,
    length: number,
    signal?: AbortSignal,
    ahead?: number,
  ): Promise<Uint8Array> {
    const got = await this.upTo(offset, length, signal, ahead);
    if (got.length < length)
      throw new FormatError("truncated", this.format, offset + got.length);
    return got;
  }
}
