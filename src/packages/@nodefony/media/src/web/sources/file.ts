/**
 * Un fichier comme source (ADR `0034-media-contrat.md`, D26) : la source de
 * conteneur (D15) vue par la console. Ici ses types et son pilote ; le code
 * (`fileLive.ts`, et le lecteur de fichiers) se charge à la demande.
 *
 * Une piste de la source par piste son du fichier, toutes sur la même
 * horloge ; l'image du fichier est la sienne, à l'image près.
 */
import type { IByteSource } from "../../format/core/types";
import type { SourceKind } from "../../model/types";
import type { IContainerSource } from "../container/source";
import { lazyDriver } from "./lazyDriver";
import type {
  IConsoleSource,
  ISourceDriver,
  SourceTracks,
  SourceTransport,
} from "./types";

export interface IFileAsk {
  /** Un fichier de la personne (`File`), ou des octets lus par plages (un serveur). */
  readonly media: Blob | IByteSource;
  /** Absent : le nom du fichier, sans son extension. */
  readonly label?: string;
  /** `music` par défaut. */
  readonly kind?: SourceKind;
}
/** Ce que le conteneur dit du fichier : codecs, pistes écartées, ordre des canaux, image lisible et son décodeur. */
export type FileContent = Pick<
  IContainerSource,
  "info" | "tracks" | "skipped" | "video"
>;
export interface IFileSource extends IConsoleSource {
  readonly sound: SourceTracks;
  readonly transport: SourceTransport;
  /** `content.tracks[i]` est la piste `sound[i]`. */
  readonly content: FileContent;
}

/** Le même fichier s'ouvre autant de fois qu'on veut : chacun sa lecture. */
export const fileDriver = (
  label = "Fichier",
): ISourceDriver<IFileAsk, IFileSource> =>
  lazyDriver({
    label,
    load: async () => (await import("./fileLive")).openFile,
  });
