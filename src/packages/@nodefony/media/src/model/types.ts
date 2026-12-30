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
  peak: number;
  rms: number;
  /** Horodatage de la mesure, en ms (horloge du moteur). */
  at: number;
}

export interface IStereoLevel {
  left: ILevel;
  right: ILevel;
}

/**
 * Intensité perçue, en LUFS (UIT-R BS.1770-4, EBU R 128 / Tech 3341).
 * HORS epic (§11 exclut les LUFS) : proposé comme extension du modèle.
 */
export interface ILoudness {
  /** Fenêtre glissante de 400 ms. */
  momentary: number;
  /** Fenêtre glissante de 3 s. */
  shortTerm: number;
  /** Depuis la dernière remise à zéro, avec portes à −70 LUFS puis −10 LU. */
  integrated: number;
  /** Crête d'échantillon la plus haute depuis la remise à zéro, en dBFS. */
  maxPeak: number;
  at: number;
}

/**
 * Une piste proposée. `lang` et `role` ne sont PAS dans l'epic : une piste de
 * télévision ne se distingue de sa voisine que par eux (cf `tracks.ts`).
 */
export interface ITrackDescriptor {
  id: string;
  kind: SourceKind;
  layout: ChannelLayout;
  label: string;
  deviceId?: string;
  programId?: string;
  /** Code de langue tel que diffusé (ISO 639-2, dont `qaa`…`qtz` d'usage local). */
  lang?: string;
  role?: TrackRole;
}

/** Ce qu'une piste apporte de plus que sa langue. */
export type TrackRole = "main" | "original" | "description" | "alternate";

/** Une piste finie proposée au public, et ce qui la compose. */
export interface IProgram {
  id: string;
  label: string;
  tracks: ITrackDescriptor[];
}

/** Retards, en ms. `null` : le moteur ne le dit pas. */
export interface ILatencyReport {
  base: number | null;
  output: number | null;
  roundTrip?: number;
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
 * Mix-minus (N − 1) : le mixage d'un bus MOINS des sources, pour le leur
 * renvoyer — l'invité au téléphone entend l'antenne sans sa propre voix (ADR
 * #624, D6). Il se construit par SOMME des envois des autres sources, jamais
 * par soustraction : `master − source` en opposition de phase laisserait un
 * résidu au moindre écart de latence ou de traitement entre les deux chemins.
 */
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
  readonly attackMs?: number;
  /** Remontée quand la voix s'est tue (ms, après la tenue). Défaut 800. */
  readonly releaseMs?: number;
  /** Silence nécessaire avant de remonter (ms) : les respirations ne comptent pas. Défaut 400. */
  readonly holdMs?: number;
  /**
   * Forme de la descente et de la remontée : `amplitude` (rampe droite en
   * gain, le défaut) ou `db` (rampe droite en décibels, plus régulière à
   * l'oreille).
   */
  readonly curve?: "amplitude" | "db";
}

export interface IMixMinusSpec {
  /** Le bus dont on prend les sources : `master` (toutes), ou un sous-groupe. */
  readonly from: string;
  /** Les sources à ne pas y mettre (identifiants de canal). */
  readonly exclude: readonly string[];
}
