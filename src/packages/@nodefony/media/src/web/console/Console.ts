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
 *  - une tranche `broadcast` n'a PAS de tranche : sa source va droit aux bus,
 *    chaque réglage lève `MediaPolicyError`. Le solo d'une autre la fait taire
 *    quand même — en DÉBRANCHANT ses câbles directs (coupure franche : aucun
 *    nœud n'est là pour une rampe), rebranchés à la fin du solo. Écouter seul
 *    n'est pas traiter le programme (retour de l'utilisateur, 29/11 : « […] »).
 *
 * Réduction (sous-ticket 4) : ni envois pré-fader, ni mix-minus, ni ducking.
 */
import { MediaPolicyError, allows } from "../../model/policy";
import type { Treatment } from "../../model/policy";
import { FADER_MAX_DB } from "../../model/faderLaw";
import type { Gain, SourceKind } from "../../model/types";
import { MediaGraphError } from "../engine/AudioGraph";
import type {
  IAudioGraph,
  IBus,
  IInlet,
  IOutlet,
  ISource,
  SourceSpec,
} from "../engine/AudioGraph";
import { createChannelStrip } from "./ChannelStrip";
import type { IChannelStrip } from "./ChannelStrip";
import { soloMutes } from "./SoloLogic";

export const MASTER_BUS = "master";

/** Les réglages d'une tranche de console, tels qu'ils sont en place. */
export interface IChannelState {
  /** Gain d'entrée (« trim »), en dB. */
  gainDb: Gain;
  lowCut: boolean;
  mono: boolean;
  /** Balance, −1 … +1. */
  pan: number;
  muted: boolean;
  solo: boolean;
  /** Fader, en dB (`-Infinity` = fermé). */
  faderDb: Gain;
  /** Bus où la tranche est envoyée. */
  assigned: string[];
}

export interface IConsoleChannel {
  readonly id: string;
  readonly label: string;
  readonly kind: SourceKind;
  readonly source: ISource;
  /** `null` pour une source `broadcast` : aucun nœud ne lui est inséré. */
  readonly strip: IChannelStrip | null;
  /** Tout traitement interdit (`broadcast`) : 0 dB, tel quel. */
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
  pan(value: number): void;
  mute(on: boolean): void;
  solo(on: boolean): void;
  fader(db: Gain): void;
  /** Envoie (ou cesse d'envoyer) la tranche vers ce bus. Permis à tout `kind`. */
  assign(busId: string, on: boolean): void;
}

export interface IConsole {
  readonly graph: IAudioGraph;
  readonly master: IBus;
  readonly groups: readonly IBus[];
  readonly channels: readonly IConsoleChannel[];
  channel(id: string): IConsoleChannel | null;
  /** Une source de plus, sur sa tranche, envoyée au master. */
  addChannel(id: string, spec: SourceSpec): IConsoleChannel;
  removeChannel(id: string): void;
  /** Un sous-groupe, relié au master. */
  addGroup(id: string, label?: string): IBus;
  /** Retire tout ce que la console a posé dans le graphe. */
  dispose(): void;
}

export function createConsole(graph: IAudioGraph): IConsole {
  const ctx = graph.context;
  const master = graph.createBus(MASTER_BUS, "Master");
  graph.connect(master, graph.speakers, { fixed: true });
  const groups = new Map<string, IBus>();
  const channels = new Map<string, IConsoleChannel>();
  /** Applique le solo : relu en entier à chaque changement. */
  const strips = new Map<string, IChannelStrip>();
  /** Tranches `broadcast` : débrancher (`true`) ou rebrancher leurs câbles. */
  const cutters = new Map<string, (cut: boolean) => void>();

  const busOf = (id: string): IBus => {
    const bus = id === MASTER_BUS ? master : groups.get(id);
    if (bus === undefined)
      throw new MediaGraphError("unknown", `bus « ${id} » inconnu`);
    return bus;
  };

  const applySolo = () => {
    const silenced = soloMutes(
      [...channels.values()].map((c) => ({
        id: c.id,
        solo: c.state.solo,
        safe: false,
      })),
    );
    for (const [id, strip] of strips) strip.soloMute(silenced.has(id));
    for (const [id, cut] of cutters) cut(silenced.has(id));
  };

  const desk: IConsole = {
    graph,
    master,
    get groups() {
      return [...groups.values()];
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
        : createChannelStrip(ctx, kind, { faderMaxDb: FADER_MAX_DB });
      /** Ce qui part vers les bus : la tranche, ou la source elle-même. */
      const out: IOutlet =
        strip === null
          ? source
          : { id: `${id}:tranche`, output: strip.output, kind };
      if (strip !== null) {
        const into: IInlet = { id: out.id, input: strip.input };
        graph.connect(source, into, { fixed: true });
        strips.set(id, strip);
      }
      /** `broadcast` tue par le solo d'une autre : câbles débranchés, affectations gardées. */
      let soloCut = false;
      const state: IChannelState = {
        gainDb: 0,
        lowCut: false,
        mono: false,
        pan: 0,
        muted: false,
        solo: false,
        faderDb: 0,
        assigned: [],
      };
      /** La tranche, ou l'erreur de politique qui dit pourquoi il n'y en a pas. */
      const need = (treatment: Treatment): IChannelStrip => {
        if (strip === null || !allows(kind, treatment))
          throw new MediaPolicyError(kind, treatment);
        return strip;
      };
      const channel: IConsoleChannel = {
        id,
        label: source.label,
        kind,
        source,
        strip,
        locked,
        meterIn: strip === null ? source.output : strip.input,
        meterOut: strip === null ? source.output : strip.output,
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
        pan(value) {
          const s = need("pan");
          s.pan(value);
          state.pan = s.panValue;
        },
        mute(on) {
          need("mute").mute(on);
          state.muted = on;
        },
        solo(on) {
          // Écouter seule une tranche ne la traite pas : permis à tout `kind`.
          state.solo = on;
          applySolo();
        },
        fader(db) {
          const s = need("gain");
          s.fader(db);
          state.faderDb = s.settings.gainDb;
        },
        assign(busId, on) {
          const bus = busOf(busId);
          // Coupée par un solo : l'affectation est retenue, posée à la fin du solo.
          if (!soloCut) {
            if (on) graph.connect(out, bus);
            else graph.disconnect(out, bus);
          }
          state.assigned = state.assigned.filter((b) => b !== busId);
          if (on) state.assigned.push(busId);
        },
      };
      channels.set(id, channel);
      if (locked)
        cutters.set(id, (cut) => {
          if (cut === soloCut) return;
          soloCut = cut;
          for (const b of state.assigned)
            if (cut) graph.disconnect(out, busOf(b));
            else graph.connect(out, busOf(b));
        });
      channel.assign(MASTER_BUS, true);
      applySolo();
      return channel;
    },

    removeChannel(id) {
      const channel = channels.get(id);
      if (channel === undefined) return;
      channels.delete(id);
      strips.delete(id);
      cutters.delete(id);
      graph.isolate(`${id}:tranche`);
      graph.detachSource(id);
      applySolo();
    },

    addGroup(id, label) {
      const bus = graph.createBus(id, label);
      groups.set(id, bus);
      graph.connect(bus, master, { fixed: true });
      return bus;
    },

    dispose() {
      // Retirer pendant le parcours d'une `Map` est défini : l'itérateur suit.
      for (const id of channels.keys()) desk.removeChannel(id);
      for (const id of groups.keys()) graph.removeBus(id);
      groups.clear();
      graph.removeBus(MASTER_BUS);
    },
  };
  return desk;
}
