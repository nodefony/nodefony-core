/**
 * `IStreamEngine` — la lecture du flux derrière une interface à nous (ADR
 * `0035-media-lecteur-generique.md`, D1) : hls.js et le HLS natif aujourd'hui, Shaka ou
 * un décodeur de secours demain, sans toucher à `createPlayer`.
 */
import type {
  IPlayerAudioTrack,
  IPlayerTextTrack,
  IPlayerLevel,
  PlayerEngineKind,
  PlayerError,
  PlayerStage,
} from "./types";

/** Un chargement : chaque relance et chaque déplacement réparé en font un neuf. */
export interface IEngineLoad {
  /** Manifeste, capacité PAFF déjà posée (`manifestUrl`). */
  readonly url: string;
  /** Instant de départ en secondes ; `-1` : celui du moteur (bord du direct, début de VOD). */
  readonly startS: number;
  /** Demander au serveur le segment d'arrivée réparé (`entryUrl`). */
  readonly entry: boolean;
  /** Langue son préférée, prise dès le départ ; ensuite, `selectAudio` la change à chaud. */
  readonly audioLang: string | null;
  /** Rang de la qualité à garder ; `null` : le moteur choisit au débit. */
  readonly level: number | null;
  /**
   * Sous-titres à montrer dès qu'ils sont lus (id ou langue) ; `null` :
   * aucun ; `undefined` : aucun choix, ceux que la source marque par défaut.
   */
  readonly text: string | null | undefined;
  /** Différé du direct en secondes (0 : aucun) ; cf `IPlayerOptions.timeshift`. */
  readonly timeshift: number;
}

/** Ce que le moteur rapporte au lecteur. */
export interface IEngineHost {
  /** Les pistes son de la source, et celle qui joue. */
  tracks(list: readonly IPlayerAudioTrack[], selected: string | null): void;
  /** Les sous-titres de la source, et ceux qui sont montrés. */
  texts(list: readonly IPlayerTextTrack[], selected: string | null): void;
  /** Les qualités du manifeste. */
  levels(list: readonly IPlayerLevel[]): void;
  /** Un échec que le moteur ne rattrape plus lui-même : le lecteur décide (relance ou abandon). */
  fatal(error: PlayerError): void;
  /** Une étape du chargement en cours (seule la première de chaque sorte compte). */
  stage(stage: PlayerStage): void;
}

/**
 * Un moteur de lecture. À écrire pour en ajouter un ; une application passe par
 * `createPlayer`.
 */
export interface IStreamEngine {
  /** Lequel. */
  readonly kind: PlayerEngineKind;
  /** Arrête le chargement en cours, puis charge `request` d'un tampon vide. */
  load(request: IEngineLoad): void;
  /** Arrête le chargement ; `load` peut repartir. */
  unload(): void;
  /** Le bord du direct (point de synchronisation) ; `null` s'il n'est pas connu. */
  liveEdge(): number | null;
  /** Se déplace à `t` secondes, dans le flux en cours. */
  seek(t: number): void;
  /** Retard sur le bord du direct, en secondes ; `null` s'il n'est pas connu. */
  latency(): number | null;
  /** Débit mesuré du flux vidéo (bits par seconde de média) ; `null` s'il n'est pas connu. */
  bitrate(): number | null;
  /**
   * Cesse de charger sans vider : la dernière image reste à l'écran. Sans
   * effet si le moteur ne sait pas (HLS natif).
   */
  suspend(): void;
  /**
   * Bascule à chaud sur la piste son `id` (ADR `0035-media-lecteur-generique.md`, D5) :
   * l'image continue, le son se coupe le temps de la nouvelle piste. Sans effet
   * si le moteur n'expose pas de pistes (HLS natif) ou n'a rien en cours.
   */
  selectAudio(id: string): void;
  /**
   * Garde la qualité `rank` (dans `levels`), `null` : au débit. La lecture ne
   * s'interrompt pas. Sans effet si le moteur n'expose pas de qualités.
   */
  selectLevel(rank: number | null): void;
  /**
   * Montre les sous-titres `id` (`null` : aucun), à chaud. Sans effet si le
   * moteur n'en lit pas (HLS : pas encore).
   */
  selectText(id: string | null): void;
  /** Début du premier segment après `t` : où reprendre après une arrivée refusée. */
  nextSegment(t: number): number | null;
  /** Arrête tout et retire ses écouteurs. Définitif. */
  destroy(): void;
}
