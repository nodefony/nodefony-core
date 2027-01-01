/**
 * Le RATTRAPAGE du retard des inserts (ADR `socle-et-kits.md`, § 3.2) : quand
 * un insert retarde un chemin, tous ceux qui se REJOIGNENT au même point de
 * somme (un sous-groupe, un auxiliaire, un N-1, le bus de solo, le master) y
 * arrivent ensemble, à l'échantillon.
 *
 *  - le retard se calcule PAR CHEMIN (`solveDelays`, pur) : un point attend le
 *    plus en retard de ce qui y entre, et chaque câble ne retient que ce qui lui
 *    manque ;
 *  - un câble qui n'a rien à attendre n'a pas de ligne à retard : aucun nœud
 *    tant que rien ne retarde ;
 *  - d'un retard à l'autre, TOUT glisse ensemble, en ligne droite, du même
 *    départ à la même arrivée. La somme de deux droites est une droite : deux
 *    chemins alignés au départ et à l'arrivée le restent à chaque instant. Ni
 *    effet de peigne, ni creux, ni clic.
 *
 * Chargé à la demande avec les inserts (`inserts.ts`).
 */
import type { IGraphFollower, IGraphWire, IInlet } from "../engine/AudioGraph";

/**
 * Le plus long retard que les inserts peuvent donner à un chemin, en s. Au-delà
 * la pose est refusée (`MediaGraphError`, `delay`). C'est moins que les 125 ms
 * à partir desquelles un son en retard sur l'image se remarque (UIT-R BT.1359-1,
 * seuil de détection), même si l'image ne suit pas.
 */
export const INSERT_DELAY_MAX_S = 0.1;

/**
 * La vitesse d'un glissement : 3 ms de retard par seconde. La hauteur du son
 * bouge d'autant, 0,3 % (5 centièmes de demi-ton), le temps du glissement ; le
 * retard d'un limiteur (5,2 ms) s'installe en 1,7 s.
 */
const GLIDE_RATE = 0.003;
/** L'avance d'un glissement : tous ses ordres sont donnés avant son départ. */
const LEAD_S = 0.05;

/** Un câble, vu du calcul : du propriétaire de la prise au point de somme. */
export interface IDelayEdge {
  readonly from: string;
  readonly to: string;
}
/** Ce que l'application a réglé. */
export interface IDelayRules {
  /** Faux : personne n'attend personne. */
  readonly on: boolean;
  /** Les tranches qui n'attendent jamais, et que personne n'attend. */
  readonly live: ReadonlySet<string>;
  /** Tranche de retour → l'auxiliaire dont elle ramène le son. */
  readonly returns: ReadonlyMap<string, string>;
}
/** Un calcul fini ; en trames. */
export interface IDelayPlan {
  /** Le retard du son à la SORTIE d'une tranche ou d'un bus, ses inserts compris. */
  readonly out: (id: string) => number;
  /** Ce que le câble doit retenir. */
  readonly wait: (from: string, to: string) => number;
  /** Le plus long de tous. */
  readonly max: number;
}

/**
 * Le retard de chaque chemin (graphe sans boucle). `own` : les trames ajoutées
 * par les inserts d'une tranche ou d'un bus.
 */
export function solveDelays(
  edges: Iterable<IDelayEdge>,
  own: (id: string) => number,
  rules: IDelayRules,
): IDelayPlan {
  const feeds = new Map<string, Set<string>>();
  const ids = new Set<string>();
  for (const { from, to } of edges) {
    // Un retour renvoyé à son propre auxiliaire : la boucle ne compte pas.
    if (rules.returns.get(from) === to) continue;
    const list = feeds.get(to);
    if (list === undefined) feeds.set(to, new Set([from]));
    else list.add(from);
    ids.add(from).add(to);
  }
  const frees = new Map<string, boolean>();
  /** En direct : la tranche elle-même, ou un bus qui ne porte que des directs. */
  const free = (id: string): boolean => {
    let f = frees.get(id);
    if (f === undefined) {
      const inputs = feeds.get(id);
      f =
        inputs === undefined
          ? rules.live.has(id)
          : [...inputs].every((from) => free(from));
      frees.set(id, f);
    }
    return f;
  };
  const arrivals = new Map<string, number>();
  const outs = new Map<string, number>();
  const out = (id: string): number => {
    let d = outs.get(id);
    if (d === undefined) {
      // Deux retours croisés : la boucle est coupée, elle compte pour zéro.
      outs.set(id, 0);
      const back = rules.returns.get(id);
      d = (back === undefined ? arrival(id) : out(back)) + own(id);
      outs.set(id, d);
    }
    return d;
  };
  /** Un point attend le plus en retard ; les directs n'y comptent pas. */
  const arrival = (id: string): number => {
    let late = 0;
    const all = free(id);
    for (const from of feeds.get(id) ?? [])
      if (all || !free(from)) late = Math.max(late, out(from));
    arrivals.set(id, late);
    return late;
  };
  let max = 0;
  for (const id of ids) max = Math.max(max, out(id));
  return {
    out: (id) => outs.get(id) ?? 0,
    wait: (from, to) =>
      rules.on && !(frees.get(from) ?? rules.live.has(from))
        ? Math.max(0, (arrivals.get(to) ?? 0) - (outs.get(from) ?? 0))
        : 0,
    max,
  };
}

/** Une ligne à retard qui suit les glissements ; en trames. */
interface ILine {
  node: DelayNode;
  /** Au départ du glissement en cours, et à son arrivée. */
  readonly from: () => number;
  readonly to: () => number;
}

/** La ligne du son DIRECT d'un insert : il attend autant que le traité. */
export interface IPad {
  /** Le retard demandé, en trames. */
  readonly aimed: number;
  /** Demande un retard ; le glissement part au prochain `update`. */
  aim(frames: number): void;
  /**
   * `act` reçoit l'instant où le retard demandé est atteint, dès qu'il est
   * connu. Un `aim` de plus l'annule.
   */
  reached(act: (at: number) => void): void;
  /** Ses canaux ont changé : une ligne neuve, sans trou. */
  reshape(): void;
  close(): void;
}

export interface IAlignHost {
  readonly context: BaseAudioContext;
  /** Le contexte court en temps réel : les minuteurs ont un sens. */
  readonly realtime: boolean;
  readonly wires: () => readonly IGraphWire[];
  /** Ce point additionne : on y aligne. Faux : une sortie ou une écoute, qui choisit. */
  readonly sums: (id: string) => boolean;
  readonly rules: IDelayRules;
  /** Repose tous les câbles là où `landing` les veut. */
  readonly relay: () => void;
  readonly atTime: (due: number, act: () => void) => void;
  /** Les retards ont changé. */
  readonly tell: () => void;
}

export interface IAligner extends IGraphFollower {
  /** Où atterrit un câble de `owner` vers `to`, l'entrée du point `point` (ou de son jumeau). */
  readonly landing: (owner: string, point: string, to: IInlet) => AudioNode;
  /** Une ligne entre deux nœuds, à leurs canaux ; `like` : au même retard, sur le même glissement. */
  readonly pad: (first: AudioNode, last: AudioNode, like?: IPad) => IPad;
  /** Les trames qu'ajoutent les inserts de `id` ; `null` : il est parti. */
  readonly own: (id: string, frames: (() => number) | null) => void;
  /** Refait le calcul et lance le glissement ; `start` : pas avant (s). */
  readonly update: (start?: number) => void;
  /** Le plus long chemin si `id` ajoutait `frames` de plus ; en s. */
  readonly probe: (id: string, frames: number) => number;
  readonly frames: (seconds: number) => number;
  /** Le retard à la sortie d'une tranche ou d'un bus, en s. */
  readonly out: (id: string) => number;
  /** À cet instant du contexte, s'il court. */
  readonly after: (due: number, act: () => void) => void;
  readonly close: () => void;
}

export function createAligner(host: IAlignHost): IAligner {
  const { context, realtime } = host;
  const rate = context.sampleRate;
  const owns = new Map<string, () => number>();
  const lines = new Map<string, ILine & { used: number }>();
  const pads = new Set<ILine & { step: () => void; told: () => void }>();
  /** Avant et après le glissement en cours, et ses deux instants. */
  let was = solveDelays([], () => 0, host.rules);
  let now = was;
  let t0 = 0;
  let t1 = 0;
  /** Quelque chose a bougé pendant un glissement : le suivant en tiendra compte. */
  let dirty = false;
  let asked = false;
  let closed = false;
  let turn = 0;
  /** Où en est chaque ligne d'insert : le jumeau stéréo d'un bus la suit. */
  const twins = new WeakMap<IPad, () => [number, number, number]>();

  const own = (id: string): number => owns.get(id)?.() ?? 0;
  const edges = (): IDelayEdge[] => {
    const list: IDelayEdge[] = [];
    for (const { from, to, live } of host.wires())
      if (live && host.sums(to.id))
        list.push({ from: from.owner ?? from.id, to: to.id });
    return list;
  };

  const lineOf = (like: AudioNode): DelayNode => {
    const node = context.createDelay(INSERT_DELAY_MAX_S + 128 / rate);
    node.channelCount = like.channelCount;
    node.channelCountMode = "explicit";
    node.channelInterpretation = like.channelInterpretation;
    return node;
  };
  /** Donne à la ligne le glissement en cours. */
  const glide = ({ node, from, to }: ILine): void => {
    if (from() === to()) return;
    node.delayTime.setValueAtTime(from() / rate, t0);
    node.delayTime.linearRampToValueAtTime(to() / rate, t1);
  };
  /** Une ligne neuve prend le glissement là où il en est. */
  const join = (line: ILine): void => {
    const { delayTime } = line.node;
    const t = context.currentTime;
    const a = line.from() / rate;
    const b = line.to() / rate;
    if (t >= t1 || a === b) {
      delayTime.value = b;
    } else if (t <= t0) {
      delayTime.value = a;
      glide(line);
    } else {
      delayTime.setValueAtTime(a + ((b - a) * (t - t0)) / (t1 - t0), t);
      delayTime.linearRampToValueAtTime(b, t1);
    }
  };
  /** Une ligne quittée : ce qu'elle contient finit de sortir. */
  const drain = (node: AudioNode): void => {
    if (realtime)
      setTimeout(() => {
        node.disconnect();
      }, INSERT_DELAY_MAX_S * 2000);
  };

  const landing = (owner: string, point: string, to: IInlet): AudioNode => {
    const from = (): number => was.wait(owner, point);
    const until = (): number => now.wait(owner, point);
    if (
      closed ||
      !host.sums(point) ||
      (until() === 0 && (from() === 0 || context.currentTime >= t1))
    )
      return to.input;
    const key = JSON.stringify([owner, to.id]);
    let line = lines.get(key);
    // Les canaux du bus ont changé (écoute 5.1) : une ligne neuve prend la suite
    // pendant que celle d'avant se vide. Changer ceux d'une ligne en service
    // effacerait ce qu'elle contient.
    if (line?.node.channelCount !== to.input.channelCount) {
      if (line !== undefined) drain(line.node);
      line = { node: lineOf(to.input), from, to: until, used: 0 };
      join(line);
      line.node.connect(to.input);
      lines.set(key, line);
    }
    line.used = turn;
    return line.node;
  };
  /** Repose les câbles, puis rend les lignes où plus rien n'atterrit. */
  const relay = (): void => {
    turn++;
    host.relay();
    for (const [key, line] of lines)
      if (line.used !== turn) {
        lines.delete(key);
        drain(line.node);
      }
  };

  const update = (start = 0): void => {
    const t = context.currentTime;
    if (closed) return;
    // Un glissement n'est jamais interrompu : le suivant part de son arrivée.
    if (realtime && t < t1) {
      dirty = true;
      return;
    }
    dirty = false;
    const list = edges();
    const { on, live, returns } = host.rules;
    was = now;
    // Les réglages de cette heure : l'application les change en place.
    now = solveDelays(list, own, {
      on,
      live: new Set(live),
      returns: new Map(returns),
    });
    let span = 0;
    const far = (a: number, b: number): void => {
      span = Math.max(span, Math.abs(a - b));
    };
    for (const p of pads) {
      p.step();
      far(p.from(), p.to());
    }
    for (const { from, to } of list) {
      far(was.out(to), now.out(to));
      far(was.wait(from, to), now.wait(from, to));
    }
    if (span > 0) {
      // Une console qui n'a pas commencé à sonner ne glisse pas.
      t0 = t === 0 ? 0 : Math.max(t + LEAD_S, t1, start);
      t1 = t === 0 ? 0 : t0 + span / rate / GLIDE_RATE;
      for (const l of [...lines.values(), ...pads])
        if (t1 > 0) glide(l);
        else join(l);
      if (realtime && t1 > 0)
        host.atTime(t1 + LEAD_S, () => {
          if (closed) return;
          if (dirty) update();
          else relay();
        });
    }
    relay();
    for (const p of pads) p.told();
    host.tell();
  };

  return {
    land: (from, to) => landing(from.owner ?? from.id, to.id, to),
    landing,
    changed() {
      // Rien ne retarde, rien ne glisse : rien à calculer.
      if (asked || (pads.size === 0 && lines.size === 0)) return;
      asked = true;
      // Plusieurs câbles bougent d'un même geste : un seul calcul.
      queueMicrotask(() => {
        asked = false;
        update();
      });
    },
    update,
    pad(first, last, like) {
      let aimed = 0;
      let a = 0;
      let b = 0;
      let act: ((at: number) => void) | null = null;
      const twin = like === undefined ? undefined : twins.get(like);
      if (twin !== undefined) [aimed, a, b] = twin();
      const line = {
        node: lineOf(first),
        from: () => a,
        to: () => b,
        step: () => {
          a = b;
          b = aimed;
        },
        told: () => {
          if (b !== aimed || act === null) return;
          const run = act;
          act = null;
          run(Math.max(t1, context.currentTime));
        },
      };
      const plug = (): void => {
        join(line);
        first.connect(line.node).connect(last);
      };
      plug();
      pads.add(line);
      const pad: IPad = {
        get aimed() {
          return aimed;
        },
        aim(frames) {
          act = null;
          aimed = frames;
        },
        reached(run) {
          act = run;
          line.told();
        },
        reshape() {
          const old = line.node;
          line.node = lineOf(first);
          plug();
          first.disconnect(old);
          drain(old);
        },
        close() {
          if (!pads.delete(line)) return;
          first.disconnect(line.node);
          line.node.disconnect();
        },
      };
      twins.set(pad, () => [aimed, a, b]);
      return pad;
    },
    own(id, frames) {
      if (frames === null) owns.delete(id);
      else owns.set(id, frames);
    },
    probe: (id, frames) =>
      solveDelays(edges(), (x) => own(x) + (x === id ? frames : 0), host.rules)
        .max / rate,
    frames: (s) => Math.round(s * rate),
    out: (id) => now.out(id) / rate,
    after: host.atTime,
    close() {
      closed = true;
    },
  };
}
