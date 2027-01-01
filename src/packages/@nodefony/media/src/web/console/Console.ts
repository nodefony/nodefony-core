/**
 * Console — epic §6 « couche 2 », §9 `console/Console.ts`, §10
 * `createConsole(engine)` : elle câble le graphe pour vous.
 *
 *   source ─ tranche ─┬─ sous-groupe ─┐
 *                     └───────────────┴─ master ─ haut-parleurs
 *
 *  - `addChannel()` branche la source, lui donne une tranche et l'envoie au master ;
 *  - `addGroup()` crée un sous-groupe (un bus, donc une sommation), relié au master ;
 *  - `assign()` déplace une tranche d'un bus à l'autre, à chaud, en fondu ;
 *  - une source `broadcast` est un PROGRAMME PROTÉGÉ : pas de tranche, aucun
 *    traitement possible (chaque réglage de traitement lève
 *    `MediaPolicyError`), mais son NIVEAU se règle — un `GainNode` pour son
 *    fader, un second pour son mute, en rampe. À 0 dB (le défaut), ils
 *    multiplient par 1 : la sortie est l'entrée. Des nœuds à lui plutôt que le
 *    gain de ses câbles : un seul fader pour tous les bus où il part, un
 *    point de mesure « après le fader », et le PFL pris juste avant ;
 *  - le SOLO est une écoute de contrôle (cf `SoloLogic.ts`) : chaque point en
 *    solo part sur le bus de solo, et les haut-parleurs passent du master au
 *    bus de solo, en fondu. Le master n'est JAMAIS modifié par un solo.
 *
 *   tranche ── PFL (avant fader) ou AFL (après), jamais après le mute ──┐
 *   sous-groupe ── AFL (après son fader) ──┴─ bus de solo ─ haut-parleurs
 *
 * L'écoute est une DÉRIVATION, comme un vumètre : elle ne s'insère nulle part.
 *
 * Auxiliaires (ADR #624, D6) — le rotatif AUX d'une console :
 *
 *   tranche ── prise pré (après la balance, avant le fader) ──┐
 *           └─ prise post (après le fader ET le mute) ────────┴─ envoi (son niveau) ─ aux ─ (à câbler)
 *
 *  - `addAux()` crée un bus auxiliaire, relié à RIEN : ni au master, ni aux
 *    haut-parleurs. On l'écoute en solo (AFL, comme un sous-groupe), et on
 *    en fait un flux par `addOutput(id, { source: auxId, … })` ;
 *  - `send(aux, { db, pre })` règle l'envoi d'une tranche : un câble à gain du
 *    graphe, en rampe. Fermé (`-Infinity`, le défaut), aucun câble n'est posé ;
 *  - pré-fader : ignore le fader, PAS le mute — la prise est avant le mute,
 *    le câble est donc mené à zéro quand la tranche est coupée ;
 *  - le mute de l'ENVOI coupe ce seul envoi (câble à zéro), en gardant le
 *    niveau du rotatif ; la tranche continue vers ses bus ;
 *  - passer de pré à post est un fondu croisé entre les deux câbles ;
 *  - un `broadcast` a ses envois (un envoi est un NIVEAU, pas un traitement) :
 *    prise pré = la source elle-même, prise post = après son niveau.
 *
 * Sorties (ADR #624, D6 et D25 ; nodefony-core#1095) :
 *
 *   bus (master, sous-groupe, aux) ══ sortie ─ [retard] ─ MediaStreamAudioDestinationNode ─ .stream
 *   tranches de `from` sauf `exclude` ── envois post-fader ─ mix-minus ─ (idem)
 *   master ─ [retard] ─ câble à gain (fader, mute, solo) ─ sortie du contexte     (programme)
 *   master ─ enceintes virtuelles ─┬─ sortie ─ [retard] ─ flux à deux oreilles    (binaural)
 *   bus de solo (stéréo, tel quel) ┘   (source `monitor` : l'un OU l'autre, en fondu)
 *
 *  - une SORTIE est un objet (`IConsoleOutput`, D25) : une source, un format,
 *    un retard (un `DelayNode` seulement s'il n'est pas nul), un fader et un
 *    mute en fondu (D5), une mesure (rien tant qu'on ne l'ouvre pas), une
 *    destination. Plusieurs coexistent, aucune ne débranche les autres ;
 *  - destination `stream` : un bus dont la destination est un flux
 *    (`MediaStream`), pour un producer mediasoup, un `MediaRecorder`, un pair
 *    WebRTC. Mono par défaut : Opus n'émet en stéréo que si le SDP le
 *    négocie (RFC 7587, `stereo`, défaut 0). Une source bus y est copiée par
 *    un câble fixe : à 0 dB, bit pour bit ;
 *  - un MIX-MINUS (`source: { from, exclude }`, `createMixMinus`) est une
 *    sortie en flux nourrie par les envois post-fader (après le fader et le
 *    mute) de toutes les tranches qui arrivent à `from` — directement ou par
 *    un sous-groupe s'il s'agit du master —, sauf `exclude`. SOMME de N − 1
 *    envois, jamais soustraction. Une tranche qui rejoint ou quitte `from`
 *    y entre ou en sort en fondu ;
 *  - destination `context` : la sortie PROGRAMME, le master vers la sortie
 *    du contexte audio (la seule calée à l'échantillon). Elle ne pose aucun
 *    nœud : son fader et son mute sont le niveau du câble qui mène déjà le
 *    master aux haut-parleurs ;
 *  - le SOLO ne touche aucune sortie en flux : c'est une écoute de contrôle,
 *    sur son propre bus. Sur les haut-parleurs (`soloRoute: "speakers"`),
 *    il remplace le programme le temps du solo, comme il remplace le master ;
 *  - coût en N² : N mix-minus sur N sources, N × (N − 1) envois. Une dizaine
 *    de sources tient dans un onglet ; au-delà, le mixage par auditeur se fait
 *    côté serveur.
 *
 * Ducking (nodefony-core#1097, ADR média D3, D5, D7) :
 *  - permis à `music` seule ; `voice` et `broadcast` lèvent `MediaPolicyError` ;
 *  - chaque tranche `music` porte un gain à elle, APRÈS le mute (à 1 :
 *    l'identité). Les envois post-fader, le mix-minus et le vumètre de sortie
 *    voient donc la musique baissée, comme l'antenne ;
 *  - la commande se joue dans le fil audio : la détection de parole
 *    (`voiceActivity.worklet`) rend la PRÉSENCE de la voix (0 à 1, en rampe),
 *    qui mène ce gain par son `AudioParam` : gain = 1 + présence × (g − 1),
 *    g = la profondeur demandée. Aucun aller et retour par le fil principal ;
 *  - les voix qui commandent sont prises APRÈS leur mute : une voix coupée
 *    ne baisse plus la musique, qu'elle soit à l'antenne ou non ;
 *  - une détection par jeu de voix, partagée entre les tranches qu'elle
 *    baisse (chaque processeur coûte au fil audio). Son enveloppe (attaque,
 *    tenue, retour) est celle de la DERNIÈRE demande : elle se règle à chaud,
 *    par un message au processeur, qui garde son état ;
 *  - la courbe `db` passe la présence par une table (`WaveShaperNode`) :
 *    q = (g^p − 1) / (g − 1), donc gain = g^p, droit en décibels. Propre à
 *    chaque tranche, comme sa profondeur.
 */
import { MediaPolicyError, allows, assertAllowed } from "../../model/policy";
import type { Treatment } from "../../model/policy";
import { FADER_MAX_DB } from "../../model/faderLaw";
import type {
  Gain,
  IDuckingSpec,
  IMixMinusSpec,
  SourceKind,
} from "../../model/types";
import type {
  IBinauralFilters,
  Diffusion,
  IMatrixOptions,
  IPlacementSpec,
  ISourcePosition,
  HeadphonesRender,
  ListeningMode,
  SpeakerLayoutName,
  StageShape,
} from "../../model/spatial";
import { RAMP_TAU_S, clampDb, dbToGain } from "../../model/units";
import { MediaGraphError, checkPatch } from "../engine/AudioGraph";
import type {
  IAudioGraph,
  IBus,
  IBusTwin,
  IConnection,
  IInlet,
  IOutlet,
  ISource,
  SourceInput,
  SourceSpec,
} from "../engine/AudioGraph";
import { rampTo } from "../engine/Ramp";
import { createLevelTap } from "../engine/taps/LevelTap";
import type { ILevelTap } from "../engine/taps/LevelTap";
import { createLoudnessTap } from "../engine/taps/LoudnessTap";
import type { ILoudnessTap } from "../engine/taps/LoudnessTap";
import type { IChannelLevels } from "../engine/taps/ChannelLevels";
import {
  createVoiceActivityNode,
  loadVoiceActivityWorklet,
} from "../engine/taps/VoiceActivityTap";
import { FLAT_EQ, createChannelStrip } from "./ChannelStrip";
import { afvBetween } from "./afv";
import type { IAfv } from "./afv";
import type { IAligner } from "./align";
import { createInsertPoint } from "./insertPoint";
import type { IInsertDelays } from "./insertPoint";
import type { IInsertPath, IInsertRack, IInsertRackHost } from "./inserts";
import type { IChannelStrip, IEqSettings, StripFactory } from "./ChannelStrip";
import { monitorSource } from "./SoloLogic";
import type { MonitorSource, SoloMode } from "./SoloLogic";

/** L'identifiant du bus master : pour `assign`, `addOutput`, `inserts`… */
export const MASTER_BUS = "master";
/**
 * Ce qu'une tranche multicanale refuse (ADR D21, point 3) : balance, mono,
 * diffusion d'une stéréo, rendu binaural d'un point. Sa place est une
 * rotation de toute la scène (point 10).
 */
const MULTICHANNEL_REFUSED: ReadonlySet<Treatment> = new Set<Treatment>([
  "pan",
  "channels",
  "upmix",
  "spatial",
]);
/** L'identifiant du bus de solo, réservé. */
export const SOLO_BUS = "solo";
/**
 * La source « écoute de la régie » d'une sortie `binaural` (ADR D25) : le
 * master, que le solo remplace tant qu'un solo (ou une écoute avant de
 * prendre) est actif.
 */
export const MONITOR_SOURCE = "monitor";
/** Le point d'écoute d'une entrée avant de la prendre (`audition`), vu par le moniteur. */
const AUDITION = "ecoute";
/** Un câble à gain sort en 8 τ (≈ −70 dB) : l'entrée se débranche après. */
const AUDITION_RELEASE_MS = RAMP_TAU_S * 8 * 1000 + 50;
/** Niveau d'envoi maximal, en dB : la course d'un fader. */
export const SEND_MAX_DB = FADER_MAX_DB;

/** Un envoi d'une tranche vers un auxiliaire. */
export interface ISendState {
  /** Niveau de l'envoi, en dB (`-Infinity` = fermé). */
  readonly db: Gain;
  /** Prise avant le fader (`true`) ou après le fader et le mute. */
  readonly pre: boolean;
  /** Envoi coupé : le câble est mené à zéro, le niveau du rotatif est gardé. */
  readonly muted: boolean;
}

/**
 * Où part le bus de solo :
 *  - `speakers` (défaut) : sur la régie, À LA PLACE du master, en fondu
 *    croisé — une seule paire d'oreilles, un seul appareil ;
 *  - `separate` : nulle part par la console — le master ne quitte jamais les
 *    haut-parleurs, et le solo s'écoute sur sa propre sortie (un casque),
 *    que l'application branche sur `soloBus`.
 */
export type SoloRoute = "speakers" | "separate";

/** Envoi fermé, prise post-fader : l'état de tout rotatif au départ. */
export const CLOSED_SEND: Readonly<ISendState> = Object.freeze({
  db: -Infinity,
  pre: false,
  muted: false,
});

/** Les réglages d'une tranche de console, tels qu'ils sont en place. */
export interface IChannelState {
  /** Gain d'entrée (« trim »), en dB. */
  gainDb: Gain;
  /** Coupe-bas en service. */
  lowCut: boolean;
  /** Côtés sommés, ½(G + D). */
  mono: boolean;
  /** Égaliseur 3 bandes. */
  eq: IEqSettings;
  /** Envois, par auxiliaire (absent = fermé). */
  sends: Partial<Record<string, ISendState>>;
  /** Balance, −1 … +1. */
  pan: number;
  /** Coupée ; le fader garde sa position. */
  muted: boolean;
  /** En écoute sur le bus de solo. */
  solo: boolean;
  /** Fader, en dB (`-Infinity` = fermé). */
  faderDb: Gain;
  /** Bus où la tranche est envoyée. */
  assigned: string[];
  /** Ducking en service (`null` : aucun). */
  ducking: IDuckingSpec | null;
  /** Place de la tranche (`null` : jamais placée ; D14). */
  position: ISourcePosition | null;
  /** Diffusion d'une stéréo `music` sur les enceintes (`null` : aucune). */
  diffusion: Diffusion | null;
  /** Les réglages donnés à la diffusion (`null` : ceux par défaut). */
  matrix: IMatrixOptions | null;
  /** Dialogue en service (la tranche le porte sur ½(G + D), ou sur C en multicanal). */
  dialogue: boolean;
  /** Une tranche multicanale au casque (D21, point 5) : `virtual` par défaut. */
  headphones: HeadphonesRender;
  /**
   * L'envoi LFE (D24), en dB : `-Infinity` (le défaut), fermé. Rendu sur une
   * disposition d'enceintes qui a un LFE ; jeté en stéréo et au casque.
   */
  lfeDb: Gain;
}

/**
 * Une tranche de la console, rendue par `addChannel`. Un réglage que le type de
 * sa source interdit lève `MediaPolicyError` : demander `allows` avant de
 * l'offrir.
 */
export interface IConsoleChannel {
  /** Celui donné à `addChannel`. */
  readonly id: string;
  /** Nom affiché. */
  readonly label: string;
  /** Le type de sa source : ce qu'on a le droit de lui faire. */
  readonly kind: SourceKind;
  /** La source branchée dans le graphe. */
  readonly source: ISource;
  /** `null` pour une source `broadcast` : aucun traitement ne lui est inséré. */
  readonly strip: IChannelStrip | null;
  /** Programme protégé (`broadcast`) : niveau seul (fader, mute), aucun traitement. */
  readonly locked: boolean;
  /** Où mesurer l'entrée (après le gain d'entrée). */
  readonly meterIn: AudioNode;
  /** Où mesurer la sortie (après le fader). */
  readonly meterOut: AudioNode;
  /** Les réglages en place ; à relire, il est tenu à jour. */
  readonly state: Readonly<IChannelState>;
  /** Ce réglage est-il permis à ce `kind` ? (ce que l'écran verrouille) */
  allows(treatment: Treatment): boolean;
  /** Gain d'entrée, en dB, borné à ±{@link TRIM_MAX_DB}, en rampe. */
  gain(db: Gain): void;
  /** Coupe-bas. */
  lowCut(on: boolean): void;
  /** Somme les deux côtés, ½(G + D), en fondu. */
  mono(on: boolean): void;
  /** Égaliseur 3 bandes (champs absents : inchangés). Refusé à `broadcast`. */
  eq(patch: Partial<IEqSettings>): void;
  /**
   * Envoi vers un auxiliaire : niveau en dB, prise pré/post, mute de l'envoi
   * (absents : inchangés). Permis à tout `kind`.
   */
  send(auxId: string, patch: Partial<ISendState>): void;
  /**
   * Balance, −1 … +1. Sur une tranche placée (D14, 3b) : `place({ azimuth:
   * asin(value) })`, sur l'arc avant, dans tous les modes — l'arrière ne se
   * restaure pas ainsi, mais par `state.position`.
   */
  pan(value: number): void;
  /**
   * Coupe la tranche, en rampe ; le fader garde sa position. Permis à tout
   * `kind`.
   */
  mute(on: boolean): void;
  /**
   * Le son suit l'image (AFV, ADR D16, D18 F7) : gain 0 … 1 donné par la
   * régie d'image (`afvGain` du mélangeur), en rampe ; `at` (temps du
   * contexte) : à cet instant, posé d'avance. Permis à tout `kind` — un
   * programme protégé compris : c'est une décision d'antenne, pas un
   * traitement. Un gain à lui, entre le fader et le mute, branché hors du
   * repos seulement : l'écoute AFL l'entend encore, les envois pré-fader aussi.
   */
  afv(gain: number, at?: number): void;
  /**
   * Le son suit l'image, programmé (ADR D18, F7) : la courbe `values`
   * (`AFV_POINTS` gains, copiés) de `at` à `at + durationS` (temps du
   * contexte), posée d'avance — un AUTO, un fondu au noir, à l'échantillon.
   */
  afvCurve(values: Float32Array, at: number, durationS: number): void;
  /**
   * Change l'ENTRÉE de la tranche en direct (un micro pour un autre) : fondu
   * enchaîné de 30 ms à puissance constante, sans clic ; fader, EQ, AFV,
   * envois, mute et place ne bougent pas. La promesse se résout quand
   * l'ancienne entrée est débranchée — l'appelant l'arrête alors
   * (`track.stop()`). Voir `IAudioGraph.replaceInput`.
   *
   * @throws MediaGraphError `unsupported` : élément média, `broadcast`
   */
  replaceInput(input: SourceInput): Promise<void>;
  /** Écoute (PFL ou AFL, selon le mode) : envoie la tranche sur le bus de solo. Ne touche pas au mix. */
  solo(on: boolean): void;
  /**
   * Le niveau dans le mix, en dB, en rampe (`-Infinity` : fermé). Permis à tout
   * `kind`.
   */
  fader(db: Gain): void;
  /** Envoie (ou cesse d'envoyer) la tranche vers ce bus. Permis à tout `kind`. */
  assign(busId: string, on: boolean): void;
  /**
   * Baisse la tranche tant qu'une des voix désignées parle (`null` : plus de
   * ducking). Permis à `music` seule. Les contrôles sont faits AVANT la
   * promesse (erreur levée tout de suite) ; la promesse attend le chargement
   * du processeur de détection.
   *
   * @throws MediaPolicyError sur une source `voice` ou `broadcast`
   * @throws MediaGraphError `unknown` (voix inconnue), `unsupported` (voix
   *   qui n'est pas `voice`, profondeur non positive, liste vide)
   */
  duck(spec: IDuckingSpec | null): Promise<void>;
  /**
   * Place la tranche (champs absents : inchangés ; D14). Rendue selon le mode
   * d'écoute : balance `sin(azimut)` et distance en stéréo, HRTF au casque
   * pour une voix (balance pour une musique), sur les enceintes le rendu des
   * objets de l'ITU-R BS.2127 (D23 : hauteur, étendue `width` × `height`,
   * source élargie en deçà de la référence ; VBAP à deux dimensions si la
   * disposition ne fait pas le tour de l'auditeur). Le
   * DERNIER étage de la tranche, après le mute, dans tous les modes : PFL,
   * AFL, envois et mix-minus ne le voient pas (la tranche y est au centre).
   * La balance de la tranche n'y sert pas : la première place part de son
   * azimut (`asin`) et la remet au centre. La place survit au changement de
   * mode. Annule une diffusion.
   *
   * Une tranche MULTICANALE (D21, point 10) : seul l'azimut compte, une
   * ROTATION de toute la scène (−180° … +180°, le LFE ne tourne pas) ; ni
   * hauteur ni distance. Sans effet en stéréo (la descente n'a pas d'angle).
   *
   * @throws MediaGraphError `unsupported` : console sans `spatial`
   * @throws MediaPolicyError (`placement`) sur un `broadcast`
   */
  place(patch: Partial<ISourcePosition>): void;
  /**
   * Le dialogue : la voix relevée, le reste baissé (`DIALOGUE`) — sur
   * ½(G + D) d'une stéréo, sur le canal central d'une source multicanale
   * (D21, point 9).
   *
   * @throws MediaPolicyError `insert` sur un `broadcast` ; `channels` sur
   *   une source multicanale sans canal central
   */
  dialogue(on: boolean): void;
  /**
   * Une tranche multicanale au casque (D21, point 5) : enceintes virtuelles
   * (`virtual`, le défaut) ou la descente stéréo (`downmix`). Retenu dans
   * les autres modes, pour le prochain passage au casque.
   *
   * @throws MediaGraphError `unsupported` : console sans `spatial`
   * @throws MediaPolicyError `channels` : la tranche n'est pas multicanale
   */
  headphones(render: HeadphonesRender): void;
  /**
   * Diffuse une stéréo `music` sur les enceintes (`front`, `matrix`, `all` ;
   * `null` : retour à la place). Sans effet audible en stéréo et au casque.
   *
   * @throws MediaGraphError `unsupported` : console sans `spatial`, source mono
   * @throws MediaPolicyError (`upmix`) sur une `voice` ou un `broadcast`
   */
  diffuse(diffusion: Diffusion | null, options?: IMatrixOptions): void;
  /**
   * L'envoi LFE de la tranche (ADR D24), en dB (`-Infinity` : fermé ;
   * `LFE_SEND_DB`, −10 dB, le niveau proposé à l'ouverture) : sa sortie,
   * APRÈS le fader et le mute, en mono, passe-bas Linkwitz-Riley à 120 Hz,
   * vers le canal LFE du mode, par les mêmes bus que la tranche. Rendu sur
   * une disposition d'enceintes qui a un LFE ; jeté en stéréo et au casque
   * (ITU-R BS.775 : le LFE n'entre pas dans la descente), retenu pour le
   * prochain mode qui le porte.
   *
   * @throws MediaGraphError `unsupported` : console sans `spatial`, ou
   *   source multicanale (elle porte son propre LFE)
   */
  lfe(db: Gain): void;
}

/** Le plus long retard d'une sortie, en ms (ADR D25, décision 1). */
export const OUTPUT_DELAY_MAX_MS = 1000;

/**
 * Où part une sortie (ADR D25, décision 4) :
 *  - `context` : la sortie du contexte audio, la seule calée à l'échantillon.
 *    Sans `channels`, le PROGRAMME (les canaux de l'écoute) ; avec, un
 *    RETOUR sur ces canaux de la carte (comptés depuis 0), calé à
 *    l'échantillon sur le programme ;
 *  - `stream` : un `MediaStream` (pair WebRTC, enregistreur, ou un autre
 *    appareil par un `<audio>` : un autre quartz, donc NON calé), stéréo au
 *    plus (RFC 7587).
 */
export type OutputDestination =
  | { readonly kind: "context"; readonly channels?: readonly number[] }
  | { readonly kind: "stream" };

/** Des canaux de la carte, pour un retour ({@link ICardOutputSpec}). */
export interface ICardDestination {
  /** La sortie du contexte : la carte. */
  readonly kind: "context";
  /** Un canal de la sortie du contexte par canal de la sortie, comptés depuis 0. */
  readonly channels: readonly number[];
}

/** Le format qu'on demande à une sortie en flux. */
export type StreamFormat = "mono" | "stereo";
/** Celui d'un retour sur la carte : le 5.1 et le 7.1 y sortent aussi (D25). */
export type CardFormat = StreamFormat | SpeakerLayoutName;

/**
 * Le format de ce qui sort. Une sortie `context` a celui du mode d'écoute
 * en service (`listen`).
 */
export type OutputFormat =
  | StreamFormat
  | SpeakerLayoutName
  | "binaural"
  /** Une disposition d'enceintes sur mesure (`listening.layout`). */
  | "custom";

/**
 * Ce qu'une sortie prend : un bus par son identifiant (`master`, un
 * sous-groupe, un auxiliaire), ou un mix-minus.
 */
export type OutputSource = string | IMixMinusSpec;

/** Une sortie en flux à ouvrir. */
export interface IStreamOutputSpec {
  /** Ce qui sort : un bus, ou un mix-minus. */
  readonly source: OutputSource;
  /** Un `MediaStream`, à lire dans {@link IConsoleOutput.stream}. */
  readonly destination: { readonly kind: "stream" };
  /** Nom affiché ; à défaut, l'identifiant. */
  readonly label?: string | undefined;
  /** `mono` (le défaut : RFC 7587, `stereo` vaut 0 par défaut) ou `stereo`. */
  readonly format?: StreamFormat | undefined;
  /** Retard, de 0 (le défaut) à `OUTPUT_DELAY_MAX_MS`. */
  readonly delayMs?: number | undefined;
  /**
   * Le fader et le mute de NAISSANCE (défauts : 0 dB, ouvert). Réglés après
   * l'ouverture, ils partent en rampe depuis 0 dB : une sortie voulue muette
   * s'entendrait le temps de la rampe (D5).
   */
  readonly faderDb?: Gain | undefined;
  /** Voir `faderDb`. */
  readonly muted?: boolean | undefined;
}

/**
 * Un RETOUR à ouvrir (ADR D25, étape 3) : un bus (auxiliaire, sous-groupe,
 * master) ou un mix-minus vers des CANAUX de la carte — la sortie du
 * contexte, donc calé à l'échantillon sur le programme. Mono (un canal),
 * stéréo (deux), ou MULTICANAL : le master ou un sous-groupe tel qu'il est,
 * en 5.1 (six) ou 7.1 (huit), si c'est le format de l'écoute en service —
 * aucune conversion entre les deux. `listen` est refusé tant qu'il est
 * ouvert. Les canaux de l'écoute (`listen`) et ceux d'un autre
 * retour sont pris : refus codé ; au-delà des canaux de la carte
 * (`destination.maxChannelCount`) : refus codé. Vers un AUTRE appareil : une
 * sortie `stream`, jouée par un `<audio>` (`createOutputPlayer`), non calée.
 */
export interface ICardOutputSpec {
  /** Ce qui sort : un bus, ou un mix-minus. */
  readonly source: OutputSource;
  /** Les canaux de la carte. */
  readonly destination: ICardDestination;
  /** Nom affiché ; à défaut, l'identifiant. */
  readonly label?: string | undefined;
  /**
   * `mono` (le défaut), `stereo`, `5.1` ou `7.1` : autant de canaux que
   * `destination.channels`, dans l'ordre de la disposition (L R C LFE SL SR
   * en 5.1, L R C LFE BL BR SL SR en 7.1 : `SPEAKER_LAYOUTS`). L'ordre du
   * tableau EST le brassage de ce retour.
   */
  readonly format?: CardFormat | undefined;
  /** Retard, de 0 (le défaut) à `OUTPUT_DELAY_MAX_MS`. */
  readonly delayMs?: number | undefined;
  /**
   * Le fader et le mute de NAISSANCE (défauts : 0 dB, ouvert). Réglés après
   * l'ouverture, ils partent en rampe depuis 0 dB : une sortie voulue muette
   * s'entendrait le temps de la rampe (D5).
   */
  readonly faderDb?: Gain | undefined;
  /** Voir `faderDb`. */
  readonly muted?: boolean | undefined;
}

/**
 * La sortie PROGRAMME à ouvrir : le master vers la sortie du contexte audio.
 * Son format est celui du mode d'écoute.
 */
export interface IContextOutputSpec {
  /** Le master, et lui seul. */
  readonly source: typeof MASTER_BUS;
  /**
   * La sortie du contexte ; des `channels` en feraient un retour ({@link
   * ICardOutputSpec}).
   */
  readonly destination: {
    readonly kind: "context";
    readonly channels?: undefined;
  };
  /** Nom affiché ; à défaut, l'identifiant. */
  readonly label?: string | undefined;
  /** Retard, de 0 (le défaut) à `OUTPUT_DELAY_MAX_MS`. */
  readonly delayMs?: number | undefined;
}

/**
 * Une sortie BINAURALE à ouvrir (ADR D25, décision 2) : le casque de la
 * régie pendant que la salle reste sur ses enceintes. Elle rend le master
 * comme l'entendrait un auditeur au centre des enceintes du mode d'écoute
 * (« enceintes virtuelles »), et suit `listen` : en mode stéréo, la stéréo
 * telle quelle ; en mode `binaural`, ce que rend le décodeur du master.
 */
export interface IBinauralOutputSpec {
  /**
   * `master` : le mix, toujours. `monitor` ({@link MONITOR_SOURCE}) :
   * l'écoute de la régie — le master, que le bus de solo remplace (stéréo,
   * sans filtre : au centre de la tête) tant qu'un solo ou une écoute avant
   * de prendre est actif, quel que soit `soloRoute`.
   */
  readonly source: typeof MASTER_BUS | typeof MONITOR_SOURCE;
  /**
   * Un flux à deux canaux, les deux oreilles — ou deux canaux de la carte
   * (le casque de la régie calé à l'échantillon sur la salle).
   */
  readonly destination: { readonly kind: "stream" } | ICardDestination;
  /** Ce qui la distingue des autres sorties. */
  readonly format: "binaural";
  /** Nom affiché ; à défaut, l'identifiant. */
  readonly label?: string | undefined;
  /** Retard, de 0 (le défaut) à `OUTPUT_DELAY_MAX_MS`. */
  readonly delayMs?: number | undefined;
  /**
   * Les filtres du décodeur (ceux de la tête KU100 :
   * `media/web/spatial/ku100`). Absents : ceux du mode `binaural` en
   * service ; aucun : refus (`SpatialError` `option`).
   */
  readonly decoder?: IBinauralFilters | undefined;
  /** Le repli du LFE au départ ({@link IBinauralOutput.lfe}) ; coupé (`-Infinity`) par défaut. */
  readonly lfeDb?: Gain | undefined;
}

/** Une sortie binaurale ouverte ({@link IBinauralOutputSpec}). */
export interface IBinauralOutput extends IConsoleOutput {
  /** Le niveau du repli du LFE, en dB (`-Infinity` : coupé, le défaut). */
  readonly lfeDb: Gain;
  /**
   * Replie le canal LFE de l'écoute dans les deux oreilles, à `db`, en
   * rampe (D5). Omis par défaut, comme dans la descente stéréo (ITU-R
   * BS.775-4, annexe 4, table 2 ; Web Audio §4.5). `db` est le gain appliqué
   * au canal LFE TEL QU'IL EST sur le master, le même à gauche et à droite,
   * sans filtre : 0 dB l'ajoute au niveau des autres canaux. Une chaîne
   * d'écoute restitue ce canal avec +10 dB de gain dans sa bande (BS.775-4) ;
   * un envoi LFE de la console part à −10 dB pour cette raison (D24) :
   * +10 dB ici rend donc ce gain de restitution. Retenu d'un mode d'écoute à
   * l'autre ; sans effet tant que l'écoute n'a pas de LFE. Un `GainNode` au
   * plus, posé à la première ouverture seulement.
   *
   * @throws MediaGraphError `unsupported` : `db` n'est ni un nombre fini ni `-Infinity`
   */
  lfe(db: Gain): void;
  /**
   * Le TÉMOIN « LFE non restitué » : l'écoute en service a un canal LFE, et
   * son repli est coupé — ce casque n'entend pas ce que le caisson joue.
   * Faux en stéréo, en mode `binaural`, et sur une disposition sans LFE.
   */
  readonly lfeUnrendered: boolean;
}

/** Une sortie à ouvrir ({@link IConsole.addOutput}). */
export type OutputSpec =
  | IStreamOutputSpec
  | IContextOutputSpec
  | ICardOutputSpec
  | IBinauralOutputSpec;

/**
 * Les options d'un mix-minus ({@link IConsole.createMixMinus}) ;
 * `destination` : un flux (le défaut) ou des canaux de la carte.
 */
export type MixMinusOptions = Omit<
  IStreamOutputSpec,
  "source" | "destination"
> & {
  readonly destination?:
    { readonly kind: "stream" } | ICardDestination | undefined;
};

/** Ce qu'on ouvre de la mesure d'une sortie. */
export interface IOutputMeterOptions {
  /** La sonie (EBU R 128, ITU-R BS.1770-4) avec le vumètre. Défaut : oui. */
  readonly loudness?: boolean | undefined;
  /**
   * Le témoin par canal. Défaut : oui pour un retour multicanal, non
   * ailleurs. Demandé sur le programme : huit canaux au moins, pour suivre
   * `listen` ; ceux que le mode n'a pas lisent `-Infinity`.
   */
  readonly channels?: boolean | undefined;
  /**
   * Poids des canaux de la sonie (cf `createLoudnessTap`). Défaut d'un
   * retour multicanal : ceux de sa disposition (ITU-R BS.1770-6, annexe 3, tableau 7).
   */
  readonly weights?: ArrayLike<number> | undefined;
  /** Fenêtre du vumètre, en échantillons (cf `createLevelTap`). */
  readonly fftSize?: number | undefined;
  /** Tampon de lecture du vumètre, à partager (cf `createLevelTap`). */
  readonly buffer?: Float32Array<ArrayBuffer> | undefined;
}

/**
 * La mesure d'une sortie : le vumètre (lectures sans allocation) et la sonie
 * de CE qui sort — après le retard, le fader et le mute. `remove()` la ferme
 * et rend ses nœuds.
 */
export interface IOutputMeter extends ILevelTap {
  /** Le témoin par canal ; `null` s'il n'est pas ouvert. `read` ne lit que L et R. */
  readonly channels: IChannelLevels | null;
  /** La sonie ; `null` si elle n'a pas été demandée. */
  readonly loudness: ILoudnessTap | null;
}

/**
 * Une sortie de la console (ADR D25) : une source, un format, un retard, un
 * fader et un mute en fondu (D5), une mesure, une destination.
 */
export interface IConsoleOutput {
  /** Celui donné à `addOutput`. */
  readonly id: string;
  /** Nom affiché. */
  readonly label: string;
  /** Ce qui sort. */
  readonly source: OutputSource;
  /** Où il va. */
  readonly destination: OutputDestination;
  /**
   * Le TÉMOIN du calage : vrai pour une sortie `context` (le programme, un
   * retour sur des canaux de la carte) — une seule horloge, à l'échantillon.
   * Faux pour un flux : joué par un autre appareil, il a un autre quartz et
   * quelques dizaines de ms de plus (ADR D25, décision 4). À afficher
   * (« non calé »).
   */
  readonly aligned: boolean;
  /** Ses canaux et leur sens ; celui de la sortie programme suit `listen`. */
  readonly format: OutputFormat;
  /** Canaux de ce qui sort. */
  readonly channels: number;
  /** Le retard demandé, en ms. */
  readonly delayMs: number;
  /**
   * Change le retard, arrondi à l'échantillon (entre deux, un `DelayNode`
   * interpole, donc filtre l'aigu). Aucun `DelayNode` à 0 ; au-delà, un
   * seul, neuf à chaque changement. Jamais de clic (D5) : la sortie se tait le temps de
   * vider l'ancienne ligne et de remplir la nouvelle (le retard lui-même),
   * puis revient en fondu. Hors temps réel : posé d'un coup.
   *
   * @throws MediaGraphError `unsupported` hors de 0 … `OUTPUT_DELAY_MAX_MS`
   */
  delay(ms: number): void;
  /** Le fader de la sortie, en dB (`-Infinity` : fermé). */
  readonly faderDb: Gain;
  /** Règle le niveau de cette seule sortie, en dB, en rampe. */
  fader(db: Gain): void;
  /** Coupée par `mute`. */
  readonly muted: boolean;
  /** Coupe cette seule sortie, en rampe. */
  mute(on: boolean): void;
  /**
   * Le point d'où dériver ce qui sort, APRÈS le retard (spectre,
   * enregistreur). STABLE : le même nœud tant que la sortie existe, quels
   * que soient les changements de retard et de mode d'écoute — une
   * dérivation posée dessus reste branchée. C'est un `GainNode` en
   * dérivation, posé à la première lecture seulement (aucun nœud tant que
   * personne ne le demande, aucun dans le chemin de la sortie). Quand ce
   * qui le nourrit change en plein son (retard ou mode du programme), il
   * descend, change d'amont et remonte en fondu (D5 : un creux de 8 τ,
   * jamais un saut). Une sortie `context` joue son fader et son mute sur son
   * câble vers la destination : ce point est pris juste avant eux. Retirée,
   * la sortie rend ce nœud.
   */
  readonly output: AudioNode;
  /**
   * Le flux d'une sortie `stream`. `null` pour une sortie `context`, et
   * quand le contexte n'en fabrique pas : un `OfflineAudioContext` n'a pas
   * de `createMediaStreamDestination`.
   */
  readonly stream: MediaStream | null;
  /** La mesure ouverte ; `null` : fermée (aucun nœud). */
  readonly meter: IOutputMeter | null;
  /**
   * Ouvre la mesure (ou rend celle qui est ouverte) : ses nœuds et le module
   * de la sonie ne sont chargés qu'ici.
   *
   * @throws MediaGraphError `unsupported` : la sonie est refusée par le
   *   contexte (rouvrir avec `loudness: false`) ; `unknown` : la sortie a
   *   été retirée entre-temps
   */
  openMeter(options?: IOutputMeterOptions): Promise<IOutputMeter>;
}

/** Un mix-minus : une sortie nourrie par les envois de N − 1 tranches. */
export interface IMixMinus extends IConsoleOutput {
  /** Le bus de départ et les tranches exclues, à jour. */
  readonly spec: IMixMinusSpec;
  /** Les tranches qui y entrent en ce moment. */
  readonly members: readonly string[];
  /**
   * Change les tranches exclues : celle qui part sort en fondu, celle qui
   * revient entre en fondu (D5).
   */
  exclude(ids: readonly string[]): void;
}

/**
 * Une console de mixage : des tranches, des sous-groupes, un master, des
 * envois, un solo et des sorties. Tout réglage glisse en rampe. Ouverte par
 * {@link createConsole}.
 */
export interface IConsole {
  /** Le graphe qu'elle câble ; y ajouter ses propres nœuds reste permis. */
  readonly graph: IAudioGraph;
  /** Le bus où tout arrive. */
  readonly master: IBus;
  /** Les sous-groupes, dans l'ordre d'ajout. */
  readonly groups: readonly IBus[];
  /** Le bus de solo : ce que la régie écoute tant qu'un solo est actif. */
  readonly soloBus: IBus;
  /** Ce que les haut-parleurs écoutent en ce moment. */
  readonly monitor: MonitorSource;
  /** Un solo est-il actif (tranche, sous-groupe ou auxiliaire) ? */
  readonly soloing: boolean;
  /** Où part le bus de solo : à la place du master, ou à part. */
  readonly soloRoute: SoloRoute;
  /** Change l'aiguillage du solo ; la régie suit, en fondu croisé. */
  setSoloRoute(route: SoloRoute): void;
  /** Où le solo des tranches prend son écoute : PFL (défaut) ou AFL. */
  readonly soloMode: SoloMode;
  /** Bascule PFL ⇄ AFL ; les solos en cours changent de prise, en fondu. */
  setSoloMode(mode: SoloMode): void;
  /** Sous-groupes et auxiliaires en solo (AFL). */
  readonly soloedGroups: readonly string[];
  /** Écoute AFL d'un sous-groupe ou d'un auxiliaire : après son fader, avant son mute. */
  soloGroup(id: string, on: boolean): void;
  /**
   * Écouter avant de prendre : une entrée qui n'est sur AUCUNE tranche (le
   * micro qu'on hésite à prendre) part sur le bus de solo, comme un PFL — la
   * régie (ou le casque, solo `separate`) l'entend, le programme ne voit
   * rien. Brute : ni gain, ni EQ. Un autre appel remplace l'écoute (fondu) ;
   * `null` l'arrête. L'entrée reste à l'appelant : il l'arrête après
   * `audition(null)`.
   *
   * @param options.layout - `mono` (défaut : une voix, sommée ½(G + D)) ou `stereo`
   */
  audition(
    input: SourceInput | null,
    options?: { layout?: "mono" | "stereo" },
  ): void;
  /** Une entrée est-elle en écoute (`audition`) ? */
  readonly auditioning: boolean;
  /** Les auxiliaires : des bus nourris par les envois, reliés à rien. */
  readonly auxes: readonly IBus[];
  /** Un auxiliaire de plus, relié à rien (on l'écoute en solo). */
  addAux(id: string, label?: string): IBus;
  /** Retire un auxiliaire et les envois qui le nourrissent. */
  removeAux(id: string): void;
  /** Les tranches, dans l'ordre d'ajout. */
  readonly channels: readonly IConsoleChannel[];
  /** Une tranche par son identifiant ; `null` : aucune. */
  channel(id: string): IConsoleChannel | null;
  /** Une source de plus, sur sa tranche, envoyée au master. */
  addChannel(id: string, spec: SourceSpec): IConsoleChannel;
  /** Retire la tranche, sa source et ses envois. */
  removeChannel(id: string): void;
  /** Un sous-groupe, relié au master. */
  addGroup(id: string, label?: string): IBus;
  /**
   * Les INSERTS de ce point (ADR `socle-et-kits.md`, § 3.2) : une tranche
   * (après son égaliseur, avant sa balance et son fader), ou un sous-groupe,
   * un auxiliaire, le master (après le fader, avant le mute). Un traitement
   * apporté par l'application s'y pose, se contourne et se retire sans clic.
   *
   * @throws MediaGraphError `unknown` : ni une tranche, ni un de ces bus
   */
  inserts(id: string): IInsertRack;
  /** Ce que les inserts retardent, et qui attend qui. */
  readonly delays: IInsertDelays;
  /** Les sorties (ADR D25), mix-minus compris. */
  readonly outputs: readonly IConsoleOutput[];
  /**
   * Le TÉMOIN des canaux de la carte : par canal de la sortie du contexte
   * (`destination.maxChannelCount` entrées), qui le tient — `monitor` pour
   * les canaux de l'écoute (`listen`), l'identifiant d'un retour, ou `null` :
   * libre. Un tableau neuf à chaque lecture : à lire sur un geste, pas par
   * image.
   */
  readonly cardChannels: readonly (string | null)[];
  /**
   * Ouvre une sortie (ADR D25) :
   *  - `destination: { kind: "stream" }` : un `MediaStream` qui copie un bus
   *    (`master`, un sous-groupe, un auxiliaire) ou porte un mix-minus
   *    (`source: { from, exclude }` ; cf {@link IConsole.createMixMinus}) ;
   *  - `destination: { kind: "context" }`, `source: "master"` : la sortie
   *    PROGRAMME, une seule à la fois. Elle prend le chemin du master vers la
   *    sortie du contexte audio et lui donne un retard, un fader, un mute et
   *    une mesure ; sans elle, le master y va tel quel. Un solo écouté sur
   *    les haut-parleurs la remplace le temps du solo, comme il remplace le
   *    master ;
   *  - `format: "binaural"`, `destination: { kind: "stream" }` : le casque
   *    de la régie ({@link IBinauralOutputSpec}), par enceintes virtuelles
   *    tant que le mode d'écoute est en enceintes. Coût fixe : un filtre
   *    stéréo par enceinte, aucun nœud par tranche.
   *
   * @throws MediaGraphError `unknown` (bus absent), `duplicate` (identifiant
   *   pris), `unsupported` (retard hors de 0 … `OUTPUT_DELAY_MAX_MS`, format
   *   d'un flux autre que mono ou stéréo, destination inconnue, sortie
   *   `context` d'une autre source que `master` ou en double, sortie
   *   `binaural` d'une autre source que `master` ou `monitor`, ou d'une
   *   console sans `spatial` ; retour multicanal d'un auxiliaire ou d'un
   *   mix-minus, ou d'un autre format que l'écoute en service ; retour sur un canal que la carte n'a pas,
   *   que l'écoute tient, ou qu'un autre retour tient)
   * @throws SpatialError `option` : sortie `binaural` sans filtres, ou mal
   *   formés
   */
  addOutput(id: string, spec: IBinauralOutputSpec): IBinauralOutput;
  addOutput(id: string, spec: OutputSpec): IConsoleOutput;
  /**
   * Un mix-minus en flux : les tranches de `spec.from`, sauf `spec.exclude`.
   * Comme `addOutput(id, { source: spec, destination: { kind: "stream" } })`,
   * typé {@link IMixMinus}.
   */
  createMixMinus(
    id: string,
    spec: IMixMinusSpec,
    options?: MixMinusOptions,
  ): IMixMinus;
  /**
   * Retire une sortie : son flux se tait, sa ligne à retard, sa mesure et ses
   * rendez-vous sont rendus. La sortie programme retirée, le master retrouve
   * son chemin direct, en fondu.
   */
  removeOutput(id: string): void;
  /** Le mode d'écoute en service (`stereo` au départ). */
  readonly listening: ListeningMode;
  /**
   * Change le mode d'écoute (D14) : creux du master et du bus de solo
   * (≈ 0,1 s, D5), étages de placement refaits, master et sous-groupes aux
   * canaux du mode ; chaque tranche garde sa place. Les sorties en flux et
   * l'écoute d'un sous-groupe passent par le repli stéréo (ITU-R BS.775) ;
   * le solo sort sur la paire stéréo de la disposition. Tout est vérifié
   * AVANT de rien toucher.
   *
   * @throws SpatialError `channels` si la sortie n'a pas les canaux du mode
   *   (aucun repli silencieux), ou un autre code si la disposition est fausse
   * @throws MediaGraphError `unsupported` : console sans `spatial`, mode autre
   *   que `stereo` ; prise du mode absente ou tenue par un retour ; retour
   *   multicanal ouvert
   */
  listen(mode: ListeningMode, options?: IListenOptions): void;
  /**
   * Ce que les haut-parleurs reçoivent du master : le master, ou au casque la
   * sortie de son décodeur (deux oreilles). Change à chaque `listen`, sans
   * événement : un vumètre ou une mesure de sonie posé dessus se repose
   * après chaque changement de mode.
   */
  readonly masterOutput: AudioNode;
  /**
   * Le brassage de sortie des enceintes (la baie de la régie) : `map[k]` est
   * le canal de la console qui sort sur le canal `k` de la sortie. Il vaut
   * en mode `speakers` dont la disposition a `map.length` canaux ;
   * ailleurs la sortie va droit (stéréo, casque). Posé au fond d'un creux des
   * haut-parleurs (D5), et seulement s'il change ce qui
   * est en service. `null` : aucun brassage. Sert à corriger un câblage
   * dont les canaux sont inversés (test des enceintes) sans toucher au
   * système. Retenu d'un mode à l'autre.
   *
   * @throws MediaGraphError `unsupported` : `map` n'est pas une permutation
   */
  speakerPatch(map: readonly number[] | null): void;
  /**
   * Le PATCH DE SORTIE de l'écoute (ADR D25) : `jacks[c]` est la prise de la
   * carte, comptée depuis 0, où sort le canal `c` — le sens de
   * `destination.channels` d'un retour (l'inverse de `speakerPatch`, sur
   * lequel il l'emporte). Un par mode : deux prises en stéréo et au casque,
   * six en 5.1, huit en 7.1. `mode` absent : celui en service ; un autre est
   * retenu, et vérifié par son `listen`. `null` : l'ordre standard. Posé
   * dans un creux des seuls haut-parleurs (D5) : les retours n'en entendent
   * rien.
   *
   * @throws MediaGraphError `unsupported` : prise absente, demandée deux
   *   fois ou tenue par un retour, mauvais nombre de prises — rien ne change
   */
  patch(jacks: readonly number[] | null, mode?: ListeningMode): void;
  /**
   * Le TÉMOIN du patch : vrai si l'écoute sort dans l'ordre standard (le
   * canal `c` sur la prise `c`). Faux : à afficher — « ordre non standard,
   * vérifiez le câblage ».
   */
  readonly patchStandard: boolean;
  /** Retire tout ce que la console a posé dans le graphe. */
  dispose(): void;
}

/** Un étage de nœuds du placement (fabriqué par le kit `spatial`). */
export interface IConsoleStage {
  /** Où entre le son. */
  readonly input: AudioNode;
  /** D'où il sort. */
  readonly output: AudioNode;
  /** Débranche ses nœuds. */
  disconnect(): void;
}

/**
 * Le placement que la console reçoit (`consolePlacement` de
 * `media/web/spatial`) : elle orchestre, il fabrique. Injecté pour qu'une
 * console qui ne place rien n'en paie pas le poids.
 */
export interface ISpatialKit {
  /** Canaux des BUS du mode (au casque, le bus de D22 : 18), disposition vérifiée (lève `SpatialError`). */
  channels(mode: ListeningMode, maxChannelCount: number): number;
  /** La balance d'un azimut. */
  pan(azimuth: number): number;
  /** Le gain d'une distance en mode stéréo (1 à la distance de référence). */
  gain(distance: number): number;
  /** La position suivante, bornée (`null` : depuis devant). */
  next(
    position: ISourcePosition | null,
    patch: Partial<ISourcePosition>,
  ): ISourcePosition;
  /** Le nom de l'étage qu'il faut (`""` : aucun nœud). */
  shape(
    kind: SourceKind,
    mode: ListeningMode,
    spec: IPlacementSpec,
  ): StageShape;
  /**
   * Fabrique l'étage que `shape` a nommé ; `null` : aucun nœud. `place` le
   * déplace en glissant, `lfe` règle son envoi LFE (dB).
   */
  stage(
    ctx: BaseAudioContext,
    kind: SourceKind,
    mode: ListeningMode,
    spec: IPlacementSpec,
  ):
    | (IConsoleStage & {
        place(position: ISourcePosition): void;
        lfe?(db: number): void;
      })
    | null;
  /**
   * Le décodeur binaural du master au casque (D22) ; lève `SpatialError`
   * `option` sans filtres, ou s'ils sont mal formés. `undefined` est
   * accepté exprès : la console n'importe pas `SpatialError` (elle reste
   * légère sans le kit), le refus vient du kit.
   */
  decoder(
    ctx: BaseAudioContext,
    filters: IBinauralFilters | undefined,
  ): IConsoleStage;
  /**
   * Les enceintes virtuelles d'un mode d'enceintes (D25) : ses canaux → les
   * deux oreilles. `null` hors d'un mode d'enceintes ; les filtres sont
   * vérifiés dans tous les cas (`SpatialError` `option`).
   */
  virtual(
    ctx: BaseAudioContext,
    mode: ListeningMode,
    filters: IBinauralFilters | undefined,
    lfeDb?: number,
  ): (IConsoleStage & { lfe?(db: number): void }) | null;
  /** Une stéréo vers la paire stéréo du mode (`null` : inutile). */
  route(ctx: BaseAudioContext, mode: ListeningMode): IConsoleStage | null;
  /** Vérifie les réglages d'une diffusion (lève `SpatialError` `option`). */
  check(matrix: IMatrixOptions | undefined, sampleRate: number): void;
  /** Le repli stéréo d'une source multicanale (écoutes, envois, rendu parallèle ; D21). */
  downmix(ctx: BaseAudioContext, layout: SpeakerLayoutName): IConsoleStage;
  /** Canaux d'une disposition nommée. */
  layoutChannels(layout: SpeakerLayoutName): number;
  /** Le canal central d'une disposition nommée (`-1` : aucun). */
  centre(layout: SpeakerLayoutName): number;
}

/** Ce qui accompagne un mode d'écoute. */
export interface IListenOptions {
  /**
   * Au casque, les filtres du décodeur binaural (D22 ; ceux de la tête
   * KU100 : `media/web/spatial/ku100`). Exigés en mode `binaural`.
   */
  readonly decoder?: IBinauralFilters | undefined;
}

/** Options de {@link createConsole}. */
export interface IConsoleOptions {
  /**
   * Fabrique des tranches : {@link createChannelStrip} par défaut. Lue à
   * chaque `addChannel` : une fonction qui en délègue à une autre peut
   * changer de fabrique en route (une banque WebAssembly prête plus tard).
   */
  readonly strips?: StripFactory | undefined;
  /**
   * Le placement (`consolePlacement` de `media/web/spatial`). Absent : la
   * console reste stéréo, `place`, `diffuse` et `listen` autre que `stereo`
   * lèvent `MediaGraphError` `unsupported`.
   */
  readonly spatial?: ISpatialKit | undefined;
}

/**
 * Fond du creux d'un changement de mode, en s : huit constantes de temps de
 * D5 (τ = 10 ms), ≈ −70 dB. La remontée prend ≈ 50 ms de plus.
 */
export const LISTEN_DIP_S = 8 * RAMP_TAU_S;

/** La sortie demandée est-elle le programme (le contexte, sans canaux choisis) ? */
const isProgram = (spec: OutputSpec): spec is IContextOutputSpec =>
  spec.destination.kind === "context" &&
  spec.destination.channels === undefined;
/** La sortie demandée est-elle binaurale ? */
const toEars = (spec: OutputSpec): spec is IBinauralOutputSpec =>
  "format" in spec && spec.format === "binaural";

/** Les formats d'une sortie en flux (RFC 7587 : stéréo au plus). */
const STREAM_FORMATS: ReadonlySet<string> = new Set<StreamFormat>([
  "mono",
  "stereo",
]);
/** Canaux d'une disposition nommée (ITU-R BS.775-4 ; BS.2051-3, système I). */
const countOf = (layout: SpeakerLayoutName): number =>
  layout === "5.1" ? 6 : 8;
/** Les prises de l'ordre standard : le canal `c` sort sur la prise `c`. */
const standard = (count: number): readonly number[] =>
  Array.from({ length: count }, (_, c) => c);
const STREAM: OutputDestination = Object.freeze({ kind: "stream" });
const CONTEXT: OutputDestination = Object.freeze({ kind: "context" });

/** Le plus grand nombre d'entrées d'un `ChannelMergerNode` (Web Audio §1.11) : la baie des retours. */
const CARD_CHANNELS_MAX = 32;

/** Un contexte qui sait faire un flux (temps réel) : celui du graphe. */
const streams = (ctx: BaseAudioContext): ctx is AudioContext =>
  "createMediaStreamDestination" in ctx;

/**
 * Ouvre une console sur un graphe : les bus master et solo naissent, le master
 * va aux haut-parleurs. Une seule par graphe.
 * ```ts
 * const engine = createAudioEngine(bus);
 * await engine.session.unlock(); // dans un geste
 * const graph = engine.graph;
 * if (graph !== null) {
 *   const mixer = createConsole(graph);
 *   const voice = mixer.addChannel("host", { kind: "voice", stream });
 *   voice.fader(-6);
 * }
 * ```
 */
export function createConsole(
  graph: IAudioGraph,
  options: IConsoleOptions = {},
): IConsole {
  const ctx = graph.context;
  const makeStrip = options.strips ?? createChannelStrip;
  const kit = options.spatial ?? null;
  let listening: ListeningMode = { mode: "stereo" };
  /** Un changement de mode de plus : les minuteurs d'un mode dépassé ne font rien. */
  let modeGeneration = 0;
  /** Canaux du master et des sous-groupes. */
  let busCount = 2;
  /** Le brassage de sortie demandé (`speakerPatch`) ; `null` : aucun. */
  let wantedPatch: readonly number[] | null = null;
  /** Le patch de sortie de chaque mode (`patch`), par mode écrit en JSON. */
  const patches = new Map<string, readonly number[]>();
  /** Un patch de plus : le rendez-vous d'un patch dépassé ne fait rien. */
  let patchGeneration = 0;
  /** Le mode que la destination porte, et ses canaux (posés au fond du creux). */
  let served: ListeningMode = listening;
  let modeChannels = 2;
  /** Les prises que l'écoute tient dans le graphe à cet instant. */
  let serving: readonly number[] = [0, 1];
  /** Canaux des bus du mode DEMANDÉ (`listening`), dès `listen`. */
  let listenChannels = 2;
  /** Les canaux de la carte tenus par des retours (D25, étape 3) : canal → sortie. */
  const cardTaken = new Map<number, string>();
  /** La baie des retours : un canal de la carte par entrée ; `null` sans retour. */
  let cardBay: ChannelMergerNode | null = null;
  /** Un de plus que le plus haut canal tenu par un retour (0 : aucun). */
  const cardTop = (): number => {
    let top = 0;
    for (const c of cardTaken.keys()) if (c >= top) top = c + 1;
    return top;
  };
  /** La destination telle qu'avant le premier mode d'enceintes. */
  let destination: {
    count: number;
    interpretation: ChannelInterpretation;
  } | null = null;
  /** Par tranche : préparer l'étage d'un mode (lève sans rien toucher), et le retirer. */
  const placers = new Map<
    string,
    { plan(mode: ListeningMode, force: boolean): () => void; drop(): void }
  >();
  /**
   * Le rendu stéréo parallèle (D14, choix 6) : le mix tel qu'il sonnerait en
   * mode stéréo, par les jumeaux stéréo des bus (`IBus.twin`). Ouvert hors
   * du mode stéréo, tant qu'une sortie en flux d'un bus de mix ou l'écoute
   * AFL d'un sous-groupe le demande.
   */
  let twinsOn = false;
  /** Une fermeture du rendu parallèle de plus : celle d'avant ne ferme rien. */
  let twinGeneration = 0;
  /** Par tranche : son entrée dans le rendu stéréo parallèle. */
  const twinners = new Map<
    string,
    { open(): void; close(): void; assign(busId: string, on: boolean): void }
  >();
  /** Le point AFL que le bus de solo écoute, par sous-groupe ou auxiliaire en solo. */
  const aflOuts = new Map<string, IOutlet>();
  let serial = 0;
  const unplaced = (): MediaGraphError =>
    new MediaGraphError(
      "unsupported",
      "placement : console créée sans `spatial` (media/web/spatial)",
    );
  /** Les tranches posées, pour leur rendre ce qu'elles occupent au retrait. */
  const strips = new Map<string, IChannelStrip>();
  /** Le son qui suit l'image des programmes protégés : son débranchement en attente est rendu au retrait. */
  const protectedAfvs = new Map<string, IAfv>();
  /** Les replis stéréo d'une tranche multicanale (D21), et ce qui les nourrit. */
  const folds = new Map<string, { from: AudioNode; stage: IConsoleStage }[]>();
  const master = graph.createBus(MASTER_BUS, "Master");
  const soloBus = graph.createBus(SOLO_BUS, "Solo");
  // Câble à gain (pas `fixed`) : c'est lui que le solo mène à zéro, en fondu.
  graph.connect(master, graph.speakers);
  /** Ce que la régie écoute du bus de solo : lui, ou son routage vers la paire stéréo. */
  let soloOut: IOutlet = soloBus;
  let soloStage: IConsoleStage | null = null;
  /** Ce que la régie écoute du master : lui, ou son décodeur binaural (D22). */
  let masterOut: IOutlet = master;
  let masterStage: IConsoleStage | null = null;
  /** Les filtres du décodeur en service (au casque). */
  let decoding: IBinauralFilters | null = null;
  const groups = new Map<string, IBus>();
  const auxes = new Map<string, IBus>();
  const channels = new Map<string, IConsoleChannel>();
  /** Par tranche : oublie ses envois vers un auxiliaire retiré. */
  const forget = new Map<string, (auxId: string) => void>();
  const soloedGroups = new Set<string>();
  /** Les inserts posés sur un point : le chemin du son, et celui du jumeau stéréo d'un bus de mix. */
  interface IPointInserts {
    readonly host: IInsertRackHost;
    /** Un bus de mix : son chemin suit les canaux du mode. */
    readonly main: IInsertPath | null;
    twin: IInsertPath | null;
  }
  const racks = new Map<string, IPointInserts>();
  /** Un bus qui change de canaux avec le mode d'écoute : le master, un sous-groupe. */
  const mixBus = (id: string): IBus | undefined =>
    id === MASTER_BUS ? master : groups.get(id);
  /** Rend les inserts d'un point qui s'en va, et ce qu'on a dit de son retard. */
  const dropInserts = (id: string): void => {
    racks.get(id)?.host.dispose();
    racks.delete(id);
    rules.live.delete(id);
    rules.returns.delete(id);
  };
  /** Qui attend qui (`IInsertDelays`) : lu par le rattrapage, une fois chargé. */
  const rules = {
    on: true,
    live: new Set<string>(),
    returns: new Map<string, string>(),
  };
  const delayWatchers = new Set<() => void>();
  let align: IAligner | null = null;
  /** Les câbles posés à la main (le rendu stéréo parallèle), comme ceux du graphe. */
  const ties = new Map<
    AudioNode,
    { owner: string; point: string; to: IInlet; dest: AudioNode }
  >();
  const tie = (from: AudioNode, owner: string, bus: string, to: IInlet) => {
    const dest = align?.landing(owner, bus, to) ?? to.input;
    from.connect(dest);
    ties.set(from, { owner, point: bus, to, dest });
  };
  const untie = (from: AudioNode): void => {
    ties.delete(from);
    from.disconnect();
  };
  /** Le code des inserts, et ce qui fait attendre les autres chemins. */
  const loadRack = async (
    id: string,
    check: () => void,
    spliced: () => void,
  ): Promise<IInsertRackHost> => {
    const { createAligner, createInsertRack } = await import("./inserts").catch(
      (error: unknown) => {
        throw refused(`inserts non chargés : ${String(error)}`);
      },
    );
    if (align === null) {
      const a = createAligner({
        context: ctx,
        realtime,
        rules,
        wires: () => graph.wires,
        sums: (to) =>
          to === MASTER_BUS ||
          to === SOLO_BUS ||
          groups.has(to) ||
          auxes.has(to) ||
          minus.has(to),
        relay() {
          graph.follow(a);
          for (const [from, t] of ties) {
            const dest = a.landing(t.owner, t.point, t.to);
            if (dest === t.dest) continue;
            from.connect(dest);
            from.disconnect(t.dest);
            t.dest = dest;
          }
        },
        atTime: (due, act) => {
          atTime(() => align === a, due, act);
        },
        tell: tellDelays,
      });
      align = a;
    }
    return createInsertRack(ctx, check, spliced, align, id);
  };
  const tellDelays = (): void => {
    for (const run of delayWatchers) run();
  };
  /** Un réglage de plus : les chemins se remettent d'accord. */
  const ruled = (): void => {
    align?.changed();
    tellDelays();
  };
  const reached = (id: string): number => align?.out(id) ?? 0;
  const delays: IInsertDelays = {
    get on() {
      return rules.on;
    },
    enable(on) {
      rules.on = on;
      ruled();
    },
    get live() {
      return [...rules.live];
    },
    setLive(id, on) {
      if (!channels.has(id)) throw missing(id);
      if (on) rules.live.add(id);
      else rules.live.delete(id);
      ruled();
    },
    returnOf(id, auxId) {
      if (!channels.has(id)) throw missing(id);
      if (auxId === null) rules.returns.delete(id);
      else if (!auxes.has(auxId)) throw missing(auxId);
      else rules.returns.set(id, auxId);
      ruled();
    },
    at(id) {
      const output = outputs.get(id)?.output;
      if (output === undefined) return reached(id);
      const { source } = output;
      const from =
        typeof source !== "string"
          ? id
          : source === MONITOR_SOURCE
            ? MASTER_BUS
            : source;
      return reached(from) + output.delayMs / 1000;
    },
    onChange(run) {
      delayWatchers.add(run);
      return () => {
        delayWatchers.delete(run);
      };
    },
  };
  const missing = (id: string): MediaGraphError =>
    new MediaGraphError("unknown", `« ${id} » inconnu`);
  let monitor: MonitorSource = "master";
  let soloing = false;
  /** L'écoute avant de prendre (`audition`). */
  let auditioned: { raw: AudioNode; sum: GainNode; outlet: IOutlet } | null =
    null;
  let auditions = 0;
  let soloRoute: SoloRoute = "speakers";
  let soloMode: SoloMode = "pfl";
  /** Les deux prises d'écoute de chaque tranche. */
  const taps = new Map<string, Record<SoloMode, IOutlet>>();
  /** La prise post-fader de chaque tranche (après le fader et le mute). */
  const posts = new Map<string, IOutlet>();
  /** Les sorties en flux, et ce qu'il faut défaire pour les retirer. */
  const outputs = new Map<
    string,
    {
      output: IConsoleOutput;
      close: () => void;
      retarget?: () => void;
      /** Une sortie binaurale : prépare son étage pour `mode` (sans rien toucher), et rend de quoi le poser. */
      remode?: (mode: ListeningMode) => () => void;
      /** Une sortie binaurale `monitor` : le solo a commencé ou fini. */
      follow?: () => void;
      /** Un retour multicanal : il a le format de l'écoute, qui ne change plus. */
      locked?: boolean;
    }
  >();
  /**
   * Une détection de parole qui commande : ses voix, et combien de tranches
   * elle baisse. Clé : les voix triées et l'enveloppe.
   */
  interface IDucker {
    key: string;
    node: AudioWorkletNode;
    /** L'enveloppe en service (clé de comparaison). */
    envelope: string;
    /** Les sorties des voix branchées sur sa détection. */
    inputs: Map<string, AudioNode>;
    users: number;
  }
  const duckers = new Map<string, IDucker>();
  /** Le ducking de chaque tranche `music` : son gain, l'échelle qui le mène, sa commande. */
  interface IDuck {
    gain: GainNode;
    scale: GainNode | null;
    /** La table de la courbe `db`, entre la présence et l'échelle. */
    shape: WaveShaperNode | null;
    ducker: IDucker | null;
    /** Le dernier appel à `duck()` : un chargement dépassé n'est pas appliqué. */
    generation: number;
  }
  const ducks = new Map<string, IDuck>();
  /** Le temps d'un fondu, avant de débrancher (comme le graphe). */
  const FADE_MS = RAMP_TAU_S * 8 * 1000;
  const realtime =
    typeof AudioContext !== "undefined" && ctx instanceof AudioContext;
  /** Après le fondu, en temps réel ; hors ligne, le nœud reste, à zéro. */
  const afterFade = (act: () => void): void => {
    if (realtime) setTimeout(act, FADE_MS);
  };
  /** Les rendez-vous qui attendent la reprise d'un contexte suspendu. */
  const sleepers = new Set<() => void>();
  const wake = (): void => {
    ctx.removeEventListener("statechange", wake);
    const due = [...sleepers];
    sleepers.clear();
    for (const f of due) f();
  };
  /**
   * Un rendez-vous sur l'horloge AUDIO, tant que `alive()` : le minuteur du
   * mur se réarme tant que le rendu n'y est pas (rendu en retard sur le
   * mur) ; un contexte suspendu (avant le premier geste) n'a plus d'horloge,
   * le rendez-vous attend sa reprise (`statechange`), sans minuteur.
   * `dispose()` ou un contexte fermé l'annulent.
   */
  const atTime = (alive: () => boolean, due: number, act: () => void): void => {
    const check = (): void => {
      if (!alive() || ctx.state === "closed") return;
      if (ctx.state === "suspended") {
        if (sleepers.size === 0) ctx.addEventListener("statechange", wake);
        sleepers.add(check);
        return;
      }
      const left = due - ctx.currentTime;
      // Plancher : une horloge qui avance par blocs ne fait pas tourner le mur.
      if (left > 0.001) setTimeout(check, Math.max(left * 1000, 10));
      else act();
    };
    check();
  };
  /** {@link atTime} pour le mode `gen` : un mode plus récent l'annule. */
  const atAudio = (gen: number, due: number, act: () => void): void => {
    atTime(() => gen === modeGeneration, due, act);
  };
  /** Débranche `from` de `to`, s'ils l'étaient encore. */
  const unplug = (from: AudioNode, to: AudioNode): void => {
    try {
      from.disconnect(to);
    } catch {
      // Déjà débranchés (la tranche a été retirée entre-temps).
    }
  };

  const acquireDucker = (spec: IDuckingSpec): IDucker => {
    const envelope = {
      attackMs: spec.attackMs ?? 150,
      releaseMs: spec.releaseMs ?? 800,
      holdMs: spec.holdMs ?? 400,
    };
    const signature = JSON.stringify(envelope);
    // ES2022 (lib du paquet) : `toSorted` (ES2023) n'existe pas ; trié sur une copie.
    // oxlint-disable-next-line unicorn/no-array-sort -- `toSorted` est ES2023, hors de la lib ES2022 du paquet
    const by = [...new Set(spec.by)].sort();
    const key = by.join(",");
    const known = duckers.get(key);
    if (known !== undefined) {
      known.users++;
      if (known.envelope !== signature) {
        known.envelope = signature;
        // À chaud : la détection garde son état (« parle », présence).
        // Un `MessagePort` n'a pas d'origine cible (ce n'est pas `window.postMessage`).
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- un `MessagePort` n'a pas d'origine cible
        known.node.port.postMessage({ configure: envelope });
      }
      return known;
    }
    const node = createVoiceActivityNode(ctx, envelope, 1);
    const inputs = new Map<string, AudioNode>();
    for (const id of by) {
      const post = posts.get(id);
      if (post === undefined) continue;
      post.output.connect(node);
      inputs.set(id, post.output);
    }
    const ducker: IDucker = {
      key,
      node,
      envelope: signature,
      inputs,
      users: 1,
    };
    duckers.set(key, ducker);
    return ducker;
  };

  /**
   * La table de la courbe `db` : présence p (0 à 1) → q = (g^p − 1) / (g − 1),
   * si bien que 1 + q × (g − 1) = g^p — une rampe droite en décibels. Les
   * entrées négatives (jamais produites) rendent 0.
   */
  const dbCurve = (c: BaseAudioContext, g: number): WaveShaperNode => {
    const n = 2049;
    const curve = new Float32Array(n);
    const half = (n - 1) / 2;
    for (let i = 0; i < n; i++) {
      const p = Math.max(0, (i - half) / half);
      curve[i] = (g ** p - 1) / (g - 1);
    }
    const shape = c.createWaveShaper();
    shape.curve = curve;
    return shape;
  };

  const releaseDucker = (ducker: IDucker): void => {
    ducker.users--;
    if (ducker.users > 0) return;
    duckers.delete(ducker.key);
    afterFade(() => {
      for (const output of ducker.inputs.values()) unplug(output, ducker.node);
      ducker.node.disconnect();
      // Le calcul s'arrête, le nœud peut être libéré (avant de fermer le port).
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- un `MessagePort` n'a pas d'origine cible
      ducker.node.port.postMessage("stop");
      ducker.node.port.close();
    });
  };

  /** Rend la tranche à 1, en fondu, et lâche sa commande. */
  const releaseDuck = (duck: IDuck): void => {
    const { scale, shape, ducker } = duck;
    duck.scale = null;
    duck.shape = null;
    duck.ducker = null;
    if (scale !== null) {
      rampTo(ctx, scale.gain, 0);
      afterFade(() => {
        scale.disconnect();
        shape?.disconnect();
      });
    }
    if (ducker !== null) releaseDucker(ducker);
  };

  const minus = new Map<
    string,
    { spec: IMixMinusSpec; bus: IBus; members: Set<string> }
  >();

  /** La tranche arrive-t-elle à ce bus ? Au master : par lui ou par un sous-groupe. */
  const reaches = (c: IConsoleChannel, from: string): boolean =>
    from === MASTER_BUS
      ? c.state.assigned.length > 0
      : c.state.assigned.includes(from);

  /**
   * Remet chaque mix-minus d'accord avec les affectations : une tranche qui
   * rejoint `from` y entre, une qui le quitte en sort — en fondu, par les
   * câbles du graphe (D5).
   */
  const refreshMinus = (): void => {
    for (const mm of minus.values()) {
      const target = new Set(
        [...channels.values()]
          .filter(
            (c) => reaches(c, mm.spec.from) && !mm.spec.exclude.includes(c.id),
          )
          .map((c) => c.id),
      );
      for (const id of target) {
        const post = posts.get(id);
        if (post === undefined || mm.members.has(id)) continue;
        graph.connect(post, mm.bus);
        mm.members.add(id);
      }
      // Retirer d'un `Set` pendant son parcours est défini : l'itérateur suit.
      for (const id of mm.members) {
        if (target.has(id)) continue;
        const post = posts.get(id);
        if (post !== undefined) graph.disconnect(post, mm.bus);
        mm.members.delete(id);
      }
    }
  };

  const refused = (message: string): MediaGraphError =>
    new MediaGraphError("unsupported", message);
  /** Le retard demandé, vérifié : un nombre de 0 à `OUTPUT_DELAY_MAX_MS`. */
  const delayOf = (ms: number | undefined): number => {
    const d = ms ?? 0;
    if (typeof d !== "number" || !(d >= 0 && d <= OUTPUT_DELAY_MAX_MS))
      throw refused(
        `retard d'une sortie : de 0 à ${OUTPUT_DELAY_MAX_MS} ms, pas « ${String(ms)} »`,
      );
    return d;
  };
  /**
   * Le retard `ms` en échantillons ENTIERS du contexte : entre deux
   * échantillons, un `DelayNode` interpole, donc filtre l'aigu. 0 : aucune
   * ligne à poser.
   */
  const delayFrames = (ms: number): number =>
    Math.round((ms / 1000) * ctx.sampleRate);
  /**
   * Une ligne à retard neuve (vide), réglée une fois pour toutes : sa mémoire
   * est celle de SON retard (plus un bloc de rendu), pas celle du plus long.
   */
  const delayLine = (frames: number): DelayNode => {
    const line = ctx.createDelay((frames + 128) / ctx.sampleRate);
    line.delayTime.value = frames / ctx.sampleRate;
    return line;
  };

  /** La mesure d'une sortie, fermée tant qu'on ne l'ouvre pas. */
  interface IOutputMetering {
    readonly meter: IOutputMeter | null;
    open(options?: IOutputMeterOptions): Promise<IOutputMeter>;
    /** Le point mesuré a changé (retard, mode d'écoute). */
    feed(from: AudioNode): void;
    /** Le niveau que la mesure applique (une sortie `context`), en rampe. */
    level(gain: number): void;
    /** Ferme la mesure, pour de bon si `gone` (sortie retirée). */
    close(gone?: boolean): void;
  }
  /**
   * La mesure de ce qui sort par `from()`. Fermée, elle ne pose RIEN. Ouverte,
   * un `GainNode` la précède : il garde le vumètre et la sonie (son intégrée)
   * quand le point mesuré change, et rejoue le fader et le mute d'une sortie
   * `context`, qui se jouent sur un câble (`gain()`).
   */
  const metering = (
    from: () => AudioNode,
    gain: () => number,
    layout: SpeakerLayoutName | null = null,
  ): IOutputMetering => {
    let input: GainNode | null = null;
    let fed: AudioNode | null = null;
    let level: ILevelTap | null = null;
    let loudness: ILoudnessTap | null = null;
    let each: IChannelLevels | null = null;
    let meter: IOutputMeter | null = null;
    let opening: Promise<IOutputMeter> | null = null;
    let gone = false;
    const close = (forGood = false): void => {
      gone ||= forGood;
      level?.remove();
      loudness?.remove();
      each?.remove();
      if (input !== null) {
        if (fed !== null) unplug(fed, input);
        input.disconnect();
      }
      input = null;
      fed = null;
      level = null;
      loudness = null;
      each = null;
      meter = null;
      opening = null;
    };
    const open = async (asked: IOutputMeterOptions): Promise<IOutputMeter> => {
      const node = ctx.createGain();
      node.gain.value = gain();
      input = node;
      fed = from();
      fed.connect(node);
      const tap = createLevelTap(ctx, node, asked.fftSize, asked.buffer);
      level = tap;
      let lufs: ILoudnessTap | null = null;
      let weights = asked.weights;
      if (asked.channels ?? layout !== null) {
        const kitOf = await import("../engine/taps/ChannelLevels").catch(
          (error: unknown) => {
            if (input === node) close();
            throw refused(`mesure par canal non chargée : ${String(error)}`);
          },
        );
        if (layout !== null) weights ??= kitOf.loudnessWeights(layout);
        if (input === node)
          each = kitOf.createChannelLevels(
            ctx,
            node,
            layout === null
              ? Math.max(8, Math.min(modeChannels, CARD_CHANNELS_MAX))
              : countOf(layout),
            asked.fftSize,
            asked.buffer,
          );
      }
      if (asked.loudness !== false && input === node)
        try {
          lufs = await createLoudnessTap(ctx, node, weights);
        } catch (error) {
          if (input === node) close();
          throw refused(
            `sonie refusée par ce contexte : ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      // Fermée (ou la sortie retirée) pendant le chargement : rien ne reste.
      if (input !== node) {
        lufs?.remove();
        throw new MediaGraphError(
          "unknown",
          "mesure fermée pendant son ouverture",
        );
      }
      loudness = lufs;
      meter = {
        read(out) {
          tap.read(out);
        },
        readPeak(out) {
          tap.readPeak(out);
        },
        loudness: lufs,
        channels: each,
        remove: close,
      };
      return meter;
    };
    return {
      get meter() {
        return meter;
      },
      open(asked = {}) {
        if (gone)
          return Promise.reject(
            new MediaGraphError("unknown", "sortie retirée"),
          );
        opening ??= open(asked);
        return opening;
      },
      feed(node) {
        if (input === null || node === fed) return;
        if (fed !== null) unplug(fed, input);
        fed = node;
        node.connect(input);
      },
      level(g) {
        if (input !== null) rampTo(ctx, input.gain, g);
      },
      close,
    };
  };
  const unity = (): number => 1;

  /** Le point de sortie stable d'une sortie ({@link IConsoleOutput.output}). */
  interface IOutputPoint {
    readonly node: AudioNode;
    /** Ce qui sort a changé de nœud ; `silent` : rien n'y sonne à cet instant. */
    feed(silent: boolean): void;
    close(): void;
  }
  /**
   * Le point STABLE d'où dériver ce qui sort par `from()` : un `GainNode`
   * en dérivation (jamais dans le chemin de la sortie), posé seulement quand
   * on le demande, et qui reste le même nœud quand le retard ou le mode
   * d'écoute changent ce qui le nourrit. Le changement est un fondu (D5) :
   * le point descend (8 τ), change d'amont, remonte — jamais un saut d'une
   * ligne à retard à l'autre ; quand rien ne sonne, d'un coup.
   */
  const pointOf = (from: () => AudioNode): IOutputPoint => {
    let node: GainNode | null = null;
    let fed: AudioNode | null = null;
    let moving = false;
    let closed = false;
    const posed = (): boolean => node !== null;
    const plug = (): void => {
      if (node === null) return;
      const next = from();
      if (next !== fed) {
        if (fed !== null) unplug(fed, node);
        fed = next;
        next.connect(node);
      }
      if (moving) rampTo(ctx, node.gain, 1);
      moving = false;
    };
    return {
      get node() {
        if (closed) return from();
        if (node === null) {
          node = ctx.createGain();
          fed = from();
          fed.connect(node);
        }
        return node;
      },
      feed(silent) {
        // Un fondu en cours prendra l'amont du moment : le dernier vaut.
        if (node === null || moving || from() === fed) return;
        if (silent || !realtime) {
          plug();
          return;
        }
        moving = true;
        rampTo(ctx, node.gain, 0);
        atTime(posed, ctx.currentTime + FADE_MS / 1000, plug);
      },
      close() {
        closed = true;
        if (node !== null) {
          if (fed !== null) unplug(fed, node);
          node.disconnect();
        }
        node = null;
        fed = null;
      },
    };
  };

  /**
   * Ouvre une sortie en flux : un bus (sa somme, son fader, son mute), sa
   * ligne à retard s'il y en a un, puis son flux. Mixage des canaux
   * « speakers » : une sortie mono reçoit (G + D) / 2, comme le prévoit Web
   * Audio.
   */
  const openStream = (
    id: string,
    source: OutputSource,
    asked: {
      readonly label?: string | undefined;
      readonly format?: OutputFormat | undefined;
      readonly delayMs?: number | undefined;
      readonly faderDb?: Gain | undefined;
      readonly muted?: boolean | undefined;
    },
    ears = false,
    card?: readonly number[],
  ): { output: IConsoleOutput; bus: IBus } => {
    const format: OutputFormat = ears ? "binaural" : (asked.format ?? "mono");
    const layout =
      card !== undefined && (format === "5.1" || format === "7.1")
        ? format
        : null;
    if (!ears && layout === null && !STREAM_FORMATS.has(format))
      throw refused(
        card === undefined
          ? `format « ${format} » : une sortie en flux est mono ou stéréo (RFC 7587)`
          : `format « ${format} » : un retour sur la carte est mono, stéréo, 5.1 ou 7.1`,
      );
    if (layout !== null) {
      // Seuls les bus de mix ont les canaux de l'écoute.
      if (typeof source !== "string" || auxes.has(source))
        throw refused(`retour ${layout} : du master ou d'un sous-groupe`);
      if (listening.mode !== "speakers" || listening.layout !== layout)
        throw refused(
          `retour ${layout} : l'écoute en service n'est pas en ${layout}`,
        );
    }
    let wanted = delayOf(asked.delayMs);
    const label = asked.label ?? id;
    const count =
      layout === null ? (format === "mono" ? 1 : 2) : countOf(layout);
    // Vérifié d'abord : un refus ne laisse rien dans le graphe. (Une copie :
    // changer le tableau passé ne change pas les canaux tenus.)
    if (card !== undefined) checkCard(id, count, card);
    const pick = card === undefined ? null : Object.freeze([...card]);
    const bus = graph.createBus(id, label, asked);
    // Avant tout câble : un bus naît stéréo, et replierait un 5.1.
    if (layout !== null) bus.setChannels(count);
    // Seul un contexte qui sait faire un flux en fait un (comme le graphe).
    const flow =
      card === undefined && streams(ctx)
        ? ctx.createMediaStreamDestination()
        : null;
    if (flow !== null) {
      flow.channelCount = count;
      flow.channelCountMode = "explicit";
      flow.channelInterpretation = "speakers";
    }
    const taken = pick === null ? null : takeCard(id, pick);
    /** Là où finit la sortie : le flux, ou l'entrée de ses canaux de la carte. */
    const node: AudioNode | null = taken?.input ?? flow;
    const where: OutputDestination =
      pick === null
        ? STREAM
        : Object.freeze({ kind: "context", channels: pick });
    /** Le retard posé (−1 : rien encore), et sa ligne (aucune à 0). */
    let posed = -1;
    let line: DelayNode | null = null;
    let muted = bus.muted;
    /** Le bus est tenu coupé le temps de changer de ligne. */
    let holding = false;
    let gone = false;
    const tail = (): AudioNode => line ?? bus.output;
    const meter = metering(tail, unity, layout);
    const point = pointOf(tail);
    /** Pose le retard `ms`, d'un coup : à faire quand ce qui sort est muet. */
    const pose = (ms: number): void => {
      if (line !== null) {
        unplug(bus.output, line);
        line.disconnect();
      } else if (node !== null && posed === 0) unplug(bus.output, node);
      posed = ms;
      const frames = delayFrames(ms);
      line = frames > 0 ? delayLine(frames) : null;
      if (line !== null) bus.output.connect(line);
      if (node !== null) tail().connect(node);
      meter.feed(tail());
      // Posé quand ce qui sort est muet : le point change d'amont d'un coup.
      point.feed(true);
    };
    pose(wanted);
    const alive = (): boolean => !gone;
    const settle = (): void => {
      holding = false;
      if (wanted !== posed) pose(wanted);
      bus.mute(muted);
    };
    const output: IConsoleOutput = {
      id,
      label,
      source,
      destination: where,
      aligned: card !== undefined,
      format,
      channels: count,
      stream: flow?.stream ?? null,
      get delayMs() {
        return wanted;
      },
      delay(ms) {
        wanted = delayOf(ms);
        if (gone || holding || wanted === posed) return;
        if (!realtime) {
          pose(wanted);
          return;
        }
        // Le bus se tait (8 τ), l'ancienne ligne se vide (son retard), puis
        // la nouvelle est posée, vide, et le bus revient : ce qui sort ne
        // porte jamais un saut. Un minuteur en retard allonge le silence,
        // rien d'autre ; un autre réglage d'ici là : le dernier vaut.
        holding = true;
        bus.mute(true);
        atTime(alive, ctx.currentTime + (FADE_MS + posed) / 1000, settle);
      },
      get faderDb() {
        return bus.faderDb;
      },
      fader(db) {
        bus.fader(db);
      },
      get muted() {
        return muted;
      },
      mute(on) {
        muted = on;
        if (!holding) bus.mute(on);
      },
      get output() {
        return point.node;
      },
      get meter() {
        return meter.meter;
      },
      openMeter(how) {
        return meter.open(how);
      },
    };
    outputs.set(id, {
      output,
      locked: layout !== null,
      close: () => {
        gone = true;
        meter.close(true);
        point.close();
        line?.disconnect();
        flow?.disconnect();
        taken?.release();
        graph.removeBus(id);
      },
    });
    return { output, bus };
  };

  /** Un mix-minus : une sortie en flux nourrie par les envois de N − 1 tranches. */
  const openMinus = (
    id: string,
    spec: IMixMinusSpec,
    asked: Omit<MixMinusOptions, "format"> & {
      readonly format?: CardFormat | undefined;
    },
  ): IMixMinus => {
    busOf(spec.from);
    const { output: o, bus } = openStream(
      id,
      spec,
      asked,
      false,
      asked.destination?.kind === "context"
        ? asked.destination.channels
        : undefined,
    );
    const mm = {
      spec: { from: spec.from, exclude: [...spec.exclude] },
      bus,
      members: new Set<string>(),
    };
    minus.set(id, mm);
    refreshMinus();
    const output: IMixMinus = {
      id,
      label: o.label,
      destination: o.destination,
      aligned: o.aligned,
      format: o.format,
      channels: o.channels,
      stream: o.stream,
      get source() {
        return mm.spec;
      },
      get spec() {
        return mm.spec;
      },
      get members() {
        return [...mm.members];
      },
      exclude(ids) {
        mm.spec = { from: mm.spec.from, exclude: [...ids] };
        refreshMinus();
      },
      get delayMs() {
        return o.delayMs;
      },
      delay(ms) {
        o.delay(ms);
      },
      get faderDb() {
        return o.faderDb;
      },
      fader(db) {
        o.fader(db);
      },
      get muted() {
        return o.muted;
      },
      mute(on) {
        o.mute(on);
      },
      get output() {
        return o.output;
      },
      get meter() {
        return o.meter;
      },
      openMeter(how) {
        return o.openMeter(how);
      },
    };
    const entry = outputs.get(id);
    if (entry !== undefined) entry.output = output;
    return output;
  };

  /**
   * Ouvre une sortie BINAURALE (D25, décision 2) : une sortie en flux à deux
   * canaux, nourrie par le master rendu aux deux oreilles — ses enceintes
   * virtuelles en mode d'enceintes (un étage du kit, posé UNE fois derrière
   * le master : aucun nœud par tranche), le master tel quel en stéréo, ce
   * que rend son décodeur au casque. Source `monitor` : le bus de solo
   * (stéréo, sans filtre : au centre de la tête) remplace le master tant
   * qu'un solo est actif, en fondu croisé (D5).
   */
  const openEars = (id: string, spec: IBinauralOutputSpec): IBinauralOutput => {
    if (kit === null) throw unplaced();
    const placement = kit;
    // Une chaîne quelconque : un appelant sans types peut tout donner.
    const source: string = spec.source;
    const monitored = source === MONITOR_SOURCE;
    if (!monitored && source !== MASTER_BUS)
      throw refused(
        "une sortie `binaural` rend `master` ou `monitor` (l'écoute de la régie)",
      );
    const filters = spec.decoder ?? decoding ?? undefined;
    /** Le niveau du repli du LFE, vérifié : un nombre fini, ou coupé. */
    const lfeOf = (db: Gain): Gain => {
      if (typeof db !== "number" || Number.isNaN(db) || db === Infinity)
        throw refused(`repli du LFE : un niveau en dB, pas « ${String(db)} »`);
      return db;
    };
    let lfeDb = lfeOf(spec.lfeDb ?? -Infinity);
    // Vérifié et fabriqué d'abord : un refus ne laisse rien dans le graphe.
    let stage = placement.virtual(ctx, listening, filters, lfeDb);
    let opened: { output: IConsoleOutput; bus: IBus };
    try {
      opened = openStream(
        id,
        spec.source,
        spec,
        true,
        spec.destination.kind === "context"
          ? spec.destination.channels
          : undefined,
      );
    } catch (error) {
      stage?.disconnect();
      throw error;
    }
    const { output, bus } = opened;
    const name = `${id}:enceintes`;
    /** Ce que la sortie écoute du master, dans le mode en service. */
    let from = staged(name, master.output, stage, masterOut);
    /** Le bus de solo a pris la place du master. */
    let solo = monitored && soloing;
    graph.connect(solo ? soloBus : from, bus);
    const o = output;
    const ears: IBinauralOutput = {
      id,
      label: o.label,
      source: o.source,
      destination: o.destination,
      aligned: o.aligned,
      format: o.format,
      channels: o.channels,
      stream: o.stream,
      get delayMs() {
        return o.delayMs;
      },
      delay(ms) {
        o.delay(ms);
      },
      get faderDb() {
        return o.faderDb;
      },
      fader(db) {
        o.fader(db);
      },
      get muted() {
        return o.muted;
      },
      mute(on) {
        o.mute(on);
      },
      get output() {
        return o.output;
      },
      get meter() {
        return o.meter;
      },
      openMeter(how) {
        return o.openMeter(how);
      },
      get lfeDb() {
        return lfeDb;
      },
      lfe(db) {
        lfeDb = lfeOf(db);
        stage?.lfe?.(lfeDb);
      },
      get lfeUnrendered() {
        // Seul l'étage d'une disposition qui a un LFE a ce réglage.
        return stage?.lfe !== undefined && lfeDb === -Infinity;
      },
    };
    const entry = outputs.get(id);
    if (entry === undefined) return ears;
    entry.output = ears;
    const close = entry.close;
    entry.close = (): void => {
      close();
      unstage(from, master.output, stage);
    };
    entry.remode = (mode) => {
      const next = placement.virtual(ctx, mode, filters, lfeDb);
      return (): void => {
        const was = from;
        const old = stage;
        stage = next;
        from = staged(name, master.output, next, masterOut);
        if (was.id === from.id) return;
        // Le nouveau câble monte au fond du creux du master, comme son
        // décodeur : avant, le master porte encore l'ancien format.
        if (!solo) swap(was, from, [bus], LISTEN_DIP_S);
        retire(was, master.output, old);
      };
    };
    if (monitored)
      entry.follow = (): void => {
        if (solo === soloing) return;
        solo = soloing;
        if (solo) swap(from, soloBus, [bus]);
        else swap(soloBus, from, [bus]);
      };
    return ears;
  };

  /** La sortie programme en service (D25) : elle porte le master vers la sortie du contexte. */
  interface IProgram {
    readonly id: string;
    delayMs: number;
    /** Le niveau de son câble vers la destination : son fader, ou `-Infinity` coupée. */
    db: Gain;
    readonly meter: IOutputMetering;
    readonly point: IOutputPoint;
  }
  let program: IProgram | null = null;
  /** Ce que la régie écoute du master : `masterOut`, ou la ligne à retard du programme. */
  let heard: IOutlet = master;
  let heardLine: { readonly line: DelayNode; readonly feed: AudioNode } | null =
    null;
  /** L'instant où la ligne à retard du programme rend ce qu'elle a reçu. */
  let heardAt = 0;
  /** Le master (par sa sortie programme, s'il y en a une) vers les haut-parleurs, à son niveau. */
  const toSpeakers = (delayS: number): void => {
    graph.connect(heard, graph.speakers, {
      gainDb: program?.db ?? 0,
      delayS,
    });
  };
  /** Ce qu'il reste à attendre avant que la ligne à retard du programme soit pleine. */
  const heardIn = (): number => Math.max(0, heardAt - ctx.currentTime);
  /**
   * Refait ce que la régie écoute du master, quand `masterOut` ou le retard
   * du programme change : une ligne à retard NEUVE s'il en faut une, et un
   * fondu croisé de l'ancien câble au nouveau (D5), qui monte `riseS`
   * secondes plus tard, une fois la ligne pleine — elle est vide jusque-là.
   */
  const rehear = (riseS = 0): void => {
    const was = heard;
    const old = heardLine;
    const frames = delayFrames(program?.delayMs ?? 0);
    const wait = riseS + frames / ctx.sampleRate;
    if (program !== null && frames > 0) {
      const line = delayLine(frames);
      masterOut.output.connect(line);
      heardLine = { line, feed: masterOut.output };
      heard = { id: `${program.id}:retard${++serial}`, output: line };
      heardAt = ctx.currentTime + wait;
    } else {
      heardLine = null;
      heard = masterOut;
      heardAt = 0;
    }
    program?.meter.feed(heard.output);
    program?.point.feed(false);
    // L'ancienne ligne part avec son câble, une fois fondu (le graphe le retire).
    if (old !== null)
      afterFade(() => {
        unplug(old.feed, old.line);
      });
    if (monitor !== "master") return;
    if (was.id !== heard.id) graph.disconnect(was, graph.speakers);
    toSpeakers(wait);
  };

  /**
   * Ouvre la sortie PROGRAMME : le master vers la sortie du contexte (D25,
   * décision 6, étape 1). Elle ne pose aucun nœud : son fader et son mute
   * sont le niveau du câble qui mène déjà le master aux haut-parleurs, son
   * retard une ligne posée seulement s'il n'est pas nul. Tant qu'un solo est
   * écouté sur les haut-parleurs, il la remplace, comme le master.
   */
  const openProgram = (
    id: string,
    source: OutputSource,
    label: string,
    delayMs: number | undefined,
  ): IConsoleOutput => {
    if (source !== MASTER_BUS)
      throw refused(
        "une sortie `context` porte le programme : sa source est `master`",
      );
    if (program !== null)
      throw refused(
        `la sortie « ${program.id} » porte déjà le programme vers le contexte`,
      );
    if (
      outputs.has(id) ||
      id === graph.speakers.id ||
      graph.buses.some((b) => b.id === id) ||
      graph.sources.some((s) => s.id === id)
    )
      throw new MediaGraphError("duplicate", `« ${id} » existe déjà`);
    let faderDb: Gain = 0;
    let muted = false;
    const state: IProgram = {
      id,
      delayMs: delayOf(delayMs),
      db: 0,
      meter: metering(
        () => heard.output,
        () => dbToGain(state.db),
      ),
      point: pointOf(() => heard.output),
    };
    const level = (): void => {
      state.db = muted ? -Infinity : faderDb;
      if (program !== state) return;
      state.meter.level(dbToGain(state.db));
      if (monitor === "master") toSpeakers(heardIn());
    };
    /** Le retard posé ; un fondu croisé de câbles est en cours. */
    let posed = state.delayMs;
    let moving = false;
    const mine = (): boolean => program === state;
    /**
     * Pose le retard demandé. Un seul fondu croisé à la fois : pendant qu'un
     * réglage glisse, une ligne neuve par fondu (8 τ), pas une par valeur —
     * la dernière demandée vaut.
     */
    const move = (): void => {
      if (moving || posed === state.delayMs || !mine()) return;
      posed = state.delayMs;
      rehear();
      if (!realtime) return;
      moving = true;
      atTime(mine, ctx.currentTime + FADE_MS / 1000, settle);
    };
    const settle = (): void => {
      moving = false;
      move();
    };
    const output: IConsoleOutput = {
      id,
      label,
      source: MASTER_BUS,
      destination: CONTEXT,
      aligned: true,
      stream: null,
      get format() {
        if (listening.mode !== "speakers") return listening.mode;
        return typeof listening.layout === "string"
          ? listening.layout
          : "custom";
      },
      get channels() {
        // Stéréo, ou les deux oreilles du décodeur (D22) : deux canaux.
        return listening.mode === "speakers" ? modeChannels : 2;
      },
      get delayMs() {
        return state.delayMs;
      },
      delay(ms) {
        state.delayMs = delayOf(ms);
        move();
      },
      get faderDb() {
        return faderDb;
      },
      fader(db) {
        faderDb = Number.isNaN(db) ? 0 : db;
        level();
      },
      get muted() {
        return muted;
      },
      mute(on) {
        muted = on;
        level();
      },
      get output() {
        return state.point.node;
      },
      get meter() {
        return state.meter.meter;
      },
      openMeter(how) {
        return state.meter.open(how);
      },
    };
    program = state;
    outputs.set(id, {
      output,
      close: () => {
        state.meter.close(true);
        state.point.close();
        program = null;
        rehear();
      },
    });
    rehear();
    return output;
  };

  const busOf = (id: string): IBus => {
    const bus = id === MASTER_BUS ? master : groups.get(id);
    if (bus === undefined)
      throw new MediaGraphError("unknown", `bus « ${id} » inconnu`);
    return bus;
  };

  /**
   * Bascule la régie : master ou bus de solo, les deux câbles en rampe. Solo
   * à part (`separate`) : la régie garde le master.
   */
  const applyMonitor = () => {
    soloing =
      monitorSource([
        ...[...channels.values()].map((c) => ({
          id: c.id,
          solo: c.state.solo,
        })),
        ...[...soloedGroups].map((id) => ({ id, solo: true })),
        { id: AUDITION, solo: auditioned !== null },
      ]) === "solo";
    // Les casques de la régie (sorties binaurales `monitor`) suivent le solo,
    // où qu'il soit aiguillé.
    for (const o of outputs.values()) o.follow?.();
    const next: MonitorSource =
      soloing && soloRoute === "speakers" ? "solo" : "master";
    if (next === monitor) return;
    monitor = next;
    if (next === "solo") {
      graph.disconnect(heard, graph.speakers);
      graph.connect(soloOut, graph.speakers);
    } else {
      graph.disconnect(soloOut, graph.speakers);
      toSpeakers(heardIn());
    }
  };
  /**
   * Un point AFL, vu du graphe : le fader, ou la sortie des inserts — deux
   * points, deux noms : passer de l'un à l'autre est un fondu croisé.
   */
  const aflAt = (
    owner: string,
    { id, postFader, input }: IBus | IBusTwin,
  ): IOutlet => ({
    id: postFader === input ? `${id}:afl` : `${id}:afl:inserts`,
    output: postFader,
    owner,
  });
  /** Retire les câbles AFL de ce bus (ou de ce jumeau). */
  const dropAfl = (id: string): void => {
    graph.isolate(`${id}:afl`);
    graph.isolate(`${id}:afl:inserts`);
  };
  /** Le point AFL d'un sous-groupe ou d'un auxiliaire. */
  const afl = (bus: IBus): IOutlet => aflAt(bus.id, bus);
  /**
   * L'écoute AFL d'un bus : celle de son jumeau stéréo quand le rendu
   * parallèle est ouvert (un sous-groupe y est stéréo, le bus de solo aussi).
   */
  const aflOf = (bus: IBus): IOutlet => {
    const twin = twinsOn && groups.has(bus.id) ? bus.twin : null;
    return aflAt(bus.id, twin ?? bus);
  };
  /** La sortie d'un étage branché sur `from`, sous un nom neuf ; sans étage, `bare`. */
  const staged = (
    name: string,
    from: AudioNode,
    stage: IConsoleStage | null,
    bare: IOutlet,
  ): IOutlet => {
    if (stage === null) return bare;
    from.connect(stage.input);
    return {
      id: `${name}${++serial}`,
      output: stage.output,
      owner: bare.owner ?? bare.id,
    };
  };
  /**
   * Fondu croisé de `was` à `now`, vers chaque cible (D5). `delayS` : la
   * nouvelle moitié monte plus tard (au fond d'un creux).
   */
  const swap = (
    was: IOutlet,
    now: IOutlet,
    targets: IInlet[],
    delayS = 0,
  ): void => {
    for (const to of targets) {
      graph.disconnect(was, to);
      graph.connect(now, to, { delayS });
    }
  };
  /** Défait un étage et ses câbles. */
  const unstage = (
    outlet: IOutlet,
    from: AudioNode,
    stage: IConsoleStage | null,
  ): void => {
    if (stage === null) return;
    graph.isolate(outlet.id);
    unplug(from, stage.input);
    stage.disconnect();
  };
  /** Défait un étage remplacé, après son fondu (hors ligne, il reste, à zéro). */
  const retire = (
    outlet: IOutlet,
    from: AudioNode,
    stage: IConsoleStage | null,
  ): void => {
    afterFade(() => unstage(outlet, from, stage));
  };
  /** Ce que portent les bus de mix dans le mode en service (D22 : un champ, au casque). */
  const bed = (): "speakers" | "ambisonic" =>
    listening.mode === "binaural" ? "ambisonic" : "speakers";
  /** Les inserts des bus de mix suivent leurs canaux : chaque traitement s'y rouvre. */
  const replaceInserts = (): void => {
    for (const r of racks.values()) r.main?.replace(busCount, bed());
  };
  /** Master et sous-groupes aux canaux `n`. */
  const setBusChannels = (n: number): void => {
    master.setChannels(n);
    for (const g of groups.values()) g.setChannels(n);
    busCount = n;
    replaceInserts();
  };
  /**
   * La destination au mode : les canaux de la disposition (« discrete »
   * au-delà de deux), ou ce qu'elle était avant le premier mode d'enceintes.
   */
  const setDestination = (): void => {
    const mode = served;
    const n = modeChannels;
    const d = ctx.destination;
    destination ??= {
      count: d.channelCount,
      interpretation: d.channelInterpretation,
    };
    const speakers = mode.mode === "speakers";
    // Les retours sur la carte (D25, étape 3) : la destination garde leurs canaux.
    // Les prises d'un patch aussi, au-delà des N premières.
    const patched = mapFor(mode, n);
    const top = Math.max(cardTop(), patched?.length ?? 0);
    const count = Math.max(speakers ? n : destination.count, top);
    // Celle d'un `OfflineAudioContext` est fixée à sa construction (et lève).
    if (d.channelCount !== count)
      try {
        d.channelCount = count;
      } catch {
        // Hors ligne : la destination garde ses canaux ; « discrete » suffit.
      }
    d.channelInterpretation =
      (speakers && n > 2) || top > 0 ? "discrete" : destination.interpretation;
  };
  /** Canaux que l'écoute d'un mode à `n` canaux de bus envoie à la carte. */
  const heardOn = (mode: ListeningMode, n: number): number =>
    mode.mode === "speakers" ? n : 2;
  /** La prise de chaque canal de l'écoute de ce mode (un `speakerPatch` ne quitte pas les N premières). */
  const jacksFor = (mode: ListeningMode, n: number): readonly number[] =>
    patches.get(JSON.stringify(mode)) ?? standard(heardOn(mode, n));
  /** Le brassage du graphe pour ce mode : `map[prise] = canal`, réduit. */
  const mapFor = (mode: ListeningMode, n: number): readonly number[] | null => {
    const jacks = patches.get(JSON.stringify(mode));
    if (jacks === undefined)
      return mode.mode === "speakers" && wantedPatch?.length === n
        ? wantedPatch
        : null;
    const map = Array.from({ length: Math.max(...jacks) + 1 }, () => -1);
    jacks.forEach((jack, c) => {
      map[jack] = c;
    });
    return checkPatch(map);
  };
  /** Canaux de la carte : au plus 32 (Web Audio §1.11). */
  const cardSize = (): number =>
    Math.min(ctx.destination.maxChannelCount, CARD_CHANNELS_MAX);
  /**
   * Les prises de l'écoute : celles du mode demandé, et celles que le graphe
   * porte encore jusqu'au fond du creux — un retour ouvert à cet instant ne
   * partage ni les unes ni les autres.
   */
  const heardJacks = (): ReadonlySet<number> =>
    new Set([...jacksFor(listening, listenChannels), ...serving]);
  /** Refuse des prises d'écoute que la carte n'a pas, ou qu'un retour tient. */
  const checkJacks = (jacks: readonly number[]): void => {
    const has = cardSize();
    for (const jack of jacks) {
      if (jack >= has)
        throw refused(
          `écoute : prise ${jack} absente — la carte a ${has} canaux`,
        );
      const owner = cardTaken.get(jack);
      if (owner !== undefined)
        throw refused(
          `écoute : prise ${jack} tenue par la sortie « ${owner} »`,
        );
    }
  };
  /**
   * Vérifie les canaux demandés par un retour, sans rien toucher : autant
   * que la sortie en a, des canaux que la carte a, que ni l'écoute ni un
   * autre retour ne tient.
   */
  const checkCard = (
    id: string,
    count: number,
    picked: readonly number[],
  ): void => {
    if (!Array.isArray(picked) || picked.length !== count)
      throw refused(
        `sortie « ${id} » : ${count} canal(aux) de la carte attendu(s) dans \`destination.channels\``,
      );
    const has = cardSize();
    const held = heardJacks();
    for (let i = 0; i < count; i++) {
      const c: unknown = picked[i];
      if (typeof c !== "number" || !Number.isInteger(c) || c < 0)
        throw refused(
          `sortie « ${id} » : canal de la carte « ${String(c)} » — un entier, compté depuis 0`,
        );
      if (c >= has)
        throw refused(
          `sortie « ${id} » : canal ${c} absent — la carte a ${has} canaux`,
        );
      if (held.has(c))
        throw refused(`sortie « ${id} » : canal ${c} tenu par l'écoute`);
      const owner = cardTaken.get(c);
      if (owner !== undefined)
        throw refused(
          `sortie « ${id} » : canal ${c} tenu par la sortie « ${owner} »`,
        );
      if (picked.indexOf(c) !== i)
        throw refused(`sortie « ${id} » : canal ${c} demandé deux fois`);
    }
  };
  /**
   * Prend des canaux de la carte (vérifiés) : rend l'entrée qui y mène, et
   * de quoi les rendre. Un nœud d'entrée aux canaux de la sortie (un bus
   * mono y monte en stéréo, comme vers un flux), un séparateur s'il y a deux
   * canaux, et UNE baie commune à tous les retours — posée au premier,
   * rendue au dernier. Rien par tranche.
   */
  const takeCard = (
    id: string,
    picked: readonly number[],
  ): { readonly input: AudioNode; release(): void } => {
    if (cardBay === null) {
      cardBay = ctx.createChannelMerger(cardSize());
      cardBay.connect(ctx.destination);
    }
    const bay = cardBay;
    const input = ctx.createGain();
    input.channelCount = picked.length;
    input.channelCountMode = "explicit";
    // Au-delà de deux canaux, rien n'est mixé : Web Audio §4 ne définit pas le 7.1.
    input.channelInterpretation = picked.length > 2 ? "discrete" : "speakers";
    let split: ChannelSplitterNode | null = null;
    if (picked.length === 1) input.connect(bay, 0, picked[0]);
    else {
      split = ctx.createChannelSplitter(picked.length);
      input.connect(split);
      for (let i = 0; i < picked.length; i++) split.connect(bay, i, picked[i]);
    }
    for (const c of picked) cardTaken.set(c, id);
    setDestination();
    return {
      input,
      release() {
        input.disconnect();
        split?.disconnect();
        for (const c of picked) cardTaken.delete(c);
        if (cardTaken.size === 0) {
          bay.disconnect();
          cardBay = null;
        }
        setDestination();
      },
    };
  };
  /** La destination et le brassage du mode en service : à faire quand les haut-parleurs sont muets. */
  const applyPatch = (): void => {
    setDestination();
    graph.patchSpeakers(mapFor(served, modeChannels));
    serving = jacksFor(served, modeChannels);
  };
  /** Le brassage a changé : posé au fond d'un creux des haut-parleurs seuls. */
  const repatch = (): void => {
    const map = mapFor(listening, listenChannels);
    if (String(map) === String(graph.speakerPatch)) return;
    if (!realtime) {
      applyPatch();
      return;
    }
    // Un minuteur en retard allonge le silence, rien d'autre : la remontée
    // n'est demandée qu'une fois le brassage posé.
    const gen = ++patchGeneration;
    graph.gateSpeakers(false);
    atTime(
      () => gen === patchGeneration,
      ctx.currentTime + LISTEN_DIP_S,
      () => {
        applyPatch();
        graph.gateSpeakers(true);
      },
    );
  };
  /** Les écoutes AFL de sous-groupes vers le point du moment (bus ou jumeau). */
  const reAfl = (): void => {
    for (const [gid, was] of aflOuts) {
      const bus = groups.get(gid) ?? auxes.get(gid);
      if (bus === undefined) continue;
      const now = aflOf(bus);
      if (now.id === was.id) continue;
      swap(was, now, [soloBus]);
      aflOuts.set(gid, now);
    }
  };
  /** Le jumeau stéréo d'un bus de mix porte les mêmes inserts que lui. */
  const twinInserts = (id: string, r: IPointInserts): void => {
    const twin = twinsOn ? mixBus(id)?.twin : null;
    if (twin === null || twin === undefined || r.twin !== null) return;
    r.twin = r.host.path(2, "speakers", twin.insertAt);
  };
  /**
   * Ouvre le rendu stéréo parallèle. À cet instant il porte exactement ce que
   * portent les bus : les sorties y passent d'un câble à l'autre, sans
   * discontinuité.
   */
  const openTwins = (): void => {
    if (twinsOn) return;
    twinsOn = true;
    const top = master.openTwin();
    for (const g of groups.values())
      tie(g.openTwin().output, g.id, MASTER_BUS, top);
    for (const t of twinners.values()) t.open();
    for (const [id, r] of racks) twinInserts(id, r);
    for (const o of outputs.values()) o.retarget?.();
    reAfl();
  };
  /** Le ferme : les sorties reprennent les bus (qui portent alors le même son). */
  const closeTwins = (): void => {
    if (!twinsOn) return;
    twinsOn = false;
    // Une fermeture plus récente (rouvert puis refermé entre-temps) attend
    // son propre fondu : celle-ci ne ferme rien.
    const closing = ++twinGeneration;
    for (const o of outputs.values()) o.retarget?.();
    reAfl();
    const done = (): void => {
      if (twinsOn || closing !== twinGeneration) return;
      // Les câbles AFL qui partaient des jumeaux (déjà fondus à zéro).
      for (const g of groups.values()) if (g.twin !== null) dropAfl(g.twin.id);
      for (const t of twinners.values()) t.close();
      for (const r of racks.values()) {
        r.twin?.drop();
        r.twin = null;
      }
      master.closeTwin();
      for (const g of groups.values()) {
        if (g.twin !== null) untie(g.twin.output);
        g.closeTwin();
      }
    };
    // Toujours après le fondu : une écoute AFL (même celle qu'on vient de
    // lever) quitte le jumeau en fondu, il reste le temps qu'elle finisse.
    afterFade(done);
  };
  /** Le rendu parallèle est-il demandé dans ce mode ? (Sans tableau : chemin des gestes.) */
  const twinsWanted = (mode: ListeningMode): boolean => {
    if (kit === null || mode.mode === "stereo") return false;
    for (const o of outputs.values()) if (o.retarget !== undefined) return true;
    for (const g of soloedGroups) if (groups.has(g)) return true;
    return false;
  };
  /** Ouvre ou ferme le rendu parallèle selon la demande (en mode stéréo, le minuteur de `listen` le ferme). */
  const syncTwins = (): void => {
    if (twinsWanted(listening)) openTwins();
    else if (listening.mode !== "stereo") closeTwins();
  };
  /** Une copie gelée du mode : l'appelant peut changer la sienne. */
  const frozen = (mode: ListeningMode): ListeningMode =>
    mode.mode !== "speakers"
      ? Object.freeze({ mode: mode.mode })
      : Object.freeze({
          mode: mode.mode,
          layout:
            typeof mode.layout === "string"
              ? mode.layout
              : Object.freeze(
                  mode.layout.map((sp) => Object.freeze({ ...sp })),
                ),
        });

  function addOutput(id: string, spec: IBinauralOutputSpec): IBinauralOutput;
  function addOutput(id: string, spec: OutputSpec): IConsoleOutput;
  function addOutput(id: string, spec: OutputSpec): IConsoleOutput {
    if (isProgram(spec))
      return openProgram(id, spec.source, spec.label ?? id, spec.delayMs);
    const kind: string = spec.destination.kind;
    if (kind !== "stream" && kind !== "context")
      throw refused(`destination « ${kind} » inconnue`);
    if (toEars(spec)) return openEars(id, spec);
    // Les canaux de la carte d'un retour ; aucun : un flux.
    const card =
      spec.destination.kind === "context"
        ? spec.destination.channels
        : undefined;
    const feed = spec.source;
    if (typeof feed !== "string") return openMinus(id, feed, spec);
    const source =
      feed === MASTER_BUS ? master : (groups.get(feed) ?? auxes.get(feed));
    if (source === undefined)
      throw new MediaGraphError("unknown", `bus « ${feed} » inconnu`);
    const { output, bus } = openStream(id, feed, spec, false, card);
    // Câble fixe : la sortie EST le bus copié, bit pour bit. Hors du mode
    // stéréo, un master ou un sous-groupe y passe par son jumeau stéréo :
    // le mix tel qu'il sonnerait en mode stéréo (D14, choix 6).
    graph.connect(source, bus, { fixed: true });
    let from: IOutlet = source;
    const entry = outputs.get(id);
    // Un retour multicanal prend le bus lui-même, jamais son jumeau stéréo.
    if (
      entry !== undefined &&
      entry.locked !== true &&
      (source === master || groups.has(feed))
    ) {
      entry.retarget = (): void => {
        const to: IOutlet = (twinsOn ? source.twin : null) ?? source;
        if (to.id === from.id) return;
        // Deux câbles directs, dans le même bloc : aucun fondu, et rien à
        // fondre — les deux portent le même son à cet instant.
        // Sauf quand un insert retarde : le jumeau neuf n'a pas encore de son
        // dans ses attentes. La bascule se fait alors au fond d'un creux.
        const was = from;
        from = to;
        const move = (): void => {
          graph.connect(to, bus, { fixed: true });
          graph.disconnect(was, bus);
        };
        if (!realtime || !twinsOn || reached(source.id) === 0) {
          move();
          return;
        }
        bus.dip(2 * LISTEN_DIP_S);
        atTime(
          () => from === to && outputs.has(id),
          ctx.currentTime + LISTEN_DIP_S,
          move,
        );
      };
      syncTwins();
      entry.retarget();
    }
    return output;
  }

  const desk: IConsole = {
    graph,
    master,
    get groups() {
      return [...groups.values()];
    },
    soloBus,
    get monitor() {
      return monitor;
    },
    get soloing() {
      return soloing;
    },
    get auditioning() {
      return auditioned !== null;
    },
    audition(input, opts = {}) {
      const was = auditioned;
      auditioned = null;
      if (was !== null) {
        // Le câble sort en fondu ; l'entrée est débranchée de sa somme après.
        graph.disconnect(was.outlet, soloBus);
        setTimeout(() => {
          was.raw.disconnect(was.sum);
        }, AUDITION_RELEASE_MS);
      }
      if (input !== null) {
        const raw = graph.inputNode(input);
        const sum = ctx.createGain();
        sum.channelCount = (opts.layout ?? "mono") === "mono" ? 1 : 2;
        sum.channelCountMode = "explicit";
        sum.channelInterpretation = "speakers";
        raw.connect(sum);
        auditions += 1;
        const outlet: IOutlet = {
          id: `${AUDITION}:${String(auditions)}`,
          output: sum,
        };
        // Un câble à gain : il entre en rampe, comme un PFL.
        graph.connect(outlet, soloBus);
        auditioned = { raw, sum, outlet };
      }
      applyMonitor();
    },
    get soloRoute() {
      return soloRoute;
    },
    setSoloRoute(route) {
      soloRoute = route;
      applyMonitor();
    },
    get soloMode() {
      return soloMode;
    },
    setSoloMode(mode) {
      if (mode === soloMode) return;
      const from = soloMode;
      soloMode = mode;
      // Fondu croisé entre les deux prises : l'une vers 0, l'autre vers 1.
      for (const c of channels.values()) {
        const tap = taps.get(c.id);
        if (!c.state.solo || tap === undefined) continue;
        graph.disconnect(tap[from], soloBus);
        graph.connect(tap[mode], soloBus);
      }
    },
    get soloedGroups() {
      return [...soloedGroups];
    },
    soloGroup(id, on) {
      const bus = groups.get(id) ?? auxes.get(id);
      if (bus === undefined)
        throw new MediaGraphError(
          "unknown",
          `sous-groupe ou auxiliaire « ${id} » inconnu`,
        );
      if (on) {
        soloedGroups.add(id);
        syncTwins();
        const o = aflOuts.get(id) ?? aflOf(bus);
        aflOuts.set(id, o);
        graph.connect(o, soloBus);
      } else {
        soloedGroups.delete(id);
        graph.disconnect(aflOuts.get(id) ?? afl(bus), soloBus);
        aflOuts.delete(id);
        syncTwins();
      }
      applyMonitor();
    },
    get channels() {
      return [...channels.values()];
    },
    channel(id) {
      return channels.get(id) ?? null;
    },

    addChannel(id, spec) {
      /**
       * Une disposition NOMMÉE fait une tranche multicanale (D21) : il lui
       * faut le kit (son étage vers le mode, son repli stéréo). Refus codés,
       * vérifiés avant que rien ne soit branché.
       */
      const named: SpeakerLayoutName | null =
        spec.layout === "5.1" || spec.layout === "7.1" ? spec.layout : null;
      if (named !== null && kit === null) throw unplaced();
      // Une voix est un point, pas une scène : une voix multicanale n'a pas de sens.
      if (named !== null && spec.kind === "voice")
        throw new MediaPolicyError("voice", "channels");
      const source = graph.attachSource(id, spec);
      const { kind } = source;
      const locked = kind === "broadcast";
      const strip = locked
        ? null
        : makeStrip(ctx, kind, {
            faderMaxDb: FADER_MAX_DB,
            ...(named === null || kit === null
              ? {}
              : {
                  channels: kit.layoutChannels(named),
                  centre: kit.centre(named),
                }),
          });
      if (strip !== null) strips.set(id, strip);
      /**
       * Programme protégé : son niveau (fader), puis son mute — et rien
       * d'autre. Deux gains à 1 par défaut : l'identité.
       */
      const level = strip === null ? ctx.createGain() : null;
      const gate = level === null ? null : ctx.createGain();
      if (level !== null && gate !== null) {
        // Stéréo à la sortie, comme toute tranche : un programme mono y est
        // copié G = D (l'identité devant un bus stéréo, qui le faisait déjà),
        // et un bus à N canaux « discrete » ne le met pas à gauche seule.
        // Multicanal : ses N canaux, chacun à son rôle, jusqu'à son étage.
        gate.channelCount =
          named === null || kit === null ? 2 : kit.layoutChannels(named);
        gate.channelCountMode = "explicit";
        gate.channelInterpretation = named === null ? "speakers" : "discrete";
        level.connect(gate);
      }
      /**
       * Ce qui part vers les bus : la sortie de la tranche, ou le niveau du
       * programme. Sans `kind` pour ce dernier : ses câbles vers les bus
       * sont en fondu, comme ceux de toute tranche.
       */
      /** Le gain du ducking : après le mute, sur les seules tranches qui y ont droit. */
      const duckGain =
        strip !== null && allows(kind, "ducking") ? ctx.createGain() : null;
      if (strip !== null && duckGain !== null) strip.output.connect(duckGain);
      const out: IOutlet =
        strip === null
          ? { id: `${id}:tranche`, output: gate ?? source.output, owner: id }
          : {
              id: `${id}:tranche`,
              output: duckGain ?? strip.output,
              kind,
              owner: id,
            };
      graph.connect(
        source,
        {
          id: out.id,
          input: strip === null ? (level ?? out.output) : strip.input,
        },
        { fixed: true },
      );
      /**
       * Une tranche multicanale : ce qui reste stéréo (écoutes, envois,
       * mix-minus, rendu parallèle) en entend le repli (D21, point 6), un
       * par prise ; sa sortie vers les bus garde ses N canaux.
       */
      const folded: { from: AudioNode; stage: IConsoleStage }[] = [];
      const fold = (from: AudioNode): AudioNode => {
        if (named === null || kit === null) return from;
        const stage = kit.downmix(ctx, named);
        from.connect(stage.input);
        folded.push({ from, stage });
        return stage.output;
      };
      if (named !== null) folds.set(id, folded);
      /**
       * Les deux prises d'écoute. PFL : avant le fader et le mute. AFL : après
       * le fader (et la balance), avant le mute. Sans `kind` : l'écoute est une
       * dérivation, son câble porte un gain même pour un `broadcast`.
       */
      const tap: Record<SoloMode, IOutlet> = {
        pfl: {
          id: `${id}:pfl`,
          owner: id,
          output: fold(strip === null ? source.output : strip.preFader),
        },
        afl: {
          id: `${id}:afl`,
          owner: id,
          output: fold(
            strip === null ? (level ?? source.output) : strip.postFader,
          ),
        },
      };
      taps.set(id, tap);
      /** La sortie en stéréo : `out`, ou son repli (envois, mix-minus, rendu parallèle). */
      const post: IOutlet =
        named === null
          ? out
          : {
              id: `${id}:tranche:stéréo`,
              output: fold(out.output),
              owner: id,
            };
      posts.set(id, post);
      const state: IChannelState = {
        gainDb: 0,
        lowCut: false,
        mono: false,
        eq: { ...FLAT_EQ },
        sends: {},
        pan: 0,
        muted: false,
        solo: false,
        faderDb: 0,
        assigned: [],
        ducking: null,
        position: null,
        diffusion: null,
        matrix: null,
        dialogue: false,
        headphones: "virtual",
        lfeDb: -Infinity,
      };
      /** La tranche, ou l'erreur de politique qui dit pourquoi il n'y en a pas. */
      const need = (treatment: Treatment): IChannelStrip => {
        if (strip === null || !allows(kind, treatment))
          throw new MediaPolicyError(kind, treatment);
        if (named !== null && MULTICHANNEL_REFUSED.has(treatment))
          throw new MediaPolicyError(
            kind,
            treatment,
            kit?.layoutChannels(named),
          );
        return strip;
      };
      /** Ce qui part vers les bus : `out`, ou l'étage de placement qui le suit. */
      let route: IOutlet = out;
      let stage: ReturnType<ISpatialKit["stage"]> = null;
      let stageShape: StageShape = "";
      /** Ce que la tranche dit au kit : UN objet, tenu à jour (chemin chaud). */
      const placing: {
        channels: 1 | 2;
        layout: SpeakerLayoutName | undefined;
        position: ISourcePosition | null;
        headphones: HeadphonesRender;
        diffusion: Diffusion | null;
        matrix: IMatrixOptions | undefined;
        lfeDb: number;
      } = {
        channels: source.layout.input === "mono" ? 1 : 2,
        layout: named ?? undefined,
        position: null,
        headphones: "virtual",
        diffusion: null,
        matrix: undefined,
        lfeDb: -Infinity,
      };
      /** Le rendu stéréo de sa place (balance, gain de distance) : calculé une fois par geste. */
      const feedTo = { pan: 0, gain: 1 };
      /**
       * Prépare l'étage du mode — c'est ici qu'un refus lève, avant tout
       * changement — et rend de quoi le poser. Même étage : la tranche y
       * glisse ; autre étage : fondu croisé entre l'ancien chemin et le
       * nouveau, par les câbles du graphe (D5).
       */
      const plan = (mode: ListeningMode, force: boolean): (() => void) => {
        if (kit === null) return () => undefined;
        const next = kit.shape(kind, mode, placing);
        if (next === stageShape && (!force || next === ""))
          return () => {
            if (placing.position !== null) stage?.place(placing.position);
          };
        const built = next === "" ? null : kit.stage(ctx, kind, mode, placing);
        return () => {
          const was = route;
          retire(was, out.output, stage);
          stage = built;
          stageShape = next;
          route = staged(`${id}:place`, out.output, built, out);
          swap(was, route, state.assigned.map(busOf));
        };
      };
      /**
       * Change la place ou la diffusion. Même étage (le cas d'un glissé de
       * souris) : il y glisse, rien n'est construit ni alloué hors la
       * position. Autre étage : construit d'abord — un refus (une sortie
       * devenue trop étroite, `channels`) remet tout comme avant.
       */
      const change = (
        position: ISourcePosition | null,
        diffusion: Diffusion | null,
        settings: IMatrixOptions | undefined,
      ): void => {
        if (kit === null) return;
        const p0 = placing.position;
        const d0 = placing.diffusion;
        const m0 = placing.matrix;
        placing.position = position;
        placing.diffusion = diffusion;
        placing.matrix = settings;
        try {
          if (kit.shape(kind, listening, placing) !== stageShape)
            plan(listening, false)();
          else if (position !== null) stage?.place(position);
        } catch (e) {
          placing.position = p0;
          placing.diffusion = d0;
          placing.matrix = m0;
          throw e;
        }
        state.position = position;
        state.diffusion = diffusion;
        state.matrix = settings ?? null;
        // Multicanale : sa place est une rotation (D21, point 10). Le rendu
        // stéréo parallèle et sa balance n'en voient rien : la descente n'a
        // pas d'angle.
        if (named !== null) return;
        if (position !== null) {
          // Placée : la balance de la tranche reste au centre (D14, 3b) ;
          // celle qu'elle avait avant sa première place y est devenue l'azimut.
          if (p0 === null && strip !== null && strip.panValue !== 0)
            strip.pan(0);
          state.pan = kit.pan(position.azimuth);
          feedTo.gain = kit.gain(position.distance);
        } else feedTo.gain = 1;
        feedTo.pan = position === null ? 0 : state.pan;
        // Placée ou rendue à aucune place : le mode stéréo change d'étage
        // (fondu croisé) ; le jumeau fait de même, à l'échantillon près.
        if ((p0 === null) !== (position === null)) twinner.reborn();
        else refeed();
      };
      /** Place la tranche ; la première fois, depuis l'azimut de sa balance. */
      const placeAt = (patch: Partial<ISourcePosition>): void => {
        if (kit === null) throw unplaced();
        need("placement");
        const from =
          state.position ??
          kit.next(null, {
            azimuth: (Math.asin(state.pan) * 180) / Math.PI,
          });
        // Multicanale : l'azimut seul — une scène n'a ni hauteur ni distance.
        const asked =
          named === null
            ? patch
            : patch.azimuth === undefined
              ? {}
              : { azimuth: patch.azimuth };
        change(kit.next(from, asked), null, undefined);
      };
      placers.set(id, {
        plan,
        drop: () => unstage(route, out.output, stage),
      });
      /**
       * L'entrée de la tranche dans le rendu stéréo parallèle : sa sortie
       * (une tranche placée y est au centre), la balance et la distance de sa
       * place, vers les jumeaux des bus où elle est assignée. Ses diffusions
       * n'y sont pas : une musique y entre telle quelle. `at` : les valeurs
       * programmées (une valeur inchangée n'est pas reprogrammée).
       */
      interface ITwinFeed {
        pan: StereoPannerNode | null;
        gain: GainNode;
        cables: Map<string, GainNode>;
        at: { pan: number; gain: number };
      }
      let feed: ITwinFeed | null = null;
      const cable = (busId: string, glide: boolean): void => {
        const twin = busOf(busId).twin;
        if (feed === null || twin === null || feed.cables.has(busId)) return;
        const c = ctx.createGain();
        c.gain.value = glide ? 0 : 1;
        feed.gain.connect(c);
        tie(c, id, busId, twin);
        if (glide) rampTo(ctx, c.gain, 1);
        feed.cables.set(busId, c);
      };
      /** Pose l'entrée à sa place ; `glide` : ses câbles montent en fondu. */
      const born = (glide: boolean): void => {
        const gain = ctx.createGain();
        gain.gain.value = feedTo.gain;
        // Un programme protégé n'est jamais placé : aucune balance.
        const pan = locked ? null : ctx.createStereoPanner();
        if (pan !== null) {
          pan.pan.value = feedTo.pan;
          post.output.connect(pan);
          pan.connect(gain);
        } else post.output.connect(gain);
        feed = { pan, gain, cables: new Map(), at: { ...feedTo } };
        for (const b of state.assigned) cable(b, glide);
      };
      const unfeed = (f: ITwinFeed): void => {
        unplug(post.output, f.pan ?? f.gain);
        f.pan?.disconnect();
        f.gain.disconnect();
        for (const c of f.cables.values()) untie(c);
      };
      /** Les entrées remplacées, en fondu (hors ligne, elles restent, à zéro). */
      const fading = new Set<ITwinFeed>();
      const twinner = {
        open(): void {
          if (feed === null) born(false);
        },
        close(): void {
          for (const f of fading) unfeed(f);
          fading.clear();
          if (feed === null) return;
          unfeed(feed);
          feed = null;
        },
        /** Une entrée neuve à la place, en fondu croisé avec l'ancienne (ce que fait l'étage du mode stéréo). */
        reborn(): void {
          if (feed === null) return;
          const old = feed;
          for (const c of old.cables.values()) rampTo(ctx, c.gain, 0);
          fading.add(old);
          afterFade(() => {
            if (fading.delete(old)) unfeed(old);
          });
          born(true);
        },
        assign(busId: string, on: boolean): void {
          if (feed === null) return;
          if (on) {
            cable(busId, true);
            return;
          }
          const c = feed.cables.get(busId);
          if (c === undefined) return;
          feed.cables.delete(busId);
          rampTo(ctx, c.gain, 0);
          afterFade(() => {
            untie(c);
          });
        },
      };
      twinners.set(id, twinner);
      if (twinsOn) twinner.open();
      /** Le rendu stéréo parallèle suit la place et le mode. */
      const refeed = (): void => {
        if (feed === null) return;
        const at = feed.at;
        if (feed.pan !== null && at.pan !== feedTo.pan)
          rampTo(ctx, feed.pan.pan, (at.pan = feedTo.pan));
        if (at.gain !== feedTo.gain)
          rampTo(ctx, feed.gain.gain, (at.gain = feedTo.gain));
      };
      /** Le son qui suit l'image d'un programme protégé : entre son niveau et son mute, créé à la première demande. */
      let afv: IAfv | null = null;
      const follow = (): IAfv => {
        if (afv !== null) return afv;
        if (level === null || gate === null)
          throw new Error("sans programme protégé");
        const g = gate;
        afv = afvBetween(ctx, level, g, () => {
          const n = ctx.createGain();
          n.channelCount = g.channelCount;
          n.channelCountMode = g.channelCountMode;
          n.channelInterpretation = g.channelInterpretation;
          return n;
        });
        protectedAfvs.set(id, afv);
        return afv;
      };
      /** Le niveau d'un programme protégé : son fader puis son mute, en rampe. */
      const applyLevel = () => {
        if (level === null || gate === null) return;
        rampTo(ctx, level.gain, dbToGain(state.faderDb));
        rampTo(ctx, gate.gain, state.muted ? 0 : 1);
      };
      /** Les deux prises d'envoi : avant le fader (celle du PFL), après le mute. */
      const sendTap = (pre: boolean): IOutlet => (pre ? tap.pfl : post);
      /**
       * Câbles d'envoi posés, par auxiliaire : la prise (pré ou post) et le
       * câble lui-même. Un cran de rotatif règle le câble gardé — une rampe,
       * rien d'alloué — au lieu de repasser par `graph.connect`.
       */
      const wired = new Map<string, { pre: boolean; wire: IConnection }>();
      /**
       * Pose ou règle le câble d'un envoi. Le niveau en service est celui du
       * rotatif ; en pré-fader, zéro si la tranche est coupée (la prise est
       * avant le mute). Rotatif fermé et aucun câble : rien n'est posé.
       */
      const applySend = (auxId: string): void => {
        const aux = auxes.get(auxId);
        const send = state.sends[auxId];
        if (aux === undefined || send === undefined) return;
        const db =
          send.muted || (send.pre && state.muted) ? -Infinity : send.db;
        const was = wired.get(auxId);
        if (was !== undefined && was.pre === send.pre && !was.wire.direct) {
          was.wire.gain(db);
          return;
        }
        if (was !== undefined && was.pre !== send.pre) {
          // Pré ⇄ post : fondu croisé entre les deux prises.
          graph.disconnect(sendTap(was.pre), aux);
          wired.delete(auxId);
        }
        if (!wired.has(auxId) && db === -Infinity) return;
        const wire = graph.connect(sendTap(send.pre), aux, { gainDb: db });
        wired.set(auxId, { pre: send.pre, wire });
      };
      // L'auxiliaire retiré : son envoi est oublié (le graphe a déjà isolé le câble).
      forget.set(id, (auxId) => {
        wired.delete(auxId);
        state.sends = Object.fromEntries(
          Object.entries(state.sends).filter(([aux]) => aux !== auxId),
        );
      });
      const channel: IConsoleChannel = {
        id,
        label: source.label,
        kind,
        source,
        strip,
        locked,
        meterIn: strip === null ? source.output : strip.input,
        meterOut: out.output,
        state,
        allows: (treatment) =>
          allows(kind, treatment) &&
          !(named !== null && MULTICHANNEL_REFUSED.has(treatment)),
        gain(db) {
          const s = need("gain");
          s.gain(db);
          state.gainDb = s.inputDb;
        },
        lowCut(on) {
          need("insert").lowCut(on);
          state.lowCut = on;
        },
        mono(on) {
          need("channels").mono(on);
          state.mono = on;
        },
        eq(patch) {
          const s = need("insert");
          s.eq(patch);
          state.eq = { ...s.eqSettings };
        },
        send(auxId, patch) {
          if (!auxes.has(auxId))
            throw new MediaGraphError(
              "unknown",
              `auxiliaire « ${auxId} » inconnu`,
            );
          // Un envoi est un niveau, pas un traitement : permis à tout `kind`.
          const current = state.sends[auxId] ?? CLOSED_SEND;
          state.sends[auxId] = {
            db:
              patch.db === undefined
                ? current.db
                : clampDb(patch.db, -Infinity, SEND_MAX_DB),
            pre: patch.pre ?? current.pre,
            muted: patch.muted ?? current.muted,
          };
          applySend(auxId);
        },
        pan(value) {
          const s = need("pan");
          // Placée : sa balance EST sa place (D14, 3b) — l'azimut `asin`, sur
          // l'arc avant, dans tous les modes ; la balance de la tranche, au
          // centre, n'y est pour rien.
          if (state.position !== null) {
            const v = Number.isNaN(value)
              ? 0
              : Math.min(1, Math.max(-1, value));
            placeAt({ azimuth: (Math.asin(v) * 180) / Math.PI });
            return;
          }
          s.pan(value);
          state.pan = s.panValue;
        },
        afv(gain, at) {
          if (level === null) need("mute").afv(gain, at);
          else follow().set(gain, at);
        },
        afvCurve(values, at, durationS) {
          if (level === null) need("mute").afvCurve(values, at, durationS);
          else follow().curve(values, at, durationS);
        },
        replaceInput(input) {
          // La tranche ne bouge pas : seule l'entrée de sa source change.
          return graph.replaceInput(id, input);
        },
        mute(on) {
          if (level === null) need("mute").mute(on);
          state.muted = on;
          applyLevel();
          // Les envois pré-fader prennent avant le mute : ils suivent à part.
          for (const auxId of Object.keys(state.sends)) applySend(auxId);
        },
        solo(on) {
          // Écouter une tranche ne la traite pas : permis à tout `kind`.
          state.solo = on;
          if (on) graph.connect(tap[soloMode], soloBus);
          else graph.disconnect(tap[soloMode], soloBus);
          applyMonitor();
        },
        fader(db) {
          if (level === null) {
            const s = need("fader");
            s.fader(db);
            state.faderDb = s.settings.gainDb;
            return;
          }
          state.faderDb = clampDb(db, -Infinity, FADER_MAX_DB);
          applyLevel();
        },
        assign(busId, on) {
          const bus = busOf(busId);
          if (on) graph.connect(route, bus);
          else graph.disconnect(route, bus);
          state.assigned = state.assigned.filter((b) => b !== busId);
          if (on) state.assigned.push(busId);
          twinner.assign(busId, on);
          refreshMinus();
        },
        duck(ducking) {
          need("ducking");
          const duck = ducks.get(id);
          if (duck === undefined) throw new MediaPolicyError(kind, "ducking");
          if (ducking !== null) {
            if (ducking.by.length === 0)
              throw new MediaGraphError(
                "unsupported",
                "aucune voix ne commande le ducking",
              );
            if (!(ducking.depthDb > 0 && Number.isFinite(ducking.depthDb)))
              throw new MediaGraphError(
                "unsupported",
                `profondeur de ducking invalide : ${String(ducking.depthDb)} dB`,
              );
            for (const voiceId of ducking.by) {
              const voice = channels.get(voiceId);
              if (voice === undefined)
                throw new MediaGraphError(
                  "unknown",
                  `voix inconnue : « ${voiceId} »`,
                );
              if (voice.kind !== "voice")
                throw new MediaGraphError(
                  "unsupported",
                  `« ${voiceId} » n'est pas une voix (${voice.kind}) : elle ne commande pas un ducking`,
                );
            }
          }
          const generation = ++duck.generation;
          state.ducking =
            ducking === null ? null : { ...ducking, by: [...ducking.by] };
          if (ducking === null) {
            releaseDuck(duck);
            return Promise.resolve();
          }
          const depth = dbToGain(-ducking.depthDb) - 1;
          const wanted = ducking;
          const apply = async (): Promise<void> => {
            await loadVoiceActivityWorklet(ctx);
            if (duck.generation !== generation || !channels.has(id)) return;
            // Prendre la nouvelle commande AVANT de lâcher l'ancienne : à
            // voix et enveloppe égales, c'est la MÊME détection, qui garde
            // son état. Changer la profondeur pendant que la voix parle passe
            // alors d'une profondeur à l'autre, sans remonter entre les deux.
            const ducker = acquireDucker(wanted);
            releaseDuck(duck);
            const scale = ctx.createGain();
            scale.gain.value = 0;
            const shape =
              wanted.curve === "db"
                ? dbCurve(ctx, dbToGain(-wanted.depthDb))
                : null;
            if (shape === null) ducker.node.connect(scale);
            else {
              ducker.node.connect(shape);
              shape.connect(scale);
            }
            scale.connect(duck.gain.gain);
            // La profondeur elle-même arrive en rampe : une voix qui parle
            // déjà au moment du réglage ne fait pas sauter la musique.
            rampTo(ctx, scale.gain, depth);
            duck.scale = scale;
            duck.shape = shape;
            duck.ducker = ducker;
          };
          return apply();
        },
        place(patch) {
          placeAt(patch);
        },
        dialogue(on) {
          need("insert").dialogue(on);
          state.dialogue = on;
        },
        headphones(render) {
          if (kit === null) throw unplaced();
          if (named === null) throw new MediaPolicyError(kind, "channels");
          const was = placing.headphones;
          placing.headphones = render;
          try {
            if (kit.shape(kind, listening, placing) !== stageShape)
              plan(listening, false)();
          } catch (e) {
            placing.headphones = was;
            throw e;
          }
          state.headphones = render;
        },
        lfe(db) {
          if (kit === null) throw unplaced();
          if (named !== null)
            throw new MediaGraphError(
              "unsupported",
              "une source multicanale porte son propre LFE",
            );
          // Un envoi est un niveau, pas un traitement : permis à tout `kind`.
          const v = clampDb(db, -Infinity, SEND_MAX_DB);
          const was = placing.lfeDb;
          placing.lfeDb = v;
          try {
            // Ouvert ⇄ fermé : un autre étage, en fondu croisé ; sinon une rampe.
            if (kit.shape(kind, listening, placing) !== stageShape)
              plan(listening, false)();
            else stage?.lfe?.(v);
          } catch (e) {
            placing.lfeDb = was;
            throw e;
          }
          state.lfeDb = v;
        },
        diffuse(diffusion, opts) {
          if (kit === null) throw unplaced();
          need("upmix");
          if (diffusion !== null && source.layout.input === "mono")
            throw new MediaGraphError(
              "unsupported",
              "une source mono ne se diffuse pas",
            );
          // Vérifiée maintenant, quel que soit le mode : jamais au changement de mode.
          kit.check(opts, ctx.sampleRate);
          change(state.position, diffusion, opts);
        },
      };
      channels.set(id, channel);
      // Un mode d'enceintes en service : la tranche y entre avec son étage
      // (routage vers la paire stéréo, s'il en faut un).
      plan(listening, false)();
      if (duckGain !== null)
        ducks.set(id, {
          gain: duckGain,
          scale: null,
          shape: null,
          ducker: null,
          generation: 0,
        });
      channel.assign(MASTER_BUS, true);
      return channel;
    },

    removeChannel(id) {
      const channel = channels.get(id);
      if (channel === undefined) return;
      channels.delete(id);
      forget.delete(id);
      placers.get(id)?.drop();
      placers.delete(id);
      twinners.get(id)?.close();
      twinners.delete(id);
      graph.isolate(`${id}:tranche`);
      graph.isolate(`${id}:pfl`);
      graph.isolate(`${id}:afl`);
      graph.isolate(`${id}:tranche:stéréo`);
      taps.delete(id);
      posts.delete(id);
      for (const { from, stage } of folds.get(id) ?? []) {
        unplug(from, stage.input);
        stage.disconnect();
      }
      folds.delete(id);
      // Ducking : la tranche baissée lâche sa commande ; une voix qui
      // commandait est débranchée des détections (la consigne reste).
      const duck = ducks.get(id);
      if (duck !== undefined) {
        duck.generation++;
        releaseDuck(duck);
        ducks.delete(id);
      }
      for (const ducker of duckers.values()) {
        const output = ducker.inputs.get(id);
        if (output === undefined) continue;
        unplug(output, ducker.node);
        ducker.inputs.delete(id);
      }
      // Ses envois de mix-minus sont déjà débranchés avec la tranche.
      for (const mm of minus.values()) mm.members.delete(id);
      graph.detachSource(id);
      dropInserts(id);
      strips.get(id)?.dispose?.();
      strips.delete(id);
      protectedAfvs.get(id)?.dispose();
      protectedAfvs.delete(id);
      applyMonitor();
    },

    addGroup(id, label) {
      const bus = graph.createBus(id, label);
      if (busCount !== 2) bus.setChannels(busCount);
      groups.set(id, bus);
      graph.connect(bus, master, { fixed: true });
      const top = master.twin;
      if (twinsOn && top !== null)
        tie(bus.openTwin().output, id, MASTER_BUS, top);
      return bus;
    },

    inserts(id) {
      const known = racks.get(id);
      if (known !== undefined) return known.host.rack;
      const mix = mixBus(id);
      const bus = mix ?? auxes.get(id);
      if (bus !== undefined) {
        // Un solo AFL en cours passe de la sortie du fader à celle des inserts.
        const free = (): void => undefined;
        const host = createInsertPoint(free, () => loadRack(id, free, reAfl));
        const path = host.path(
          bus.channels,
          mix === undefined ? "speakers" : bed(),
          bus.insertAt,
        );
        const point: IPointInserts = {
          host,
          main: mix === undefined ? null : path,
          twin: null,
        };
        racks.set(id, point);
        twinInserts(id, point);
        return host.rack;
      }
      const source = graph.sources.find((s) => s.id === id);
      if (source === undefined || !channels.has(id))
        throw new MediaGraphError(
          "unknown",
          `tranche ou bus « ${id} » inconnu`,
        );
      const strip = strips.get(id);
      const check = (): void => {
        assertAllowed(source.kind, "insert");
        if (strip?.insertAt === undefined)
          throw refused("cette fabrique de tranche ne porte pas d'insert");
      };
      const host = createInsertPoint(check, () =>
        loadRack(id, check, () => undefined),
      );
      const { output: named } = source.layout;
      host.path(
        kit !== null && (named === "5.1" || named === "7.1")
          ? kit.layoutChannels(named)
          : 2,
        "speakers",
        (first, last) => strip?.insertAt?.(first, last),
      );
      racks.set(id, { host, main: null, twin: null });
      return host.rack;
    },

    delays,

    get outputs() {
      return [...outputs.values()].map((o) => o.output);
    },

    get cardChannels() {
      const has = cardSize();
      const held = heardJacks();
      const owners: (string | null)[] = [];
      for (let c = 0; c < has; c++)
        owners.push(held.has(c) ? MONITOR_SOURCE : (cardTaken.get(c) ?? null));
      return owners;
    },

    addOutput,

    createMixMinus(id, spec, asked = {}) {
      return openMinus(id, spec, asked);
    },

    removeOutput(id) {
      const entry = outputs.get(id);
      if (entry === undefined) return;
      minus.delete(id);
      outputs.delete(id);
      entry.close();
      syncTwins();
    },

    get auxes() {
      return [...auxes.values()];
    },

    addAux(id, label) {
      const bus = graph.createBus(id, label);
      auxes.set(id, bus);
      return bus;
    },

    removeAux(id) {
      if (!auxes.has(id)) return;
      if (soloedGroups.delete(id)) applyMonitor();
      aflOuts.delete(id);
      dropAfl(id);
      dropInserts(id);
      graph.removeBus(id);
      auxes.delete(id);
      for (const drop of forget.values()) drop(id);
    },

    get listening() {
      return listening;
    },

    get masterOutput() {
      return masterOut.output;
    },

    speakerPatch(map) {
      const want = checkPatch(map);
      // `map` ne sort pas des N premières prises : une prise vide n'y a pas de sens.
      if (want?.includes(-1) === true) throw refused("brassage invalide");
      wantedPatch = want;
      repatch();
    },

    patch(jacks, mode = listening) {
      if (mode.mode !== "stereo" && kit === null) throw unplaced();
      const count =
        mode.mode === "speakers" && kit !== null
          ? kit.channels(mode, CARD_CHANNELS_MAX)
          : 2;
      const want = jacks ?? standard(count);
      if (want.length !== count)
        throw refused(`patch : ${count} prises attendues pour ce mode`);
      want.forEach((jack, c) => {
        if (!Number.isInteger(jack) || jack < 0 || jack >= CARD_CHANNELS_MAX)
          throw refused(`patch : prise « ${String(jack)} » impossible`);
        if (want.indexOf(jack) !== c)
          throw refused(`patch : prise ${jack} demandée deux fois`);
      });
      const name = JSON.stringify(frozen(mode));
      const here = name === JSON.stringify(listening);
      if (here) checkJacks(want);
      if (jacks === null) patches.delete(name);
      else patches.set(name, Object.freeze([...jacks]));
      if (here) repatch();
    },

    get patchStandard() {
      return mapFor(listening, listenChannels) === null;
    },

    listen(mode, listenOptions = {}) {
      if (kit === null) {
        if (mode.mode === "stereo") return;
        throw unplaced();
      }
      // Tout se vérifie et se prépare d'abord : un refus ne change rien.
      const n = kit.channels(mode, ctx.destination.maxChannelCount);
      // L'écoute ne prend pas une prise de la carte qu'un retour tient.
      checkJacks(jacksFor(frozen(mode), n));
      // Au casque sans `decoder` : celui qui est en service (un choix déjà
      // fait explicitement, D22 point 14) ; aucun en service : refus codé.
      const filters =
        mode.mode === "binaural" ? (listenOptions.decoder ?? decoding) : null;
      if (
        JSON.stringify(mode) === JSON.stringify(listening) &&
        filters === decoding
      )
        return;
      // Un retour multicanal a les canaux de l'écoute : ce qui part ne change
      // pas à cause d'un geste de la régie. On le ferme d'abord.
      for (const [id, o] of outputs)
        if (o.locked === true)
          throw refused(
            `la sortie « ${id} » a le format de l'écoute : fermez-la d'abord`,
          );
      const dec =
        mode.mode === "binaural"
          ? kit.decoder(ctx, filters ?? undefined)
          : null;
      const commits = [...placers.values()].map((p) => p.plan(mode, true));
      const pair = kit.route(ctx, mode);
      const remodes: (() => void)[] = [];
      for (const o of outputs.values())
        if (o.remode !== undefined) remodes.push(o.remode(mode));
      // Le rendu stéréo parallèle s'ouvre AVANT tout changement (creux,
      // balances, étages) : il porte alors ce que portent les bus.
      if (twinsWanted(mode)) openTwins();
      // Une copie gelée : changer l'objet passé ne change pas le mode en service.
      const now = frozen(mode);
      listening = now;
      listenChannels = n;
      const gen = ++modeGeneration;
      const start = ctx.currentTime;
      // Le creux : le master et le bus de solo descendent, et remontent
      // dans LISTEN_DIP_S, programmés dans le moteur.
      master.dip(LISTEN_DIP_S);
      soloBus.dip(LISTEN_DIP_S);
      // Plus de canaux : tout de suite — ce qui sonne garde les siens.
      if (n > busCount) setBusChannels(n);
      for (const commit of commits) commit();
      // Le solo vers la paire stéréo de la disposition, en fondu croisé.
      if (pair !== null || soloStage !== null) {
        const was = soloOut;
        retire(was, soloBus.output, soloStage);
        soloStage = pair;
        soloOut = staged(`${SOLO_BUS}:paire`, soloBus.output, pair, soloBus);
        if (monitor === "solo")
          swap(was, soloOut, [graph.speakers], LISTEN_DIP_S);
      }
      // Le master vers son décodeur au casque (ou plus), en fondu croisé.
      if (dec !== null || masterStage !== null) {
        const was = masterOut;
        retire(was, master.output, masterStage);
        masterStage = dec;
        masterOut = staged(
          `${MASTER_BUS}:binaural`,
          master.output,
          dec,
          master,
        );
        // Le nouveau câble monte au fond du creux : avant, le master porte
        // encore l'ancien format (au passage casque → 7.1, W et Y du bus
        // ambisonique fuiraient dans le centre et le LFE, −18 dB sous le
        // signal, mesuré) ; au fond, le creux l'a éteint (e⁻⁸).
        // (Par la sortie programme, s'il y en a une : sa ligne à retard est refaite.)
        rehear(LISTEN_DIP_S);
      }
      // Les sorties binaurales passent à l'étage du nouveau mode.
      for (const remode of remodes) remode();
      decoding = filters;
      // Au fond du creux : la destination prend ses canaux (à la montée
      // comme à la descente : jamais sous le son), les sorties en flux
      // changent de repli, le master rend ses canaux en trop, devenus
      // muets. Un mode plus récent annule ce rendez-vous. Hors ligne, aucun
      // minuteur : tout se fait tout de suite, sauf la réduction — un
      // nœud qui perd des canaux pendant le rendu les couperait net.
      const settle = (): void => {
        served = now;
        modeChannels = n;
        applyPatch();
        if (realtime && n < busCount) setBusChannels(n);
        // Autant de canaux, mais plus la même chose dedans (D22).
        else replaceInserts();
      };
      if (realtime) atAudio(gen, start + LISTEN_DIP_S, settle);
      else settle();
      // Retour au mode stéréo : les sorties reprennent les bus une fois le
      // creux remonté et les balances posées (20 τ : l'écart est sous le
      // bit de poids faible) — bus et jumeaux portent alors le même son.
      // Un minuteur en retard n'y change rien ; hors ligne, aucun minuteur :
      // le rendu parallèle reste.
      if (realtime && mode.mode === "stereo" && twinsOn)
        atAudio(gen, start + LISTEN_DIP_S + 20 * RAMP_TAU_S, closeTwins);
    },

    dispose() {
      // Les rendez-vous d'un changement de mode en cours n'ont plus d'objet.
      modeGeneration++;
      patchGeneration++;
      align?.close();
      align = null;
      graph.follow(null);
      delayWatchers.clear();
      if (sleepers.size > 0) {
        sleepers.clear();
        ctx.removeEventListener("statechange", wake);
      }
      // Retirer pendant le parcours d'une `Map` est défini : l'itérateur suit.
      // La ligne à retard du programme et son câble partent tout de suite.
      if (heardLine !== null) {
        graph.isolate(heard.id);
        unplug(heardLine.feed, heardLine.line);
        heardLine = null;
        heard = masterOut;
        heardAt = 0;
      }
      for (const id of outputs.keys()) desk.removeOutput(id);
      for (const id of channels.keys()) desk.removeChannel(id);
      for (const id of auxes.keys()) desk.removeAux(id);
      for (const o of aflOuts.values()) graph.isolate(o.id);
      for (const id of groups.keys()) {
        dropAfl(id);
        dropInserts(id);
        graph.removeBus(id);
      }
      groups.clear();
      dropInserts(MASTER_BUS);
      soloedGroups.clear();
      if (auditioned !== null) {
        graph.isolate(auditioned.outlet.id);
        auditioned.raw.disconnect(auditioned.sum);
        auditioned = null;
      }
      // Les jumeaux partent avec leurs bus, les entrées avec les tranches.
      aflOuts.clear();
      unstage(soloOut, soloBus.output, soloStage);
      unstage(masterOut, master.output, masterStage);
      graph.removeBus(SOLO_BUS);
      graph.removeBus(MASTER_BUS);
      graph.gateSpeakers(true);
      graph.patchSpeakers(null);
      // La destination rendue telle qu'avant le premier mode d'enceintes.
      if (destination !== null) {
        patches.clear();
        served = { mode: "stereo" };
        modeChannels = 2;
        setDestination();
        destination = null;
      }
    },
  };
  return desk;
}
