/**
 * Sélecteur de programme — nodefony-core#1099. Plusieurs programmes entrent,
 * UN sort ; la bascule de l'un à l'autre est un fondu croisé court, sans trou.
 *
 * Le fondu est à PUISSANCE CONSTANTE : pendant la bascule, chaque gain suit
 * `a(u) = √(a₀² + (a₁² − a₀²)·s(u))`, avec `s(u) = sin²(πu/2)` et `u` allant
 * de 0 à 1. La puissance de la sortie, Σ aᵢ²·Pᵢ pour des programmes non
 * corrélés, va donc de celle du programme quitté à celle du programme choisi
 * sans jamais passer sous la plus faible des deux. Un fondu linéaire
 * (a = 1 − u) creuserait de 3 dB au milieu. De 0 à 1, la loi donne
 * `sin(πu/2)`, et de 1 à 0 `cos(πu/2)` : le fondu à puissance constante
 * classique, avec une pente finie au départ (`√u` partirait en coin). Rebasculer pendant un fondu repart des gains
 * EN COURS, calculés ici : pas de saut.
 *
 * Sauf quand les programmes PARTAGENT leur matière : la VF et la VO d'une
 * chaîne ont le même fond (musique, effets), et une chaîne qui ne diffuse
 * pas vraiment en VO livre souvent deux pistes identiques. Pour ce qui est
 * commun, les amplitudes s'ajoutent : à puissance constante, sin + cos vaut
 * √2 au milieu, le fond monte de 3 dB. Entre programmes d'un même GROUPE
 * (`add(id, node, group)`), le fondu est donc à AMPLITUDE constante :
 * `a(u) = a₀ + (a₁ − a₀)·s(u)`, la somme des gains reste 1 et deux pistes
 * identiques basculent sans que rien ne bouge. `law` force l'une ou l'autre.
 * Rebasculer en cours de fondu garde l'invariant de la loi : Σa² = 1 (puissance),
 * Σa = 1 (amplitude).
 *
 * Au repos, le programme choisi est à 0 dB exactement et les autres à zéro :
 * la sortie est identique, échantillon pour échantillon, au programme choisi.
 * Choisir n'est donc pas un traitement — c'est le `fader`/`mute` que la
 * politique permet même à `broadcast`, avec un fondu comme celui du mute.
 *
 * Limite : une source qui ne décode qu'UNE piste à la fois (un lecteur HLS,
 * un `<video>` et ses `audioTracks`) n'a qu'un nœud ; changer de langue y
 * RELANCE le lecteur (`IAudioTrackSelector`, `tracks.ts`). Ce sélecteur sert
 * aux sources qui livrent leurs programmes ensemble (boîtier de régie,
 * plusieurs flux, bus d'une console).
 */
import { MediaGraphError } from "./AudioGraph";

/** Loi d'un fondu : `power` entre programmes indépendants, `amplitude` entre programmes qui partagent leur matière. */
export type CrossfadeLaw = "power" | "amplitude";

/** Réglages du sélecteur. */
export interface IProgramSelectorOptions {
  /** Durée du fondu croisé (ms). Défaut 40. */
  readonly fadeMs?: number | undefined;
  /**
   * `auto` (défaut) : `amplitude` entre deux programmes du même groupe,
   * `power` sinon. Ou l'une des deux, imposée.
   */
  readonly law?: CrossfadeLaw | "auto" | undefined;
}

/** Plusieurs programmes entrent, un seul sort ; on bascule en fondu croisé. */
export interface IProgramSelector {
  /** La sortie : le programme choisi (la somme des gains en cours). */
  readonly output: AudioNode;
  /** Les programmes branchés, dans l'ordre d'ajout. */
  readonly programs: readonly string[];
  /** Le programme choisi, `null` tant qu'aucun ne l'est. */
  readonly selected: string | null;
  /** La loi du fondu en cours ou du dernier, `null` avant le premier. */
  readonly law: CrossfadeLaw | null;
  /**
   * Branche un programme. Le premier branché est choisi d'office, sans
   * fondu ; les suivants attendent, à zéro. `group` : la source qu'il
   * partage avec d'autres (une chaîne et ses langues).
   * @throws {MediaGraphError} `duplicate` si l'identifiant est déjà pris.
   */
  add(id: string, node: AudioNode, group?: string): void;
  /** Débranche un programme ; s'il était choisi, la sortie s'éteint en fondu. */
  remove(id: string): void;
  /**
   * Bascule sur un programme, en fondu croisé.
   * @throws {MediaGraphError} `unknown` si l'identifiant n'est pas branché.
   */
  select(id: string): void;
  /** Débranche tout. */
  dispose(): void;
}

interface IEntry {
  node: AudioNode;
  gain: GainNode;
  group: string | undefined;
  /** Gain au début et à la fin du fondu en cours. */
  from: number;
  to: number;
}

/** Gain à la fraction `u` d'un fondu de `from` vers `to`, selon la loi. */
const law = (
  kind: CrossfadeLaw,
  from: number,
  to: number,
  u: number,
): number => {
  const s = Math.sin((Math.PI / 2) * u) ** 2;
  if (kind === "amplitude") return from + (to - from) * s;
  return Math.sqrt(from * from + (to * to - from * from) * s);
};

/** Points de la courbe de fondu (interpolés linéairement entre eux). */
const CURVE_POINTS = 64;

const isRealtime = (ctx: BaseAudioContext): ctx is AudioContext =>
  "createMediaStreamSource" in ctx;

/**
 * Ouvre un sélecteur de programme. `output` est à brancher par l'appelant. Pour
 * voir aussi le niveau de chacun, `createMonitor`.
 */
export function createProgramSelector(
  ctx: BaseAudioContext,
  options: IProgramSelectorOptions = {},
): IProgramSelector {
  const fadeS = Math.max(0.005, (options.fadeMs ?? 40) / 1000);
  const output = ctx.createGain();
  const entries = new Map<string, IEntry>();
  let selected: string | null = null;
  /** Début du fondu en cours (ou du dernier), `null` avant le premier. */
  let fadeStart: number | null = null;
  let fadeLaw: CrossfadeLaw | null = null;
  const forced = options.law ?? "auto";

  /** La loi d'une bascule de `from` vers `to` (programmes, `null` : silence). */
  const lawOf = (from: string | null, to: string | null): CrossfadeLaw => {
    if (forced !== "auto") return forced;
    const g = from === null ? undefined : entries.get(from)?.group;
    const h = to === null ? undefined : entries.get(to)?.group;
    return g !== undefined && g === h ? "amplitude" : "power";
  };

  /** Gain d'une entrée à l'instant `t`, d'après la loi du fondu. */
  const valueAt = (e: IEntry, t: number): number => {
    if (fadeStart === null || fadeLaw === null) return e.to;
    const u = Math.min(1, Math.max(0, (t - fadeStart) / fadeS));
    return law(fadeLaw, e.from, e.to, u);
  };

  /** Lance un fondu de chaque entrée vers son gain cible (1 : choisi, 0 : non). */
  const crossfade = (kind: CrossfadeLaw): void => {
    const now = ctx.currentTime;
    const previous = fadeStart;
    for (const [id, e] of entries) {
      e.from = valueAt(e, now);
      e.to = id === selected ? 1 : 0;
    }
    fadeStart = now;
    fadeLaw = kind;
    for (const e of entries.values()) {
      const param = e.gain.gain;
      // Retirer la courbe en cours : elle a commencé à `previous`, un
      // `cancelScheduledValues(now)` la laisserait, et la nouvelle la
      // chevaucherait (NotSupportedError).
      param.cancelScheduledValues(previous ?? now);
      if (e.from === e.to) {
        param.setValueAtTime(e.to, now);
        continue;
      }
      const curve = new Float32Array(CURVE_POINTS);
      for (let k = 0; k < CURVE_POINTS; k++)
        curve[k] = law(kind, e.from, e.to, k / (CURVE_POINTS - 1));
      param.setValueCurveAtTime(curve, now, fadeS);
    }
  };

  const unplug = (e: IEntry): void => {
    try {
      e.node.disconnect(e.gain);
    } catch {
      // Déjà débranché (source retirée) : rien à défaire.
    }
    e.gain.disconnect();
  };

  return {
    output,
    get programs() {
      return [...entries.keys()];
    },
    get selected() {
      return selected;
    },
    get law() {
      return fadeLaw;
    },
    add(id, node, group) {
      if (entries.has(id))
        throw new MediaGraphError(
          "duplicate",
          `programme « ${id} » déjà branché`,
        );
      const gain = ctx.createGain();
      const first = selected === null;
      gain.gain.value = first ? 1 : 0;
      node.connect(gain);
      gain.connect(output);
      const level = first ? 1 : 0;
      entries.set(id, { node, gain, group, from: level, to: level });
      if (first) selected = id;
    },
    remove(id) {
      const e = entries.get(id);
      if (e === undefined) return;
      if (selected === id) {
        selected = null;
        crossfade(lawOf(id, null));
      }
      entries.delete(id);
      // En temps réel, débranché une fois le fondu fini ; hors temps réel,
      // l'horloge du mur ne dit rien du rendu : il reste, à zéro.
      if (isRealtime(ctx)) setTimeout(() => unplug(e), fadeS * 1000 + 50);
      else if (e.from === 0 && e.to === 0) unplug(e);
    },
    select(id) {
      if (!entries.has(id))
        throw new MediaGraphError("unknown", `programme « ${id} » inconnu`);
      if (id === selected) return;
      const kind = lawOf(selected, id);
      selected = id;
      crossfade(kind);
    },
    dispose() {
      for (const e of entries.values()) unplug(e);
      entries.clear();
      selected = null;
      output.disconnect();
    },
  };
}
