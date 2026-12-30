/**
 * Les sources générées (ADR `0034-media-contrat.md`, D19) : la mire comparée,
 * zone par zone, aux tables de SMPTE RP 219-1:2014 (annexes B et C) ; le son
 * d'alignement aux textes de l'UER (R 68, R 49, Tech 3304) et de la SMPTE
 * (RP 155). Les valeurs attendues sont RECOPIÉES des normes, pas recalculées :
 * le code passe par les formules de BT.709, le test par les tables.
 */
import { describe, expect, it, vi } from "vitest";
import {
  blip,
  colorBars,
  EBU_R68_CREST,
  GenerateError,
  LEADER_FLASH_S,
  LEADER_LAST_DIGIT,
  LEADER_S,
  lineup,
  SMPTE_RP155_CREST,
} from "../src/generate";
import type { IYuvImage } from "../src/generate";
import {
  ALIGNMENT_RMS_DBFS,
  calibrationNoise,
  pluge,
  ST2095_RMS_DBFS,
} from "../src/generate";
import { fft } from "../src/generate/fft";
import { LIFE_MS } from "./patience";

// Tout ce fichier est du CALCUL (mires, bruits de 2^19 échantillons, FFT) :
// rien n'y attend rien. Le délai de vitest n'y est qu'une borne de vie
// (`patience.ts`) — à 5 s, « blanc » (0,5 s seul) rougissait sous charge.
vi.setConfig({ testTimeout: LIFE_MS });

/** Codes [Y, Cb, Cr] des tables B.1 à B.8, en 8, 10 et 12 bits. */
const B: Record<string, readonly (readonly [number, number, number])[]> = {
  white75: [
    [180, 128, 128],
    [721, 512, 512],
    [2884, 2048, 2048],
  ],
  yellow75: [
    [168, 44, 136],
    [674, 176, 543],
    [2694, 704, 2171],
  ],
  cyan75: [
    [145, 147, 44],
    [581, 589, 176],
    [2325, 2356, 704],
  ],
  green75: [
    [133, 63, 52],
    [534, 253, 207],
    [2136, 1012, 827],
  ],
  magenta75: [
    [63, 193, 204],
    [251, 771, 817],
    [1004, 3084, 3269],
  ],
  red75: [
    [51, 109, 212],
    [204, 435, 848],
    [815, 1740, 3392],
  ],
  blue75: [
    [28, 212, 120],
    [111, 848, 481],
    [446, 3392, 1925],
  ],
  gray40: [
    [104, 128, 128],
    [414, 512, 512],
    [1658, 2048, 2048],
  ],
  cyan100: [
    [188, 154, 16],
    [754, 615, 64],
    [3015, 2459, 256],
  ],
  blue100: [
    [32, 240, 118],
    [127, 960, 471],
    [509, 3840, 1884],
  ],
  white100: [
    [235, 128, 128],
    [940, 512, 512],
    [3760, 2048, 2048],
  ],
  plusI: [
    [61, 103, 157],
    [245, 412, 629],
    [982, 1648, 2516],
  ],
  minusI: [
    [61, 153, 99],
    [244, 612, 395],
    [976, 2448, 1580],
  ],
  yellow100: [
    [219, 16, 138],
    [877, 64, 553],
    [3507, 256, 2212],
  ],
  black: [
    [16, 128, 128],
    [64, 512, 512],
    [256, 2048, 2048],
  ],
  red100: [
    [63, 102, 240],
    [250, 409, 960],
    [1001, 1637, 3840],
  ],
  plusQ: [
    [35, 174, 152],
    [141, 697, 606],
    [564, 2787, 2425],
  ],
  gray15: [
    [49, 128, 128],
    [195, 512, 512],
    [782, 2048, 2048],
  ],
  minus2: [
    [12, 128, 128],
    [46, 512, 512],
    [186, 2048, 2048],
  ],
  plus2: [
    [20, 128, 128],
    [82, 512, 512],
    [326, 2048, 2048],
  ],
  plus4: [
    [25, 128, 128],
    [99, 512, 512],
    [396, 2048, 2048],
  ],
};

/** Tables C.1 / C.2 (b) et C.3 / C.4 (b), Table C.5. */
const C = {
  1920: {
    h: [630, 90, 90, 90, 90, 90],
    p1: [240, 206, 206, 206, 204, 206, 206, 206, 240],
    p4: [240, 308, 412, 170, 68, 70, 68, 70, 68, 206, 240],
  },
  1280: {
    h: [420, 60, 60, 60, 60, 60],
    p1: [160, 138, 136, 138, 136, 138, 136, 138, 160],
    p4: [160, 206, 274, 116, 46, 44, 46, 46, 44, 138, 160],
  },
} as const;

/** Milieu de la zone `i` d'une suite de largeurs. */
const mid = (w: readonly number[], i: number): number =>
  w.slice(0, i).reduce((s, x) => s + x, 0) + Math.floor((w[i] ?? 0) / 2);
/** Début de la zone `i`. */
const start = (w: readonly number[], i: number): number =>
  w.slice(0, i).reduce((s, x) => s + x, 0);

/** [Y, Cb, Cr] lus en (x, y). */
const px = (img: IYuvImage, x: number, y: number): [number, number, number] => {
  const cw = img.width / 2;
  const ys = img.width * img.height;
  const cs = cw * (img.height / 2);
  const ci = Math.floor(y / 2) * cw + Math.floor(x / 2);
  return [
    img.data[y * img.width + x] ?? -1,
    img.data[ys + ci] ?? -1,
    img.data[ys + cs + ci] ?? -1,
  ];
};

describe("media/generate — mire SMPTE RP 219-1 (D19)", () => {
  for (const [a, b] of [
    [1920, 1080],
    [1280, 720],
  ] as const) {
    for (const bits of [8, 10, 12] as const) {
      const n = (bits - 8) / 2;
      const t = C[a];
      const row = (k: number): number =>
        t.h.slice(0, k).reduce((s, x) => s + x, 0) +
        Math.floor((t.h[k] ?? 0) / 2);
      it(`${a} × ${b}, ${bits} bits : chaque zone porte les codes de l'annexe B, aux largeurs de l'annexe C`, () => {
        const img = colorBars({ width: a, height: b, bits });
        expect(img.format).toBe(
          bits === 8 ? "I420" : bits === 10 ? "I420P10" : "I420P12",
        );
        expect(img.data.length).toBe(a * b * 1.5);
        const check = (x: number, y: number, z: string): void => {
          expect(px(img, x, y), `${z} en (${x}, ${y})`).toEqual(B[z]?.[n]);
        };
        // Motif 1.
        const p1 = [
          "gray40",
          "white75",
          "yellow75",
          "cyan75",
          "green75",
          "magenta75",
          "red75",
          "blue75",
          "gray40",
        ];
        p1.forEach((z, i) => check(mid(t.p1, i), row(0), z));
        // Motif 2 : cyan 100, *2 (blanc 75), blanc 75 sous les barres, bleu 100.
        check(mid(t.p1, 0), row(1), "cyan100");
        check(mid(t.p1, 1), row(1), "white75");
        check(mid(t.p1, 4), row(1), "white75");
        check(mid(t.p1, 7), row(1), "white75");
        check(mid(t.p1, 8), row(1), "blue100");
        // Motif 3 : jaune 100, *3 noir, rampe, blanc 100 sous le bleu, rouge 100.
        check(mid(t.p1, 0), row(2), "yellow100");
        check(mid(t.p1, 1), row(2), "black");
        check(mid(t.p1, 7), row(2), "white100");
        check(mid(t.p1, 8), row(2), "red100");
        // Motif 4, les trois tiers.
        const p4 = [
          "gray15",
          "black",
          "white100",
          "black",
          "minus2",
          "black",
          "plus2",
          "black",
          "plus4",
          "black",
          "gray15",
        ];
        for (const k of [3, 4, 5])
          p4.forEach((z, i) => check(mid(t.p4, i), row(k), z));
      });
    }
  }

  it("les frontières tombent aux largeurs de la Table C.1 : le milieu du front entre deux échantillons", () => {
    const img = colorBars({ width: 1920, height: 1080, bits: 12 });
    // Gris 40 % (1658) → blanc 75 % (2884), à x = 240.
    const y0 = px(img, 239, 100)[0];
    const y1 = px(img, 240, 100)[0];
    expect(Math.abs(y0 + y1 - (1658 + 2884))).toBeLessThanOrEqual(2);
  });

  it("le front fait 55 ns ±10 % de 10 à 90 % (§4.2), soit 3,68 à 4,49 échantillons à 74,25 MHz", () => {
    const img = colorBars({ width: 1920, height: 1080, bits: 12 });
    const y = 1000; // motif 4, tiers du haut
    const x0 = start(C[1920].p4, 2); // noir (256) → blanc 100 % (3760)
    const line = Array.from(
      { length: 20 },
      (_, i) => px(img, x0 - 10 + i, y)[0],
    );
    const cross = (level: number): number => {
      const v = 256 + (3760 - 256) * level;
      const i = line.findIndex((s) => s >= v);
      const p = line[i - 1] ?? 0;
      const q = line[i] ?? 0;
      return i - 1 + (v - p) / (q - p);
    };
    const rise = cross(0.9) - cross(0.1);
    expect(rise).toBeGreaterThanOrEqual(3.68);
    expect(rise).toBeLessThanOrEqual(4.49);
    // Positif : aucun dépassement.
    expect(Math.max(...line)).toBeLessThanOrEqual(3760);
    expect(Math.min(...line)).toBeGreaterThanOrEqual(256);
  });

  it("la rampe monte du noir au blanc, sans jamais redescendre", () => {
    const img = colorBars({ width: 1920, height: 1080 });
    const y = 630 + 90 + 45;
    const x0 = start(C[1920].p1, 2);
    const x1 = start(C[1920].p1, 7);
    const ramp = Array.from(
      { length: x1 - x0 - 10 },
      (_, i) => px(img, x0 + 5 + i, y)[0],
    );
    for (let i = 1; i < ramp.length; i++)
      expect(ramp[i]).toBeGreaterThanOrEqual(ramp[i - 1] ?? 0);
    expect(ramp[0]).toBeLessThanOrEqual(18);
    expect(ramp.at(-1)).toBeGreaterThanOrEqual(233);
  });

  it("−I en *2 met +Q en *3 (§4.1) ; +I laisse *3 au noir", () => {
    const minus = colorBars({ width: 1920, height: 1080, chroma: "-I" });
    expect(px(minus, mid(C[1920].p1, 1), 675)).toEqual(B["minusI"]?.[0]);
    expect(px(minus, mid(C[1920].p1, 1), 765)).toEqual(B["plusQ"]?.[0]);
    const plus = colorBars({ width: 1920, height: 1080, chroma: "+I" });
    expect(px(plus, mid(C[1920].p1, 1), 675)).toEqual(B["plusI"]?.[0]);
    expect(px(plus, mid(C[1920].p1, 1), 765)).toEqual(B["black"]?.[0]);
    const w100 = colorBars({ width: 1920, height: 1080, chroma: "white100" });
    expect(px(w100, mid(C[1920].p1, 1), 675)).toEqual(B["white100"]?.[0]);
  });

  it("sous le noir et au-dessus du blanc (*5, *6, ensemble) : 1 et 254 au milieu du tiers central (Table B.8)", () => {
    const img = colorBars({ width: 1920, height: 1080, extremes: true });
    const y = 630 + 90 + 90 + 90 + 45;
    expect(px(img, mid(C[1920].p4, 1), y)[0]).toBe(1);
    expect(px(img, mid(C[1920].p4, 2), y)[0]).toBe(254);
    // Les tiers du haut et du bas restent noir et blanc.
    expect(px(img, mid(C[1920].p4, 1), 1000)[0]).toBe(16);
    expect(px(img, mid(C[1920].p4, 2), 1000)[0]).toBe(235);
    const ten = colorBars({
      width: 1920,
      height: 1080,
      extremes: true,
      bits: 10,
    });
    expect(px(ten, mid(C[1920].p4, 1), y)[0]).toBe(4);
    expect(px(ten, mid(C[1920].p4, 2), y)[0]).toBe(1019);
  });

  it("*1 et *4 réglables : un autre gris", () => {
    const img = colorBars({ width: 1920, height: 1080, gray1: 0, gray4: 100 });
    expect(px(img, 100, 300)).toEqual(B["black"]?.[0]);
    expect(px(img, 100, 1000)).toEqual(B["white100"]?.[0]);
  });

  it("une autre taille : les fractions de la ligne, frontières paires, rien de perdu", () => {
    const img = colorBars({ width: 1024, height: 576 });
    expect(img.data.length).toBe(1024 * 576 * 1.5);
    // d = 1024/8 = 128 : gris 40 % puis blanc 75 %.
    expect(px(img, 60, 100)).toEqual(B["gray40"]?.[0]);
    expect(px(img, 128 + 55, 100)).toEqual(B["white75"]?.[0]);
    expect(px(img, 1024 - 60, 100)).toEqual(B["gray40"]?.[0]);
    // 7/12 × 576 = 336 : le motif 2 commence là.
    expect(px(img, 60, 340)).toEqual(B["cyan100"]?.[0]);
  });

  it("barres UER 100/0/75/0 (BT.471-1, Fig. 1 b) : huit barres, blanc 100 % à noir", () => {
    const img = colorBars({ width: 1920, height: 1080, pattern: "ebu" });
    const z = [
      "white100",
      "yellow75",
      "cyan75",
      "green75",
      "magenta75",
      "red75",
      "blue75",
      "black",
    ];
    z.forEach((name, i) =>
      expect(px(img, 120 + 240 * i, 540), name).toEqual(B[name]?.[0]),
    );
  });

  it("la disposition, en octets, pour WebCodecs ; BT.709 plage réduite", () => {
    const img = colorBars({ width: 1920, height: 1080, bits: 10 });
    expect(img.layout).toEqual([
      { offset: 0, stride: 3840 },
      { offset: 1920 * 1080 * 2, stride: 1920 },
      { offset: 1920 * 1080 * 2 + 960 * 540 * 2, stride: 1920 },
    ]);
    expect(img.colorSpace).toEqual({
      primaries: "bt709",
      transfer: "bt709",
      matrix: "bt709",
      fullRange: false,
    });
  });

  it("refus codés : dimensions impaires ou nulles, réglages hors bornes", () => {
    const fault = (f: () => unknown): string | undefined => {
      try {
        f();
      } catch (e) {
        return e instanceof GenerateError ? e.reason : "autre";
      }
      return undefined;
    };
    expect(fault(() => colorBars({ width: 1921, height: 1080 }))).toBe("size");
    expect(fault(() => colorBars({ width: 0, height: 1080 }))).toBe("size");
    expect(
      fault(() => colorBars({ width: 1920, height: 1080, gray1: 120 })),
    ).toBe("option");
    expect(
      fault(() =>
        lineup({ sampleRate: 48_000, channels: "7.1", sequence: "blits" }),
      ),
    ).toBe("option");
    expect(fault(() => lineup({ sampleRate: 48_000, crest: 0 }))).toBe(
      "option",
    );
  });
});

/** Les échantillons de `t0` à `t1` (s) d'une voie. */
const span = (
  c: Float32Array | undefined,
  rate: number,
  t0: number,
  t1: number,
): Float32Array =>
  (c ?? new Float32Array(0)).subarray(
    Math.round(t0 * rate),
    Math.round(t1 * rate),
  );
const peak = (s: Float32Array): number =>
  s.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
/** Passages par zéro (changements de signe) : deux par période. */
const crossings = (s: Float32Array): number => {
  let n = 0;
  for (let i = 1; i < s.length; i++)
    if ((s[i - 1] ?? 0) < 0 !== (s[i] ?? 0) < 0) n++;
  return n;
};

describe("media/generate — son d'alignement (D19)", () => {
  it("stéréo, 48 kHz : 1 kHz en crête 1/8 (R 68), gauche coupée 0,25 s en fin de période de 3 s (R 49)", () => {
    const s = lineup({ sampleRate: 48_000 });
    expect(s.seconds).toBe(3);
    expect(s.crest).toBe(EBU_R68_CREST);
    const [l, r] = s.channels;
    expect(l?.length).toBe(144_000);
    expect(peak(span(r, 48_000, 0, 3))).toBeCloseTo(0.125, 6);
    expect(peak(span(l, 48_000, 2.75, 3))).toBe(0);
    expect(peak(span(l, 48_000, 2.7, 2.75))).toBeCloseTo(0.125, 6);
    // Cohérentes et en phase (note 3) : identiques tant que la gauche sonne.
    expect(span(l, 48_000, 0, 2.75)).toEqual(span(r, 48_000, 0, 2.75));
    // 1 kHz : 2 passages par zéro par période.
    expect(crossings(span(r, 48_000, 0, 1))).toBeGreaterThanOrEqual(1998);
    expect(crossings(span(r, 48_000, 0, 1))).toBeLessThanOrEqual(2001);
  });

  it("en boucle : la phase continue d'un tour à l'autre (3 000 périodes en 3 s)", () => {
    const [, r] = lineup({ sampleRate: 48_000 }).channels;
    const step = 0.125 * Math.sin((2 * Math.PI * 1000) / 48_000);
    expect(r?.[0]).toBeCloseTo(0, 9);
    expect(r?.[1]).toBeCloseTo(step, 6);
    expect(r?.[143_999]).toBeCloseTo(-step, 6);
  });

  it("44,1 kHz : 132 300 échantillons, la coupure à 121 275 (2,75 s), sur un zéro", () => {
    const [l] = lineup({ sampleRate: 44_100 }).channels;
    expect(l?.length).toBe(132_300);
    expect(peak(span(l, 44_100, 2.75, 3))).toBe(0);
    expect(Math.abs(l?.[121_274] ?? 1)).toBeLessThan(
      0.125 * Math.sin((2 * Math.PI * 1000) / 44_100) + 1e-6,
    );
  });

  it("SMPTE RP 155 : crête 1/10 (−20 dBFS) ; mono : 1 kHz continu (R 49, Table 1)", () => {
    const s = lineup({
      sampleRate: 48_000,
      crest: SMPTE_RP155_CREST,
      channels: "mono",
    });
    expect(s.channels.length).toBe(1);
    expect(peak(span(s.channels[0], 48_000, 0, 1))).toBeCloseTo(0.1, 6);
  });

  it("BLITS (Tech 3304 §4.1) : 13,4 s, idents de 600 ms, « stéréo » à 1 kHz, phase à 2 kHz 6 dB plus bas", () => {
    const rate = 48_000;
    const s = lineup({ sampleRate: rate, channels: "5.1" });
    expect(s.seconds).toBe(13.4);
    const [L, R, C2, LFE, SL, SR] = s.channels;
    expect(L?.length).toBe(643_200);
    // §1 : L 880 Hz de 0 à 0,6 s, puis rien jusqu'au §2.
    expect(crossings(span(L, rate, 0, 0.6))).toBeGreaterThanOrEqual(1054);
    expect(crossings(span(L, rate, 0, 0.6))).toBeLessThanOrEqual(1057);
    expect(peak(span(L, rate, 0.6, 4.8))).toBe(0);
    expect(peak(span(R, rate, 0, 0.8))).toBe(0);
    expect(peak(span(R, rate, 0.8, 1.4))).toBeCloseTo(0.125, 3);
    expect(crossings(span(C2, rate, 1.6, 2.2))).toBeGreaterThanOrEqual(1582);
    expect(crossings(span(LFE, rate, 2.4, 3.0))).toBeGreaterThanOrEqual(97);
    expect(crossings(span(LFE, rate, 2.4, 3.0))).toBeLessThanOrEqual(100);
    expect(peak(span(SL, rate, 3.2, 3.8))).toBeGreaterThan(0.12);
    expect(peak(span(SR, rate, 4.0, 4.6))).toBeGreaterThan(0.12);
    expect(peak(span(SR, rate, 4.6, 4.8))).toBe(0);
    // §2 : R continu 4,8 → 9,9 ; L coupé 5,8 → 6,1, 6,4 → 6,7, 7,0 → 7,3, 7,6 → 7,9.
    expect(peak(span(R, rate, 9.9, 10.2))).toBe(0);
    for (const [t0, t1] of [
      [5.8, 6.1],
      [6.4, 6.7],
      [7.0, 7.3],
      [7.6, 7.9],
    ] as const)
      expect(peak(span(L, rate, t0, t1))).toBe(0);
    expect(peak(span(L, rate, 7.9, 9.9))).toBeCloseTo(0.125, 3);
    // §3 : 2 kHz en phase sur les six voies, 3 s, puis 200 ms de silence.
    const low = 0.125 * 10 ** (-6 / 20);
    for (const c of s.channels) {
      expect(peak(span(c, rate, 10.2, 13.2))).toBeCloseTo(low, 3);
      expect(peak(span(c, rate, 13.2, 13.4))).toBe(0);
    }
    expect(span(LFE, rate, 10.2, 13.2)).toEqual(span(L, rate, 10.2, 13.2));
  });

  it("séquence UER en 7.1 (Tech 3304 §4.2) : 3 s de ton, puis chaque voie seule dans l'ordre horaire, LFE à 80 Hz", () => {
    const rate = 48_000;
    const s = lineup({ sampleRate: rate, channels: "7.1" });
    // 7 voies principales : identification 8 s (note 1), tour de 11 s.
    expect(s.seconds).toBe(11);
    // Ordre de la lib (D14) : L R C LFE BL BR SL SR ; horaire depuis L :
    // L, C, R, SR, BR, BL, SL.
    const order = [0, 2, 1, 7, 5, 4, 6];
    order.forEach((c, i) => {
      const ch = s.channels[c];
      expect(peak(span(ch, rate, 0, 3)), `voie ${c}, ton commun`).toBeCloseTo(
        0.125,
        3,
      );
      expect(
        peak(span(ch, rate, 3.5 + i, 4 + i)),
        `voie ${c}, ident n° ${i}`,
      ).toBeCloseTo(0.125, 3);
      expect(peak(span(ch, rate, 3, 3.5 + i))).toBe(0);
      expect(peak(span(ch, rate, 4 + i, 11))).toBe(0);
    });
    const lfe = s.channels[3];
    expect(crossings(span(lfe, rate, 0, 11))).toBeGreaterThanOrEqual(1758);
    expect(crossings(span(lfe, rate, 0, 11))).toBeLessThanOrEqual(1761);
  });

  it("séquence UER en 5.1 sur demande : tour de 9 s (identification 6 s, note 1)", () => {
    const s = lineup({ sampleRate: 48_000, channels: "5.1", sequence: "ebu" });
    expect(s.seconds).toBe(9);
    // Horaire depuis L : L, C, R, SR, SL.
    expect(peak(span(s.channels[5], 48_000, 6.5, 7))).toBeCloseTo(0.125, 3);
    expect(peak(span(s.channels[4], 48_000, 7.5, 8))).toBeCloseTo(0.125, 3);
  });
});

describe("media/generate — le blip de l'amorce (D19 5)", () => {
  it("48 kHz, 25 i/s : une image (1 920 échantillons), 40 périodes de 1 kHz, crête 1/8 (R 68), de zéro à zéro", () => {
    const b = blip({ sampleRate: 48_000 });
    expect(b.length).toBe(1920);
    expect(b[0]).toBe(0);
    expect(b[1]).toBeCloseTo(
      0.125 * Math.sin((2 * Math.PI * 1000) / 48_000),
      7,
    );
    expect(b[12]).toBeCloseTo(0.125, 6);
    expect(peak(b)).toBeCloseTo(0.125, 6);
    // Le dernier échantillon précède un passage par zéro montant : la suite (du silence) ne claque pas.
    expect(b[1919]).toBeCloseTo(
      -0.125 * Math.sin((2 * Math.PI * 1000) / 48_000),
      6,
    );
    expect(crossings(b)).toBeGreaterThanOrEqual(78);
    expect(crossings(b)).toBeLessThanOrEqual(80);
  });

  it("44,1 kHz : 1 764 échantillons ; 50 i/s : 960 ; crête au choix", () => {
    expect(blip({ sampleRate: 44_100 }).length).toBe(1764);
    expect(blip({ sampleRate: 48_000, rate: 50 }).length).toBe(960);
    expect(peak(blip({ sampleRate: 48_000, crest: 0.1 }))).toBeCloseTo(0.1, 6);
  });

  it("l'amorce : 10 s, flash et blip à 2 s du 0, dernier chiffre 3 (R 49 Table 2 ; R 37)", () => {
    expect([LEADER_S, LEADER_FLASH_S, LEADER_LAST_DIGIT]).toEqual([10, 2, 3]);
  });

  it("refuse un réglage hors bornes", () => {
    expect(() => blip({ sampleRate: 100 })).toThrow(GenerateError);
    expect(() => blip({ sampleRate: 48_000, crest: 2 })).toThrow(GenerateError);
    expect(() => blip({ sampleRate: 48_000, rate: 0 })).toThrow(GenerateError);
  });
});

describe("media/generate — PLUGE UIT-R BT.814-4 (D19)", () => {
  const lum = (img: IYuvImage, x: number, y: number): number =>
    img.data[y * img.width + x] ?? -1;
  for (const bits of [8, 10, 12] as const) {
    const k = 2 ** (bits - 8);
    it(`1920 × 1080, ${bits} bits : les niveaux de la Table 2 aux places des Tables 4 et 5 (bornes incluses)`, () => {
      const img = pluge({ width: 1920, height: 1080, bits });
      // Lignes de BT.709 : la ligne L est la rangée L − 42.
      const row = (l: number): number => l - 42;
      expect(lum(img, 0, 0)).toBe(16 * k);
      // Le carré au niveau haut : Sd 888 à Se 1031, Le 510 à Lf 653.
      expect(lum(img, 888, row(510))).toBe(235 * k);
      expect(lum(img, 1031, row(653))).toBe(235 * k);
      expect(lum(img, 887, row(510))).toBe(16 * k);
      expect(lum(img, 1032, row(653))).toBe(16 * k);
      expect(lum(img, 960, row(509))).toBe(16 * k);
      // À droite, Sf 1320 à Sg 1607 : plus clair Lb 366 à Ld 509, plus sombre Lg 654 à Li 797.
      expect(lum(img, 1320, row(366))).toBe(20 * k);
      expect(lum(img, 1607, row(509))).toBe(20 * k);
      expect(lum(img, 1320, row(654))).toBe(12 * k);
      expect(lum(img, 1607, row(797))).toBe(12 * k);
      expect(lum(img, 1608, row(400))).toBe(16 * k);
      expect(lum(img, 1400, row(365))).toBe(16 * k);
      expect(lum(img, 1400, row(798))).toBe(16 * k);
      // À gauche, Sb 312 à Sc 599, Lc 387 à Lh 776 : 39 bandes de 10 lignes.
      const left = new Set<number>();
      for (let l = 387; l <= 776; l++) left.add(lum(img, 400, row(l)));
      expect(left).toEqual(new Set([20 * k, 12 * k]));
      expect(lum(img, 400, row(386))).toBe(16 * k);
      expect(lum(img, 400, row(777))).toBe(16 * k);
      expect(lum(img, 311, row(500))).toBe(16 * k);
      expect(lum(img, 600, row(500))).toBe(16 * k);
      // Chrominance neutre.
      const c = img.data[1920 * 1080 + 100] ?? -1;
      expect(c).toBe(128 * k);
    });
  }

  it("une autre taille : les mêmes zones, mises à l'échelle", () => {
    const img = pluge({ width: 1280, height: 720 });
    expect(lum(img, 640, 360)).toBe(235);
    expect(lum(img, 960, 260)).toBe(20);
    expect(lum(img, 960, 450)).toBe(12);
    expect(lum(img, 20, 20)).toBe(16);
  });
});

/** Valeur efficace en dBFS RMS (pleine échelle = crête 1). */
const rmsDb = (s: Float32Array, from = 0, to = s.length): number => {
  let sum = 0;
  for (let i = from; i < to; i++) sum += (s[i] ?? 0) ** 2;
  return 10 * Math.log10(sum / (to - from));
};

describe("media/generate — bruit de réglage, SMPTE ST 2095-1:2023 Table 1 (D19)", () => {
  const rate = 48_000;
  const pink = calibrationNoise({ sampleRate: rate });
  const [p] = pink.channels;
  const s = p ?? new Float32Array(0);

  it("période d'au moins 10 s (2^19 échantillons à 48 kHz), niveau −21,5 dBFS RMS à 0,10 dB", () => {
    expect(s.length).toBe(524_288);
    expect(pink.seconds).toBeGreaterThanOrEqual(10);
    expect(pink.rmsDbfs).toBe(ST2095_RMS_DBFS);
    expect(Math.abs(rmsDb(s) - -21.5)).toBeLessThanOrEqual(0.1);
  });

  it("facteur de crête entre 11,5 et 12 dB", () => {
    const top = s.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
    const crest = 20 * Math.log10(top) - rmsDb(s);
    expect(crest).toBeGreaterThanOrEqual(11.5);
    expect(crest).toBeLessThanOrEqual(12.001);
  });

  it("chaque tiers d'octave de 20 Hz à 16 kHz à −36,74 dBFS RMS ±0,25 dB", () => {
    const n = s.length;
    const re = new Float64Array(n);
    const im = new Float64Array(n);
    for (let i = 0; i < n; i++) re[i] = s[i] ?? 0;
    fft(re, im);
    // Parseval : puissance d'une bande = Σ 2|X_k|² / N² sur ses raies.
    const band = (f0: number, f1: number): number => {
      let sum = 0;
      for (
        let kk = Math.ceil((f0 * n) / rate);
        kk <= Math.floor((f1 * n) / rate);
        kk++
      )
        sum += (2 * ((re[kk] ?? 0) ** 2 + (im[kk] ?? 0) ** 2)) / (n * n);
      return 10 * Math.log10(sum);
    };
    // Centres en base 10 (k = 13 : 20 Hz … k = 42 : 16 kHz), bords à 10^(±1/20).
    for (let kk = 13; kk <= 42; kk++) {
      const fc = 1000 * 10 ** ((kk - 30) / 10);
      const level = band(fc * 10 ** (-1 / 20), fc * 10 ** (1 / 20));
      expect(
        Math.abs(level - -36.74),
        `${fc.toFixed(0)} Hz : ${level.toFixed(2)}`,
      ).toBeLessThanOrEqual(0.25);
    }
  });

  it("toute seconde à ±0,75 dB, toute fenêtre de 125 ms à ±2 dB", () => {
    for (let i = 0; i + rate <= s.length; i += rate / 4)
      expect(Math.abs(rmsDb(s, i, i + rate) - -21.5)).toBeLessThanOrEqual(0.75);
    const w = rate / 8;
    for (let i = 0; i + w <= s.length; i += w / 2)
      expect(Math.abs(rmsDb(s, i, i + w) - -21.5)).toBeLessThanOrEqual(2);
  });

  it("deux voies : décorrélées ; le même signal à chaque appel (aucun hasard)", () => {
    const two = calibrationNoise({
      sampleRate: rate,
      channels: 2,
      rmsDbfs: ALIGNMENT_RMS_DBFS,
    });
    const [a, b] = two.channels;
    let ab = 0;
    let aa = 0;
    for (let i = 0; i < (a?.length ?? 0); i++) {
      ab += (a?.[i] ?? 0) * (b?.[i] ?? 0);
      aa += (a?.[i] ?? 0) ** 2;
    }
    expect(Math.abs(ab / aa)).toBeLessThan(0.02);
    expect(Math.abs(rmsDb(a ?? s) - -18)).toBeLessThanOrEqual(0.1);
    expect(calibrationNoise({ sampleRate: rate }).channels[0]).toEqual(s);
  });

  it("blanc : même énergie par hertz — une octave haute porte 3 dB de plus que la précédente", () => {
    const [w] = calibrationNoise({ sampleRate: rate, color: "white" }).channels;
    const n = w?.length ?? 0;
    const re = new Float64Array(n);
    const im = new Float64Array(n);
    for (let i = 0; i < n; i++) re[i] = w?.[i] ?? 0;
    fft(re, im);
    const oct = (f0: number): number => {
      let sum = 0;
      for (
        let kk = Math.ceil((f0 * n) / rate);
        kk < Math.floor((2 * f0 * n) / rate);
        kk++
      )
        sum += (re[kk] ?? 0) ** 2 + (im[kk] ?? 0) ** 2;
      return 10 * Math.log10(sum);
    };
    expect(oct(2000) - oct(1000)).toBeCloseTo(3.01, 1);
    expect(oct(4000) - oct(2000)).toBeCloseTo(3.01, 1);
  });

  it("44,1 kHz : au mieux — la période passe à 2^19 (11,9 s), le niveau tient", () => {
    const [x] = calibrationNoise({ sampleRate: 44_100 }).channels;
    expect(x?.length).toBe(524_288);
    expect(Math.abs(rmsDb(x ?? s) - -21.5)).toBeLessThanOrEqual(0.1);
  });
});
