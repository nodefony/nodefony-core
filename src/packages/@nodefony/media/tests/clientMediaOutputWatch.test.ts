/**
 * La surveillance des sorties (ADR D25, décision 4 ; `watchOutputs`) : un
 * appareil débranché, un contexte arrêté, une carte plus petite — et le retour
 * à la normale. Sans navigateur : un faux contexte et une fausse liste
 * d'appareils, qui comptent leurs écouteurs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { EventEmitter } from "node:events";
import {
  CONTEXT_OUTPUT,
  OUTPUT_HOLD_MS,
  watchOutputs,
} from "../src/web/engine/AudioOutputs";
import type {
  IDeviceInfo,
  IOutputFault,
} from "../src/web/engine/AudioOutputs";
import { createAudioSession } from "../src/web/engine/AudioSession";

class Emitter {
  readonly #listeners = new Map<string, Set<() => void>>();
  addEventListener(type: string, l: () => void): void {
    const set = this.#listeners.get(type) ?? new Set();
    set.add(l);
    this.#listeners.set(type, set);
  }
  removeEventListener(type: string, l: () => void): void {
    this.#listeners.get(type)?.delete(l);
  }
  fire(type: string): void {
    this.#listeners.get(type)?.forEach((l) => l());
  }
  get count(): number {
    let n = 0;
    for (const s of this.#listeners.values()) n += s.size;
    return n;
  }
}

class FakeContext extends Emitter {
  state: AudioContextState = "running";
  sinkId = "";
  destination = { channelCount: 2, maxChannelCount: 8 };
  resumed = 0;
  resume(): Promise<void> {
    this.resumed++;
    this.go("running");
    return Promise.resolve();
  }
  go(state: AudioContextState): void {
    this.state = state;
    this.fire("statechange");
  }
  /** Web Audio §2.8 : `error`, puis `suspended` et `statechange`. */
  lose(): void {
    this.fire("error");
    this.go("suspended");
  }
}

class FakeMedia extends Emitter {
  asked = 0;
  fail = false;
  constructor(public ids: string[]) {
    super();
  }
  enumerateDevices(): Promise<readonly IDeviceInfo[]> {
    this.asked++;
    if (this.fail) return Promise.reject(new Error("refusé"));
    return Promise.resolve([
      { deviceId: "micro", kind: "audioinput", label: "Micro" },
      ...this.ids.map((deviceId) => ({
        deviceId,
        kind: "audiooutput" as const,
        label: deviceId,
      })),
    ]);
  }
  plug(...ids: string[]): void {
    this.ids = ids;
    this.fire("devicechange");
  }
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});
/** Les promesses, puis l'anti-rebond. */
const settle = () => vi.advanceTimersByTimeAsync(OUTPUT_HOLD_MS);

function bench(ids: string[] = ["carte", "casque"]) {
  const ctx = new FakeContext();
  const media = new FakeMedia(ids);
  const seen: string[] = [];
  const outputs: { id: string; deviceId: string }[] = [];
  let wanted = true;
  const watch = watchOutputs(ctx, {
    media,
    outputs: () => outputs,
    wanted: () => wanted,
    onChange: (f) => seen.push(said(f)),
  });
  return {
    ctx,
    media,
    seen,
    outputs,
    watch,
    want(on: boolean) {
      wanted = on;
    },
  };
}
const said = (f: readonly IOutputFault[]): string =>
  f.map((x) => `${x.id}:${x.reason}`).join(" ") || "tout va";

describe("watchOutputs — l'appareil perdu", () => {
  it("un <audio> dont l'appareil disparaît est dit perdu, puis revenu ; rien n'est relancé ni détourné", async () => {
    const b = bench();
    b.outputs.push({ id: "aux1", deviceId: "casque" });
    await settle();
    expect(b.watch.faults).toEqual([]);
    b.media.plug("carte");
    await settle();
    expect(b.watch.faults).toEqual([
      { id: "aux1", deviceId: "casque", reason: "device" },
    ]);
    b.media.plug("carte", "casque");
    await settle();
    expect(b.seen).toEqual(["aux1:device", "tout va"]);
    expect(b.outputs[0]?.deviceId).toBe("casque");
    expect(b.ctx.resumed).toBe(0);
  });

  it("la carte de la régie : perdue (error, suspended, devicechange), relancée au retour du MÊME appareil seulement", async () => {
    const b = bench();
    b.ctx.sinkId = "carte";
    await settle();
    b.ctx.lose();
    b.media.plug("casque");
    await settle();
    expect(b.seen).toEqual([`${CONTEXT_OUTPUT}:device`]);
    // Un AUTRE appareil arrive : aucune sortie de secours (ADR D25).
    b.media.plug("casque", "hdmi");
    await settle();
    expect(b.ctx.resumed).toBe(0);
    expect(b.ctx.sinkId).toBe("carte");
    b.media.plug("casque", "carte");
    await settle();
    expect(b.ctx.resumed).toBe(1);
    expect(b.seen).toEqual(["context:device", "tout va"]);
  });

  it("en veille demandée, le retour de l'appareil ne rallume rien ; sur l'appareil par défaut, jamais de relance", async () => {
    const b = bench();
    b.ctx.sinkId = "carte";
    await settle();
    b.want(false);
    b.ctx.go("suspended");
    b.media.plug("casque");
    await settle();
    b.media.plug("casque", "carte");
    await settle();
    expect(b.ctx.resumed).toBe(0);

    const d = bench(["hdmi"]);
    await settle();
    d.ctx.lose();
    await settle();
    d.media.plug("autre");
    await settle();
    expect(d.ctx.resumed).toBe(0);
    expect(d.seen).toEqual(["context:error"]);
  });

  it("liste cachée par le navigateur, ou illisible : on ne juge pas, aucune fausse alarme", async () => {
    const b = bench();
    b.outputs.push({ id: "aux1", deviceId: "casque" });
    await settle();
    b.media.plug("");
    await settle();
    b.media.fail = true;
    b.media.fire("devicechange");
    await settle();
    expect(b.seen).toEqual([]);
  });
});

describe("watchOutputs — le contexte", () => {
  it.each<[AudioContextState, string]>([
    ["interrupted", "context:interrupted"],
    ["suspended", "context:stopped"],
    ["closed", "context:stopped"],
  ])("%s alors qu'il doit tourner : %s", async (state, expected) => {
    const b = bench();
    await settle();
    b.ctx.go(state);
    await settle();
    expect(b.seen).toEqual([expected]);
    b.ctx.go("running");
    await settle();
    expect(b.watch.faults).toEqual([]);
  });

  it("une veille demandée n'est pas une panne (session.wanted) ; un arrêt subi en est une", async () => {
    const ctx = new FakeContext();
    ctx.state = "suspended";
    const bus = new EventEmitter();
    const session = createAudioSession(
      {
        fire: (n, ...a) => bus.emit(n, ...a),
        on: (n, l) => bus.on(n, l),
        off: (n, l) => bus.off(n, l),
      },
      {
        createContext: () =>
          Object.assign(ctx, {
            suspend: () => {
              ctx.go("suspended");
              return Promise.resolve();
            },
          }) as unknown as AudioContext,
      },
    );
    expect(session.wanted).toBe(false);
    await session.unlock();
    expect(session.wanted).toBe(true);
    const watch = watchOutputs(ctx, {
      media: null,
      wanted: () => session.wanted,
    });
    await session.suspend();
    await settle();
    expect(session.wanted).toBe(false);
    expect(watch.faults).toEqual([]);
    await session.unlock();
    ctx.lose();
    await settle();
    expect(session.wanted).toBe(true);
    expect(watch.faults[0]?.reason).toBe("error");
    watch.stop();
  });

  it("changer d'appareil (suspended, sinkchange, running) sous l'anti-rebond ne sonne pas", async () => {
    const b = bench();
    await settle();
    b.ctx.go("suspended");
    await vi.advanceTimersByTimeAsync(OUTPUT_HOLD_MS - 50);
    b.ctx.sinkId = "casque";
    b.ctx.fire("sinkchange");
    b.ctx.go("running");
    await settle();
    expect(b.seen).toEqual([]);
  });

  it.each([2, 6, 8, 16])(
    "une carte à %i canaux : sous ce que la console envoie, le manque est dit",
    async (max) => {
      const b = bench();
      b.ctx.destination = { channelCount: 8, maxChannelCount: 16 };
      await settle();
      b.ctx.destination.maxChannelCount = max;
      b.ctx.fire("sinkchange");
      await settle();
      expect(b.seen).toEqual(max < 8 ? ["context:channels"] : []);
    },
  );
});

it("200 cycles (perte, retour, arrêt en plein anti-rebond) : aucun écouteur ni minuteur ne reste, aucun sondage au repos", async () => {
  const ctx = new FakeContext();
  const media = new FakeMedia(["carte", "casque"]);
  ctx.sinkId = "carte";
  for (let i = 0; i < 200; i++) {
    const watch = watchOutputs(ctx, { media });
    await settle();
    ctx.lose();
    media.plug("casque");
    await settle();
    expect(watch.faults).toHaveLength(1);
    media.plug("casque", "carte");
    if (i % 2 === 0) await settle();
    watch.stop();
    ctx.go("running");
  }
  await settle();
  expect(ctx.count + media.count).toBe(0);
  expect(vi.getTimerCount()).toBe(0);

  const watch = watchOutputs(ctx, { media });
  await settle();
  const { asked } = media;
  await vi.advanceTimersByTimeAsync(3_600_000);
  expect(media.asked).toBe(asked);
  expect(vi.getTimerCount()).toBe(0);
  watch.stop();
});
