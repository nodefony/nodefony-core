/**
 * Les INSERTS (ADR `socle-et-kits.md`, § 3.2) : un traitement de son apporté
 * par l'application ou par un kit — un limiteur, une réverbération, un
 * AudioWorklet — posé sur une tranche, un sous-groupe, un auxiliaire ou le
 * master, par `IConsole.inserts(id)`.
 *
 *   … ─ tête ─┬─ direct ──────────────────┬─ [insert suivant] ─ queue ─ …
 *             └─ traitement ─ gain traité ─┘
 *
 *  - rien n'existe tant qu'aucun insert n'est posé : ni nœud, ni coût ;
 *  - un insert ENTRE à l'identité (direct à 1, traité à 0), puis passe au
 *    traité en fondu (D5) ; il SORT par le chemin inverse. Les deux gains sont
 *    menés par la même exponentielle : leur somme vaut 1 à chaque instant ;
 *  - contourné, son traitement est débranché une fois le fondu fini : un nœud
 *    natif ne coûte plus rien, un AudioWorklet reste appelé à vide (voir
 *    `IInsert.close`) ;
 *  - s'il TOMBE (`onFail`), le son direct revient : jamais une tranche muette.
 */
import { MediaGraphError } from "../engine/AudioGraph";
import { CROSSFADE_TAU_S, rampAt } from "../engine/Ramp";

/** Où l'insert est posé. */
export interface IInsertPlace {
  readonly context: BaseAudioContext;
  /** Les canaux qu'il reçoit, et qu'il doit rendre. */
  readonly channels: number;
  /**
   * Ce que portent ces canaux : une enceinte chacun, ou un champ ambisonique
   * (master et sous-groupes au casque, D22). Sur un champ, un traitement doit
   * être LINÉAIRE et le même pour tous les canaux — ou ne calculer qu'un gain,
   * commun à tous — sans quoi les directions bougent.
   */
  readonly bed: "speakers" | "ambisonic";
}

/** Un traitement ouvert. */
export interface IInsert<Settings extends object> {
  readonly input: AudioNode;
  readonly output: AudioNode;
  /** Le retard qu'il ajoute, en secondes (0 : aucun). */
  readonly latencyS: number;
  /** Applique ces réglages, complets, sans clic. */
  readonly tune: (settings: Readonly<Settings>) => void;
  /**
   * Un traitement qui baisse le son : sa plus forte réduction depuis la lecture
   * d'avant, en dB (≤ 0, le sens de `DynamicsCompressorNode.reduction`). Pour
   * un vumètre, qui la lit à chaque image. Absent : il n'en a pas.
   */
  readonly reductionDb?: (() => number) | undefined;
  /** Prévenu si le traitement tombe (`processorerror` d'un AudioWorklet). Absent : il ne tombe pas. */
  readonly onFail?: ((run: (cause: unknown) => void) => () => void) | undefined;
  /**
   * Rend tout. Appelé une fois, quand plus rien ne s'en entend. Débrancher un
   * AudioWorklet ne l'arrête pas : tant que `process` rend `true`, il est
   * appelé, et son nœud gardé, jusqu'à la fin du contexte. Lui poster un
   * message après lequel il rend `false` — pas avant : Chrome et Safari ne
   * rappellent jamais un `process` qui a rendu `false`, même rebranché.
   */
  readonly close: () => void;
}

/** Un type d'insert. */
export interface IInsertDriver<Settings extends object> {
  readonly label: string;
  readonly defaults: Readonly<Settings>;
  /** Charge son code (un AudioWorklet), une fois par contexte ; appelé par `add`. Absent : rien à charger. */
  readonly prepare?: ((context: BaseAudioContext) => Promise<void>) | undefined;
  /** Ramène des réglages dans leurs bornes. Absent : ils sont pris tels quels. */
  readonly clamp?:
    ((settings: Readonly<Settings>) => Readonly<Settings>) | undefined;
  /**
   * Ouvre le traitement. Rappelé si la place change (l'écoute passe de la
   * stéréo au 7.1) : l'ancien sort en fondu. Une place qu'il ne sait pas
   * tenir : lever, l'insert est alors contourné (`failed`), jamais replié en
   * silence.
   */
  readonly open: (
    place: IInsertPlace,
    settings: Readonly<Settings>,
  ) => IInsert<Settings>;
}

/** `failed` : tombé, ou refusé à cette place ; le son direct passe. `enable(true)` réessaie. */
export type InsertState = "on" | "off" | "failed";

/** Un insert posé. */
export interface IInsertSlot {
  readonly id: string;
  readonly label: string;
  readonly settings: object;
  readonly state: InsertState;
  /** Pourquoi il est `failed` ; `null` sinon. */
  readonly failure: unknown;
  /** Le retard qu'il ajoute en ce moment, en secondes ; 0 s'il est contourné. */
  readonly latencyS: number;
  /**
   * La réduction du son en ce moment, en dB (≤ 0 ; 0 s'il est contourné) ;
   * `null` : ce type n'en a pas. Rien n'est mesuré tant que personne ne la lit.
   */
  readonly reductionDb: number | null;
  /** Le met en service ou le contourne, en fondu. */
  readonly enable: (on: boolean) => void;
}
/** Le même, tel que `add` le rend : ses réglages sont typés. */
export interface ITunedInsertSlot<Settings extends object> extends IInsertSlot {
  readonly settings: Readonly<Settings>;
  readonly tune: (patch: Partial<Settings>) => void;
}

export interface IInsertOptions<Settings extends object> {
  /** Ce qui manque : les `defaults` du pilote. */
  readonly settings?: Partial<Settings>;
  /** Sa place dans l'ordre (0 : le premier traversé) ; absent : le dernier. */
  readonly at?: number;
  /** Posé contourné ; vrai par défaut : en service. */
  readonly on?: boolean;
}

/** Les inserts d'une tranche, d'un bus ou du master, dans l'ordre où le son les traverse. */
export interface IInsertRack {
  readonly list: readonly IInsertSlot[];
  /**
   * Le retard des inserts en service, en secondes. La console le DIT, elle ne
   * retarde pas les autres tranches d'autant.
   */
  readonly latencyS: number;
  /**
   * Charge le code du type, puis pose l'insert.
   *
   * @throws MediaPolicyError `insert` : source `broadcast` (D3)
   * @throws MediaGraphError `duplicate` : identifiant pris ; `unknown` : la
   *   tranche ou le bus est parti pendant le chargement ; `unsupported` : une
   *   fabrique de tranche qui ne sait pas les porter
   * Et ce que lève le pilote : rien n'est alors posé.
   */
  readonly add: <Settings extends object>(
    id: string,
    driver: IInsertDriver<Settings>,
    options?: IInsertOptions<Settings>,
  ) => Promise<ITunedInsertSlot<Settings>>;
  /** Change sa place : il sort en fondu, et rentre à la neuve. */
  readonly move: (id: string, at: number) => void;
  readonly remove: (id: string) => void;
  /** Prévenu quand un insert est posé, retiré, déplacé, réglé, contourné ou tombe. */
  readonly onChange: (run: () => void) => () => void;
}

/** Un chemin du son que les inserts traversent : un bus en a deux quand son jumeau stéréo est ouvert. */
export interface IInsertPath {
  /** La place a changé (canaux, champ) : les traitements s'y rouvrent. */
  readonly replace: (channels: number, bed: IInsertPlace["bed"]) => void;
  readonly drop: () => void;
}
/** Ce que la console garde d'un {@link IInsertRack}. */
export interface IInsertRackHost {
  readonly rack: IInsertRack;
  /** `splice` pose la tête et la queue sur le chemin : appelé une fois, au premier insert. */
  readonly path: (
    channels: number,
    bed: IInsertPlace["bed"],
    splice: (first: AudioNode, last: AudioNode) => void,
  ) => IInsertPath;
  /** Rend tout, une fois éteint ce qui sonne encore. */
  readonly dispose: () => void;
}

/**
 * L'avance donnée à un croisement. Les gains du direct et du traité partent au
 * MÊME instant, et cet instant est encore à venir quand le moteur reçoit le
 * second ordre : donnés « maintenant », les deux ordres tombent parfois de part
 * et d'autre d'un bloc de son, et leur somme s'écarte de 1 (0,92 à 1,08 dans
 * Safari 27.2, 0,91 dans Chrome 159, banc `inserts`, 2026-12-30).
 */
const ORDER_LEAD_S = 0.02;
/** Un fondu fini : dix constantes de temps, −87 dB. */
const FADED_MS = (ORDER_LEAD_S + CROSSFADE_TAU_S * 10) * 1000;
/**
 * L'attente avant d'ouvrir le chemin traité, en plus du retard annoncé : le
 * processeur d'un AudioWorklet neuf naît sur le fil audio, et rend du silence
 * d'ici là (Web Audio API, `AudioWorkletNode`).
 */
const PRIME_S = 0.05;

/** Un traitement ouvert, et le gain qui le fait entendre. */
interface IVoice {
  readonly input: AudioNode;
  readonly output: AudioNode;
  readonly latencyS: number;
  readonly reductionDb: (() => number) | undefined;
  readonly tune: () => void;
  readonly close: () => void;
  readonly wet: GainNode;
}
/** L'étage d'un insert sur un chemin. */
interface IStage {
  readonly first: GainNode;
  readonly dry: GainNode;
  readonly last: GainNode;
  voice: IVoice | null;
  /** Le traitement est-il branché ? Faux : contourné, il ne coûte rien. */
  fed: boolean;
  /** Une bascule de plus : le débranchement d'avant n'a plus d'objet. */
  turn: number;
  /** Sorti en fondu, il attend de rentrer à sa place neuve. */
  moving: boolean;
}
interface IEntry {
  readonly id: string;
  readonly label: string;
  state: InsertState;
  failure: unknown;
  readonly open: (place: IInsertPlace) => Omit<IVoice, "wet">;
}
interface IPath {
  channels: number;
  bed: IInsertPlace["bed"];
  readonly head: GainNode;
  readonly tail: GainNode;
  /** Dans l'ordre des câbles ; ceux qui sortent en fondu y sont encore. */
  readonly order: IStage[];
  readonly stages: Map<IEntry, IStage>;
  /** Pose la tête et la queue ; `null` : c'est fait. */
  splice: (() => void) | null;
  /** Le dernier déplacement : c'est lui qui pose tous ceux qui attendent. */
  moves: number;
}

/**
 * Les inserts d'un point de la console. `check` lève si ce point n'en porte
 * pas ; `spliced` est appelé quand la tête et la queue viennent d'être posées.
 */
export function createInsertRack(
  context: BaseAudioContext,
  check: () => void,
  spliced: () => void = () => undefined,
): IInsertRackHost {
  const realtime =
    typeof AudioContext !== "undefined" && context instanceof AudioContext;
  const entries: IEntry[] = [];
  const paths = new Set<IPath>();
  const taken = new Set<string>();
  const watchers = new Set<() => void>();
  let closed = false;
  /** Par une fonction : l'état a pu changer pendant un chargement. */
  const isClosed = (): boolean => closed;

  const tell = (): void => {
    for (const run of watchers) run();
  };
  /** Après un fondu. Hors ligne, aucun minuteur : ce qui est muet reste branché. */
  const afterFade = (act: () => void): void => {
    if (realtime) setTimeout(act, FADED_MS);
  };
  const shape = (path: IPath, node: GainNode): void => {
    node.channelCount = path.channels;
    node.channelCountMode = "explicit";
    node.channelInterpretation = path.channels > 2 ? "discrete" : "speakers";
  };
  const gain = (path: IPath, value: number): GainNode => {
    const node = context.createGain();
    shape(path, node);
    node.gain.value = value;
    return node;
  };
  const voiceOf = (path: IPath, entry: IEntry): IVoice => ({
    ...entry.open({ context, channels: path.channels, bed: path.bed }),
    wet: gain(path, 0),
  });

  // ── Un étage : en service, contourné ──
  const feed = (stage: IStage, voice: IVoice): void => {
    stage.first.connect(voice.input);
    voice.output.connect(voice.wet).connect(stage.last);
    stage.fed = true;
  };
  const unfeed = (stage: IStage, voice: IVoice): void => {
    stage.first.disconnect(voice.input);
    voice.output.disconnect(voice.wet);
    voice.wet.disconnect();
  };
  /** Le départ commun d'un croisement. Hors ligne, rien ne court : tout de suite. */
  const soon = (): number =>
    context.currentTime + (realtime ? ORDER_LEAD_S : 0);
  const engage = (stage: IStage, start = soon()): void => {
    const { voice } = stage;
    if (voice === null) return;
    const fresh = stage.turn++ === 0;
    if (stage.fed) {
      rampAt(stage.dry.gain, 0, start, CROSSFADE_TAU_S);
      rampAt(voice.wet.gain, 1, start, CROSSFADE_TAU_S);
      return;
    }
    // Le direct tient (ou finit de revenir) le temps que le traité soit
    // amorcé. Le croisement est programmé dans le moteur : aucun minuteur.
    feed(stage, voice);
    if (!fresh) rampAt(stage.dry.gain, 1, start, CROSSFADE_TAU_S);
    const at = context.currentTime + voice.latencyS + PRIME_S;
    stage.dry.gain.setTargetAtTime(0, at, CROSSFADE_TAU_S);
    voice.wet.gain.setTargetAtTime(1, at, CROSSFADE_TAU_S);
  };
  const bypass = (stage: IStage, start = soon()): void => {
    const turn = ++stage.turn;
    const { voice } = stage;
    rampAt(stage.dry.gain, 1, start, CROSSFADE_TAU_S);
    if (voice === null) return;
    rampAt(voice.wet.gain, 0, start, CROSSFADE_TAU_S);
    afterFade(() => {
      if (turn !== stage.turn || !stage.fed || stage.voice !== voice) return;
      unfeed(stage, voice);
      stage.fed = false;
    });
  };
  /** Lâche le traitement de cet étage, en fondu ; le son direct n'est pas touché. */
  const drop = (stage: IStage, start = soon()): void => {
    const { voice, fed } = stage;
    if (voice === null) return;
    stage.voice = null;
    stage.fed = false;
    if (fed) rampAt(voice.wet.gain, 0, start, CROSSFADE_TAU_S);
    const end = (): void => {
      if (fed) unfeed(stage, voice);
      voice.close();
    };
    if (fed) afterFade(end);
    else end();
  };

  // ── Les câbles d'un chemin ──
  /** Pose l'étage devant celui du prochain insert de la liste. */
  const link = (path: IPath, entry: IEntry, stage: IStage): void => {
    let at = path.order.length;
    for (const next of entries.slice(entries.indexOf(entry) + 1)) {
      const i = path.order.findIndex((s) => s === path.stages.get(next));
      if (i < 0) continue;
      at = i;
      break;
    }
    const prev = at === 0 ? path.head : (path.order[at - 1]?.last ?? path.head);
    const next = path.order[at]?.first ?? path.tail;
    path.order.splice(at, 0, stage);
    prev.connect(stage.first);
    stage.last.connect(next);
    prev.disconnect(next);
  };
  /** Le retire ; il est à l'identité : pas un échantillon ne change. */
  const unlink = (path: IPath, stage: IStage): void => {
    const at = path.order.indexOf(stage);
    if (at < 0) return;
    const prev = at === 0 ? path.head : (path.order[at - 1]?.last ?? path.head);
    const next = path.order[at + 1]?.first ?? path.tail;
    path.order.splice(at, 1);
    prev.connect(next);
    prev.disconnect(stage.first);
    stage.last.disconnect(next);
  };
  const place = (path: IPath, entry: IEntry, voice: IVoice | null): void => {
    const stage: IStage = {
      first: gain(path, 1),
      dry: gain(path, 1),
      last: gain(path, 1),
      voice,
      fed: false,
      turn: 0,
      moving: false,
    };
    stage.first.connect(stage.dry).connect(stage.last);
    path.stages.set(entry, stage);
    link(path, entry, stage);
    if (entry.state === "on") engage(stage);
  };

  /** Tombé : le son direct revient, sur tous les chemins. */
  const fail = (entry: IEntry, cause: unknown): void => {
    if (entry.state === "failed" || !entries.includes(entry)) return;
    entry.state = "failed";
    entry.failure = cause;
    for (const path of paths) {
      const stage = path.stages.get(entry);
      if (stage === undefined) continue;
      // Le traité est déjà muet : le direct n'attend pas l'avance du croisement.
      const start = context.currentTime;
      bypass(stage, start);
      drop(stage, start);
    }
    tell();
  };
  /** Rouvre le traitement de cet insert sur un chemin ; `false` : refusé. */
  const reopen = (path: IPath, entry: IEntry): boolean => {
    const stage = path.stages.get(entry);
    if (stage === undefined) return true;
    let voice: IVoice;
    try {
      voice = voiceOf(path, entry);
    } catch (e) {
      fail(entry, e);
      return false;
    }
    // L'ancien s'éteint et le direct revient d'un même pas.
    const start = soon();
    drop(stage, start);
    stage.voice = voice;
    if (entry.state === "on") engage(stage, start);
    return true;
  };
  const enable = (entry: IEntry, on: boolean): void => {
    if (!entries.includes(entry) || entry.state === (on ? "on" : "off")) return;
    const retry = entry.state === "failed";
    entry.state = on ? "on" : "off";
    entry.failure = null;
    for (const path of paths) {
      const stage = path.stages.get(entry);
      if (stage === undefined) continue;
      // Rouvert, il est déjà remis en service, son amorçage compris : une
      // seconde mise en service l'annulerait.
      if (retry) {
        if (!reopen(path, entry)) return;
      } else if (on) engage(stage);
      else bypass(stage);
    }
    tell();
  };
  /** Les voix d'un insert sur tous les chemins : tout s'ouvre, ou rien. */
  const openAll = (entry: IEntry): Map<IPath, IVoice> => {
    const voices = new Map<IPath, IVoice>();
    try {
      for (const path of paths) voices.set(path, voiceOf(path, entry));
    } catch (e) {
      for (const v of voices.values()) v.close();
      throw e;
    }
    return voices;
  };
  /** Pose la tête et la queue sur ce chemin, une fois. */
  const open = (path: IPath): void => {
    const { splice } = path;
    if (splice === null) return;
    path.splice = null;
    path.head.connect(path.tail);
    splice();
    spliced();
  };
  const latencyOf = (entry: IEntry): number => {
    const path = paths.values().next().value;
    return entry.state === "on"
      ? (path?.stages.get(entry)?.voice?.latencyS ?? 0)
      : 0;
  };
  /** La réduction de l'insert, lue sur le premier chemin ; 0 : contourné. */
  const reductionOf = (entry: IEntry): number => {
    const path = paths.values().next().value;
    return entry.state === "on"
      ? (path?.stages.get(entry)?.voice?.reductionDb?.() ?? 0)
      : 0;
  };
  const needed = (id: string): IEntry => {
    const entry = entries.find((e) => e.id === id);
    if (entry === undefined)
      throw new MediaGraphError("unknown", `insert « ${id} » inconnu`);
    return entry;
  };
  /** Un rang dans la liste ; hors bornes ou absent : la fin. */
  const rank = (at: number | undefined): number =>
    at === undefined || !(at >= 0)
      ? entries.length
      : Math.min(Math.floor(at), entries.length);

  const slots = new Map<IEntry, IInsertSlot>();
  const rack: IInsertRack = {
    get list() {
      return entries.flatMap((e) => slots.get(e) ?? []);
    },
    get latencyS() {
      return entries.reduce((sum, e) => sum + latencyOf(e), 0);
    },
    async add<Settings extends object>(
      id: string,
      driver: IInsertDriver<Settings>,
      options: IInsertOptions<Settings> = {},
    ) {
      check();
      const gone = (): MediaGraphError =>
        new MediaGraphError(
          "unknown",
          `insert « ${id} » : sa place n'est plus`,
        );
      if (isClosed()) throw gone();
      if (taken.has(id))
        throw new MediaGraphError("duplicate", `insert « ${id} » déjà posé`);
      taken.add(id);
      const clamp = driver.clamp ?? ((s: Readonly<Settings>) => s);
      let settings = clamp({ ...driver.defaults, ...options.settings });
      const live = new Set<IInsert<Settings>>();
      let gauge = false;
      const entry: IEntry = {
        id,
        label: driver.label,
        state: options.on === false ? "off" : "on",
        failure: null,
        open: (at) => {
          const insert = driver.open(at, settings);
          gauge ||= insert.reductionDb !== undefined;
          live.add(insert);
          const off = insert.onFail?.((cause) => {
            if (live.has(insert)) fail(entry, cause);
          });
          return {
            input: insert.input,
            output: insert.output,
            latencyS: insert.latencyS,
            reductionDb: insert.reductionDb,
            tune: () => {
              insert.tune(settings);
            },
            close: () => {
              live.delete(insert);
              off?.();
              insert.close();
            },
          };
        },
      };
      try {
        await driver.prepare?.(context);
        if (isClosed()) throw gone();
        const voices = openAll(entry);
        entries.splice(rank(options.at), 0, entry);
        for (const path of paths) {
          open(path);
          place(path, entry, voices.get(path) ?? null);
        }
      } catch (e) {
        taken.delete(id);
        throw e;
      }
      const slot: ITunedInsertSlot<Settings> = {
        id,
        label: driver.label,
        get settings() {
          return settings;
        },
        get state() {
          return entry.state;
        },
        get failure() {
          return entry.failure;
        },
        get latencyS() {
          return latencyOf(entry);
        },
        get reductionDb() {
          return gauge ? reductionOf(entry) : null;
        },
        enable: (on) => {
          enable(entry, on);
        },
        tune: (patch) => {
          settings = clamp({ ...settings, ...patch });
          for (const path of paths) path.stages.get(entry)?.voice?.tune();
          tell();
        },
      };
      slots.set(entry, slot);
      tell();
      return slot;
    },
    move(id, at) {
      const entry = needed(id);
      const from = entries.indexOf(entry);
      entries.splice(from, 1);
      const to = rank(at);
      entries.splice(to, 0, entry);
      if (to === from) return;
      for (const path of paths) {
        const stage = path.stages.get(entry);
        if (stage === undefined) continue;
        stage.moving = true;
        bypass(stage);
        const turn = ++path.moves;
        const settle = (): void => {
          // Un déplacement de plus a relancé l'attente : il pose tout.
          if (turn !== path.moves || !paths.has(path)) return;
          const moved = entries.filter((e) => path.stages.get(e)?.moving);
          for (const e of moved) {
            const s = path.stages.get(e);
            if (s !== undefined) unlink(path, s);
          }
          // Du dernier au premier : le suivant de chacun est déjà à sa place.
          for (const e of moved.reverse()) {
            const s = path.stages.get(e);
            if (s === undefined) continue;
            s.moving = false;
            link(path, e, s);
            if (e.state === "on") engage(s);
          }
        };
        if (realtime) afterFade(settle);
        else settle();
      }
      tell();
    },
    remove(id) {
      const entry = needed(id);
      entries.splice(entries.indexOf(entry), 1);
      slots.delete(entry);
      taken.delete(id);
      for (const path of paths) {
        const stage = path.stages.get(entry);
        if (stage === undefined) continue;
        path.stages.delete(entry);
        const start = soon();
        bypass(stage, start);
        drop(stage, start);
        afterFade(() => {
          unlink(path, stage);
        });
      }
      tell();
    },
    onChange(run) {
      watchers.add(run);
      return () => {
        watchers.delete(run);
      };
    },
  };

  const close = (path: IPath): void => {
    paths.delete(path);
    for (const stage of path.stages.values()) drop(stage);
    path.stages.clear();
  };
  return {
    rack,
    path(channels, bed, splice) {
      const head = context.createGain();
      const tail = context.createGain();
      const path: IPath = {
        channels,
        bed,
        head,
        tail,
        order: [],
        stages: new Map(),
        splice: () => {
          splice(head, tail);
        },
        moves: 0,
      };
      shape(path, head);
      shape(path, tail);
      paths.add(path);
      // Un chemin ouvert après coup (le jumeau stéréo d'un bus) porte les mêmes inserts.
      if (entries.length > 0) open(path);
      for (const entry of entries) {
        place(path, entry, null);
        if (entry.state !== "failed") reopen(path, entry);
      }
      return {
        replace(n, field) {
          if (n === path.channels && field === path.bed) return;
          path.channels = n;
          path.bed = field;
          shape(path, head);
          shape(path, tail);
          for (const s of path.order)
            for (const g of [s.first, s.dry, s.last]) shape(path, g);
          for (const entry of entries) {
            // Refusé à l'ancienne place, il va peut-être à la neuve.
            if (entry.state === "failed") enable(entry, true);
            else reopen(path, entry);
          }
        },
        drop() {
          close(path);
        },
      };
    },
    dispose() {
      closed = true;
      for (const path of paths) close(path);
      entries.length = 0;
      slots.clear();
      watchers.clear();
    },
  };
}
