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
 *    en fait un flux par `addOutput(id, auxId)` ;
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
 * Sorties en flux et mix-minus (ADR #624, D6 ; nodefony-core#1095) :
 *
 *   bus (master, sous-groupe, aux) ══ sortie ─ MediaStreamAudioDestinationNode ─ .stream
 *   tranches de `from` sauf `exclude` ── envois post-fader ─ mix-minus ─ (idem)
 *
 *  - une SORTIE est un bus dont la destination est un flux (`MediaStream`) :
 *    pour un producer mediasoup, un `MediaRecorder`, un pair WebRTC. Les
 *    haut-parleurs restent une sortie parmi d'autres ; plusieurs coexistent,
 *    aucune ne débranche les autres. Mono par défaut : Opus n'émet en stéréo
 *    que si le SDP le négocie (RFC 7587, `stereo`, défaut 0) ;
 *  - `addOutput(id, feed)` copie un bus existant, par un câble fixe : à 0 dB,
 *    bit pour bit ;
 *  - `createMixMinus(id, { from, exclude })` est une sortie nourrie par les
 *    envois post-fader (après le fader et le mute) de toutes les tranches qui
 *    arrivent à `from` — directement ou par un sous-groupe s'il s'agit du
 *    master —, sauf `exclude`. SOMME de N − 1 envois, jamais soustraction.
 *    Une tranche qui rejoint ou quitte `from` y entre ou en sort en fondu ;
 *  - le SOLO ne touche aucune sortie : c'est une écoute de contrôle, sur son
 *    propre bus, comme pour le master ;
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
import { MediaPolicyError, allows } from "../../model/policy";
import type { Treatment } from "../../model/policy";
import { FADER_MAX_DB } from "../../model/faderLaw";
import type {
  ChannelLayout,
  Gain,
  IDuckingSpec,
  IMixMinusSpec,
  SourceKind,
} from "../../model/types";
import { RAMP_TAU_S, clampDb, dbToGain } from "../../model/units";
import { MediaGraphError } from "../engine/AudioGraph";
import type {
  IAudioGraph,
  IBus,
  IConnection,
  IOutlet,
  ISource,
  SourceSpec,
} from "../engine/AudioGraph";
import { rampTo } from "../engine/Ramp";
import {
  createVoiceActivityNode,
  loadVoiceActivityWorklet,
} from "../engine/taps/VoiceActivityTap";
import { FLAT_EQ, createChannelStrip } from "./ChannelStrip";
import type { IChannelStrip, IEqSettings, StripFactory } from "./ChannelStrip";
import { monitorSource } from "./SoloLogic";
import type { MonitorSource, SoloMode } from "./SoloLogic";

export const MASTER_BUS = "master";
export const SOLO_BUS = "solo";
/** Niveau d'envoi maximal, en dB : la course d'un fader. */
export const SEND_MAX_DB = FADER_MAX_DB;

/** Un envoi d'une tranche vers un auxiliaire. */
export interface ISendState {
  /** Niveau de l'envoi, en dB (`-Infinity` = fermé). */
  db: Gain;
  /** Prise avant le fader (`true`) ou après le fader et le mute. */
  pre: boolean;
  /** Envoi coupé : le câble est mené à zéro, le niveau du rotatif est gardé. */
  muted: boolean;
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
  lowCut: boolean;
  mono: boolean;
  /** Égaliseur 3 bandes. */
  eq: IEqSettings;
  /** Envois, par auxiliaire (absent = fermé). */
  sends: Partial<Record<string, ISendState>>;
  /** Balance, −1 … +1. */
  pan: number;
  muted: boolean;
  solo: boolean;
  /** Fader, en dB (`-Infinity` = fermé). */
  faderDb: Gain;
  /** Bus où la tranche est envoyée. */
  assigned: string[];
  /** Ducking en service (`null` : aucun). */
  ducking: IDuckingSpec | null;
}

export interface IConsoleChannel {
  readonly id: string;
  readonly label: string;
  readonly kind: SourceKind;
  readonly source: ISource;
  /** `null` pour une source `broadcast` : aucun traitement ne lui est inséré. */
  readonly strip: IChannelStrip | null;
  /** Programme protégé (`broadcast`) : niveau seul (fader, mute), aucun traitement. */
  readonly locked: boolean;
  /** Où mesurer l'entrée (après le gain d'entrée). */
  readonly meterIn: AudioNode;
  /** Où mesurer la sortie (après le fader). */
  readonly meterOut: AudioNode;
  readonly state: Readonly<IChannelState>;
  /** Ce réglage est-il permis à ce `kind` ? (ce que l'écran verrouille) */
  allows(treatment: Treatment): boolean;
  gain(db: Gain): void;
  lowCut(on: boolean): void;
  mono(on: boolean): void;
  /** Égaliseur 3 bandes (champs absents : inchangés). Refusé à `broadcast`. */
  eq(patch: Partial<IEqSettings>): void;
  /**
   * Envoi vers un auxiliaire : niveau en dB, prise pré/post, mute de l'envoi
   * (absents : inchangés). Permis à tout `kind`.
   */
  send(auxId: string, patch: Partial<ISendState>): void;
  pan(value: number): void;
  mute(on: boolean): void;
  /** Écoute (PFL ou AFL, selon le mode) : envoie la tranche sur le bus de solo. Ne touche pas au mix. */
  solo(on: boolean): void;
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
}

/** Options d'une sortie en flux. */
export interface IOutputOptions {
  label?: string;
  /** Canaux du flux : `mono` (le défaut), `stereo`, ou un nombre. */
  layout?: ChannelLayout;
}

/** Une sortie en flux : un bus dont la destination est un `MediaStream`. */
export interface IStreamOutput {
  readonly id: string;
  readonly label: string;
  /** Canaux du flux. */
  readonly channels: number;
  /** Le bus de la sortie : sa sommation, son fader, son mute. */
  readonly bus: IBus;
  /**
   * Le flux. `null` quand le contexte n'en fabrique pas : un
   * `OfflineAudioContext` n'a pas de `createMediaStreamDestination`.
   */
  readonly stream: MediaStream | null;
}

/** Un mix-minus : une sortie nourrie par les envois de N − 1 tranches. */
export interface IMixMinus extends IStreamOutput {
  readonly spec: IMixMinusSpec;
  /** Les tranches qui y entrent en ce moment. */
  readonly members: readonly string[];
  /**
   * Change les tranches exclues : celle qui part sort en fondu, celle qui
   * revient entre en fondu (D5).
   */
  exclude(ids: readonly string[]): void;
}

export interface IConsole {
  readonly graph: IAudioGraph;
  readonly master: IBus;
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
  /** Les auxiliaires : des bus nourris par les envois, reliés à rien. */
  readonly auxes: readonly IBus[];
  /** Un auxiliaire de plus, relié à rien (on l'écoute en solo). */
  addAux(id: string, label?: string): IBus;
  /** Retire un auxiliaire et les envois qui le nourrissent. */
  removeAux(id: string): void;
  readonly channels: readonly IConsoleChannel[];
  channel(id: string): IConsoleChannel | null;
  /** Une source de plus, sur sa tranche, envoyée au master. */
  addChannel(id: string, spec: SourceSpec): IConsoleChannel;
  removeChannel(id: string): void;
  /** Un sous-groupe, relié au master. */
  addGroup(id: string, label?: string): IBus;
  /** Les sorties en flux (mix-minus compris). */
  readonly outputs: readonly IStreamOutput[];
  /** Une sortie en flux qui copie un bus : `master`, un sous-groupe, un auxiliaire. */
  addOutput(id: string, feed: string, options?: IOutputOptions): IStreamOutput;
  /** Un mix-minus : les tranches de `spec.from`, sauf `spec.exclude`. */
  createMixMinus(
    id: string,
    spec: IMixMinusSpec,
    options?: IOutputOptions,
  ): IMixMinus;
  /** Retire une sortie (ou un mix-minus) ; son flux se tait. */
  removeOutput(id: string): void;
  /** Retire tout ce que la console a posé dans le graphe. */
  dispose(): void;
}

/** Options de {@link createConsole}. */
export interface IConsoleOptions {
  /**
   * Fabrique des tranches : {@link createChannelStrip} par défaut. Lue à
   * chaque `addChannel` : une fonction qui en délègue à une autre peut
   * changer de fabrique en route (une banque WebAssembly prête plus tard).
   */
  strips?: StripFactory;
}

export function createConsole(
  graph: IAudioGraph,
  options: IConsoleOptions = {},
): IConsole {
  const ctx = graph.context;
  const makeStrip = options.strips ?? createChannelStrip;
  /** Les tranches posées, pour leur rendre ce qu'elles occupent au retrait. */
  const strips = new Map<string, IChannelStrip>();
  const master = graph.createBus(MASTER_BUS, "Master");
  const soloBus = graph.createBus(SOLO_BUS, "Solo");
  // Câble à gain (pas `fixed`) : c'est lui que le solo mène à zéro, en fondu.
  graph.connect(master, graph.speakers);
  const groups = new Map<string, IBus>();
  const auxes = new Map<string, IBus>();
  const channels = new Map<string, IConsoleChannel>();
  /** Par tranche : oublie ses envois vers un auxiliaire retiré. */
  const forget = new Map<string, (auxId: string) => void>();
  const soloedGroups = new Set<string>();
  let monitor: MonitorSource = "master";
  let soloing = false;
  let soloRoute: SoloRoute = "speakers";
  let soloMode: SoloMode = "pfl";
  /** Les deux prises d'écoute de chaque tranche. */
  const taps = new Map<string, Record<SoloMode, IOutlet>>();
  /** La prise post-fader de chaque tranche (après le fader et le mute). */
  const posts = new Map<string, IOutlet>();
  /** Les sorties en flux, et ce qu'il faut défaire pour les retirer. */
  const outputs = new Map<
    string,
    { output: IStreamOutput; close: () => void }
  >();
  /** Les mix-minus et les tranches qui y entrent. */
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
    // oxlint-disable-next-line unicorn/no-array-sort
    const by = [...new Set(spec.by)].sort();
    const key = by.join(",");
    const known = duckers.get(key);
    if (known !== undefined) {
      known.users++;
      if (known.envelope !== signature) {
        known.envelope = signature;
        // À chaud : la détection garde son état (« parle », présence).
        // Un `MessagePort` n'a pas d'origine cible (ce n'est pas `window.postMessage`).
        // oxlint-disable-next-line unicorn/require-post-message-target-origin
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

  /** Canaux d'une disposition : mono 1, stéréo 2, sinon le nombre (1 à 32). */
  const channelCount = (layout: ChannelLayout): number =>
    layout === "mono"
      ? 1
      : layout === "stereo"
        ? 2
        : Math.min(32, Math.max(1, Math.round(layout)));

  /**
   * Ouvre une sortie : un bus, puis son flux. Mixage des canaux « speakers » :
   * une sortie mono reçoit (G + D) / 2, comme le prévoit Web Audio.
   */
  const openOutput = (id: string, opts: IOutputOptions): IStreamOutput => {
    const label = opts.label ?? id;
    const count = channelCount(opts.layout ?? "mono");
    const bus = graph.createBus(id, label);
    const node =
      typeof AudioContext !== "undefined" && ctx instanceof AudioContext
        ? ctx.createMediaStreamDestination()
        : null;
    if (node !== null) {
      node.channelCount = count;
      node.channelCountMode = "explicit";
      node.channelInterpretation = "speakers";
      bus.output.connect(node);
    }
    const output: IStreamOutput = {
      id,
      label,
      channels: count,
      bus,
      stream: node?.stream ?? null,
    };
    outputs.set(id, {
      output,
      close: () => {
        node?.disconnect();
        graph.removeBus(id);
      },
    });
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
      ]) === "solo";
    const next: MonitorSource =
      soloing && soloRoute === "speakers" ? "solo" : "master";
    if (next === monitor) return;
    monitor = next;
    if (next === "solo") {
      graph.disconnect(master, graph.speakers);
      graph.connect(soloBus, graph.speakers);
    } else {
      graph.disconnect(soloBus, graph.speakers);
      graph.connect(master, graph.speakers);
    }
  };
  /** Le point AFL d'un sous-groupe, vu du graphe. */
  const afl = (bus: IBus): IOutlet => ({
    id: `${bus.id}:afl`,
    output: bus.postFader,
  });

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
        graph.connect(afl(bus), soloBus);
      } else {
        soloedGroups.delete(id);
        graph.disconnect(afl(bus), soloBus);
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
      const source = graph.attachSource(id, spec);
      const { kind } = source;
      const locked = kind === "broadcast";
      const strip = locked
        ? null
        : makeStrip(ctx, kind, { faderMaxDb: FADER_MAX_DB });
      if (strip !== null) strips.set(id, strip);
      /**
       * Programme protégé : son niveau (fader), puis son mute — et rien
       * d'autre. Deux gains à 1 par défaut : l'identité.
       */
      const level = strip === null ? ctx.createGain() : null;
      const gate = level === null ? null : ctx.createGain();
      if (level !== null && gate !== null) level.connect(gate);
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
          ? { id: `${id}:tranche`, output: gate ?? source.output }
          : { id: `${id}:tranche`, output: duckGain ?? strip.output, kind };
      graph.connect(
        source,
        {
          id: out.id,
          input: strip === null ? (level ?? out.output) : strip.input,
        },
        { fixed: true },
      );
      /**
       * Les deux prises d'écoute. PFL : avant le fader et le mute. AFL : après
       * le fader (et la balance), avant le mute. Sans `kind` : l'écoute est une
       * dérivation, son câble porte un gain même pour un `broadcast`.
       */
      const tap: Record<SoloMode, IOutlet> = {
        pfl: {
          id: `${id}:pfl`,
          output: strip === null ? source.output : strip.preFader,
        },
        afl: {
          id: `${id}:afl`,
          output: strip === null ? (level ?? source.output) : strip.postFader,
        },
      };
      taps.set(id, tap);
      posts.set(id, out);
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
      };
      /** La tranche, ou l'erreur de politique qui dit pourquoi il n'y en a pas. */
      const need = (treatment: Treatment): IChannelStrip => {
        if (strip === null || !allows(kind, treatment))
          throw new MediaPolicyError(kind, treatment);
        return strip;
      };
      /** Le niveau d'un programme protégé : son fader puis son mute, en rampe. */
      const applyLevel = () => {
        if (level === null || gate === null) return;
        rampTo(ctx, level.gain, dbToGain(state.faderDb));
        rampTo(ctx, gate.gain, state.muted ? 0 : 1);
      };
      /** Les deux prises d'envoi : avant le fader (celle du PFL), après le mute. */
      const sendTap = (pre: boolean): IOutlet => (pre ? tap.pfl : out);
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
        allows: (treatment) => allows(kind, treatment),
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
          s.pan(value);
          state.pan = s.panValue;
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
          if (on) graph.connect(out, bus);
          else graph.disconnect(out, bus);
          state.assigned = state.assigned.filter((b) => b !== busId);
          if (on) state.assigned.push(busId);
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
      };
      channels.set(id, channel);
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
      graph.isolate(`${id}:tranche`);
      graph.isolate(`${id}:pfl`);
      graph.isolate(`${id}:afl`);
      taps.delete(id);
      posts.delete(id);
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
      strips.get(id)?.dispose?.();
      strips.delete(id);
      applyMonitor();
    },

    addGroup(id, label) {
      const bus = graph.createBus(id, label);
      groups.set(id, bus);
      graph.connect(bus, master, { fixed: true });
      return bus;
    },

    get outputs() {
      return [...outputs.values()].map((o) => o.output);
    },

    addOutput(id, feed, opts = {}) {
      const source =
        feed === MASTER_BUS ? master : (groups.get(feed) ?? auxes.get(feed));
      if (source === undefined)
        throw new MediaGraphError("unknown", `bus « ${feed} » inconnu`);
      const output = openOutput(id, opts);
      // Câble fixe : la sortie EST le bus copié, bit pour bit.
      graph.connect(source, output.bus, { fixed: true });
      return output;
    },

    createMixMinus(id, spec, opts = {}) {
      busOf(spec.from);
      const output = openOutput(id, opts);
      const mm = {
        spec: { from: spec.from, exclude: [...spec.exclude] },
        bus: output.bus,
        members: new Set<string>(),
      };
      minus.set(id, mm);
      refreshMinus();
      return {
        ...output,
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
      };
    },

    removeOutput(id) {
      const entry = outputs.get(id);
      if (entry === undefined) return;
      minus.delete(id);
      outputs.delete(id);
      entry.close();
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
      graph.isolate(`${id}:afl`);
      graph.removeBus(id);
      auxes.delete(id);
      for (const drop of forget.values()) drop(id);
    },

    dispose() {
      // Retirer pendant le parcours d'une `Map` est défini : l'itérateur suit.
      for (const id of outputs.keys()) desk.removeOutput(id);
      for (const id of channels.keys()) desk.removeChannel(id);
      for (const id of auxes.keys()) desk.removeAux(id);
      for (const id of groups.keys()) {
        graph.isolate(`${id}:afl`);
        graph.removeBus(id);
      }
      groups.clear();
      soloedGroups.clear();
      graph.removeBus(SOLO_BUS);
      graph.removeBus(MASTER_BUS);
    },
  };
  return desk;
}
