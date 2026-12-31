// Le banc « horloge » (ADR D18) : ce que valent les horloges de la régie,
// AVANT de changer quoi que ce soit, dans un vrai navigateur, sur sa vraie
// sortie son (Chrome lancé SANS les drapeaux qui empêchent de brider un
// onglet caché : on mesure le navigateur tel qu'il est).
//
//  - dérive : la carte son contre l'horloge système — couples
//    (`contextTime`, `performanceTime`) de `getOutputTimestamp()` (trame
//    SORTIE) et (`currentTime`, `performance.now()`) (trame CALCULÉE), une
//    fois par seconde ; sauts détectés sur le bruit mesuré (MAD), pente
//    robuste (Theil-Sen) par segment entre sauts, résidus publiés ;
//  - les compteurs de coupures du navigateur, s'il en a (`playbackStats`) :
//    la preuve qu'un saut est un calage du rendu ;
//  - tics : le minuteur d'un mélangeur (même boucle que `core.ts`, 40 ms),
//    dans un Worker et dans la page ; écart d'époque page / Worker ;
//  - sortie calée telle qu'écrite à l'étape 4 (8055812), sur le mélangeur de
//    la lib (deux sources 1080p) : erreur de départ et de FIN.
//
// Requête : s=<durée en s> (défaut 60) ; hint=playback|interactive (défaut
// playback, celui de la console, AudioSession.ts) ; tone=<dBFS>|off|carrier (défaut
// −50 : un son que Chrome tient pour audible, presque inaudible — une page
// muette est bridée plus fort, ADR D18) ; nohide (lu par run.mjs).
import { createMixer, fromCanvas } from "../../../src/web/mixer/index";
import { startCarrier } from "../../../src/web/index";
import { query, stageCanvas, start, wait } from "./page";

/**
 * L'heure BRUTE de la carte son vue d'un instant de `performance` : un
 * relevé `getOutputTimestamp` À CHAQUE APPEL (Web Audio API §1.2.8), plus
 * `baseLatency` + `outputLatency` (§1.2.1) — la définition de la lib
 * quand ce banc a été écrit (le « avant » de la D18, 2026-12-17). Depuis
 * l'étape 2a, la lib relève une fois par seconde et extrapole : ce banc,
 * qui mesure l'horloge elle-même (sauts, dérive), garde le relevé brut —
 * et n'entre pas dans la lib par un fichier interne (`mediaImports`).
 */
const graphTimeAt = (ctx: AudioContext, perfMs: number): number => {
  const t = ctx.getOutputTimestamp();
  const p = t.performanceTime ?? 0;
  // Safari n'annonce pas `outputLatency` partout (ADR D18, « lu avec garde »).
  const out = Number.isFinite(ctx.outputLatency) ? ctx.outputLatency : 0;
  if (p > 0)
    return (t.contextTime ?? 0) + ctx.baseLatency + out + (perfMs - p) / 1000;
  // Rien de sorti encore : l'instant calculé.
  return ctx.currentTime + (perfMs - performance.now()) / 1000;
};

type Phase = "visible" | "cachée";
const phaseNow = (): Phase =>
  document.visibilityState === "hidden" ? "cachée" : "visible";
const byPhase = (): Record<Phase, number[]> => ({ visible: [], cachée: [] });

const r2 = (x: number): number => Math.round(x * 100) / 100;
/** Médiane, centiles, pire : ce qu'il faut pour juger une gigue. */
function summary(xs: readonly number[]): Record<string, number | null> {
  if (xs.length === 0) return { n: 0 };
  const s = xs.toSorted((a, b) => a - b);
  const at = (q: number): number =>
    r2(s[Math.min(s.length - 1, Math.floor(s.length * q))] ?? 0);
  return {
    n: s.length,
    min: r2(s[0] ?? 0),
    med: at(0.5),
    p95: at(0.95),
    p99: at(0.99),
    max: r2(s.at(-1) ?? 0),
  };
}

/** Les relevés, préalloués : aucune allocation pendant la mesure. */
interface IPairs {
  n: number;
  readonly hidden: Uint8Array;
  /** `getOutputTimestamp()` : instant système, instant audio (ms). */
  readonly perf: Float64Array;
  readonly ctx: Float64Array;
  /** `performance.now()` et `currentTime` au même relevé (ms). */
  readonly now: Float64Array;
  readonly cur: Float64Array;
}
const pairsOf = (cap: number): IPairs => ({
  n: 0,
  hidden: new Uint8Array(cap),
  perf: new Float64Array(cap),
  ctx: new Float64Array(cap),
  now: new Float64Array(cap),
  cur: new Float64Array(cap),
});

const median = (xs: Float64Array | number[]): number => {
  const s = Float64Array.from(xs).toSorted();
  return s.length === 0 ? Number.NaN : s[s.length >> 1];
};

/**
 * La dérive d'une horloge audio (y) contre le système (x), en ppm.
 * 1. Les écarts d'un relevé au suivant, `e = Δy − Δx` ; leur bruit `σ`
 *    estimé par la MAD (robuste aux sauts).
 * 2. Un SAUT : `|e| > max(2 ms, 5 σ)`. Les segments entre deux sauts.
 * 3. Pente commune robuste : médiane des pentes de toutes les paires d'un
 *    même segment espacées d'au moins 60 s (Theil-Sen, le bruit d'un relevé
 *    pèse peu sur 60 s). Incertitude : écart des pentes des quartiles.
 * 4. Résidus à cette pente, par segment (ordonnée médiane).
 */
function drift(
  P: IPairs,
  xs: Float64Array,
  ys: Float64Array,
  t0: number,
): Record<string, unknown> {
  const n = P.n;
  if (n < 10) return { n };
  const e = new Float64Array(n - 1);
  for (let i = 1; i < n; i++)
    e[i - 1] = ys[i] - ys[i - 1] - (xs[i] - xs[i - 1]);
  const med = median(e);
  const dev = new Float64Array(e.length);
  for (let i = 0; i < e.length; i++) dev[i] = Math.abs(e[i] - med);
  const sigma = 1.4826 * median(dev);
  const thr = Math.max(2, 5 * sigma);
  const cuts: number[] = [];
  const jumps: string[] = [];
  let jumpTotal = 0;
  const hist = {
    "> 1 ms": 0,
    "> 2,67 ms (1 bloc)": 0,
    "> 5 ms": 0,
    "> 10 ms": 0,
  };
  for (let i = 0; i < e.length; i++) {
    const a = Math.abs(e[i]);
    if (a > 1) hist["> 1 ms"]++;
    if (a > 2.67) hist["> 2,67 ms (1 bloc)"]++;
    if (a > 5) hist["> 5 ms"]++;
    if (a > 10) hist["> 10 ms"]++;
    if (a > thr) {
      cuts.push(i + 1);
      jumpTotal += e[i];
      if (jumps.length < 40)
        jumps.push(
          `${((xs[i + 1] - t0) / 1000).toFixed(0)} s${P.hidden[i + 1] === 1 ? " (cachée)" : ""} : ${e[i].toFixed(1)} ms`,
        );
    }
  }
  // Segments [début, fin[ entre les sauts.
  const bounds = [0, ...cuts, n];
  const slopes: number[] = [];
  const MIN_SPAN = 60_000;
  for (let s = 0; s + 1 < bounds.length; s++) {
    const a = bounds[s];
    const b = bounds[s + 1];
    for (let i = a; i < b; i++)
      for (let j = i + 1; j < b; j++) {
        const dx = xs[j] - xs[i];
        if (dx >= MIN_SPAN) slopes.push((ys[j] - ys[i]) / dx);
      }
  }
  if (slopes.length === 0)
    return {
      n,
      "bruit σ (ms)": r2(sigma),
      sauts: cuts.length,
      "les sauts": jumps,
      pente: "segments trop courts",
    };
  const sorted = Float64Array.from(slopes).toSorted();
  const q = (f: number): number => sorted[Math.floor((sorted.length - 1) * f)];
  const k = q(0.5);
  const ppm = (v: number): number => Math.round((v - 1) * 1e6 * 10) / 10;
  // Résidus par segment, à la pente commune.
  const res: number[] = [];
  for (let s = 0; s + 1 < bounds.length; s++) {
    const a = bounds[s];
    const b = bounds[s + 1];
    const off: number[] = [];
    for (let i = a; i < b; i++) off.push(ys[i] - k * xs[i]);
    const c = median(off);
    for (const o of off) res.push(Math.abs(o - c));
  }
  const rs = Float64Array.from(res).toSorted();
  const rq = (f: number): number => r2(rs[Math.floor((rs.length - 1) * f)]);
  return {
    n,
    secondes: Math.round((xs[n - 1] - xs[0]) / 1000),
    "bruit σ d'un relevé (ms, MAD)": r2(sigma),
    "seuil de saut (ms)": r2(thr),
    "|Δaudio − Δsystème| d'un relevé au suivant": hist,
    sauts: cuts.length,
    "sauts, total (ms)": r2(jumpTotal),
    "les sauts": jumps,
    "dérive (ppm, Theil-Sen par segment)": ppm(k),
    "dérive, quartiles des pentes (ppm)": [ppm(q(0.25)), ppm(q(0.75))],
    "dérive (ms/heure)": Math.round((k - 1) * 3.6e6 * 10) / 10,
    "résidus (ms) méd / p99 / max": [rq(0.5), rq(0.99), rq(1)],
  };
}

/** Les compteurs de coupures du navigateur, s'il en a (noms selon la version). */
function playbackStats(ctx: AudioContext): Record<string, unknown> | null {
  const o = ctx as unknown as Record<string, unknown>;
  for (const name of ["playbackStats", "playoutStats"]) {
    const s = o[name];
    if (typeof s === "object" && s !== null) {
      const out: Record<string, unknown> = { api: name };
      for (const key in s) {
        const v = (s as Record<string, unknown>)[key];
        if (typeof v === "number") out[key] = Math.round(v * 1000) / 1000;
      }
      return out;
    }
  }
  return null;
}

start(async () => {
  const S = Number(query.get("s") ?? 60);
  const hint = query.get("hint") === "interactive" ? "interactive" : "playback";
  const toneQ = query.get("tone") ?? "-50";
  const ctx = new AudioContext({ latencyHint: hint });
  await ctx.resume();
  // Le graphe doit calculer : un son très faible (audible pour Chrome), ou
  // une source muette (tone=off).
  // tone=carrier : la porteuse de la lib (startCarrier, D18), seule.
  const carrier = toneQ === "carrier";
  const level = toneQ === "off" || carrier ? 0 : 10 ** (Number(toneQ) / 20);
  const silent = new OscillatorNode(ctx, { frequency: 440 });
  const gain = new GainNode(ctx, { gain: level });
  silent.connect(gain).connect(ctx.destination);
  silent.start();
  if (carrier) startCarrier(ctx);
  const events: string[] = [];
  const t0 = performance.now();
  const stamp = (): string =>
    `${((performance.now() - t0) / 1000).toFixed(3)} s`;
  ctx.addEventListener("statechange", () =>
    events.push(`${stamp()} contexte ${ctx.state}`),
  );
  document.addEventListener("visibilitychange", () => {
    events.push(`${stamp()} onglet ${phaseNow()}`);
    worker.postMessage({ t: "phase", phase: phaseNow() }, []);
    pagePhase = phaseNow();
  });
  // `getOutputTimestamp` rend 0 pendant ~20 à 45 ms au départ (capture.ts).
  await wait(1000);
  const audioNow = (): number => graphTimeAt(ctx, performance.now());

  // ── Dérive et latences, une fois par seconde ──
  const cap = S + 60;
  const pairs = pairsOf(cap);
  const base = new Float64Array(cap);
  const out = new Float64Array(cap);
  let nLat = 0;
  const stats0 = playbackStats(ctx);
  const sample = setInterval(() => {
    const t = ctx.getOutputTimestamp();
    const p = t.performanceTime ?? 0;
    const nowMs = performance.now();
    const i = pairs.n;
    if (p > 0 && i < cap) {
      pairs.hidden[i] = document.visibilityState === "hidden" ? 1 : 0;
      pairs.perf[i] = p;
      pairs.ctx[i] = (t.contextTime ?? 0) * 1000;
      pairs.now[i] = nowMs;
      pairs.cur[i] = ctx.currentTime * 1000;
      pairs.n = i + 1;
    }
    if (nLat < cap) {
      base[nLat] = ctx.baseLatency * 1000;
      out[nLat] =
        ("outputLatency" in ctx ? ctx.outputLatency : Number.NaN) * 1000;
      nLat++;
    }
  }, 1000);

  // ── Les tics d'un mélangeur : dans un Worker, et dans la page ──
  const worker = new Worker(new URL("./horloge.worker.js", import.meta.url), {
    type: "module",
  });
  const workerReport = new Promise<Record<Phase, number[]>>((resolve) =>
    worker.addEventListener(
      "message",
      ({ data }: MessageEvent<{ late?: Record<Phase, number[]> }>) => {
        if (data.late !== undefined) resolve(data.late);
      },
    ),
  );
  // Écart d'époque page / Worker : allers-retours, le plus court fait foi.
  const epoch = async (): Promise<Record<string, number>> => {
    let best = Infinity;
    let offset = Number.NaN;
    for (let i = 0; i < 30; i++) {
      const a = performance.timeOrigin + performance.now();
      const w = await new Promise<number>((resolve) => {
        const on = ({ data }: MessageEvent<{ epoch?: number }>): void => {
          if (data.epoch === undefined) return;
          worker.removeEventListener("message", on);
          resolve(data.epoch);
        };
        worker.addEventListener("message", on);
        worker.postMessage({ t: "ping" }, []);
      });
      const b = performance.timeOrigin + performance.now();
      if (b - a < best) {
        best = b - a;
        offset = w - (a + b) / 2;
      }
      await wait(20);
    }
    return {
      "aller-retour le plus court (ms)": r2(best),
      "écart Worker − page (ms)": r2(offset),
    };
  };
  const epochStart = await epoch();
  worker.postMessage({ t: "start", period: 40, phase: phaseNow() }, []);
  let pagePhase: Phase = phaseNow();
  const pageLate = byPhase();
  const PERIOD = 40;
  let next = performance.now();
  let pageTimer = 0;
  let ticking = true;
  const tick = (): void => {
    if (!ticking) return;
    const now = performance.now();
    pageLate[pagePhase].push(now - next);
    next += PERIOD;
    if (now - next > PERIOD) next = now + PERIOD;
    pageTimer = Number(setTimeout(tick, Math.max(0, next - now)));
  };
  tick();

  // ── La sortie calée de l'étape 4, telle qu'elle est ──
  const paint = (c: HTMLCanvasElement, color: string): HTMLCanvasElement => {
    const g = c.getContext("2d");
    if (g !== null) {
      g.fillStyle = color;
      g.fillRect(0, 0, c.width, c.height);
    }
    return c;
  };
  const mixer = await createMixer({
    canvas: stageCanvas(1920, 1080),
    worker: true,
  });
  mixer.add("a", fromCanvas(paint(stageCanvas(1920, 1080), "#c22")));
  mixer.add("b", fromCanvas(paint(stageCanvas(1920, 1080), "#22c")));
  mixer.setDuration(1);
  // L'instant d'une prise : en s d'époque dans le Worker, en s de page sur place.
  const originMs = mixer.inWorker ? performance.timeOrigin : 0;
  const startErr = byPhase();
  const endErr = byPhase();
  let target = Number.NaN;
  let targetPhase: Phase = "visible";
  mixer.on("take", (t) => {
    if (!Number.isFinite(target)) return;
    const end = graphTimeAt(ctx, t.atS * 1000 - originMs);
    endErr[targetPhase].push((end - target) * 1000);
    target = Number.NaN;
  });
  // Toutes les 4 s : viser une fin de transition 2,5 s plus tard, comme
  // `exitIn` (8055812) : minuteur de la page → `auto()` 1 s avant la fin.
  const AUTO_S = 1;
  const exits = setInterval(() => {
    if (Number.isFinite(target)) return;
    const end = audioNow() + 2.5;
    const go = end - AUTO_S;
    const phase = phaseNow();
    setTimeout(
      () => {
        startErr[phase].push((audioNow() - go) * 1000);
        target = end;
        targetPhase = phase;
        mixer.auto();
      },
      (go - audioNow()) * 1000,
    );
  }, 4000);

  await wait(S * 1000);
  clearInterval(sample);
  clearInterval(exits);
  ticking = false;
  clearTimeout(pageTimer);
  const epochEnd = await epoch();
  worker.postMessage({ t: "stop" }, []);
  const workerLate = await workerReport;
  const stats1 = playbackStats(ctx);
  worker.terminate();
  const stats = await mixer.stats();
  mixer.close();
  silent.stop();
  await ctx.close();

  const per = (rec: Record<Phase, number[]>) => ({
    visible: summary(rec.visible),
    cachée: summary(rec.cachée),
  });
  return {
    navigateur: navigator.userAgent,
    "fréquence (Hz)": ctx.sampleRate,
    contexte: `latencyHint ${hint}, son ${toneQ === "off" ? "muet" : `${toneQ} dBFS`}`,
    "latence de base (ms)": summary(Array.from(base.subarray(0, nLat))),
    "latence de sortie (ms)": summary(Array.from(out.subarray(0, nLat))),
    "dérive, trame sortie (getOutputTimestamp)": drift(
      pairs,
      pairs.perf,
      pairs.ctx,
      t0,
    ),
    "dérive, trame calculée (currentTime)": drift(
      pairs,
      pairs.now,
      pairs.cur,
      t0,
    ),
    "coupures du navigateur (playbackStats), début → fin":
      stats1 === null ? "absent de ce navigateur" : [stats0, stats1],
    "époque Worker − page, début / fin": [epochStart, epochEnd],
    "tics Worker, retard (ms)": per(workerLate),
    "tics page, retard (ms)": per(pageLate),
    "sortie calée (8055812) — départ du minuteur, erreur (ms)": per(startErr),
    "sortie calée (8055812) — FIN de la transition, erreur (ms)": per(endErr),
    "mélangeur : tics en retard / tics": `${String(stats?.lateTicks ?? "?")} / ${String(stats?.ticked ?? "?")}`,
    événements: events,
  };
});
