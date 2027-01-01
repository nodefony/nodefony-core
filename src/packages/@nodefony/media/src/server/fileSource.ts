/**
 * Un fichier du serveur vu comme source ou cible d'octets des conteneurs
 * (D15). Hors de l'entrée isomorphe ; sans module Node pour autant : le
 * `FileHandle` de `node:fs/promises` a déjà la forme attendue, l'application
 * l'ouvre et le ferme.
 *
 * ```ts
 * import { open } from "node:fs/promises";
 * const handle = await open(path, "r");
 * const demuxer = new Mp4Demuxer(await fileByteSource(handle));
 * ```
 */
import type { IByteSink, IByteSource } from "../format/core/types";

/** Ce qui est lu du `FileHandle` de Node. */
export interface IFileHandle {
  /** La taille du fichier, en octets. */
  stat(): Promise<{ readonly size: number }>;
  /** Lit au plus `length` octets à `position`. */
  read(
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number,
  ): Promise<{ readonly bytesRead: number }>;
  /** Écrit ; `position` à `null` : à la suite. */
  write(
    buffer: Uint8Array,
    offset: number,
    length: number,
    position: number | null,
  ): Promise<{ readonly bytesWritten: number }>;
  /** Ferme le fichier. */
  close(): Promise<void>;
}

/** La source d'octets d'un fichier ouvert en lecture ; sa taille est lue une fois. */
export async function fileByteSource(
  handle: Pick<IFileHandle, "stat" | "read">,
): Promise<IByteSource & { readonly size: number }> {
  const { size } = await handle.stat();
  return {
    size,
    async read(offset, length) {
      const buffer = new Uint8Array(
        Math.max(0, Math.min(length, size - offset)),
      );
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset);
      return buffer.subarray(0, bytesRead);
    },
  };
}

/** La cible d'octets d'un fichier ouvert en écriture : à la suite, et à une adresse. */
export function fileByteSink(
  handle: Pick<IFileHandle, "write" | "close">,
): IByteSink {
  let position = 0;
  return {
    async write(chunk) {
      await handle.write(chunk, 0, chunk.length, position);
      position += chunk.length;
    },
    async writeAt(offset, chunk) {
      await handle.write(chunk, 0, chunk.length, offset);
    },
    close: () => handle.close(),
  };
}
