/**
 * ITU-R BS.2127 §7.4 (ADR D23 bis) : les filtres de décorrélation de la lib
 * comparés à ceux du renderer de référence de l'UER (`ear` 2.1.0), écrits
 * par `tests/bs2127/decorrelate.py` dans `decorrelate.json`.
 */
import { describe, expect, it } from "vitest";
import {
  DECORRELATION_DELAY,
  DECORRELATION_SIZE,
  bs2051Name,
  decorrelationFilters,
  mt19937,
} from "../src/model/decorrelate";
import { SPEAKER_LAYOUTS } from "../src/model/spatial";
import reference from "./bs2127/decorrelate.json";

interface ILayoutRef {
  readonly channels: readonly string[];
  readonly filters: readonly (readonly number[])[];
}

describe("BS.2127 §7.4 — décorrélation, comparée au renderer de l'UER", () => {
  it("MT19937 : les tirages bruts de numpy, graine 0 à 7", () => {
    for (const [seed, values] of Object.entries(reference.mt19937))
      expect(Array.from(mt19937(Number(seed), values.length))).toEqual(values);
  });

  for (const [adm, name] of [
    ["0+5+0", "5.1"],
    ["0+7+0", "7.1"],
  ] as const) {
    it(`${name} : un filtre par canal, au nom BS.2051, égal à la référence (1e-12)`, () => {
      const ref = (reference.layouts as Record<string, ILayoutRef>)[adm];
      if (ref === undefined) throw new Error(adm);
      const speakers = SPEAKER_LAYOUTS[name];
      const filters = decorrelationFilters(name);
      let worst = 0;
      ref.channels.forEach((label, i) => {
        const s = speakers.find((sp) => bs2051Name(sp) === label);
        if (s === undefined) throw new Error(`${label} absent de ${name}`);
        const f = filters.find((x) => x.channel === s.channel)?.filter;
        if (f === undefined) throw new Error(label);
        expect(f.length).toBe(DECORRELATION_SIZE);
        (ref.filters[i] ?? []).forEach((v, n) => {
          worst = Math.max(worst, Math.abs((f[n] ?? 0) - v));
        });
      });
      expect(worst).toBeLessThan(1e-12);
    });
  }

  it("passe-tout : énergie 1, et deux enceintes peu corrélées", () => {
    const [a, b] = decorrelationFilters("7.1");
    if (a === undefined || b === undefined) throw new Error("7.1");
    const energy = a.filter.reduce((s, v) => s + v * v, 0);
    expect(energy).toBeCloseTo(1, 10);
    const cross = a.filter.reduce((s, v, n) => s + v * (b.filter[n] ?? 0), 0);
    expect(Math.abs(cross)).toBeLessThan(0.2);
    expect(DECORRELATION_DELAY).toBe(255);
  });
});
