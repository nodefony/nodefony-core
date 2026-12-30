/**
 * Un flux de son par adresse, comme source (ADR `0034-media-contrat.md`, D26) :
 * une radio, n'importe quelle réponse HTTP sans fin (RFC 9110) que le
 * navigateur sait lire. Ici ses types et son pilote ; le code
 * (`httpLive.ts`) se charge à la demande.
 */
import type { SourceKind } from "../../model/types";
import { lazyDriver } from "./lazyDriver";
import type {
  IConsoleSource,
  IReloadable,
  ISourceDriver,
  SourceTracks,
} from "./types";

export interface IHttpStreamAddress {
  /** L'autre site doit autoriser la lecture (CORS) : sinon Web Audio n'en recevrait que du silence. */
  readonly url: string;
  readonly label: string;
}
export interface IHttpStreamAsk extends IHttpStreamAddress {
  /** Fixe pour la vie de la source ; `broadcast` par défaut : un programme déjà mixé. */
  readonly kind?: SourceKind;
}
/**
 * Un flux en direct. Perdu, il se reprend tout seul (`lost`, puis `ready`).
 * `load` change d'adresse : la neuve se prépare à côté, puis fondu ; si elle ne
 * répond pas, l'ancienne n'a pas bougé et la promesse est rejetée
 * (`SourceError`). À appeler dans un geste ; la même adresse reconnecte, si le
 * navigateur refuse la reprise automatique hors d'un geste.
 */
export interface IHttpStreamSource
  extends IConsoleSource, IReloadable<IHttpStreamAddress> {
  readonly url: string;
  readonly sound: SourceTracks;
  readonly image: null;
  readonly transport: null;
}

export interface IHttpStreamOptions {
  /**
   * D'où vient le son : un `<audio>`, qui lit tout ce que le navigateur lit,
   * ou les octets décodés par la lib (AAC en ADTS et MP3 seulement). `auto` :
   * `decode` sous WebKit, où un `<audio>` sans fin ne donne que du silence à
   * Web Audio, `element` ailleurs.
   */
  readonly sound?: "auto" | "element" | "decode";
}
export interface IHttpStreamDriverOptions extends IHttpStreamOptions {
  /** Le nom du type, à l'écran. */
  readonly label?: string;
  /** Les adresses que l'application propose (ses stations). */
  readonly offers?: ISourceDriver<IHttpStreamAsk, IHttpStreamSource>["offers"];
  /** Prévient quand cette liste change (`ISourceDriver.onOffers`). */
  readonly onOffers?: ((run: () => void) => () => void) | undefined;
}
export const httpStreamDriver = ({
  label = "Radio",
  offers = null,
  onOffers,
  ...options
}: IHttpStreamDriverOptions = {}): ISourceDriver<
  IHttpStreamAsk,
  IHttpStreamSource
> =>
  lazyDriver({
    label,
    keyOf: (ask) => ask.url,
    offers,
    onOffers,
    load: async () => (await import("./httpLive")).httpStreamOpener(options),
  });
