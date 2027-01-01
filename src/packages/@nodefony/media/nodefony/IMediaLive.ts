/** Le contrat du service du direct ({@link MediaLiveService}). */
import type { HlsQuery, IHlsReply, ILiveSource } from "@nodefony/media/server";
import type { IMediaLiveConfig } from "./config";

/** Comment un lancement a fini. */
export interface IMediaLiveEnd {
  /**
   * - `failed` (défaut) : un échec ; relancé après une attente, puis abandonné ;
   * - `restart` : voulu par le producteur (il a appris quelque chose du flux) ;
   *   relancé aussitôt, sans compter d'échec ;
   * - `refused` : définitif (accès refusé, source absente) ; abandonné.
   */
  readonly outcome?: "failed" | "restart" | "refused" | undefined;
  /** Pour le SPECTATEUR, si le direct est abandonné : ni chemin, ni adresse interne. */
  readonly reason?: string | undefined;
  /** Pour le JOURNAL seulement (dernières lignes de l'encodeur, erreur). */
  readonly detail?: unknown;
  /**
   * `failed` : attente avant la relance, à la place de `restartDelayMs`. `0`
   * quand le producteur sait qu'il n'y a rien à attendre de la source.
   */
  readonly delayMs?: number | undefined;
}

/** Un lancement, vu par le producteur. */
export interface IMediaLiveRun {
  /** Le direct à produire. */
  readonly id: string;
  /** 1 au premier lancement, puis 2, 3… */
  readonly attempt: number;
  /**
   * Le numéro du premier segment à écrire : la numérotation continue d'un
   * lancement au suivant (RFC 8216 §6.2.2).
   */
  readonly startNumber: number;
  /** Échecs de suite, à l'instant de la lecture. */
  readonly failures: number;
  /** Levé quand ce lancement n'est plus voulu, même pendant `start`. */
  readonly signal: AbortSignal;
  /**
   * Une étape de l'ouverture est franchie (« flux analysé ») : dite à ceux qui
   * attendent ({@link IMediaLiveProgress}), et `openingMs` repart de là.
   */
  step(name: string): void;
  /** Le producteur s'est arrêté de lui-même. Sans effet après le premier appel. */
  end(end?: IMediaLiveEnd): void;
}

/** Un lancement en cours. */
export interface IMediaLiveProcess {
  /** Les listes et segments qu'il écrit. */
  readonly source: ILiveSource;
  /**
   * L'arrête ; tenue quand la source est vraiment rendue : le direct suivant
   * attend jusque-là. Efface aussi ce qu'il a écrit, sans {@link clear}.
   * Appelée UNE fois par lancement, même s'il est sorti de lui-même.
   *
   * @returns s'il le sait, le numéro qui suit son dernier segment : un
   *   encodeur en écrit souvent un de plus en s'arrêtant
   */
  stop(): Promise<number | void> | number | void;
  /**
   * Efface ce qu'il a écrit. Donnée, ses segments restent servis entre deux
   * lancements (RFC 8216 §6.2.2 : un segment annoncé reste disponible) ; elle
   * est appelée juste avant le suivant, ou après la fermeture, sans retenir
   * les autres directs.
   */
  clear?(): Promise<void> | void;
  /**
   * La surveillance du producteur, à chaque tour (`tickMs`), un appel à la
   * fois. Donnée, elle REMPLACE le jugement du silence par les listes : à lui
   * de finir par `run.end` quand il se sait bloqué.
   */
  watch?(): Promise<void> | void;
}

/** Ce qui produit un direct (encodeur, réception…) : fourni par l'application. */
export interface IMediaLiveProducer {
  /** Un refus de la promesse compte comme un échec. */
  start(run: IMediaLiveRun): Promise<IMediaLiveProcess> | IMediaLiveProcess;
  /**
   * Un second format, nourri par la MÊME réception : lancé à son premier
   * lecteur, une fois `start` rendu, arrêté au dernier. Ses échecs, son
   * silence et sa numérotation sont à lui ; il est relancé avec le direct.
   *
   * @returns `"main"` : la sortie principale l'écrit déjà ; `null` : format
   *   inconnu (404)
   */
  format?(
    name: string,
    run: IMediaLiveRun,
  ):
    | Promise<IMediaLiveProcess | "main" | null>
    | IMediaLiveProcess
    | "main"
    | null;
  /**
   * Ce qui arrive à ce direct. Donnée, le service n'en écrit plus la vie au
   * journal : l'application la dit avec ses mots. Appelée tout de suite ;
   * `opened` précède le premier lancement.
   */
  onEvent?(event: MediaLiveEvent): void;
}

/**
 * Pourquoi un direct, ou un de ses formats, est fermé : quitté pour un autre,
 * place rendue, plus personne, arrêt demandé, abandon, format écrit par la
 * sortie principale, format inconnu.
 */
export type MediaLiveClosing =
  "left" | "evicted" | "idle" | "stopped" | "failed" | "included" | "unknown";

/** Un événement ; `format` : il concerne ce second format, pas le direct. */
export type MediaLiveEvent = { readonly format?: string } & (
  | { readonly type: "opened" }
  /** Refusé : `max` directs sont regardés (`group` ; `null` : tout le service). */
  | {
      readonly type: "full";
      readonly group: string | null;
      /** Un nombre de directs. */
      readonly max: number;
    }
  /** Le premier segment est là, `ms` millisecondes après le lancement. */
  | { readonly type: "ready"; readonly ms: number }
  /** Un lancement a fini ; `failures` : échecs de suite, celui-ci compris. */
  | {
      readonly type: "ended";
      readonly outcome: "failed" | "restart" | "refused";
      readonly failures: number;
      readonly detail: string;
    }
  | { readonly type: "unreadable"; readonly error: unknown }
  | {
      readonly type: "closed";
      readonly cause: MediaLiveClosing;
      readonly reason: string;
    }
);

/** Une sorte de directs ; les durées absentes viennent de la configuration. */
export interface IMediaLiveGroup extends Partial<
  Omit<IMediaLiveConfig, "maxLives" | "stopMs" | "tickMs">
> {
  /** Le producteur d'un identifiant ; `null` : inconnu (404). Ne lance rien. */
  open(
    id: string,
  ): Promise<IMediaLiveProducer | null> | IMediaLiveProducer | null;
  /** Directs de CE groupe à la fois, en plus de la limite globale. */
  readonly maxLives?: number | undefined;
  /**
   * Un spectateur (`viewer`) ne regarde qu'un direct à la fois parmi les
   * groupes qui le disent : en ouvrir un ferme aussitôt celui qu'il quitte, si
   * personne d'autre n'y est. `false` par défaut (un mur d'images en ouvre plusieurs).
   */
  readonly oneLivePerViewer?: boolean | undefined;
  /**
   * Un groupe déjà déclaré dont celui-ci fait partie : ses directs comptent
   * aussi dans la limite de l'autre (« deux en tout, dont un ré-encodé »).
   */
  readonly within?: string | undefined;
}

/** L'état d'un direct ouvert. */
export interface IMediaLiveStatus {
  /** Son groupe. */
  readonly group: string;
  /** Son identifiant dans le groupe. */
  readonly id: string;
  /** `opening` : pas encore de segment ; `live` ; `restarting` : entre deux lancements. */
  readonly state: "opening" | "live" | "restarting";
  /** Spectateurs comptés, présents ou en délai de grâce. */
  readonly viewers: number;
  /** Ceux qui ont demandé quelque chose depuis moins de `freshMs`. */
  readonly present: number;
  /** Les seconds formats en cours. */
  readonly formats: readonly string[];
  /** Échecs de suite. */
  readonly failures: number;
  /** Lancements depuis l'ouverture. */
  readonly attempts: number;
}

/** Où en est une ouverture. */
export interface IMediaLiveProgress {
  /**
   * `waiting` : la source d'un autre direct se referme ; `opening` : pas
   * encore de segment ; `buffering` : `segments` sur `need`.
   */
  readonly stage: "waiting" | "opening" | "buffering";
  /** La dernière étape dite par le producteur (`run.step`). */
  readonly step: string | null;
  /** Segments prêts. */
  readonly segments: number;
  /** Segments exigés par ce lecteur. */
  readonly need: number;
  /** Durée de l'attente jusqu'ici, en ms. */
  readonly ms: number;
}

/** Qui ouvre, et à quelles conditions. */
export interface IMediaLiveOpenOptions {
  /**
   * L'identifiant du spectateur ; absent : il ne compte pas dans la présence.
   */
  readonly viewer?: string | undefined;
  /** Un second format du producteur ; absent : la sortie principale. */
  readonly format?: string | undefined;
  /** Segments exigés par CE lecteur ; à défaut, ceux du groupe. */
  readonly readySegments?: number | undefined;
  /** À chaque changement, pendant l'attente. */
  onProgress?(progress: IMediaLiveProgress): void;
}

/** Un direct prêt, ou la raison d'un refus. */
export type IMediaLiveOpening =
  | {
      readonly ok: true;
      /** Le texte de son manifeste d'entrée, tel qu'écrit. */
      readonly playlist: string;
      readonly source: ILiveSource;
    }
  | {
      readonly ok: false;
      readonly status: 404 | 502 | 503 | 504;
      /** `late` : pas prêt à temps ; `full` : plus de place ; sinon, sa fermeture. */
      readonly cause: MediaLiveClosing | "unreadable" | "full" | "late";
      readonly reason: string;
      /** `full` : la limite atteinte (`group` : `null`, celle du service). */
      readonly full?: { readonly group: string | null; readonly max: number };
    };

/**
 * Le service du direct : des groupes de directs partagés, ouverts à la première
 * demande et fermés quand plus personne ne regarde.
 */
export interface IMediaLive {
  /** Déclare un groupe, une fois, au démarrage. */
  register(group: string, options: IMediaLiveGroup): void;
  /**
   * Ouvre un direct, ou le rejoint, et attend qu'il soit prêt pour ce lecteur :
   * pour une application qui compose elle-même son manifeste, ou qui raconte
   * l'ouverture. Qui attend est présent. Les droits se contrôlent AVANT.
   */
  open(
    group: string,
    id: string,
    options?: IMediaLiveOpenOptions,
  ): Promise<IMediaLiveOpening>;
  /**
   * Répond à `{id}/{file}`. `index.m3u8` ouvre le direct s'il ne l'est pas ;
   * toute requête prouve la présence de `query.viewer` (sans lui, les listes
   * seulement : un segment ne dit pas qui le lit). Les droits se contrôlent
   * AVANT, dans le contrôleur.
   *
   * @param format - un second format du producteur, à porter par le CHEMIN de
   *   la route : les adresses d'une liste sont relatives
   */
  respond(
    group: string,
    id: string,
    file: string,
    query?: HlsQuery,
    range?: string,
    format?: string,
  ): Promise<IHlsReply>;
  /** Un spectateur est là sans rien demander (pause) ; `false` : direct fermé. */
  touch(group: string, id: string, viewer?: string): boolean;
  /** Les directs ouverts. */
  lives(): IMediaLiveStatus[];
  /**
   * Ferme un direct, ou tout un groupe ; tenue quand les producteurs sont
   * arrêtés. `reason` va à ceux qui attendaient, et au journal.
   */
  stop(group: string, id?: string, reason?: string): Promise<void>;
  /** Ferme tout. */
  stopAll(): Promise<void>;
}

/** L'horloge du service : remplaçable, les minuteurs se rendent. */
export interface IMediaClock {
  /** Maintenant, en ms. */
  now(): number;
  /** Une fois, dans `ms` ; rend de quoi l'annuler. */
  after(ms: number, run: () => void): () => void;
  /** Toutes les `ms` ; rend de quoi l'arrêter. */
  every(ms: number, run: () => void): () => void;
}
