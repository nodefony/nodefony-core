/**
 * Les cibles d'une prise (`IByteSink` du socle, ADR `0034-media-contrat.md`, D15) :
 * un fichier choisi par la personne (File System Access), ou la mémoire,
 * bornée, rendue en `Blob` à télécharger. `showSaveFilePicker` reste à
 * l'application : la lib reçoit la poignée, jamais ne la demande.
 */
import { FormatError } from "../../format/core/error";
import type { IByteSink } from "../../format/core/types";

/**
 * Une poignée de fichier : ce que la lib en lit (`FileSystemFileHandle`,
 * WHATWG File System §2.3.2).
 */
export interface IWritableFileHandle {
  /** Ouvre le flux d'écriture ; le fichier n'est remplacé qu'à sa fermeture. */
  createWritable(): Promise<FileSystemWritableFileStream>;
}

/**
 * Un fichier du poste en cible. `createWritable()` (WHATWG File System,
 * §2.3.2 : `keepExistingData` faux par défaut, le fichier repart vide) ;
 * `writeAt` = `seek` puis `write` (§2.5.2, §2.5.1), puis retour à la fin.
 *
 * Attention (§2.5.1) : « No changes are written to the actual file on disk
 * until the stream has been closed » — une page fermée en pleine prise ne
 * laisse pas les fragments déjà écrits sur le disque.
 */
export async function fileSystemSink(
  handle: IWritableFileHandle,
): Promise<IByteSink> {
  const stream = await handle.createWritable();
  let end = 0;
  return {
    async write(chunk) {
      // Copie : `write` veut un `ArrayBuffer` à lui (pas un `SharedArrayBuffer`).
      await stream.write(chunk.slice());
      end += chunk.length;
    },
    async writeAt(offset, chunk) {
      await stream.seek(offset);
      // Copie : `write` veut un `ArrayBuffer` à lui (pas un `SharedArrayBuffer`).
      await stream.write(chunk.slice());
      await stream.seek(end);
    },
    close: () => stream.close(),
  };
}

/** La mémoire en cible : ce qu'elle tient, et le fichier à télécharger. */
export interface IMemorySink extends IByteSink {
  /** Octets reçus. */
  readonly size: number;
  /** Le fichier : `video/mp4` par défaut. */
  blob(type?: string): Blob;
}

/**
 * La mémoire en cible, BORNÉE : au-delà de `maxBytes` (256 Mio par défaut),
 * l'écriture est refusée (`FormatError` `limit`) — une prise oubliée ne fait
 * pas tomber l'onglet.
 */
export function memorySink(
  options: { readonly maxBytes?: number } = {},
): IMemorySink {
  const max = options.maxBytes ?? 256 * 1024 * 1024;
  const chunks: Uint8Array<ArrayBuffer>[] = [];
  let size = 0;
  return {
    get size() {
      return size;
    },
    write(chunk) {
      if (size + chunk.length > max)
        return Promise.reject(new FormatError("limit", "mp4", size));
      chunks.push(chunk.slice());
      size += chunk.length;
      return Promise.resolve();
    },
    writeAt(offset, chunk) {
      // Recopie dans les morceaux déjà reçus : jamais au-delà de la fin.
      if (offset + chunk.length > size)
        return Promise.reject(new FormatError("limit", "mp4", offset));
      let at = 0;
      for (const c of chunks) {
        const from = Math.max(offset, at);
        const to = Math.min(offset + chunk.length, at + c.length);
        if (from < to)
          c.set(chunk.subarray(from - offset, to - offset), from - at);
        at += c.length;
      }
      return Promise.resolve();
    },
    close: () => Promise.resolve(),
    blob: (type = "video/mp4") => new Blob(chunks, { type }),
  };
}
