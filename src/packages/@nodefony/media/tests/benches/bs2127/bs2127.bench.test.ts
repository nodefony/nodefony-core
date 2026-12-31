/**
 * Banc du rendu ITU-R BS.2127 (ADR D23) : le coût, sur le fil principal, de
 * la préparation d'une disposition, du panner de point (§6.1) et de l'étendue
 * (§7.3.8) — un geste ou une trajectoire les appelle une dizaine de fois par
 * place et par canal source. Node (V8) : un ordre de grandeur, pas Chrome.
 *
 *   NF_BS2127_BENCH=1 npx vitest run bs2127.bench
 *   NF_BS2127_DUMP=/chemin.json …    : écrit les gains d'une grille de cas
 *   NF_BS2127_COMPARE=/chemin.json … : écart maximal avec une grille écrite avant
 *     (une optimisation ne doit rien changer : attendu, quelques 1e-16 ;
 *     le cas le pire est nommé)
 *
 * Avant de mesurer : `uptime` (la charge de la machine fausse tout).
 */
import { readFileSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { describe, expect, it } from "vitest";
import {
  SPEAKER_LAYOUTS,
  bs2127Panner,
} from "../../../src/web/spatial/index";
import type { IBs2127Panner } from "../../../src/web/spatial/index";

const RAD = Math.PI / 180;

/**
 * Direction de la lib (azimut positif à droite) → vecteur unitaire x, y, z :
 * le repère du panner (ITU-R BS.2127-1 §6.1). Écrit ici, la lib ne l'exporte
 * pas par ses entrées publiques.
 */
function direction(
  azimuth: number,
  elevation: number,
): readonly [number, number, number] {
  const az = azimuth * RAD;
  const el = elevation * RAD;
  return [
    Math.sin(az) * Math.cos(el),
    Math.cos(az) * Math.cos(el),
    Math.sin(el),
  ];
}

const ON = process.env["NF_BS2127_BENCH"] === "1";
const DUMP = process.env["NF_BS2127_DUMP"];
const COMPARE = process.env["NF_BS2127_COMPARE"];
const PASSES = 15;

/** Étendues mesurées : [nom, largeur°, hauteur°, distance ADM]. */
const SHAPES: readonly (readonly [string, number, number, number])[] = [
  ["point 0×0 d=1", 0, 0, 1],
  ["fondu 5×0 d=1", 5, 0, 1],
  ["30×0 d=1", 30, 0, 1],
  ["60×30 d=1", 60, 30, 1],
  ["30×90 d=1 (haute)", 30, 90, 1],
  ["180×90 d=1", 180, 90, 1],
  ["360×360 d=1", 360, 360, 1],
  ["0×0 d=0,5 (proche)", 0, 0, 0.5],
  ["30×0 d=2 (loin)", 30, 0, 2],
];

const median = (values: number[]): number => {
  const sorted = values.toSorted((a, b) => a - b);
  return sorted[sorted.length >> 1] ?? 0;
};

/** Une trajectoire : `count` directions qui font le tour en montant et descendant. */
function path(count: number): Float64Array {
  const p = new Float64Array(count * 3);
  for (let i = 0; i < count; i++) {
    const [x, y, z] = direction(
      (360 * i) / count - 180,
      60 * Math.sin((i * 7 * Math.PI) / count),
    );
    p[3 * i] = x;
    p[3 * i + 1] = y;
    p[3 * i + 2] = z;
  }
  return p;
}

function panner(name: "5.1" | "7.1"): IBs2127Panner {
  const p = bs2127Panner(name);
  if (p === null) throw new Error(`${name} refusé`);
  return p;
}

/** µs par appel d'`extent` sur la trajectoire (médiane des passes). */
function timeExtent(
  p: IBs2127Panner,
  dirs: Float64Array,
  w: number,
  h: number,
  d: number,
  rounds: number,
): number {
  const out = new Float64Array(p.channels);
  const count = dirs.length / 3;
  const times: number[] = [];
  let sink = 0;
  for (let pass = 0; pass < PASSES + 2; pass++) {
    const t0 = performance.now();
    for (let r = 0; r < rounds; r++)
      for (let i = 0; i < count; i++) {
        p.extent(
          (dirs[3 * i] ?? 0) * d,
          (dirs[3 * i + 1] ?? 0) * d,
          (dirs[3 * i + 2] ?? 0) * d,
          w,
          h,
          out,
        );
        sink += out[0] ?? 0;
      }
    // Les deux premières passes chauffent le moteur.
    if (pass >= 2) times.push(performance.now() - t0);
  }
  expect(Number.isFinite(sink)).toBe(true);
  return (median(times) * 1000) / (rounds * count);
}

describe.skipIf(!ON)("banc BS.2127 (D23)", () => {
  it("préparation, point, étendue", () => {
    const lines: string[] = [
      `charge (1, 5, 15 min) : ${loadavg()
        .map((l) => l.toFixed(2))
        .join(" ")}`,
    ];
    for (const name of ["5.1", "7.1"] as const) {
      // Préparation : un tableau neuf à chaque fois (le cache est par tableau).
      const cold: number[] = [];
      for (let i = 0; i < PASSES + 1; i++) {
        const layout = [...SPEAKER_LAYOUTS[name]];
        const t0 = performance.now();
        bs2127Panner(layout);
        cold.push(performance.now() - t0);
      }
      const first = cold.shift() ?? 0;
      lines.push(
        `${name} préparation : 1re ${first.toFixed(2)} ms, médiane ${median(cold).toFixed(3)} ms`,
      );
      const p = panner(name);
      const out = new Float64Array(p.channels);
      const dirs = path(720);
      const times: number[] = [];
      let sink = 0;
      for (let pass = 0; pass < PASSES + 2; pass++) {
        const t0 = performance.now();
        for (let r = 0; r < 200; r++)
          for (let i = 0; i < 720; i++) {
            p.point(
              dirs[3 * i] ?? 0,
              dirs[3 * i + 1] ?? 0,
              dirs[3 * i + 2] ?? 0,
              out,
            );
            sink += out[0] ?? 0;
          }
        if (pass >= 2) times.push(performance.now() - t0);
      }
      expect(Number.isFinite(sink)).toBe(true);
      lines.push(
        `${name} point() : ${((median(times) * 1000) / (200 * 720)).toFixed(3)} µs`,
      );
      for (const [label, w, h, d] of SHAPES)
        lines.push(
          `${name} extent ${label} : ${timeExtent(p, dirs, w, h, d, 4).toFixed(2)} µs`,
        );
    }
    console.log(lines.join("\n"));
  }, 120_000);

  it.skipIf(DUMP === undefined && COMPARE === undefined)(
    "grille de gains : écrite, ou comparée à une grille d'avant",
    () => {
      const grid: number[] = [];
      const before =
        COMPARE === undefined
          ? null
          : (JSON.parse(readFileSync(COMPARE, "utf8")) as number[]);
      let worst = 0;
      let where = "";
      const keep = (out: Float64Array, label: () => string) => {
        for (const g of out) {
          const e = Math.abs(g - (before?.[grid.length] ?? g));
          if (e > worst) {
            worst = e;
            where = label();
          }
          grid.push(g);
        }
      };
      for (const name of ["5.1", "7.1"] as const) {
        const p = panner(name);
        const out = new Float64Array(p.channels);
        for (let az = -180; az < 180; az += 7)
          for (let el = -90; el <= 90; el += 9) {
            const [x, y, z] = direction(az, el);
            p.point(x, y, z, out);
            keep(out, () => `${name} point az ${az} el ${el}`);
            for (const d of [0, 0.3, 1, 2.5])
              for (const w of [0, 3, 10, 45, 100, 200, 360])
                for (const h of [0, 7, 45, 120, 360]) {
                  p.extent(x * d, y * d, z * d, w, h, out);
                  keep(out, () => `${name} az ${az} el ${el} d ${d} ${w}×${h}`);
                }
          }
      }
      if (DUMP !== undefined) writeFileSync(DUMP, JSON.stringify(grid));
      if (before !== null) {
        expect(before.length).toBe(grid.length);
        console.log(
          `écart maximal sur ${grid.length} gains : ${worst.toExponential(2)} (${where})`,
        );
        expect(worst).toBeLessThan(1e-12);
      }
    },
    120_000,
  );
});
