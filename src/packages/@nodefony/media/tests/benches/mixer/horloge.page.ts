// Le banc « horloge » (ADR D18) : ce que valent les horloges de la régie,
// AVANT de changer quoi que ce soit, dans un vrai navigateur, sur sa vraie
// sortie son (Chrome lancé SANS les drapeaux qui empêchent de brider un
// onglet caché : on mesure le navigateur tel qu'il est).
//
//  - dérive : la carte son contre l'horloge système, en ppm — couples
//    (`contextTime`, `performanceTime`) de `getOutputTimestamp()` une fois
//    par seconde, droite des moindres carrés ; écart à la droite, sauts ;
//    latences de sortie (`baseLatency`, `outputLatency`), min et max ;
//  - tics : le minuteur d'un mélangeur (même boucle que `core.ts`, 40 ms),
//    dans un Worker et dans la page : retard de chaque tic sur son échéance ;
//  - sortie calée telle qu'écrite à l'étape 4 (8055812) : un minuteur de la
//    page vise le départ d'un AUTO de 1 s, le mélangeur de la lib le joue ;
//    l'erreur de départ du minuteur et l'erreur de FIN de la transition (la
//    prise du mélangeur, `take`), sur l'horloge audio.
//
// Tout est rangé par phase : « visible », puis « cachée » quand run.mjs ouvre
// un onglet devant (à mi-parcours). Requête : s=<durée en s> (défaut 60).
import { createMixer, fromCanvas } from "#media/web/mixer";
import { graphTimeAt } from "../../../src/web/engine/clock";
import { query, stageCanvas, start, wait } from "./page";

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

interface IPair {
  readonly phase: Phase;
  /** `getOutputTimestamp()` : la trame SORTIE, et son instant système. */
  readonly perfMs: number;
  readonly ctxMs: number;
  /** `currentTime` (la trame CALCULÉE) et `performance.now()` au même relevé. */
  readonly nowMs: number;
  readonly curMs: number;
}
/** Un saut : l'horloge audio a avancé de plus ou de moins que le système, d'un relevé au suivant. */
const JUMP_MS = 5;
/**
 * La dérive d'une horloge audio contre le système, sur des couples (x =
 * système, y = audio) : la pente brute (moindres carrés), et la pente HORS
 * SAUTS (la somme des avancées des intervalles sans saut) — un quartz dérive
 * lentement ; un saut est autre chose (rendu qui cale, relevé faux).
 */
function drift(
  pairs: readonly IPair[],
  x: (p: IPair) => number,
  y: (p: IPair) => number,
  t0: number,
): Record<string, unknown> {
  const n = pairs.length;
  if (n < 3) return { n };
  const first = pairs[0];
  const x0 = x(first);
  const y0 = y(first);
  let sx = 0,
    sy = 0,
    sxx = 0,
    sxy = 0;
  for (const p of pairs) {
    const dx = x(p) - x0;
    const dy = y(p) - y0;
    sx += dx;
    sy += dy;
    sxx += dx * dx;
    sxy += dx * dy;
  }
  const a = (n * sxy - sx * sy) / (n * sxx - sx * sx);
  let cleanX = 0;
  let cleanY = 0;
  const jumps: string[] = [];
  let jumpTotal = 0;
  for (let i = 1; i < n; i++) {
    const p = pairs[i];
    const q = pairs[i - 1];
    const dx = x(p) - x(q);
    const dy = y(p) - y(q);
    if (Math.abs(dy - dx) > JUMP_MS) {
      jumpTotal += dy - dx;
      if (jumps.length < 20)
        jumps.push(
          `${((x(p) - t0) / 1000).toFixed(1)} s (${p.phase}) : ${(dy - dx).toFixed(1)} ms sur ${dx.toFixed(0)} ms`,
        );
    } else {
      cleanX += dx;
      cleanY += dy;
    }
  }
  const ppm = (k: number): number => Math.round((k - 1) * 1e6 * 10) / 10;
  return {
    n,
    secondes: Math.round((x(pairs.at(-1) as IPair) - x0) / 1000),
    "ppm brut": ppm(a),
    "ppm hors sauts": cleanX > 0 ? ppm(cleanY / cleanX) : null,
    "ms/heure hors sauts":
      cleanX > 0 ? Math.round((cleanY / cleanX - 1) * 3.6e6 * 10) / 10 : null,
    sauts: jumps.length,
    "sauts, total (ms)": r2(jumpTotal),
    "les sauts": jumps,
  };
}

start(async () => {
  const S = Number(query.get("s") ?? 60);
  const ctx = new AudioContext({ latencyHint: "interactive" });
  await ctx.resume();
  // Le graphe doit calculer : une source muette vers la sortie.
  const silent = new ConstantSourceNode(ctx, { offset: 0 });
  silent.connect(ctx.destination);
  silent.start();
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
  const pairs: IPair[] = [];
  const base: number[] = [];
  const out: number[] = [];
  const sample = setInterval(() => {
    const t = ctx.getOutputTimestamp();
    const p = t.performanceTime ?? 0;
    const nowMs = performance.now();
    if (p > 0)
      pairs.push({
        phase: phaseNow(),
        perfMs: p,
        ctxMs: (t.contextTime ?? 0) * 1000,
        nowMs,
        curMs: ctx.currentTime * 1000,
      });
    base.push(ctx.baseLatency * 1000);
    out.push(ctx.outputLatency * 1000);
  }, 1000);

  // ── Les tics d'un mélangeur : dans un Worker, et dans la page ──
  const worker = new Worker(new URL("./horloge.worker.js", import.meta.url), {
    type: "module",
  });
  const workerReport = new Promise<Record<Phase, number[]>>((resolve) =>
    worker.addEventListener(
      "message",
      ({ data }: MessageEvent<{ late: Record<Phase, number[]> }>) =>
        resolve(data.late),
    ),
  );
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
    canvas: stageCanvas(320, 180),
    worker: true,
  });
  mixer.add("a", fromCanvas(paint(stageCanvas(320, 180), "#c22")));
  mixer.add("b", fromCanvas(paint(stageCanvas(320, 180), "#22c")));
  mixer.setDuration(1);
  // L'instant d'une prise : en s d'époque dans le Worker, en s de page sur place.
  const originMs = mixer.inWorker ? performance.timeOrigin : 0;
  const startErr = byPhase();
  const endErr = byPhase();
  let target = Number.NaN;
  let targetPhase: Phase = "visible";
  mixer.on("take", (t) => {
    if (!Number.isFinite(target)) return;
    const end = graphTimeAt(ctx, t.at * 1000 - originMs);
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
  worker.postMessage({ t: "stop" }, []);
  const workerLate = await workerReport;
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
    "latence de base (ms)": summary(base),
    "latence de sortie (ms)": summary(out),
    "dérive, trame sortie (getOutputTimestamp)": drift(
      pairs,
      (p) => p.perfMs,
      (p) => p.ctxMs,
      t0,
    ),
    "dérive, trame calculée (currentTime)": drift(
      pairs,
      (p) => p.nowMs,
      (p) => p.curMs,
      t0,
    ),
    "tics Worker, retard (ms)": per(workerLate),
    "tics page, retard (ms)": per(pageLate),
    "sortie calée (8055812) — départ du minuteur, erreur (ms)": per(startErr),
    "sortie calée (8055812) — FIN de la transition, erreur (ms)": per(endErr),
    "mélangeur : tics en retard / tics": `${String(stats?.lateTicks ?? "?")} / ${String(stats?.ticked ?? "?")}`,
    événements: events,
  };
});
