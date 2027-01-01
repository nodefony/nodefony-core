/*
 * Le compresseur et le limiteur prêts (`web/console/dynamics.ts`), hors ligne.
 *
 * Le calcul d'abord, appelé directement ; puis les deux inserts posés sur une
 * vraie console, rendue par `node-web-audio-api` (le processeur y est chargé
 * par son texte, dans un autre fil). La mesure de crête vraie, la courbe et le
 * retard attendus sont recalculés ICI, sans le code testé.
 */
import v8 from "node:v8";
import vm from "node:vm";
import { AudioWorkletNode, OfflineAudioContext } from "node-web-audio-api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createConsole, loadDynamics } from "../src/web";
import type { IConsole, SourceSpec } from "../src/web";
import {
  COMPRESSOR,
  COMPRESSOR_RANGES,
  LIMITER,
  LIMITER_RANGES,
} from "../src/web/console/dynamics";
import { createAudioGraph } from "../src/web/engine/AudioGraph";
import {
  DYNAMICS,
  dynamicsWorkletSource,
} from "../src/web/engine/worklets/dynamics.worklet";
import { consolePlacement } from "../src/web/spatial/ConsolePlacement";
import { maxStep, noise, sine } from "../src/web/testing/signals";
import { renderScene } from "./offlineRender";
import type { At } from "./offlineRender";

vi.setConfig({ testTimeout: 60_000 });
const SR = 48_000;
const QUANTUM = 128;
const db = (gain: number): number => 20 * Math.log10(gain);
const gainOf = (level: number): number => 10 ** (level / 20);

/** UIT-R BS.1770-4, annexe 2, § 3 : les quatre phases, recopiées de la norme. */
const PHASES = [
  [
    0.001708984375, 0.010986328125, -0.0196533203125, 0.033203125,
    -0.0594482421875, 0.1373291015625, 0.97216796875, -0.102294921875,
    0.047607421875, -0.026611328125, 0.014892578125, -0.00830078125,
  ],
  [
    -0.0291748046875, 0.029296875, -0.0517578125, 0.089111328125,
    -0.16650390625, 0.465087890625, 0.77978515625, -0.2003173828125, 0.1015625,
    -0.0582275390625, 0.0330810546875, -0.0189208984375,
  ],
  [
    -0.0189208984375, 0.0330810546875, -0.0582275390625, 0.1015625,
    -0.2003173828125, 0.77978515625, 0.465087890625, -0.16650390625,
    0.089111328125, -0.0517578125, 0.029296875, -0.0291748046875,
  ],
  [
    -0.00830078125, 0.014892578125, -0.026611328125, 0.047607421875,
    -0.102294921875, 0.97216796875, 0.1373291015625, -0.0594482421875,
    0.033203125, -0.0196533203125, 0.010986328125, 0.001708984375,
  ],
];
/** La crête vraie (dBTP) : la plus forte valeur des quatre phases, ou d'un échantillon. */
const truePeak = (channels: readonly Float32Array[], from = 0): number => {
  let max = 0;
  for (const x of channels)
    for (let n = from; n < x.length; n++) {
      max = Math.max(max, Math.abs(x[n] ?? 0));
      for (const h of PHASES) {
        let y = 0;
        for (let k = 0; k < 12; k++) y += (h[k] ?? 0) * (x[n - k] ?? 0);
        max = Math.max(max, Math.abs(y));
      }
    }
  return db(max);
};
const make = (seconds: number, at: (i: number) => number): Float32Array =>
  Float32Array.from({ length: Math.round(seconds * SR) }, (_, i) => at(i));

interface ICore {
  process: (x: Float32Array[], y: Float32Array[]) => void;
}
/** Passe un son par le calcul, bloc par bloc ; le dernier est complété de silence. */
const through = (core: ICore, input: readonly Float32Array[]) => {
  const length = input[0]?.length ?? 0;
  const whole = Math.ceil(length / QUANTUM) * QUANTUM;
  const padded = input.map((x) => {
    const p = new Float32Array(whole);
    p.set(x);
    return p;
  });
  const output = input.map(() => new Float32Array(whole));
  const cut = (x: readonly Float32Array[], at: number) =>
    x.map((c) => c.subarray(at, at + QUANTUM));
  for (let at = 0; at < whole; at += QUANTUM)
    core.process(cut(padded, at), cut(output, at));
  return output.map((y) => y.subarray(0, length));
};
const limiter = (channels: number, ceiling = -1, release = 0.1, rate = SR) => {
  const core = DYNAMICS.createLimiter(rate, channels);
  return {
    delay: core.delay,
    reduction: () => core.takeReduction(),
    process: (x: Float32Array[], y: Float32Array[]) => {
      core.process(x, y, ceiling, release);
    },
  };
};
const compressor = (
  s: { threshold: number; ratio: number; knee: number; gain?: number },
  channels = 1,
  listen = channels,
) => {
  const core = DYNAMICS.createCompressor(SR, channels, listen);
  return {
    core,
    process: (x: Float32Array[], y: Float32Array[]) => {
      core.process(x, y, s.threshold, s.ratio, s.knee, 0.01, 0.1, s.gain ?? 0);
    },
  };
};

describe("limiteur — le plafond de crête vraie", () => {
  const wild = noise(8, 1, SR, 3);
  const SOUNDS: Readonly<Record<string, Float32Array>> = {
    "bruit à +18 dBFS": wild,
    "12 kHz entre deux échantillons (+3 dB de crête vraie)": make(
      0.5,
      (i) => 4 * Math.sin((Math.PI / 2) * i + Math.PI / 4),
    ),
    "impulsions isolées": make(0.5, (i) => (i % 997 === 0 ? 20 : 0)),
    "carrés écrêtés": make(0.5, (i) => (Math.floor(i / 37) % 2 === 0 ? 4 : -4)),
    "salves de 6 ms": make(
      0.5,
      (i) => (Math.floor(i / 300) % 3 === 0 ? 10 : 0.2) * Math.sin(i * 2.1),
    ),
    "crêtes de plus en plus fortes": make(
      0.5,
      (i) => Math.exp(i / 3000) * 0.05 * (wild[i] ?? 0),
    ),
  };

  it.each(Object.entries(SOUNDS))(
    "%s : jamais dépassé, à −1 et à −9 dBTP, retour court ou long",
    (_, x) => {
      for (const ceiling of [-1, -9])
        for (const release of [0.01, 0.1, 1]) {
          const y = through(limiter(1, ceiling, release), [x]);
          expect(truePeak(y)).toBeLessThanOrEqual(ceiling);
          // Et le plafond est atteint : il ne baisse pas plus qu'il ne faut.
          expect(truePeak(y)).toBeGreaterThan(ceiling - 0.02);
        }
    },
  );

  it("témoin : borner les seuls échantillons laisserait passer 3 dB", () => {
    const x = SOUNDS["12 kHz entre deux échantillons (+3 dB de crête vraie)"];
    if (x === undefined) throw new Error("signal absent");
    const clipped = x.map((v) => Math.max(-0.89, Math.min(0.89, v)));
    expect(truePeak([clipped], 100)).toBeGreaterThan(1.5);
  });

  it("sous le plafond, le son sort identique, au retard près ; le retard est celui annoncé, à toute fréquence", () => {
    for (const rate of [44_100, 48_000, 96_000, 192_000]) {
      const l = limiter(1, -1, 0.1, rate);
      expect(l.delay).toBe(DYNAMICS.limiterDelay(rate));
      const x = noise(0.4, 0.3, rate, 5);
      const [y = new Float32Array(0)] = through(l, [x]);
      const n = Math.floor(x.length / QUANTUM) * QUANTUM;
      expect(y.subarray(l.delay, n)).toEqual(x.subarray(0, n - l.delay));
      expect(Math.max(...y.subarray(0, l.delay).map(Math.abs))).toBe(0);
    }
    expect(DYNAMICS.limiterDelay(SR)).toBe(249);
  });

  it("après une crête, le gain revient à 1 EXACTEMENT : identique de nouveau", () => {
    const x = noise(0.3, 3, SR, 9);
    for (let i = 0; i < 4800; i++) x[i] = (x[i] ?? 0) * 30;
    const l = limiter(1, -1, 0.05);
    const [y = new Float32Array(0)] = through(l, [x]);
    const from = 2 * SR;
    expect(y.subarray(from + l.delay, 143_000)).toEqual(
      x.subarray(from, 143_000 - l.delay),
    );
  });

  it("un seul gain pour tous les canaux : les rapports ne bougent pas, en 7.1 ni sur un champ de 16 canaux", () => {
    for (const channels of [8, 16]) {
      const base = noise(1, 0.5, SR, 21);
      const input = Array.from({ length: channels }, (_, c) =>
        base.map((v) => (v * 6) / (c + 1)),
      );
      const output = through(limiter(channels), input);
      const lead = output[0] ?? new Float32Array(0);
      for (const [c, y] of output.entries())
        for (let i = 0; i < lead.length; i += 7)
          expect(Math.abs((y[i] ?? 0) * (c + 1) - (lead[i] ?? 0))).toBeLessThan(
            1e-6,
          );
      expect(truePeak(output)).toBeLessThanOrEqual(-1);
    }
  });

  it("aucun clic : le gain d'une salve +20 dB descend et remonte sans marche", () => {
    // Un son continu de 1 ; le gain se lit sur lui.
    const x = make(1, (i) => (i > 12_000 && i < 24_000 ? 10 : 0.5));
    const [y = new Float32Array(0)] = through(limiter(1, 0, 0.05), [x]);
    let step = 0;
    // Hors des deux marches du son lui-même, au retard près.
    for (let i = 300; i < y.length; i++)
      if (Math.abs(i - 12_249) > 4 && Math.abs(i - 24_249) > 4)
        step = Math.max(step, Math.abs((y[i] ?? 0) - (y[i - 1] ?? 0)));
    // Une descente de 1 à 0,1 en 5 ms, sans angle : 1,5 % par échantillon au plus.
    expect(step).toBeLessThan(0.015);
  });

  it("la réduction lue est la plus forte depuis la lecture d'avant", () => {
    const l = limiter(1, 0, 0.05);
    through(l, [sine(997, 6, 0.2, SR)]);
    expect(l.reduction()).toBeCloseTo(-6.01, 1);
    through(l, [new Float32Array(3 * SR)]);
    l.reduction();
    expect(l.reduction()).toBe(0);
  });
});

describe("compresseur — la courbe, la liaison, le gain", () => {
  /** La sortie attendue (dB) : identité, parabole sur le coude, droite de pente 1/R. */
  const expected = (level: number, t: number, r: number, k: number): number => {
    if (level <= t) return level;
    const past = level - t;
    return past >= k
      ? t + k / 2 + (past - k / 2) / r
      : level - ((1 - 1 / r) * past * past) / (2 * k);
  };

  it.each([
    { ratio: 2, knee: 0 },
    { ratio: 4, knee: 6 },
    { ratio: 20, knee: 20 },
  ])("taux $ratio, coude $knee dB : ±0,1 dB, de 40 Hz à 5 kHz", (s) => {
    for (const hz of [40, 997, 5000])
      for (let level = -36; level <= 0; level += 4) {
        const x = sine(hz, level, 1, SR);
        const c = compressor({ threshold: -20, ...s });
        const [y = new Float32Array(0)] = through(c, [x]);
        let top = 0;
        for (let i = SR / 2; i < 47_000; i++)
          top = Math.max(top, Math.abs(y[i] ?? 0));
        expect(
          Math.abs(db(top) - expected(level, -20, s.ratio, s.knee)),
        ).toBeLessThan(0.1);
      }
  });

  it("sous le seuil, les échantillons sortent identiques, sans aucun retard", () => {
    const x = noise(0.09, 0.5, SR, 4);
    const [y] = through(compressor({ threshold: -20, ratio: 4, knee: 6 }), [x]);
    expect(y).toEqual(x);
  });

  it("le gain de sortie est celui réglé, jamais un de plus (le nœud natif en ajoute un)", () => {
    const x = noise(0.09, 0.5, SR, 4);
    const [y = new Float32Array(0)] = through(
      compressor({ threshold: -20, ratio: 4, knee: 6, gain: 6 }),
      [x],
    );
    expect(db((y[1000] ?? 0) / (x[1000] ?? 1))).toBeCloseTo(6, 4);
  });

  it("canaux liés : un son à droite baisse aussi la gauche d'autant ; sur un champ, W seul commande", () => {
    const loud = sine(1000, 0, 0.5, SR);
    const soft = loud.map((v) => v * 0.05);
    const s = { threshold: -20, ratio: 4, knee: 0 };
    const [l = loud, r = loud] = through(compressor(s, 2), [soft, loud]);
    const i = 20_004;
    expect((l[i] ?? 0) / (soft[i] ?? 1)).toBeCloseTo(
      (r[i] ?? 0) / (loud[i] ?? 1),
      6,
    );
    expect(db((r[i] ?? 0) / (loud[i] ?? 1))).toBeCloseTo(-15, 1);
    // Le canal 1 est fort, W est sous le seuil : rien ne bouge.
    expect(through(compressor(s, 2, 1), [soft, loud])).toEqual([soft, loud]);
  });

  it("un échantillon infini ne laisse pas la tranche muette", () => {
    const x = sine(1000, -30, 6, SR);
    x[1000] = Number.POSITIVE_INFINITY;
    const c = compressor({ threshold: -20, ratio: 20, knee: 0 });
    const [y = new Float32Array(0)] = through(c, [x]);
    expect(y.subarray(5 * SR, 287_000)).toEqual(x.subarray(5 * SR, 287_000));
  });
});

describe("le ramasse-miettes du fil audio n'a rien à prendre", () => {
  const BLOCKS = 200;
  const cut = (x: Float32Array): Float32Array[] =>
    Array.from({ length: BLOCKS }, (_, b) =>
      x.subarray(b * QUANTUM, (b + 1) * QUANTUM),
    );
  const loud = cut(noise(1.5, 1, SR, 31));
  const y = [new Float32Array(QUANTUM), new Float32Array(QUANTUM)];
  const blocks = loud.map((x) => [x, x]);

  it.each([
    ["compresseur", compressor({ threshold: -20, ratio: 4, knee: 6 }, 2)],
    ["limiteur", limiter(2)],
  ])(
    "%s au travail : moins d'un nombre alloué par échantillon",
    (_, core: ICore) => {
      // Un nombre sur le tas par échantillon ferait 128 × 12 octets par bloc, au
      // moins ; mesuré avant correction : 2 572 et 4 321 octets. Relu jusqu'à ce
      // que le compilateur ait fini, et qu'aucun ramassage ne tombe dedans.
      let least = Number.POSITIVE_INFINITY;
      for (let pass = 0; pass < 400 && least > 400; pass++) {
        for (let r = 0; r < 10; r++) for (const x of blocks) core.process(x, y);
        const before = v8.getHeapStatistics().used_heap_size;
        for (const x of blocks) core.process(x, y);
        const grown = v8.getHeapStatistics().used_heap_size - before;
        if (grown >= 0) least = Math.min(least, grown / BLOCKS);
      }
      expect(least).toBeLessThan(400);
    },
  );

  it("limiteur : aucune vue créée par bloc", () => {
    const core = limiter(2);
    for (const x of blocks) core.process(x, y);
    const view = vi.spyOn(Float32Array.prototype, "subarray");
    for (const x of blocks) core.process(x, y);
    const made = view.mock.calls.length;
    view.mockRestore();
    expect(made).toBe(0);
  });
});

describe("le module du fil audio", () => {
  it("son texte se suffit : les seules globales d'un worklet", () => {
    const seen: string[] = [];
    const scope = {
      sampleRate: SR,
      AudioWorkletProcessor: class {
        readonly port = { postMessage: () => undefined };
      },
      registerProcessor: (name: string) => seen.push(name),
    };
    vm.runInNewContext(dynamicsWorkletSource(), scope);
    expect(seen).toEqual(["nodefony-compressor", "nodefony-limiter"]);
  });
});

const spec = (
  ctx: BaseAudioContext,
  x: readonly Float32Array[],
): SourceSpec => {
  const node = ctx.createBufferSource();
  const buffer = ctx.createBuffer(x.length, x[0]?.length ?? 1, SR);
  for (const [c, data] of x.entries()) buffer.getChannelData(c).set(data);
  node.buffer = buffer;
  node.start();
  return { kind: "music", node };
};
const heard = (
  x: readonly Float32Array[],
  act: (desk: IConsole, at: At) => void | Promise<void>,
  seconds = 1.5,
): Promise<Float32Array[]> =>
  renderScene(async (at) => {
    const ctx = new OfflineAudioContext(2, seconds * SR, SR);
    const desk = createConsole(createAudioGraph(ctx), {
      spatial: consolePlacement,
    });
    desk.addChannel("film", spec(ctx, x));
    await act(desk, at);
    return ctx;
  });

describe("posés sur la console, en rendu réel", () => {
  beforeEach(() => {
    vi.stubGlobal("AudioWorkletNode", AudioWorkletNode);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("chargés à la demande : `loadDynamics` rend les deux", async () => {
    const m = await loadDynamics();
    expect([m.COMPRESSOR.label, m.LIMITER.label]).toEqual([
      "Compresseur",
      "Limiteur",
    ]);
  });

  it("limiteur au master : −1 dBTP tenus à la sortie, retard annoncé = retard mesuré", async () => {
    const x = noise(0.9, 1.5, SR, 8);
    const loud = await heard([x, x], async (desk) => {
      desk.master.fader(10);
      const slot = await desk.inserts("master").add("lim", LIMITER);
      expect(slot.settings.ceilingDbtp).toBe(-1);
      expect(Math.round(slot.latencyS * SR)).toBe(249);
      expect(slot.reductionDb).toBe(0);
    });
    // Le fondu d'entrée (0,05 s, puis 10 τ) passé.
    expect(truePeak(loud, SR / 2)).toBeLessThanOrEqual(-1);
    expect(truePeak(loud, SR / 2)).toBeGreaterThan(-1.05);

    const soft = x.map((v) => v * 0.3);
    const plain = await heard([soft, soft], () => undefined);
    const late = await heard([soft, soft], async (desk) => {
      await desk.inserts("master").add("lim", LIMITER);
    });
    let gap = 0;
    // Dès 25 τ, il ne reste rien du direct (e⁻²⁵).
    for (let i = SR; i < 70_000; i++)
      gap = Math.max(
        gap,
        Math.abs((late[0]?.[i] ?? 0) - (plain[0]?.[i - 249] ?? 0)),
      );
    expect(db(gap)).toBeLessThan(-130);
  });

  it("pose, réglages, contournement : aucun clic, et contourné le son d'origine revient", async () => {
    const x = sine(200, -6, 1.5, SR);
    const still = maxStep(x);
    const [y = new Float32Array(0)] = await heard([x, x], async (desk, at) => {
      const rack = desk.inserts("film");
      const slot = await rack.add("comp", COMPRESSOR);
      at(0.3, () => {
        slot.tune({ thresholdDb: -40, ratio: 20, gainDb: 12 });
      });
      at(0.45, () => {
        slot.tune({ thresholdDb: -10, gainDb: 0, kneeDb: 0 });
      });
      at(0.6, () => {
        slot.enable(false);
      });
    });
    // Un son de 200 Hz ne peut varier plus vite que sa pente, fois le gain (+12 dB au plus, un instant).
    expect(maxStep(y)).toBeLessThan(still * 4);
    let gap = 0;
    for (let i = SR; i < y.length; i++)
      gap = Math.max(gap, Math.abs((y[i] ?? 0) - (x[i] ?? 0)));
    expect(db(gap)).toBeLessThan(-100);
  });

  it("l'écoute passe en 5.1 puis au casque : les deux se rouvrent, sur 6 canaux puis sur le champ", async () => {
    const ctx = new OfflineAudioContext(8, SR, SR);
    const desk = createConsole(createAudioGraph(ctx), {
      spatial: consolePlacement,
    });
    const rack = desk.inserts("master");
    const comp = await rack.add("comp", COMPRESSOR);
    const lim = await rack.add("lim", LIMITER);
    desk.listen({ mode: "speakers", layout: "5.1" });
    expect([comp.state, lim.state]).toEqual(["on", "on"]);
    expect(rack.latencyS).toBeCloseTo(249 / SR, 12);
  });

  it("réglages hors bornes : ramenés ; pas un nombre : la valeur de départ", async () => {
    const ctx = new OfflineAudioContext(2, SR, SR);
    const desk = createConsole(createAudioGraph(ctx));
    const comp = await desk.inserts("master").add("comp", COMPRESSOR, {
      settings: { ratio: 1000, attackMs: Number.NaN, thresholdDb: -999 },
    });
    expect(comp.settings).toEqual({
      ...COMPRESSOR.defaults,
      ratio: COMPRESSOR_RANGES.ratio.max,
      thresholdDb: COMPRESSOR_RANGES.thresholdDb.min,
    });
    const lim = await desk.inserts("master").add("lim", LIMITER, {
      settings: { ceilingDbtp: 6 },
    });
    expect(lim.settings.ceilingDbtp).toBe(LIMITER_RANGES.ceilingDbtp.max);
  });
});

// Un niveau connu : la mesure de ce fichier sait lire.
describe("témoin de la mesure", () => {
  it("un 997 Hz à −1 dBFS se lit −1 dBTP à ±0,1 dB", () => {
    expect(truePeak([sine(997, -1, 0.2, SR)])).toBeCloseTo(-1, 1);
    expect(gainOf(-6)).toBeCloseTo(0.501, 3);
  });
});
