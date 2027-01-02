/**
 * Le gain du son qui suit l'image (`createAfv`, `media/web`, ADR D18 F7) :
 * rendu hors ligne (`node-web-audio-api`, à l'échantillon) — la courbe posée
 * rend `afvGainAt`, la trajectoire calculée par la lib est celle que le
 * moteur rend (ancre, rampe, courbe), une courbe interrompue ne saute pas, la
 * timeline vidée devant une courbe future tient sa valeur ; puis, sur un
 * contexte factice, « rien sur un gain qui ne change pas » et le
 * débranchement au repos.
 */
import { OfflineAudioContext } from "node-web-audio-api";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TRANSITIONS, afvGainAt } from "../src/switcher";
import type { ISwitcherState } from "../src/switcher";
import { AFV_POINTS, afvBetween, createAfv } from "../src/web/console/afv";
import { renderChannels, renderScene } from "./offlineRender";

const SR = 48_000;
/** Un multiple du bloc (128) : les instants de suspension tombent juste. */
const q = (n: number): number => (128 * n) / SR;

function rig(seconds: number) {
  const ctx = new OfflineAudioContext({
    numberOfChannels: 1,
    length: Math.round(SR * seconds),
    sampleRate: SR,
  });
  const src = ctx.createConstantSource();
  src.start();
  const gate = ctx.createGain();
  src.connect(gate).connect(ctx.destination);
  const base = ctx as unknown as BaseAudioContext;
  const afv = afvBetween(
    base,
    src as unknown as AudioNode,
    gate as unknown as AudioNode,
    () => base.createGain(),
  );
  const render = async (): Promise<Float32Array> => {
    const [heard] = await renderChannels(ctx);
    if (heard === undefined) throw new Error("rendu sans canal");
    return heard;
  };
  return { ctx, afv, render };
}

/** Un AUTO de `tv` vers `cam`, parti à `at`, de durée `d`. */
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

describe("createAfv — rendu hors ligne (ADR D18, F7)", () => {
  it("une courbe posée d'avance rend le gain de l'AUTO à l'échantillon (65 points : < 2·10⁻⁴, ≈ −74 dB)", async () => {
    const { afv, render } = rig(0.8);
    const s = autoState(0.1, 0.5);
    afv.curve(
      curveOf((t) => afvGainAt(s, "tv", t), 0.1, 0.5),
      0.1,
      0.5,
    );
    const x = await render();
    let err = 0;
    for (let n = 0; n < x.length; n++) {
      const t = n / SR;
      err = Math.max(err, Math.abs((x[n] ?? 0) - afvGainAt(s, "tv", t)));
    }
    expect(err).toBeLessThan(2e-4);
    expect(x[Math.round(0.05 * SR)]).toBe(1);
    expect(Math.abs(x[Math.round(0.7 * SR)] ?? 1)).toBeLessThan(1e-7);
  });

  it("interrompue en route (une coupe à la main) : pas de saut, la trajectoire calculée est celle rendue, la cible est atteinte", async () => {
    const s = autoState(0.1, 0.5);
    const cutAt = q(131);
    let { afv } = rig(0.8);
    const [x = new Float32Array()] = await renderScene((at) => {
      const scene = rig(0.8);
      ({ afv } = scene);
      afv.curve(
        curveOf((t) => afvGainAt(s, "tv", t), 0.1, 0.5),
        0.1,
        0.5,
      );
      at(cutAt, () => {
        scene.afv.set(1);
      });
      return scene.ctx;
    });
    expect(x).toHaveLength(Math.round(SR * 0.8));
    // Pente de l'AUTO ≈ π/2 / 0,5 s : la marche tient sous pente × LEAD / 2.
    expect(maxStep(x, 0, x.length)).toBeLessThan(0.05);
    let err = 0;
    for (let n = Math.round(cutAt * SR) + 1; n < x.length; n++)
      err = Math.max(err, Math.abs((x[n] ?? 0) - afv.valueAt(n / SR)));
    expect(err).toBeLessThan(1e-4);
    expect(x[x.length - 1]).toBe(1);
  });

  it("une courbe future après une courbe finie : la timeline vidée tient sa valeur jusqu'au départ, puis la courbe", async () => {
    const down = (t: number) => 1 - (t - 0.05) / 0.1;
    const up = (t: number) => (t - 0.6) / 0.1;
    const [x = new Float32Array()] = await renderScene((at) => {
      const { ctx, afv } = rig(0.9);
      afv.curve(curveOf(down, 0.05, 0.1), 0.05, 0.1);
      at(q(113), () => {
        afv.curve(curveOf(up, 0.6, 0.1), 0.6, 0.1);
      });
      return ctx;
    });
    expect(x).toHaveLength(Math.round(SR * 0.9));
    for (let n = Math.round(0.2 * SR); n < Math.round(0.6 * SR); n++)
      expect(Math.abs(x[n] ?? 1)).toBeLessThan(1e-6);
    let err = 0;
    for (let n = Math.round(0.6 * SR); n < Math.round(0.7 * SR); n++)
      err = Math.max(err, Math.abs((x[n] ?? 0) - up(n / SR)));
    expect(err).toBeLessThan(1e-5);
    expect(x[x.length - 1]).toBeCloseTo(1, 6);
  });

  it("une marche posée d'avance (coupe armée) : tenue jusqu'à son instant, puis la rampe, sa cible posée à 10 τ", async () => {
    const { afv, render } = rig(0.5);
    afv.set(0, 0.2);
    const x = await render();
    expect(x[Math.round(0.199 * SR)]).toBe(1);
    expect(x[Math.round(0.21 * SR)]).toBeLessThan(0.5);
    expect(x[Math.round(0.31 * SR)]).toBe(0);
    let err = 0;
    for (let n = 0; n < x.length; n++)
      err = Math.max(err, Math.abs((x[n] ?? 0) - afv.valueAt(n / SR)));
    expect(err).toBeLessThan(1e-4);
  });
});

describe("createAfv — rien sur un gain qui ne change pas, débranché au repos", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /** Un contexte « temps réel » factice : ses minuteurs sont ceux de vitest. */
  function fake() {
    class FakeAudioContext {
      currentTime = 0;
      sampleRate = SR;
      baseLatency = 0.01;
    }
    vi.stubGlobal("AudioContext", FakeAudioContext);
    const ctx = new FakeAudioContext();
    const calls: string[] = [];
    const param = {
      cancelScheduledValues: () => calls.push("cancel"),
      setValueAtTime: (v: number) => calls.push(`set ${v.toFixed(3)}`),
      setTargetAtTime: (v: number) => calls.push(`target ${v.toFixed(3)}`),
      setValueCurveAtTime: () => calls.push("curve"),
    };
    const host = { attached: 0, detached: 0 };
    const afv = createAfv(ctx as unknown as BaseAudioContext, {
      attach: () => {
        host.attached++;
        return param as unknown as AudioParam;
      },
      detach: () => {
        host.detached++;
      },
    });
    return { ctx, afv, calls, host };
  }

  it("au repos (1, débranché) : rien n'est branché ni posé ; une même cible redemandée en route : rien", () => {
    vi.useFakeTimers();
    const { afv, calls, host } = fake();
    afv.set(1);
    expect([host.attached, calls]).toEqual([0, []]);
    afv.set(0.5);
    expect(host.attached).toBe(1);
    const n = calls.length;
    afv.set(0.5);
    expect(calls.length).toBe(n);
  });

  it("revenu à 1 : débranché une fois la rampe arrivée (le minuteur est rendu), rebranché à la demande suivante", () => {
    vi.useFakeTimers();
    const { ctx, afv, host } = fake();
    afv.set(0);
    afv.set(1);
    expect(host.detached).toBe(0);
    ctx.currentTime = 1;
    vi.advanceTimersByTime(2000);
    expect(host.detached).toBe(1);
    afv.set(1);
    expect(host.attached).toBe(1);
    afv.set(0.2);
    expect(host.attached).toBe(2);
    afv.dispose();
    expect(vi.getTimerCount()).toBe(0);
  });
});
