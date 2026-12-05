/**
 * POC — la tranche WebAssembly (Rust, `app/frontend/wasm/strip/`) rend le
 * MÊME son que la tranche native : mêmes réglages, mêmes rampes, rendus hors
 * ligne par `node-web-audio-api`, comparés échantillon par échantillon sur
 * les trois points de sortie (PRÉ, POST, SORTIE).
 */
import { readFileSync } from "node:fs";
import { AudioWorkletNode, OfflineAudioContext } from "node-web-audio-api";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createChannelStrip } from "../src/web/console/ChannelStrip";
import type { IChannelStrip } from "../src/web/console/ChannelStrip";
import { createStripBank } from "../src/web/console/WasmChannelStrip";
import type { IStripBank } from "../src/web/console/WasmChannelStrip";

const SR = 48000;
const WASM = (() => {
  const b = readFileSync(
    new URL("../../wasm/strip/strip.wasm", import.meta.url),
  );
  return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength);
})();

/** Bruit pseudo-aléatoire reproductible, G et D différents. */
function noise(seconds: number, seed: number): Float32Array {
  const out = new Float32Array(Math.round(seconds * SR));
  let x = seed;
  for (let i = 0; i < out.length; i++) {
    x = (x * 1_664_525 + 1_013_904_223) >>> 0;
    out[i] = (x / 2 ** 32) * 1.2 - 0.6;
  }
  return out;
}

type Tap = "preFader" | "postFader" | "output";
type Build = (ctx: BaseAudioContext) => Promise<IChannelStrip>;
type Script = (
  strip: IChannelStrip,
  at: (t: number, f: () => void) => void,
) => void;

/**
 * Rend `seconds` de bruit stéréo à travers une tranche, mesuré sur `tap`.
 * `node-web-audio-api` rejette `suspend()` environ une fois sur mille (panique
 * Rust, défaut connu, cf. MIGRATION.md) : la scène est alors refaite.
 */
async function render(
  build: Build,
  tap: Tap,
  script: Script,
  seconds = 1,
): Promise<Float32Array[]> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await renderOnce(build, tap, script, seconds);
    } catch (e) {
      if (attempt >= 3) throw e;
    }
  }
}

/** La banque de tranches WebAssembly de chaque contexte de test. */
const banks = new Map<BaseAudioContext, IStripBank>();

/**
 * Attend que les processeurs de la banque de ce contexte aient traité les
 * réglages déjà postés (un port garde l'ordre : leur réponse vient après
 * eux). Rien à attendre pour la tranche native, dont les `AudioParam` sont
 * synchrones.
 */
async function settled(ctx: BaseAudioContext): Promise<void> {
  const nodes = banks.get(ctx)?.nodes ?? [];
  await Promise.all(
    nodes.map(
      (node) =>
        new Promise<void>((resolve, reject) => {
          const port = node.port;
          const timer = setTimeout(() => {
            reject(new Error("le processeur n'a pas répondu"));
          }, 5000);
          port.addEventListener(
            "message",
            function done(e: MessageEvent<unknown>) {
              const v = e.data;
              if (typeof v === "object" && v !== null && "retunes" in v) {
                port.removeEventListener("message", done);
                clearTimeout(timer);
                resolve();
              }
            },
          );
          port.start();
          port.postMessage("stats");
        }),
    ),
  );
}

async function renderOnce(
  build: Build,
  tap: Tap,
  script: Script,
  seconds: number,
): Promise<Float32Array[]> {
  const ctx = new OfflineAudioContext(2, Math.round(seconds * SR), SR);
  const buffer = ctx.createBuffer(2, Math.round(seconds * SR), SR);
  buffer.getChannelData(0).set(noise(seconds, 1));
  buffer.getChannelData(1).set(noise(seconds, 2));
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  const strip = await build(ctx);
  src.connect(strip.input);
  strip[tap].connect(ctx.destination);
  src.start();
  const pending: Promise<void>[] = [];
  script(strip, (t, f) => {
    pending.push(
      ctx.suspend(t).then(async () => {
        f();
        await settled(ctx);
        return ctx.resume();
      }),
    );
  });
  await settled(ctx);
  const rendered = await ctx.startRendering();
  await Promise.all(pending);
  return [
    rendered.getChannelData(0).slice(),
    rendered.getChannelData(1).slice(),
  ];
}

const native: Build = (ctx) =>
  Promise.resolve(
    createChannelStrip(ctx, "music", { faderMinDb: -60, faderMaxDb: 10 }),
  );
const wasm: Build = async (ctx) => {
  let bank = banks.get(ctx);
  if (bank === undefined) {
    bank = await createStripBank(ctx, WASM);
    banks.set(ctx, bank);
  }
  return bank.create(ctx, "music", { faderMinDb: -60, faderMaxDb: 10 });
};

const maxDiff = (a: Float32Array[], b: Float32Array[]) => {
  let m = 0;
  for (let c = 0; c < 2; c++) {
    const x = a[c] ?? new Float32Array(0);
    const y = b[c] ?? new Float32Array(0);
    for (let i = 0; i < x.length; i++)
      m = Math.max(m, Math.abs((x[i] ?? 0) - (y[i] ?? 0)));
  }
  return m;
};
const peak = (a: Float32Array[]) =>
  a.reduce((m, ch) => ch.reduce((p, v) => Math.max(p, Math.abs(v)), m), 0);

describe("POC — tranche WebAssembly contre tranche native (rendu réel)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("au neutre, la tranche WebAssembly rend l'entrée", async () => {
    vi.stubGlobal("AudioWorkletNode", AudioWorkletNode);
    const a = await render(native, "output", () => undefined);
    const b = await render(wasm, "output", () => undefined);
    expect(peak(a)).toBeGreaterThan(0.5);
    expect(maxDiff(a, b)).toBeLessThan(1e-5);
  });

  for (const tap of ["preFader", "postFader", "output"] as const)
    it(`tout réglé, rampes en cours de rendu : même son sur ${tap}`, async () => {
      vi.stubGlobal("AudioWorkletNode", AudioWorkletNode);
      const script: Script = (s, at) => {
        s.gain(3);
        s.eq({ lowDb: 6, midDb: -4, midHz: 2000, highDb: 5 });
        s.pan(0.4);
        s.lowCut(true);
        s.dialogue(true);
        s.fader(-3);
        s.trim(-2);
        at(0.4, () => {
          s.eq({ midHz: 400, highDb: -9 });
          s.pan(-0.7);
          s.mono(true);
        });
        at(0.7, () => {
          s.mute(true);
          s.lowCut(false);
        });
      };
      const a = await render(native, tap, script);
      const b = await render(wasm, tap, script);
      expect(peak(a)).toBeGreaterThan(0.05);
      expect(maxDiff(a, b)).toBeLessThan(1e-5);
    });
  it("trois tranches dans UNE instance du module : chacune garde son état", async () => {
    vi.stubGlobal("AudioWorkletNode", AudioWorkletNode);
    const settings: ((s: IChannelStrip) => void)[] = [
      (s) => {
        s.eq({ lowDb: 9, midHz: 300, midDb: 6 });
        s.pan(-0.8);
      },
      (s) => {
        s.lowCut(true);
        s.dialogue(true);
        s.pan(0.5);
      },
      (s) => {
        s.eq({ highDb: -8 });
        s.mono(true);
        s.fader(-6);
      },
    ];
    const mix = async (build: Build) => {
      const ctx = new OfflineAudioContext(2, SR / 2, SR);
      const strips: IChannelStrip[] = [];
      for (const [n, set] of settings.entries()) {
        const buffer = ctx.createBuffer(2, SR / 2, SR);
        buffer.getChannelData(0).set(noise(0.5, 10 + n));
        buffer.getChannelData(1).set(noise(0.5, 20 + n));
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        const strip = await build(ctx);
        set(strip);
        strips.push(strip);
        src.connect(strip.input);
        strip.output.connect(ctx.destination);
        src.start();
      }
      await settled(ctx);
      const out = await ctx.startRendering();
      return [out.getChannelData(0).slice(), out.getChannelData(1).slice()];
    };
    const a = await mix(native);
    const b = await mix(wasm);
    expect(peak(a)).toBeGreaterThan(0.1);
    expect(maxDiff(a, b)).toBeLessThan(1e-5);
  });
  it("douze tranches : deux nœuds de banque, toutes rendues", async () => {
    vi.stubGlobal("AudioWorkletNode", AudioWorkletNode);
    const mix = async (build: Build) => {
      const ctx = new OfflineAudioContext(2, SR / 4, SR);
      for (let n = 0; n < 12; n++) {
        const buffer = ctx.createBuffer(2, SR / 4, SR);
        buffer.getChannelData(0).set(noise(0.25, 30 + n));
        buffer.getChannelData(1).set(noise(0.25, 50 + n));
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        const strip = await build(ctx);
        strip.pan(n / 6 - 1);
        strip.eq({ lowDb: n - 6 });
        src.connect(strip.input);
        strip.output.connect(ctx.destination);
        src.start();
      }
      await settled(ctx);
      const out = await ctx.startRendering();
      return {
        out: [out.getChannelData(0).slice(), out.getChannelData(1).slice()],
        nodes: banks.get(ctx)?.nodes.length ?? 0,
      };
    };
    const a = await mix(native);
    const b = await mix(wasm);
    expect(b.nodes).toBe(2);
    expect(maxDiff(a.out, b.out)).toBeLessThan(1e-5);
  });

  it("une tranche retirée rend son emplacement, remis à neuf", async () => {
    vi.stubGlobal("AudioWorkletNode", AudioWorkletNode);
    const ctx = new OfflineAudioContext(2, SR / 4, SR);
    const first = await wasm(ctx);
    first.eq({ lowDb: 12 });
    first.mute(true);
    first.dispose?.();
    const second = await wasm(ctx);
    const buffer = ctx.createBuffer(2, SR / 4, SR);
    buffer.getChannelData(0).set(noise(0.25, 7));
    buffer.getChannelData(1).set(noise(0.25, 8));
    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(second.input);
    second.output.connect(ctx.destination);
    src.start();
    await settled(ctx);
    const out = await ctx.startRendering();
    // Même emplacement, un seul nœud ; la tranche neutre rend l'entrée.
    expect(banks.get(ctx)?.nodes.length).toBe(1);
    const rendered = [out.getChannelData(0), out.getChannelData(1)];
    expect(
      maxDiff(rendered, [buffer.getChannelData(0), buffer.getChannelData(1)]),
    ).toBeLessThan(1e-6);
  });
});
