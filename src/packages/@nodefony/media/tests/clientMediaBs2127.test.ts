/**
 * ITU-R BS.2127-1 sur une couche horizontale (ADR D23) : les gains de la lib
 * comparés à ceux du renderer de référence de l'UER (`ear` 2.1.0), écrits
 * par `tests/bs2127/reference.py` dans `reference.json`.
 */
import { describe, expect, it } from "vitest";
import {
  bs2127Panner,
  direction,
  extentMod,
} from "../src/model/bs2127";
import { SPEAKER_LAYOUTS } from "../src/model/spatial";
import reference from "./bs2127/reference.json";

interface ICase {
  readonly az: number;
  readonly el: number;
  readonly d: number;
  readonly w: number;
  readonly h: number;
  readonly point?: readonly number[];
  readonly gains?: readonly number[];
}
interface ILayoutRef {
  readonly channels: readonly string[];
  readonly cases: readonly ICase[];
}

const LAYOUTS = { "0+5+0": "5.1", "0+7+0": "7.1" } as const;
const TOLERANCE = 1e-6;

describe("BS.2127 — couche horizontale, comparée au renderer de l'UER", () => {
  for (const [adm, name] of Object.entries(LAYOUTS)) {
    const ref = (reference.layouts as Record<string, ILayoutRef>)[adm];
    if (ref === undefined) throw new Error(`pas de référence ${adm}`);
    const speakers = SPEAKER_LAYOUTS[name];
    // M+030 (ADM, positif à gauche) → l'enceinte de la lib à −30°.
    const channelOf = ref.channels.map((label) => {
      const az = -Number(label.slice(1));
      const s = speakers.find((sp) => !sp.lfe && sp.azimuth === az + 0);
      if (s === undefined) throw new Error(`${label} absent de ${name}`);
      return s.channel;
    });
    const panner = bs2127Panner(name);
    if (panner === null) throw new Error(`${name} refusé`);
    const out = new Float64Array(panner.channels);

    it(`${name} : point (§6.1), ${ref.cases.filter((c) => c.point).length} directions`, () => {
      let worst = 0;
      for (const c of ref.cases) {
        if (c.point === undefined) continue;
        const [x, y, z] = direction(-c.az, c.el);
        panner.point(x, y, z, out);
        c.point.forEach((g, i) => {
          worst = Math.max(worst, Math.abs((out[channelOf[i] ?? 0] ?? 0) - g));
        });
      }
      expect(worst).toBeLessThan(TOLERANCE);
    });

    it(`${name} : étendue (§7.3.8), ${ref.cases.filter((c) => c.gains).length} cas`, () => {
      let worst = 0;
      let at = "";
      for (const c of ref.cases) {
        if (c.gains === undefined) continue;
        const [x, y, z] = direction(-c.az, c.el);
        panner.extent(x * c.d, y * c.d, z * c.d, c.w, c.h, out);
        c.gains.forEach((g, i) => {
          const e = Math.abs((out[channelOf[i] ?? 0] ?? 0) - g);
          if (e > worst) {
            worst = e;
            at = JSON.stringify({ ...c, gains: undefined });
          }
        });
      }
      expect(worst, at).toBeLessThan(TOLERANCE);
    });
  }

  it("le LFE reste à 0, la puissance à 1", () => {
    const p = bs2127Panner("5.1");
    if (p === null) throw new Error("5.1 refusé");
    const out = new Float64Array(p.channels);
    for (const [az, el] of [
      [0, 0],
      [70, 45],
      [180, 89],
      [-110, -60],
    ] as const) {
      const [x, y, z] = direction(az, el);
      p.point(x, y, z, out);
      expect(out[3]).toBe(0);
      expect(Math.hypot(...out)).toBeCloseTo(1, 12);
    }
  });

  it("au zénith, toutes les enceintes de la couche à égalité (1/√n)", () => {
    const p = bs2127Panner("7.1");
    if (p === null) throw new Error("7.1 refusé");
    const out = new Float64Array(p.channels);
    p.point(0, 0, 1, out);
    for (const s of SPEAKER_LAYOUTS["7.1"])
      expect(out[s.channel]).toBeCloseTo(s.lfe ? 0 : 1 / Math.sqrt(7), 12);
  });

  it("refuse une couche qui ne fait pas le tour (arc ≥ 180°) ou une enceinte haute", () => {
    expect(
      bs2127Panner([
        { channel: 0, azimuth: -30 },
        { channel: 1, azimuth: 30 },
        { channel: 2, azimuth: 0 },
      ]),
    ).toBeNull();
    expect(
      bs2127Panner([
        { channel: 0, azimuth: -30 },
        { channel: 1, azimuth: 30 },
        { channel: 2, azimuth: 180 },
        { channel: 3, azimuth: 45, elevation: 45 },
      ]),
    ).toBeNull();
  });

  it("extentMod (§7.3.8.2.1) : 360° à distance 0, inchangée à 1", () => {
    expect(extentMod(30, 0)).toBeCloseTo(360, 9);
    expect(extentMod(30, 1)).toBeCloseTo(30, 9);
    expect(extentMod(30, 2)).toBeLessThan(30);
    expect(extentMod(0, 1)).toBe(0);
  });
});
