/**
 * Le temps de la régie (ADR D18, étape 2b) : UNE heure pour toute la régie,
 * battue par la carte son, qui ne recule jamais.
 *
 * `régie = contexte + décalage` : la trame que le graphe calcule
 * (`regieClockOf`, `engine/clock.ts`) plus un décalage. Une DROITE la porte
 * — `régie(p) = r0 + (p − p0) / 1000 × pente`, `p` en ms de `performance` —
 * et c'est elle que lisent la page et le Worker du mélangeur (trois nombres,
 * `onLine`). À chaque relevé neuf de l'horloge (au moins un par seconde), la
 * droite est confrontée au son :
 *
 * - **glisser** : l'écart est du bruit de relevé ou de la dérive des quartz
 *   (sous `max(3 ms, 4 σ)`, σ le bruit mesuré) ; la droite en prend une part
 *   ({@link GLIDE}), la pente est la régression des relevés de la dernière
 *   minute (la dérive, en ppm) ;
 * - **sauter** : un écart plus grand, confirmé par le relevé suivant (pris
 *   100 ms plus tard), est un CALAGE — du temps audio perdu (ou gagné) pour de
 *   bon : la droite saute, et le temps de régie lu est TENU jusqu'à ce qu'elle
 *   le rattrape (il ne recule jamais : une image répétée, comme un frame
 *   sync). Compté ; journalisé et RECALAGE au-delà d'une image ;
 * - **ROUE LIBRE** : contexte suspendu, ou rien de sorti encore — la droite
 *   continue sur sa pente ; au retour du son, le DÉCALAGE absorbe le saut du
 *   temps du contexte (journalisé) : le temps de régie continue là où le
 *   maintien l'a mené.
 *
 * Coût : un minuteur de {@link POLL_MS} qui lit l'horloge partagée (des
 * nombres, aucune allocation tant que rien ne change) ; la régression, le
 * bruit et la droite, une fois par relevé neuf (≈ 1 par seconde), dans des
 * tableaux alloués une fois.
 */
import { regieClockOf } from "../engine/clock";

/** CALÉE, RECALAGE, ROUE LIBRE (le vocabulaire des horloges asservies). */
export type RegieState = "locked" | "relocking" | "freewheel";

/**
 * L'origine du temps de régie : 0 à la création (le départ du son), l'heure
 * du jour à la création (la cadence reste celle de la carte son), ou une
 * valeur donnée (s).
 */
export type RegieOrigin = "start" | "time-of-day" | number;

export interface IRegieOptions {
  /** Cadence des images (i/s) : un calage de plus d'une image est journalisé ; 25 par défaut. */
  readonly fps?: number;
  readonly origin?: RegieOrigin;
  /** Bat `fn` toutes les `ms`, rend l'arrêt (injection : tests). */
  readonly every?: (fn: () => void, ms: number) => () => void;
}

/**
 * Une ligne du journal, datée en temps de régie : `locked` (première prise
 * de l'horloge), `freewheel` (le son s'arrête), `relocked` (`ms` : le saut
 * du temps du contexte absorbé par le décalage), `slip` (un calage de plus
 * d'une image, `ms` signé : négatif, le son a perdu du temps), `output` (la
 * sortie change, `ms` : sa nouvelle latence).
 */
export interface IRegieEvent {
  readonly at: number;
  readonly kind: "locked" | "freewheel" | "relocked" | "slip" | "output";
  readonly ms: number;
}

/** L'état à montrer (lu au plus une fois par seconde). */
export interface IRegieInfo {
  readonly state: RegieState;
  /** Le temps de régie (s). */
  readonly at: number;
  readonly fps: number;
  readonly sampleRate: number;
  /** Dérive carte son / système (ppm) ; `null` avant 10 s de relevés. */
  readonly ppm: number | null;
  /** `baseLatency` + `outputLatency` (ms) : la trame entendue suit la calculée de tant. */
  readonly latencyMs: number;
  /** Le bruit d'un relevé (σ, ms). */
  readonly noiseMs: number;
  /** Les calages : dans la dernière minute, depuis le départ, et leur total (ms). */
  readonly slips: {
    readonly perMin: number;
    readonly count: number;
    readonly totalMs: number;
  };
}

export interface IRegie {
  /** Le temps de régie à l'instant `perfMs` (s) ; lu dans l'ordre du temps, il ne recule jamais. */
  now(perfMs?: number): number;
  readonly state: RegieState;
  info(): IRegieInfo;
  /** Le journal, du plus ancien au plus récent ({@link JOURNAL_SIZE} lignes au plus). */
  journal(): IRegieEvent[];
  /** La droite (`régie(p) = regieS + (p − perfMs) / 1000 × rate`), à chaque changement. */
  onLine(
    fn: (perfMs: number, regieS: number, rate: number) => void,
  ): () => void;
  onState(fn: (state: RegieState) => void): () => void;
  close(): void;
}

/** La lecture de l'horloge (ms) : assez fine pour voir un calage en 100 à 200 ms. */
export const POLL_MS = 100;
/** Un relevé neuf au moins par période (ms). */
export const FRESH_MS = 1000;
/** Un dernier relevé plus vieux que tant (ms) : plus rien ne sort, roue libre. */
export const STALE_MS = 2500;
/** RECALAGE tenu au moins tant (ms) : anti-rebond. */
export const HOLD_MS = 3000;
/** Le plus petit saut (s) : sous lui, c'est du bruit qu'on glisse. */
export const MIN_SLIP_S = 0.003;
/** La part de l'écart que la droite prend à chaque relevé (le passe-bas). */
export const GLIDE = 0.25;
export const JOURNAL_SIZE = 256;
/** Relevés gardés pour la pente : une minute à un par seconde. */
const FIT = 64;
const NOISE = 32;
/** Une pente hors de ±1000 ppm n'est pas une dérive de quartz : ignorée. */
const MAX_DRIFT = 1e-3;

const secondsOfDay = (): number => {
  const d = new Date();
  return (
    d.getHours() * 3600 +
    d.getMinutes() * 60 +
    d.getSeconds() +
    d.getMilliseconds() / 1000
  );
};

export function createRegie(
  ctx: AudioContext,
  options: IRegieOptions = {},
): IRegie {
  const fps = options.fps ?? 25;
  const origin = options.origin ?? "start";
  const clock = regieClockOf(ctx);
  const created = performance.now();

  // La droite : régie(p) = r0 + (p − p0) / 1000 × rate.
  let p0 = created;
  let r0 =
    origin === "start" ? 0 : origin === "time-of-day" ? secondsOfDay() : origin;
  let rate = 1;
  /** régie = trame calculée + off. */
  let off = 0;
  let state: RegieState = "freewheel";
  let first = true;
  let holdUntil = 0;
  /** Le dernier relevé traité (ms de `performance`). */
  let lastAt = Number.NaN;
  let freshDue = 0;
  /** L'écart du relevé précédent hors seuil, en attente de confirmation (s). */
  let pending = Number.NaN;
  // La lecture monotone.
  let lastPerf = -Infinity;
  let lastValue = -Infinity;

  // Les relevés de la dernière minute (ms, s de régie) pour la pente.
  const fx = new Float64Array(FIT);
  const fy = new Float64Array(FIT);
  let fn = 0;
  let fi = 0;
  // Le bruit : |écart| des relevés glissés.
  const noise = new Float64Array(NOISE);
  const scratch = new Float64Array(NOISE);
  let nn = 0;
  let ni = 0;
  let sigma = 0;
  // Les calages : les instants des derniers (ms), le compte, le total.
  const slipAt = new Float64Array(64);
  let si = 0;
  let slips = 0;
  let slipMs = 0;

  const log: IRegieEvent[] = [];
  const lines = new Set<
    (perfMs: number, regieS: number, rate: number) => void
  >();
  const states = new Set<(state: RegieState) => void>();

  const lineAt = (p: number): number => r0 + ((p - p0) / 1000) * rate;
  const journal = (kind: IRegieEvent["kind"], ms: number): void => {
    if (log.length === JOURNAL_SIZE) log.shift();
    log.push({ at: lineAt(performance.now()), kind, ms });
  };
  const setState = (s: RegieState): void => {
    if (s === state) return;
    state = s;
    for (const f of states) f(s);
  };
  const fireLine = (): void => {
    for (const f of lines) f(p0, r0, rate);
  };

  const fitReset = (): void => {
    fn = fi = 0;
  };
  const fitPush = (p: number, y: number): void => {
    fx[fi] = p;
    fy[fi] = y;
    fi = (fi + 1) % FIT;
    if (fn < FIT) fn++;
  };
  /** La pente des relevés (moindres carrés, centrés) ; `rate` si trop courte. */
  const fit = (): number => {
    if (fn < 3) return rate;
    let mx = 0;
    let my = 0;
    let lo = Infinity;
    let hi = -Infinity;
    for (let i = 0; i < fn; i++) {
      const x = fx[i] ?? 0;
      mx += x;
      my += fy[i] ?? 0;
      if (x < lo) lo = x;
      if (x > hi) hi = x;
    }
    if (hi - lo < 10_000) return rate;
    mx /= fn;
    my /= fn;
    let sxy = 0;
    let sxx = 0;
    for (let i = 0; i < fn; i++) {
      const dx = ((fx[i] ?? 0) - mx) / 1000;
      sxy += dx * ((fy[i] ?? 0) - my);
      sxx += dx * dx;
    }
    const r = sxy / sxx;
    return Math.abs(r - 1) <= MAX_DRIFT ? r : rate;
  };
  const noisePush = (e: number): void => {
    noise[ni] = e;
    ni = (ni + 1) % NOISE;
    if (nn < NOISE) nn++;
    if (nn < 8) return;
    scratch.set(noise);
    // oxlint-disable-next-line unicorn/no-array-sort -- tri en place d'un tableau à nous, sans allocation
    const sorted = scratch.subarray(0, nn).sort();
    sigma = 1.4826 * (sorted[nn >> 1] ?? 0);
  };

  /** Un relevé neuf : l'instant `p` (ms) et la trame calculée `g` (s). */
  const take = (p: number, g: number): void => {
    const pred = lineAt(p);
    if (state === "freewheel") {
      // Le son revient : le décalage absorbe le saut du contexte.
      const was = off;
      off = pred - g;
      journal(first ? "locked" : "relocked", first ? 0 : (off - was) * 1000);
      first = false;
      r0 = pred;
      p0 = p;
      pending = Number.NaN;
      fitReset();
      fitPush(p, pred);
      holdUntil = p + HOLD_MS;
      setState("relocking");
      fireLine();
      return;
    }
    const y = g + off;
    const err = y - pred;
    const thr = Math.max(MIN_SLIP_S, 4 * sigma);
    if (Math.abs(err) <= thr) {
      pending = Number.NaN;
      noisePush(Math.abs(err));
      r0 = pred + err * GLIDE;
      p0 = p;
      fitPush(p, y);
      rate = fit();
      fireLine();
      return;
    }
    if (Number.isNaN(pending) || Math.abs(err - pending) > thr) {
      // Un écart seul : à confirmer par le relevé suivant, pris aussitôt.
      pending = err;
      freshDue = 0;
      return;
    }
    // Confirmé : un calage. La droite saute ; les relevés gardés la suivent.
    pending = Number.NaN;
    slips++;
    slipMs += Math.abs(err) * 1000;
    slipAt[si] = p;
    si = (si + 1) % slipAt.length;
    for (let i = 0; i < fn; i++) fy[i] = (fy[i] ?? 0) + err;
    r0 = y;
    p0 = p;
    if (Math.abs(err) > 1 / fps) {
      journal("slip", err * 1000);
      holdUntil = p + HOLD_MS;
      setState("relocking");
    }
    fireLine();
  };

  const poll = (): void => {
    const p = performance.now();
    let at = Number.NaN;
    if (ctx.state === "running") {
      if (p >= freshDue) {
        clock.invalidate();
        freshDue = p + FRESH_MS;
      }
      clock.graphAt(p);
      at = clock.at;
    }
    // Suspendu, rien de sorti encore, ou plus rien ne sort : roue libre.
    if (!(at > 0) || p - at > STALE_MS) {
      if (state !== "freewheel") {
        journal("freewheel", 0);
        setState("freewheel");
      }
      return;
    }
    if (at !== lastAt) {
      lastAt = at;
      take(at, clock.graphAt(at));
    }
    if (state === "relocking" && p >= holdUntil) setState("locked");
  };

  const onSink = (): void => {
    journal(
      "output",
      ((ctx.baseLatency || 0) + (ctx.outputLatency || 0)) * 1000,
    );
  };
  ctx.addEventListener("sinkchange", onSink);
  const stop = (
    options.every ??
    ((f, ms) => {
      const id = setInterval(f, ms);
      return () => {
        clearInterval(id);
      };
    })
  )(poll, POLL_MS);

  return {
    now(perfMs = performance.now()) {
      const v = lineAt(perfMs);
      if (perfMs < lastPerf) return v;
      lastPerf = perfMs;
      if (v > lastValue) lastValue = v;
      return lastValue;
    },
    get state() {
      return state;
    },
    info() {
      const p = performance.now();
      let perMin = 0;
      for (const t of slipAt) if (t > 0 && p - t <= 60_000) perMin++;
      return {
        state,
        at: this.now(p),
        fps,
        sampleRate: ctx.sampleRate,
        ppm: fn >= 10 && rate !== 1 ? (rate - 1) * 1e6 : null,
        latencyMs: ((ctx.baseLatency || 0) + (ctx.outputLatency || 0)) * 1000,
        noiseMs: sigma * 1000,
        slips: { perMin, count: slips, totalMs: slipMs },
      };
    },
    journal: () => log.slice(),
    onLine(f) {
      lines.add(f);
      return () => lines.delete(f);
    },
    onState(f) {
      states.add(f);
      return () => states.delete(f);
    },
    close() {
      stop();
      ctx.removeEventListener("sinkchange", onSink);
      lines.clear();
      states.clear();
    },
  };
}

const two = (n: number): string => (n < 10 ? "0" : "") + String(n);

/**
 * Le timecode d'un temps de régie, `hh:mm:ss:ii` (SMPTE 12M, sans « drop
 * frame » : cadences entières seulement), sur 24 h. Formé une fois par
 * seconde pour l'écran, jamais par image.
 */
export function timecodeOf(s: number, fps = 25): string {
  const frames = Math.floor(s * fps + 1e-6);
  const t = Math.floor(frames / fps);
  return `${two(Math.floor(t / 3600) % 24)}:${two(Math.floor(t / 60) % 60)}:${two(t % 60)}:${two(frames % fps)}`;
}
