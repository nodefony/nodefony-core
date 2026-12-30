/**
 * `media/web/sources` — le modèle d'une source (ADR `0034-media-contrat.md`, D26).
 *
 * Trois étages : ce que la console lit de TOUTE source ({@link IConsoleSource}),
 * une source par NORME dans la lib, un fournisseur dans l'application.
 *
 * Les listes de mots publiées ici ({@link SourceFact}, {@link SourceLoss},
 * {@link SourceRefusal}, les `phase`) peuvent S'ALLONGER : qui les lit
 * garde un cas par défaut.
 */
import type { ChannelLayout, SourceKind } from "../../model/types";
import type { IContainerSource } from "../container/source";
import type { MediaTransport, SourceInput } from "../engine/AudioGraph";
import type { IImageSource } from "../mixer/sources";
import type { ScreenImage } from "../screens/types";

/** Une piste son. Son nœud est STABLE tant que sa disposition ne change pas. */
export interface ISourceTrack {
  readonly id: string;
  readonly label: string;
  /** RFC 5646 (« fr ») ; un conteneur dit de l'ISO 639-2 (« fra ») : au pilote de convertir. `null` : inconnue. */
  readonly lang: string | null;
  readonly layout: ChannelLayout;
  readonly node: AudioNode;
}
/** Au moins une piste : une source sans son a `sound: null`, jamais une liste vide. */
export type SourceTracks = readonly [ISourceTrack, ...ISourceTrack[]];

/** L'image, sous les trois formes que la console emploie : une seule décodée. */
export interface ISourceImage {
  readonly width: number;
  readonly height: number;
  readonly frameRate: number | null;
  /** Pour le master image et le PRÊT (D16). */
  readonly mixer: IImageSource;
  /** Pour un écran (D25). S'il porte une `<video>`, c'est pour l'IMAGE : son son est à la source. */
  readonly screen: ScreenImage;
  /** Pour la tête de tranche ; `null` : la vignette est l'image de `screen`. */
  readonly thumbnail: ((canvas: HTMLCanvasElement | null) => void) | null;
}

/**
 * La lecture d'un fichier : la forme même de la source de conteneur (D15).
 * Source fermée : `play` et `pause` ne font plus rien, `seek` est refusé.
 */
export type SourceTransport = Pick<
  IContainerSource,
  | "play"
  | "pause"
  | "seek"
  | "state"
  | "position"
  | "duration"
  | "end"
  | "buffered"
  | "timeAt"
  | "contextTimeAt"
>;

/**
 * Pourquoi une source ne s'ouvre pas (D11) :
 * - `denied` : la personne ou le système refuse ; `missing` : rien à ouvrir
 *   (appareil absent, adresse inconnue) ;
 * - `limit` : plus de place ; `busy` : cette source est déjà ouverte ici
 *   (`holder` la rend), ou s'ouvre ;
 * - `unsupported`, `format`, `network` ; `aborted` : annulée ;
 * - `failed` : le pilote a levé autre chose, gardé dans `cause`.
 */
export type SourceRefusal =
  | "denied"
  | "missing"
  | "limit"
  | "busy"
  | "unsupported"
  | "format"
  | "network"
  | "aborted"
  | "failed";

export class SourceError extends Error {
  override readonly name = "SourceError";
  /** Le code seul est du contrat. */
  constructor(
    readonly reason: SourceRefusal,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options);
  }
}

/**
 * Une `SourceError`, même d'une autre copie de ce module (deux entrées bâties
 * à part ont chacune leur classe : `instanceof` n'en verrait qu'une).
 */
export const isSourceError = (e: unknown): e is SourceError =>
  e instanceof Error && e.name === "SourceError" && "reason" in e;

/** Pourquoi une source OUVERTE s'est perdue. `origin` : l'autre site n'autorise pas la lecture (CORS). */
export type SourceLoss = "gone" | "network" | "format" | "origin";
export type SourceState =
  | { readonly phase: "ready" }
  | { readonly phase: "waiting" }
  | { readonly phase: "lost"; readonly loss: SourceLoss }
  | { readonly phase: "closed" };

/**
 * Ce qui a changé dans une source, à relire :
 * - `state` : sa phase ; `label` : son nom ;
 * - `sound` : ses pistes (liste, disposition ou nœud) ;
 * - `image` : son image. L'ancienne s'arrête dès que les écouteurs ont rendu
 *   la main : qui la montre prend la neuve dans l'appel même ;
 * - `transport` : la lecture d'un fichier (partie, en pause, finie, déplacée),
 *   jamais sa position qui avance ;
 * - `settings` : ses réglages ({@link ITunable}) ;
 * - `stream` : ce que la norme de son flux décrit (HLS : variantes, rendus,
 *   fin annoncée).
 */
export type SourceFact =
  "state" | "label" | "sound" | "image" | "transport" | "settings" | "stream";

/** Ce que la console lit d'une source, quel que soit son type : rien à régler. */
export interface IConsoleSource {
  readonly id: string;
  readonly type: string;
  readonly label: string;
  /** FIXE pour la vie de la source : la politique (D3) ne change pas sous la tranche. */
  readonly kind: SourceKind;
  readonly sound: SourceTracks | null;
  readonly image: ISourceImage | null;
  readonly transport: SourceTransport | null;
  readonly state: SourceState;
  readonly onChange: (run: (fact: SourceFact) => void) => () => void;
  /**
   * Rend tout ; la promesse est tenue quand la PLACE est rendue. Idempotent.
   * Passe à `closed` et prévient (`state`) AVANT de tenir sa promesse : sans
   * cela le registre la croit ouverte.
   */
  readonly close: () => Promise<void>;
}

/**
 * Des réglages à chaud. Une seule file de commandes par source : la dernière
 * demande gagne. Le fait `settings` CLÔT un réglage : ceux qu'il entraîne
 * (`sound`, `image`, `label`) le précèdent.
 */
export interface ITunable<Settings extends object> {
  readonly settings: Readonly<Settings>;
  readonly tune: (
    patch: Partial<Settings>,
  ) => Promise<"applied" | "superseded">;
}
/**
 * Une autre matière dans la MÊME source (zapper) : la tranche garde sa place.
 * Le pilote réserve la demande neuve ({@link ISourceHost.rekey}) AVANT de
 * charger, et conclut quand il sait.
 */
export interface IReloadable<Ask> {
  readonly load: (ask: Ask) => Promise<"applied" | "superseded">;
}

export interface ISourceHost {
  readonly id: string;
  /** Le nom du type, à reprendre tel quel dans `IConsoleSource.type`. */
  readonly type: string;
  readonly context: BaseAudioContext;
  /** Levé si l'OUVERTURE est annulée, jamais après : c'est alors `close()` qui rend tout. */
  readonly signal: AbortSignal;
  /** Le nœud d'un élément, par le registre du moteur (un seul par élément, refus CORS et HLS natif). */
  readonly element: (
    element: HTMLMediaElement,
    transport: MediaTransport,
  ) => AudioNode;
  /** Le nœud d'un flux ou d'une piste (micro, partage, participant), par le moteur. */
  readonly input: (input: SourceInput) => AudioNode;
  /**
   * La source ouverte change de matière (`load`) : RÉSERVE la demande neuve
   * sans lâcher l'actuelle — un chargement peut échouer, et personne ne doit
   * avoir pris l'ancienne entre-temps. Rend de quoi conclure, une fois :
   * `true`, la neuve est montrée ; `false`, échec ou zap dépassé, elle est
   * rendue. Sans effet avant l'ouverture et après la fermeture.
   *
   * @throws SourceError `busy` : une AUTRE source tient déjà cette demande
   */
  readonly rekey: (key: string | null) => (loaded: boolean) => void;
}
/** Une source proposée au choix : la montrer n'ouvre rien. */
export interface ISourceOffer<Ask> {
  readonly label: string;
  readonly detail: string;
  readonly ask: Ask;
}
/**
 * Un type de source. Le `type` d'une source reste `string` dans son
 * interface : c'est le nom sous lequel le pilote est rangé qui le précise.
 */
export interface ISourceDriver<Ask, Live extends IConsoleSource> {
  readonly label: string;
  /** L'identité d'une demande ; `null` : toujours une neuve. */
  readonly keyOf: (ask: Ask) => string | null;
  /** Places libres, à titre d'INDICATION (un serveur peut refuser quand même) ; `null` : sans limite connue. */
  readonly room: () => number | null;
  readonly offers:
    ((signal: AbortSignal) => Promise<readonly ISourceOffer<Ask>[]>) | null;
  /**
   * Prévient quand la liste d'`offers` a changé — un appareil branché, un
   * participant arrivé — et rend de quoi cesser. Rien n'est donné : la liste se
   * redemande. Absent : la liste ne change pas d'elle-même.
   */
  readonly onOffers?: ((run: () => void) => () => void) | undefined;
  /**
   * Charge le code du type, à l'ouverture du choix, jamais pendant le geste.
   * L'écran n'offre le choix qu'une fois la promesse tenue : `open` avant
   * elle devrait attendre, et perdrait le geste.
   */
  readonly prepare: () => Promise<void>;
  /**
   * Appelé DANS le geste : synchrone jusqu'à l'appel du navigateur, et la
   * place comptée par `room` est prise avant de rendre la main.
   *
   * Règle sa promesse DÈS que `host.signal` est levé. Le navigateur, lui,
   * n'annule ni `getUserMedia`, ni `getDisplayMedia`, ni `play()` :
   * {@link settleOnAbort} rend ce qui arrive trop tard. Un pilote sourd au
   * signal retient la demande, et la fermeture du registre, sans fin.
   */
  readonly open: (ask: Ask, host: ISourceHost) => Promise<Live>;
}
/** Un pilote quelconque : `never` là où la demande ENTRE, `unknown` là où elle SORT. */
export interface IAnySourceDriver {
  readonly label: string;
  readonly keyOf: (ask: never) => string | null;
  readonly room: () => number | null;
  readonly offers:
    ((signal: AbortSignal) => Promise<readonly ISourceOffer<unknown>[]>) | null;
  readonly onOffers?: ((run: () => void) => () => void) | undefined;
  readonly prepare: () => Promise<void>;
  readonly open: (ask: never, host: ISourceHost) => Promise<IConsoleSource>;
}
export type SourceDrivers = Readonly<Record<string, IAnySourceDriver>>;
/** Ce que le registre reçoit de la console, une fois. */
export type SourcesHost = Pick<ISourceHost, "context" | "element" | "input">;

type AskOf<D> = D extends {
  readonly open: (ask: infer A, host: ISourceHost) => Promise<IConsoleSource>;
}
  ? A
  : never;
type LiveOf<D> = D extends {
  readonly open: (
    ask: never,
    host: ISourceHost,
  ) => Promise<infer L extends IConsoleSource>;
}
  ? L
  : never;

/** Ce qu'on fait d'UN type de source. */
export interface ISourceShelf<Ask, Live extends IConsoleSource> {
  readonly label: string;
  readonly room: () => number | null;
  readonly offers:
    ((signal: AbortSignal) => Promise<readonly ISourceOffer<Ask>[]>) | null;
  /**
   * Prévient quand la liste d'`offers` a changé — un appareil branché, un
   * participant arrivé — et rend de quoi cesser. Rien n'est donné : la liste se
   * redemande. Un type dont la liste ne bouge pas ne prévient jamais.
   */
  readonly onOffers: (run: () => void) => () => void;
  readonly prepare: () => Promise<void>;
  /** La source déjà ouverte pour cette demande : `open` la refuserait (`busy`). */
  readonly holder: (ask: Ask) => Live | null;
  readonly open: (ask: Ask, signal?: AbortSignal) => Promise<Live>;
}
export interface ISources<D extends SourceDrivers> {
  /** Une étagère par type : `sources.types.tv.open(…)`. */
  readonly types: {
    readonly [K in keyof D]: ISourceShelf<
      AskOf<D[K]>,
      LiveOf<D[K]> & { readonly type: K }
    >;
  };
  /** Les sources ouvertes ; `type` dit laquelle, et le compilateur suit. */
  readonly list: readonly {
    [K in keyof D]: LiveOf<D[K]> & { readonly type: K };
  }[keyof D][];
  /** Les ouvertures en cours : à montrer, et à annuler. */
  readonly opening: readonly {
    /** L'identifiant qu'aura la source. */
    readonly id: string;
    readonly type: keyof D & string;
    readonly cancel: () => void;
  }[];
  /**
   * Dit que `who` (une tranche, un écran) se sert de cette source ; rend de
   * quoi la lâcher. Le registre COMPTE, il ne ferme rien : l'application
   * ferme la source que plus personne ne tient.
   */
  readonly hold: (source: IConsoleSource, who: string) => () => void;
  /** Qui se sert de cette source, dans l'ordre d'arrivée. */
  readonly holders: (source: IConsoleSource) => readonly string[];
  /** Prévenu quand une source s'ouvre, arrive, échoue, se ferme, est prise ou lâchée. */
  readonly onChange: (run: () => void) => () => void;
  readonly close: () => Promise<void>;
}
/** L'entrée d'une tranche : une source, et laquelle de ses pistes (la première par défaut). */
export interface IChannelInput {
  readonly source: IConsoleSource;
  readonly track?: string;
}
/** Une tranche VIDE dit ce qu'elle attend : ses réglages existent avant sa source. */
export interface IEmptyChannelSpec {
  readonly expects: {
    readonly kind: SourceKind;
    readonly layout: ChannelLayout;
  };
  readonly label?: string;
}
