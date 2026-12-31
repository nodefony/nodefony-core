/**
 * Un flux HLS (RFC 8216) comme source (ADR `0034-media-contrat.md`, D26). Ici ses
 * types, avec les mots de la norme et rien d'un fournisseur, et son pilote ;
 * le code (`hlsLive.ts`, le lecteur, hls.js) se charge à la demande.
 *
 * Un fournisseur (une chaîne d'un boîtier TV) COMPOSE `openHls` : il recharge
 * par la poignée et pose ses champs sur la source (`extendSource`).
 */
import type { IHlsAudioRendition, IHlsVariant } from "../../model/hlsPlaylist";
import type { SourceKind } from "../../model/types";
import type { IPlayerOptions } from "../player/createPlayer";
import { lazyDriver } from "./lazyDriver";
import type {
  IConsoleSource,
  ISourceDriver,
  ISourceHost,
  ISourceImage,
  ITunable,
  SourceTracks,
} from "./types";

export type { IHlsAudioRendition, IHlsVariant };

/** Une liste HLS et son nom. */
export interface IHlsAddress {
  /** L'adresse d'une liste principale, ou d'une liste média seule. */
  readonly url: string;
  /** Le nom affiché. */
  readonly label: string;
}
/** Ce qu'on demande pour ouvrir un flux HLS. */
export interface IHlsAsk extends IHlsAddress {
  /** Fixe pour la vie de la source ; `music` par défaut. */
  readonly kind?: SourceKind | undefined;
}
/** La qualité et le rendu son choisis. */
export interface IHlsSettings {
  /** Une de `variants`, elle-même (un rang ne survit pas à un rechargement), ou le choix du lecteur. */
  readonly variant: IHlsVariant | "auto";
  /**
   * Le rendu son ; `null` : celui du flux. Choisi, il est gardé au
   * rechargement si l'autre flux l'a ; sinon il redevient `null`.
   */
  readonly audio: Pick<IHlsAudioRendition, "groupId" | "name"> | null;
}
/** Une source HLS : ce que dit la norme, et rien d'un fournisseur. */
export interface IHlsSource<Settings extends IHlsSettings = IHlsSettings>
  extends IConsoleSource, ITunable<Settings> {
  /** Une seule piste, stéréo : le rendu choisi. */
  readonly sound: SourceTracks;
  /** L'image du flux. */
  readonly image: ISourceImage;
  /** La lecture suit le direct : pas de transport calé. */
  readonly transport: null;
  /** `EXT-X-PLAYLIST-TYPE` (§4.3.3.5) ; `null` : absent. */
  readonly playlistType: "EVENT" | "VOD" | null;
  /** `EXT-X-ENDLIST` (§4.3.3.4) : plus rien ne s'ajoutera ; faux pendant un direct. */
  readonly endList: boolean;
  /**
   * Celles que le lecteur sait lire, par débit croissant (la norme n'impose
   * pas d'ordre). Vide si l'adresse est celle d'une liste média seule.
   */
  readonly variants: readonly IHlsVariant[];
  /** Les rendus son de la liste principale (`EXT-X-MEDIA`, §4.3.4.1). */
  readonly audioRenditions: readonly IHlsAudioRendition[];
}

/** Ce que l'application règle du lecteur, pour toutes les sources de ce type. */
export interface IHlsOptions {
  /**
   * D'où vient le son : l'élément, ou ses octets décodés par la lib
   * (`openLiveAudio`). `auto` : `decode` sous WebKit, où le son d'une
   * `<video>` MSE n'entre pas dans Web Audio (WebKit 266922), `element` ailleurs.
   */
  readonly sound?: "auto" | "element" | "decode" | undefined;
  /**
   * D'où vient l'image : l'élément (par défaut), ou ses octets décodés par la
   * lib (`openLiveVideo`) — elle tient alors sa cadence page cachée. Sans
   * WebCodecs, ou si le décodage échoue : l'élément.
   */
  readonly image?: "element" | "decode" | undefined;
  /** Le serveur répare le segment d'arrivée (`IPlayerSource.entry`). */
  readonly entry?: boolean | undefined;
  /** Passés tels quels à `createPlayer`. */
  readonly player?:
    | Pick<
        IPlayerOptions,
        | "hlsConfig"
        | "firstFrameMs"
        | "stallMs"
        | "retries"
        | "paff"
        | "loadHls"
      >
    | undefined;
}
/** La source, et de quoi lui donner une autre liste : au fournisseur, pas à l'écran. */
export interface IHlsHandle {
  /** Ce que la console reçoit. */
  readonly source: IHlsSource;
  /**
   * Une autre liste dans la même source : même élément, même nœud, un court
   * silence. `key` : la demande neuve (`ISourceHost.rekey`). `shown` est
   * appelé quand elle passe à l'antenne, avant l'annonce. Refusée, l'ancienne
   * est rechargée avec ses réglages (une VOD, du début) et la promesse est
   * rejetée (`SourceError`).
   */
  readonly load: (
    to: IHlsAddress,
    key: string | null,
    shown?: () => void,
  ) => Promise<"applied" | "superseded">;
}

/** Ce que rend {@link hlsParts}. */
export interface IHlsParts {
  /** Ouvre un flux ; tout est déjà chargé : à appeler dans le geste de l'utilisateur. */
  readonly openHls: (ask: IHlsAsk, host: ISourceHost) => Promise<IHlsHandle>;
  /**
   * Pose les champs d'un fournisseur SUR la source, accesseurs compris, et la
   * rend. Un champ qui en enveloppe un autre (`close`, `tune`) prend
   * l'original AVANT.
   */
  readonly extendSource: <Source extends object, Extra extends object>(
    source: Source,
    extra: Extra,
  ) => Source & Extra;
}

/** De quoi composer un fournisseur : `openHls`, prêt à s'ouvrir dans un geste, et `extendSource`. */
export const hlsParts = async (options?: IHlsOptions): Promise<IHlsParts> => {
  const { extendSource, hlsOpener } = await import("./hlsLive");
  return { extendSource, openHls: await hlsOpener(options) };
};

/** Réglages de {@link hlsDriver}. */
export interface IHlsDriverOptions extends IHlsOptions {
  /** Le nom du type, à l'écran. */
  readonly label?: string | undefined;
  /** Les flux que l'application propose ; `null` : aucun. */
  readonly offers?: ISourceDriver<IHlsAsk, IHlsSource>["offers"] | undefined;
  /** Prévient quand cette liste change (`ISourceDriver.onOffers`). */
  readonly onOffers?: ((run: () => void) => () => void) | undefined;
}
/**
 * Le pilote des flux HLS, à donner à `createSources`. Un fournisseur qui
 * recharge ou ajoute ses champs prend plutôt `hlsParts`.
 */
export const hlsDriver = ({
  label = "Flux HLS",
  offers = null,
  onOffers,
  ...options
}: IHlsDriverOptions = {}): ISourceDriver<IHlsAsk, IHlsSource> =>
  lazyDriver({
    label,
    keyOf: (ask) => ask.url,
    offers,
    onOffers,
    load: async () => {
      const { openHls } = await hlsParts(options);
      return async (ask, host) => (await openHls(ask, host)).source;
    },
  });
