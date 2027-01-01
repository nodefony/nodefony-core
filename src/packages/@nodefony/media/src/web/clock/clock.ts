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
 *   (sous `max(3 ms, 4 σ)`, σ le bruit mesuré : l'écart des relevés à la
 *   tendance de la dernière minute — 0,06 ms au Mac, 1 à 3 ms au Pi 3 sous
 *   PipeWire, dont l'heure de sortie oscille de 4,3 ms sans perdre de son) ; la droite en prend une part
 *   ({@link GLIDE}), la pente est la régression des relevés de la dernière
 *   minute (la dérive, en ppm) ;
 * - **sauter** : un écart plus grand, confirmé par le relevé suivant (pris
 *   100 ms plus tard) : la droite saute aussitôt, et le temps de régie lu est
 *   TENU jusqu'à ce qu'elle le rattrape (il ne recule jamais : une image
 *   répétée, comme un frame sync) ; RECALAGE au-delà d'une image. Le saut est
 *   un CALAGE — du temps audio perdu (ou gagné) pour de bon — s'il tient
 *   {@link REVERT_MS} : alors compté, et journalisé au-delà d'une image. Un
 *   aller-retour est du bruit de la sortie (PipeWire au Pi), qui relève le
 *   seuil ;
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

/** Réglages de {@link createRegie} ; tous facultatifs. */
export interface IRegieOptions {
  /** Cadence des images (i/s) : un calage de plus d'une image est journalisé ; 25 par défaut. */
  readonly fps?: number | undefined;
  /** L'heure de départ ; `start` par défaut. */
  readonly origin?: RegieOrigin | undefined;
  /** Bat `fn` toutes les `ms`, rend l'arrêt (injection : tests). */
  readonly every?: ((fn: () => void, ms: number) => () => void) | undefined;
}

/**
 * Une ligne du journal, datée en temps de régie : `locked` (première prise
 * de l'horloge), `freewheel` (le son s'arrête), `relocked` (`ms` : le saut
 * du temps du contexte absorbé par le décalage), `slip` (un calage de plus
 * d'une image, `ms` signé : négatif, le son a perdu du temps ; une crise de
 * calages enchaînés cumule sur une ligne), `output` (la
 * sortie change, `ms` : sa nouvelle latence).
 */
export interface IRegieEvent {
  /** L'instant, en temps de régie (s). */
  readonly atS: number;
  /** Ce qui est arrivé. */
  readonly kind: "locked" | "freewheel" | "relocked" | "slip" | "output";
  /** En ms ; son sens dépend de `kind`. */
  readonly ms: number;
}

/** L'état à montrer (lu au plus une fois par seconde). */
export interface IRegieInfo {
  /** Calée, en recalage ou en roue libre. */
  readonly state: RegieState;
  /** Le temps de régie (s). */
  readonly atS: number;
  /** Cadence des images (i/s). */
  readonly fps: number;
  /** Du contexte, en Hz. */
  readonly sampleRate: number;
  /** Dérive carte son / système (ppm) ; `null` avant 10 s de relevés. */
  readonly ppm: number | null;
  /** `baseLatency` + `outputLatency` (ms) : la trame entendue suit la calculée de tant. */
  readonly latencyMs: number;
  /** Le bruit d'un relevé (σ, ms) : son écart à la tendance de la dernière minute. */
  readonly noiseMs: number;
  /** Le plus petit saut compté pour un calage (ms) : `max(3 ms, 4 σ)`, une image au plus. */
  readonly thresholdMs: number;
  /** Les calages : dans la dernière minute, depuis le départ, et leur total (ms). */
  readonly slips: {
    readonly perMin: number;
    readonly count: number;
    readonly totalMs: number;
  };
}

/**
 * Le temps d'une régie, battu par la carte son : à donner au mélangeur
 * (`onLine` → `mixer.clock`) et au suivi du son (`followImage`).
 */
export interface IRegie {
  /** Le temps de régie à l'instant `perfMs` (s) ; lu dans l'ordre du temps, il ne recule jamais. */
  now(perfMs?: number): number;
  /** Calée, en recalage ou en roue libre. */
  readonly state: RegieState;
  /** Un relevé pour l'écran ; un objet neuf à chaque appel. */
  info(): IRegieInfo;
  /** Le journal, du plus ancien au plus récent ({@link JOURNAL_SIZE} lignes au plus). */
  journal(): IRegieEvent[];
  /**
   * La droite (`régie(p) = regieS + (p − perfMs) / 1000 × rate`) : tout de
   * suite, puis à chaque changement. `offset` : régie − contexte (s), celui
   * de {@link IRegie.offsetS} à cet instant (NaN en ROUE LIBRE) — ce qui fait
   * d'un instant du son un instant de régie, sans relevé d'horloge.
   */
  onLine(
    fn: (perfMs: number, regieS: number, rate: number, offset: number) => void,
  ): () => void;
  /** Prévenu quand l'état change ; rend de quoi se désabonner. */
  onState(fn: (state: RegieState) => void): () => void;
  /** Le contexte audio dont la carte son bat la régie. */
  readonly context: AudioContext;
  /**
   * régie − contexte (s) : un instant de régie moins lui est un temps du
   * contexte, celui des `AudioParam` (le son programmé, ADR D18 F7). Il ne
   * change qu'au retour de ROUE LIBRE ; NaN en ROUE LIBRE (le son ne joue pas).
   */
  readonly offsetS: number;
  /** Arrête le relevé de l'horloge ; le contexte reste ouvert. */
  close(): void;
}

/** La lecture de l'horloge (ms) : assez fine pour voir un calage en 100 à 200 ms. */
export const POLL_MS = 100;
/** Un relevé neuf au moins par période (ms). */
export const FRESH_MS = 1000;
/** Un dernier relevé plus vieux que tant (ms) : plus rien ne sort, roue libre. */
export const STALE_MS = 2500;
/** Après une prise de l'horloge, les sauts sont suivis sans être comptés tant (ms) : le bruit s'apprend. */
export const WARMUP_MS = 10_000;
/** Un saut qui tient tant (ms) sans revenir est un calage. */
export const REVERT_MS = 10_000;
/** Un aller-retour relève le seuil tant (ms). */
export const FLOOR_MS = 60_000;
/** RECALAGE tenu au moins tant (ms) : anti-rebond. */
export const HOLD_MS = 3000;
/** Le plus petit saut (s) : sous lui, c'est du bruit qu'on glisse. */
export const MIN_SLIP_S = 0.003;
/** La part de l'écart que la droite prend à chaque relevé (le passe-bas). */
export const GLIDE = 0.25;
/** Lignes gardées au journal ; les plus anciennes s'effacent. */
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

/**
 * Ouvre le temps d'une régie sur un contexte audio. Un contexte suspendu : roue
 * libre, jusqu'à ce que le son parte.
 */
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
  /** Avant cet instant (ms), un saut est suivi sans être compté : la sortie se met en route. */
  let warmUntil = 0;
  // Les sauts en attente : comptés s'ils tiennent, oubliés s'ils reviennent.
  const candP = new Float64Array(8);
  const candE = new Float64Array(8);
  let cn = 0;
  /** La hauteur du dernier aller-retour (s), et quand il a été vu (ms). */
  let floor = 0;
  let floorAt = -Infinity;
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

  const log: { at: number; kind: IRegieEvent["kind"]; ms: number }[] = [];
  /** Le dernier calage journalisé (ms de `performance`). */
  let slipLineAt = -Infinity;
  const lines = new Set<
    (perfMs: number, regieS: number, rate: number, offset: number) => void
  >();
  const states = new Set<(state: RegieState) => void>();

  const lineAt = (p: number): number => r0 + ((p - p0) / 1000) * rate;
  /** La lecture monotone : dans l'ordre du temps, jamais en arrière. */
  const read = (p: number): number => {
    const v = lineAt(p);
    if (p < lastPerf) return v;
    lastPerf = p;
    if (v > lastValue) lastValue = v;
    return lastValue;
  };
  const journal = (kind: IRegieEvent["kind"], ms: number): void => {
    if (log.length === JOURNAL_SIZE) log.shift();
    log.push({ at: read(performance.now()), kind, ms });
  };
  const setState = (s: RegieState): void => {
    if (s === state) return;
    state = s;
    for (const f of states) f(s);
  };
  const offsetNow = (): number => (state === "freewheel" ? Number.NaN : off);
  const fireLine = (): void => {
    const o = offsetNow();
    for (const f of lines) f(p0, r0, rate, o);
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
  /** La tendance des relevés : centre (`fitX` ms, `fitY` s), calculé à chaque appel. */
  let fitX = 0;
  let fitY = 0;
  /** La pente des relevés (moindres carrés, centrés) ; `rate` si trop courte. */
  const fit = (): number => {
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
    fitX = mx / fn;
    fitY = my / fn;
    if (fn < 3 || hi - lo < 10_000) return rate;
    let sxy = 0;
    let sxx = 0;
    for (let i = 0; i < fn; i++) {
      const dx = ((fx[i] ?? 0) - fitX) / 1000;
      sxy += dx * ((fy[i] ?? 0) - fitY);
      sxx += dx * dx;
    }
    const r = sxy / sxx;
    return Math.abs(r - 1) <= MAX_DRIFT ? r : rate;
  };
  /** Le plus petit écart tenu pour un saut (s) : le plancher, le bruit mesuré, ou l'aller-retour vu dans la minute. */
  const threshold = (): number =>
    // Jamais au-delà d'une image : un saut d'une image se voit toujours,
    // même quand le bruit mesuré s'emballe (le Pi saturé : σ de 3 s).
    Math.min(
      1 / fps,
      Math.max(
        MIN_SLIP_S,
        4 * sigma,
        performance.now() - floorAt < FLOOR_MS ? floor : 0,
      ),
    );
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
      // RECALAGE le temps d'apprendre le bruit de la sortie : la mise en
      // route d'une sortie (PipeWire au Pi : des écarts de 10 à 50 ms dans les
      // premières secondes) est suivie, pas comptée.
      warmUntil = holdUntil = p + WARMUP_MS;
      setState("relocking");
      fireLine();
      return;
    }
    const y = g + off;
    const err = y - pred;
    if (Math.abs(err) <= threshold()) {
      pending = Number.NaN;
      r0 = pred + err * GLIDE;
      p0 = p;
      fitPush(p, y);
      rate = fit();
      // Le bruit : l'écart à la TENDANCE de la dernière minute, pas à la
      // droite qui le poursuit — une sortie qui oscille (PipeWire au Pi :
      // deux niveaux à 4,3 ms, en dents de scie, aucun son perdu) le montre.
      noisePush(Math.abs(y - fitY - ((p - fitX) / 1000) * rate));
      fireLine();
      return;
    }
    if (
      Number.isNaN(pending) ||
      err * pending < 0 ||
      Math.abs(err) < Math.abs(pending) - threshold()
    ) {
      // Un écart seul : à confirmer par le relevé suivant, pris aussitôt —
      // du même sens, et au moins aussi grand (un son qui perd du temps en
      // continu, le Pi saturé, creuse l'écart d'un relevé à l'autre).
      pending = err;
      freshDue = 0;
      return;
    }
    // Confirmé : la droite saute ; les relevés gardés la suivent.
    pending = Number.NaN;
    for (let i = 0; i < fn; i++) fy[i] = (fy[i] ?? 0) + err;
    r0 = y;
    p0 = p;
    fireLine();
    if (p < warmUntil) return;
    if (Math.abs(err) > 1 / fps) {
      holdUntil = Math.max(holdUntil, p + HOLD_MS);
      setState("relocking");
    }
    // Un aller-retour (un saut, puis son contraire) est du bruit de la
    // sortie : ni l'un ni l'autre n'est compté, et le seuil monte à sa
    // hauteur pour une minute.
    for (let k = 0; k < cn; k++) {
      const e = candE[k] ?? 0;
      if (
        e * err < 0 &&
        Math.abs(e + err) <= Math.max(MIN_SLIP_S, Math.abs(err) / 2)
      ) {
        floor = Math.max(floor, 1.5 * Math.max(Math.abs(e), Math.abs(err)));
        floorAt = p;
        candP[k] = candP[cn - 1] ?? 0;
        candE[k] = candE[cn - 1] ?? 0;
        cn--;
        return;
      }
    }
    // Sinon, un calage probable : compté s'il tient {@link REVERT_MS}.
    if (cn === candP.length) settle(Infinity);
    candP[cn] = p;
    candE[cn] = err;
    cn++;
  };

  /** Les sauts qui ont tenu jusqu'à `p` (ms) sont des calages : comptés, journalisés au-delà d'une image. */
  const settle = (p: number): void => {
    for (let k = 0; k < cn;) {
      const at = candP[k] ?? 0;
      if (p - at < REVERT_MS) {
        k++;
        continue;
      }
      const e = candE[k] ?? 0;
      slips++;
      slipMs += Math.abs(e) * 1000;
      slipAt[si] = at;
      si = (si + 1) % slipAt.length;
      if (Math.abs(e) > 1 / fps) {
        // Une crise (des calages qui s'enchaînent) tient sur UNE ligne, qui
        // cumule : compter, pas inonder.
        const last = log.at(-1);
        if (last?.kind === "slip" && at - slipLineAt < HOLD_MS)
          last.ms += e * 1000;
        else journal("slip", e * 1000);
        slipLineAt = at;
      }
      candP[k] = candP[cn - 1] ?? 0;
      candE[k] = candE[cn - 1] ?? 0;
      cn--;
    }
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
    if (cn > 0) settle(p);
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
    now: (perfMs = performance.now()) => read(perfMs),
    get state() {
      return state;
    },
    context: ctx,
    get offsetS() {
      return offsetNow();
    },
    info() {
      const p = performance.now();
      let perMin = 0;
      for (const t of slipAt) if (t > 0 && p - t <= 60_000) perMin++;
      return {
        state,
        atS: read(p),
        fps,
        sampleRate: ctx.sampleRate,
        ppm: fn >= 10 && rate !== 1 ? (rate - 1) * 1e6 : null,
        latencyMs: ((ctx.baseLatency || 0) + (ctx.outputLatency || 0)) * 1000,
        noiseMs: sigma * 1000,
        thresholdMs: threshold() * 1000,
        slips: { perMin, count: slips, totalMs: slipMs },
      };
    },
    journal: () => log.map((e) => ({ atS: e.at, kind: e.kind, ms: e.ms })),
    onLine(f) {
      lines.add(f);
      // La droite courante d'abord : un abonné tardif (le mélangeur ouvert
      // après le son) n'attend pas le relevé suivant.
      f(p0, r0, rate, offsetNow());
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

/**
 * L'inverse de {@link timecodeOf} : le temps de régie (s) d'un timecode
 * `hh:mm:ss:ii` saisi (sans « drop frame », cadences entières) — une case
 * de la grille par construction. NaN : illisible, ou un champ hors de ses
 * bornes (heures ≥ 24, minutes ou secondes ≥ 60, image ≥ cadence).
 */
export function timecodeToSeconds(text: string, fps = 25): number {
  const m = /^(\d{1,2}):(\d{1,2}):(\d{1,2}):(\d{1,2})$/.exec(text.trim());
  if (m === null) return Number.NaN;
  const h = Number(m[1]);
  const min = Number(m[2]);
  const s = Number(m[3]);
  const f = Number(m[4]);
  return h < 24 && min < 60 && s < 60 && f < fps
    ? h * 3600 + min * 60 + s + f / fps
    : Number.NaN;
}
