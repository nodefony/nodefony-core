/*
 * Les inserts de la console (ADR `socle-et-kits.md`, § 3.2), en rendu réel
 * (`node-web-audio-api`) et jugés aux échantillons : l'identité quand rien
 * n'est posé ou que tout est contourné, l'entrée sans clic, la place dans la
 * chaîne, l'ordre, la chute, et les refus. Le temps réel (débranchement après
 * le fondu, AudioWorklet qui tombe) est au banc Chrome.
 */
import { OfflineAudioContext } from "node-web-audio-api";
import { describe, expect, it, vi } from "vitest";
import { MediaPolicyError } from "../src";
import { createChannelStrip, createConsole } from "../src/web";
import type {
  IConsole,
  IInsertDriver,
  IInsertPlace,
  SourceSpec,
} from "../src/web";
import { createAudioGraph } from "../src/web/engine/AudioGraph";
import { consolePlacement } from "../src/web/spatial/ConsolePlacement";
import { maxDifference, sine } from "../src/web/testing/signals";
import { renderScene } from "./offlineRender";
import type { At } from "./offlineRender";

vi.setConfig({ testTimeout: 30_000 });
const SR = 48_000;

interface ITrim {
  readonly gain: number;
}
/** Un gain : l'insert le plus simple. Il note ses places et ses fermetures. */
const trim = (
  opened: IInsertPlace[] = [],
  closes: string[] = [],
): IInsertDriver<ITrim> & { crash: (cause: unknown) => void } => {
  const runs = new Set<(cause: unknown) => void>();
  return {
    label: "Gain",
    defaults: { gain: 1 },
    clamp: (s) => ({ gain: Math.min(4, Math.max(0, s.gain)) }),
    crash: (cause) => {
      for (const run of runs) run(cause);
    },
    open: (place, settings) => {
      if (place.channels > 6) throw new Error("six canaux au plus");
      opened.push(place);
      const node = place.context.createGain();
      node.gain.value = settings.gain;
      return {
        input: node,
        output: node,
        latencyS: 0,
        tune: (s) => {
          node.gain.setTargetAtTime(s.gain, place.context.currentTime, 0.015);
        },
        onFail: (run) => {
          runs.add(run);
          return () => runs.delete(run);
        },
        close: () => {
          closes.push(String(settings.gain));
          node.disconnect();
        },
      };
    },
  };
};
/** Écrête à ±0,5 : son effet dépend du niveau qu'il reçoit, donc de sa place. */
const clip: IInsertDriver<object> = {
  label: "Écrêteur",
  defaults: {},
  open: ({ context }) => {
    const node = context.createWaveShaper();
    node.curve = new Float32Array([-0.5, -0.5, 0, 0.5, 0.5]);
    return {
      input: node,
      output: node,
      latencyS: 0,
      tune: () => undefined,
      close: () => {
        node.disconnect();
      },
    };
  },
};

const S = 1.2;
const X = sine(440, 20 * Math.log10(0.4), S, SR);
type Build = (
  desk: IConsole,
  at: At,
  ctx: OfflineAudioContext,
) => void | Promise<void>;
/** Une tranche `film` à 0,4 de crête, vers le master ; rend la gauche. */
const heard = async (
  build: Build,
  kind: SourceSpec["kind"] = "music",
): Promise<Float32Array> => {
  const [left] = await renderScene(async (at) => {
    const ctx = new OfflineAudioContext(2, S * SR, SR);
    const desk = createConsole(createAudioGraph(ctx));
    const buffer = ctx.createBuffer(2, X.length, SR);
    buffer.getChannelData(0).set(X);
    buffer.getChannelData(1).set(X);
    const node = ctx.createBufferSource();
    node.buffer = buffer;
    node.start();
    desk.addChannel("film", { kind, node });
    await build(desk, at, ctx);
    return ctx;
  });
  if (left === undefined) throw new Error("rien de rendu");
  return left;
};
const peak = (x: Float32Array, from: number, to: number): number =>
  x
    .subarray(Math.round(from * SR), Math.round(to * SR))
    .reduce((m, v) => Math.max(m, Math.abs(v)), 0);
/** La plus grande dérivée seconde : un clic s'y voit. */
const kink = (x: Float32Array, from: number, to: number): number => {
  let m = 0;
  for (let i = Math.round(from * SR) + 2; i < to * SR; i++)
    m = Math.max(
      m,
      Math.abs((x[i] ?? 0) - 2 * (x[i - 1] ?? 0) + (x[i - 2] ?? 0)),
    );
  return m;
};
const plain = heard(() => undefined);

describe("inserts — le son", () => {
  it.each(["film", "master"])(
    "%s : contourné, la sortie est l'entrée ; en service, il s'entend, et entre sans clic",
    async (where) => {
      const off = await heard(async (desk) => {
        await desk
          .inserts(where)
          .add("g", trim(), { settings: { gain: 0.5 }, on: false });
      });
      expect(maxDifference(off, await plain)).toBeLessThan(1e-6);
      const on = await heard((desk, at) => {
        at(0.4, async () => {
          await desk
            .inserts(where)
            .add("g", trim(), { settings: { gain: 0.5 } });
        });
      });
      expect(
        maxDifference(
          on.subarray(0, 0.4 * SR),
          (await plain).subarray(0, 0.4 * SR),
        ),
      ).toBeLessThan(1e-6);
      expect(peak(on, 0.3, 0.4)).toBeCloseTo(0.4, 3);
      expect(peak(on, 0.9, 1.1)).toBeCloseTo(0.2, 3);
      // Pas plus anguleux que le sinus lui-même.
      expect(kink(on, 0.35, 1.1)).toBeLessThan(
        kink(await plain, 0.35, 1.1) * 1.02,
      );
    },
  );

  it("sur une tranche : avant le fader, la balance et l'écoute PFL, après l'égaliseur — dans tous les ordres de pose", async () => {
    // L'écrêteur borne à 0,4 → inchangé ; +12 dB d'égaliseur avant lui, il borne.
    const scene = (order: readonly ("eq" | "pan" | "insert")[]) =>
      heard(async (desk) => {
        const film = desk.channel("film");
        for (const step of order)
          if (step === "eq") film?.eq({ midDb: 12, midHz: 440 });
          else if (step === "pan") film?.pan(-0.5);
          else await desk.inserts("film").add("c", clip);
        film?.fader(-20);
      });
    const all = await Promise.all([
      scene(["eq", "pan", "insert"]),
      scene(["insert", "eq", "pan"]),
      scene(["pan", "insert", "eq"]),
    ]);
    const reference = peak(all[0], 0.8, 1.1);
    for (const x of all) {
      // Écrêté à 0,5, puis −20 dB et la balance (gauche + un peu de droite).
      expect(peak(x, 0.8, 1.1)).toBeCloseTo(reference, 4);
      expect(peak(x, 0.8, 1.1)).toBeLessThan(0.5 * 0.1 * 1.75);
    }
  });

  it("sur le master : APRÈS le fader, il borne ce qui sort vraiment", async () => {
    const x = await heard(async (desk) => {
      desk.master.fader(6);
      await desk.inserts(desk.master.id).add("c", clip);
    });
    expect(peak(x, 0.8, 1.1)).toBeCloseTo(0.5, 3);
  });

  it("l'ordre compte : déplacé, le résultat change ; retiré, le son d'origine revient", async () => {
    // ×2 puis écrêté = 0,5 ; écrêté puis ×2 = 0,8.
    const run = (move: boolean) =>
      heard(async (desk) => {
        const rack = desk.inserts("film");
        await rack.add("c", clip);
        await rack.add("g", trim(), { settings: { gain: 2 }, at: 0 });
        expect(rack.list.map((s) => s.id)).toEqual(["g", "c"]);
        if (move) rack.move("g", 1);
      });
    expect(peak(await run(false), 0.8, 1.1)).toBeCloseTo(0.5, 3);
    expect(peak(await run(true), 0.8, 1.1)).toBeCloseTo(0.8, 3);
    const gone = await heard(async (desk, at) => {
      await desk.inserts("film").add("g", trim(), { settings: { gain: 0 } });
      at(0.5, () => {
        desk.inserts("film").remove("g");
      });
    });
    expect(peak(gone, 0.4, 0.5)).toBeLessThan(0.001);
    expect(peak(gone, 0.95, 1.1)).toBeCloseTo(0.4, 3);
  });

  it("il tombe : le son direct revient, l'état le dit ; remis en service, il repart avec ses réglages", async () => {
    const driver = trim();
    const states: string[] = [];
    const x = await heard(async (desk, at) => {
      const slot = await desk
        .inserts("film")
        .add("g", driver, { settings: { gain: 0 } });
      desk.inserts("film").onChange(() => states.push(slot.state));
      at(0.4, () => {
        driver.crash("panne");
        expect([slot.state, slot.failure]).toEqual(["failed", "panne"]);
        slot.tune({ gain: 0.25 });
      });
      at(0.8, () => {
        slot.enable(true);
        expect([slot.state, slot.failure]).toEqual(["on", null]);
      });
    });
    expect(states).toEqual(["failed", "failed", "on"]);
    expect(peak(x, 0.7, 0.8)).toBeCloseTo(0.4, 3);
    expect(peak(x, 1.15, 1.2)).toBeCloseTo(0.1, 2);
  });

  it("un croisement est à somme constante, même si l'heure change entre ses deux ordres", async () => {
    // Le contexte d'un navigateur : son heure avance d'un bloc pendant que la
    // page donne ses ordres (banc `inserts`, Safari 27.2 et Chrome 159).
    const x = await heard(async (desk, at, ctx) => {
      const clock = Object.getOwnPropertyDescriptor(
        Object.getPrototypeOf(Object.getPrototypeOf(ctx)),
        "currentTime",
      );
      let reads = 0;
      Object.defineProperty(ctx, "currentTime", {
        get: () => Number(clock?.get?.call(ctx)) + ((reads++ % 2) * 128) / SR,
      });
      expect(ctx.currentTime).not.toBe(ctx.currentTime);
      const slot = await desk.inserts("film").add("g", trim());
      for (let i = 0; i < 20; i++)
        at(0.4 + i * 0.02, () => {
          slot.enable(i % 2 === 1);
        });
    });
    expect(maxDifference(x, await plain)).toBeLessThan(1e-5);
  });

  it("tombé puis remis en service : le direct tient pendant tout le retard annoncé", async () => {
    // Dix-huit périodes du sinus : le retardé et le direct sont en phase.
    const lag = 18 / 440;
    let crash = (): void => undefined;
    const late: IInsertDriver<object> = {
      label: "Retard",
      defaults: {},
      open: ({ context }) => {
        const node = context.createDelay(1);
        node.delayTime.value = lag;
        return {
          input: node,
          output: node,
          latencyS: lag,
          tune: () => undefined,
          onFail: (run) => {
            crash = () => {
              run("panne");
            };
            return () => undefined;
          },
          close: () => {
            node.disconnect();
          },
        };
      },
    };
    const x = await heard(async (desk, at) => {
      const slot = await desk.inserts("film").add("r", late);
      at(0.4, () => {
        crash();
      });
      at(0.7, () => {
        slot.enable(true);
      });
    });
    for (let t = 0.65; t < 1.1; t += 0.005)
      expect(peak(x, t, t + 0.005)).toBeGreaterThan(0.39);
  });

  it("un sous-groupe écouté en AFL : l'écoute passe à la sortie des inserts", async () => {
    const x = await heard(async (desk) => {
      desk.addGroup("g1");
      desk.channel("film")?.assign("g1", true);
      desk.channel("film")?.assign(desk.master.id, false);
      desk.soloGroup("g1", true);
      await desk.inserts("g1").add("g", trim(), { settings: { gain: 0.5 } });
    });
    expect(peak(x, 0.9, 1.1)).toBeCloseTo(0.2, 3);
  });
});

describe("inserts — les réglages et les refus", () => {
  const deskOf = (options?: Parameters<typeof createConsole>[1]) => {
    const ctx = new OfflineAudioContext(8, SR, SR);
    const desk = createConsole(createAudioGraph(ctx), options);
    const node = ctx.createGain();
    return { ctx, desk, node };
  };

  it("réglages : ceux du pilote, bornés ; contourné, le retard reste (le direct attend autant)", async () => {
    const { desk, node } = deskOf();
    desk.addChannel("mic", { kind: "voice", node });
    const rack = desk.inserts("mic");
    const slot = await rack.add("g", trim(), { settings: { gain: 9 } });
    expect(slot.settings.gain).toBe(4);
    slot.tune({ gain: -1 });
    expect(slot.settings.gain).toBe(0);
    const late = await rack.add("r", {
      ...clip,
      open: (place, s) => ({ ...clip.open(place, s), latencyS: 0.005 }),
    });
    expect([rack.latencyS, late.latencyS]).toEqual([0.005, 0.005]);
    late.enable(false);
    expect([rack.latencyS, late.latencyS, late.state]).toEqual([
      0.005,
      0.005,
      "off",
    ]);
  });

  it("programme protégé, point inconnu, nom pris, fabrique qui ne sait pas", async () => {
    const { ctx, desk, node } = deskOf({
      strips: (c, kind, o) => {
        const strip = createChannelStrip(c, kind, o);
        if (kind !== "voice") return strip;
        const { insertAt: _absent, ...bare } = strip;
        return bare;
      },
    });
    desk.addChannel("tv", { kind: "broadcast", node });
    desk.addChannel("mic", { kind: "voice", node: ctx.createGain() });
    desk.addChannel("film", { kind: "music", node: ctx.createGain() });
    await expect(desk.inserts("tv").add("g", trim())).rejects.toThrow(
      MediaPolicyError,
    );
    await expect(desk.inserts("mic").add("g", trim())).rejects.toMatchObject({
      reason: "unsupported",
    });
    expect(() => desk.inserts("rien")).toThrow(/inconnu/u);
    expect(() => desk.inserts(desk.soloBus.id)).toThrow(/inconnu/u);
    await desk.inserts("film").add("g", trim());
    await expect(desk.inserts("film").add("g", trim())).rejects.toMatchObject({
      reason: "duplicate",
    });
  });

  it("le pilote refuse, ou la tranche part pendant le chargement : rien n'est posé", async () => {
    const { desk, node } = deskOf();
    desk.addChannel("film", { kind: "music", node });
    const rack = desk.inserts("film");
    const broken: IInsertDriver<object> = {
      ...clip,
      open: () => {
        throw new Error("non");
      },
    };
    await expect(rack.add("x", broken)).rejects.toThrow("non");
    expect(rack.list).toEqual([]);
    // Le nom est rendu.
    await rack.add("x", clip);
    let go = (): void => undefined;
    const slow: IInsertDriver<object> = {
      ...clip,
      prepare: () =>
        new Promise((resolve) => {
          go = resolve;
        }),
    };
    const late = rack.add("y", slow);
    desk.removeChannel("film");
    go();
    await expect(late).rejects.toMatchObject({ reason: "unknown" });
  });

  it("le mode d'écoute change : le master rouvre ses inserts aux canaux neufs, ou les contourne s'ils refusent", async () => {
    const { desk } = deskOf({ spatial: consolePlacement });
    const opened: IInsertPlace[] = [];
    const slot = await desk.inserts("master").add("g", trim(opened));
    const seen = () => opened.map((p) => [p.channels, p.bed]);
    expect(seen()).toEqual([[2, "speakers"]]);
    desk.listen({ mode: "speakers", layout: "5.1" });
    expect(seen().at(-1)).toEqual([6, "speakers"]);
    desk.listen({ mode: "speakers", layout: "7.1" });
    expect([slot.state, slot.failure]).toEqual([
      "failed",
      new Error("six canaux au plus"),
    ]);
  });
});
