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
} from "../src/web/engine/clock";

/**
 * Un faux contexte : l'horloge audio avance avec `performance`, sans
 * dériver ; `currentTime` avance par paquets de `baseLatency`, comme dans
 * Chrome en `"playback"` (D18, banc refait).
 */
class FakeCtx {
  now = 1000;
  /** Trame sortie à l'instant `now` (s). */
  out = 5;
  baseLatency = 0.0213;
  outputLatency: number | undefined = 0.048;
  calls = 0;
  started = true;
  /** Suspendu : la sortie ne bouge plus, `getOutputTimestamp` rend le dernier couple. */
  frozen: { contextTime: number; performanceTime: number } | null = null;
  readonly listeners = new Map<string, () => void>();
  get currentTime(): number {
    const q = Number.isFinite(this.baseLatency) ? this.baseLatency : 0;
    const t = this.out + q;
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
