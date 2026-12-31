/**
 * Vocabulaire média partagé — réduction de l'epic nodefony-core#459 §5
 * (`@nodefony/media/model`). ISOMORPHE : aucun DOM, aucun Web Audio ; ce dossier
 * s'importe tel quel dans Node (les tests le prouvent).
 *
 * Écart de nommage : la règle du dépôt préfixe les interfaces par `I`
 * (`ILevel` pour le `Level` de l'epic). Les alias (`Gain`, `SourceKind`) gardent
 * le nom de l'epic.
 */

import type { SpeakerLayoutName } from "./spatial";

/** Nature d'une source : elle décide de ce qu'on a le droit de lui faire (cf `policy.ts`). */
export type SourceKind = "voice" | "music" | "broadcast";

/**
 * Disposition des canaux : `input` s'observe, `output` se choisit. Un nombre
 * nu ne dit que le compte des canaux, pas leur rôle : il est replié. Une
 * disposition NOMMÉE (`"5.1"`, `"7.1"`, dans l'ordre de Chromium, D14) dit
 * le rôle de chaque canal : c'est elle qui fait une tranche multicanale
 * (ADR D21, point 1).
 */
export type ChannelLayout = "mono" | "stereo" | SpeakerLayoutName | number;

/** Gain en décibels ; `-Infinity` = coupé. */
export type Gain = number;

/**
 * Niveau mesuré, en dBFS : 0 = pleine échelle, `-Infinity` = silence numérique.
 * `rms` est la valeur efficace BRUTE (un sinus pleine échelle y lit −3,01 dB,
 * comme l'élément `level` de GStreamer), pas la convention AES17 (+3,01 dB).
 */
export interface ILevel {
  /** Crête d'échantillon de la fenêtre, en dBFS (pas la crête vraie). */
  peak: number;
  /** Valeur efficace de la fenêtre, en dBFS. */
  rms: number;
  /** Horodatage de la mesure, en ms (horloge du moteur). */
  atMs: number;
}

/**
 * Le niveau des deux côtés d'un vumètre. L'objet appartient à l'appelant :
 * `ILevelTap.read` y écrit sans rien allouer.
 */
export interface IStereoLevel {
  left: ILevel;
  right: ILevel;
}

/**
 * Intensité perçue, en LUFS (UIT-R BS.1770-4, EBU R 128 / Tech 3341).
 * HORS epic (§11 exclut les LUFS) : proposé comme extension du modèle.
 */
export interface ILoudness {
  /** En LUFS, sur une fenêtre glissante de 400 ms. */
  momentary: number;
  /** En LUFS, sur une fenêtre glissante de 3 s. */
  shortTerm: number;
  /** En LUFS, depuis la dernière remise à zéro, avec portes à −70 LUFS puis −10 LU. */
  integrated: number;
  /** Crête d'échantillon la plus haute depuis la remise à zéro, en dBFS. */
  maxPeak: number;
  /** Instant du relevé, en ms (horloge du moteur). */
  atMs: number;
}

/**
 * Une piste proposée. `lang` et `role` ne sont PAS dans l'epic : une piste de
 * télévision ne se distingue de sa voisine que par eux (cf `tracks.ts`).
 */
export interface ITrackDescriptor {
  /**
   * Identifiant opaque, propre à cette ouverture : ne pas le retenir d'une
   * visite à l'autre (retenir la langue).
   */
  readonly id: string;
  /** Ce que la politique permet de faire à cette piste ({@link SourceKind}). */
  readonly kind: SourceKind;
  /** Ses canaux tels qu'ils arrivent. */
  readonly layout: ChannelLayout;
  /** Nom à afficher ; vide : à déduire de `lang` (`trackLabel`). */
  readonly label: string;
  /**
   * L'appareil ou la source qui l'apporte : les pistes de même `deviceId` sont
   * rangées ensemble (`listPrograms`).
   */
  readonly deviceId?: string | undefined;
  /** À défaut de `deviceId`, ce qui rassemble les pistes d'une même source. */
  readonly programId?: string | undefined;
  /** Code de langue tel que diffusé (ISO 639-2, dont `qaa`…`qtz` d'usage local). */
  readonly lang?: string | undefined;
  /**
   * Ce qu'elle apporte de plus que sa langue ; absent : à déduire de `lang`
   * (`trackRole`).
   */
  readonly role?: TrackRole | undefined;
}

/** Ce qu'une piste apporte de plus que sa langue. */
export type TrackRole = "main" | "original" | "description" | "alternate";

/** Une piste finie proposée au public, et ce qui la compose. */
export interface IProgram {
  /**
   * Stable d'une ouverture à l'autre : la langue ou, à défaut, le nom — jamais
   * un rang.
   */
  readonly id: string;
  /** Nom à afficher. */
  readonly label: string;
  /** Les pistes qui le composent. */
  readonly tracks: ITrackDescriptor[];
}

/** Retards, en ms. `null` : le moteur ne le dit pas. */
export interface ILatencyReport {
  /** En ms, du graphe à la sortie du contexte (`AudioContext.baseLatency`). */
  readonly base: number | null;
  /**
   * En ms, du contexte au haut-parleur, telle que le navigateur l'estime
   * (`AudioContext.outputLatency`).
   */
  readonly output: number | null;
  /**
   * En ms, aller et retour, de l'entrée à la sortie. À remplir par l'application qui
   * l'a mesuré : la lib ne le mesure pas.
   */
  readonly roundTrip?: number;
}

/**
 * État d'une session audio. `interrupted` n'est pas dans la spécification Web
 * Audio (§1.1 : `suspended`, `running`, `closed`) : il est RELAYÉ quand le
 * navigateur le fournit (Safari), jamais déduit (ADR D4) — un `resume()` en
 * échec laisse `suspended`.
 */
export type SessionState = "suspended" | "running" | "interrupted" | "closed";

/** Pourquoi les LUFS manquent : `off` = pas demandés, `failed` = mesure refusée. */
export type LoudnessStatus = "off" | "loading" | "on" | "failed";

/**
 * Ducking (nodefony-core#1097) : une tranche `music` baisse tant qu'une des
 * tranches `voice` désignées parle. La source qui commande est DÉSIGNÉE,
 * jamais déduite : une chanson contient des voix.
 */
export interface IDuckingSpec {
  /** Les tranches `voice` qui commandent. */
  readonly by: readonly string[];
  /** De combien baisser, en dB (> 0). */
  readonly depthDb: number;
  /** Descente de la musique quand la voix commence (ms). Défaut 150. */
  readonly attackMs?: number | undefined;
  /** Remontée quand la voix s'est tue (ms, après la tenue). Défaut 800. */
  readonly releaseMs?: number | undefined;
  /** Silence nécessaire avant de remonter (ms) : les respirations ne comptent pas. Défaut 400. */
  readonly holdMs?: number | undefined;
  /**
   * Forme de la descente et de la remontée : `amplitude` (rampe droite en
   * gain, le défaut) ou `db` (rampe droite en décibels, plus régulière à
   * l'oreille).
   */
  readonly curve?: "amplitude" | "db" | undefined;
}

/**
 * Mix-minus (N − 1) : le mixage d'un bus MOINS des sources, pour le leur
 * renvoyer — l'invité au téléphone entend l'antenne sans sa propre voix (ADR
 * #624, D6). Il se construit par SOMME des envois des autres sources, jamais
 * par soustraction : `master − source` en opposition de phase laisserait un
 * résidu au moindre écart de latence ou de traitement entre les deux chemins.
 */
export interface IMixMinusSpec {
  /** Le bus dont on prend les sources : `master` (toutes), ou un sous-groupe. */
  readonly from: string;
  /** Les sources à ne pas y mettre (identifiants de canal). */
  readonly exclude: readonly string[];
}
