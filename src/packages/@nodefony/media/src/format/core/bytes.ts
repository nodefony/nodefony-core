/**
 * Lire des structures binaires sans jamais sortir de ce qui a été lu : tout
 * passe par une `DataView` taillée sur la structure (boîte, bloc, élément,
 * paquet), qui lève `RangeError` au premier octet hors d'elle. {@link bounded}
 * rend ce `RangeError` en refus codé : un lecteur n'écrit donc aucun contrôle
 * de longueur champ par champ, et ne peut pas en oublier un.
 *
 * Gros- et petit-boutiste : `DataView` les sait déjà (`getUint32(at, true)`).
 * Ne vivent ici que ce qu'elle n'a pas : 64 bits en `number`, quatre
 * caractères, entier de longueur variable d'EBML.
 */
import { FormatError } from "./error";
import type { ContainerFormat } from "./types";

/** La vue des octets `[from, to)` d'un tableau, sans copie. */
export const viewOf = (b: Uint8Array, from = 0, to = b.length): DataView =>
  new DataView(b.buffer, b.byteOffset + from, to - from);

/**
 * `[from, to)` doit tenir dans la vue : le tampon qu'elle partage est plus
 * grand qu'elle, et `DataView` ne refuserait rien.
 */
function inside(v: DataView, from: number, to: number): void {
  if (!(from >= 0 && from <= to && to <= v.byteLength))
    throw new RangeError("hors de la vue");
}

/** Les octets `[from, to)` d'une vue, sans copie. */
export function bytesOf(v: DataView, from = 0, to = v.byteLength): Uint8Array {
  inside(v, from, to);
  return new Uint8Array(v.buffer, v.byteOffset + from, to - from);
}

/** La sous-vue `[from, to)` d'une vue, sans copie : la structure contenue. */
export function within(v: DataView, from: number, to = v.byteLength): DataView {
  inside(v, from, to);
  return new DataView(v.buffer, v.byteOffset + from, to - from);
}

/** Quatre caractères d'un octet chacun (ISO BMFF, RIFF, AVI). */
export const fourcc = (v: DataView, at: number): string =>
  String.fromCharCode(
    v.getUint8(at),
    v.getUint8(at + 1),
    v.getUint8(at + 2),
    v.getUint8(at + 3),
  );

/**
 * Un entier non signé de 64 bits, en `number`. Au-delà de 2^53 il ne serait
 * plus exact : `RangeError`, comme toute lecture hors d'une vue.
 */
export function u64(v: DataView, at: number, littleEndian = false): number {
  const high = v.getUint32(littleEndian ? at + 4 : at, littleEndian);
  if (high > 0x1fffff) throw new RangeError("u64");
  return high * 2 ** 32 + v.getUint32(littleEndian ? at : at + 4, littleEndian);
}

/**
 * Un entier de longueur variable d'EBML (RFC 8794 §4) : sa valeur et sa
 * longueur en octets. `keepMarker` : garder le bit de longueur (identifiant
 * d'élément). Une taille « inconnue » (tous les bits à 1) rend `null`.
 */
export function vint(
  v: DataView,
  at: number,
  keepMarker = false,
): [value: number | null, length: number] {
  const first = v.getUint8(at);
  const length = Math.clz32(first) - 23;
  if (length > 8) throw new RangeError("vint");
  let value = keepMarker ? first : first & (0xff >> length);
  let ones = !keepMarker && value === 0xff >> length;
  for (let i = 1; i < length; i++) {
    const byte = v.getUint8(at + i);
    ones &&= byte === 0xff;
    value = value * 256 + byte;
  }
  if (ones) return [null, length];
  if (value > Number.MAX_SAFE_INTEGER) throw new RangeError("vint");
  return [value, length];
}

/**
 * Exécute une lecture de structure : un `RangeError` (hors de la vue, entier
 * inexact) devient le refus `corrupt` à l'adresse `offset`.
 */
export function bounded<T>(
  format: ContainerFormat,
  offset: number,
  read: () => T,
): T {
  try {
    return read();
  } catch (error) {
    if (error instanceof RangeError)
      throw new FormatError("corrupt", format, offset);
    throw error;
  }
}
