/*
 * Le rattrapage du retard des inserts (ADR `socle-et-kits.md`, § 3.2) : le
 * calcul par chemin, pur, puis le son rendu hors ligne et jugé à l'échantillon.
 * Le temps réel (fuites, coût, marches) est au banc Chrome.
 */
import { AudioWorkletNode, OfflineAudioContext } from "node-web-audio-api";
import { describe, expect, it, vi } from "vitest";
import { createConsole, loadDynamics } from "../src/web";
import type { IConsole, IInsertDriver } from "../src/web";
import {
  INSERT_DELAY_MAX_S,
  solveDelays,
} from "../src/web/console/align";
import type { IDelayEdge } from "../src/web/console/align";
import { createAudioGraph } from "../src/web/engine/AudioGraph";
import { consolePlacement } from "../src/web/spatial/ConsolePlacement";
import { sine } from "../src/web/testing/signals";
import { renderScene } from "./offlineRender";
import type { At } from "./offlineRender";

vi.setConfig({ testTimeout: 60_000 });
vi.stubGlobal("AudioWorkletNode", AudioWorkletNode);
const SR = 48_000;
/** Le retard du limiteur de la lib à 48 kHz. */
const LIM = 249;

describe("le calcul, par chemin", () => {
  const rules = {
    on: true,
    live: new Set<string>(),
    returns: new Map<string, string>(),
  };
  const edge = (from: string, to: string): IDelayEdge => ({ from, to });
  const own =
    (table: Readonly<Record<string, number>>) =>
    (id: string): number =>
      table[id] ?? 0;

  it("un point attend le plus en retard, et chaque câble ne retient que ce qui manque", () => {
    const plan = solveDelays(
      [
        edge("a", "g"),
        edge("b", "g"),
        edge("g", "master"),
        edge("c", "master"),
        edge("a", "aux"),
        edge("c", "aux"),
      ],
      own({ a: 10, g: 5, master: 3 }),
      rules,
    );
    expect(plan.wait("a", "g")).toBe(0);
    expect(plan.wait("b", "g")).toBe(10);
    expect(plan.wait("g", "master")).toBe(0);
    expect(plan.wait("c", "master")).toBe(15);
    expect(plan.wait("c", "aux")).toBe(10);
    expect([plan.out("g"), plan.out("aux"), plan.out("master")]).toEqual([
      15, 10, 18,
    ]);
    expect(plan.max).toBe(18);
  });

  it("coupé : personne n'attend, le retard reste dit ; en direct : ni attente, ni attendu", () => {
    const edges = [edge("a", "master"), edge("b", "master"), edge("v", "n")];
    const table = own({ a: 10 });
    const off = solveDelays(edges, table, { ...rules, on: false });
    expect([off.wait("b", "master"), off.out("master")]).toEqual([0, 10]);
    const live = solveDelays(edges, table, {
      ...rules,
      live: new Set(["a", "v"]),
    });
    expect([live.wait("b", "master"), live.out("master")]).toEqual([0, 0]);
    // Un bus qui ne porte que des directs reste direct, avec son propre retard.
    const only = solveDelays(
      [edge("v", "n"), edge("n", "master"), edge("a", "master")],
      own({ a: 10 }),
      { ...rules, live: new Set(["v"]) },
    );
    expect([only.wait("n", "master"), only.out("master")]).toEqual([0, 10]);
  });

  it("un retour part avec le retard de son auxiliaire ; renvoyé à lui-même, il ne tourne pas", () => {
    const edges = [
      edge("a", "aux"),
      edge("a", "master"),
      edge("rev", "master"),
      edge("rev", "aux"),
    ];
    const plan = solveDelays(edges, own({ aux: 7, rev: 2 }), {
      ...rules,
      returns: new Map([["rev", "aux"]]),
    });
    expect(plan.wait("a", "master")).toBe(9);
    expect(plan.wait("rev", "master")).toBe(0);
    expect(Number.isFinite(plan.max)).toBe(true);
  });
});

/** Un insert qui retarde de `n` trames, sans rien changer d'autre. */
const lag = (
  n: number,
  closes: { n: number } = { n: 0 },
): IInsertDriver<object> => ({
  label: "Retard",
  defaults: {},
  open: ({ context }) => {
    const node = context.createDelay(1);
    node.delayTime.value = n / SR;
    return {
      input: node,
      output: node,
      latencyS: n / SR,
      tune: () => undefined,
      close: () => {
        closes.n++;
        node.disconnect();
      },
    };
  },
});

const LEN = 24_000;
const HIT = 9_600;
const N = 10;
type Tools = {
  readonly desk: IConsole;
  readonly ctx: OfflineAudioContext;
  readonly at: At;
  /** Une source d'une impulsion (à `HIT`), ou de `x`. */
  readonly node: (gain?: number, x?: Float32Array) => AudioNode;
  /** Écoute ce nœud sur le canal `k` (≥ 2) du rendu ; 0 et 1 : le master. */
  readonly hear: (node: AudioNode, k: number) => void;
};
const render = (
  build: (tools: Tools) => void | Promise<void>,
  length = LEN,
): Promise<Float32Array[]> =>
  renderScene(async (at) => {
    const ctx = new OfflineAudioContext(N, length, SR);
    const desk = createConsole(createAudioGraph(ctx), {
      spatial: consolePlacement,
    });
    const merge = ctx.createChannelMerger(N);
    merge.connect(ctx.destination);
    await build({
      desk,
      ctx,
      at,
      node(gain = 1, x) {
        const signal = x ?? new Float32Array(length);
        if (x === undefined) signal[HIT] = 1;
        const buffer = ctx.createBuffer(2, length, SR);
        for (const c of [0, 1])
          buffer.getChannelData(c).set(signal.map((v) => v * gain));
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        source.start();
        return source;
      },
      hear(node, k) {
        const split = ctx.createChannelSplitter(2);
        node.connect(split).connect(merge, 0, k);
      },
    });
    return ctx;
  });

/** L'impulsion est arrivée entière à `HIT + late` : la part tombée ailleurs. */
const stray = (x: Float32Array | undefined, late: number): number => {
  if (x === undefined) throw new Error("canal absent");
  const peak = Math.abs(x[HIT + late] ?? 0);
  if (peak < 0.05) return Infinity;
  let rest = 0;
  x.forEach((v, i) => {
    if (i !== HIT + late) rest = Math.max(rest, Math.abs(v));
  });
  return rest / peak;
};
/** Une ligne à un nombre entier de trames, arrondie en flottants : l'écart relevé. */
const EXACT = 1e-4;
const db = (v: number): number => 20 * Math.log10(Math.max(v, 1e-9));

/** Un hasard qu'on rejoue. */
const dice = (seed: number): (() => number) => {
  let s = seed;
  return () => {
    s = (Math.imul(s, 1_103_515_245) + 12_345) & 0x7fff_ffff;
    return s / 0x8000_0000;
  };
};

describe("le son, à l'échantillon", () => {
  it("un limiteur sur une tranche, un groupe, le master : tout arrive ensemble, partout", async () => {
    const { LIMITER } = await loadDynamics();
    for (const where of ["a", "g", "master"]) {
      const x = await render(async ({ desk, node, hear }) => {
        desk.addGroup("g");
        const fx = desk.addAux("fx");
        for (const id of ["a", "b", "c"])
          desk.addChannel(id, { kind: "music", node: node(0.2) });
        const a = desk.channel("a");
        a?.assign("g", true);
        a?.assign("master", false);
        desk.channel("b")?.assign("g", true);
        a?.send("fx", { db: 0 });
        desk.channel("c")?.send("fx", { db: 0, pre: true });
        hear(fx.output, 2);
        await desk.inserts(where).add("lim", LIMITER);
        const at = (id: string) => Math.round(desk.delays.at(id) * SR);
        expect(at("master")).toBe(LIM);
        expect(at("fx")).toBe(where === "a" ? LIM : 0);
      });
      expect(stray(x[0], LIM)).toBeLessThan(EXACT);
      expect(stray(x[2], where === "a" ? LIM : 0)).toBeLessThan(EXACT);
    }
  });

  it.each(Array.from({ length: 24 }, (_, i) => i + 1))(
    "console tirée au hasard n° %i : chaque point de somme reçoit tout au même échantillon",
    async (seed) => {
      const late: Record<string, number> = {};
      const x = await render(async ({ desk, ctx, node, hear }) => {
        const roll = dice(seed * 7919);
        for (let i = 0; i < 5; i++) roll();
        const some = (p: number) => roll() < p;
        const points = ["g1", "g2"];
        for (const g of points) desk.addGroup(g);
        const fx = [desk.addAux("x1"), desk.addAux("x2")];
        const strips = ["a", "b", "c", "d", "e"];
        for (const id of strips) {
          const channel = desk.addChannel(id, {
            kind: "music",
            node: node(0.3),
          });
          for (const g of points) if (some(0.4)) channel.assign(g, true);
          if (some(0.4)) channel.assign("master", false);
          for (const { id: aux } of fx)
            if (some(0.5)) channel.send(aux, { db: 0, pre: some(0.5) });
        }
        // Le retour d'un auxiliaire, branché par l'application.
        const back = ctx.createGain();
        fx[0]?.output.connect(back);
        desk.addChannel("rev", { kind: "music", node: back });
        desk.delays.returnOf("rev", "x1");
        desk.addOutput("n1", {
          source: { from: "master", exclude: ["b"] },
          destination: { kind: "stream" },
        });
        const posed = [...strips, ...points, "x1", "x2", "rev", "master"];
        for (const id of posed)
          if (some(0.45))
            await desk
              .inserts(id)
              .add("l", lag(1 + Math.floor(roll() * 600)), { on: some(0.7) });
        for (const id of ["master", "x1", "x2", "g1", "g2", "n1"])
          late[id] = Math.round(desk.delays.at(id) * SR);
        const n1 = desk.graph.buses.find((b) => b.id === "n1");
        [...fx, ...desk.groups, ...(n1 === undefined ? [] : [n1])].forEach(
          (bus, k) => {
            hear(bus.output, 2 + k);
          },
        );
      });
      const order = ["x1", "x2", "g1", "g2", "n1"];
      expect(stray(x[0], late.master ?? 0)).toBeLessThan(EXACT);
      for (const [k, id] of order.entries()) {
        const heard = x[2 + k];
        // Un bus où rien n'entre est muet.
        if ((heard ?? []).some((v) => v !== 0))
          expect([id, stray(heard, late[id] ?? 0) < EXACT]).toEqual([id, true]);
      }
    },
  );

  it("le jumeau stéréo (écoute en 5.1) et l'écoute AFL d'un groupe suivent", async () => {
    let late = 0;
    const x = await render(async ({ desk, node, hear }) => {
      const g = desk.addGroup("g");
      for (const id of ["a", "b", "c"])
        desk.addChannel(id, { kind: "music", node: node(0.3) });
      desk.channel("a")?.assign("g", true);
      desk.channel("a")?.assign("master", false);
      desk.channel("b")?.assign("g", true);
      desk.channel("b")?.assign("master", false);
      await desk.inserts("a").add("l", lag(100));
      await desk.inserts("g").add("l", lag(249));
      await desk.inserts("master").add("l", lag(30));
      desk.soloGroup("g", true);
      desk.listen({ mode: "speakers", layout: "5.1" });
      late = Math.round(desk.delays.at("master") * SR);
      if (desk.master.twin === null || g.twin === null)
        throw new Error("jumeau attendu");
      hear(desk.master.twin.output, 7);
      hear(g.twin.output, 8);
      hear(desk.soloBus.output, 9);
    });
    expect(late).toBe(379);
    expect(stray(x[7], 379)).toBeLessThan(EXACT);
    expect(stray(x[8], 349)).toBeLessThan(EXACT);
    expect(stray(x[9], 349)).toBeLessThan(EXACT);
  });

  it("en direct, elle n'attend pas ; coupé, personne n'attend", async () => {
    const live = await render(async ({ desk, node, hear }) => {
      const me = desk.addAux("retour");
      desk.addChannel("mic", { kind: "voice", node: node() });
      desk.addChannel("film", { kind: "music", node: node() });
      desk.channel("film")?.assign("master", false);
      desk.channel("mic")?.send("retour", { db: 0, pre: true });
      desk.channel("film")?.send("retour", { db: 0 });
      await desk.inserts("film").add("l", lag(LIM));
      hear(me.output, 2);
      desk.delays.setLive("mic", true);
      expect(desk.delays.live).toEqual(["mic"]);
      expect(() => desk.delays.setLive("rien", true)).toThrow(/inconnu/u);
    });
    expect(Math.abs(live[2]?.[HIT] ?? 0)).toBeGreaterThan(0.3);
    expect(Math.abs(live[2]?.[HIT + LIM] ?? 0)).toBeGreaterThan(0.3);
    const off = await render(async ({ desk, node }) => {
      desk.delays.enable(false);
      for (const id of ["a", "b"])
        desk.addChannel(id, { kind: "music", node: node(0.3) });
      await desk.inserts("a").add("l", lag(LIM));
      expect(desk.delays.at("master")).toBeCloseTo(LIM / SR, 9);
    });
    expect(Math.abs(off[0]?.[HIT] ?? 0)).toBeGreaterThan(0.1);
    expect(Math.abs(off[0]?.[HIT + LIM] ?? 0)).toBeGreaterThan(0.1);
  });
});

describe("le son pendant qu'on change", () => {
  const LONG = 6 * SR;
  const noise = ((): Float32Array => {
    const roll = dice(5);
    return Float32Array.from({ length: LONG }, () => roll() * 0.6 - 0.3);
  })();
  const peak = (x: Float32Array | undefined, from = 0, to = LONG): number =>
    (x ?? new Float32Array([1]))
      .subarray(from, to)
      .reduce((m, v) => Math.max(m, Math.abs(v)), 0);
  /** Deux chemins égaux, un inversé : ce qui reste à la sortie. */
  const residue = (
    act: (tools: Tools) => void | Promise<void>,
    x = noise,
  ): Promise<Float32Array[]> =>
    render(async (tools) => {
      const { desk, node } = tools;
      desk.addGroup("g");
      desk.addChannel("plus", { kind: "music", node: node(1, x) });
      desk.addChannel("minus", { kind: "music", node: node(-1, x) });
      desk.channel("minus")?.assign("g", true);
      desk.channel("minus")?.assign("master", false);
      await act(tools);
    }, LONG);

  it.each(["plus", "g", "master"])(
    "annulation, limiteur de la lib sur %s dès le départ : le bruit de calcul",
    async (where) => {
      const { LIMITER } = await loadDynamics();
      const x = await residue(async ({ desk }) => {
        await desk.inserts(where).add("lim", LIMITER);
      });
      console.info(
        `annulation, ${where} : ${db(peak(x[0], 9600)).toFixed(1)} dB`,
      );
      expect(db(peak(x[0], 9600))).toBeLessThan(-80);
    },
  );

  it("posé, contourné, remis, déplacé, retiré en marche : l'annulation tient à chaque instant", async () => {
    // Un sinus : l'annulation y mesure l'écart entre les chemins ; le bruit
    // mesurerait aussi l'aigu qu'une ligne en mouvement adoucit.
    const tone = sine(1000, -6, 6, SR);
    let end = 1;
    const x = await residue(({ desk, at }) => {
      const rack = desk.inserts("plus");
      at(0.3, async () => {
        await rack.add("l", lag(LIM));
        await rack.add("k", lag(100));
      });
      at(3, () => {
        rack.list[0]?.enable(false);
      });
      at(3.4, () => {
        rack.list[0]?.enable(true);
      });
      at(3.8, () => {
        rack.move("l", 1);
      });
      at(4.4, () => {
        rack.remove("l");
        rack.remove("k");
      });
      at(5.9, () => {
        end = desk.delays.at("master");
      });
    }, tone);
    console.info(
      `annulation pendant les gestes : ${db(peak(x[0]) / 0.5).toFixed(1)} dB`,
    );
    expect(db(peak(x[0]) / 0.5)).toBeLessThan(-55);
    expect(end).toBe(0);
  });

  it("ni clic, ni peigne : la dérivée seconde et le niveau tiennent (D5)", async () => {
    for (const hz of [96.4, 289, 1000]) {
      const tone = sine(hz, -8, 6, SR);
      const x = await render(({ desk, node, at }) => {
        for (const id of ["a", "b"])
          desk.addChannel(id, { kind: "music", node: node(0.5, tone) });
        at(0.3, async () => {
          await desk.inserts("a").add("l", lag(LIM));
        });
        at(3, () => {
          desk.inserts("a").remove("l");
        });
      }, LONG);
      const out = x[0] ?? new Float32Array(LONG);
      const kink = (s: Float32Array): number => {
        let m = 0;
        for (let i = 100; i < LONG - 4800; i++)
          m = Math.max(
            m,
            Math.abs((s[i] ?? 0) - 2 * (s[i - 1] ?? 0) + (s[i - 2] ?? 0)),
          );
        return m;
      };
      const top = peak(tone);
      let low = Infinity;
      const w = Math.ceil(SR / hz);
      for (let i = 4800; i < LONG - 4800; i += w)
        low = Math.min(low, peak(out, i, i + w) / top);
      console.info(
        `${String(hz)} Hz : clic × ${(kink(out) / kink(tone)).toFixed(2)}, creux ${db(low).toFixed(2)} dB`,
      );
      expect(kink(out) / kink(tone)).toBeLessThan(1.44);
      expect(db(low)).toBeGreaterThan(-0.5);
    }
  });
});

describe("les refus", () => {
  it("au-delà de la borne : refusé par un code, rien n'est posé, tout est rendu", async () => {
    const ctx = new OfflineAudioContext(2, SR, SR);
    const desk = createConsole(createAudioGraph(ctx));
    desk.addChannel("a", { kind: "music", node: ctx.createGain() });
    const half = Math.round((INSERT_DELAY_MAX_S * SR) / 2);
    const closes = { n: 0 };
    await desk.inserts("a").add("x", lag(half));
    await desk.inserts("master").add("y", lag(half));
    await expect(
      desk.inserts("a").add("z", lag(1, closes)),
    ).rejects.toMatchObject({ reason: "delay" });
    expect(closes.n).toBe(1);
    expect(desk.inserts("a").list.map((s) => s.id)).toEqual(["x"]);
    expect(desk.delays.at("master")).toBeCloseTo(INSERT_DELAY_MAX_S, 9);
  });

  it("rien ne retarde : pas une ligne à retard dans le graphe", async () => {
    const ctx = new OfflineAudioContext(2, SR, SR);
    const made = vi.spyOn(ctx, "createDelay");
    const desk = createConsole(createAudioGraph(ctx));
    desk.addChannel("a", { kind: "music", node: ctx.createGain() });
    await desk.inserts("a").add("x", lag(0));
    // Celle du pilote lui-même.
    expect(made).toHaveBeenCalledTimes(1);
    expect(desk.delays.at("master")).toBe(0);
  });
});
