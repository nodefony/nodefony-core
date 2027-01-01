/**
 * Graphe — epic §9 `engine/AudioGraph.ts` et §10 « couche 1 » : des SOURCES
 * typées entrent, des BUS les additionnent, des CONNEXIONS les relient, et un
 * bus finit sur les haut-parleurs.
 *
 * Le graphe REÇOIT son contexte (epic §4.3) : temps réel ou
 * `OfflineAudioContext`, il ne fait pas la différence — c'est ce qui permet de
 * le prouver hors temps réel.
 *
 * Règles tenues ici :
 *  - une source porte un `kind` OBLIGATOIRE (epic §5) : c'est lui qui dit ce
 *    que les couches du dessus ont le droit de lui faire ;
 *  - une source `broadcast` n'a AUCUN nœud à elle : sa sortie est le nœud
 *    reçu, et ses connexions sont des câbles directs (0 dB, sans rampe) ;
 *  - toute autre connexion est un `GainNode` mené en rampe : brancher ou
 *    débrancher à chaud ne produit aucune discontinuité ;
 *  - un bus est un `GainNode` où ses entrées s'additionnent (Web Audio API
 *    §1.5, « fan-in ») et dont le gain est le fader, suivi d'un second pour
 *    son mute — entre les deux, le point d'écoute AFL du solo ;
 *  - le graphe reste sans cycle : une boucle sans retard est muette dans
 *    Web Audio (§1.5.2), on la refuse au branchement.
 */
import { MediaPolicyError } from "../../model/policy";
import type { ChannelLayout, Gain, SourceKind } from "../../model/types";
import { RAMP_TAU_S, dbToGain } from "../../model/units";
import { rampAt, rampTo } from "./Ramp";

/**
 * Comment un `<audio>`/`<video>` est nourri, tel que le lecteur le nomme :
 * MSE par hls.js (adresse `blob:`), HLS natif (refusé), ou un flux d'une
 * AUTRE origine qui l'autorise par CORS (radio sur Internet) — l'élément doit
 * alors porter `crossOrigin`, sinon Web Audio ne reçoit que du silence
 * (Web Audio API §1.25, sortie « muette » d'une source sans CORS).
 */
export type MediaTransport = "mse" | "native" | "cors";

/** Ce qui sort du son : une source, un bus, une tranche. */
export interface IOutlet {
  /**
   * Son nom dans le graphe : celui de sa source, de sa tranche ou de son bus.
   */
  readonly id: string;
  /** Le nœud d'où sort le son. */
  readonly output: AudioNode;
  /** Le type de ce qui sort : `broadcast` impose un câble direct. */
  readonly kind?: SourceKind | undefined;
  /** La tranche ou le bus dont cette prise porte le son ; absent : `id`. */
  readonly owner?: string | undefined;
}

/** Ce qui reçoit du son : un bus, une tranche, les haut-parleurs. */
export interface IInlet {
  /** Son nom dans le graphe. */
  readonly id: string;
  /** Le nœud où brancher. */
  readonly input: AudioNode;
}

interface ISourceBase {
  /** OBLIGATOIRE, sans défaut : voix, musique, ou apport à ne pas toucher. */
  kind: SourceKind;
  /** Nom affiché ; à défaut, l'identifiant. */
  label?: string | undefined;
  /**
   * Canaux de ce qui entre, si l'appelant le sait (sinon : lu sur la piste,
   * ou stéréo). DÉCLARÉ `"mono"`, il l'est vraiment : ce qui arrive sur deux
   * canaux est sommé en ½(G + D) dès l'entrée — un micro que le navigateur
   * ouvre en stéréo (Chrome, traitements coupés) reste une voix mono.
   */
  layout?: ChannelLayout | undefined;
}

/** Un `<audio>` / `<video>` (une fois par élément, pour toujours : cf `AudioEngine`). */
export interface IElementSource extends ISourceBase {
  /**
   * L'élément : il reste lié au contexte pour toujours, même retiré du graphe.
   */
  readonly element: HTMLMediaElement;
  /**
   * Comment il est nourri ; `native` est refusé (Web Audio n'en aurait que du
   * silence).
   */
  readonly transport: MediaTransport;
}
/** Un flux (micro, WebRTC, `captureStream()`). */
export interface IStreamSource extends ISourceBase {
  /**
   * Le flux ; seul son son est pris. L'arrêter (`track.stop()`) reste à
   * l'appelant.
   */
  readonly stream: MediaStream;
}
/** Une piste audio seule (consumer WebRTC). */
export interface ITrackSource extends ISourceBase {
  /** La piste, de son. L'arrêter reste à l'appelant. */
  readonly track: MediaStreamTrack;
}
/** Un nœud du même contexte : oscillateur, tampon lu en boucle, sortie d'un worklet. */
export interface INodeSource extends ISourceBase {
  /** Le nœud, du MÊME contexte que le graphe. */
  readonly node: AudioNode;
}

/** D'où vient une source : le champ de {@link SourceSpec} qui l'a décrite. */
export type SourceOrigin = "element" | "stream" | "track" | "node";

/** `T` d'origine `K`, et d'aucune autre : le compilateur refuse d'en donner deux. */
export type OneOrigin<T, K extends SourceOrigin> = T & {
  readonly [Other in Exclude<SourceOrigin, K>]?: undefined;
};

/** Ce qu'on branche : exactement UNE origine, et toujours un `kind`. */
export type SourceSpec =
  | OneOrigin<IElementSource, "element">
  | OneOrigin<IStreamSource, "stream">
  | OneOrigin<ITrackSource, "track">
  | OneOrigin<INodeSource, "node">;

/**
 * Une nouvelle entrée pour une source déjà branchée (`replaceInput`) : un
 * flux, une piste ou un nœud — pas un élément média (tenu par le moteur, une
 * fois pour toujours). Le `kind` et la disposition DÉCLARÉE restent ceux de
 * la source.
 */
export type SourceInput =
  | OneOrigin<Pick<IStreamSource, "stream">, "stream">
  | OneOrigin<Pick<ITrackSource, "track">, "track">
  | OneOrigin<Pick<INodeSource, "node">, "node">;

/**
 * Durée du fondu d'un changement d'entrée (30 ms, à puissance constante) :
 * assez long pour qu'aucun échantillon ne saute (ADR D5), assez court pour
 * qu'on n'entende pas deux micros à la fois.
 */
export const INPUT_SWAP_S = 0.03;

/** Points des courbes de fondu (64 : la rampe est interpolée entre eux). */
const SWAP_POINTS = 64;
/**
 * Les courbes du fondu à puissance constante, calculées UNE fois : le
 * navigateur en fait sa copie à chaque appel (Web Audio API,
 * `AudioParam.setValueCurveAtTime()`, argument `values` : « an internal copy
 * of the curve is created »), on peut donc les partager.
 */
const SWAP_DOWN = new Float32Array(SWAP_POINTS);
const SWAP_UP = new Float32Array(SWAP_POINTS);
for (let i = 0; i < SWAP_POINTS; i++) {
  const x = (i / (SWAP_POINTS - 1)) * (Math.PI / 2);
  SWAP_DOWN[i] = Math.cos(x);
  SWAP_UP[i] = Math.sin(x);
}

/** Les canaux d'une source : ce qui entre, ce qui sort. */
export interface ISourceLayout {
  /** Ce qui entre (observé ou déclaré). */
  readonly input: ChannelLayout;
  /**
   * Ce qui sort : `"stereo"` (défaut ; un mono est copié à gauche et à droite)
   * ou `"mono"` (somme normalisée `½(G + D)`, Web Audio API §4.2). Bascule
   * FRANCHE (`channelCount`) : pour un passage en fondu, le bouton mono de la
   * tranche. Interdit sur `broadcast`. Une source à disposition NOMMÉE
   * (`"5.1"`, `"7.1"`, D21) sort à ses N canaux, et la garde (lecture seule).
   */
  // oxlint-disable-next-line typescript/related-getter-setter-pairs -- une source multicanale rend "5.1", que personne ne peut demander
  get output(): ChannelLayout;
  set output(next: "mono" | "stereo");
}

/** Une source branchée, rendue par `attachSource`. */
export interface ISource extends IOutlet {
  /** Ce qu'elle est dans le graphe ({@link GraphRole}). */
  readonly role: "source";
  readonly kind: SourceKind;
  /** Nom affiché ; à défaut de nom donné, l'identifiant. */
  readonly label: string;
  /** Élément, flux, piste ou nœud. */
  readonly origin: SourceOrigin;
  /** Ses canaux ; `layout.output` se règle à chaud. */
  readonly layout: ISourceLayout;
}

/** Le fader et le mute d'un bus à sa naissance (0 dB, ouvert). */
export interface IBusBirth {
  /** En dB. */
  readonly faderDb?: Gain | undefined;
  readonly muted?: boolean | undefined;
}

/**
 * Un bus : un point où des sons s'additionnent, avec son fader et son mute.
 * Rendu par `createBus`.
 */
export interface IBus extends IInlet, IOutlet {
  /** Ce qu'il est dans le graphe ({@link GraphRole}). */
  readonly role: "bus";
  /** Nom affiché. */
  readonly label: string;
  /** Fader du bus, en dB (`-Infinity` = fermé). */
  readonly faderDb: Gain;
  /** Coupé par `mute` ; le fader garde sa valeur. */
  readonly muted: boolean;
  /**
   * Point d'écoute « après le fader, avant le mute » : ce qu'un solo AFL
   * (« after-fader listen ») prend. Une dérivation seulement. Des inserts
   * posés (`insertAt`), c'est leur sortie : à relire.
   */
  readonly postFader: AudioNode;
  /**
   * Pose des inserts (`first … last`, une chaîne qui rend ce qu'elle reçoit)
   * après le fader et avant le mute : un limiteur y borne ce qui sort
   * vraiment, fader compris. Une fois par bus.
   */
  readonly insertAt: (first: AudioNode, last: AudioNode) => void;
  /** Règle le niveau, en dB, en rampe ; `-Infinity` ferme. */
  fader(db: Gain): void;
  /** Coupe ou rouvre, en rampe, sans toucher au fader. */
  mute(on: boolean): void;
  /** Canaux de la somme : 2 au départ (mixage « speakers »). */
  readonly channels: number;
  /**
   * Change les canaux de la somme (1 à 32). Au-delà de deux, aucun mixage
   * implicite (« discrete ») : une stéréo y garde ses canaux 0 et 1, une
   * entrée à N canaux les garde tous (ADR média, D14). Franc : à faire quand
   * les canaux retirés sont muets.
   */
  setChannels(count: number): void;
  /**
   * Un creux de niveau (D5) : la sortie descend vers zéro, puis remonte
   * `holdS` secondes plus tard (vers zéro si le bus est coupé). Programmé en
   * entier dans le moteur : il tient hors ligne comme en temps réel. Le mute
   * et le fader restent ce qu'ils étaient.
   */
  dip(holdS: number): void;
  /**
   * Le jumeau stéréo du bus, s'il est ouvert : une seconde somme, à deux
   * canaux (« speakers »), qui suit le fader et le mute du bus — mais ni ses
   * creux, ni ses changements de canaux. Ce qu'on y branche est à la charge
   * de l'appelant (la console y fait le rendu stéréo d'une scène placée).
   */
  readonly twin: IBusTwin | null;
  /** Ouvre le jumeau (ou rend celui qui est ouvert), au fader et au mute du bus. */
  openTwin(): IBusTwin;
  /** Ferme le jumeau : ses câbles du graphe et ses nœuds. */
  closeTwin(): void;
}

/** Le jumeau stéréo d'un bus ({@link IBus.twin}). */
export interface IBusTwin extends IInlet, IOutlet {
  /** Après le fader, avant le mute : le point AFL du jumeau. */
  readonly postFader: AudioNode;
  /** Comme {@link IBus.insertAt}. */
  readonly insertAt: (first: AudioNode, last: AudioNode) => void;
}

/** La sortie physique du contexte : le bout du graphe. */
export interface ISpeakers extends IInlet {
  /** Ce qu'elle est dans le graphe ({@link GraphRole}). */
  readonly role: "speakers";
}

/** Un câble posé ; `live` faux : il s'éteint, en fondu. */
export interface IGraphWire {
  readonly from: IOutlet;
  readonly to: IInlet;
  readonly live: boolean;
}
/** Ce qui se glisse au bout des câbles (l'attente d'un chemin en avance). */
export interface IGraphFollower {
  /** Le nœud où ce câble atterrit : `to.input`, ou une étape qui y mène. */
  readonly land: (from: IOutlet, to: IInlet) => AudioNode;
  /** Un câble posé ou défait, un bus qui change de canaux. */
  readonly changed: () => void;
}

/** Réglages d'un câble (`connect`). */
export interface IConnectOptions {
  /** Niveau de l'envoi, en dB (défaut 0). Refusé sur `broadcast`. */
  readonly gainDb?: Gain | undefined;
  /** Câble fixe : branché d'un coup, sans `GainNode` (une source vers SA tranche). */
  readonly fixed?: boolean | undefined;
  /**
   * Le câble va à zéro (ou y reste), puis monte après `delayS` secondes du
   * moteur (programmé dans le moteur : rien ne dépend d'un minuteur). La moitié montante d'un fondu
   * croisé qui attend le fond d'un creux : ce que porte encore la sortie
   * avant ce fond n'y passe pas. Sans effet sur un câble fixe.
   */
  readonly delayS?: number | undefined;
}

/** Un câble posé, rendu par `connect`. */
export interface IConnection {
  /** L'identifiant de ce qui sort. */
  readonly from: string;
  /** L'identifiant de ce qui reçoit. */
  readonly to: string;
  /** Le niveau de l'envoi, en dB ; toujours 0 sur un câble direct. */
  readonly gainDb: Gain;
  /** Câble direct (aucun nœud) : `fixed`, ou source `broadcast`. */
  readonly direct: boolean;
  /** Change le niveau de l'envoi, en rampe. */
  gain(db: Gain): void;
}

/**
 * Ce qu'est un point du graphe. `insert` : un traitement posé sur une tranche
 * ou un bus.
 */
export type GraphRole = "source" | "bus" | "speakers" | "insert";

/** Un point du graphe, dans la photo de {@link IGraphDump}. */
export interface IGraphNode {
  /** Son identifiant : celui des câbles. */
  id: string;
  /** Ce qu'il est. */
  role: GraphRole;
  /** Nom à afficher. */
  label: string;
  /** Le type d'une source ; absent ailleurs. */
  kind?: SourceKind;
}

/** Un câble, dans la photo de {@link IGraphDump}. */
export interface IGraphEdge {
  /** Identifiant du point de départ. */
  readonly from: string;
  /** Identifiant du point d'arrivée. */
  readonly to: string;
  /** Niveau de l'envoi, en dB. */
  readonly gainDb: Gain;
  /** Sans `GainNode` : câble fixe, ou source `broadcast`. */
  readonly direct: boolean;
}

/** L'état du graphe, pour le dessiner (schéma du signal, debugbar). */
export interface IGraphDump {
  /** Les points. */
  readonly nodes: IGraphNode[];
  /** Les câbles. */
  readonly edges: IGraphEdge[];
}

/**
 * Pourquoi le graphe refuse : `duplicate` identifiant déjà pris, `unknown`
 * identifiant absent, `cycle` le câble ferait une boucle, `unsupported`
 * impossible ici, `delay` un insert qui retarderait trop (`INSERT_DELAY_MAX_S`).
 */
export type GraphReason =
  "duplicate" | "unknown" | "cycle" | "unsupported" | "delay";

/**
 * Un refus du graphe, de la console ou de leurs inserts. Lire `reason`, jamais
 * le message.
 */
export class MediaGraphError extends Error {
  /** Le code stable du refus. */
  readonly reason: GraphReason;
  constructor(reason: GraphReason, message: string) {
    super(message);
    this.name = "MediaGraphError";
    this.reason = reason;
  }
}

/** Ce que le graphe demande au moteur pour un élément média (cf `AudioEngine`). */
export interface IElementPort {
  /** Le nœud source de cet élément (créé une fois, mémorisé). Lève `MediaRouteError`. */
  acquire(spec: IElementSource): AudioNode;
  /** La source quitte le graphe : l'élément retrouve le son direct. */
  release(element: HTMLMediaElement): void;
}

/** Réglages du graphe. */
export interface IAudioGraphOptions {
  /**
   * Qui donne le nœud d'un élément média ; absent : brancher un élément est
   * refusé (`unsupported`). Le moteur le fournit.
   */
  readonly elements?: IElementPort | undefined;
}

/**
 * Le graphe du son : des sources, des bus, des câbles. Dans une page, le
 * prendre dans `IAudioEngine.graph` ; seul, il sert un rendu hors temps réel.
 */
export interface IAudioGraph {
  /** Le contexte reçu. */
  readonly context: BaseAudioContext;
  /** La sortie physique (`destination`). */
  readonly speakers: ISpeakers;
  /** Les sources branchées, dans l'ordre. */
  readonly sources: readonly ISource[];
  /** Les bus ouverts, dans l'ordre. */
  readonly buses: readonly IBus[];
  /**
   * Fait entrer une source ; elle ne s'entend qu'une fois reliée (`connect`).
   * @throws MediaGraphError `duplicate` (identifiant pris), `unsupported`
   *   (impossible dans ce contexte)
   * @throws MediaRouteError un élément média refusé
   */
  attachSource(id: string, spec: SourceSpec): ISource;
  /**
   * Change l'ENTRÉE d'une source branchée, sans rien d'autre : un micro pour
   * un autre, en direct. Fondu enchaîné à puissance constante
   * (`INPUT_SWAP_S`), puis la nouvelle entrée est branchée en direct — aucun
   * nœud ne reste. Tout ce qui suit (tranche, réglages, câbles) est inchangé.
   * Deux appels de suite s'enchaînent. La promesse se résout quand
   * l'ancienne entrée est débranchée : c'est alors à l'appelant de l'arrêter
   * (`track.stop()`). Dans un contexte hors ligne, elle se résout tout de
   * suite (les deux gains du fondu restent, à l'identité une fois fini).
   *
   * @throws MediaGraphError `unknown` (source absente), `unsupported`
   *   (élément média, `broadcast` : la source est sa sortie, flux hors temps réel)
   */
  replaceInput(id: string, input: SourceInput, fadeS?: number): Promise<void>;
  /**
   * Le nœud d'une entrée (flux, piste, nœud), sans le brancher : pour
   * l'écouter à part (`IConsole.audition`).
   *
   * @throws MediaGraphError `unsupported` : flux hors temps réel
   */
  inputNode(input: SourceInput): AudioNode;
  /**
   * Le nœud du son d'un élément média, sans le brancher (un seul par élément,
   * pour toujours). L'élément ne va plus aux haut-parleurs : à l'appelant de
   * brancher le nœud, et de l'en débrancher.
   *
   * @throws MediaGraphError `unsupported` : ce graphe n'a pas de moteur
   * @throws MediaRouteError : son que Web Audio n'aurait pas (CORS, HLS natif), moteur éteint
   */
  elementNode(spec: Pick<IElementSource, "element" | "transport">): AudioNode;
  /** Retire la source et tous ses câbles. */
  detachSource(id: string): void;
  /** `born` : le bus naît à ce fader et à ce mute, sans rampe — rien ne passe avant. */
  createBus(id: string, label?: string, born?: IBusBirth): IBus;
  /** Retire le bus et tous ses câbles. Sans effet s'il est inconnu. */
  removeBus(id: string): void;
  /** Relie `from` à `to` (idempotent : rappelé, il ne fait que régler le niveau). */
  connect(from: IOutlet, to: IInlet, options?: IConnectOptions): IConnection;
  /** Défait le câble, en fondu s'il porte un gain. */
  disconnect(from: IOutlet, to: IInlet): void;
  /**
   * Un câble les relie-t-il directement ? Un câble qui s'éteint ne compte plus.
   */
  connected(from: IOutlet, to: IInlet): boolean;
  /** Retire tout ce qui touche à ce point (tranche qui s'en va). */
  isolate(id: string): void;
  /**
   * Le BRASSAGE de sortie, comme la baie d'une régie : `map[k]` est le canal
   * qui sort sur le canal `k` de la sortie physique. `null`, ou l'identité :
   * aucun nœud, tout va droit à la destination. Sinon un `ChannelSplitter`
   * et un `ChannelMerger` (N canaux, sans mixage) devant la destination, et
   * tout ce qui va aux haut-parleurs y est rebranché. Corrige un câblage dont
   * les canaux sont inversés sans toucher au système. `-1` : rien ne sort sur
   * ce canal-là — l'écoute part alors ailleurs que sur les N premiers. Franc :
   * à poser quand ce qui va aux haut-parleurs est muet (`gateSpeakers`).
   *
   * @throws MediaGraphError `unsupported` : deux canaux sur la même sortie, un
   *   canal perdu, plus de 32 sorties
   */
  patchSpeakers(map: readonly number[] | null): void;
  /**
   * Ferme (ou rouvre), en rampe (D5), le TRONC des haut-parleurs : un
   * `GainNode` par où passe tout ce qui y va, et rien d'autre — un retour
   * sur la carte (D25) ne l'entend pas. Posé au premier appel : à gain 1,
   * dans la même tâche, le même signal.
   */
  gateSpeakers(open: boolean): void;
  /** Le brassage en service ; `null` : direct. */
  readonly speakerPatch: readonly number[] | null;
  /** Les câbles posés, ceux qui s'éteignent compris. */
  readonly wires: readonly IGraphWire[];
  /**
   * Fait atterrir tous les câbles, ceux d'après compris, là où `follower` le
   * dit ; rappelé, il les repose. `null` : droit au but.
   */
  follow(follower: IGraphFollower | null): void;
  /** Une photo du graphe, neuve à chaque appel. */
  dump(): IGraphDump;
}

/**
 * Le brassage vérifié et réduit : `null` pour aucun ou l'identité.
 *
 * @throws MediaGraphError `unsupported` : cf `IAudioGraph.patchSpeakers`
 */
export function checkPatch(
  map: readonly number[] | null,
): readonly number[] | null {
  // 1 à 32 sorties (Web Audio §1.11) ; les canaux 0 … N − 1, chacun une fois.
  const used = (map ?? [0]).filter((c) => c !== -1);
  const n = used.length;
  if (
    n < 1 ||
    (map?.length ?? 1) > 32 ||
    new Set(used).size !== n ||
    !used.every((c) => Number.isInteger(c) && c >= 0 && c < n)
  )
    throw new MediaGraphError("unsupported", "brassage invalide");
  return map === null || map.every((c, k) => c === k) ? null : map;
}

interface IWire {
  from: IOutlet;
  to: IInlet;
  /** Où il atterrit : `to.input`, sauf avis de `follow`. */
  dest: AudioNode;
  /** `null` : câble direct. */
  node: GainNode | null;
  gainDb: Gain;
  /** `false` : en cours de fondu vers zéro, sera retiré. */
  live: boolean;
  timer: ReturnType<typeof setTimeout> | null;
}

interface ISourceEntry {
  source: ISource;
  raw: AudioNode;
  /** La disposition DÉCLARÉE à l'attache (`null` : observée sur l'entrée). */
  declared: ChannelLayout | null;
  /**
   * Les étages d'un changement d'entrée en cours de fondu (hors ligne : ils
   * restent) ; le dernier porte l'entrée en service. `old` : ce qui
   * nourrissait l'entrée de la source avant lui.
   */
  fades: { old: AudioNode; out: GainNode; in: GainNode }[];
  /** Les changements d'entrée, l'un après l'autre. */
  queue: Promise<void>;
  /** Met à jour l'origine et la disposition d'entrée annoncées. */
  rebind(origin: SourceOrigin, input: ChannelLayout): void;
  /** Premier nœud après `raw` : somme mono, sortie, ou `raw` lui-même. */
  inlet: AudioNode;
  element: HTMLMediaElement | null;
}

const key = (from: string, to: string) => `${from}\u0000${to}`;

/** Une rampe de {@link rampTo} (τ = `RAMP_TAU_S`), suivie par le calcul. */
function followRamp(start: number): {
  at(t: number): number;
  set(t: number, target: number): void;
} {
  let t0 = 0;
  let from = start;
  let to = start;
  const at = (t: number): number =>
    to + (from - to) * Math.exp(-Math.max(0, t - t0) / RAMP_TAU_S);
  return {
    at,
    set(t, target) {
      // Une rampe finie (20 τ : l'écart est sous le bit de poids faible)
      // n'a plus rien à calculer — le cas d'un geste isolé.
      from = t - t0 > 20 * RAMP_TAU_S ? to : at(t);
      t0 = t;
      to = target;
    },
  };
}

/** Seul un contexte temps réel sait lire un flux (et voit le temps passer). */
const isRealtime = (ctx: BaseAudioContext): ctx is AudioContext =>
  "createMediaStreamSource" in ctx;

const originOf = (spec: SourceSpec | SourceInput): SourceOrigin =>
  spec.node !== undefined
    ? "node"
    : spec.element !== undefined
      ? "element"
      : spec.stream !== undefined
        ? "stream"
        : "track";

const layoutOf = (count: number): ChannelLayout =>
  count === 1 ? "mono" : count === 2 ? "stereo" : count;

/** Temps laissé à un fondu vers zéro avant de retirer le câble : 8 τ ≈ −70 dB. */
const FADE_OUT_MS = RAMP_TAU_S * 8 * 1000;

/**
 * Ouvre un graphe sur un contexte donné, temps réel ou `OfflineAudioContext`.
 * Une page passe plutôt par `createAudioEngine`, qui tient aussi le contexte.
 */
export function createAudioGraph(
  ctx: BaseAudioContext,
  options: IAudioGraphOptions = {},
): IAudioGraph {
  const sources = new Map<string, ISourceEntry>();
  const buses = new Map<string, IBus>();
  const wires = new Map<string, IWire>();
  let follower: IGraphFollower | null = null;
  const landOf = (from: IOutlet, to: IInlet): AudioNode =>
    follower === null ? to.input : follower.land(from, to);
  const labels = new Map<string, string>();
  /** Où vont les haut-parleurs : la destination, ou l'entrée du brassage. */
  let speakersIn: AudioNode = ctx.destination;
  let patch: {
    readonly map: readonly number[];
    readonly split: ChannelSplitterNode;
    readonly merge: ChannelMergerNode;
  } | null = null;
  /** Le tronc des haut-parleurs (`gateSpeakers`), et s'il est ouvert. */
  let trunk: GainNode | null = null;
  let trunkOpen = true;
  /** Ce qui va aux haut-parleurs passe à `next`, dans la même tâche. */
  const moveSpeakers = (next: AudioNode): void => {
    const was = speakersIn;
    speakersIn = next;
    for (const w of wires.values())
      if (w.to.id === speakers.id) {
        const out = w.node ?? w.from.output;
        out.connect(next);
        out.disconnect(was);
        w.dest = next;
      }
  };
  /** Le tronc, posé au besoin entre les câbles et la destination. */
  const needTrunk = (): GainNode => {
    if (trunk === null) {
      trunk = ctx.createGain();
      trunk.connect(ctx.destination);
      moveSpeakers(trunk);
    }
    return trunk;
  };
  const speakers: ISpeakers = {
    id: "speakers",
    role: "speakers",
    get input() {
      return speakersIn;
    },
  };

  const taken = (id: string) =>
    id === speakers.id || sources.has(id) || buses.has(id);
  const claim = (id: string) => {
    if (taken(id))
      throw new MediaGraphError("duplicate", `« ${id} » existe déjà`);
  };

  /** `to` mène-t-il déjà à `from` ? (parcours des câbles posés) */
  const reaches = (start: string, goal: string): boolean => {
    const seen = new Set<string>();
    const todo = [start];
    for (let at = todo.pop(); at !== undefined; at = todo.pop()) {
      if (at === goal) return true;
      if (seen.has(at)) continue;
      seen.add(at);
      for (const w of wires.values()) if (w.from.id === at) todo.push(w.to.id);
    }
    return false;
  };

  /** Le câble du fader au mute d'un bus, où se posent ses inserts. */
  const seamOf = (from: AudioNode, to: AudioNode) => {
    let end = from;
    return {
      /** Ce qui arrive au mute : le fader, ou la sortie des inserts. */
      get end() {
        return end;
      },
      insertAt: (first: AudioNode, last: AudioNode): void => {
        end.connect(first);
        last.connect(to);
        end.disconnect(to);
        end = last;
      },
    };
  };

  const unplug = (w: IWire) => {
    if (w.timer !== null) clearTimeout(w.timer);
    w.timer = null;
    if (w.node === null) w.from.output.disconnect(w.dest);
    else {
      w.from.output.disconnect(w.node);
      w.node.disconnect();
    }
    wires.delete(key(w.from.id, w.to.id));
    follower?.changed();
  };

  const rawNode = (spec: SourceSpec): AudioNode => {
    if (spec.node !== undefined) return spec.node;
    if (spec.element !== undefined) {
      if (options.elements === undefined)
        throw new MediaGraphError(
          "unsupported",
          "ce graphe ne sait pas brancher un élément média (pas de moteur)",
        );
      return options.elements.acquire(spec);
    }
    if (!isRealtime(ctx))
      throw new MediaGraphError(
        "unsupported",
        "un flux ne se lit que dans un contexte temps réel",
      );
    return ctx.createMediaStreamSource(
      spec.stream ?? new MediaStream([spec.track]),
    );
  };

  const inputLayout = (spec: SourceSpec): ChannelLayout => {
    if (spec.layout !== undefined) return spec.layout;
    const track = spec.track ?? spec.stream?.getAudioTracks()[0];
    const count = track?.getSettings().channelCount;
    return count === undefined ? "stereo" : layoutOf(count);
  };

  const graph: IAudioGraph = {
    context: ctx,
    speakers,
    get sources() {
      return [...sources.values()].map((e) => e.source);
    },
    get buses() {
      return [...buses.values()];
    },

    attachSource(id, spec) {
      claim(id);
      const { kind } = spec;
      const raw = rawNode(spec);
      /** Le nœud où la source est branchée (elle-même si rien n'est inséré). */
      let inlet: AudioNode = raw;
      let input = inputLayout(spec);
      let origin = originOf(spec);
      const label = spec.label ?? id;
      let source: ISource;
      if (kind === "broadcast") {
        // Aucun nœud : ce qui sort EST ce qui est entré.
        source = {
          id,
          role: "source",
          kind,
          label,
          origin,
          output: raw,
          layout: {
            input,
            get output() {
              return input;
            },
            set output(_next: ChannelLayout) {
              throw new MediaPolicyError(kind, "channels");
            },
          },
        };
      } else {
        // Sortie stéréo explicite : un mono y est copié à gauche et à droite.
        // Une disposition NOMMÉE (D21) garde ses N canaux, sans mixage.
        const named = spec.layout === "5.1" ? 6 : spec.layout === "7.1" ? 8 : 0;
        const out = ctx.createGain();
        out.channelCount = named === 0 ? 2 : named;
        out.channelCountMode = "explicit";
        out.channelInterpretation = named === 0 ? "speakers" : "discrete";
        inlet = out;
        if (spec.layout === "mono") {
          // Déclaré mono : sommé ½(G + D) (Web Audio §4.2), puis recopié G/D.
          const sum = ctx.createGain();
          sum.channelCount = 1;
          sum.channelCountMode = "explicit";
          sum.channelInterpretation = "speakers";
          raw.connect(sum).connect(out);
          inlet = sum;
        } else raw.connect(out);
        let output: ChannelLayout =
          named === 0 ? "stereo" : (spec.layout ?? "stereo");
        source = {
          id,
          role: "source",
          kind,
          label,
          get origin() {
            return origin;
          },
          output: out,
          layout: {
            get input() {
              return input;
            },
            get output() {
              return output;
            },
            set output(next: ChannelLayout) {
              // Multicanale : sa sortie EST sa disposition (D21, point 1).
              if (named !== 0) {
                if (next === output) return;
                throw new MediaPolicyError(kind, "channels", named);
              }
              if (next !== "mono" && next !== "stereo")
                throw new MediaGraphError(
                  "unsupported",
                  "sortie d'une source : « mono » ou « stereo »",
                );
              output = next;
              // Un seul canal « explicit » : les entrées y sont sommées par
              // `½(G + D)` ; en aval, ce mono est recopié à gauche et à droite.
              out.channelCount = next === "mono" ? 1 : 2;
            },
          },
        };
      }
      labels.set(id, label);
      sources.set(id, {
        source,
        raw,
        inlet,
        element: spec.element ?? null,
        declared: spec.layout ?? null,
        fades: [],
        queue: Promise.resolve(),
        rebind(o, l) {
          origin = o;
          input = l;
        },
      });
      return source;
    },

    inputNode(input) {
      // Le `kind` ne joue pas : `rawNode` ne lit que l'origine.
      return rawNode({ ...input, kind: "voice" });
    },

    elementNode(spec) {
      // Le `kind` ne joue pas : `rawNode` ne lit que l'origine.
      return rawNode({ ...spec, kind: "music" });
    },

    replaceInput(id, input, fadeS = INPUT_SWAP_S) {
      const entry = sources.get(id);
      if (entry === undefined) throw new MediaGraphError("unknown", id);
      if (entry.element !== null || entry.source.output === entry.raw)
        throw new MediaGraphError(
          "unsupported",
          `« ${id} » : l'entrée d'un élément média ou d'un programme protégé ne se change pas`,
        );
      // Levé tout de suite (flux hors temps réel), avant d'attendre quoi que ce soit.
      const next = rawNode({ ...input, kind: entry.source.kind });
      const origin = originOf(input);
      const layout =
        entry.declared ?? inputLayout({ ...input, kind: entry.source.kind });
      const swap = (): Promise<void> => {
        if (sources.get(id) !== entry) {
          // Retirée entre-temps : la nouvelle entrée n'a nulle part où aller.
          return Promise.resolve();
        }
        // Ce qui nourrit l'entrée de la source : l'entrée en service, ou le
        // gain du fondu précédent resté branché (hors ligne).
        const old = entry.fades.at(-1)?.in ?? entry.raw;
        const out = ctx.createGain();
        const inn = ctx.createGain();
        inn.gain.value = 0;
        // Dans la même tâche : appliqué au même quantum, aucun trou.
        old.disconnect(entry.inlet);
        old.connect(out).connect(entry.inlet);
        next.connect(inn).connect(entry.inlet);
        const t0 = ctx.currentTime;
        if (fadeS > 0) {
          out.gain.setValueCurveAtTime(SWAP_DOWN, t0, fadeS);
          inn.gain.setValueCurveAtTime(SWAP_UP, t0, fadeS);
        } else {
          out.gain.value = 0;
          inn.gain.value = 1;
        }
        entry.raw = next;
        entry.fades.push({ old, out, in: inn });
        entry.rebind(origin, layout);
        // Hors ligne, le temps du rendu n'est pas celui des minuteurs : les
        // gains restent (à l'identité une fois le fondu fini).
        if (!isRealtime(ctx)) return Promise.resolve();
        return new Promise<void>((resolve) => {
          setTimeout(
            () => {
              // En temps réel, les changements s'enchaînent : ce fondu est le seul.
              if (entry.fades.length === 1 && entry.fades[0]?.in === inn) {
                // La nouvelle entrée en direct, dans la même tâche : à gain 1, le même signal.
                next.disconnect(inn);
                next.connect(entry.inlet);
                old.disconnect(out);
                out.disconnect();
                inn.disconnect();
                entry.fades = [];
              }
              resolve();
            },
            // Le fondu, plus une marge : le rendu peut être en avance sur
            // `currentTime` d'un bloc ou deux.
            (fadeS + 0.1) * 1000,
          );
        });
      };
      entry.queue = entry.queue.then(swap);
      return entry.queue;
    },

    detachSource(id) {
      const entry = sources.get(id);
      if (entry === undefined) return;
      graph.isolate(id);
      if (entry.source.output !== entry.raw) {
        // Le PREMIER nœud après la source (la somme mono, ou la sortie) : la
        // source n'est branchée qu'à lui. Débrancher un câble absent lève
        // (InvalidAccessError) et interromprait tout le démontage.
        const last = entry.fades.at(-1);
        if (last === undefined) entry.raw.disconnect(entry.inlet);
        else {
          // En plein changement d'entrée : les gains des fondus partent.
          for (const f of entry.fades) f.old.disconnect(f.out);
          entry.raw.disconnect(last.in);
          for (const f of entry.fades) {
            f.out.disconnect();
            f.in.disconnect();
          }
          entry.fades = [];
        }
        if (entry.inlet !== entry.source.output) entry.inlet.disconnect();
        entry.source.output.disconnect();
      }
      sources.delete(id);
      labels.delete(id);
      if (entry.element !== null) options.elements?.release(entry.element);
    },

    createBus(id, label = id, born = {}) {
      claim(id);
      const node = ctx.createGain();
      node.channelCount = 2;
      node.channelCountMode = "explicit";
      node.channelInterpretation = "speakers";
      // Le mute est un second nœud : entre les deux, le point d'écoute AFL
      // (on doit pouvoir écouter un bus coupé, à son niveau de fader).
      const gate = ctx.createGain();
      node.connect(gate);
      const seam = seamOf(node, gate);
      let faderDb: Gain = Number.isNaN(born.faderDb) ? 0 : (born.faderDb ?? 0);
      let muted = born.muted ?? false;
      const level = dbToGain(faderDb);
      const open = muted ? 0 : 1;
      if (level !== 1) node.gain.value = level;
      if (muted) gate.gain.value = 0;
      let channels = 2;
      let twin:
        | (IBusTwin & { readonly sum: GainNode; readonly gate: GainNode })
        | null = null;
      // Le fader et le mute, suivis à la main : `.value` d'un AudioParam
      // retarde d'un bloc pendant une rampe, et un jumeau ouvert en cours de
      // rampe doit partir d'où elle EN EST.
      const faderLevel = followRamp(level);
      const muteLevel = followRamp(open);
      const bus: IBus = {
        id,
        role: "bus",
        label,
        input: node,
        output: gate,
        get postFader() {
          return seam.end;
        },
        insertAt: seam.insertAt,
        get faderDb() {
          return faderDb;
        },
        get muted() {
          return muted;
        },
        fader(db) {
          faderDb = Number.isNaN(db) ? 0 : db;
          // Le gain et l'horloge, une fois pour les deux sommes.
          const g = dbToGain(faderDb);
          const now = ctx.currentTime;
          rampAt(node.gain, g, now);
          faderLevel.set(now, g);
          if (twin !== null) rampAt(twin.sum.gain, g, now);
        },
        mute(on) {
          muted = on;
          const g = on ? 0 : 1;
          const now = ctx.currentTime;
          rampAt(gate.gain, g, now);
          muteLevel.set(now, g);
          if (twin !== null) rampAt(twin.gate.gain, g, now);
        },
        get twin() {
          return twin;
        },
        openTwin() {
          if (twin !== null) return twin;
          const sum = ctx.createGain();
          sum.channelCount = 2;
          sum.channelCountMode = "explicit";
          sum.channelInterpretation = "speakers";
          // Là où en est le fader (une rampe en cours : il la rejoint).
          sum.gain.value = faderLevel.at(ctx.currentTime);
          rampTo(ctx, sum.gain, dbToGain(faderDb));
          const mute = ctx.createGain();
          // Là où en est le mute (une rampe en cours : il la rejoint).
          mute.gain.value = muteLevel.at(ctx.currentTime);
          rampTo(ctx, mute.gain, muted ? 0 : 1);
          sum.connect(mute);
          const stereo = seamOf(sum, mute);
          twin = {
            id: `${id}:stéréo`,
            input: sum,
            output: mute,
            get postFader() {
              return stereo.end;
            },
            insertAt: stereo.insertAt,
            sum,
            gate: mute,
          };
          return twin;
        },
        closeTwin() {
          if (twin === null) return;
          graph.isolate(twin.id);
          twin.input.disconnect();
          twin.output.disconnect();
          twin = null;
        },
        get channels() {
          return channels;
        },
        setChannels(count) {
          // Le nœud d'abord : s'il refuse (compte hors bornes), le bus ne ment pas.
          node.channelCount = count;
          node.channelInterpretation = count > 2 ? "discrete" : "speakers";
          channels = count;
          follower?.changed();
        },
        dip(holdS) {
          // La rampe de D5 (τ = RAMP_TAU_S), ni plus raide ni plus lente :
          // au fond, après `holdS`, elle a parcouru holdS / τ constantes.
          rampTo(ctx, gate.gain, 0);
          gate.gain.setTargetAtTime(
            muted ? 0 : 1,
            ctx.currentTime + holdS,
            RAMP_TAU_S,
          );
        },
      };
      buses.set(id, bus);
      labels.set(id, label);
      return bus;
    },

    removeBus(id) {
      const bus = buses.get(id);
      if (bus === undefined) return;
      bus.closeTwin();
      graph.isolate(id);
      bus.input.disconnect();
      bus.output.disconnect();
      buses.delete(id);
      labels.delete(id);
    },

    connect(from, to, opts = {}) {
      const k = key(from.id, to.id);
      const direct = opts.fixed === true || from.kind === "broadcast";
      if (opts.gainDb !== undefined && opts.gainDb !== 0 && direct) {
        if (from.kind === "broadcast")
          throw new MediaPolicyError("broadcast", "gain");
        throw new MediaGraphError(
          "unsupported",
          "un câble fixe ne porte pas de gain",
        );
      }
      let wire = wires.get(k);
      if (wire === undefined) {
        if (from.id === to.id || reaches(to.id, from.id))
          throw new MediaGraphError(
            "cycle",
            `relier « ${from.id} » à « ${to.id} » fermerait une boucle`,
          );
        let node: GainNode | null = null;
        const dest = landOf(from, to);
        if (direct) from.output.connect(dest);
        else {
          node = ctx.createGain();
          node.gain.value = 0;
          from.output.connect(node);
          node.connect(dest);
        }
        wire = { from, to, dest, node, gainDb: 0, live: true, timer: null };
        wires.set(k, wire);
      }
      const w = wire;
      if (w.timer !== null) clearTimeout(w.timer);
      w.timer = null;
      w.live = true;
      follower?.changed();
      w.gainDb = opts.gainDb ?? w.gainDb;
      if (w.node !== null) {
        const level = dbToGain(w.gainDb);
        const delay = opts.delayS ?? 0;
        if (delay > 0) {
          // Vers zéro (ou y rester) d'ici là, puis la montée : deux
          // `setTargetAtTime` enchaînés (node-web-audio-api ≥ 2.3.0 : avant,
          // le second faisait diverger le premier, web-audio-api-rs#658).
          const t = ctx.currentTime;
          rampAt(w.node.gain, 0, t);
          w.node.gain.setTargetAtTime(level, t + delay, RAMP_TAU_S);
        } else rampTo(ctx, w.node.gain, level);
      }
      return {
        from: from.id,
        to: to.id,
        direct: w.node === null,
        get gainDb() {
          return w.gainDb;
        },
        gain(db) {
          if (w.node === null) {
            if (from.kind === "broadcast")
              throw new MediaPolicyError("broadcast", "gain");
            throw new MediaGraphError(
              "unsupported",
              "un câble fixe ne porte pas de gain",
            );
          }
          w.gainDb = db;
          if (w.live) rampTo(ctx, w.node.gain, dbToGain(db));
        },
      };
    },

    disconnect(from, to) {
      const w = wires.get(key(from.id, to.id));
      if (!w?.live) return;
      if (w.node === null) {
        unplug(w);
        return;
      }
      w.live = false;
      follower?.changed();
      rampTo(ctx, w.node.gain, 0);
      // Hors temps réel, l'horloge du mur ne dit rien du rendu : le câble
      // reste, à zéro. En temps réel, il est retiré une fois le fondu fini.
      if (isRealtime(ctx))
        w.timer = setTimeout(() => {
          w.timer = null;
          if (!w.live) unplug(w);
        }, FADE_OUT_MS);
    },

    connected(from, to) {
      return wires.get(key(from.id, to.id))?.live === true;
    },

    patchSpeakers(map) {
      const want = checkPatch(map);
      // Le même brassage (deux réduits se comparent en texte) : rien à refaire.
      if (String(want) !== String(patch?.map ?? null)) {
        const stem = needTrunk();
        stem.disconnect();
        patch?.split.disconnect();
        patch?.merge.disconnect();
        patch = null;
        if (want === null) {
          stem.channelCount = 2;
          stem.channelCountMode = "max";
          stem.channelInterpretation = "speakers";
          stem.connect(ctx.destination);
        } else {
          // Autant de canaux que l'écoute en a : un séparateur ne mixe rien,
          // un son mono doit y arriver déjà monté en stéréo (Web Audio §1.10).
          const n = want.filter((c) => c !== -1).length;
          stem.channelCount = n;
          stem.channelCountMode = "explicit";
          stem.channelInterpretation = n > 2 ? "discrete" : "speakers";
          const split = ctx.createChannelSplitter(n);
          const merge = ctx.createChannelMerger(want.length);
          want.forEach((c, k) => {
            if (c !== -1) split.connect(merge, c, k);
          });
          stem.connect(split);
          merge.connect(ctx.destination);
          patch = { map: [...want], split, merge };
        }
      }
      // Plus de brassage, tronc ouvert : tout va droit, sans un nœud.
      if (want === null && trunk !== null && trunkOpen) {
        const stem = trunk;
        trunk = null;
        moveSpeakers(ctx.destination);
        stem.disconnect();
      }
    },

    gateSpeakers(open) {
      if (open && trunk === null) return;
      trunkOpen = open;
      rampTo(ctx, needTrunk().gain, open ? 1 : 0);
    },

    get speakerPatch() {
      return patch?.map ?? null;
    },

    isolate(id) {
      // Retirer pendant le parcours d'une `Map` est défini : l'itérateur suit.
      for (const w of wires.values())
        if (w.from.id === id || w.to.id === id) unplug(w);
    },

    get wires() {
      return [...wires.values()];
    },

    follow(next) {
      follower = next;
      for (const w of wires.values()) {
        const dest = landOf(w.from, w.to);
        if (dest === w.dest) continue;
        const out = w.node ?? w.from.output;
        out.connect(dest);
        out.disconnect(w.dest);
        w.dest = dest;
      }
    },

    dump() {
      const nodes = new Map<string, IGraphNode>();
      for (const { source: s } of sources.values())
        nodes.set(s.id, {
          id: s.id,
          role: "source",
          label: s.label,
          kind: s.kind,
        });
      for (const b of buses.values())
        nodes.set(b.id, { id: b.id, role: "bus", label: b.label });
      nodes.set(speakers.id, {
        id: speakers.id,
        role: "speakers",
        label: "haut-parleurs",
      });
      const edges: IGraphEdge[] = [];
      for (const w of wires.values()) {
        if (!w.live) continue;
        // Un point que le graphe n'a pas créé (une tranche) : un insert.
        for (const end of [w.from, w.to])
          if (!nodes.has(end.id)) {
            const node: IGraphNode = {
              id: end.id,
              role: "insert",
              label: labels.get(end.id) ?? end.id,
            };
            if ("kind" in end && end.kind !== undefined) node.kind = end.kind;
            nodes.set(end.id, node);
          }
        edges.push({
          from: w.from.id,
          to: w.to.id,
          gainDb: w.gainDb,
          direct: w.node === null,
        });
      }
      return { nodes: [...nodes.values()], edges };
    },
  };
  return graph;
}
