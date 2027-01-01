/**
 * L'onde d'une piste par bandes (`media/web/container/peaks`, tranche fichier
 * D16), sous Node : graves, médiums, aigus au bon endroit, silence à zéro, le
 * découpage en blocs sans effet sur le résultat. Le décodage réel (WebCodecs)
 * et le coût : banc Chrome.
 */
import { describe, expect, it } from "vitest";
import { HIGH_HZ, LOW_HZ, createPeaks } from "../src/web/container/peaks";

const RATE = 48_000;
const sine = (hz: number, seconds: number, amp = 0.5): Float32Array =>
  Float32Array.from(
    { length: Math.round(seconds * RATE) },
    (_, i) => amp * Math.sin((2 * Math.PI * hz * i) / RATE),
  );
const concat = (...parts: Float32Array[]): Float32Array => {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};
/** Pousse `x` (mono) par blocs de `block` trames. */
const run = (x: Float32Array, columns: number, block: number, at = 0) => {
  const p = createPeaks(RATE, columns, x.length);
  for (let i = 0; i < x.length; i += block) {
    const part = x.subarray(i, Math.min(x.length, i + block));
    p.push([part], 1, part.length, at + i);
  }
  return p.result(1);
};
const mean = (a: Uint8Array, from: number, to: number): number => {
  let s = 0;
  for (let i = from; i < to; i++) s += a[i] ?? 0;
  return s / (to - from);
};

describe("l'onde par bandes — graves, médiums, aigus", () => {
  it(`un 60 Hz est grave, un 1 kHz médium, un 8 kHz aigu (coupures ${String(LOW_HZ)} Hz et ${String(HIGH_HZ)} Hz)`, () => {
    const w = run(concat(sine(60, 1), sine(1000, 1), sine(8000, 1)), 30, 1024);
    const third = (a: Uint8Array, k: number) => mean(a, k * 10 + 2, k * 10 + 8);
    // Chaque tiers : sa bande l'emporte nettement (pentes de 6 dB/oct : deux
    // octaves sous la coupure, un quart de l'amplitude déborde encore).
    expect(third(w.low, 0)).toBeGreaterThan(
      2.5 * Math.max(third(w.mid, 0), third(w.high, 0)),
    );
    expect(third(w.mid, 1)).toBeGreaterThan(
      1.5 * Math.max(third(w.low, 1), third(w.high, 1)),
    );
    expect(third(w.high, 2)).toBeGreaterThan(
      2.5 * Math.max(third(w.low, 2), third(w.mid, 2)),
    );
    expect(Math.max(...w.low, ...w.mid, ...w.high)).toBe(255);
  });

  it("le silence est à zéro ; le plus fort de la piste vaut 255 ; la durée est rendue", () => {
    const w = run(concat(new Float32Array(RATE), sine(60, 1)), 20, 4096);
    expect(
      Math.max(
        ...w.low.subarray(0, 9),
        ...w.mid.subarray(0, 9),
        ...w.high.subarray(0, 9),
      ),
    ).toBe(0);
    expect(w.durationS).toBeCloseTo(2, 6);
    expect(w.columns).toBe(20);
  });

  it("le découpage en blocs ne change rien (blocs de 1 024, 960, 7 trames, d'un coup)", () => {
    const x = concat(sine(80, 0.3), sine(3000, 0.4, 0.8), sine(500, 0.3, 0.2));
    const ref = run(x, 64, x.length);
    for (const block of [1024, 960, 7]) {
      const w = run(x, 64, block);
      expect([...w.low]).toEqual([...ref.low]);
      expect([...w.mid]).toEqual([...ref.mid]);
      expect([...w.high]).toEqual([...ref.high]);
    }
  });

  it("l'amorçage (trames avant 0) est ignoré ; au-delà de la durée, rien n'est écrit", () => {
    const x = sine(60, 1);
    const p = createPeaks(RATE, 10, x.length);
    // 2 112 trames d'amorçage (AAC) avant le début de la présentation.
    p.push(
      [concat(new Float32Array(2112).fill(1), x)],
      1,
      x.length + 2112,
      -2112,
    );
    p.push([x], 1, x.length, x.length); // tout au-delà
    const w = p.result(3);
    expect(w.trackId).toBe(3);
    expect(Math.max(...w.low)).toBe(255);
    expect(w.low.length).toBe(10);
  });

  it("stéréo et 5.1 : la moyenne des canaux ; deux canaux opposés s'annulent", () => {
    const a = sine(60, 0.5);
    const b = a.map((v) => -v);
    const p = createPeaks(RATE, 5, a.length);
    p.push([a, b], 2, a.length, 0);
    expect(Math.max(...p.result(1).low)).toBe(0);
    const q = createPeaks(RATE, 5, a.length);
    q.push([a, a, a, a, a, a], 6, a.length, 0);
    expect(Math.max(...q.result(1).low)).toBe(255);
  });
  it("une frontière de colonne exacte (8 997 × 40 / 44 985 = 8) : la lecture avance, chaque colonne est écrite", () => {
    // En flottant, 8 997 × (40 / 44 985) vaut 7,999… : l'ancien calcul de la
    // fin de colonne retombait sur la trame en cours, boucle sans fin.
    const x = sine(1000, 44_985 / RATE);
    expect(x.length).toBe(44_985);
    for (const block of [1024, 8997, x.length]) {
      const w = run(x, 40, block);
      expect(Array.from(w.mid).every((v) => v > 0)).toBe(true);
    }
    // Le cas réel : un jingle de 673 024 trames sur 400 colonnes (la trame 42 064).
    const p = createPeaks(RATE, 400, 673_024);
    const one = new Float32Array(1024).fill(0.5);
    for (let at = 0; at < 673_024; at += 1024)
      p.push([one], 1, Math.min(1024, 673_024 - at), at);
    expect(Math.min(...p.result(1).low)).toBe(255);
  });
});
