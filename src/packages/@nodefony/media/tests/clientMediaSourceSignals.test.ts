/**
 * Les signaux de réglage comme sources (ADR `0034-media-contrat.md`, D19 et D26) :
 * la mire, le PLUGE, les bruits — au rendu réel, sous Node
 * (`node-web-audio-api`), et par le banc de conformité des pilotes.
 */
import { AudioBufferSourceNode, OfflineAudioContext } from "node-web-audio-api";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  barsDriver,
  createSources,
  noiseDriver,
  plugeDriver,
} from "../src/web/sources/index";
import type { SourcesHost } from "../src/web/sources/index";
import { renderScene } from "./offlineRender";
import { driverFaults } from "./sourceDriver";

const SR = 48_000;
const at = (t: number): number => Math.round(t * SR);
const hostOf = (context: BaseAudioContext): SourcesHost => ({
  context,
  element: () => {
    throw new Error("aucun élément ici");
  },
  input: () => {
    throw new Error("aucun flux ici");
  },
});
const drivers = {
  bars: barsDriver(),
  pluge: plugeDriver(),
  noise: noiseDriver(),
};
const peak = (a: Float32Array): number =>
  a.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const rms = (a: Float32Array): number =>
  Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length);
const maxStep = (a: Float32Array): number => {
  let m = 0;
  for (let i = 1; i < a.length; i++)
    m = Math.max(m, Math.abs((a[i] ?? 0) - (a[i - 1] ?? 0)));
  return m;
};

describe("les signaux de réglage : conformité", () => {
  const host = hostOf(new OfflineAudioContext(2, 128, SR));
  it("la mire, le PLUGE et le bruit tiennent le contrat d'un pilote, 200 cycles", async () => {
    const cycles = { cycles: 200 };
    expect(await driverFaults(barsDriver(), {}, host, cycles)).toEqual([]);
    expect(await driverFaults(plugeDriver(), {}, host, cycles)).toEqual([]);
    expect(await driverFaults(noiseDriver(), {}, host, cycles)).toEqual([]);
  });

  it("le banc mord : sourd au signal, place gardée, fermeture muette", async () => {
    const good = noiseDriver();
    await good.prepare();
    const never = { ...good, open: () => new Promise<never>(() => undefined) };
    const deaf = await driverFaults(never, {}, host, { ms: 20, cycles: 0 });
    expect(deaf).toEqual([
      "sourde au signal (code pas chargé)",
      "sourde au signal (code chargé)",
    ]);
    let left = 4;
    const greedy = {
      ...good,
      room: () => left,
      open: (...a: Parameters<typeof good.open>) => {
        left--;
        return good.open(...a);
      },
    };
    expect(await driverFaults(greedy, {}, host)).toContain(
      "fermée : la place n'est pas rendue",
    );
    const mute = {
      ...good,
      open: async (...a: Parameters<typeof good.open>) => ({
        ...(await good.open(...a)),
        onChange: () => () => undefined,
      }),
    };
    expect(await driverFaults(mute, {}, host)).toContain(
      "la fermeture n'est pas annoncée une fois, avant sa promesse",
    );
  });

  it("ne garde aucun son en marche : autant d'arrêts que de départs", async () => {
    const start = vi.spyOn(AudioBufferSourceNode.prototype, "start");
    const stop = vi.spyOn(AudioBufferSourceNode.prototype, "stop");
    try {
      const s = createSources(host, drivers);
      const bars = await s.types.bars.open({});
      await bars.tune({ sound: "blits" });
      await bars.tune({ sound: "ebu51" });
      const noise = await s.types.noise.open({});
      await noise.tune({ color: "white" });
      await s.close();
      expect(start).toHaveBeenCalledTimes(5);
      // Un son en fondu à la fermeture est arrêté deux fois : prévu, puis tout de suite.
      expect(new Set(stop.mock.contexts).size).toBe(5);
    } finally {
      vi.restoreAllMocks();
    }
  });
});

describe("la mire", () => {
  it("1 kHz à la crête R 68, la gauche coupée 0,25 s toutes les 3 s ; −20 dBFS en rampe", async () => {
    const [left = new Float32Array(1), right = new Float32Array(1)] =
      await renderScene(async (plan) => {
        const ctx = new OfflineAudioContext(2, at(4), SR);
        const s = createSources(hostOf(ctx), drivers);
        const bars = await s.types.bars.open({ label: "Mire 1" });
        expect(bars.label).toBe("Mire 1");
        bars.sound[0].node.connect(ctx.destination);
        plan(3.2, async () => {
          await bars.tune({ crest: 0.1 });
        });
        return ctx;
      });
    expect(peak(right.subarray(at(1), at(2)))).toBeCloseTo(0.125, 5);
    expect(peak(left.subarray(at(2.76), at(2.99)))).toBe(0);
    expect(peak(right.subarray(at(3.5), at(4)))).toBeCloseTo(0.1, 4);
    // Aucun saut : la pente d'un 1 kHz à 1/8, rien de plus.
    expect(maxStep(right)).toBeLessThan(0.0165);
  });

  it("même disposition : le NŒUD reste, le signal change en fondu ; autre disposition : un nœud neuf, et le fait `sound`", async () => {
    const ctx = new OfflineAudioContext(8, 128, SR);
    const { types } = createSources(hostOf(ctx), drivers);
    const bars = await types.bars.open({ settings: { sound: "blits" } });
    const facts: string[] = [];
    bars.onChange((fact) => facts.push(fact));
    const [{ node }] = bars.sound;
    await bars.tune({ sound: "ebu51" });
    expect(bars.sound[0].node).toBe(node);
    expect(facts).toEqual(["settings"]);
    await bars.tune({ sound: "ebu71" });
    expect(bars.sound[0].node).not.toBe(node);
    expect(bars.sound[0].layout).toBe("7.1");
    expect(facts).toEqual(["settings", "settings", "sound"]);
  });

  it("une autre allure : une autre image ; un réglage hors bornes est refusé et ne change RIEN", async () => {
    const ctx = new OfflineAudioContext(2, 128, SR);
    const { types } = createSources(hostOf(ctx), drivers);
    const bars = await types.bars.open({});
    const { image, sound, settings } = bars;
    for (const wrong of [
      { look: { gray1: 400 }, sound: "blits" },
      { crest: 2, sound: "blits" },
    ] as const)
      await expect(bars.tune(wrong)).rejects.toMatchObject({
        reason: "option",
      });
    expect([bars.image, bars.sound, bars.settings]).toEqual([
      image,
      sound,
      settings,
    ]);
    await bars.tune({ look: { pattern: "ebu" } });
    expect(bars.image.mixer).not.toBe(image.mixer);
    await bars.close();
    expect(await bars.tune({ crest: 0.1 })).toBe("superseded");
  });
});

describe("le bruit", () => {
  it("−18 dBFS efficaces ; du rose au blanc sans trou", async () => {
    const [out = new Float32Array(1)] = await renderScene(async (plan) => {
      const ctx = new OfflineAudioContext(1, at(1), SR);
      const s = createSources(hostOf(ctx), drivers);
      const noise = await s.types.noise.open({});
      noise.sound[0].node.connect(ctx.destination);
      plan(0.5, async () => {
        await noise.tune({ color: "white" });
      });
      return ctx;
    });
    const db = (a: Float32Array): number => 20 * Math.log10(rms(a));
    expect(db(out.subarray(at(0.6)))).toBeGreaterThan(-18.5);
    expect(db(out.subarray(at(0.6)))).toBeLessThan(-17.5);
    expect(db(out.subarray(at(0.5), at(0.54)))).toBeGreaterThan(-24);
  });
});

describe("l'image d'un signal, pour un écran", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  it("faite au premier abonné, partagée, rendue au dernier ; rien sans écran", async () => {
    let made = 0;
    let open = 0;
    class FakeFrame {
      constructor() {
        made++;
        open++;
      }
      clone(): FakeFrame {
        const copy = new FakeFrame();
        made--;
        return copy;
      }
      close(): void {
        open--;
      }
    }
    vi.stubGlobal("VideoFrame", FakeFrame);
    const ctx = new OfflineAudioContext(2, 128, SR);
    const { types } = createSources(hostOf(ctx), drivers);
    const pluge = await types.pluge.open({});
    expect(pluge.sound).toBeNull();
    const { screen } = pluge.image;
    if (screen.kind !== "feed") throw new Error("un flux attendu");
    expect(made).toBe(0);
    const seen = vi.fn((frame: VideoFrame) => {
      frame.close();
    });
    const offs = [
      screen.feed.subscribe(seen),
      screen.feed.subscribe((f) => {
        seen(f);
      }),
    ];
    await vi.waitFor(() => {
      expect(seen).toHaveBeenCalledTimes(2);
    });
    // UNE image faite, pour deux écrans (le générateur en tient deux poignées).
    expect([made, open]).toEqual([1, 2]);
    for (const off of offs) off();
    await vi.waitFor(() => {
      expect(open).toBe(0);
    });
    // Un écran qui reste abonné à la fermeture : tout est rendu quand même.
    screen.feed.subscribe(seen);
    await vi.waitFor(() => {
      expect(made).toBe(2);
    });
    await pluge.close();
    await vi.waitFor(() => {
      expect(open).toBe(0);
    });
  });
});
