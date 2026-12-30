/** Le contrat du service du direct ({@link MediaLiveService}). */
import type { HlsQuery, IHlsReply, ILiveSource } from "../server/index";
import type { IMediaLiveConfig } from "./config";

/** Comment un lancement a fini. */
export interface IMediaLiveEnd {
  /**
   * - `failed` (défaut) : un échec ; relancé après une attente, puis abandonné ;
   * - `restart` : voulu par le producteur (il a appris quelque chose du flux) ;
   *   relancé aussitôt, sans compter d'échec ;
   * - `refused` : définitif (accès refusé, source absente) ; abandonné.
   */
  readonly outcome?: "failed" | "restart" | "refused";
  /** Pour le SPECTATEUR, si le direct est abandonné : ni chemin, ni adresse interne. */
  readonly reason?: string;
  /** Pour le JOURNAL seulement (dernières lignes de l'encodeur, erreur). */
  readonly detail?: unknown;
}

/** Un lancement, vu par le producteur. */
export interface IMediaLiveRun {
  readonly id: string;
  /** 1 au premier lancement, puis 2, 3… */
  readonly attempt: number;
  /**
   * Le numéro du premier segment à écrire : la numérotation continue d'un
   * lancement au suivant (RFC 8216 §6.2.2).
   */
  readonly startNumber: number;
  /** Levé quand ce lancement n'est plus voulu, même pendant `start`. */
  readonly signal: AbortSignal;
  /** Le producteur s'est arrêté de lui-même. Sans effet après le premier appel. */
  end(end?: IMediaLiveEnd): void;
}

/** Un lancement en cours. */
export interface IMediaLiveProcess {
  /** Les listes et segments qu'il écrit. */
  readonly source: ILiveSource;
  /**
   * L'arrête et efface ce qu'il a écrit ; tenue quand la source est vraiment
   * rendue. Appelée UNE fois par lancement, même s'il est sorti de lui-même.
   */
  stop(): Promise<void> | void;
}

/** Ce qui produit un direct (encodeur, réception…) : fourni par l'application. */
export interface IMediaLiveProducer {
  /** Un refus de la promesse compte comme un échec. */
  start(run: IMediaLiveRun): Promise<IMediaLiveProcess> | IMediaLiveProcess;
}

/** Une sorte de directs ; les durées absentes viennent de la configuration. */
export interface IMediaLiveGroup extends Partial<
  Omit<IMediaLiveConfig, "maxLives" | "stopMs" | "tickMs">
> {
  /** Le producteur d'un identifiant ; `null` : inconnu (404). Ne lance rien. */
  open(
    id: string,
  ): Promise<IMediaLiveProducer | null> | IMediaLiveProducer | null;
  /** Directs de CE groupe à la fois, en plus de la limite globale. */
  readonly maxLives?: number;
  /**
   * Un spectateur (`viewer`) ne regarde qu'un direct à la fois parmi les
   * groupes qui le disent : en ouvrir un ferme aussitôt celui qu'il quitte, si
   * personne d'autre n'y est. `false` par défaut (un mur d'images en ouvre plusieurs).
   */
  readonly oneLivePerViewer?: boolean;
}

/** L'état d'un direct ouvert. */
export interface IMediaLiveStatus {
  readonly group: string;
  readonly id: string;
  /** `opening` : pas encore de segment ; `live` ; `restarting` : entre deux lancements. */
  readonly state: "opening" | "live" | "restarting";
  readonly viewers: number;
  /** Échecs de suite. */
  readonly failures: number;
  /** Lancements depuis l'ouverture. */
  readonly attempts: number;
}

export interface IMediaLive {
  /** Déclare un groupe, une fois, au démarrage. */
  register(group: string, options: IMediaLiveGroup): void;
  /**
   * Répond à `{id}/{file}`. `index.m3u8` ouvre le direct s'il ne l'est pas ;
   * toute requête prouve la présence de `query.viewer`. Les droits se
   * contrôlent AVANT, dans le contrôleur.
   */
  respond(
    group: string,
    id: string,
    file: string,
    query?: HlsQuery,
    range?: string,
  ): Promise<IHlsReply>;
  /** Un spectateur est là sans rien demander (pause) ; `false` : direct fermé. */
  touch(group: string, id: string, viewer?: string): boolean;
  /** Les directs ouverts. */
  lives(): IMediaLiveStatus[];
  /** Ferme un direct, ou tout un groupe ; tenue quand les producteurs sont arrêtés. */
  stop(group: string, id?: string): Promise<void>;
  /** Ferme tout. */
  stopAll(): Promise<void>;
}

/** L'horloge du service : remplaçable, les minuteurs se rendent. */
export interface IMediaClock {
  now(): number;
  /** Une fois, dans `ms` ; rend de quoi l'annuler. */
  after(ms: number, run: () => void): () => void;
  /** Toutes les `ms` ; rend de quoi l'arrêter. */
  every(ms: number, run: () => void): () => void;
}
