/**
 * Page du banc `afvChrome.mts` : le gain AFV (`createAfv`, ADR D18 F7) rendu
 * par le MOTEUR AUDIO DE CHROME (OfflineAudioContext, à l'échantillon), là où
 * les tests unitaires ont `node-web-audio-api`. Bundlée par rolldown ;
 * `window.__afvBench()` rend les mesures.
 */
import { afvLead } from "../src/index";
import { TRANSITIONS, afvGainAt } from "../src/switcher/index";
import type { ISwitcherState } from "../src/switcher/index";
import { AFV_POINTS, afvBetween } from "../src/web/index";
import type { IAfv } from "../src/web/index";

const SR = 48_000;
const q = (n: number): number => (128 * n) / SR;

function rig(seconds: number, channels = 1) {
  const ctx = new OfflineAudioContext({
    numberOfChannels: 1,
    length: Math.round(SR * seconds),
    sampleRate: SR,
  });
  const afvs: IAfv[] = [];
  for (let c = 0; c < channels; c++) {
    const src = ctx.createConstantSource();
    src.start();
    const gate = ctx.createGain();
    src.connect(gate).connect(ctx.destination);
    afvs.push(afvBetween(ctx, src, gate, () => ctx.createGain()));
  }
  const afv = afvs.at(0);
  if (afv === undefined) throw new Error("aucune tranche");
  const render = async (): Promise<Float32Array> =>
    (await ctx.startRendering()).getChannelData(0);
  return { ctx, afv, afvs, render };
}

const autoState = (at: number, d: number): ISwitcherState => ({
  program: "tv",
  preview: "cam",
  layers: [],
  scenes: new Map(),
  position: 0,
  lever: 0,
  direction: 1,
  transition: "mix",
  shares: TRANSITIONS.get("mix") ?? [],
  durationS: d,
  auto: true,
  autoFrom: 0,
  autoSince: at,
  black: 0,
  toBlack: false,
  blackFrom: 0,
  blackSince: 0,
  programSince: 0,
  armed: [],
});

const curveOf = (f: (t: number) => number, at: number, d: number) => {
  const v = new Float32Array(AFV_POINTS);
  for (let i = 0; i < AFV_POINTS; i++)
    v[i] = f(at + (d * i) / (AFV_POINTS - 1));
  return v;
};

const maxStep = (x: Float32Array, from: number, to: number): number => {
  let m = 0;
  for (let n = from + 1; n < to; n++)
    m = Math.max(m, Math.abs((x[n] ?? 0) - (x[n - 1] ?? 0)));
  return m;
};

/** Écart max entre le rendu et une fonction, sur [from, to) en échantillons. */
const errOf = (
  x: Float32Array,
  f: (t: number) => number,
  from = 0,
  to = x.length,
): number => {
  let e = 0;
  for (let n = from; n < to; n++)
    e = Math.max(e, Math.abs((x[n] ?? 0) - f(n / SR)));
  return e;
};

type Row = Record<string, number | string | boolean>;

async function curveExact(): Promise<Row> {
  const { afv, render } = rig(0.8);
  const s = autoState(0.1, 0.5);
  afv.curve(
    curveOf((t) => afvGainAt(s, "tv", t), 0.1, 0.5),
    0.1,
    0.5,
  );
  const x = await render();
  return {
    err: errOf(x, (t) => afvGainAt(s, "tv", t)),
    before: x[Math.round(0.05 * SR)] ?? -1,
    after: x[Math.round(0.7 * SR)] ?? -1,
  };
}

async function cutDuringCurve(): Promise<Row> {
  const { ctx, afv, render } = rig(0.8);
  const s = autoState(0.1, 0.5);
  afv.curve(
    curveOf((t) => afvGainAt(s, "tv", t), 0.1, 0.5),
    0.1,
    0.5,
  );
  const cutAt = q(131);
  void ctx.suspend(cutAt).then(() => {
    afv.set(1);
    void ctx.resume();
  });
  const x = await render();
  return {
    maxStep: maxStep(x, 0, x.length),
    errAfterCut: errOf(x, (t) => afv.valueAt(t), Math.round(cutAt * SR) + 1),
    last: x[x.length - 1] ?? -1,
  };
}

async function futureAfterFinished(): Promise<Row> {
  const { ctx, afv, render } = rig(0.9);
  const down = (t: number) => 1 - (t - 0.05) / 0.1;
  afv.curve(curveOf(down, 0.05, 0.1), 0.05, 0.1);
  const up = (t: number) => (t - 0.6) / 0.1;
  void ctx.suspend(q(113)).then(() => {
    afv.curve(curveOf(up, 0.6, 0.1), 0.6, 0.1);
    void ctx.resume();
  });
  const x = await render();
  return {
    heldMax: errOf(x, () => 0, Math.round(0.2 * SR), Math.round(0.6 * SR)),
    errUp: errOf(x, up, Math.round(0.6 * SR), Math.round(0.7 * SR)),
    last: x[x.length - 1] ?? -1,
  };
}

async function armedStep(): Promise<Row> {
  const { afv, render } = rig(0.5);
  afv.set(0, 0.2);
  const x = await render();
  return {
    before: x[Math.round(0.199 * SR)] ?? -1,
    at210: x[Math.round(0.21 * SR)] ?? -1,
    at310: x[Math.round(0.31 * SR)] ?? -1,
    err: errOf(x, (t) => afv.valueAt(t)),
  };
}

/** Une courbe demandée pour un instant déjà passé : repoussée, sans marche. */
async function lateStart(): Promise<Row> {
  const { ctx, afv, render } = rig(1.4);
  const s = autoState(0.5, 0.5);
  void ctx.suspend(q(200)).then(() => {
    afv.curve(
      curveOf((t) => afvGainAt(s, "tv", t), 0.5, 0.5),
      0.5,
      0.5,
    );
    void ctx.resume();
  });
  const x = await render();
  const from = Math.round(q(200) * SR);
  return {
    maxStep: maxStep(x, 0, x.length),
    errVsLib: errOf(x, (t) => afv.valueAt(t), from + 1),
    last: x[x.length - 1] ?? -1,
  };
}

/**
 * 2 000 reposes, une tous les 40 blocs (107 ms, plus de 10 τ : la rampe d'une
 * coupe est arrivée), en alternance une courbe d'AUTO de 0,5 s qui part du
 * gain à son départ (`t + LEAD`, comme le suivi) et une coupe à la main :
 * chaque courbe est interrompue en route. La timeline reste-t-elle bornée (temps de rendu), la marche à
 * chaque interruption sous la limite écrite (pente × LEAD / 2 : π/2 / 0,5 s ×
 * 10 ms ≈ 0,031), la trajectoire calculée celle rendue ?
 */
async function churn(): Promise<Row> {
  const n = 2000;
  const d = 0.5;
  const step = 40;
  const lead = afvLead(SR, 0);
  const { ctx, afv, render } = rig(q(step * n) + d + 0.1);
  for (let k = 1; k <= n; k++) {
    void ctx.suspend(q(step * k)).then(() => {
      const t = ctx.currentTime + lead;
      if (k % 2 === 1) {
        const from = afv.valueAt(t);
        const to = from > 0.5 ? 0 : 1;
        afv.curve(
          curveOf(
            (u) => from + (to - from) * Math.sin(((u - t) / d) * (Math.PI / 2)),
            t,
            d,
          ),
          t,
          d,
        );
      } else afv.set(k % 4 === 0 ? 1 : 0.25);
      void ctx.resume();
    });
  }
  const t0 = performance.now();
  const x = await render();
  const wallMs = performance.now() - t0;
  const tail = Math.round(q(step * n + 4) * SR);
  return {
    reposes: n,
    wallMs: Math.round(wallMs),
    errTail: errOf(x, (t) => afv.valueAt(t), tail),
    maxStep: maxStep(x, 0, x.length),
    bound: ((Math.PI / 2 / d) * 0.01).toFixed(3),
  };
}

/** Coût par bloc et par tranche : 64 tranches, 30 s, selon l'état du gain. */
async function cost(): Promise<Row> {
  const seconds = 30;
  const blocks = (seconds * SR) / 128;
  const run = async (mode: "repos" | "tenu" | "courbe"): Promise<number> => {
    const { afvs, render } = rig(seconds, 64);
    for (const a of afvs) {
      if (mode === "tenu") a.set(0.5, 0.01);
      if (mode === "courbe")
        a.curve(
          curveOf((t) => 0.5 + 0.5 * Math.cos(t), 0.01, seconds - 0.02),
          0.01,
          seconds - 0.02,
        );
    }
    const t0 = performance.now();
    await render();
    return performance.now() - t0;
  };
  const best = async (mode: "repos" | "tenu" | "courbe") => {
    let m = Infinity;
    for (let i = 0; i < 3; i++) m = Math.min(m, await run(mode));
    return m;
  };
  const rest = await best("repos");
  const held = await best("tenu");
  const curve = await best("courbe");
  const perBlock = (ms: number) => (ms * 1000) / blocks / 64;
  return {
    reposMs: Math.round(rest),
    tenuMs: Math.round(held),
    courbeMs: Math.round(curve),
    "tenu − repos µs/bloc/tranche": perBlock(held - rest).toFixed(3),
    "courbe − repos µs/bloc/tranche": perBlock(curve - rest).toFixed(3),
  };
}

declare global {
  interface Window {
    __afvBench?: () => Promise<Record<string, Row>>;
  }
}

// oxlint-disable-next-line no-underscore-dangle -- nom lu par le banc (afvChrome.mts), hors de tout code de l'app
window.__afvBench = async () => ({
  curveExact: await curveExact(),
  cutDuringCurve: await cutDuringCurve(),
  futureAfterFinished: await futureAfterFinished(),
  armedStep: await armedStep(),
  lateStart: await lateStart(),
  churn: await churn(),
  cost: await cost(),
});
