/**
 * Le temps de la régie (ADR D18, étape 2b) : la droite battue par la carte
 * son, ses états (CALÉE, RECALAGE, ROUE LIBRE), ses calages et son journal.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createRegie,
  FRESH_MS,
  POLL_MS,
  REVERT_MS,
  WARMUP_MS,
  timecodeOf,
  timecodeToSeconds,
} from "../src/web/clock";
import type { IRegie, IRegieOptions } from "../src/web/clock";

/** Un faux contexte : la trame sortie avance avec `performance`, à la dérive près. */
class FakeCtx {
  now = 1000;
  out = 5;
  /** Dérive de la carte son (ppm). */
  ppm = 0;
  baseLatency = 0.0213;
  outputLatency = 0.048;
  sampleRate = 48_000;
  state: AudioContextState = "running";
  /** La sortie ne bouge plus (suspendu, ou bloquée). */
  frozen: AudioTimestamp | null = null;
  /** Bruit de relevé (s) : une suite fixe, pas de hasard. */
  jitter = 0;
  private k = 0;
  /** Un relevé faux, une fois (s). */
  glitch = 0;
  readonly listeners = new Map<string, () => void>();
  /** Comme Chrome (mesuré, D18 amendé le 2026-12-19) : sortie + `baseLatency` + `outputLatency`. */
  get currentTime(): number {
    return this.out + this.baseLatency + this.outputLatency;
  }
  getOutputTimestamp(): AudioTimestamp {
    if (this.frozen !== null) return this.frozen;
    const j = this.jitter * Math.sin(this.k++ * 2.399);
    const g = this.glitch;
    this.glitch = 0;
    return { contextTime: this.out + j + g, performanceTime: this.now };
  }
  addEventListener(type: string, fn: () => void): void {
    this.listeners.set(type, fn);
  }
  removeEventListener(type: string): void {
    this.listeners.delete(type);
  }
  tick(ms: number): void {
    this.now += ms;
    if (this.frozen === null) this.out += (ms / 1000) * (1 + this.ppm * 1e-6);
  }
}

let f: FakeCtx;
let poll: () => void = () => undefined;
let stopped = false;
const every: NonNullable<IRegieOptions["every"]> = (fn) => {
  poll = fn;
  return () => {
    stopped = true;
  };
};
/** Le temps passe par pas du minuteur ; `each` après chaque pas. */
const run = (ms: number, each?: () => void): void => {
  for (let t = 0; t < ms; t += POLL_MS) {
    f.tick(POLL_MS);
    poll();
    each?.();
  }
};
const open = (o: IRegieOptions = {}): IRegie =>
  createRegie(f as unknown as AudioContext, { every, ...o });
/** La trame calculée, vue par la régie : ce que la droite doit suivre. */
const graph = (): number => f.out + f.baseLatency + f.outputLatency;

beforeEach(() => {
  f = new FakeCtx();
  stopped = false;
  vi.spyOn(performance, "now").mockImplementation(() => f.now);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("temps de la régie (D18, étape 2b)", () => {
  it("part en ROUE LIBRE, prend l'horloge au premier relevé (RECALAGE), CALÉE après l'anti-rebond", () => {
    const r = open();
    expect(r.state).toBe("freewheel");
    const seen: string[] = [];
    r.onState((s) => seen.push(s));
    run(POLL_MS);
    expect(r.state).toBe("relocking");
    expect(r.journal().map((e) => e.kind)).toEqual(["locked"]);
    run(WARMUP_MS);
    expect(seen).toEqual(["relocking", "locked"]);
    // Origine au départ : 0 à la création.
    expect(r.now()).toBeCloseTo((WARMUP_MS + POLL_MS) / 1000, 3);
  });

  it("dérive de 18 ppm : apprise en une minute, la droite suit le son à 0,1 ms, aucun calage", () => {
    f.ppm = 18;
    f.jitter = 0.00006;
    const r = open();
    run(POLL_MS);
    const off = r.now() - graph();
    let worst = 0;
    run(70_000, () => {
      worst = Math.max(worst, Math.abs(r.now() - graph() - off));
    });
    expect(r.info().ppm).toBeGreaterThan(16);
    expect(r.info().ppm).toBeLessThan(20);
    expect(worst).toBeLessThan(0.0005);
    expect(r.info().slips.count).toBe(0);
    expect(r.state).toBe("locked");
  });

  it("au plus un relevé neuf par seconde, et la droite publiée autant", () => {
    const r = open();
    let n = 0;
    r.onLine(() => n++);
    run(10_000);
    // Une tout de suite, puis une par relevé neuf.
    expect(n).toBeGreaterThanOrEqual(11);
    expect(n).toBeLessThanOrEqual(12);
  });

  it("la droite porte son décalage régie − contexte (4ᵉ nombre) : celui de `offset`, NaN en roue libre", () => {
    const r = open();
    const got: number[] = [];
    r.onLine((_at, _s, _rate, offset) => got.push(offset));
    // Avant tout relevé : roue libre.
    expect(got).toEqual([Number.NaN]);
    run(WARMUP_MS + 3000);
    expect(r.state).toBe("locked");
    expect(got.at(-1)).toBe(r.offsetS);
    expect(Number.isFinite(r.offsetS)).toBe(true);
    // Sur un relevé de l'horloge de sortie (un instant du contexte → un instant de régie).
    expect(r.offsetS).toBeCloseTo(r.now() - graph(), 3);
  });

  it("un calage de 21 ms : suivi en moins de 1,2 s sans reculer, compté quand il a tenu, pas journalisé (sous une image)", () => {
    const r = open();
    run(WARMUP_MS + 2000);
    const off = r.now() - graph();
    f.out -= 0.021;
    let last = r.now();
    let followedAt = -1;
    let t = 0;
    run(REVERT_MS + 1000, () => {
      t += POLL_MS;
      const v = r.now();
      expect(v).toBeGreaterThanOrEqual(last);
      last = v;
      if (followedAt < 0 && Math.abs(r.now() - graph() - off) < 0.001)
        followedAt = t;
    });
    expect(followedAt).toBeGreaterThan(0);
    expect(followedAt).toBeLessThanOrEqual(FRESH_MS + 2 * POLL_MS + 21);
    expect(r.info().slips).toMatchObject({ count: 1, perMin: 1 });
    expect(r.info().slips.totalMs).toBeCloseTo(21, 0);
    expect(r.journal().map((e) => e.kind)).toEqual(["locked"]);
    expect(r.state).toBe("locked");
  });

  it("un calage de 60 ms : journalisé (signé), RECALAGE, la droite rejoint le son", () => {
    const r = open();
    run(WARMUP_MS + 2000);
    const off = r.now() - graph();
    f.out -= 0.06;
    run(1500);
    expect(r.state).toBe("relocking");
    run(REVERT_MS);
    const slip = r.journal().at(-1);
    expect(slip?.kind).toBe("slip");
    expect(slip?.ms).toBeCloseTo(-60, 0);
    expect(r.state).toBe("locked");
    // Le son a perdu 60 ms : la régie aussi (elle suit ce qu'on entend).
    expect(r.now() - graph() - off).toBeCloseTo(0, 3);
  });

  it("une sortie qui oscille (PipeWire au Pi 3, mesuré : deux niveaux à 4,3 ms, en dents de scie) : aucun calage ; un vrai calage de 25 ms par-dessus, compté", () => {
    // Le relevé du Pi (banc du 2026-12-18, sortie HDMI) : l'heure de sortie
    // saute de +4,3 ms puis revient, toutes les 1,5 à 3 s, et glisse de
    // −130 ppm entre deux ; `currentTime` reste lisse, aucun son perdu.
    let level = 0;
    let since = 0;
    const steps = [1.6, 2.4, 1.9, 3, 2.1, 1.5, 2.7];
    let k = 0;
    const wobble = (): void => {
      since += POLL_MS;
      if (since >= (steps[k % steps.length] ?? 2) * 1000) {
        since = 0;
        k++;
        level = level === 0 ? 0.0043 : 0;
      }
      f.glitch = 0;
    };
    const real = f.getOutputTimestamp.bind(f);
    f.getOutputTimestamp = () => {
      const t = real();
      return {
        contextTime: (t.contextTime ?? 0) + level - since * 1.3e-7,
        performanceTime: t.performanceTime ?? 0,
      };
    };
    const r = open();
    run(180_000, wobble);
    expect(r.info().slips.count).toBe(0);
    expect(r.info().thresholdMs).toBeGreaterThan(4.3);
    f.out -= 0.025;
    run(REVERT_MS + 2000, wobble);
    expect(r.info().slips.count).toBe(1);
    expect(r.info().slips.totalMs).toBeGreaterThan(20);
  });

  it("un relevé faux isolé n'est pas un calage", () => {
    const r = open();
    run(WARMUP_MS + 2000);
    f.glitch = 0.01;
    run(FRESH_MS + 4 * POLL_MS);
    run(3000);
    expect(r.info().slips.count).toBe(0);
  });

  it("suspendu 5 s : ROUE LIBRE, le temps continue ; au retour, le décalage absorbe le saut, sans à-coup", () => {
    const r = open();
    run(WARMUP_MS + 2000);
    f.state = "suspended";
    f.frozen = { contextTime: f.out, performanceTime: f.now };
    const before = r.now();
    run(5000);
    expect(r.state).toBe("freewheel");
    expect(r.now() - before).toBeCloseTo(5, 2);
    f.state = "running";
    f.frozen = null;
    f.listeners.get("statechange")?.();
    const atResume = r.now();
    run(POLL_MS);
    expect(r.now() - atResume).toBeCloseTo(POLL_MS / 1000, 3);
    expect(r.state).toBe("relocking");
    const kinds = r
      .journal()
      .map((e) => [e.kind, Math.round(e.ms / 100) * 100]);
    expect(kinds).toEqual([
      ["locked", 0],
      ["freewheel", 0],
      ["relocked", 5000],
    ]);
  });

  it("plus rien ne sort (contexte « running ») : ROUE LIBRE", () => {
    const r = open();
    run(5000);
    f.frozen = { contextTime: f.out, performanceTime: f.now };
    run(4000);
    expect(r.state).toBe("freewheel");
  });

  it("la sortie change : journalisée avec sa latence", () => {
    const r = open();
    run(POLL_MS);
    f.outputLatency = 0.15;
    f.listeners.get("sinkchange")?.();
    const last = r.journal().at(-1);
    expect(last?.kind).toBe("output");
    expect(last?.ms).toBeCloseTo(171.3, 1);
  });

  it("origine à l'heure du jour", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date(2026, 11, 18, 20, 30, 0));
    const r = open({ origin: "time-of-day" });
    expect(timecodeOf(r.now())).toBe("20:30:00:00");
    expect(timecodeOf(open({ origin: 3600 }).now())).toBe("01:00:00:00");
  });

  it("fermée : plus de minuteur, ni d'écouteur, ni de rappel", () => {
    const r = open();
    let n = 0;
    r.onLine(() => n++);
    n = 0;
    r.close();
    expect(stopped).toBe(true);
    expect(f.listeners.has("sinkchange")).toBe(false);
    run(3000);
    expect(n).toBe(0);
  });
});

describe("timecode de régie", () => {
  it("hh:mm:ss:ii, sur 24 h, à l'image près", () => {
    expect(timecodeOf(0)).toBe("00:00:00:00");
    expect(timecodeOf(0.04)).toBe("00:00:00:01");
    expect(timecodeOf(0.12)).toBe("00:00:00:03");
    expect(timecodeOf(3661.5)).toBe("01:01:01:12");
    expect(timecodeOf(86_400 + 59.96)).toBe("00:00:59:24");
    expect(timecodeOf(1.5, 30)).toBe("00:00:01:15");
  });

  it("timecodeToSeconds : l'inverse, une case par construction ; illisible ou hors bornes : NaN", () => {
    expect(timecodeToSeconds("00:00:00:00")).toBe(0);
    expect(timecodeToSeconds("00:15:00:00")).toBe(900);
    expect(timecodeToSeconds(" 01:01:01:12 ")).toBeCloseTo(3661.48, 9);
    expect(timecodeToSeconds("00:00:01:15", 30)).toBe(1.5);
    for (const s of [0, 0.04, 0.12, 59.96, 3661.48, 86_399.96])
      expect(timecodeOf(timecodeToSeconds(timecodeOf(s)))).toBe(timecodeOf(s));
    for (const bad of [
      "",
      "12:00:00",
      "24:00:00:00",
      "00:60:00:00",
      "00:00:60:00",
      "00:00:00:25",
      "00:00:00;10",
      "a0:00:00:00",
      "-1:00:00:00",
    ])
      expect(timecodeToSeconds(bad)).toBeNaN();
    expect(timecodeToSeconds("00:00:00:29", 30)).toBeCloseTo(29 / 30, 12);
  });
});
