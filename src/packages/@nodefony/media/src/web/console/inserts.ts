/**
 * Les INSERTS (ADR `socle-et-kits.md`, § 3.2) : un traitement de son apporté
 * par l'application ou par un kit — un limiteur, une réverbération, un
 * AudioWorklet — posé sur une tranche, un sous-groupe, un auxiliaire ou le
 * master, par `IConsole.inserts(id)`.
 *
 *   … ─ tête ─┬─ attente ─ direct ────────┬─ [insert suivant] ─ queue ─ …
 *             └─ traitement ─ gain traité ─┘
 *
 *  - rien n'existe tant qu'aucun insert n'est posé : ni nœud, ni coût ;
 *  - un insert ENTRE à l'identité (direct à 1, traité à 0), puis passe au
 *    traité en fondu (D5) ; il SORT par le chemin inverse. Les deux gains sont
 *    menés par la même exponentielle : leur somme vaut 1 à chaque instant ;
 *  - contourné, son traitement est débranché une fois le fondu fini : un nœud
 *    natif ne coûte plus rien, un AudioWorklet reste appelé à vide (voir
 *    `IInsert.close`) ;
 *  - s'il RETARDE (un limiteur qui voit venir), son direct attend autant : le
 *    croisement ne s'entend pas, et contourné il ne change rien pour les
 *    autres. La console fait attendre les autres chemins (`align.ts`) ;
 *  - s'il TOMBE (`onFail`), le son direct revient : jamais une tranche muette.
 */
import { MediaGraphError } from "../engine/AudioGraph";
import { CROSSFADE_TAU_S, rampAt } from "../engine/Ramp";
import { INSERT_DELAY_MAX_S, createAligner } from "./align";
import type { IAligner, IPad } from "./align";

export { createAligner };

/** Où l'insert est posé. */
export interface IInsertPlace {
  /** Le contexte où fabriquer ses nœuds. */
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
  /** Où entre le son. */
  readonly input: AudioNode;
  /** D'où sort le son traité, avec autant de canaux. */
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
  /** Nom à afficher. */
  readonly label: string;
  /** Les réglages de départ, complets. */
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
  /** Celui donné à `add`. */
  readonly id: string;
  /** Le nom du pilote. */
  readonly label: string;
  /**
   * Les réglages en place, complets ; leur type est chez {@link
   * ITunedInsertSlot}, que `add` rend.
   */
  readonly settings: object;
  /** En service, contourné ou tombé. */
  readonly state: InsertState;
  /** Pourquoi il est `failed` ; `null` sinon. */
  readonly failure: unknown;
  /** Le retard qu'il ajoute, en secondes ; le même contourné : le son direct attend autant. */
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
  /** Les réglages en place, complets et bornés. */
  readonly settings: Readonly<Settings>;
  /** Change des réglages (champs absents : inchangés), sans clic. */
  readonly tune: (patch: Partial<Settings>) => void;
}

/** Comment poser un insert. */
export interface IInsertOptions<Settings extends object> {
  /** Ce qui manque : les `defaults` du pilote. */
  readonly settings?: Partial<Settings> | undefined;
  /** Sa place dans l'ordre (0 : le premier traversé) ; absent : le dernier. */
  readonly at?: number | undefined;
  /** Posé contourné ; vrai par défaut : en service. */
  readonly on?: boolean | undefined;
}

/** Les inserts d'une tranche, d'un bus ou du master, dans l'ordre où le son les traverse. */
export interface IInsertRack {
  /** Les inserts posés, dans l'ordre du son. */
  readonly list: readonly IInsertSlot[];
  /** Le retard de tous ses inserts, en secondes ; ce que les autres chemins attendent : `IConsole.delays`. */
  readonly latencyS: number;
  /**
   * Charge le code du type, puis pose l'insert.
   *
   * @throws MediaPolicyError `insert` : source `broadcast` (D3)
   * @throws MediaGraphError `duplicate` : identifiant pris ; `unknown` : la
   *   tranche ou le bus est parti pendant le chargement ; `unsupported` : une
   *   fabrique de tranche qui ne sait pas les porter ; `delay` : le retard
   *   passerait `INSERT_DELAY_MAX_S`
   * Et ce que lève le pilote : rien n'est alors posé.
   */
  readonly add: <Settings extends object>(
    id: string,
    driver: IInsertDriver<Settings>,
    options?: IInsertOptions<Settings>,
  ) => Promise<ITunedInsertSlot<Settings>>;
  /** Change sa place, en fondu entre l'ordre d'avant et le neuf. */
  readonly move: (id: string, at: number) => void;
  /** Retire un insert, en fondu, puis le ferme. */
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
  /** L'attente du son direct ; `null` : cet insert ne retarde rien. */
  pad: IPad | null;
  /** L'instant où le direct attend autant que le traité : pas de croisement avant. */
  even: number;
}
interface IEntry {
  readonly id: string;
  readonly label: string;
  state: InsertState;
  failure: unknown;
  latencyS: number;
  readonly open: (place: IInsertPlace) => Omit<IVoice, "wet">;
}
/** Une chaîne d'inserts, dans un ordre. */
interface ILane {
  /** Dans l'ordre des câbles ; ceux qui sortent en fondu y sont encore. */
  readonly order: IStage[];
  readonly stages: Map<IEntry, IStage>;
  readonly out: GainNode;
}
interface IPath {
  channels: number;
  bed: IInsertPlace["bed"];
  readonly head: GainNode;
  readonly tail: GainNode;
  /** Celle qu'on entend, ou qui arrive ; les autres s'éteignent. */
  lane: ILane;
  readonly fading: Set<ILane>;
  /** Pose la tête et la queue ; `null` : c'est fait. */
  splice: (() => void) | null;
  /** Des inserts en train de sortir : un déplacement les attend. */
  leaving: number;
}

/**
 * Les inserts d'un point de la console. `check` lève si ce point n'en porte
 * pas ; `spliced` est appelé quand la tête et la queue viennent d'être posées ;
 * `align` fait attendre les autres chemins autant que `id` retarde.
 */
export function createInsertRack(
  context: BaseAudioContext,
  check: () => void,
  spliced: () => void,
  align: IAligner,
  id: string,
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
  const unplug = (from: AudioNode, to: AudioNode): void => {
    try {
      from.disconnect(to);
    } catch {
      // Déjà débranché.
    }
  };
  /**
   * Après un fondu, et `more` secondes. Hors ligne, aucun minuteur : ce qui est
   * muet reste branché. L'heure se lit sur le contexte : sous charge, le son
   * prend du retard sur la montre, et le fondu ne serait pas fini.
   */
  const afterFade = (act: () => void, more = 0): void => {
    if (!realtime) return;
    const due = context.currentTime + FADED_MS / 1000 + more;
    const end = (): void => {
      const left = context.state === "running" ? due - context.currentTime : 0;
      if (left > 0) setTimeout(end, Math.max(left * 1000, 10));
      else act();
    };
    setTimeout(end, FADED_MS + more * 1000);
  };
  const shape = (path: Pick<IPath, "channels">, node: GainNode): void => {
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
  const engage = (stage: IStage, asked = soon()): void => {
    const { voice, even } = stage;
    // Le direct n'attend pas encore autant : `even` connu, il s'engagera.
    if (voice === null || even === Infinity) return;
    const start = Math.max(asked, even);
    const fresh = stage.turn++ === 0;
    if (stage.fed) {
      rampAt(stage.dry.gain, 0, start, CROSSFADE_TAU_S);
      rampAt(voice.wet.gain, 1, start, CROSSFADE_TAU_S);
      return;
    }
    // Le direct tient (ou finit de revenir) le temps que le traité soit
    // amorcé. Le croisement est programmé dans le moteur : aucun minuteur.
    feed(stage, voice);
    if (!fresh) rampAt(stage.dry.gain, 1, asked, CROSSFADE_TAU_S);
    const at = Math.max(even, context.currentTime + voice.latencyS + PRIME_S);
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
    let at = path.lane.order.length;
    for (const next of entries.slice(entries.indexOf(entry) + 1)) {
      const i = path.lane.order.findIndex(
        (s) => s === path.lane.stages.get(next),
      );
      if (i < 0) continue;
      at = i;
      break;
    }
    const prev =
      at === 0 ? path.head : (path.lane.order[at - 1]?.last ?? path.head);
    const next = path.lane.order[at]?.first ?? path.lane.out;
    path.lane.order.splice(at, 0, stage);
    prev.connect(stage.first);
    stage.last.connect(next);
    prev.disconnect(next);
  };
  /** Le retire ; il est à l'identité : pas un échantillon ne change. */
  const unlink = (path: IPath, stage: IStage): void => {
    const at = path.lane.order.indexOf(stage);
    if (at < 0) return;
    const prev =
      at === 0 ? path.head : (path.lane.order[at - 1]?.last ?? path.head);
    const next = path.lane.order[at + 1]?.first ?? path.lane.out;
    path.lane.order.splice(at, 1);
    prev.connect(next);
    prev.disconnect(stage.first);
    stage.last.disconnect(next);
  };
  /** Le même insert sur un autre chemin, ou dans la chaîne d'avant : même retard. */
  const likeOf = (entry: IEntry, not: IStage): IStage | undefined => {
    for (const { lane } of paths) {
      const s = lane.stages.get(entry);
      if (s !== undefined && s !== not) return s;
    }
    return undefined;
  };
  /** Le direct de cet étage attend ce que le traité retarde ; il s'engage ensuite. */
  const even = (
    entry: IEntry,
    stage: IStage,
    latencyS: number,
    like = likeOf(entry, stage)?.pad ?? undefined,
  ): void => {
    const frames = align.frames(latencyS);
    if (frames === 0 && stage.pad === null) return;
    if (stage.pad === null) {
      stage.pad = align.pad(stage.first, stage.dry, like);
      stage.first.disconnect(stage.dry);
    }
    if (stage.pad.aimed !== frames) stage.pad.aim(frames);
    stage.even = Infinity;
    stage.pad.reached((at) => {
      stage.even = at;
      if (entry.state === "on") engage(stage);
    });
  };
  const stageOf = (path: IPath, voice: IVoice | null): IStage => {
    const stage: IStage = {
      first: gain(path, 1),
      dry: gain(path, 1),
      last: gain(path, 1),
      voice,
      fed: false,
      turn: 0,
      pad: null,
      even: 0,
    };
    stage.first.connect(stage.dry).connect(stage.last);
    return stage;
  };
  const place = (path: IPath, entry: IEntry, voice: IVoice | null): void => {
    const stage = stageOf(path, voice);
    const like = likeOf(entry, stage);
    path.lane.stages.set(entry, stage);
    // Sa ligne d'abord : posé sur le chemin, il n'y a plus qu'un câble à changer.
    even(
      entry,
      stage,
      voice?.latencyS ?? entry.latencyS,
      like?.pad ?? undefined,
    );
    link(path, entry, stage);
    if (stage.pad === null && entry.state === "on") engage(stage);
  };

  /** Tombé : le son direct revient, sur tous les chemins. */
  const fail = (entry: IEntry, cause: unknown): void => {
    if (entry.state === "failed" || !entries.includes(entry)) return;
    entry.state = "failed";
    entry.failure = cause;
    for (const path of paths) {
      const stage = path.lane.stages.get(entry);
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
    const stage = path.lane.stages.get(entry);
    if (stage === undefined) return true;
    let voice: IVoice;
    try {
      voice = voiceOf(path, entry);
    } catch (e) {
      fail(entry, e);
      return false;
    }
    if (align.frames(voice.latencyS) > align.frames(INSERT_DELAY_MAX_S)) {
      voice.close();
      fail(entry, tooLate());
      return false;
    }
    // L'ancien s'éteint et le direct revient d'un même pas.
    const start = soon();
    drop(stage, start);
    stage.voice = voice;
    if (voice.latencyS !== entry.latencyS) {
      entry.latencyS = voice.latencyS;
      if (entry.state === "on")
        rampAt(stage.dry.gain, 1, start, CROSSFADE_TAU_S);
      even(entry, stage, voice.latencyS);
      align.update();
    } else if (entry.state === "on") engage(stage, start);
    return true;
  };
  const enable = (entry: IEntry, on: boolean): void => {
    if (!entries.includes(entry) || entry.state === (on ? "on" : "off")) return;
    const retry = entry.state === "failed";
    entry.state = on ? "on" : "off";
    entry.failure = null;
    for (const path of paths) {
      const stage = path.lane.stages.get(entry);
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
    path.head.connect(path.lane.out);
    splice();
    spliced();
  };
  /** Les trames que ce point ajoute à son chemin, ceux qui sortent compris. */
  align.own(id, () => {
    let sum = 0;
    const path = paths.values().next().value;
    for (const s of path?.lane.order ?? []) sum += s.pad?.aimed ?? 0;
    return sum;
  });
  const tooLate = (): MediaGraphError =>
    new MediaGraphError(
      "delay",
      `« ${id} » : les inserts retarderaient le son de plus de ${String(INSERT_DELAY_MAX_S * 1000)} ms`,
    );
  /** La réduction de l'insert, lue sur le premier chemin ; 0 : contourné. */
  const reductionOf = (entry: IEntry): number => {
    const path = paths.values().next().value;
    return entry.state === "on"
      ? (path?.lane.stages.get(entry)?.voice?.reductionDb?.() ?? 0)
      : 0;
  };
  const needed = (name: string): IEntry => {
    const entry = entries.find((e) => e.id === name);
    if (entry === undefined)
      throw new MediaGraphError("unknown", `insert « ${name} » inconnu`);
    return entry;
  };
  /** Un rang dans la liste ; hors bornes ou absent : la fin. */
  const rank = (at: number | undefined): number =>
    at === undefined || !(at >= 0)
      ? entries.length
      : Math.min(Math.floor(at), entries.length);

  const laneOf = (path: Pick<IPath, "channels" | "tail">): ILane => {
    const out = context.createGain();
    shape(path, out);
    out.connect(path.tail);
    return { order: [], stages: new Map(), out };
  };
  /** Rend une chaîne que plus rien ne fait entendre. */
  const discard = (path: IPath, lane: ILane): void => {
    path.fading.delete(lane);
    unplug(path.head, lane.order[0]?.first ?? lane.out);
    lane.out.disconnect();
    for (const s of lane.order) {
      drop(s);
      s.pad?.close();
    }
  };
  /**
   * Le chemin suit l'ordre de la liste : une seconde chaîne, neuve, prend la
   * suite de la première en fondu. Les deux retardent autant : rien ne se
   * décale, et un limiteur déplacé ne manque à aucun instant.
   */
  const reorder = (path: IPath): void => {
    const old = path.lane;
    const list = entries.filter((e) => old.stages.has(e));
    const same = list.every((e, i) => old.order[i] === old.stages.get(e));
    if (same || !paths.has(path)) return;
    // Un fondu court encore : le suivant part de sa fin (hors ligne, rien ne finit).
    if (realtime && (path.fading.size > 0 || path.leaving > 0)) return;
    const voices = new Map<IEntry, IVoice>();
    for (const e of list) {
      if (old.stages.get(e)?.voice === null) continue;
      try {
        voices.set(e, voiceOf(path, e));
      } catch (cause) {
        fail(e, cause);
      }
    }
    const lane = laneOf(path);
    lane.out.gain.value = 0;
    let last: AudioNode = path.head;
    for (const e of list) {
      const was = old.stages.get(e);
      const voice = voices.get(e) ?? null;
      const stage = stageOf(path, voice);
      lane.order.push(stage);
      lane.stages.set(e, stage);
      last.connect(stage.first);
      ({ last } = stage);
      if (voice !== null && e.state === "on" && was?.even !== Infinity) {
        // Personne ne l'entend encore : il est en service tout de suite.
        stage.turn = 1;
        stage.dry.gain.value = 0;
        voice.wet.gain.value = 1;
        feed(stage, voice);
      }
      if (was?.pad != null) even(e, stage, e.latencyS, was.pad);
    }
    last.connect(lane.out);
    path.lane = lane;
    path.fading.add(old);
    const lag = list.reduce((sum, e) => sum + e.latencyS, 0);
    const t = context.currentTime;
    const at = t === 0 ? 0 : t + lag + PRIME_S;
    if (at === 0) {
      lane.out.gain.value = 1;
      discard(path, old);
      return;
    }
    for (const l of path.fading) rampAt(l.out.gain, 0, at, CROSSFADE_TAU_S);
    rampAt(lane.out.gain, 1, at, CROSSFADE_TAU_S);
    afterFade(() => {
      discard(path, old);
      reorder(path);
    }, lag + PRIME_S);
  };

  const slots = new Map<IEntry, IInsertSlot>();
  const rack: IInsertRack = {
    get list() {
      return entries.flatMap((e) => slots.get(e) ?? []);
    },
    get latencyS() {
      return entries.reduce((sum, e) => sum + e.latencyS, 0);
    },
    async add<Settings extends object>(
      name: string,
      driver: IInsertDriver<Settings>,
      options: IInsertOptions<Settings> = {},
    ) {
      check();
      const gone = (): MediaGraphError =>
        new MediaGraphError(
          "unknown",
          `insert « ${name} » : sa place n'est plus`,
        );
      if (isClosed()) throw gone();
      if (taken.has(name))
        throw new MediaGraphError("duplicate", `insert « ${name} » déjà posé`);
      taken.add(name);
      const clamp = driver.clamp ?? ((s: Readonly<Settings>) => s);
      let settings = clamp({ ...driver.defaults, ...options.settings });
      const live = new Set<IInsert<Settings>>();
      let gauge = false;
      const entry: IEntry = {
        id: name,
        label: driver.label,
        state: options.on === false ? "off" : "on",
        failure: null,
        latencyS: 0,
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
        for (const v of voices.values())
          entry.latencyS = Math.max(entry.latencyS, v.latencyS);
        if (
          entry.latencyS > 0 &&
          align.probe(id, align.frames(entry.latencyS)) > INSERT_DELAY_MAX_S
        ) {
          for (const v of voices.values()) v.close();
          throw tooLate();
        }
        entries.splice(rank(options.at), 0, entry);
        for (const path of paths) {
          open(path);
          place(path, entry, voices.get(path) ?? null);
        }
        if (entry.latencyS > 0) align.update();
      } catch (e) {
        taken.delete(name);
        throw e;
      }
      const slot: ITunedInsertSlot<Settings> = {
        id: name,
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
          return entry.latencyS;
        },
        get reductionDb() {
          return gauge ? reductionOf(entry) : null;
        },
        enable: (on) => {
          enable(entry, on);
        },
        tune: (patch) => {
          settings = clamp({ ...settings, ...patch });
          for (const path of paths) path.lane.stages.get(entry)?.voice?.tune();
          tell();
        },
      };
      slots.set(entry, slot);
      tell();
      return slot;
    },
    move(name, at) {
      const entry = needed(name);
      const from = entries.indexOf(entry);
      entries.splice(from, 1);
      const to = rank(at);
      entries.splice(to, 0, entry);
      if (to === from) return;
      for (const path of paths) reorder(path);
      tell();
    },
    remove(name) {
      const entry = needed(name);
      entries.splice(entries.indexOf(entry), 1);
      slots.delete(entry);
      taken.delete(name);
      for (const path of paths) {
        const stage = path.lane.stages.get(entry);
        if (stage === undefined) continue;
        path.lane.stages.delete(entry);
        path.leaving++;
        const start = soon();
        bypass(stage, start);
        drop(stage, start);
        // Il n'est plus qu'une attente : elle glisse à zéro, puis il s'en va.
        const gone = (): void => {
          unlink(path, stage);
          stage.pad?.close();
          path.leaving--;
          reorder(path);
        };
        if (stage.pad === null) {
          afterFade(gone);
          continue;
        }
        const { pad } = stage;
        const shrink = (): void => {
          if (!paths.has(path)) return;
          pad.aim(0);
          pad.reached((when) => {
            // Un peu après l'arrivée : partir avant ferait une marche.
            if (realtime) align.after(when + ORDER_LEAD_S, gone);
          });
          align.update(start + CROSSFADE_TAU_S * 10);
        };
        if (realtime) afterFade(shrink);
        else shrink();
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
    for (const lane of [path.lane, ...path.fading])
      for (const s of lane.order) {
        drop(s);
        s.pad?.close();
      }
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
        lane: laneOf({ channels, tail }),
        fading: new Set(),
        leaving: 0,
        splice: () => {
          splice(head, tail);
        },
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
          shape(path, path.lane.out);
          for (const s of path.lane.order) {
            for (const g of [s.first, s.dry, s.last]) shape(path, g);
            s.pad?.reshape();
          }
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
      align.own(id, null);
      align.changed();
      entries.length = 0;
      slots.clear();
      watchers.clear();
    },
  };
}
