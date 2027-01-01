/**
 * L'horloge de la régie (ADR D18, étape 2a) : un relevé partagé par
 * contexte, extrapolé ; même valeur que l'ancien `graphTimeAt` (relevé à
 * chaque appel) aux instants de relevé ; sauts vus par la sentinelle.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  graphTimeAt,
  regieClockOf,
  resampleClock,
  SAMPLE_MS,
  WARM_MS,
} from "../src/web/engine/clock";
import type { IMediaBus } from "../src/model/events";
import {
  CARRIER_DBFS,
  createAudioSession,
  startCarrier,
} from "../src/web/engine/AudioSession";

/**
 * Un faux contexte : l'horloge audio avance avec `performance`, sans
 * dériver ; `currentTime` avance par paquets de `baseLatency`, comme dans
 * Chrome en `"playback"` (D18, banc refait), et précède la trame sortie de
 * `baseLatency` + la latence RÉELLE de sortie (`pipe`, l'annoncée par
 * défaut) — mesuré dans Chrome au Mac : 247,6 ms pour 5,8 + 242 annoncées
 * (Bluetooth), 23,6 pour 5,3 + 18 (haut-parleurs).
 */
class FakeCtx {
  now = 1000;
  /** Trame sortie à l'instant `now` (s). */
  out = 5;
  baseLatency = 0.0213;
  outputLatency: number | undefined = 0.048;
  /** La latence de sortie RÉELLE (s) ; `null` : l'annoncée. */
  pipe: number | null = null;
  calls = 0;
  started = true;
  /** Suspendu : la sortie ne bouge plus, `getOutputTimestamp` rend le dernier couple. */
  frozen: { contextTime: number; performanceTime: number } | null = null;
  readonly listeners = new Map<string, () => void>();
  get currentTime(): number {
    const q = Number.isFinite(this.baseLatency) ? this.baseLatency : 0;
    const t = this.out + q + (this.pipe ?? this.outputLatency ?? 0);
    return q > 0 ? Math.floor(t / q) * q : t;
  }
  getOutputTimestamp(): AudioTimestamp {
    this.calls++;
    if (this.frozen !== null) return this.frozen;
    return this.started
      ? { contextTime: this.out, performanceTime: this.now }
      : { contextTime: 0, performanceTime: 0 };
  }
  addEventListener(type: string, fn: () => void): void {
    this.listeners.set(type, fn);
  }
  /** Le temps passe, l'horloge audio suit (sauf suspendue). */
  tick(ms: number): void {
    this.now += ms;
    if (this.frozen === null) this.out += ms / 1000;
  }
}

const asCtx = (f: FakeCtx): AudioContext => f as unknown as AudioContext;
/** L'ancienne lecture, relevée à chaque appel : la référence. */
const before = (f: FakeCtx, perfMs: number): number =>
  f.out + f.baseLatency + (f.outputLatency ?? 0) + (perfMs - f.now) / 1000;

let f: FakeCtx;
beforeEach(() => {
  f = new FakeCtx();
  vi.spyOn(performance, "now").mockImplementation(() => f.now);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("horloge de la régie (D18, étape 2a)", () => {
  it("un relevé par période, quel que soit le nombre de lectures, à toutes les phases des paquets de currentTime", () => {
    const ctx = asCtx(f);
    for (let i = 0; i < 99; i++) {
      expect(graphTimeAt(ctx, f.now + 40)).toBeCloseTo(
        before(f, f.now + 40),
        9,
      );
      f.tick(7); // 7 ms : toutes les phases d'un paquet de 21,3 ms
    }
    expect(f.calls).toBe(1);
    f.tick(SAMPLE_MS);
    graphTimeAt(ctx, f.now);
    expect(f.calls).toBe(2);
  });

  it("perfMs = 0 (le passage époque → prise) : la valeur d'avant", () => {
    const ctx = asCtx(f);
    graphTimeAt(ctx, f.now);
    f.tick(300);
    expect(graphTimeAt(ctx, 0)).toBeCloseTo(before(f, 0), 9);
  });

  it("tous les lecteurs d'un contexte partagent la même horloge ; deux contextes, deux horloges", () => {
    const ctx = asCtx(f);
    expect(regieClockOf(ctx)).toBe(regieClockOf(ctx));
    graphTimeAt(ctx, f.now);
    regieClockOf(ctx).graphAt(f.now);
    expect(f.calls).toBe(1);
    const g = new FakeCtx();
    graphTimeAt(asCtx(g), f.now);
    expect(regieClockOf(asCtx(g))).not.toBe(regieClockOf(ctx));
    expect([f.calls, g.calls]).toEqual([1, 1]);
  });

  it("un saut de 60 ms est vu à la lecture suivante", () => {
    const ctx = asCtx(f);
    graphTimeAt(ctx, f.now);
    f.tick(100);
    f.out -= 0.06;
    expect(graphTimeAt(ctx, f.now)).toBeCloseTo(before(f, f.now), 9);
    expect(f.calls).toBe(2);
  });

  it("un saut de 23 ms (le silence, D18) est vu dès que la bande d'un paquet est connue", () => {
    const ctx = asCtx(f);
    graphTimeAt(ctx, f.now);
    // Un paquet de lectures : la sentinelle apprend la bande.
    for (let i = 0; i < 6; i++) {
      f.tick(5);
      graphTimeAt(ctx, f.now);
    }
    expect(f.calls).toBe(1);
    f.out -= 0.023;
    let seen = false;
    for (let i = 0; i < 6 && !seen; i++) {
      f.tick(5);
      graphTimeAt(ctx, f.now);
      seen = f.calls === 2;
    }
    expect(seen).toBe(true);
    expect(graphTimeAt(ctx, f.now)).toBeCloseTo(before(f, f.now), 9);
  });

  it("suspendu puis repris : à la reprise, plus de couple périmé", () => {
    const ctx = asCtx(f);
    graphTimeAt(ctx, f.now);
    f.frozen = { contextTime: f.out, performanceTime: f.now };
    f.listeners.get("statechange")?.();
    f.tick(300);
    graphTimeAt(ctx, f.now); // relevé pendant la suspension : le dernier couple
    // Reprise : la sortie repart d'où elle était, 300 ms plus tard.
    f.frozen = null;
    f.listeners.get("statechange")?.();
    f.tick(10);
    expect(graphTimeAt(ctx, f.now)).toBeCloseTo(before(f, f.now), 9);
  });

  it("sortie changée (sinkchange) : relevé, la nouvelle latence est prise", () => {
    const ctx = asCtx(f);
    graphTimeAt(ctx, f.now);
    f.outputLatency = 0.2; // casque Bluetooth
    f.listeners.get("sinkchange")?.();
    f.tick(10);
    expect(graphTimeAt(ctx, f.now)).toBeCloseTo(before(f, f.now), 9);
    expect(f.calls).toBe(2);
  });

  it("resampleClock : relevé à la lecture suivante", () => {
    const ctx = asCtx(f);
    graphTimeAt(ctx, f.now);
    resampleClock(ctx);
    graphTimeAt(ctx, f.now);
    expect(f.calls).toBe(2);
  });

  it("rien de sorti encore : l'instant calculé, relevé à chaque lecture ; puis le retour à 0 suit currentTime", () => {
    f.started = false;
    const ctx = asCtx(f);
    expect(graphTimeAt(ctx, f.now + 50)).toBeCloseTo(f.currentTime + 0.05, 9);
    graphTimeAt(ctx, f.now);
    expect(f.calls).toBe(2);
  });

  it("le flux de sortie qui se remplit (Bluetooth au démarrage) : l'écart MESURÉ, relevé toutes les WARM_MS ; l'annoncé et la période une fois d'accord", () => {
    const ctx = asCtx(f);
    // Chrome annonce déjà 240 ms ; l'écart réel n'en est qu'à 107.
    f.outputLatency = 0.24;
    f.pipe = 0.107;
    const truth = (perfMs: number): number =>
      f.out + f.baseLatency + (f.pipe ?? 0) + (perfMs - f.now) / 1000;
    expect(Math.abs(graphTimeAt(ctx, f.now) - truth(f.now))).toBeLessThan(
      f.baseLatency + 1e-9,
    );
    expect(f.calls).toBe(1);
    // L'écart réel monte : relevé à WARM_MS, toujours juste au paquet près.
    for (const pipe of [0.205, 0.249]) {
      f.tick(WARM_MS);
      f.pipe = pipe;
      expect(Math.abs(graphTimeAt(ctx, f.now) - truth(f.now))).toBeLessThan(
        f.baseLatency + 1e-9,
      );
    }
    expect(f.calls).toBe(3);
    // D'accord à un paquet près : l'annoncé, lisse, et la période revient.
    f.pipe = null;
    f.tick(WARM_MS);
    expect(graphTimeAt(ctx, f.now)).toBeCloseTo(before(f, f.now), 9);
    // Plus de relevé à WARM_MS : aucun pendant 750 ms (moins d'une période).
    const calls = f.calls;
    for (let i = 0; i < 15; i++) {
      f.tick(WARM_MS);
      graphTimeAt(ctx, f.now);
    }
    expect(f.calls).toBe(calls);
  });

  it("outputLatency non annoncée (0), sortie réelle de 80 ms : l'écart mesuré, relevé à la période une fois le désaccord installé", () => {
    const ctx = asCtx(f);
    f.outputLatency = undefined;
    f.pipe = 0.08;
    const truth = f.out + f.baseLatency + 0.08;
    expect(Math.abs(graphTimeAt(ctx, f.now) - truth)).toBeLessThan(
      f.baseLatency + 1e-9,
    );
    // Un désaccord qui dure une période : plus un remplissage, la période revient.
    for (let i = 0; i < 20; i++) {
      f.tick(WARM_MS);
      graphTimeAt(ctx, f.now);
    }
    expect(f.calls).toBe(21);
    const calls = f.calls;
    for (let i = 0; i < 15; i++) {
      f.tick(WARM_MS);
      graphTimeAt(ctx, f.now);
    }
    expect(f.calls).toBe(calls);
    expect(
      Math.abs(graphTimeAt(ctx, f.now) - (f.out + f.baseLatency + 0.08)),
    ).toBeLessThan(f.baseLatency + 1e-9);
  });

  it("outputLatency absente, baseLatency non finie : pas de NaN", () => {
    f.outputLatency = undefined;
    f.baseLatency = Number.NaN;
    const ctx = asCtx(f);
    expect(Number.isFinite(graphTimeAt(ctx, f.now))).toBe(true);
  });

  it("contexte hors ligne : l'instant calculé", () => {
    const off = { currentTime: 2 } as unknown as BaseAudioContext;
    expect(graphTimeAt(off, f.now + 100)).toBeCloseTo(2.1, 9);
    resampleClock(off);
  });
});

describe("porteuse inaudible (D18)", () => {
  /** Le bus des événements : rien n'y écoute ici. */
  const noBus = { fire: () => undefined } as unknown as IMediaBus;
  /** Un contexte qui enregistre ce qu'on y branche. */
  const recording = () => {
    const log: string[] = [];
    const node = {
      offset: { value: 0 },
      connect: (to: unknown) =>
        log.push(to === destination ? "→ sortie" : "→ ailleurs"),
      start: () => log.push("start"),
    };
    const destination = {};
    const ctx = {
      destination,
      state: "running",
      createConstantSource: () => {
        log.push("source");
        return node;
      },
      addEventListener: () => undefined,
      resume: () => Promise.resolve(),
    };
    return { ctx, node, log };
  };

  it("−140 dBFS, constante, sur la sortie, démarrée", () => {
    const { ctx, node, log } = recording();
    startCarrier(ctx as unknown as AudioContext);
    expect(20 * Math.log10(node.offset.value)).toBeCloseTo(CARRIER_DBFS, 9);
    expect(log).toEqual(["source", "→ sortie", "start"]);
  });

  it("un contexte fourni ne l'a que si on la demande", async () => {
    const a = recording();
    await createAudioSession(noBus, {
      createContext: () => a.ctx as unknown as AudioContext,
    }).unlock();
    expect(a.log).toEqual([]);
    const b = recording();
    await createAudioSession(noBus, {
      createContext: () => b.ctx as unknown as AudioContext,
      carrier: true,
    }).unlock();
    expect(b.log).toEqual(["source", "→ sortie", "start"]);
  });
});
