/** Le contrat du service des enregistrements ({@link MediaRecordingsService}). */
import type {
  HlsQuery,
  IHlsAssistantOptions,
  IHlsReply,
} from "@nodefony/media/server";

/** La lecture d'enregistrements par bibliothèques nommées. */
export interface IMediaRecordings {
  /**
   * Déclare une bibliothèque, une fois, au démarrage. `segmentMs`,
   * `firstSegmentMs`, `keep` et `prefetch` absents viennent de la
   * configuration. Une source illisible va au journal, et à `onError` s'il est donné.
   */
  register(library: string, options: IHlsAssistantOptions): void;
  /**
   * Le manifeste (`index.m3u8`) ou un segment, plage (`Range`) comprise ; 404 si
   * la bibliothèque est inconnue. Les droits se contrôlent AVANT, dans le contrôleur.
   */
  respond(
    library: string,
    id: string,
    file: string,
    query?: HlsQuery,
    range?: string,
  ): Promise<IHlsReply>;
  /** Fichier effacé ou modifié ; sans `id`, toute la bibliothèque. */
  forget(library: string, id?: string): void;
}
