/**
 * Une `IByteSource` sur un `Blob` ou un `File` : une tranche (`slice`) par
 * lecture. À part, pour qu'un Worker (l'onde) la prenne sans tirer la source
 * de console.
 */
import type { IByteSource } from "../../format/core/types";

/**
 * Lit un `Blob` ou un `File` par plages : la source qu'attendent les lecteurs
 * de conteneurs. Un fichier distant : `httpByteSource`.
 */
export const blobByteSource = (
  blob: Blob,
): IByteSource & { readonly size: number } => ({
  size: blob.size,
  read: async (offset, length) =>
    new Uint8Array(await blob.slice(offset, offset + length).arrayBuffer()),
});
