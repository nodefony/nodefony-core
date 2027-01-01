/**
 * Les boîtes d'ISO BMFF (ISO/IEC 14496-12 §4.2) : dans une vue déjà lue, et
 * une à une dans la source.
 */
import { bounded, fourcc, u64, viewOf } from "../core/bytes";
import { FormatError } from "../core/error";
import type { ByteWindow } from "../core/window";

/** Une boîte ISO BMFF (ISO/IEC 14496-12 §4.2) : adresses relatives à sa vue. */
export interface IBox {
  readonly type: string;
  readonly start: number;
  readonly body: number;
  readonly end: number;
}

/**
 * Les boîtes contenues dans `[from, to)`. Une taille plus petite que son
 * en-tête ou qui déborde son parent est `corrupt` : la première ferait
 * tourner le parcours sur place. Moins de 8 octets en fin de conteneur ne
 * sont pas une boîte : du remplissage (QuickTime termine `udta` par 4 octets
 * nuls), ignoré. `base` : adresse de la vue dans la source, pour l'`offset`
 * des refus.
 *
 * @yields chaque boîte, dans l'ordre
 */
export function* boxes(
  v: DataView,
  from: number,
  to: number,
  base: number,
): Generator<IBox, void, void> {
  let at = from;
  while (at + 8 <= to) {
    let size = v.getUint32(at);
    let header = 8;
    // `largesize` coupé par la fin du parent : la taille reste 1, refusée.
    if (size === 1 && at + 16 <= to) {
      size = u64(v, at + 8);
      header = 16;
    } else if (size === 0) size = to - at;
    if (size < header || at + size > to)
      throw new FormatError("corrupt", "mp4", base + at);
    yield {
      type: fourcc(v, at + 4),
      start: at,
      body: at + header,
      end: at + size,
    };
    at += size;
  }
}

/** L'en-tête d'une boîte lue dans la source : `size` vaut 0 pour « jusqu'à la fin ». */
export interface IBoxHeader {
  readonly type: string;
  readonly size: number;
  readonly header: number;
}

/**
 * L'en-tête de la boîte à `offset` dans la source ; `null` à la fin exacte de
 * la source. `truncated` si la source finit dans l'en-tête, `corrupt` si la
 * taille est plus petite que l'en-tête.
 */
export async function boxAt(
  source: ByteWindow,
  offset: number,
  signal?: AbortSignal,
  ahead?: number,
): Promise<IBoxHeader | null> {
  const head = await source.upTo(offset, 16, signal, ahead);
  if (head.length === 0) return null;
  if (head.length < 8)
    throw new FormatError("truncated", "mp4", offset + head.length);
  const v = viewOf(head);
  let size = v.getUint32(0);
  let header = 8;
  if (size === 1) {
    if (head.length < 16)
      throw new FormatError("truncated", "mp4", offset + head.length);
    size = bounded("mp4", offset, () => u64(v, 8));
    header = 16;
  }
  if (size !== 0 && size < header)
    throw new FormatError("corrupt", "mp4", offset);
  return { type: fourcc(v, 4), size, header };
}
