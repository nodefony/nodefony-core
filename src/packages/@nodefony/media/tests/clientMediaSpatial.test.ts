/*
 * Spatialisation (ADR `0034-media-contrat.md`, D14 ; nodefony-core#1098).
 *
 * Deux moitiés :
 *  - le MODÈLE (`model/spatial.ts`), pur : conventions d'angle, tables 5.1 et
 *    7.1, gains VBAP, replis, dispositions prédéfinies — sans contexte audio ;
 *  - le RENDU (`web/engine/Spatializer.ts`) en rendu réel sous Node, dans un
 *    `OfflineAudioContext` à 8 canaux (`node-web-audio-api` 2.2.0) : on juge les
 *    ÉCHANTILLONS de chaque canal de sortie.
 *
 * Le HRTF de `node-web-audio-api` vient d'un autre sujet (IRC_1003) que celui
 * des navigateurs (IRCAM composite) : ses tests jugent des INDICES (écart de
 * niveau entre les oreilles), jamais des échantillons.
 */
import { OfflineAudioContext } from "node-web-audio-api";
import { describe, expect, it, vi } from "vitest";
import { bs2127Panner } from "../src/model/bs2127";
import { MediaPolicyError, allows } from "../src/model/policy";
import {
  FRONT,
  HEIGHT_ELEVATION,
  SPEAKER_LAYOUTS,
  SpatialError,
  activePair,
  assertChannels,
  distanceGain,
  fromItuAzimuth,
  frontPair,
  sphericalHarmonics,
  busChannels,
  layoutChannels,
  layoutPreset,
  modeChannels,
  nextPosition,
  normalizeAzimuth,
  resolveLayout,
  stereoPan,
  toCartesian,
  vbapGains,
  vbapPanner,
} from "../src/model/spatial";
import type {
  ISourcePosition,
  ISpeaker,
  ListeningMode,
} from "../src/model/spatial";
import type { SourceKind } from "../src/model/types";
import {
  createDiffusion,
  createSpatializer,
} from "../src/web/spatial/Spatializer";
import type {
  Diffusion,
  IMatrixOptions,
  ISpatializerOptions,
} from "../src/web/spatial/Spatializer";
import { maxDifference, noise, sine } from "../src/web/testing/signals";
import { renderChannels, renderScene } from "./offlineRender";
import { cpuMs, LIFE_MS } from "./patience";
import {
  binauralFiltersAt,
  createBinauralDecoder,
} from "../src/web/spatial/Binaural";
import { KU100 } from "../src/web/spatial/ku100";
import type { IBinauralFilters } from "../src/model/spatial";

// Ce fichier est du CALCUL (rendus hors ligne à 8 canaux, convolutions) : le
// délai de vitest n'y est qu'une borne de vie (`patience.ts`) — 5 s, puis
// 30 s, rougissaient sous charge sans rien juger.
vi.setConfig({ testTimeout: LIFE_MS });

const SR = 48_000;
const SEVEN_ONE: ListeningMode = { mode: "speakers", layout: "7.1" };
const FIVE_ONE: ListeningMode = { mode: "speakers", layout: "5.1" };

// ── Outils de mesure (purs) ──

const db = (x: number): number => (x > 0 ? 20 * Math.log10(x) : -Infinity);

function rmsOf(a: Float32Array, from: number, to = a.length): number {
  const start = Math.round(from);
  let s = 0;
  for (let i = start; i < to; i++) s += (a[i] ?? 0) ** 2;
  return Math.sqrt(s / (to - start));
}

/** Plus grande dérivée seconde entre `from` et `to` : une discontinuité s'y voit. */
function curve(a: Float32Array, from: number, to = a.length): number {
  let m = 0;
  for (let i = Math.round(from) + 2; i < to; i++)
    m = Math.max(
      m,
      Math.abs((a[i] ?? 0) - 2 * (a[i - 1] ?? 0) + (a[i - 2] ?? 0)),
    );
  return m;
}

/** Dérivée seconde maximale d'un sinus de crête `amplitude` à `hz`. */
const sineCurve = (amplitude: number, hz: number): number =>
  amplitude * ((2 * Math.PI * hz) / SR) ** 2;

/** Le code d'une `SpatialError` levée par `fn` ; `undefined` si rien n'est levé. */
function faultOf(fn: () => unknown): string | undefined {
  try {
    fn();
    return undefined;
  } catch (e) {
    return e instanceof SpatialError ? e.reason : `autre : ${String(e)}`;
  }
}

/**
 * Retire `cancelAndHoldAtTime` des `AudioParam` le temps de `fn` : le moteur
 * se comporte comme Gecko, qui ne l'a pas.
 */
async function withoutHold<T>(fn: () => Promise<T>): Promise<T> {
  const probe = new OfflineAudioContext(1, 128, SR).createGain().gain;
  const proto: object = Object.getPrototypeOf(probe) as object;
  const saved = Object.getOwnPropertyDescriptor(proto, "cancelAndHoldAtTime");
  Object.defineProperty(proto, "cancelAndHoldAtTime", {
    value: undefined,
    configurable: true,
  });
  try {
    return await fn();
  } finally {
    if (saved !== undefined)
      Object.defineProperty(proto, "cancelAndHoldAtTime", saved);
  }
}

// ── Outils de rendu ──

/** Un contexte hors ligne à `channels` canaux, destination en `"discrete"`. */
function offline(seconds: number, channels = 8): OfflineAudioContext {
  const ctx = new OfflineAudioContext(channels, Math.round(SR * seconds), SR);
  ctx.destination.channelInterpretation = "discrete";
  return ctx;
}

/** Un tampon lu dès t = 0 : un canal, ou deux. */
function player(
  ctx: BaseAudioContext,
  left: Float32Array,
  right?: Float32Array,
): AudioBufferSourceNode {
  const buffer = ctx.createBuffer(right === undefined ? 1 : 2, left.length, SR);
  buffer.getChannelData(0).set(left);
  if (right !== undefined) buffer.getChannelData(1).set(right);
  const src = ctx.createBufferSource();
  src.buffer = buffer;
  src.start(0);
  return src;
}

/** Les rampes de départ (τ = 10 ms) sont finies : on mesure à partir d'ici. */
const SETTLED = Math.round(SR * 0.1);

/** Rend une voix (bruit) placée, et rend les canaux. */
async function placed(
  kind: SourceKind,
  mode: ListeningMode,
  position: Partial<ISourcePosition>,
  options: ISpatializerOptions = {},
  seconds = 0.3,
): Promise<Float32Array[]> {
  const ctx = offline(seconds, mode.mode === "speakers" ? 8 : 2);
  // Au casque, le décodeur de la tête KU100 (D22) : la sortie est stéréo.
  const s = createSpatializer(ctx, kind, mode, {
    ...(mode.mode === "binaural" ? { decoder: KU100 } : {}),
    ...options,
    position,
  });
  player(ctx, noise(0.25, seconds, SR)).connect(s.input);
  s.output.connect(ctx.destination);
  return renderChannels(ctx);
}

/** Les RMS de chaque canal, en régime établi. */
const levels = (channels: Float32Array[]): number[] =>
  channels.map((c) => rmsOf(c, SETTLED));

// ── Le modèle ──

describe("spatialisation — modèle (pur)", () => {
  it("azimut ramené dans ]−180, 180], non fini → 0", () => {
    expect(normalizeAzimuth(190)).toBe(-170);
    expect(normalizeAzimuth(-180)).toBe(180);
    expect(normalizeAzimuth(540)).toBe(180);
    expect(normalizeAzimuth(-30)).toBe(-30);
    expect(normalizeAzimuth(Number.NaN)).toBe(0);
  });

  it("ITU-R compte positif à GAUCHE : converti à la frontière", () => {
    expect(fromItuAzimuth(30)).toBe(-30);
    expect(fromItuAzimuth(-110)).toBe(110);
  });

  it("tables 5.1 et 7.1 : ordre de Chromium, LFE au canal 3", () => {
    expect(layoutChannels("5.1")).toBe(6);
    expect(layoutChannels("7.1")).toBe(8);
    expect(SPEAKER_LAYOUTS["7.1"].map((s) => s.label)).toEqual([
      "L",
      "R",
      "C",
      "LFE",
      "BL",
      "BR",
      "SL",
      "SR",
    ]);
    expect(SPEAKER_LAYOUTS["7.1"].find((s) => s.lfe)?.channel).toBe(3);
  });

  it("disposition refusée avec un code : canal en double, négatif, sans enceinte", () => {
    const fault = (l: readonly ISpeaker[]): string | undefined => {
      try {
        resolveLayout(l);
        return undefined;
      } catch (e) {
        return e instanceof SpatialError ? e.reason : "autre";
      }
    };
    expect(
      fault([
        { channel: 0, azimuth: -30 },
        { channel: 0, azimuth: 30 },
      ]),
    ).toBe("duplicate");
    expect(fault([{ channel: -1, azimuth: 0 }])).toBe("channel");
    expect(fault([{ channel: 0, azimuth: 0, lfe: true }])).toBe("empty");
  });

  it("une sortie trop étroite est refusée, sans repli silencieux", () => {
    expect(modeChannels({ mode: "binaural" })).toBe(2);
    expect(modeChannels(SEVEN_ONE)).toBe(8);
    expect(() => assertChannels(SEVEN_ONE, 8)).not.toThrow();
    expect(() => assertChannels(SEVEN_ONE, 2)).toThrow(SpatialError);
    expect(faultOf(() => assertChannels(FIVE_ONE, 2))).toBe("channels");
  });

  it("VBAP : une source sur chaque enceinte ne met que ce canal, à 1", () => {
    for (const layout of ["5.1", "7.1"] as const)
      for (const s of SPEAKER_LAYOUTS[layout].filter((x) => !x.lfe)) {
        const g = vbapGains(s.azimuth, layout);
        expect(g[s.channel]).toBeCloseTo(1, 12);
        expect(g.reduce((n, x) => n + (x > 1e-12 ? 1 : 0), 0)).toBe(1);
      }
  });

  it("VBAP : entre deux enceintes, exactement deux canaux, somme des carrés = 1", () => {
    for (let az = -180; az < 180; az += 1) {
      const g = vbapGains(az, "7.1");
      const live = [...g].filter((x) => x > 1e-9);
      expect(live.length).toBeLessThanOrEqual(2);
      expect(g.reduce((n, x) => n + x * x, 0)).toBeCloseTo(1, 12);
      expect(g[3]).toBe(0);
    }
    const g = vbapGains(60, "7.1");
    expect(g[1]).toBeCloseTo(Math.SQRT1_2, 12);
    expect(g[7]).toBeCloseTo(Math.SQRT1_2, 12);
  });

  it("ordre 7.1 : +90° → canal 7, +135° → 5, −90° → 6, −135° → 4, 0° → 2", () => {
    const loudest = (az: number): number => {
      const g = vbapGains(az, "7.1");
      return g.indexOf(Math.max(...g));
    };
    expect(loudest(90)).toBe(7);
    expect(loudest(135)).toBe(5);
    expect(loudest(-90)).toBe(6);
    expect(loudest(-135)).toBe(4);
    expect(loudest(0)).toBe(2);
  });

  it("paire active : 180° en 7.1 entre BR et BL ; 5.1 tient son trou arrière (140°)", () => {
    expect(activePair(180, "7.1").map((s) => s.label)).toEqual(["BR", "BL"]);
    expect(activePair(180, "5.1").map((s) => s.label)).toEqual(["SR", "SL"]);
    const g = vbapGains(180, "5.1");
    expect(g[4]).toBeCloseTo(Math.SQRT1_2, 12);
    expect(g[5]).toBeCloseTo(Math.SQRT1_2, 12);
  });

  it("un trou de 180° ou plus : d'un bord à l'autre à puissance constante, continu et symétrique", () => {
    const pair: ISpeaker[] = [
      { channel: 0, azimuth: -30 },
      { channel: 1, azimuth: 30 },
    ];
    // Au milieu du trou (180°), les deux bords à −3 dB ; à ses bords, l'enceinte seule.
    expect(vbapGains(180, pair)[0]).toBeCloseTo(Math.SQRT1_2, 12);
    expect(vbapGains(180, pair)[1]).toBeCloseTo(Math.SQRT1_2, 12);
    expect(vbapGains(30, pair)[1]).toBeCloseTo(1, 12);
    for (const layout of [
      pair,
      [
        { channel: 0, azimuth: -90 },
        { channel: 1, azimuth: 90 },
      ],
    ]) {
      const pan = vbapPanner(layout);
      let previous = pan(-180);
      for (let az = -179.9; az <= 180; az += 0.1) {
        const g = pan(az);
        expect((g[0] ?? 0) ** 2 + (g[1] ?? 0) ** 2).toBeCloseTo(1, 12);
        // Continu : aucun saut d'un dixième de degré à l'autre.
        expect(Math.abs((g[0] ?? 0) - (previous[0] ?? 0))).toBeLessThan(0.01);
        // Symétrique : la gauche de −az est la droite de +az.
        expect(pan(-az)[0]).toBeCloseTo(g[1] ?? 0, 9);
        previous = g;
      }
    }
  });

  it("repli stéréo : sin(azimut), l'arrière replié sur l'avant", () => {
    expect(stereoPan(90)).toBeCloseTo(1, 12);
    expect(stereoPan(-90)).toBeCloseTo(-1, 12);
    expect(stereoPan(0)).toBe(0);
    expect(stereoPan(180)).toBe(0);
    expect(stereoPan(135)).toBeCloseTo(stereoPan(45), 12);
  });

  it("distance : gain 1 jusqu'à la référence, puis réf/d", () => {
    expect(distanceGain(0)).toBe(1);
    expect(distanceGain(1)).toBe(1);
    expect(distanceGain(2)).toBe(0.5);
  });

  it("harmoniques sphériques AmbiX (D22) : ACN, SN3D, sans Condon-Shortley, azimut de la lib à droite", () => {
    const y = new Float64Array(16);
    const az = 50;
    const el = 20;
    sphericalHarmonics(3, az, el, y);
    // Formes closes (Nachbar et al. 2011, tableau des SN3D) ; azimut AmbiX = −azimut de la lib.
    const a = (-az * Math.PI) / 180;
    const e = (el * Math.PI) / 180;
    const ce = Math.cos(e);
    const se = Math.sin(e);
    expect(y[0]).toBeCloseTo(1, 12);
    expect(y[1]).toBeCloseTo(Math.sin(a) * ce, 12);
    expect(y[2]).toBeCloseTo(se, 12);
    expect(y[3]).toBeCloseTo(Math.cos(a) * ce, 12);
    expect(y[4]).toBeCloseTo(
      (Math.sqrt(3) / 2) * ce * ce * Math.sin(2 * a),
      12,
    );
    expect(y[6]).toBeCloseTo(0.5 * (3 * se * se - 1), 12);
    expect(y[8]).toBeCloseTo(
      (Math.sqrt(3) / 2) * ce * ce * Math.cos(2 * a),
      12,
    );
    expect(y[9]).toBeCloseTo(Math.sqrt(5 / 8) * ce ** 3 * Math.sin(3 * a), 12);
    expect(y[12]).toBeCloseTo(0.5 * se * (5 * se * se - 3), 12);
    expect(y[15]).toBeCloseTo(Math.sqrt(5 / 8) * ce ** 3 * Math.cos(3 * a), 12);
    // À droite : Y (ACN 1) vaut −1 (AmbiX compte à gauche).
    sphericalHarmonics(1, 90, 0, y);
    expect(y[1]).toBeCloseTo(-1, 12);
    // SN3D : ∫ Y_i Y_j dΩ = 4π/(2n + 1) δ_ij (grille de 1°).
    const gram = new Float64Array(256);
    for (let el2 = -89.5; el2 < 90; el2 += 1)
      for (let az2 = -179.5; az2 < 180; az2 += 1) {
        sphericalHarmonics(3, az2, el2, y);
        const w = Math.cos((el2 * Math.PI) / 180) * (Math.PI / 180) ** 2;
        for (let i = 0; i < 16; i++)
          for (let j = 0; j < 16; j++)
            gram[i * 16 + j] =
              (gram[i * 16 + j] ?? 0) + w * (y[i] ?? 0) * (y[j] ?? 0);
      }
    for (let i = 0; i < 16; i++)
      for (let j = 0; j < 16; j++) {
        const n = Math.floor(Math.sqrt(i));
        expect(gram[i * 16 + j] ?? 0).toBeCloseTo(
          i === j ? (4 * Math.PI) / (2 * n + 1) : 0,
          3,
        );
      }
  });

  it("repère Web Audio : devant = −z, droite = +x, haut = +y", () => {
    const front = toCartesian({ azimuth: 0, elevation: 0, distance: 2 });
    expect(front.z).toBeCloseTo(-2, 12);
    const right = toCartesian({ azimuth: 90, elevation: 0, distance: 2 });
    expect(right.x).toBeCloseTo(2, 12);
    expect(right.z).toBeCloseTo(0, 12);
    expect(
      toCartesian({ azimuth: 0, elevation: 90, distance: 1 }).y,
    ).toBeCloseTo(1, 12);
  });

  it("position bornée ; une valeur non finie garde la valeur en place", () => {
    const p = nextPosition(FRONT, {
      azimuth: 200,
      elevation: 120,
      distance: -3,
    });
    expect(p).toEqual({ azimuth: -160, elevation: 90, distance: 0 });
    expect(nextPosition(p, { azimuth: Number.NaN }).azimuth).toBe(-160);
  });

  it("dispositions prédéfinies : cercle de 6 à 60°, arc, ligne ; une source devant", () => {
    expect(layoutPreset("circle", 6).map((p) => p.azimuth)).toEqual([
      0, 60, 120, 180, -120, -60,
    ]);
    expect(layoutPreset("arc", 3).map((p) => p.azimuth)).toEqual([-60, 0, 60]);
    const line = layoutPreset("line", 3, { distance: 1 });
    expect(line.map((p) => p.azimuth)).toEqual([-45, 0, 45]);
    expect(line[0]?.distance).toBeCloseTo(Math.SQRT2, 12);
    expect(layoutPreset("circle", 1)).toEqual([
      { azimuth: 0, elevation: 0, distance: 1.5 },
    ]);
    expect(layoutPreset("arc", 0)).toEqual([]);
  });

  it("paire avant : L et R en 5.1 comme en 7.1 ; sans paire avant, code `front`", () => {
    expect(frontPair("7.1").map((s) => s.channel)).toEqual([0, 1]);
    expect(frontPair("5.1").map((s) => s.channel)).toEqual([0, 1]);
    expect(
      faultOf(() =>
        frontPair([
          { channel: 0, azimuth: -110 },
          { channel: 1, azimuth: 110 },
        ]),
      ),
    ).toBe("front");
  });

  it("disposition refusée : canal au-delà de 31, deux enceintes au même azimut", () => {
    expect(faultOf(() => resolveLayout([{ channel: 32, azimuth: 0 }]))).toBe(
      "channel",
    );
    expect(
      faultOf(() =>
        resolveLayout([
          { channel: 0, azimuth: 30 },
          { channel: 1, azimuth: 30 },
        ]),
      ),
    ).toBe("coincident");
    // −180 et 180 sont le même azimut.
    expect(
      faultOf(() =>
        resolveLayout([
          { channel: 0, azimuth: -180 },
          { channel: 1, azimuth: 180 },
        ]),
      ),
    ).toBe("coincident");
  });

  it("enceintes en hauteur : gardées sur leur canal, jamais alimentées ; le plan est juste", () => {
    const tall: ISpeaker[] = [
      ...SPEAKER_LAYOUTS["5.1"],
      { channel: 6, azimuth: -30, elevation: 45, label: "TL" },
      { channel: 7, azimuth: 30, elevation: 45, label: "TR" },
    ];
    expect(layoutChannels(tall)).toBe(8);
    for (let az = -180; az < 180; az += 5) {
      const g = vbapGains(az, tall);
      expect(g[6]).toBe(0);
      expect(g[7]).toBe(0);
      expect(g.reduce((n, x) => n + x * x, 0)).toBeCloseTo(1, 12);
      expect([...g].every(Number.isFinite)).toBe(true);
      // Même plan que le 5.1 seul.
      const flat = vbapGains(az, "5.1");
      for (let c = 0; c < 6; c++) expect(g[c]).toBeCloseTo(flat[c] ?? 0, 12);
    }
  });

  it("VBAP préparé : écrit dans le tableau fourni, sans en créer ; même résultat que vbapGains", () => {
    const pan = vbapPanner("7.1");
    const out = new Float64Array(8);
    for (let az = -180; az < 180; az += 7) {
      expect(pan(az, out)).toBe(out);
      expect([...out]).toEqual([...vbapGains(az, "7.1")]);
    }
  });
});

describe("spatialisation — politique (D3, D14)", () => {
  it("placement : voice et music ; upmix : music seule ; spatial : voice seule", () => {
    expect(allows("voice", "placement")).toBe(true);
    expect(allows("music", "placement")).toBe(true);
    expect(allows("broadcast", "placement")).toBe(false);
    expect(allows("music", "upmix")).toBe(true);
    expect(allows("voice", "upmix")).toBe(false);
    expect(allows("broadcast", "upmix")).toBe(false);
    expect(allows("voice", "spatial")).toBe(true);
    expect(allows("music", "spatial")).toBe(false);
  });

  it("un broadcast n'est placé dans aucun mode ; une musique au casque reste en balance", () => {
    const ctx = offline(0.1);
    for (const mode of [
      { mode: "stereo" },
      { mode: "binaural" },
      SEVEN_ONE,
    ] as const)
      expect(() => createSpatializer(ctx, "broadcast", mode)).toThrow(
        MediaPolicyError,
      );
    expect(() =>
      createSpatializer(ctx, "music", { mode: "binaural" }),
    ).not.toThrow();
  });

  it("diffusion : front permis à tous (pas un traitement) ; matrix et all exigent upmix", () => {
    const ctx = offline(0.1);
    expect(() =>
      createDiffusion(ctx, "broadcast", "7.1", "front"),
    ).not.toThrow();
    expect(() => createDiffusion(ctx, "broadcast", "7.1", "matrix")).toThrow(
      MediaPolicyError,
    );
    expect(() => createDiffusion(ctx, "voice", "7.1", "all")).toThrow(
      MediaPolicyError,
    );
  });
});

// ── Le rendu ──

describe("spatialisation — rendu réel, enceintes 7.1 (VBAP)", () => {
  it("TÉMOIN du piège : une voix mono branchée telle quelle sur 8 canaux sort dans l'avant gauche seul", async () => {
    const ctx = offline(0.2);
    player(ctx, noise(0.25, 0.2, SR)).connect(ctx.destination);
    const out = levels(await renderChannels(ctx));
    expect(out[0]).toBeGreaterThan(0.1);
    for (let c = 1; c < 8; c++) expect(out[c]).toBe(0);
  });

  it("une voix posée sur chaque enceinte : ce canal porte l'énergie, les autres sous −60 dB, LFE nul", async () => {
    for (const s of SPEAKER_LAYOUTS["7.1"].filter((x) => !x.lfe)) {
      const out = levels(
        await placed("voice", SEVEN_ONE, { azimuth: s.azimuth }),
      );
      const own = out[s.channel] ?? 0;
      out.forEach((rms, c) => {
        if (c !== s.channel) expect(db(rms / own)).toBeLessThan(-60);
      });
      expect(out[3]).toBe(0);
    }
  });

  it("5.1 : une voix sur chaque enceinte sort sur son canal seul ; LFE nul", async () => {
    for (const s of SPEAKER_LAYOUTS["5.1"].filter((x) => !x.lfe)) {
      const out = levels(
        await placed("voice", FIVE_ONE, { azimuth: s.azimuth }),
      );
      const own = out[s.channel] ?? 0;
      expect(own).toBeGreaterThan(0.1);
      out.forEach((rms, c) => {
        if (c !== s.channel) expect(db(rms / own)).toBeLessThan(-60);
      });
    }
  });

  it("refus codés à la création : sortie trop étroite (`channels`), réglage hors bornes (`option`)", () => {
    const stereoOut = offline(0.1, 2);
    expect(
      faultOf(() => createSpatializer(stereoOut, "voice", SEVEN_ONE)),
    ).toBe("channels");
    expect(
      faultOf(() => createDiffusion(stereoOut, "music", "7.1", "front")),
    ).toBe("channels");
    const ctx = offline(0.1);
    expect(
      faultOf(() =>
        createSpatializer(ctx, "voice", SEVEN_ONE, { channels: 2, width: NaN }),
      ),
    ).toBe("option");
    expect(
      faultOf(() =>
        createDiffusion(ctx, "music", "7.1", "matrix", { sideDelayMs: 200 }),
      ),
    ).toBe("option");
    expect(
      faultOf(() =>
        createDiffusion(ctx, "music", "7.1", "matrix", { levelDb: NaN }),
      ),
    ).toBe("option");
  });

  it("entre deux enceintes (+60°) : R et SR à −3 dB, puissance conservée à ±0,1 dB", async () => {
    const out = levels(await placed("voice", SEVEN_ONE, { azimuth: 60 }));
    const solo =
      levels(await placed("voice", SEVEN_ONE, { azimuth: 30 }))[1] ?? 0;
    expect(db((out[1] ?? 0) / solo)).toBeCloseTo(-3.01, 1);
    expect(db((out[7] ?? 0) / solo)).toBeCloseTo(-3.01, 1);
    const power = out.reduce((n, x) => n + x * x, 0);
    expect(Math.abs(10 * Math.log10(power / solo ** 2))).toBeLessThan(0.1);
    for (const c of [0, 2, 3, 4, 5, 6]) expect(out[c]).toBe(0);
  });

  it("aucun mixage implicite : une voix à +30° ne met rien dans l'avant gauche", async () => {
    const out = levels(await placed("voice", SEVEN_ONE, { azimuth: 30 }));
    expect(out[0]).toBe(0);
  });

  it("distance 2 m : −6 dB ; en deçà de la référence, même puissance, la source s'élargit (D23)", async () => {
    const near = levels(
      await placed("voice", SEVEN_ONE, { azimuth: 0, distance: 0.3 }),
    );
    const ref =
      levels(await placed("voice", SEVEN_ONE, { azimuth: 0 }))[2] ?? 0;
    const far =
      levels(
        await placed("voice", SEVEN_ONE, { azimuth: 0, distance: 2 }),
      )[2] ?? 0;
    // BS.2127 §7.3.8.2.1 : à 0,3 fois la distance des enceintes, l'étendue
    // d'une source ponctuelle s'ouvre ; la puissance reste celle de la référence.
    const power = near.reduce((n, x) => n + x * x, 0);
    expect(Math.abs(10 * Math.log10(power / ref ** 2))).toBeLessThan(0.1);
    expect(near[2] ?? 0).toBeLessThan(ref * 0.95);
    expect(near.filter((x) => x > 0).length).toBeGreaterThan(3);
    expect(near[3]).toBe(0);
    expect(db(far / ref)).toBeCloseTo(-6.02, 1);
  });

  it("au zénith, les 7 enceintes à égalité (BS.2127 §6.1.3, D23)", async () => {
    const out = levels(
      await placed("voice", SEVEN_ONE, { azimuth: 0, elevation: 90 }),
    );
    const solo =
      levels(await placed("voice", SEVEN_ONE, { azimuth: 0 }))[2] ?? 0;
    for (const c of [0, 1, 2, 4, 5, 6, 7])
      expect(db((out[c] ?? 0) / solo)).toBeCloseTo(db(1 / Math.sqrt(7)), 1);
    expect(out[3]).toBe(0);
  });

  it("diffus (D23 bis, BS.2127 §7.4) : à 0, le direct seul, retardé de 255 échantillons ; à 1, le direct éteint, la puissance gardée", async () => {
    const solo = levels(await placed("voice", SEVEN_ONE, { azimuth: 0 }));
    const dry = levels(
      await placed(
        "voice",
        SEVEN_ONE,
        { azimuth: 0, diffuse: 0 },
        { diffuse: true },
      ),
    );
    // Même rendu, le direct seul (retardé : les niveaux ne bougent pas).
    for (let c = 0; c < 8; c++)
      expect(dry[c] ?? 0).toBeCloseTo(solo[c] ?? 0, 3);
    const wet = levels(
      await placed(
        "voice",
        SEVEN_ONE,
        { azimuth: 0, diffuse: 1 },
        { diffuse: true },
      ),
    );
    // Le filtre est un passe-tout : le centre garde son niveau, décorrélé.
    expect(db((wet[2] ?? 0) / (solo[2] ?? 1))).toBeCloseTo(0, 0);
    expect(wet[3]).toBe(0);
  });

  it("diffus : une source étalée sur toutes les enceintes y devient décorrélée (cohérente sans lui)", async () => {
    const corr = (a: Float32Array, b: Float32Array): number => {
      let ab = 0;
      let aa = 0;
      let bb = 0;
      for (let i = SETTLED; i < a.length; i++) {
        const x = a[i] ?? 0;
        const y = b[i] ?? 0;
        ab += x * y;
        aa += x * x;
        bb += y * y;
      }
      return ab / Math.sqrt(aa * bb);
    };
    const wide = { azimuth: 0, width: 360, height: 360 };
    const coherent = await placed(
      "voice",
      SEVEN_ONE,
      { ...wide, diffuse: 0 },
      { diffuse: true },
    );
    const diffuse = await placed(
      "voice",
      SEVEN_ONE,
      { ...wide, diffuse: 1 },
      { diffuse: true },
    );
    const [l0, r0] = coherent;
    const [l1, r1] = diffuse;
    if (
      l0 === undefined ||
      r0 === undefined ||
      l1 === undefined ||
      r1 === undefined
    )
      throw new Error("canaux");
    expect(corr(l0, r0)).toBeGreaterThan(0.99);
    expect(Math.abs(corr(l1, r1))).toBeLessThan(0.2);
  });

  it("une étendue de 360 × 360 remplit toutes les enceintes, puissance gardée (D23)", async () => {
    const out = levels(
      await placed("voice", SEVEN_ONE, { azimuth: 0, width: 360, height: 360 }),
    );
    const solo =
      levels(await placed("voice", SEVEN_ONE, { azimuth: 0 }))[2] ?? 0;
    for (const c of [0, 1, 2, 4, 5, 6, 7])
      expect(out[c] ?? 0).toBeGreaterThan(0);
    const power = out.reduce((n, x) => n + x * x, 0);
    expect(Math.abs(10 * Math.log10(power / solo ** 2))).toBeLessThan(0.1);
  });

  it("une stéréo placée devant, largeur 60° : G sur L seul, D sur R seul", async () => {
    const ctx = offline(0.3);
    const s = createSpatializer(ctx, "music", SEVEN_ONE, { channels: 2 });
    player(ctx, sine(300, -12, 0.3, SR), sine(500, -12, 0.3, SR)).connect(
      s.input,
    );
    s.output.connect(ctx.destination);
    const out = await renderChannels(ctx);
    const l = out[0] ?? new Float32Array();
    const r = out[1] ?? new Float32Array();
    expect(
      maxDifference(
        l.subarray(SETTLED),
        sine(300, -12, 0.3, SR).subarray(SETTLED),
      ),
    ).toBeLessThan(1e-6);
    expect(
      maxDifference(
        r.subarray(SETTLED),
        sine(500, -12, 0.3, SR).subarray(SETTLED),
      ),
    ).toBeLessThan(1e-6);
    for (const c of [2, 3, 4, 5, 6, 7])
      expect(rmsOf(out[c] ?? l, SETTLED)).toBe(0);
  });

  it("tour complet en mouvement : puissance constante à ±0,1 dB, aucun saut (D5)", async () => {
    const seconds = 2;
    const steps = 24;
    const out = await renderScene((at) => {
      const ctx = offline(seconds);
      const s = createSpatializer(ctx, "voice", SEVEN_ONE);
      player(ctx, sine(440, -20, seconds, SR)).connect(s.input);
      s.output.connect(ctx.destination);
      for (let i = 1; i <= steps; i++)
        at(0.2 + (i * 1.6) / steps, () =>
          s.place({ azimuth: (360 / steps) * i }),
        );
      return ctx;
    });
    // Puissance totale, par fenêtres de 20 ms, sur tout le parcours.
    const win = Math.round(SR * 0.02);
    const amplitude = 10 ** (-20 / 20);
    for (let from = SETTLED; from + win <= SR * seconds; from += win) {
      let power = 0;
      for (const ch of out) power += rmsOf(ch, from, from + win) ** 2;
      expect(
        Math.abs(10 * Math.log10(power / (amplitude ** 2 / 2))),
      ).toBeLessThan(0.1);
    }
    for (const ch of out)
      expect(
        curve(ch, SETTLED) / sineCurve(amplitude, 440),
      ).toBeLessThanOrEqual(1.44);
  });
});

describe("spatialisation — grands déplacements", () => {
  const amplitude = 10 ** (-20 / 20);
  /** Rend une voix qui saute de `from` à `to` à t = 0,2 s (deux fois si `twice`, au même instant). */
  const jump = async (
    from: number,
    to: number,
    twice?: number,
  ): Promise<Float32Array[]> =>
    renderScene((at) => {
      const ctx = offline(0.8);
      const s = createSpatializer(ctx, "voice", SEVEN_ONE, {
        position: { azimuth: from },
      });
      player(ctx, sine(440, -20, 0.8, SR)).connect(s.input);
      s.output.connect(ctx.destination);
      at(0.2, () => {
        s.place({ azimuth: to });
        if (twice !== undefined) s.place({ azimuth: twice });
      });
      return ctx;
    });
  const steady = (out: Float32Array[]): void => {
    const win = Math.round(SR * 0.02);
    for (let from = SETTLED; from + win <= (out[0]?.length ?? 0); from += win) {
      let power = 0;
      for (const ch of out) power += rmsOf(ch, from, from + win) ** 2;
      expect(
        Math.abs(10 * Math.log10(power / (amplitude ** 2 / 2))),
      ).toBeLessThan(0.1);
    }
    for (const ch of out)
      expect(
        curve(ch, SETTLED) / sineCurve(amplitude, 440),
      ).toBeLessThanOrEqual(1.44);
  };

  it("demi-tour d'un coup (0° → 180°) : le glissement s'allonge, puissance constante et D5 tenus", async () => {
    const out = await jump(0, 180);
    steady(out);
    // Arrivée entre BR et BL, à −3 dB chacun.
    const end = out.map((c) => rmsOf(c, Math.round(SR * 0.6)));
    expect(db((end[4] ?? 0) / (end[5] ?? 1))).toBeCloseTo(0, 2);
  });

  it("deux positions au même instant : la seconde l'emporte, sans saut", async () => {
    const out = await jump(0, 90, -90);
    steady(out);
    const end = out.map((c) => rmsOf(c, Math.round(SR * 0.6)));
    expect(db((end[6] ?? 0) / (amplitude / Math.SQRT2))).toBeCloseTo(0, 1);
    for (const c of [0, 1, 2, 3, 4, 5, 7]) expect(end[c]).toBe(0);
  });

  it("sans cancelAndHoldAtTime (Gecko) : mêmes garanties", async () => {
    steady(await withoutHold(() => jump(0, 180)));
    steady(await withoutHold(() => jump(0, 90, -90)));
  });
});

describe("spatialisation — un glissé de souris (positions plus rapides que le glissement)", () => {
  /**
   * Une position toutes les 10 ms, de −90° à +90° : plus vite que le
   * glissement (50 ms) — chaque glissement part de l'arrivée du précédent,
   * sans être coupé.
   */
  const drag = async (mode: ListeningMode): Promise<Float32Array[]> => {
    const seconds = 1.3;
    return renderScene((at) => {
      const ctx = offline(seconds, mode.mode === "speakers" ? 8 : 2);
      const s = createSpatializer(ctx, "voice", mode, {
        position: { azimuth: -90 },
        ...(mode.mode === "binaural" ? { decoder: KU100 } : {}),
      });
      player(ctx, sine(440, -20, seconds, SR)).connect(s.input);
      s.output.connect(ctx.destination);
      for (let i = 1; i <= 90; i++)
        at(0.2 + i * 0.01, () => s.place({ azimuth: -90 + 2 * i }));
      return ctx;
    });
  };
  const amplitude = 10 ** (-20 / 20);

  for (const [label, run] of [
    ["avec cancelAndHoldAtTime", (fn: () => Promise<Float32Array[]>) => fn()],
    ["sans cancelAndHoldAtTime (Gecko)", withoutHold],
  ] as const)
    it(`enceintes, ${label} : puissance constante à ±0,1 dB tout le long, aucun saut (D5), arrivée à +90°`, async () => {
      const out = await run(() => drag(SEVEN_ONE));
      const win = Math.round(SR * 0.02);
      for (let from = SETTLED; from + win <= out[0]!.length; from += win) {
        let power = 0;
        for (const ch of out) power += rmsOf(ch, from, from + win) ** 2;
        expect(
          Math.abs(10 * Math.log10(power / (amplitude ** 2 / 2))),
        ).toBeLessThan(0.1);
      }
      for (const ch of out)
        expect(
          curve(ch, SETTLED) / sineCurve(amplitude, 440),
        ).toBeLessThanOrEqual(1.44);
      // Arrivée : tout dans SR (+90°), à la puissance de la source. La dernière
      // position tombe au bloc de 128 qui suit 1,1 s (1,1013 s) : le
      // glissement qui la porte commence au plus tard à la fin de celui qui
      // joue (≤ 1,1513 s) et finit au plus tard à 1,2014 s.
      const end = out.map((c) => rmsOf(c, Math.round(SR * 1.21)));
      const source = rmsOf(sine(440, -20, 1.3, SR), Math.round(SR * 1.21));
      expect(Math.abs(db((end[7] ?? 0) / source))).toBeLessThan(0.01);
      for (const c of [0, 1, 2, 3, 4, 5, 6]) expect(end[c]).toBe(0);
    });

  /*
   * Au casque (D22), un déplacement n'est qu'une rampe de gains de
   * l'encodeur ambisonique : le critère D5 se prouve sous Node comme sur les
   * enceintes. Le TÉMOIN reste le `PannerNode` HRTF nu, qui change de filtre
   * de tête d'un bloc à l'autre sans fondu (mesuré le 2026-12-10 : × 10,5 à
   * × 11,4). La référence est la crête de chaque oreille : une oreille reçoit
   * PLUS que la source (filtrage de la tête).
   */
  it("casque : le glissé ne claque pas (D5, ≤ 1,44), là où un PannerNode nu claque ; l'oreille droite finit devant", async () => {
    const ratio = (ch: Float32Array): number => {
      let peak = 0;
      for (let i = SETTLED; i < ch.length; i++)
        peak = Math.max(peak, Math.abs(ch[i] ?? 0));
      return curve(ch, SETTLED) / sineCurve(peak, 440);
    };
    const out = await drag({ mode: "binaural" });
    const bare = await renderScene((at) => {
      const ctx = offline(1.2, 2);
      const p = ctx.createPanner();
      p.panningModel = "HRTF";
      p.positionX.value = -1;
      p.positionZ.value = 0;
      player(ctx, sine(440, -20, 1.2, SR))
        .connect(p)
        .connect(ctx.destination);
      for (let i = 1; i <= 90; i++)
        at(0.2 + i * 0.01, () => {
          const a = ((-90 + 2 * i) * Math.PI) / 180;
          p.positionX.setValueAtTime(Math.sin(a), ctx.currentTime);
          p.positionZ.setValueAtTime(-Math.cos(a), ctx.currentTime);
        });
      return ctx;
    });
    for (const c of [0, 1]) {
      expect(ratio(out[c]!)).toBeLessThanOrEqual(1.44);
      expect(ratio(out[c]!) * 3).toBeLessThan(ratio(bare[c]!));
    }
    const from = Math.round(SR * 1.15);
    expect(db(rmsOf(out[1]!, from) / rmsOf(out[0]!, from))).toBeGreaterThan(3);
  });
});

describe("spatialisation — rendu réel, stéréo et casque", () => {
  /** La balance que rendent deux gains de `StereoPannerNode` (mono, à puissance constante). */
  const panOf = (left: number, right: number): number =>
    (4 / Math.PI) * Math.atan2(right, left) - 1;

  it("repli stéréo : la balance rendue = sin(azimut) à ±0,01", async () => {
    for (const az of [-90, -30, 0, 45, 135]) {
      const [l = 0, r = 0] = levels(
        await placed("voice", { mode: "stereo" }, { azimuth: az }),
      );
      expect(panOf(l, r)).toBeCloseTo(stereoPan(az), 2);
    }
  });

  /*
   * Le décodeur de la tête KU100 (D22) : devant, l'écart entre les oreilles
   * est celui d'une tête mesurée, faible mais non nul ; 2 dB devant, contre
   * ≥ 3 dB sur le côté : la direction se lit, pas la précision (celle-ci se
   * mesure au banc, face à la HRIR mesurée).
   */
  it("HRTF : à ±90°, l'oreille du côté de la source passe de ≥ 3 dB ; devant, ≤ 2 dB", async () => {
    const ears = async (az: number): Promise<number> => {
      const [l = 0, r = 0] = levels(
        await placed("voice", { mode: "binaural" }, { azimuth: az }, {}, 0.5),
      );
      return db(r / l);
    };
    const right = await ears(90);
    const left = await ears(-90);
    expect(right).toBeGreaterThanOrEqual(3);
    expect(-left).toBeGreaterThanOrEqual(3);
    expect(Math.abs(right + left)).toBeLessThanOrEqual(1.5);
    expect(Math.abs(await ears(0))).toBeLessThanOrEqual(2);
  });

  it("HRTF : une musique au casque n'est pas spatialisée — même rendu qu'en stéréo, sur les deux canaux", async () => {
    const binaural = await placed(
      "music",
      { mode: "binaural" },
      { azimuth: 30 },
    );
    const stereo = await placed("music", { mode: "stereo" }, { azimuth: 30 });
    for (const c of [0, 1])
      expect(
        maxDifference(
          binaural[c] ?? new Float32Array(),
          stereo[c] ?? new Float32Array(1),
        ),
      ).toBe(0);
    expect(rmsOf(binaural[1] ?? new Float32Array(1), SETTLED)).toBeGreaterThan(
      0.1,
    );
  });
});

describe("spatialisation — diffusion d'une stéréo sur 7.1", () => {
  const diffused = async (
    diffusion: Diffusion,
    left: Float32Array,
    right: Float32Array,
    options: IMatrixOptions = {},
    seconds = 0.3,
  ): Promise<Float32Array[]> => {
    const ctx = offline(seconds);
    const d = createDiffusion(ctx, "music", "7.1", diffusion, options);
    player(ctx, left, right).connect(d.input);
    d.output.connect(ctx.destination);
    return renderChannels(ctx);
  };
  const L = noise(0.25, 0.3, SR, 7);
  const R = noise(0.25, 0.3, SR, 11);

  it("front : la stéréo bit pour bit sur L et R, les six autres canaux nuls", async () => {
    const out = await diffused("front", L, R);
    expect(maxDifference(out[0] ?? L, L)).toBe(0);
    expect(maxDifference(out[1] ?? L, R)).toBe(0);
    for (let c = 2; c < 8; c++) expect(rmsOf(out[c] ?? L, 0)).toBe(0);
  });

  it("matrix : l'avant bit pour bit ; une entrée mono (L = R) ne met RIEN derrière", async () => {
    const out = await diffused("matrix", L, L);
    expect(maxDifference(out[0] ?? R, L)).toBe(0);
    expect(maxDifference(out[1] ?? R, L)).toBe(0);
    for (const c of [2, 3, 4, 5, 6, 7]) expect(rmsOf(out[c] ?? L, 0)).toBe(0);
  });

  it("matrix : retards 12 ms (latéraux) et 18 ms (arrières), à l'échantillon ; droite inversée", async () => {
    const left = sine(200, -12, 0.3, SR);
    const silent = new Float32Array(left.length);
    const at0 = await diffused("matrix", left, silent, {
      sideDelayMs: 0,
      backDelayMs: 0,
    });
    const out = await diffused("matrix", left, silent);
    const side = Math.round(SR * 0.012);
    const back = Math.round(SR * 0.018);
    const ref = at0[6] ?? left;
    const shifted = (ch: Float32Array, by: number) =>
      maxDifference(
        ch.subarray(by + SETTLED),
        ref.subarray(SETTLED, ch.length - by),
      );
    expect(shifted(out[6] ?? left, side)).toBeLessThan(1e-6);
    expect(shifted(out[4] ?? left, back)).toBeLessThan(1e-6);
    // À droite, la même ambiance, en opposition de phase ; les arrières aussi.
    const opposite = (a: Float32Array, b: Float32Array): number => {
      let worst = 0;
      for (let i = SETTLED; i < a.length; i++)
        worst = Math.max(worst, Math.abs((a[i] ?? 0) + (b[i] ?? 0)));
      return worst;
    };
    expect(opposite(out[7] ?? left, out[6] ?? left)).toBeLessThan(1e-6);
    expect(opposite(out[5] ?? left, out[4] ?? left)).toBeLessThan(1e-6);
    // Polarité ABSOLUE : à gauche, l'ambiance L − R est en phase avec L.
    // Sans retard, corrélation de SL et BL avec l'entrée gauche : positive.
    const correlation = (a: Float32Array): number => {
      let s = 0;
      for (let i = SETTLED; i < a.length; i++)
        s += (a[i] ?? 0) * (left[i] ?? 0);
      return s;
    };
    expect(correlation(at0[6] ?? left)).toBeGreaterThan(0);
    expect(correlation(at0[4] ?? left)).toBeGreaterThan(0);
    expect(correlation(at0[7] ?? left)).toBeLessThan(0);
    expect(correlation(at0[5] ?? left)).toBeLessThan(0);
  });

  it("matrix : l'ambiance est filtrée — à 15 kHz, au moins 10 dB sous son niveau à 200 Hz", async () => {
    const surround = async (hz: number): Promise<number> => {
      const left = sine(hz, -12, 0.3, SR);
      const out = await diffused("matrix", left, new Float32Array(left.length));
      return rmsOf(out[6] ?? left, SETTLED) / rmsOf(left, SETTLED);
    };
    expect(db(await surround(15_000)) - db(await surround(200))).toBeLessThan(
      -10,
    );
  });

  it("matrix : niveau de l'ambiance = consigne à ±0,5 dB (sous la coupure)", async () => {
    const left = sine(200, -12, 0.3, SR);
    const out = await diffused("matrix", left, new Float32Array(left.length), {
      levelDb: -6,
    });
    expect(
      db(rmsOf(out[6] ?? left, SETTLED) / rmsOf(left, SETTLED)),
    ).toBeCloseTo(-6, 0);
    expect(
      Math.abs(db(rmsOf(out[6] ?? left, SETTLED) / rmsOf(left, SETTLED)) + 6),
    ).toBeLessThan(0.5);
  });

  it("all : G sur les trois enceintes de gauche, D sur celles de droite, à puissance constante ; centre et LFE nuls", async () => {
    const out = await diffused("all", L, R);
    for (const c of [0, 4, 6])
      expect(db(rmsOf(out[c] ?? L, 0) / rmsOf(L, 0))).toBeCloseTo(
        db(1 / Math.sqrt(3)),
        3,
      );
    for (const c of [1, 5, 7])
      expect(db(rmsOf(out[c] ?? R, 0) / rmsOf(R, 0))).toBeCloseTo(
        db(1 / Math.sqrt(3)),
        3,
      );
    expect(rmsOf(out[2] ?? L, 0)).toBe(0);
    expect(rmsOf(out[3] ?? L, 0)).toBe(0);
  });
});

// ── Les limites ──

/** Générateur pseudo-aléatoire à graine fixe (mulberry32) : un échec se rejoue. */
function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let x = Math.imul(s ^ (s >>> 15), 1 | s);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4_294_967_296;
  };
}

describe("spatialisation — limites du modèle", () => {
  it("balayage à graine fixe : 500 dispositions tirées, 200 azimuts chacune — puissance 1, gains finis et ≥ 0, deux au plus, LFE et hautes à 0", () => {
    const rand = seeded(1098);
    const failures: string[] = [];
    for (let draw = 0; draw < 500; draw++) {
      const n = 1 + Math.floor(rand() * 12);
      const azimuths = new Set<number>();
      // Des enceintes parfois presque confondues (à 0,001°).
      while (azimuths.size < n)
        azimuths.add(
          rand() < 0.1 && azimuths.size > 0
            ? normalizeAzimuth([...azimuths][0]! + 0.001)
            : normalizeAzimuth(Math.round(rand() * 3600) / 10),
        );
      const layout: ISpeaker[] = [...azimuths].map((azimuth, channel) => ({
        channel,
        azimuth,
      }));
      layout.push(
        { channel: n, azimuth: 0, lfe: true },
        { channel: n + 1, azimuth: 45, elevation: 45 },
      );
      const pan = vbapPanner(layout);
      const out = new Float64Array(n + 2);
      for (let k = 0; k < 200; k++) {
        const az = rand() * 720 - 360;
        pan(az, out);
        let power = 0;
        let live = 0;
        let valid = out[n] === 0 && out[n + 1] === 0;
        for (const g of out) {
          valid &&= Number.isFinite(g) && g >= 0;
          power += g * g;
          if (g > 1e-12) live++;
        }
        // Un seul `expect` par échec (1,4 million sinon : la suite dépasse son délai).
        if (!valid || Math.abs(power - 1) >= 1e-9 || live > 2)
          failures.push(`tirage ${draw}, ${az}° : ${[...out].join(", ")}`);
      }
    }
    expect(failures).toEqual([]);
  });

  it("balayage continu : 0,01° plus loin, aucun gain ne saute (7.1, 5.1, paire, enceinte seule)", () => {
    for (const layout of [
      "7.1",
      "5.1",
      [
        { channel: 0, azimuth: -30 },
        { channel: 1, azimuth: 30 },
      ],
      [{ channel: 0, azimuth: 77 }],
    ] as const) {
      const pan = vbapPanner(layout);
      const a = new Float64Array(8);
      const b = new Float64Array(8);
      let worst = 0;
      for (let az = -180; az < 180; az += 0.01) {
        pan(az, a);
        pan(az + 0.01, b);
        for (let c = 0; c < 8; c++)
          worst = Math.max(worst, Math.abs((a[c] ?? 0) - (b[c] ?? 0)));
      }
      expect(worst).toBeLessThan(1e-3);
    }
  });

  it("azimuts extrêmes : 1e9°, −0, 540°, −540° ramenés juste ; position bornée aux deux bouts", () => {
    expect(normalizeAzimuth(-0)).toBe(0);
    expect(normalizeAzimuth(540)).toBe(180);
    expect(normalizeAzimuth(-540)).toBe(180);
    expect(Math.abs(normalizeAzimuth(1e9))).toBeLessThanOrEqual(180);
    const far = nextPosition(FRONT, {
      distance: Number.MAX_VALUE,
      elevation: 1e6,
    });
    expect(far.distance).toBe(Number.MAX_VALUE);
    expect(far.elevation).toBe(90);
    expect(distanceGain(far.distance)).toBeGreaterThanOrEqual(0);
    expect(nextPosition(FRONT, { distance: -5 }).distance).toBe(0);
    expect(distanceGain(0)).toBe(1);
  });

  it(`hauteur : en deçà de ${HEIGHT_ELEVATION}°, l'enceinte compte dans le cercle (surrounds à +10°) ; au-delà, elle est muette`, () => {
    const raised: ISpeaker[] = SPEAKER_LAYOUTS["5.1"].map((s) =>
      s.channel >= 4 ? { ...s, elevation: 10 } : s,
    );
    expect([...vbapGains(110, raised)]).toEqual([...vbapGains(110, "5.1")]);
    const tall: ISpeaker[] = [
      ...SPEAKER_LAYOUTS["5.1"].slice(0, 4),
      { channel: 4, azimuth: -110, elevation: HEIGHT_ELEVATION },
      { channel: 5, azimuth: 110, elevation: -HEIGHT_ELEVATION },
    ];
    expect(vbapGains(110, tall)[5]).toBe(0);
  });

  it("disposition de 32 enceintes : chacune seule sur son azimut ; le canal 31 est le dernier permis", () => {
    const ring32: ISpeaker[] = Array.from({ length: 32 }, (_, channel) => ({
      channel,
      azimuth: normalizeAzimuth(channel * 11.25),
    }));
    expect(layoutChannels(ring32)).toBe(32);
    const pan = vbapPanner(ring32);
    for (const s of ring32) {
      const g = pan(s.azimuth);
      expect(g[s.channel]).toBeCloseTo(1, 12);
    }
  });
});

describe("spatialisation — limites du rendu", () => {
  const amplitude = 10 ** (-20 / 20);
  /** Puissance constante (±0,1 dB, fenêtres de 20 ms) et D5 sur tout le rendu. */
  const steady = (out: Float32Array[], sr = SR, level = amplitude): void => {
    const win = Math.round(sr * 0.02);
    for (
      let from = Math.round(sr * 0.1);
      from + win <= (out[0]?.length ?? 0);
      from += win
    ) {
      let power = 0;
      for (const ch of out) power += rmsOf(ch, from, from + win) ** 2;
      expect(Math.abs(10 * Math.log10(power / (level ** 2 / 2)))).toBeLessThan(
        0.1,
      );
    }
    const sineAt = level * ((2 * Math.PI * 440) / sr) ** 2;
    for (const ch of out)
      expect(curve(ch, Math.round(sr * 0.1)) / sineAt).toBeLessThanOrEqual(
        1.44,
      );
  };

  it("sortie mono : la stéréo et le casque se construisent (repli du moteur) ; les enceintes sont refusées", () => {
    const mono = offline(0.1, 1);
    expect(() =>
      createSpatializer(mono, "voice", { mode: "stereo" }),
    ).not.toThrow();
    expect(() =>
      createSpatializer(
        mono,
        "voice",
        { mode: "binaural" },
        { decoder: KU100 },
      ),
    ).not.toThrow();
    expect(faultOf(() => createSpatializer(mono, "voice", FIVE_ONE))).toBe(
      "channels",
    );
  });

  it("largeur 0° : les deux canaux sur la même enceinte, sommés ; 180° : l'un à −90°, l'autre à +90°", async () => {
    const L = noise(0.2, 0.3, SR, 3);
    const R = noise(0.2, 0.3, SR, 5);
    const render = async (width: number, azimuth: number) => {
      const ctx = offline(0.3);
      const s = createSpatializer(ctx, "music", SEVEN_ONE, {
        channels: 2,
        width,
        position: { azimuth },
      });
      player(ctx, L, R).connect(s.input);
      s.output.connect(ctx.destination);
      return renderChannels(ctx);
    };
    const narrow = await render(0, 30);
    const sum = L.map((x, i) => x + (R[i] ?? 0));
    expect(maxDifference(narrow[1] ?? L, sum)).toBeLessThan(1e-6);
    for (const c of [0, 2, 3, 4, 5, 6, 7])
      expect(rmsOf(narrow[c] ?? L, 0)).toBe(0);
    const wide = await render(180, 0);
    expect(maxDifference(wide[6] ?? L, L)).toBeLessThan(1e-6);
    expect(maxDifference(wide[7] ?? L, R)).toBeLessThan(1e-6);
    for (const c of [0, 1, 2, 3, 4, 5]) expect(rmsOf(wide[c] ?? L, 0)).toBe(0);
  });

  it("distance seule, 1 m → 100 m → 1 m en 20 ms : aucun saut (D5), niveau d'arrivée juste", async () => {
    const out = await renderScene((at) => {
      const ctx = offline(0.8);
      const s = createSpatializer(ctx, "voice", SEVEN_ONE, {
        position: { azimuth: 30 },
      });
      player(ctx, sine(440, -20, 0.8, SR)).connect(s.input);
      s.output.connect(ctx.destination);
      at(0.2, () => s.place({ distance: 100 }));
      at(0.22, () => s.place({ distance: 1 }));
      at(0.4, () => s.place({ distance: 10 }));
      return ctx;
    });
    for (const ch of out)
      expect(
        curve(ch, SETTLED) / sineCurve(amplitude, 440),
      ).toBeLessThanOrEqual(1.44);
    const end = rmsOf(out[1] ?? new Float32Array(1), Math.round(SR * 0.6));
    expect(db(end / (amplitude / Math.SQRT2))).toBeCloseTo(-20, 1);
  });

  it("casque, élévation ±90° : rendu fini, au zénith comme au nadir les deux oreilles à 3 dB près (D22 : toute la sphère)", async () => {
    for (const elevation of [90, -90]) {
      const out = await placed(
        "voice",
        { mode: "binaural" },
        { azimuth: 0, elevation },
        {},
        0.5,
      );
      for (const ch of out) expect(ch.every(Number.isFinite)).toBe(true);
      const [l = 0, r = 0] = levels(out);
      expect(l).toBeGreaterThan(0.01);
      expect(Math.abs(db(r / l))).toBeLessThanOrEqual(3);
    }
  });

  it("rafale : 1 000 positions dans un même bloc, la dernière l'emporte, sans saut ; le coût ne grandit pas", async () => {
    const out = await renderScene((at) => {
      const ctx = offline(0.8);
      const s = createSpatializer(ctx, "voice", SEVEN_ONE);
      player(ctx, sine(440, -20, 0.8, SR)).connect(s.input);
      s.output.connect(ctx.destination);
      at(0.2, () => {
        for (let i = 0; i < 1000; i++) s.place({ azimuth: (i * 37) % 360 });
        s.place({ azimuth: 90 });
      });
      return ctx;
    });
    steady(out);
    const end = out.map((c) => rmsOf(c, Math.round(SR * 0.6)));
    for (const c of [0, 1, 2, 3, 4, 5, 6]) expect(end[c]).toBe(0);
    // Le coût : les événements ne s'accumulent pas (contexte arrêté,
    // `currentTime` figé : chaque position remplace la précédente).
    const ctx = offline(0.1);
    type Spatializer = ReturnType<typeof createSpatializer>;
    const fresh = (): Spatializer => {
      const n = createSpatializer(ctx, "music", SEVEN_ONE, { channels: 2 });
      for (let i = 0; i < 200; i++) n.place({ azimuth: (i * 13) % 360 });
      return n;
    };
    // Mesuré au temps de PROCESSEUR du fil (`cpuMs`), pas à l'horloge : le
    // coût d'une place est du calcul, sur ce fil. À l'horloge, une machine
    // saturée (charge 300, 22/12) rendait 266 à 694 ms pour les mêmes 500
    // places — la préemption, pas le coût — et « usée » sortait jusqu'à 4 fois
    // « neuve » ; au processeur, 56 à 64 ms des deux côtés, au même moment.
    const time = (sp: Spatializer): number => {
      const t0 = cpuMs();
      for (let i = 0; i < 500; i++) sp.place({ azimuth: (i * 13) % 360 });
      return cpuMs() - t0;
    };
    const s = fresh();
    for (let i = 0; i < 10; i++) time(s);
    // La source qui a reçu 5 000 positions contre une source NEUVE à chaque
    // tour, mesurées EN ALTERNANCE : les deux voient la même machine (cache,
    // fréquence du processeur). Le TOTAL des neuf, pas la meilleure : Windows
    // compte ce temps par pas de 15,6 ms, une mesure y sort à 0 et le minimum
    // ne dit plus rien ; l'accumulation, elle, ralentirait CHAQUE mesure de `s`.
    const worn: number[] = [];
    const control: number[] = [];
    for (let i = 0; i < 9; i++) {
      worn.push(time(s));
      control.push(time(fresh()));
    }
    const total = (all: readonly number[]): number =>
      all.reduce((sum, x) => sum + x, 0);
    expect(
      total(worn),
      `usée ${worn.map((x) => x.toFixed(1)).join(" ")} ms de processeur ; neuve ${control.map((x) => x.toFixed(1)).join(" ")}`,
    ).toBeLessThan(total(control) * 3);
  });

  it("la part diffuse seule glisse, ou une place répétée : l'étendue (BS.2127 §7.3.8) ne se recalcule pas", () => {
    const panner = bs2127Panner("7.1");
    if (panner === null) throw new Error("le 7.1 fait le tour");
    const ctx = offline(0.1);
    const s = createSpatializer(ctx, "music", SEVEN_ONE, {
      channels: 2,
      diffuse: true,
      position: { azimuth: 20, width: 90, height: 45, diffuse: 0 },
    });
    const extent = vi.spyOn(panner, "extent");
    try {
      for (let i = 1; i <= 10; i++) s.place({ diffuse: i / 10 });
      s.place({});
      expect(extent).not.toHaveBeenCalled();
      // La géométrie bouge : elle se recalcule, pour les deux canaux.
      s.place({ azimuth: 40 });
      expect(extent.mock.calls.length).toBeGreaterThanOrEqual(20);
    } finally {
      extent.mockRestore();
    }
  });

  it("un pas de 2° ne reprogramme que les gains qui bougent", () => {
    const ctx = offline(0.1);
    const s = createSpatializer(ctx, "voice", SEVEN_ONE, {
      position: { azimuth: 40 },
    });
    const proto = Object.getPrototypeOf(ctx.createGain().gain) as {
      setValueCurveAtTime: (...a: unknown[]) => unknown;
    };
    const spy = vi.spyOn(proto, "setValueCurveAtTime");
    try {
      s.place({ azimuth: 42 });
      // Entre R (30°) et SR (90°) : deux gains bougent, cinq restent à 0.
      expect(spy).toHaveBeenCalledTimes(2);
    } finally {
      spy.mockRestore();
    }
  });

  for (const sr of [44_100, 96_000])
    it(`à ${sr / 1000} kHz : demi-tour et glissé tiennent la puissance et D5`, async () => {
      const out = await renderScene((at) => {
        const ctx = new OfflineAudioContext(8, Math.round(sr * 1.2), sr);
        ctx.destination.channelInterpretation = "discrete";
        const s = createSpatializer(ctx, "voice", SEVEN_ONE);
        const buffer = ctx.createBuffer(1, Math.round(sr * 1.2), sr);
        buffer.getChannelData(0).set(sine(440, -20, 1.2, sr));
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        src.start(0);
        src.connect(s.input);
        s.output.connect(ctx.destination);
        at(0.2, () => s.place({ azimuth: 180 }));
        for (let i = 1; i <= 60; i++)
          at(0.5 + i * 0.01, () => s.place({ azimuth: 180 - 3 * i }));
        return ctx;
      });
      steady(out, sr);
    });
});

describe("spatialisation — le rendu binaural (D22)", () => {
  it("sans décodeur, la sortie est le bus casque : 2 directs muets, puis l'ambisonie (W = la source × la distance)", async () => {
    const ctx = offline(0.3, 18);
    const s = createSpatializer(
      ctx,
      "voice",
      { mode: "binaural" },
      { position: { azimuth: 40, elevation: 10, distance: 2 } },
    );
    expect(s.channels).toBe(18);
    expect(busChannels({ mode: "binaural" })).toBe(18);
    const src = noise(0.25, 0.3, SR);
    player(ctx, src).connect(s.input);
    s.output.connect(ctx.destination);
    ctx.destination.channelInterpretation = "discrete";
    const out = await renderChannels(ctx);
    expect(rmsOf(out[0]!, 0)).toBe(0);
    expect(rmsOf(out[1]!, 0)).toBe(0);
    const y = new Float64Array(16);
    sphericalHarmonics(3, 40, 10, y);
    for (let k = 0; k < 16; k++)
      for (let i = 0; i < out[2]!.length; i += 997)
        expect(out[2 + k]![i] ?? 0).toBeCloseTo(
          (src[i] ?? 0) * (y[k] ?? 0) * 0.5,
          5,
        );
  });

  it("le graphe rend ce que dit le calcul : une impulsion placée donne Σ y_k · filtre_k, à chaque oreille", async () => {
    for (const [azimuth, elevation] of [
      [0, 0],
      [-70, 0],
      [135, 30],
      [10, -60],
    ] as const) {
      const ctx = offline(0.05, 2);
      const s = createSpatializer(
        ctx,
        "voice",
        { mode: "binaural" },
        { decoder: KU100, position: { azimuth, elevation } },
      );
      const imp = new Float32Array(Math.round(0.05 * SR));
      imp[0] = 1;
      player(ctx, imp).connect(s.input);
      s.output.connect(ctx.destination);
      const out = await renderChannels(ctx);
      const y = new Float64Array(16);
      sphericalHarmonics(3, azimuth, elevation, y);
      let peak = 0;
      let err = 0;
      for (const [c, filters] of [
        [0, KU100.left],
        [1, KU100.right],
      ] as const)
        for (let i = 0; i < 256; i++) {
          let want = 0;
          for (let k = 0; k < 16; k++)
            want += (y[k] ?? 0) * (filters[k]?.[i] ?? 0);
          peak = Math.max(peak, Math.abs(want));
          err = Math.max(err, Math.abs((out[c]![i] ?? 0) - want));
        }
      expect(err / peak).toBeLessThan(1e-5);
    }
  });

  it("à 44,1 kHz : les filtres sont rééchantillonnés une fois (même objet ensuite), le rendu est fini", async () => {
    const a = binauralFiltersAt(KU100, 44_100);
    expect(binauralFiltersAt(KU100, 44_100)).toBe(a);
    expect(binauralFiltersAt(KU100, 48_000)).toBe(KU100);
    expect(a.left[0]?.length).toBe(236);
    const ctx = new OfflineAudioContext(2, 4410, 44_100);
    const d = createBinauralDecoder(ctx as unknown as BaseAudioContext, KU100);
    d.output.connect(ctx.destination);
    const b = await ctx.startRendering();
    expect(b.getChannelData(0).every(Number.isFinite)).toBe(true);
  });

  it("un jeu de filtres mal formé est refusé (`SpatialError` `option`), sans repli", () => {
    const ctx = offline(0.05, 2);
    // Un appelant JavaScript (ou des données lues d'un fichier) passe ce que
    // le type interdit : l'ordre 4 n'est pas un `1 | 2 | 3`.
    const bad: IBinauralFilters[] = [
      { ...KU100, order: 4 } as unknown as IBinauralFilters,
      { ...KU100, left: KU100.left.slice(0, 9) },
      { ...KU100, sampleRate: 0 },
      { ...KU100, right: [...KU100.right.slice(1), new Float32Array(3)] },
    ];
    for (const f of bad) {
      let fault = "";
      try {
        createSpatializer(ctx, "voice", { mode: "binaural" }, { decoder: f });
      } catch (e) {
        if (e instanceof SpatialError) fault = e.reason;
      }
      expect(fault).toBe("option");
    }
  });
});

describe("spatialisation — le rendu binaural (D22), relecture de Fable", () => {
  it("I-2 : une disposition d'enceintes à 18 canaux n'est jamais décodée, même avec `decoder`", () => {
    const ctx = offline(0.05, 18);
    const layout = Array.from({ length: 18 }, (_, i) => ({
      channel: i,
      azimuth: -170 + i * 20,
      label: `E${i}`,
    }));
    const s = createSpatializer(
      ctx,
      "voice",
      { mode: "speakers", layout },
      { decoder: KU100 },
    );
    expect(s.channels).toBe(18);
    expect(s.output.channelCount).not.toBe(2);
  });

  it("un décodeur d'ordre 1 ou 2 ne lit que les (N + 1)² premiers canaux : Σ y_k · filtre_k, k < (N + 1)²", async () => {
    for (const order of [1, 2] as const) {
      const k = (order + 1) ** 2;
      const low: IBinauralFilters = {
        order,
        sampleRate: KU100.sampleRate,
        left: KU100.left.slice(0, k),
        right: KU100.right.slice(0, k),
      };
      const ctx = offline(0.05, 2);
      const s = createSpatializer(
        ctx,
        "voice",
        { mode: "binaural" },
        { decoder: low, position: { azimuth: 135, elevation: 30 } },
      );
      const imp = new Float32Array(Math.round(0.05 * SR));
      imp[0] = 1;
      player(ctx, imp).connect(s.input);
      s.output.connect(ctx.destination);
      const out = await renderChannels(ctx);
      const y = new Float64Array(16);
      sphericalHarmonics(3, 135, 30, y);
      let top = 0;
      let err = 0;
      for (const [c, filters] of [
        [0, low.left],
        [1, low.right],
      ] as const)
        for (let i = 0; i < 256; i++) {
          let want = 0;
          for (let h = 0; h < k; h++)
            want += (y[h] ?? 0) * (filters[h]?.[i] ?? 0);
          top = Math.max(top, Math.abs(want));
          err = Math.max(err, Math.abs((out[c]![i] ?? 0) - want));
        }
      expect(err / top).toBeLessThan(1e-5);
    }
  });

  it("I-5 : rééchantillonnés à 44,1 et 96 kHz, les oreilles décodées gardent leur réponse (tiers d'octave ≤ 0,05 dB, 50 Hz – 16 kHz)", () => {
    // Le critère du choix 4 de D22 : la réponse de l'OREILLE (Σ y_k · filtre_k)
    // par tiers d'octave, sur une grille de directions. Point par point, un
    // garde-fou plus large au-dessus de −20 dB : le rééchantillonnage garde
    // le filtre causal et aligné (le même retard à toute fréquence), il perd
    // donc l'oscillation de l'interpolation avant t = 0 — la tête des filtres
    // est à −38 dB (mesuré : 0,08 dB au pire point à 96 kHz ; 0,002 dB en
    // la gardant, au prix de 0,33 ms de retard en plus hors 48 kHz).
    const power = (h: Float64Array, rate: number, f: number): number => {
      let re = 0;
      let im = 0;
      const w = (2 * Math.PI * f) / rate;
      for (let i = 0; i < h.length; i++) {
        re += (h[i] ?? 0) * Math.cos(w * i);
        im -= (h[i] ?? 0) * Math.sin(w * i);
      }
      return re * re + im * im;
    };
    // Tiers d'octave (CEI 61260-1, base 10), de 50 Hz à 16 kHz.
    const centres: number[] = [];
    for (let n = -13; n <= 12; n++) centres.push(1000 * 10 ** (n / 10));
    const band = (h: Float64Array, rate: number, fc: number): number => {
      const lo = fc * 10 ** -0.05;
      const ratio = 10 ** 0.1;
      let e = 0;
      for (let i = 0; i < 12; i++)
        e += power(h, rate, lo * ratio ** ((i + 0.5) / 12));
      return e;
    };
    const y = new Float64Array(16);
    const ear = (
      filters: readonly Float32Array[],
      azimuth: number,
      elevation: number,
    ): Float64Array => {
      sphericalHarmonics(3, azimuth, elevation, y);
      const n = filters[0]?.length ?? 0;
      const o = new Float64Array(n);
      for (let k = 0; k < 16; k++) {
        const h = filters[k];
        const g = y[k] ?? 0;
        if (h !== undefined)
          for (let i = 0; i < n; i++) o[i] = (o[i] ?? 0) + g * (h[i] ?? 0);
      }
      return o;
    };
    for (const rate of [44_100, 96_000]) {
      const at = binauralFiltersAt(KU100, rate);
      let bands = 0;
      let points = 0;
      for (let elevation = -45; elevation <= 45; elevation += 45)
        for (let azimuth = -180; azimuth < 180; azimuth += 45)
          for (const [a, b] of [
            [KU100.left, at.left],
            [KU100.right, at.right],
          ] as const) {
            const h = ear(a, azimuth, elevation);
            const g = ear(b, azimuth, elevation);
            let top = 0;
            for (const f of centres)
              top = Math.max(top, power(h, KU100.sampleRate, f));
            for (const f of centres) {
              bands = Math.max(
                bands,
                Math.abs(
                  10 *
                    Math.log10(band(g, rate, f) / band(h, KU100.sampleRate, f)),
                ),
              );
              const want = power(h, KU100.sampleRate, f);
              if (want > top * 0.01)
                points = Math.max(
                  points,
                  Math.abs(10 * Math.log10(power(g, rate, f) / want)),
                );
            }
          }
      expect(bands).toBeLessThan(0.05);
      expect(points).toBeLessThan(0.1);
    }
  });

  it("un jeu rééchantillonné : le noyau se calcule une fois par point, pas par filtre ; la formule, au bit près", () => {
    const rate = 44_100;
    // Un jeu neuf : le cache est par objet.
    const fresh: IBinauralFilters = { ...KU100 };
    const sin = vi.spyOn(Math, "sin");
    let at: IBinauralFilters;
    let calls: number;
    try {
      at = binauralFiltersAt(fresh, rate);
      calls = sin.mock.calls.length;
    } finally {
      sin.mockRestore();
    }
    const r = KU100.sampleRate / rate;
    const rho = 1 / r;
    const half = 16 / rho;
    const length = at.left[0]?.length ?? 0;
    // Un sinus par point du noyau ; 32 fois plus quand chaque filtre refaisait le sien.
    expect(calls).toBeGreaterThan(0);
    expect(calls).toBeLessThanOrEqual(length * (2 * half + 1));
    for (const ear of ["left", "right"] as const)
      KU100[ear].forEach((h, f) => {
        const want = new Float32Array(length);
        for (let j = 0; j < length; j++) {
          const t = j * r;
          let s = 0;
          const hi = Math.min(h.length - 1, Math.floor(t + half));
          for (let k = Math.max(0, Math.ceil(t - half)); k <= hi; k++) {
            const x = Math.PI * rho * (t - k);
            s +=
              (h[k] ?? 0) *
              (x === 0 ? 1 : Math.sin(x) / x) *
              (0.5 + 0.5 * Math.cos((Math.PI * (t - k)) / half));
          }
          want[j] = s * rho * r;
        }
        expect(at[ear][f]).toEqual(want);
      });
  });
});
