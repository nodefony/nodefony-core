/**
 * Le son qui suit l'image (AFV, ADR D16, D18 F7) : le mélangeur MÈNE la
 * tranche. La lib ne sait pas QUELLE tranche suit QUELLE image : l'application
 * le dit (même identifiant, et `channel(id)` rend la tranche, ou `null`).
 * Une tranche qui ne suit pas n'est jamais touchée ; une qui cesse de suivre,
 * ou qu'on oublie, retrouve son son (`afv(1)`) ; le fader ne bouge jamais.
 *
 * Deux façons, selon l'horloge :
 *
 * - **programmé** (une horloge du son est donnée, `clock` : le temps de
 *   régie et son contexte audio) : un AUTO, un fondu au noir — à la main ou
 *   armés — sont POSÉS d'avance sur le gain de chaque tranche qui suit, en
 *   UNE courbe (`afvCurve`, la part de l'image × (1 − noir), `afvGainAt`) :
 *   le son bascule à l'échantillon, au même instant que l'image. L'état reçu
 *   à chaque image n'y coûte qu'une comparaison : sa SIGNATURE (ce qui fait
 *   le mouvement : départs, durée, sources, levier, tête des gestes armés,
 *   décalage de la régie) ne change pas. Seule la TÊTE de la file armée est
 *   posée, et seulement dans l'horizon {@link AFV_HORIZON_S} : un seul
 *   minuteur réveille le suivi à `tête − horizon` (il couvre le bridage à
 *   une fois par seconde d'un onglet caché). Une coupe armée est une marche
 *   posée d'avance (`afv(g, at)`) ; si elle tombe pendant un mouvement, elle
 *   n'est pas posée (une marche ne tient pas dans une courbe) : l'état de
 *   son départ la fait, sans la précision à l'échantillon.
 *   En ROUE LIBRE (la régie ne sait plus où est le contexte : `offsetS`
 *   NaN), la même courbe, sur un décalage pris à l'instant (`mixer.now()`
 *   − `currentTime`), gardé jusqu'au prochain recalage.
 * - **par messages** (sans horloge du son, ou une tranche sans
 *   `afvCurve`) : le gain à l'instant (`afvGainAt` à `mixer.now()`), en
 *   rampe ; l'état ne dit plus le mouvement image par image (ADR D18,
 *   critère 7) : tant qu'il dure, UN minuteur de page le relit toutes les
 *   {@link AFV_MESSAGE_MS} ms (bridé à une fois par seconde dans un onglet
 *   caché : l'état d'arrivée pose la valeur exacte). Le levier tiré à la
 *   main passe par ses états, dans tous les cas.
 */
import {
  AFV_POINTS,
  afvGainAt,
  afvLead,
  blackAt,
  sounds,
} from "../../switcher/view";
import type { ISwitcherMotion, ISwitcherView } from "../../switcher/view";
import type { ISwitcherState } from "../../switcher/switcher";

/** Ce qu'il faut d'une tranche : `IConsoleChannel` (`media/web`) l'est. */
export interface IFollowTarget {
  /** À la main, en rampe ; `at` (temps du contexte) : posé d'avance. */
  afv(gain: number, at?: number): void;
  /** Programmé : la courbe de `at` à `at + durationS` (temps du contexte). Absent : par messages. */
  afvCurve?(values: Float32Array, at: number, durationS: number): void;
}

/** Ce qu'il faut du mélangeur : son état, son horloge et son événement `state` (`IMixer` l'est). */
export interface IFollowSource {
  /** Le dernier état reçu. */
  readonly state: ISwitcherState;
  /** Maintenant sur l'horloge des gestes, celle des instants de l'état (s). */
  now(): number;
  /** Écoute les changements d'état ; rend de quoi se désabonner. */
  on(type: "state", listener: (s: ISwitcherState) => void): () => void;
}

/**
 * L'horloge du son : `IRegie` (`media/web/clock`) l'est. Les instants de
 * l'état du mélangeur sont en temps de régie ; `régie − offsetS` est le temps
 * du contexte où se posent les courbes.
 */
export interface IFollowClock {
  /** Le contexte des tranches menées. */
  readonly context: BaseAudioContext;
  /** régie − contexte (s) ; NaN (roue libre) : par messages. */
  readonly offsetS: number;
}

const leadOf = (ctx: BaseAudioContext): number =>
  afvLead(ctx.sampleRate, "baseLatency" in ctx ? Number(ctx.baseLatency) : 0);

/** Un geste armé est posé sur le son tant (s) avant son départ, pas avant. */
export const AFV_HORIZON_S = 2;

/** Par messages, pendant un mouvement : le gain relu tous les tant de ms (une image à 25 i/s). */
export const AFV_MESSAGE_MS = 40;

/** Le suivi du son par l'image, en service. */
export interface IFollowImage {
  /** La tranche `id` suit l'image `id`, ou plus (son son revient). */
  set(id: string, on: boolean): void;
  /** La tranche `id` suit son image. */
  follows(id: string): boolean;
  /** Oublie `id` (image ou tranche retirée) : son son revient s'il suivait. */
  forget(id: string): void;
  /** L'horloge du son, ou `null` (par messages). */
  clock(clock: IFollowClock | null): void;
  /** L'horloge a changé d'état (roue libre, recalage) : ce qui doit l'être est reposé. */
  resync(): void;
  /** Ne mène plus rien : chaque tranche menée retrouve son son. */
  stop(): void;
}

/** Par tranche qui suit : la génération de signature appliquée, le dernier gain tenu (NaN : une courbe). */
interface IRecord {
  gen: number;
  g: number;
}

/** Égaux, NaN compris. */
const same = (a: number, b: number): boolean =>
  a === b || (Number.isNaN(a) && Number.isNaN(b));

/**
 * Fait suivre le son des tranches à l'image du mélangeur. `channel` rend la
 * tranche d'une image, `initial` celles qui suivent déjà, `clock` le temps de
 * la régie : sans lui, le son suit par messages, moins finement.
 */
export function followImage(
  mixer: IFollowSource,
  channel: (id: string) => IFollowTarget | null,
  initial: Iterable<readonly [string, boolean]> = [],
  clock: IFollowClock | null = null,
): IFollowImage {
  const follows = new Map<string, boolean>();
  const records = new Map<string, IRecord>();
  let clk = clock;
  let lead = clk === null ? 0 : leadOf(clk.context);
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  /** Par messages : le minuteur d'un mouvement en cours. */
  let ticker: ReturnType<typeof setInterval> | undefined;
  /** En roue libre : le décalage pris à l'instant, gardé jusqu'au recalage (NaN : à prendre). */
  let freeOffset = Number.NaN;
  const work = new Float32Array(AFV_POINTS);

  // La signature du mouvement (champs scalaires, aucune allocation par état).
  let gen = 0;
  let sProgram: string | null = null;
  let sPreview: string | null = null;
  let sScenes: ISwitcherState["scenes"] | null = null;
  let sTransition = "";
  let sDuration = Number.NaN;
  let sAutoFrom = Number.NaN;
  let sAutoSince = Number.NaN;
  let sLever = Number.NaN;
  let sToBlack = false;
  let sBlackFrom = Number.NaN;
  let sBlackSince = Number.NaN;
  let sHeadAt = Number.NaN;
  let sHeadTo: string | null = null;
  let sHeadCut = false;
  let sOffset = Number.NaN;

  // Le plan de la génération : le mouvement [start, end] (régie) lu dans
  // `view` ; une coupe armée à poser (cutAt, cutTo).
  let start = Infinity;
  let end = -Infinity;
  let view: ISwitcherView & ISwitcherMotion = mixer.state;
  let cutAt = Number.NaN;
  let cutTo: string | null = null;
  /** La vue prédite d'un AUTO armé : un seul objet, réécrit. */
  const predicted = {
    program: null as string | null,
    preview: null as string | null,
    // Le son n'en dépend pas : il suit l'image principale.
    layers: [],
    scenes: mixer.state.scenes,
    position: 0,
    shares: mixer.state.shares,
    black: 0,
    durationS: 1,
    autoFrom: 0,
    autoSince: Number.NaN,
    toBlack: false,
    blackFrom: 0,
    blackSince: 0,
  };

  /** Rend vrai si la signature a changé (et la retient). */
  const changed = (s: ISwitcherState, offset: number): boolean => {
    const head = s.armed.at(0);
    const lever = Number.isNaN(s.autoSince) ? s.position : Number.NaN;
    const headAt = head === undefined ? Number.NaN : head.atS;
    const headTo = head === undefined ? null : head.to;
    const headCut = head?.gesture === "cut";
    if (
      s.program === sProgram &&
      s.preview === sPreview &&
      s.scenes === sScenes &&
      s.transition === sTransition &&
      same(s.durationS, sDuration) &&
      same(s.autoFrom, sAutoFrom) &&
      same(s.autoSince, sAutoSince) &&
      same(lever, sLever) &&
      s.toBlack === sToBlack &&
      same(s.blackFrom, sBlackFrom) &&
      same(s.blackSince, sBlackSince) &&
      same(headAt, sHeadAt) &&
      headTo === sHeadTo &&
      headCut === sHeadCut &&
      same(offset, sOffset)
    )
      return false;
    sProgram = s.program;
    sPreview = s.preview;
    sScenes = s.scenes;
    sTransition = s.transition;
    sDuration = s.durationS;
    sAutoFrom = s.autoFrom;
    sAutoSince = s.autoSince;
    sLever = lever;
    sToBlack = s.toBlack;
    sBlackFrom = s.blackFrom;
    sBlackSince = s.blackSince;
    sHeadAt = headAt;
    sHeadTo = headTo;
    sHeadCut = headCut;
    sOffset = offset;
    return true;
  };

  const unwake = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  /** Réveille le suivi dans `s` secondes : la tête armée entre dans l'horizon, ou un mouvement finit. */
  const wake = (s: number): void => {
    unwake();
    timer = setTimeout(() => {
      timer = undefined;
      gen++;
      apply(mixer.state);
    }, s * 1000);
  };

  /** Le mouvement de l'état à `nowR` (régie), et la tête armée dans l'horizon. */
  const plan = (s: ISwitcherState, nowR: number): void => {
    const dur = s.durationS;
    start = Infinity;
    end = -Infinity;
    view = s;
    cutAt = Number.NaN;
    cutTo = null;
    unwake();
    if (!Number.isNaN(s.autoSince)) {
      start = s.autoSince;
      end = s.autoSince + (1 - s.autoFrom) * dur;
    }
    const blackEnd = s.blackSince + dur;
    if (blackEnd > nowR && (s.toBlack ? s.blackFrom < 1 : s.blackFrom > 0)) {
      start = Math.min(start, s.blackSince);
      end = Math.max(end, blackEnd);
    }
    // À l'ouverture, un état peut porter encore des instants de l'horloge du
    // système : un mouvement qui partirait plus d'une seconde après
    // maintenant passe par messages (l'état du `rebase` corrige).
    if (start > nowR + 1 && start !== Infinity) {
      start = Infinity;
      end = -Infinity;
    }
    const head = s.armed.at(0);
    if (head === undefined || head.to === s.program) return;
    if (head.atS > nowR + AFV_HORIZON_S) {
      wake(head.atS - AFV_HORIZON_S - nowR);
      return;
    }
    // Trop tard pour le poser : l'état de son départ le fera.
    if (head.atS < nowR + lead) return;
    if (head.gesture === "auto") {
      if (!Number.isNaN(s.autoSince) || s.position !== 0) return;
      const p = predicted;
      p.program = s.program;
      p.preview = head.to;
      p.scenes = s.scenes;
      p.position = 0;
      p.shares = s.shares;
      p.black = s.black;
      p.durationS = dur;
      p.autoFrom = 0;
      p.autoSince = head.atS;
      p.toBlack = s.toBlack;
      p.blackFrom = s.blackFrom;
      p.blackSince = s.blackSince;
      view = p;
      start = Math.min(start, head.atS);
      end = Math.max(end, head.atS + dur);
    } else if (end > nowR) {
      // Une coupe pendant un mouvement : reprise à sa fin.
      wake(end - nowR);
    } else {
      cutAt = head.atS;
      cutTo = head.to;
    }
  };

  const hold = (r: IRecord, target: IFollowTarget, g: number): void => {
    if (r.g === g) return;
    r.g = g;
    target.afv(g);
  };

  /** régie − contexte : celui de la régie ; en roue libre, celui pris à l'instant, gardé jusqu'au recalage. */
  const offsetOf = (c: IFollowClock): number => {
    if (!Number.isNaN(c.offsetS)) return c.offsetS;
    if (Number.isNaN(freeOffset))
      freeOffset = mixer.now() - c.context.currentTime;
    return freeOffset;
  };

  /** Mène la tranche `id` selon le plan (programmé) ou l'état (messages) ; vrai : par messages. */
  const lead1 = (id: string, r: IRecord, s: ISwitcherState): boolean => {
    const c = clk;
    const target = channel(id);
    // Pas (encore) de tranche : rien n'est noté, elle recevra son gain plus tard.
    if (target === null) return false;
    if (c === null || target.afvCurve === undefined) {
      r.gen = -1;
      hold(r, target, afvGainAt(s, id, mixer.now()));
      return true;
    }
    const offset = offsetOf(c);
    if (r.gen === gen) return false;
    r.gen = gen;
    const nowR = c.context.currentTime + offset;
    if (!Number.isNaN(cutAt)) {
      const g = (sounds(s, cutTo, id) ? 1 : 0) * (1 - blackAt(s, cutAt));
      hold(r, target, afvGainAt(s, id, nowR));
      if (g !== r.g) {
        r.g = Number.NaN;
        target.afv(g, cutAt - offset);
      }
      return false;
    }
    const w0 = Math.max(start, nowR + lead);
    if (end <= w0) {
      hold(r, target, afvGainAt(s, id, nowR));
      return false;
    }
    const span = end - w0;
    const step = span / (AFV_POINTS - 1);
    const v0 = afvGainAt(view, id, w0);
    let flat = true;
    for (let i = 0; i < AFV_POINTS; i++) {
      const v = i === 0 ? v0 : afvGainAt(view, id, w0 + i * step);
      work[i] = v;
      if (v !== v0) flat = false;
    }
    if (flat) {
      hold(r, target, v0);
      return false;
    }
    r.g = Number.NaN;
    target.afvCurve(work, w0 - offset, span);
    return false;
  };

  const record = (id: string): IRecord => {
    let r = records.get(id);
    if (r === undefined) records.set(id, (r = { gen: -1, g: Number.NaN }));
    return r;
  };

  /** Un AUTO, ou le noir pas encore à son bout, à l'instant `t`. */
  const moving = (s: ISwitcherState, t: number): boolean =>
    !Number.isNaN(s.autoSince) || blackAt(s, t) !== (s.toBlack ? 1 : 0);

  const unticker = (): void => {
    if (ticker !== undefined) clearInterval(ticker);
    ticker = undefined;
  };
  /** Chaque tranche qui suit, menée ; par messages pendant un mouvement : le minuteur. */
  const pass = (s: ISwitcherState): void => {
    let messages = false;
    for (const [id, on] of follows)
      if (on) messages = lead1(id, record(id), s) || messages;
    if (!messages || !moving(s, mixer.now())) unticker();
    else
      ticker ??= setInterval(() => {
        pass(mixer.state);
      }, AFV_MESSAGE_MS);
  };

  const apply = (s: ISwitcherState): void => {
    if (stopped) return;
    const c = clk;
    const offset = c === null ? Number.NaN : offsetOf(c);
    if (changed(s, offset)) gen++;
    if (c !== null && r0 !== gen) {
      r0 = gen;
      plan(s, c.context.currentTime + offset);
    }
    pass(s);
  };
  /** La génération dont le plan est fait. */
  let r0 = -1;

  /** Rend son son à une tranche qui suivait. */
  const release = (id: string): void => {
    const r = records.get(id);
    records.delete(id);
    if (r !== undefined && r.g !== 1) channel(id)?.afv(1);
  };

  for (const [id, on] of initial) follows.set(id, on);
  const off = mixer.on("state", apply);
  apply(mixer.state);
  return {
    set(id, on) {
      if (stopped) return;
      const was = follows.get(id) === true;
      follows.set(id, on);
      if (on) {
        // Toujours reposé, même s'il suivait déjà : une tranche créée après
        // (une webcam d'abord sans son, une piste de plus) reçoit son gain.
        const r = record(id);
        r.gen = -1;
        r.g = Number.NaN;
        pass(mixer.state);
      } else if (was) release(id);
    },
    follows: (id) => follows.get(id) === true,
    forget(id) {
      if (follows.get(id) === true) release(id);
      follows.delete(id);
    },
    clock(next) {
      clk = next;
      lead = next === null ? 0 : leadOf(next.context);
      freeOffset = Number.NaN;
      apply(mixer.state);
    },
    resync() {
      freeOffset = Number.NaN;
      apply(mixer.state);
    },
    stop() {
      if (stopped) return;
      stopped = true;
      off();
      unwake();
      unticker();
      // Retirer l'entrée en cours de parcours est permis (itérateur de Map).
      for (const id of records.keys()) release(id);
    },
  };
}
