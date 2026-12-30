/*
 * Changer de micro en direct, et l'écouter avant de le prendre (ADR média
 * D16 ; la régie d'une webcam) — au RENDU RÉEL, sous Node
 * (`node-web-audio-api`), comme `clientMediaRender.test.ts`.
 *
 * Des sources CONSTANTES (`ConstantSourceNode`) : chaque échantillon dit
 * d'où vient le son. +0,5 = l'ancienne entrée, −0,5 = la nouvelle ; un trou
 * ou un saut se voit à l'échantillon près.
 */
import { OfflineAudioContext } from "node-web-audio-api";
import { describe, expect, it } from "vitest";
import { createConsole } from "../src/web/console/Console";
import {
  INPUT_SWAP_S,
  MediaGraphError,
  createAudioGraph,
} from "../src/web/engine/AudioGraph";
import { renderScene } from "./offlineRender";

const SR = 48_000;
const at = (t: number): number => Math.round(t * SR);

const constant = (ctx: BaseAudioContext, value: number): AudioNode => {
  const node = ctx.createConstantSource();
  node.offset.value = value;
  node.start();
  return node;
};

/** Le plus grand écart entre deux échantillons voisins, de `from` à `to`. */
const maxStep = (a: Float32Array, from: number, to: number): number => {
  let m = 0;
  for (let i = from + 1; i < to; i++)
    m = Math.max(m, Math.abs((a[i] ?? 0) - (a[i - 1] ?? 0)));
  return m;
};

describe("changer l'entrée d'une source en direct (replaceInput)", () => {
  it("l'ancienne jusqu'au geste, la nouvelle après 30 ms, entre les deux un fondu sans saut (puissance constante)", async () => {
    const [left = new Float32Array(1)] = await renderScene((plan) => {
      const ctx = new OfflineAudioContext(2, at(0.2), SR);
      const g = createAudioGraph(ctx);
      const src = g.attachSource("cam", {
        node: constant(ctx, 0.5),
        kind: "voice",
      });
      g.connect(src, g.speakers, { fixed: true });
      plan(0.05, () => g.replaceInput("cam", { node: constant(ctx, -0.5) }));
      return ctx;
    });
    expect(left[at(0.04)]).toBeCloseTo(0.5, 6);
    // Le geste tombe au quantum qui contient 0,05 s (128 échantillons au plus plus tard).
    expect(left[at(0.05 + INPUT_SWAP_S) + 256]).toBeCloseTo(-0.5, 6);
    expect(left[at(0.15)]).toBeCloseTo(-0.5, 6);
    // Un saut vaudrait 1 : le fondu le plus raide fait ≈ 0,0008 par échantillon.
    expect(maxStep(left, at(0.03), at(0.15))).toBeLessThan(0.002);
    // À mi-fondu, cos 45° − sin 45° : les deux à −3 dB, la somme à 0.
    const mid = left.subarray(at(0.05), at(0.05 + INPUT_SWAP_S) + 256);
    expect(Math.min(...mid.map(Math.abs))).toBeLessThan(0.01);
  });

  it("deux changements de suite s'enchaînent ; retirée en plein fondu, la source se tait sans erreur", async () => {
    const [left = new Float32Array(1)] = await renderScene((plan) => {
      const ctx = new OfflineAudioContext(2, at(0.3), SR);
      const g = createAudioGraph(ctx);
      const src = g.attachSource("cam", {
        node: constant(ctx, 0.5),
        kind: "voice",
      });
      g.connect(src, g.speakers, { fixed: true });
      plan(0.05, () => g.replaceInput("cam", { node: constant(ctx, -0.5) }));
      plan(0.1, () => g.replaceInput("cam", { node: constant(ctx, 0.25) }));
      plan(0.2, () => {
        g.detachSource("cam");
      });
      return ctx;
    });
    expect(left[at(0.09)]).toBeCloseTo(-0.5, 6);
    expect(left[at(0.18)]).toBeCloseTo(0.25, 6);
    expect(maxStep(left, at(0.03), at(0.19))).toBeLessThan(0.002);
    expect(left[at(0.25)]).toBe(0);
  });

  it("la tranche entière suit : fader, EQ et mute ne bougent pas, seule l'entrée change", async () => {
    const [left = new Float32Array(1)] = await renderScene((plan) => {
      const ctx = new OfflineAudioContext(2, at(0.3), SR);
      const desk = createConsole(createAudioGraph(ctx));
      const ch = desk.addChannel("cam", {
        node: constant(ctx, 0.5),
        kind: "voice",
        layout: "mono",
      });
      ch.fader(-6);
      plan(0.1, () => ch.replaceInput({ node: constant(ctx, -0.5) }));
      return ctx;
    });
    const before = left[at(0.09)] ?? 0;
    const after = left[at(0.25)] ?? 0;
    expect(before).toBeGreaterThan(0);
    // Même chaîne : même gain, signe opposé.
    expect(after).toBeCloseTo(-before, 4);
  });

  it("refus : source absente (unknown), programme protégé (unsupported : il est sa propre sortie)", () => {
    const ctx = new OfflineAudioContext(2, SR, SR);
    const g = createAudioGraph(ctx);
    g.attachSource("tv", { node: constant(ctx, 0.5), kind: "broadcast" });
    const fault = (f: () => unknown): string | null => {
      try {
        f();
        return null;
      } catch (e) {
        return e instanceof MediaGraphError ? e.reason : "autre";
      }
    };
    expect(
      fault(() => g.replaceInput("absente", { node: constant(ctx, 0) })),
    ).toBe("unknown");
    expect(fault(() => g.replaceInput("tv", { node: constant(ctx, 0) }))).toBe(
      "unsupported",
    );
  });
});

describe("écouter avant de prendre (audition)", () => {
  it("le candidat part sur le bus de solo — la régie l'entend à la place du master, le programme ne le reçoit pas — puis la régie revient", async () => {
    const seen: string[] = [];
    const [left = new Float32Array(1)] = await renderScene((plan) => {
      seen.length = 0;
      const ctx = new OfflineAudioContext(2, at(0.4), SR);
      const g = createAudioGraph(ctx);
      const desk = createConsole(g);
      desk.addChannel("prog", { node: constant(ctx, 0.25), kind: "music" });
      plan(0.1, () => {
        desk.audition({ node: constant(ctx, 0.5) });
        seen.push(`${desk.monitor} ${String(desk.auditioning)}`);
        const to = g
          .dump()
          .edges.filter((e) => e.from.startsWith("ecoute"))
          .map((e) => e.to);
        seen.push(to.join(","));
      });
      plan(0.25, () => {
        desk.audition(null);
        seen.push(`${desk.monitor} ${String(desk.auditioning)}`);
      });
      return ctx;
    });
    expect(seen).toEqual(["solo true", "solo", "master false"]);
    const program = left[at(0.09)] ?? 0;
    expect(program).toBeGreaterThan(0.1);
    // Mono ½(G + D) d'une constante : 0,5 ; le master n'y est plus.
    expect(left[at(0.22)]).toBeCloseTo(0.5, 3);
    expect(left[at(0.38)]).toBeCloseTo(program, 3);
    // Bascules en fondu : pas de saut.
    expect(maxStep(left, at(0.05), at(0.39))).toBeLessThan(0.01);
  });

  it("un autre candidat remplace le premier (un seul en écoute)", async () => {
    const [left = new Float32Array(1)] = await renderScene((plan) => {
      const ctx = new OfflineAudioContext(2, at(0.3), SR);
      const desk = createConsole(createAudioGraph(ctx));
      plan(0.05, () => {
        desk.audition({ node: constant(ctx, 0.5) });
      });
      plan(0.15, () => {
        desk.audition({ node: constant(ctx, -0.25) });
      });
      return ctx;
    });
    // Les rampes (τ) ont fini à 0,1 s du geste.
    expect(left[at(0.145)]).toBeCloseTo(0.5, 3);
    expect(left[at(0.28)]).toBeCloseTo(-0.25, 3);
  });
});
