/**
 * `media/web/player` — les types du moteur de lecture (ADR
 * `0035-media-lecteur-generique.md`, D0, D1, D4). Aucune dépendance : ni hls.js, ni la
 * console son, ni le désentrelaceur.
 */

/**
 * Ce que ce navigateur fait d'une vidéo codée en trames séparées (PAFF),
 * mesuré par un essai réel (`probePaff`), jamais déduit de son nom (ADR, a) :
 * `native` la décode telle quelle, `merged` une fois les trames réassemblées,
 * `software` par un décodeur de secours, `none` pas du tout (le serveur
 * ré-encode).
 */
export type PaffCapability = "native" | "merged" | "software" | "none";

/**
 * Le moteur de lecture (`IStreamEngine`) : hls.js ou le HLS natif d'Apple
 * pour un manifeste HLS, `file` pour un fichier que la `<video>` lit
 * elle-même (MP4 ; ADR `0035-media-lecteur-generique.md`, D7).
 */
export type PlayerEngineKind = "hlsjs" | "native" | "file";

/** Ce que l'application donne à lire : la lib ne connaît aucun fournisseur (ADR, c). */
export interface IPlayerSource {
  /** URL du manifeste HLS, ou du fichier. */
  readonly url: string;
  /**
   * Type MIME de la source, comme `<source type>` (D7) :
   * `application/vnd.apple.mpegurl` (RFC 8216 §4) → HLS ; tout autre
   * (`video/mp4`, `audio/mp4`) → fichier. Absent : un chemin en `.m3u8`
   * ou `.m3u` (RFC 8216 §4) est du HLS, tout autre un fichier.
   */
  readonly type?: string | undefined;
  /** Direct (`true`) ou VOD. */
  readonly live: boolean;
  /**
   * Le serveur répare le segment d'arrivée (`entry=1&at=<ms>`, ADR § d) : VOD
   * tirée d'un flux diffusé, dont les images clés sont suivies de MMCO. Un
   * déplacement repart alors d'un lecteur neuf, tampon vide. En direct,
   * tout segment vidéo où le décodeur repart (`liveEntrySegment`), et la
   * lecture commence au début du tampon : une diffusion en GOP ouvert commence par une image I non IDR, que le décodeur matériel du
   * Mac refuse (`PIPELINE_ERROR_DECODE`).
   */
  readonly entry?: boolean | undefined;
}

/**
 * Où en est la lecture. `waiting` n'apparaît qu'après 300 ms d'attente (un
 * indicateur qui clignote à chaque `waiting` bref gêne plus qu'il n'aide) ;
 * `retrying` : une relance est programmée.
 */
export type PlayerPhase =
  "loading" | "playing" | "waiting" | "paused" | "ended" | "retrying" | "error";

/** Une piste son proposée par le flux. */
export interface IPlayerAudioTrack {
  /** À donner à `setAudioTrack`. */
  readonly id: string;
  /** Code de langue du manifeste (`fr`, `qaa`, `qad`…), `""` s'il n'en donne pas. */
  readonly lang: string;
  /** Le nom affiché. */
  readonly label: string;
  /**
   * Attributs client (`X-…`) du rendu `EXT-X-MEDIA`, tels que le serveur les
   * écrit (ex. `X-DEGRADED: "YES"`) ; absent s'il n'y en a pas.
   */
  readonly attributes?: Readonly<Record<string, string>> | undefined;
}

/** Une piste de sous-titres proposée par la source (D7). */
export interface IPlayerTextTrack {
  /** À donner à `setTextTrack`. */
  readonly id: string;
  /** Langue telle que la source la dit (`fra` d'un MP4), `""` sinon. */
  readonly lang: string;
  /** Le nom affiché. */
  readonly label: string;
  /**
   * Rôle (boîte `kind` d'un MP4, valeur brute) : `subtitle` ou `caption`
   * dans le schéma DASH (`urn:mpeg:dash:role:2011`) ; `null` sans rôle.
   */
  readonly role: string | null;
}

/** Une qualité proposée par le manifeste. */
export interface IPlayerLevel {
  /** En pixels ; 0 si le manifeste ne la dit pas. */
  readonly height: number;
  /** En bits par seconde. */
  readonly bitrate: number;
}

/** L'état observable du lecteur (`subscribe`). */
export interface IPlayerState {
  /** Où en est la lecture. */
  readonly phase: PlayerPhase;
  /** `null` tant que le moteur n'est pas choisi. */
  readonly engine: PlayerEngineKind | null;
  /** La source est un direct. */
  readonly live: boolean;
  /** Position affichable, en secondes : pendant un déplacement, l'instant visé. */
  readonly currentTime: number;
  /**
   * En secondes ; `Infinity` pour un direct, 0 tant qu'elle est inconnue.
   */
  readonly duration: number;
  /** En pause. */
  readonly paused: boolean;
  /** Vide en HLS natif, qui n'en expose pas. */
  readonly audioTracks: readonly IPlayerAudioTrack[];
  /** L'`id` de la piste jouée ; `null` : inconnue. */
  readonly audioTrack: string | null;
  /** Les sous-titres de la source ; vide tant qu'ils ne sont pas lus. */
  readonly textTracks: readonly IPlayerTextTrack[];
  /** Les sous-titres montrés ; `null` : aucun. */
  readonly textTrack: string | null;
  /**
   * Vide si le moteur n'en expose pas. Le rang d'une qualité sert à `setLevel`.
   */
  readonly levels: readonly IPlayerLevel[];
  /** Retard sur le bord du direct, en secondes ; `null` hors direct. */
  readonly latency: number | null;
  /**
   * Débit mesuré du flux vidéo, en bits par seconde de média (moyenne
   * glissante des segments reçus) ; `null` avant le premier ou en HLS natif.
   */
  readonly bitrate: number | null;
  /** Relances depuis la dernière image : remis à zéro à chaque première image. */
  readonly attempt: number;
  /** Temps jusqu'à la première image du dernier chargement, en ms. */
  readonly firstFrameMs: number | null;
  /** La chronologie du dernier chargement (zap, relance, déplacement). */
  readonly timeline: IPlayerTimeline;
  /** L'erreur définitive ; `null` : aucune. */
  readonly error: PlayerError | null;
}

/**
 * Étape d'un chargement, rapportée par le moteur : `manifest` (la liste de
 * la variante, avec ses segments), `segment` (premier segment vidéo reçu),
 * `buffered` (premier segment remis au décodeur).
 */
export type PlayerStage = "manifest" | "segment" | "buffered";

/**
 * Où passe le temps d'un chargement, jusqu'à la première image : chaque
 * étape en ms depuis l'appel au moteur ; `null` tant qu'elle n'est pas
 * passée, ou quand le moteur ne la voit pas (le HLS natif ne dit rien de ses
 * segments). De quoi mesurer un zap au lieu de le deviner.
 */
export interface IPlayerTimeline {
  /** Le manifeste est lu. */
  readonly manifestMs: number | null;
  /** Le premier segment est reçu. */
  readonly segmentMs: number | null;
  /** De quoi lire est au tampon. */
  readonly bufferedMs: number | null;
  /** La première image est montrée. */
  readonly firstFrameMs: number | null;
}

/**
 * Codes d'erreur du lecteur — seuls les codes font partie du contrat (D11 de
 * l'ADR média) :
 *
 * - `unsupported` : ni MSE ni HLS natif ; jamais relancé ;
 * - `network` : manifeste ou segments injoignables, après les réessais du moteur ;
 * - `decode` : le décodeur refuse le flux, après une reprise sur place ;
 * - `no-picture` : aucune image dans le délai, ou le temps avance sans image
 *   (flux muet : le PAFF dans Chrome, hls.js #7706) ;
 * - `stalled` : la lecture est demandée et rien n'avance plus.
 */
export type PlayerErrorCode =
  "unsupported" | "network" | "decode" | "no-picture" | "stalled";

/** Une erreur du lecteur : `reason` est stable (comme `MediaRouteError.reason`), le message ne l'est pas. */
export class PlayerError extends Error {
  /** Pourquoi ; le code seul est du contrat. */
  readonly reason: PlayerErrorCode;
  /** Le détail du moteur (`details` de hls.js, `MediaError.code`…), pour le diagnostic. */
  readonly detail: string;
  constructor(
    reason: PlayerErrorCode,
    message: string,
    detail = "",
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = "PlayerError";
    this.reason = reason;
    this.detail = detail;
  }
}

/** Pourquoi la vidéo va être vidée (`emptying`). */
export type PlayerEmptyingReason =
  /** Un nouveau chargement : relance demandée, déplacement réparé, `reload()`. */
  | "load"
  /** Une reprise sur erreur est programmée. */
  | "retry"
  /** Erreur définitive. */
  | "error"
  /** `destroy()` : la source change ou part. */
  | "destroy";

/** Les événements du lecteur (`on`) : le nom donne la charge. */
export interface IPlayerEvents {
  /** Erreur définitive : plus de relance. */
  readonly error: PlayerError;
  /** Une relance est programmée. */
  readonly retry: {
    readonly attempt: number;
    readonly delayMs: number;
    readonly cause: PlayerError;
  };
  /**
   * La vidéo, qui montre une image, va être vidée (ADR `0035-media-lecteur-generique.md`,
   * D6) : émis AVANT, de façon synchrone — l'image se lit encore
   * (`drawImage`). Ce qui la garde à l'écran le fait ici.
   */
  readonly emptying: { readonly reason: PlayerEmptyingReason };
  /** Première image d'un chargement (démarrage, relance, déplacement), et sa chronologie. */
  readonly firstframe: {
    /** Du chargement à l'image, en ms. */
    readonly ms: number;
    readonly timeline: IPlayerTimeline;
  };
}
