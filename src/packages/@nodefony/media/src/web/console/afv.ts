/**
 * Le gain du son qui suit l'image (AFV, ADR D18, F7) : un `GainNode` à lui,
 * entre le fader et le mute — le mute garde le sien. À la main (levier,
 * coupe), il est mené en rampe ; pour un AUTO ou un fondu au noir, la lib
 * pose d'avance UNE courbe (`setValueCurveAtTime`) : le son bascule à
 * l'échantillon, au même instant que l'image.
 *
 * Une seule recette pour toute pose, portable (Firefox rend la valeur par
 * défaut d'un paramètre dont la timeline est vidée, Chrome la tient) :
 * `cancelScheduledValues(0)` (la timeline reste bornée, plus aucun événement
 * passé devant une courbe future), `setValueAtTime(v, maintenant)` où `v` est
 * la valeur CALCULÉE (jamais `param.value`), puis la courbe ou la rampe. Ni
 * `cancelAndHoldAtTime` (absent de Firefox, défaut Chromium déjà signalé) ni
 * `rampTo`. La valeur de l'instant se calcule sans lire le paramètre : tenue,
 * rampe (`cible + (départ − cible)·exp(−t/τ)`) ou courbe (interpolation
 * linéaire de sa copie, comme le moteur).
 *
 * Revenu au repos à 1 (l'identité), le gain est DÉBRANCHÉ (`detach`) : une
 * tranche à l'antenne ou qui ne suit pas ne paie pas son nœud (≈ 4 µs par
 * bloc au Pi 3). Le nœud et la copie de la courbe sont alloués une fois, au
 * premier usage — aucun objet par geste.
 *
 * Limite (sans `cancelAndHoldAtTime`) : une courbe interrompue en route
 * (une coupe pendant un AUTO) laisse une marche d'au plus pente × LEAD / 2,
 * le rendu étant en avance de `currentTime` d'au plus LEAD (≈ 0,8 % pour un
 * AUTO d'une seconde).
 */
import { AFV_POINTS, RAMP_TAU_S, afvLead } from "../../model/units";

export { AFV_POINTS } from "../../model/units";
/** Une rampe est tenue pour arrivée après tant de τ : sa cible est alors posée (−87 dB). */
const SETTLE = 10;

/** Ce que la tranche donne au gain AFV. */
export interface IAfvHost {
  /** Le branche (au premier usage, et à chaque sortie du repos) ; rend son paramètre. */
  attach(): AudioParam;
  /** Le débranche, revenu au repos à 1. Absent : il reste branché. */
  detach?(): void;
}

/**
 * Le gain d'une tranche qui suit l'image : ouvert et fermé avec elle, au même
 * instant.
 */
export interface IAfv {
  /**
   * À la main : en rampe vers `gain` (0 … 1) ; `at` (temps du contexte) : à
   * cet instant, posé d'avance (une coupe armée). Une courbe posée est
   * annulée. Rien si la trajectoire finit déjà sur ce gain.
   */
  set(gain: number, at?: number): void;
  /**
   * Programmé : {@link AFV_POINTS} valeurs (copiées), de `at` à `at +
   * durationS` (temps du contexte). La première est remplacée par la valeur
   * qu'aura le gain à `at` (le son repart d'où il est). Un `at` déjà passé
   * est repoussé à l'instant sûr le plus proche.
   */
  curve(values: Float32Array, at: number, durationS: number): void;
  /** La valeur du gain à l'instant `t` du contexte, calculée. */
  valueAt(t: number): number;
  /** Annule le débranchement en attente. */
  dispose(): void;
}

/** Le gain AFV sur le paramètre que donne `host`. */
export function createAfv(ctx: BaseAudioContext, host: IAfvHost): IAfv {
  const lead = afvLead(
    ctx.sampleRate,
    "baseLatency" in ctx ? Number(ctx.baseLatency) : 0,
  );
  const half = lead / 2;
  const tau = RAMP_TAU_S;
  const realtime =
    typeof AudioContext !== "undefined" && ctx instanceof AudioContext;
  const copy = new Float32Array(AFV_POINTS);
  const last = AFV_POINTS - 1;
  let param: AudioParam | null = null;
  // La trajectoire posée : l'ancre (aT, aV), une rampe d'avant (vers preG,
  // NaN : aucune), puis à t0 l'événement principal — 0 aucun, 1 rampe vers g
  // (partie de s0), 2 courbe de durée d.
  let aT = 0;
  let aV = 1;
  let preG = Number.NaN;
  let kind = 0;
  let t0 = 0;
  let s0 = 1;
  let g = 1;
  let d = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const pre = (t: number): number =>
    Number.isNaN(preG) || t <= aT
      ? aV
      : preG + (aV - preG) * Math.exp(-(t - aT) / tau);
  const valueAt = (t: number): number => {
    if (kind === 0 || t < t0) return pre(t);
    if (kind === 1)
      return t >= t0 + SETTLE * tau
        ? g
        : g + (s0 - g) * Math.exp(-(t - t0) / tau);
    if (t >= t0 + d) return copy[last] ?? 1;
    const x = ((t - t0) / d) * last;
    const i = Math.floor(x);
    const a = copy[i] ?? 1;
    return a + ((copy[i + 1] ?? a) - a) * (x - i);
  };
  const final = (): number =>
    kind === 1
      ? g
      : kind === 2
        ? (copy[last] ?? 1)
        : Number.isNaN(preG)
          ? aV
          : preG;
  const endAt = (): number =>
    kind === 1
      ? t0 + SETTLE * tau
      : kind === 2
        ? t0 + d
        : Number.isNaN(preG)
          ? aT
          : aT + SETTLE * tau;

  const unplan = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
  };
  /** Revenu à 1 pour de bon : débranché (l'identité), la trajectoire oubliée. */
  const rest = (): void => {
    timer = undefined;
    if (param === null || final() !== 1) return;
    if (endAt() > ctx.currentTime - lead) {
      plan();
      return;
    }
    host.detach?.();
    param = null;
    aV = 1;
    preG = Number.NaN;
    kind = 0;
  };
  const plan = (): void => {
    unplan();
    if (!realtime || host.detach === undefined || final() !== 1) return;
    const ms = (endAt() - ctx.currentTime + 2 * lead) * 1000;
    timer = setTimeout(rest, Math.max(0, ms));
  };

  /**
   * Le début de toute pose : la timeline vidée, l'ancre à la valeur calculée
   * de l'endroit où en est le rendu. `until` : l'instant de l'événement à
   * venir — une rampe encore en route y est reposée (une courbe en route est
   * tenue : le suivi en pose l'union). Rend l'instant présent.
   */
  const begin = (until: number): number => {
    unplan();
    const p = (param ??= host.attach());
    const now = ctx.currentTime;
    const v = valueAt(now + half);
    const moving = endAt() > now && kind !== 2;
    const fin = final();
    p.cancelScheduledValues(0);
    p.setValueAtTime(v, now);
    aT = now;
    aV = v;
    preG = Number.NaN;
    kind = 0;
    if (until > now && moving && fin !== v) {
      p.setTargetAtTime(fin, now, tau);
      preG = fin;
    }
    return now;
  };

  return {
    set(gain, at) {
      const target = gain < 0 ? 0 : gain > 1 ? 1 : gain;
      const now = ctx.currentTime;
      // Déjà sa destination : une rampe qui y va, ou une courbe finie. Une
      // courbe EN ROUTE vers la même valeur est interrompue (une coupe).
      if (
        at === undefined &&
        target === final() &&
        (kind !== 2 || endAt() <= now)
      )
        return;
      if (param === null && target === 1 && at === undefined) return;
      const t = at === undefined ? now : Math.max(at, now + lead);
      begin(t);
      const p = param;
      if (p === null) return;
      s0 = pre(t);
      p.setTargetAtTime(target, t, tau);
      p.setValueAtTime(target, t + SETTLE * tau);
      kind = 1;
      t0 = t;
      g = target;
      plan();
    },
    curve(values, at, durationS) {
      if (values.length !== AFV_POINTS) throw new RangeError("AFV_POINTS");
      if (!(durationS > 0)) {
        this.set(values[last] ?? 1, at);
        return;
      }
      const t = Math.max(at, ctx.currentTime + lead);
      begin(t);
      const p = param;
      if (p === null) return;
      copy.set(values);
      copy[0] = pre(t);
      p.setValueCurveAtTime(copy, t, durationS);
      kind = 2;
      t0 = t;
      d = durationS;
      plan();
    },
    valueAt,
    dispose: unplan,
  };
}

/**
 * Le gain AFV inséré entre `prev` et `next` (fader et mute) au premier
 * usage, débranché au repos : les deux branchements dans le même tour, donc
 * entre deux blocs, à gain 1 (l'identité) — pas un échantillon ne change.
 * `make` crée le nœud (une fois), aux canaux de la tranche.
 */
export function afvBetween(
  ctx: BaseAudioContext,
  prev: AudioNode,
  next: AudioNode,
  make: () => GainNode,
): IAfv {
  let node: GainNode | null = null;
  return createAfv(ctx, {
    attach() {
      const n = (node ??= make());
      prev.connect(n).connect(next);
      prev.disconnect(next);
      return n.gain;
    },
    detach() {
      if (node === null) return;
      prev.connect(next);
      prev.disconnect(node);
      node.disconnect(next);
    },
  });
}
