/**
 * L'horloge de la régie (ADR D18, étape 2a) : un relevé partagé par
 * contexte, extrapolé ; même valeur que l'ancien `graphTimeAt` (relevé à
 * chaque appel) aux instants de relevé ; sauts vus tout de suite.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  graphTimeAt,
  regieClockOf,
  SAMPLE_MS,
} from "../src/web/engine/clock";

/** Un faux contexte : l'horloge audio avance avec `performance`, sans dériver. */
class FakeCtx {
  now = 1000;
  /** Trame sortie à l'instant `now` (s). */
  out = 5;
  baseLatency = 0.0213;
  outputLatency: number | undefined = 0.048;
  calls = 0;
  started = true;
  get currentTime(): number {
    // Le calcul a un tampon d'avance sur la sortie.
    return this.out + this.baseLatency;
  }
  getOutputTimestamp(): AudioTimestamp {
    this.calls++;
    return this.started
      ? { contextTime: this.out, performanceTime: this.now }
      : { contextTime: 0, performanceTime: 0 };
  }
  /** Le temps passe, l'horloge audio suit. */
  tick(ms: number): void {
    this.now += ms;
    this.out += ms / 1000;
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
  it("un relevé par période, quel que soit le nombre de lectures", () => {
    const ctx = asCtx(f);
    for (let i = 0; i < 25; i++) {
      expect(graphTimeAt(ctx, f.now + 40)).toBeCloseTo(
        before(f, f.now + 40),
        9,
      );
      f.tick(10);
    }
    expect(f.calls).toBe(1);
    f.tick(SAMPLE_MS);
    graphTimeAt(ctx, f.now);
    expect(f.calls).toBe(2);
  });

  it("tous les lecteurs d'un contexte partagent la même horloge", () => {
    const ctx = asCtx(f);
    expect(regieClockOf(ctx)).toBe(regieClockOf(ctx));
    graphTimeAt(ctx, f.now);
    regieClockOf(ctx).graphAt(f.now);
    expect(f.calls).toBe(1);
  });

  it("contexte suspendu puis repris : l'écart à currentTime fait relever", () => {
    const ctx = asCtx(f);
    graphTimeAt(ctx, f.now);
    // Suspendu 300 ms : la sortie s'arrête, le système avance.
    f.now += 300;
    graphTimeAt(ctx, f.now);
    expect(f.calls).toBe(2);
    expect(graphTimeAt(ctx, f.now)).toBeCloseTo(before(f, f.now), 9);
  });

  it("un saut de l'horloge audio est vu à la lecture suivante", () => {
    const ctx = asCtx(f);
    graphTimeAt(ctx, f.now);
    // Le rendu a perdu 60 ms (silence, sortie changée) : l'horloge audio recule.
    f.tick(100);
    f.out -= 0.06;
    expect(graphTimeAt(ctx, f.now)).toBeCloseTo(before(f, f.now), 9);
    expect(f.calls).toBe(2);
  });

  it("un paquet de currentTime ne déclenche pas de relevé", () => {
    const ctx = asCtx(f);
    graphTimeAt(ctx, f.now);
    f.tick(100);
    f.out += 0.021; // un paquet d'avance (tampon de 21,3 ms)
    graphTimeAt(ctx, f.now);
    expect(f.calls).toBe(1);
  });

  it("rien de sorti encore : l'instant calculé, et relevé à chaque lecture", () => {
    f.started = false;
    const ctx = asCtx(f);
    expect(graphTimeAt(ctx, f.now + 50)).toBeCloseTo(f.currentTime + 0.05, 9);
    graphTimeAt(ctx, f.now);
    expect(f.calls).toBe(2);
  });

  it("outputLatency absent : pas de NaN", () => {
    f.outputLatency = undefined;
    const ctx = asCtx(f);
    expect(Number.isFinite(graphTimeAt(ctx, f.now))).toBe(true);
  });

  it("contexte hors ligne : l'instant calculé", () => {
    const off = { currentTime: 2 } as unknown as BaseAudioContext;
    expect(graphTimeAt(off, f.now + 100)).toBeCloseTo(2.1, 9);
  });
});
