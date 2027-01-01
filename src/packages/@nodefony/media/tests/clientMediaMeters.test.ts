/**
 * Les indicateurs de niveau côté page : le dessin (`MeterPainter`, `LedMeter`)
 * et les deux boucles de mesure (`MeterFeed`, `LevelFeed`).
 *
 * Rien de réel ici : le canvas est un contexte 2D factice qui NOTE chaque
 * appel, `requestAnimationFrame` une file qu'on avance pas à pas en donnant
 * l'horodatage, `document` un objet dont on bascule `hidden`. Aucune horloge,
 * aucun hasard : un test rejoué donne les mêmes nombres.
 *
 * Les valeurs attendues sont calculées À LA MAIN d'après les lois documentées
 * (retombée de 20 dB en 1,7 s, maintien de 1,5 s, zones à −18 et −9 dBFS,
 * échelle du spectre de −72 à −12 dB), pas en rappelant le code testé.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { bandLayout } from "../src/model/bands";
import type { BandResolution } from "../src/model/bands";
import type { IStereoLevel } from "../src/model/types";
import { createPeakBank } from "../src/web/engine/taps/PeakBank";
import type { IPeakBank, IPeakReader } from "../src/web/engine/taps/PeakBank";
import type {
  IMeterOptions,
  IPlayerAudio,
} from "../src/web/console/PlayerAudio";
import { LED_THEME, ledSignature, paintLedMeter } from "../src/web/ui/LedMeter";
import type { LedCanvas } from "../src/web/ui/LedMeter";
import { createLevelFeed, createPeakLevelFeed } from "../src/web/ui/LevelFeed";
import type { ILevelFrame } from "../src/web/ui/LevelFeed";
import {
  CALM_PROFILE,
  FULL_PROFILE,
  LITE_PROFILE,
  createMeterFeed,
} from "../src/web/ui/MeterFeed";
import { createMeterPainter, readTheme } from "../src/web/ui/MeterPainter";
import type { IMeterFrame, IMeterTheme } from "../src/web/ui/MeterPainter";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

/** Niveau en dBFS d'une amplitude linéaire. */
const db = (amplitude: number): number => 20 * Math.log10(amplitude);
/** La retombée documentée : 20 dB en 1,7 s. */
const FALL_DB_PER_S = 20 / 1.7;

// ───────────────────────── La page factice ─────────────────────────

/** Un appel noté par le contexte 2D factice, avec l'état qui le colore. */
interface ICall {
  op: string;
  args: readonly unknown[];
  fillStyle: string;
  composite: string;
}

/** Contexte 2D factice : il ne dessine rien, il note. */
function fakeContext(textWidth = 0) {
  const calls: ICall[] = [];
  const g = {
    calls,
    fillStyle: "",
    font: "",
    textAlign: "",
    textBaseline: "",
    globalCompositeOperation: "source-over",
    note(op: string, args: readonly unknown[]) {
      calls.push({
        op,
        args,
        fillStyle: g.fillStyle,
        composite: g.globalCompositeOperation,
      });
    },
    clearRect(...args: number[]) {
      g.note("clearRect", args);
    },
    fillRect(...args: number[]) {
      g.note("fillRect", args);
    },
    drawImage(...args: unknown[]) {
      g.note("drawImage", args);
    },
    fillText(...args: unknown[]) {
      g.note("fillText", args);
    },
    measureText: () => ({ width: textWidth }),
    /** Les arguments des appels `op`, dans l'ordre. */
    of(op: string): (readonly unknown[])[] {
      return calls.filter((c) => c.op === op).map((c) => c.args);
    },
  };
  return g;
}
type FakeContext = ReturnType<typeof fakeContext>;

/** Un appel à plat : son nom, puis ses arguments. */
const row = (c: ICall): unknown[] => [c.op as unknown].concat(c.args);
/** Les arguments d'un appel, puis la couleur de remplissage du moment. */
const styled = (c: ICall): unknown[] => c.args.concat(c.fillStyle);
/** Nom, arguments, et la couleur pour les seuls `fillRect`. */
const styledRow = (c: ICall): unknown[] =>
  row(c).concat(c.op === "fillRect" ? c.fillStyle : "");

/** Canvas factice : une taille CSS, une taille de tampon, un contexte (ou aucun). */
function fakeCanvas(context: FakeContext | null, cssW = 0, cssH = 0) {
  return {
    width: 0,
    height: 0,
    context,
    getContext: () => context,
    getBoundingClientRect: () => ({ width: cssW, height: cssH }),
    /** Écouteurs posés, par nom d'événement. */
    heard: new Map<string, () => void>(),
    addEventListener(type: string, fn: () => void) {
      this.heard.set(type, fn);
    },
  };
}
type FakeCanvas = ReturnType<typeof fakeCanvas>;

/**
 * `requestAnimationFrame`, `cancelAnimationFrame` et `document` factices.
 * `step(now)` joue les rappels en attente — ceux-là seulement, comme un
 * navigateur : un rappel réarmé pendant l'image attend la suivante.
 */
function fakePage(options: { hidden?: boolean; textWidth?: number } = {}) {
  const pending = new Map<number, FrameRequestCallback>();
  const visibility = new Set<() => void>();
  /** Les canvas hors écran créés par `document.createElement`, dans l'ordre. */
  const offscreen: FakeCanvas[] = [];
  let nextId = 1;
  let requested = 0;
  let cancelled = 0;
  const doc = {
    hidden: options.hidden === true,
    addEventListener(type: string, fn: () => void) {
      if (type === "visibilitychange") visibility.add(fn);
    },
    removeEventListener(type: string, fn: () => void) {
      if (type === "visibilitychange") visibility.delete(fn);
    },
    createElement() {
      const c = fakeCanvas(fakeContext(options.textWidth ?? 0));
      offscreen.push(c);
      return c;
    },
  };
  vi.stubGlobal("document", doc);
  vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => {
    requested++;
    pending.set(nextId, cb);
    return nextId++;
  });
  vi.stubGlobal("cancelAnimationFrame", (id: number) => {
    if (pending.delete(id)) cancelled++;
  });
  return {
    offscreen,
    /** Joue une image à l'instant `now` (ms) ; rend le nombre de rappels joués. */
    step(now: number): number {
      const due = [...pending.values()];
      pending.clear();
      for (const cb of due) cb(now);
      return due.length;
    },
    get pending() {
      return pending.size;
    },
    get requested() {
      return requested;
    },
    get cancelled() {
      return cancelled;
    },
    get visibilityListeners() {
      return visibility.size;
    },
    /** Cache ou montre l'onglet, et prévient les abonnés. */
    setHidden(hidden: boolean) {
      doc.hidden = hidden;
      for (const fn of visibility) fn();
    },
  };
}

// ───────────────────────── MeterPainter ─────────────────────────

const THEME: IMeterTheme = {
  ok: "ok",
  warn: "warn",
  bad: "bad",
  band: "band",
  off: "off",
  hold: "hold",
  text: "text",
  grid: "grid",
  font: "F",
};

interface IMount {
  w: number;
  h: number;
  dpr?: number;
  mini?: boolean;
  segmentPx?: number;
  resolution?: BandResolution;
  textWidth?: number;
}

/** Monte un peintre sur un canvas factice de `w` × `h` px CSS. */
function mount(o: IMount) {
  const page = fakePage({ textWidth: o.textWidth ?? 0 });
  vi.stubGlobal("window", { devicePixelRatio: o.dpr ?? 1 });
  const main = fakeContext();
  const canvas = fakeCanvas(main, o.w, o.h);
  const layout = bandLayout(o.resolution ?? "octave");
  const painter = createMeterPainter(canvas as unknown as HTMLCanvasElement, {
    layout,
    theme: THEME,
    ...(o.mini === undefined ? {} : { mini: o.mini }),
    ...(o.segmentPx === undefined ? {} : { segmentPx: o.segmentPx }),
  });
  if (painter === null) throw new Error("peintre attendu");
  const [back, lit] = page.offscreen;
  if (back?.context == null || lit?.context == null)
    throw new Error("calques hors écran attendus");
  return {
    painter,
    canvas,
    main,
    layout,
    back,
    lit,
    backG: back.context,
    litG: lit.context,
  };
}

/** Une image au plancher partout, à modifier. */
const meterFrame = (bands: number): IMeterFrame => ({
  rms: new Float32Array(2).fill(-60),
  peak: new Float32Array(2).fill(-60),
  peakHold: new Float32Array(2).fill(-60),
  bands: new Float32Array(bands).fill(-72),
  bandHold: new Float32Array(bands).fill(-72),
});

describe("MeterPainter — sans surface où dessiner", () => {
  it("canvas sans contexte 2D : pas de peintre", () => {
    fakePage();
    const canvas = fakeCanvas(null, 200, 100);
    expect(
      createMeterPainter(canvas as unknown as HTMLCanvasElement, {
        layout: bandLayout("octave"),
        theme: THEME,
      }),
    ).toBeNull();
  });

  it("calque hors écran sans contexte 2D : pas de peintre non plus", () => {
    vi.stubGlobal("document", { createElement: () => fakeCanvas(null) });
    const canvas = fakeCanvas(fakeContext(), 200, 100);
    expect(
      createMeterPainter(canvas as unknown as HTMLCanvasElement, {
        layout: bandLayout("octave"),
        theme: THEME,
      }),
    ).toBeNull();
  });

  it("canvas de taille nulle : `resize` rend false, `draw` et `clear` ne touchent à rien", () => {
    const m = mount({ w: 0, h: 0, mini: true });
    expect(m.painter.resize()).toBe(false);
    m.painter.draw(meterFrame(10));
    m.painter.clear();
    expect(m.main.calls).toEqual([]);
    expect(m.backG.calls).toEqual([]);
    expect(m.canvas.width).toBe(0);
  });

  it("avant tout `resize` : rien n'est dessiné", () => {
    const m = mount({ w: 200, h: 100, mini: true });
    m.painter.draw(meterFrame(10));
    m.painter.clear();
    expect(m.main.calls).toEqual([]);
  });

  it("canvas replié après coup (1 px) : le peintre oublie sa géométrie", () => {
    const page = fakePage();
    vi.stubGlobal("window", { devicePixelRatio: 1 });
    const main = fakeContext();
    const size = { width: 200, height: 100 };
    const canvas = {
      width: 0,
      height: 0,
      getContext: () => main,
      getBoundingClientRect: () => size,
      addEventListener: () => undefined,
    };
    const painter = createMeterPainter(canvas as unknown as HTMLCanvasElement, {
      layout: bandLayout("octave"),
      theme: THEME,
      mini: true,
    });
    expect(page.offscreen).toHaveLength(2);
    expect(painter?.resize()).toBe(true);
    size.height = 1;
    expect(painter?.resize()).toBe(false);
    main.calls.length = 0;
    painter?.draw(meterFrame(10));
    expect(main.calls).toEqual([]);
  });
});

describe("MeterPainter — mini-barre-graphe (200 × 100 px, 10 bandes d'octave)", () => {
  // Géométrie attendue : ni marge ni vumètre ; 200 px / 10 bandes = un pas de
  // 20 px, 1 px d'écart, donc des barres de 19 px ; tracé de 100 px de haut.
  const xs = Array.from({ length: 10 }, (_, b) => b * 20);

  it("`resize` : les trois tampons à la taille du canvas, le décor copié une fois", () => {
    const m = mount({ w: 200, h: 100, mini: true });
    expect(m.painter.resize()).toBe(true);
    for (const c of [m.canvas, m.back, m.lit])
      expect([c.width, c.height]).toEqual([200, 100]);
    expect(m.main.calls.map(row)).toEqual([["drawImage", m.back, 0, 0]]);
  });

  it("calques : dix barres allumées de la teinte des bandes, les mêmes éteintes, aucun texte", () => {
    const m = mount({ w: 200, h: 100, mini: true });
    m.painter.resize();
    const rects = xs.map((x) => [x, 0, 19, 100]);
    expect(m.litG.of("fillRect")).toEqual(rects);
    expect(new Set(m.litG.calls.slice(1).map((c) => c.fillStyle))).toEqual(
      new Set(["band"]),
    );
    expect(m.backG.of("fillRect")).toEqual(rects);
    expect(new Set(m.backG.calls.slice(1).map((c) => c.fillStyle))).toEqual(
      new Set(["off"]),
    );
    expect(m.backG.of("fillText")).toEqual([]);
  });

  it("une bande à mi-échelle (−42 dB) allume la moitié basse de sa barre", () => {
    const m = mount({ w: 200, h: 100, mini: true });
    m.painter.resize();
    m.main.calls.length = 0;
    const f = meterFrame(10);
    f.bands[2] = -42; // milieu de −72 … −12
    m.painter.draw(f);
    expect(m.main.calls.map(row)).toEqual([
      ["clearRect", 0, 0, 200, 100],
      ["drawImage", m.back, 0, 0],
      ["drawImage", m.lit, 40, 50, 19, 50, 40, 50, 19, 50],
    ]);
  });

  it("sommet de l'échelle (−12 dB) et au-delà : la barre entière, jamais plus", () => {
    const m = mount({ w: 200, h: 100, mini: true });
    m.painter.resize();
    const f = meterFrame(10);
    f.bands[0] = -12;
    f.bands[9] = 6;
    m.painter.draw(f);
    expect(m.main.of("drawImage").slice(2)).toEqual([
      [m.lit, 0, 0, 19, 100, 0, 0, 19, 100],
      [m.lit, 180, 0, 19, 100, 180, 0, 19, 100],
    ]);
  });

  it("maintien de crête : un trait de 1 px à la hauteur maintenue, de la couleur du maintien", () => {
    const m = mount({ w: 200, h: 100, mini: true });
    m.painter.resize();
    const f = meterFrame(10);
    f.bandHold[1] = -27; // trois quarts de l'échelle : à 25 px du haut
    m.painter.draw(f);
    const holds = m.main.calls.filter((c) => c.op === "fillRect");
    expect(holds.map(styled)).toEqual([[20, 25, 19, 1, "hold"]]);
  });

  it("silence, −Infinity, NaN : le décor seul — ni barre ni trait", () => {
    const m = mount({ w: 200, h: 100, mini: true });
    m.painter.resize();
    m.main.calls.length = 0;
    const f = meterFrame(10);
    f.bands[0] = -Infinity;
    f.bands[1] = NaN;
    f.bands[2] = -72; // le plancher lui-même
    f.bandHold[0] = NaN;
    f.bandHold[1] = -Infinity;
    // En mini, le vumètre G/D n'existe pas : un niveau fort n'y change rien.
    f.rms.fill(0);
    f.peak.fill(0);
    f.peakHold.fill(0);
    m.painter.draw(f);
    expect(m.main.calls.map(row)).toEqual([
      ["clearRect", 0, 0, 200, 100],
      ["drawImage", m.back, 0, 0],
    ]);
  });

  it("moins de bandes mesurées que de barres : seules celles-là sont lues", () => {
    const m = mount({ w: 200, h: 100, mini: true });
    m.painter.resize();
    const f = meterFrame(3);
    f.bands.fill(-12);
    m.painter.draw(f);
    expect(m.main.of("drawImage").slice(2)).toHaveLength(3);
  });

  it("`clear` : efface et recopie le décor, rien d'autre", () => {
    const m = mount({ w: 200, h: 100, mini: true });
    m.painter.resize();
    m.main.calls.length = 0;
    m.painter.clear();
    expect(m.main.calls.map(row)).toEqual([
      ["clearRect", 0, 0, 200, 100],
      ["drawImage", m.back, 0, 0],
    ]);
  });

  it("mêmes pixels que l'image d'avant : le canvas n'est pas touché ; un pixel d'écart, une autre taille, le décor seul ou un contexte rendu : tout est repeint", () => {
    const m = mount({ w: 200, h: 100, mini: true });
    m.painter.resize();
    const f = meterFrame(10);
    f.bands.fill(-42);
    f.bandHold.fill(-30);
    /** Ce que `draw` demande au canvas. */
    const drawn = (): unknown[][] => {
      m.main.calls.length = 0;
      m.painter.draw(f);
      return m.main.calls.map(styledRow);
    };
    const full = drawn();
    expect(full).toHaveLength(22); // effacer, décor, dix barres et dix traits
    for (let i = 0; i < 60; i++) expect(drawn()).toEqual([]);
    f.bands[9] = -42.1; // moins d'un pixel (0,6 dB)
    expect(drawn()).toEqual([]);
    f.bands[9] = -43;
    expect(drawn()).toHaveLength(22);
    f.bands[9] = -42;
    expect(drawn()).toEqual(full);
    f.bandHold[0] = -31;
    expect(drawn()).toHaveLength(22);
    f.bandHold[0] = -30;
    expect(drawn()).toEqual(full);
    for (const disturb of [
      () => m.painter.resize(),
      () => m.painter.clear(),
      () => m.canvas.heard.get("contextrestored")?.(),
    ]) {
      disturb();
      expect(drawn()).toEqual(full);
      expect(drawn()).toEqual([]);
    }
    // Une autre densité d'écran, à image égale.
    vi.stubGlobal("window", { devicePixelRatio: 2 });
    m.painter.resize();
    expect(drawn()).toHaveLength(22);
    expect(m.canvas.width).toBe(400);
  });

  it("segments de 4 px : des traits percés dans les deux calques, puis le mode de dessin rétabli", () => {
    const m = mount({ w: 200, h: 100, mini: true, segmentPx: 4 });
    m.painter.resize();
    // De 96 à 4 px, tous les 4 px : 24 traits de 1 px sur toute la largeur.
    const lines = Array.from({ length: 24 }, (_, i) => [0, 96 - 4 * i, 200, 1]);
    for (const g of [m.litG, m.backG]) {
      const pierced = g.calls.filter((c) => c.composite === "destination-out");
      expect(pierced.map((c) => c.args)).toEqual(lines);
      expect(g.globalCompositeOperation).toBe("source-over");
    }
  });

  it("sans segments (0, négatif) : aucune percée", () => {
    for (const segmentPx of [0, -3, 0.2]) {
      const m = mount({ w: 200, h: 100, mini: true, segmentPx });
      m.painter.resize();
      expect(m.litG.calls.filter((c) => c.composite !== "source-over")).toEqual(
        [],
      );
      vi.unstubAllGlobals();
    }
  });
});

describe("MeterPainter — panneau complet (400 × 220 px CSS, écran ×2)", () => {
  // Géométrie attendue, en px du tampon (×2) : police de 20 px CSS ; marge
  // haute 28, basse 64, tracé de 348 px (de 28 à 376) ; échelle de 96 px ;
  // deux barres de 28 px à 96 et 132 ; bandes à partir de 304, pas de 49,6 px,
  // largeur 45 ; traits de 4 px.
  const full = (o: Partial<IMount> = {}) =>
    mount({ w: 400, h: 220, dpr: 2, textWidth: 40, ...o });

  it("la densité d'écran est plafonnée à 2, et vaut 1 si elle manque", () => {
    const dense = full({ dpr: 3 });
    dense.painter.resize();
    expect([dense.canvas.width, dense.canvas.height]).toEqual([800, 440]);
    vi.unstubAllGlobals();
    const none = full({ dpr: 0 });
    none.painter.resize();
    expect([none.canvas.width, none.canvas.height]).toEqual([400, 220]);
  });

  it("calque allumé : rouge au-dessus de −9 dBFS, ambre jusqu'à −18, vert dessous (EBU R 68)", () => {
    const m = full();
    m.painter.resize();
    const zones = m.litG.calls
      .filter((c) => c.op === "fillRect" && c.fillStyle !== "band")
      .map((c) => [c.fillStyle as unknown].concat(c.args));
    // −9 dBFS : 85 % de l'échelle, à 52 px du haut du tracé ; −18 : 70 %, à 104 px.
    expect(zones).toEqual([
      ["bad", 96, 28, 28, 52],
      ["warn", 96, 80, 28, 52],
      ["ok", 96, 132, 28, 244],
      ["bad", 132, 28, 28, 52],
      ["warn", 132, 80, 28, 52],
      ["ok", 132, 132, 28, 244],
    ]);
    const bands = m.litG.calls.filter((c) => c.fillStyle === "band");
    expect(bands).toHaveLength(10);
    expect(bands.slice(0, 2).map((c) => c.args)).toEqual([
      [304, 28, 45, 348],
      [354, 28, 45, 348],
    ]);
  });

  it("vumètre : barre = valeur efficace, trait allumé = crête, trait clair = crête maintenue", () => {
    const m = full();
    m.painter.resize();
    m.main.calls.length = 0;
    const f = meterFrame(10);
    f.rms[0] = -30; // moitié de l'échelle : 174 px sur 348
    f.peak[0] = -18; // 70 % : à 104 px du haut du tracé
    f.peakHold[0] = -9; // 85 % : à 52 px
    f.peak[1] = NaN;
    f.peakHold[1] = -Infinity;
    m.painter.draw(f);
    expect(m.main.calls.map(styledRow)).toEqual([
      ["clearRect", 0, 0, 800, 440, ""],
      ["drawImage", m.back, 0, 0, ""],
      ["drawImage", m.lit, 96, 202, 28, 174, 96, 202, 28, 174, ""],
      ["drawImage", m.lit, 96, 132, 28, 4, 96, 132, 28, 4, ""],
      ["fillRect", 96, 80, 28, 4, "hold"],
    ]);
  });

  it("image incomplète (tableaux trop courts) : ce qui manque vaut silence, aucune exception", () => {
    const m = full();
    m.painter.resize();
    m.main.calls.length = 0;
    const f: IMeterFrame = {
      rms: new Float32Array(0),
      peak: new Float32Array(0),
      peakHold: new Float32Array(0),
      bands: Float32Array.of(-12, -12),
      bandHold: Float32Array.of(-12),
    };
    m.painter.draw(f);
    // Deux barres de bande, UN trait de maintien, rien pour le vumètre.
    expect(m.main.calls.map(styledRow)).toEqual([
      ["clearRect", 0, 0, 800, 440, ""],
      ["drawImage", m.back, 0, 0, ""],
      ["drawImage", m.lit, 304, 28, 45, 348, 304, 28, 45, 348, ""],
      ["fillRect", 304, 28, 45, 4, "hold"],
      ["drawImage", m.lit, 354, 28, 45, 348, 354, 28, 45, 348, ""],
    ]);
  });

  it("canal droit : dessiné sur la seconde barre, à 132 px", () => {
    const m = full();
    m.painter.resize();
    const f = meterFrame(10);
    f.rms[1] = 0;
    m.painter.draw(f);
    expect(m.main.of("drawImage").at(-1)).toEqual([
      m.lit,
      132,
      28,
      28,
      348,
      132,
      28,
      28,
      348,
    ]);
  });

  it("décor : graduations du vumètre à droite de l'échelle, lignes du spectre tous les 12 dB", () => {
    const m = full();
    m.painter.resize();
    expect(m.backG.font).toBe("600 40px F");
    const texts = m.backG.of("fillText");
    const levelMarks = texts.filter((a) => a[1] === 88);
    expect(levelMarks).toEqual([
      ["0", 88, 28],
      ["-9", 88, 80],
      ["-18", 88, 132],
      ["-30", 88, 202],
      ["-40", 88, 260],
      ["-50", 88, 318],
      ["-60", 88, 376],
    ]);
    const grid = m.backG.calls.filter((c) => c.fillStyle === "grid");
    expect(grid.map((c) => c.args)).toEqual(
      [28, 98, 167, 237, 306, 376].map((y) => [304, y, 496, 1]),
    );
    expect(texts.filter((a) => a[1] === 296).map((a) => a[0])).toEqual([
      "-12",
      "-24",
      "-36",
      "-48",
      "-60",
      "-72",
    ]);
    // « G » et « D » sous leur barre, centrés.
    expect(texts.filter((a) => a[0] === "G" || a[0] === "D")).toEqual([
      ["G", 110, 426],
      ["D", 146, 426],
    ]);
  });

  it("étiquettes des bandes : une sur deux quand elles se chevaucheraient", () => {
    // « 500 » mesure 40 px, 52 avec sa marge : plus que le pas de 49,6 px.
    const m = full({ textWidth: 40 });
    m.painter.resize();
    const labels = m.backG.of("fillText").slice(-5);
    expect(labels.map((a) => a[0])).toEqual(["31", "125", "500", "2k", "8k"]);
    expect(labels.at(0)?.slice(1)).toEqual([326.5, 426]);
    // Assez de place : toutes.
    vi.unstubAllGlobals();
    const wide = full({ textWidth: 10 });
    wide.painter.resize();
    expect(
      wide.backG
        .of("fillText")
        .slice(-10)
        .map((a) => a[0]),
    ).toEqual(wide.layout.labels);
  });

  it("tiers d'octave : les étiquettes tombent sur les octaves", () => {
    const m = full({ resolution: "third", textWidth: 10 });
    m.painter.resize();
    expect(m.layout.count).toBe(28);
    expect(
      m.backG
        .of("fillText")
        .slice(-10)
        .map((a) => a[0]),
    ).toEqual(bandLayout("octave").labels);
  });

  it("canvas bas (40 px) : les graduations trop serrées ne sont pas écrites", () => {
    const m = mount({ w: 400, h: 40, dpr: 1 });
    m.painter.resize();
    // Police de 10 px : deux graduations à moins de 10,5 px se toucheraient.
    const ys = m.backG
      .of("fillText")
      .filter((a) => a[1] === 20)
      .map((a) => Number(a[2]));
    expect(ys.at(0)).toBe(7);
    expect(ys.length).toBeGreaterThan(0);
    expect(ys.length).toBeLessThan(7);
    for (let i = 1; i < ys.length; i++)
      expect((ys[i] ?? 0) - (ys[i - 1] ?? 0)).toBeGreaterThanOrEqual(10.5);
  });
});

describe("MeterPainter — thème lu dans les variables CSS", () => {
  it("chaque variable a sa valeur par défaut ; une variable posée l'emporte, espaces retirés", () => {
    const css = (vars: Record<string, string>, fontFamily: string) => ({
      fontFamily,
      getPropertyValue: (name: string) => vars[name] ?? "",
    });
    vi.stubGlobal("getComputedStyle", () => css({}, ""));
    const el = {} as unknown as Element;
    expect(readTheme(el)).toEqual({
      ok: "#6dffa8",
      warn: "#ffc66d",
      bad: "#ff9a9a",
      band: "#4d8dff",
      off: "rgb(255 255 255 / 0.09)",
      hold: "#ffffff",
      text: "#9fb0c6",
      grid: "rgb(255 255 255 / 0.07)",
      font: "system-ui, sans-serif",
    });
    vi.stubGlobal("getComputedStyle", () =>
      css({ "--media-ok": "  #0f0 ", "--media-band": "blue" }, "Inter"),
    );
    const themed = readTheme(el);
    expect(themed.ok).toBe("#0f0");
    expect(themed.band).toBe("blue");
    expect(themed.warn).toBe("#ffc66d");
    expect(themed.font).toBe("Inter");
  });
});

// ───────────────────────── MeterFeed ─────────────────────────

/** Un `IPlayerAudio` factice : ce que `MeterFeed` en lit, et rien d'autre. */
function fakeAudio() {
  const a = {
    active: true,
    /** `false` : `openMeters` ne pose rien (contexte absent). */
    canOpen: true,
    hasLevels: true,
    /** Niveaux rendus à la prochaine lecture, en dBFS. */
    left: { peak: -Infinity, rms: -Infinity },
    right: { peak: -Infinity, rms: -Infinity },
    band: -Infinity,
    opened: [] as IMeterOptions[],
    closed: 0,
    bands: null as ReturnType<typeof bandLayout> | null,
    openMeters(o: IMeterOptions) {
      a.opened.push(o);
      if (a.canOpen) a.bands = bandLayout(o.resolution);
    },
    closeMeters() {
      a.closed++;
      a.bands = null;
    },
    levels(out: IStereoLevel) {
      if (!a.hasLevels) return false;
      out.left.peak = a.left.peak;
      out.left.rms = a.left.rms;
      out.right.peak = a.right.peak;
      out.right.rms = a.right.rms;
      return true;
    },
    spectrum(out: Float32Array) {
      out.fill(a.band);
      return true;
    },
    /** Même niveau, crête et valeur efficace, sur les deux canaux. */
    set(peak: number, rms = peak) {
      a.left = { peak, rms };
      a.right = { peak, rms };
    },
  };
  return a;
}
const asAudio = (a: ReturnType<typeof fakeAudio>) =>
  a as unknown as IPlayerAudio;

/** Ce qu'un abonné a reçu, COPIÉ (la boucle réutilise ses tableaux). */
interface ISeen {
  rms: number[];
  peak: number[];
  hold: number[];
  bands: number[];
  bandHold: number[];
  clipping: boolean;
}
function recorder() {
  const seen: ISeen[] = [];
  const listener = (f: IMeterFrame, clipping: boolean) => {
    seen.push({
      rms: [...f.rms],
      peak: [...f.peak],
      hold: [...f.peakHold],
      bands: [...f.bands],
      bandHold: [...f.bandHold],
      clipping,
    });
  };
  return { seen, listener };
}

describe("MeterFeed — la boucle ne tourne que pour quelqu'un", () => {
  it("sans abonné : ni image demandée, ni point de mesure, ni écoute du document", () => {
    const page = fakePage();
    const audio = fakeAudio();
    const feed = createMeterFeed(asAudio(audio), FULL_PROFILE);
    expect(page.requested).toBe(0);
    expect(page.visibilityListeners).toBe(0);
    expect(audio.opened).toEqual([]);
    expect(feed.layout).toBeNull();
    expect(feed.profile).toBe(FULL_PROFILE);
  });

  it("premier abonné : une image demandée ; les points de mesure s'ouvrent à la première image, avec le profil", () => {
    const page = fakePage();
    const audio = fakeAudio();
    const feed = createMeterFeed(asAudio(audio), LITE_PROFILE);
    const { seen, listener } = recorder();
    feed.subscribe(listener);
    expect(page.pending).toBe(1);
    expect(audio.opened).toEqual([]);
    audio.set(-20, -23);
    audio.band = -30;
    expect(page.step(1000)).toBe(1);
    expect(audio.opened).toEqual([LITE_PROFILE]);
    expect(feed.layout?.count).toBe(10);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.rms).toEqual([-23, -23]);
    expect(seen[0]?.peak).toEqual([-20, -20]);
    expect(seen[0]?.hold).toEqual([-20, -20]);
    expect(seen[0]?.bands).toEqual(Array.from({ length: 10 }, () => -30));
    expect(seen[0]?.bandHold).toEqual(Array.from({ length: 10 }, () => -30));
    expect(seen[0]?.clipping).toBe(false);
    // La boucle s'est réarmée : une image en attente, pas deux.
    expect(page.pending).toBe(1);
  });

  it("deux abonnés : une seule boucle, une seule ouverture, chacun servi", () => {
    const page = fakePage();
    const audio = fakeAudio();
    const feed = createMeterFeed(asAudio(audio), FULL_PROFILE);
    const a = recorder();
    const b = recorder();
    feed.subscribe(a.listener);
    feed.subscribe(b.listener);
    expect(page.pending).toBe(1);
    page.step(1000);
    page.step(1016);
    expect(audio.opened).toHaveLength(1);
    expect(a.seen).toHaveLength(2);
    expect(b.seen).toHaveLength(2);
    expect(page.visibilityListeners).toBe(1);
  });

  it("dernier désabonnement : image annulée, points retirés, plus AUCUN rappel", () => {
    const page = fakePage();
    const audio = fakeAudio();
    const feed = createMeterFeed(asAudio(audio), FULL_PROFILE);
    const a = recorder();
    const b = recorder();
    const offA = feed.subscribe(a.listener);
    const offB = feed.subscribe(b.listener);
    page.step(1000);
    offA();
    // Il reste un abonné : la boucle continue, rien n'est fermé.
    expect(page.pending).toBe(1);
    expect(audio.closed).toBe(0);
    page.step(1016);
    expect(a.seen).toHaveLength(1);
    expect(b.seen).toHaveLength(2);
    offB();
    expect(page.pending).toBe(0);
    expect(page.cancelled).toBe(1);
    expect(audio.closed).toBe(1);
    expect(feed.layout).toBeNull();
    expect(page.step(1032)).toBe(0);
    expect(b.seen).toHaveLength(2);
    const requested = page.requested;
    // Désabonnements répétés : sans effet, sans erreur.
    offA();
    offB();
    expect(audio.closed).toBe(1);
    expect(page.requested).toBe(requested);
  });

  it("dernier désabonnement : l'écoute du document est rendue (rien ne retient la boucle)", () => {
    const page = fakePage();
    const audio = fakeAudio();
    const feed = createMeterFeed(asAudio(audio), FULL_PROFILE);
    const off = feed.subscribe(() => undefined);
    expect(page.visibilityListeners).toBe(1);
    off();
    expect(page.visibilityListeners).toBe(0);
    // Un onglet qui revient ne relance rien pour personne.
    page.setHidden(true);
    page.setHidden(false);
    expect(page.pending).toBe(0);
    expect(audio.opened).toEqual([]);
    // Et un nouvel abonné retrouve une boucle entière.
    const again = recorder();
    feed.subscribe(again.listener);
    expect(page.visibilityListeners).toBe(1);
    page.step(1000);
    expect(again.seen).toHaveLength(1);
  });

  it("un abonné qui se désabonne pendant son image arrête la boucle sur-le-champ", () => {
    const page = fakePage();
    const audio = fakeAudio();
    const feed = createMeterFeed(asAudio(audio), FULL_PROFILE);
    let calls = 0;
    const off = feed.subscribe(() => {
      calls++;
      off();
    });
    page.step(1000);
    expect(calls).toBe(1);
    expect(page.pending).toBe(0);
    expect(audio.closed).toBe(1);
    expect(page.step(1016)).toBe(0);
  });

  it("onglet caché à l'abonnement : rien ne tourne ; il démarre quand l'onglet revient", () => {
    const page = fakePage({ hidden: true });
    const audio = fakeAudio();
    const feed = createMeterFeed(asAudio(audio), FULL_PROFILE);
    const { seen, listener } = recorder();
    feed.subscribe(listener);
    expect(page.pending).toBe(0);
    page.setHidden(false);
    expect(page.pending).toBe(1);
    page.step(1000);
    expect(seen).toHaveLength(1);
  });

  it("onglet caché en cours : boucle arrêtée et points retirés ; au retour, pas de retombée fantôme", () => {
    const page = fakePage();
    const audio = fakeAudio();
    const feed = createMeterFeed(asAudio(audio), FULL_PROFILE);
    const { seen, listener } = recorder();
    feed.subscribe(listener);
    audio.set(-10);
    page.step(1000);
    page.setHidden(true);
    expect(page.pending).toBe(0);
    expect(audio.closed).toBe(1);
    expect(page.step(1016)).toBe(0);
    // Dix secondes plus tard, silence : la première image repart de dt = 0,
    // l'affichage n'a pas « retombé » pendant l'absence.
    audio.set(-Infinity);
    page.setHidden(false);
    expect(page.pending).toBe(1);
    page.step(11_000);
    expect(audio.opened).toHaveLength(2);
    expect(seen).toHaveLength(2);
    expect(seen[1]?.peak).toEqual([-10, -10]);
    // Montrer un onglet déjà visible ne double pas la boucle.
    page.setHidden(false);
    expect(page.pending).toBe(1);
  });
});

describe("MeterFeed — ce qui n'est pas mesurable n'est pas publié", () => {
  it("aucun élément branché : ni ouverture ni image publiée ; dès qu'il arrive, la mesure part", () => {
    const page = fakePage();
    const audio = fakeAudio();
    audio.active = false;
    const feed = createMeterFeed(asAudio(audio), FULL_PROFILE);
    const { seen, listener } = recorder();
    feed.subscribe(listener);
    page.step(1000);
    page.step(1016);
    expect(audio.opened).toEqual([]);
    expect(seen).toEqual([]);
    expect(page.pending).toBe(1);
    audio.active = true;
    audio.set(-12);
    page.step(1032);
    expect(seen.map((s) => s.peak)).toEqual([[-12, -12]]);
  });

  it("ouverture sans effet (pas de contexte) : rien de publié, la boucle patiente", () => {
    const page = fakePage();
    const audio = fakeAudio();
    audio.canOpen = false;
    const feed = createMeterFeed(asAudio(audio), FULL_PROFILE);
    const { seen, listener } = recorder();
    feed.subscribe(listener);
    page.step(1000);
    expect(seen).toEqual([]);
    expect(feed.layout).toBeNull();
    expect(page.pending).toBe(1);
  });

  it("niveaux illisibles : l'image n'est pas publiée, ni comptée", () => {
    const page = fakePage();
    const audio = fakeAudio();
    audio.hasLevels = false;
    const feed = createMeterFeed(asAudio(audio), FULL_PROFILE);
    const { seen, listener } = recorder();
    feed.subscribe(listener);
    page.step(1000);
    expect(seen).toEqual([]);
    expect(feed.stats.frames).toBe(0);
  });

  it("l'élément repart puis revient : les points de mesure sont reposés", () => {
    const page = fakePage();
    const audio = fakeAudio();
    const feed = createMeterFeed(asAudio(audio), FULL_PROFILE);
    const { seen, listener } = recorder();
    feed.subscribe(listener);
    page.step(1000);
    // Zap : le lecteur a fermé ses mesures de lui-même.
    audio.bands = null;
    page.step(1016);
    expect(audio.opened).toHaveLength(2);
    expect(seen).toHaveLength(2);
    expect(feed.layout?.count).toBe(28);
  });

  it("mesure NaN ou −Infinity : l'affichage reste au plancher, jamais NaN", () => {
    const page = fakePage();
    const audio = fakeAudio();
    const feed = createMeterFeed(asAudio(audio), FULL_PROFILE);
    const { seen, listener } = recorder();
    feed.subscribe(listener);
    audio.set(NaN);
    audio.right = { peak: -Infinity, rms: -Infinity };
    audio.band = NaN;
    page.step(1000);
    page.step(1016);
    for (const s of seen) {
      expect(s.rms).toEqual([-60, -60]);
      expect(s.peak).toEqual([-60, -60]);
      expect(s.hold).toEqual([-60, -60]);
      expect(new Set(s.bands)).toEqual(new Set([-72]));
      expect(new Set(s.bandHold)).toEqual(new Set([-72]));
      expect(s.clipping).toBe(false);
    }
  });
});

describe("MeterFeed — balistique, à horodatages donnés", () => {
  const run = (profile = FULL_PROFILE) => {
    const page = fakePage();
    const audio = fakeAudio();
    const feed = createMeterFeed(asAudio(audio), profile);
    const rec = recorder();
    feed.subscribe(rec.listener);
    return { page, audio, feed, ...rec };
  };

  it("retombée : 20 dB en 1,7 s — 2 dB après 170 ms de silence", () => {
    const { page, audio, seen } = run();
    audio.set(-10, -14);
    audio.band = -20;
    page.step(1000);
    audio.set(-Infinity);
    audio.band = -Infinity;
    page.step(1170);
    expect(seen[1]?.peak[0]).toBeCloseTo(-12, 4);
    expect(seen[1]?.rms[0]).toBeCloseTo(-16, 4);
    expect(seen[1]?.bands[0]).toBeCloseTo(-22, 4);
    // La montée, elle, est immédiate.
    audio.set(-3, -3);
    page.step(1186);
    expect(seen[2]?.peak).toEqual([-3, -3]);
    expect(seen[2]?.rms).toEqual([-3, -3]);
  });

  it("retombée bornée : une image en retard de 5 s ne retombe que de 0,5 s", () => {
    const { page, audio, seen } = run();
    audio.set(-10);
    page.step(1000);
    audio.set(-Infinity);
    page.step(6000);
    expect(seen[1]?.peak[0]).toBeCloseTo(-10 - FALL_DB_PER_S * 0.5, 4);
  });

  it("jamais sous le plancher : −60 dBFS pour le vumètre, −72 dB pour le spectre", () => {
    const { page, audio, seen } = run();
    audio.set(-55);
    audio.band = -70;
    page.step(1000);
    audio.set(-Infinity);
    audio.band = -Infinity;
    for (let t = 1500; t <= 4000; t += 500) page.step(t);
    expect(seen.at(-1)?.peak).toEqual([-60, -60]);
    expect(seen.at(-1)?.rms).toEqual([-60, -60]);
    expect(seen.at(-1)?.hold).toEqual([-60, -60]);
    expect(new Set(seen.at(-1)?.bands)).toEqual(new Set([-72]));
    expect(new Set(seen.at(-1)?.bandHold)).toEqual(new Set([-72]));
  });

  it("maintien de crête : 1,5 s immobile, puis la même retombée", () => {
    const { page, audio, seen } = run();
    audio.set(-6);
    audio.band = -18;
    page.step(1000);
    audio.set(-Infinity);
    audio.band = -Infinity;
    page.step(1500);
    page.step(2000);
    page.step(2500); // 1,5 s tout juste : encore tenu
    expect(seen[3]?.hold).toEqual([-6, -6]);
    expect(seen[3]?.bandHold[0]).toBe(-18);
    // La crête instantanée, elle, est déjà tombée de 1,5 s.
    expect(seen[3]?.peak[0]).toBeCloseTo(-6 - FALL_DB_PER_S * 1.5, 4);
    page.step(3000);
    expect(seen[4]?.hold[0]).toBeCloseTo(-6 - FALL_DB_PER_S * 0.5, 4);
    expect(seen[4]?.bandHold[0]).toBeCloseTo(-18 - FALL_DB_PER_S * 0.5, 4);
  });

  it("maintien de crête : une crête plus haute le relève et relance son délai", () => {
    const { page, audio, seen } = run();
    audio.set(-20);
    page.step(1000);
    audio.set(-30);
    page.step(2000);
    audio.set(-8);
    page.step(2400);
    expect(seen[2]?.hold).toEqual([-8, -8]);
    audio.set(-30);
    page.step(2900);
    page.step(3400);
    page.step(3900); // 1,5 s après la crête de 2400
    expect(seen[5]?.hold).toEqual([-8, -8]);
    page.step(4000);
    expect(seen[6]?.hold[0]).toBeCloseTo(-8 - FALL_DB_PER_S * 0.1, 4);
  });

  it("écrêtage : signalé dès −0,3 dBFS, tenu 1,2 s", () => {
    const { page, audio, seen } = run();
    audio.set(-0.31);
    page.step(1000);
    expect(seen[0]?.clipping).toBe(false);
    audio.left = { peak: -0.3, rms: -3 };
    page.step(2000);
    expect(seen[1]?.clipping).toBe(true);
    audio.set(-20);
    page.step(3199);
    expect(seen[2]?.clipping).toBe(true);
    page.step(3200);
    expect(seen[3]?.clipping).toBe(false);
  });

  it("écrêtage du canal droit seul : signalé aussi", () => {
    const { page, audio, seen } = run();
    audio.right = { peak: 0, rms: -3 };
    page.step(1000);
    expect(seen[0]?.clipping).toBe(true);
  });

  it("profil allégé (80 ms) : les images trop proches ne mesurent ni ne publient", () => {
    const { page, audio, seen } = run(LITE_PROFILE);
    audio.set(-10);
    page.step(1000);
    audio.set(-Infinity);
    page.step(1040);
    page.step(1079);
    expect(seen).toHaveLength(1);
    // La boucle reste armée pendant l'attente.
    expect(page.pending).toBe(1);
    page.step(1080);
    expect(seen).toHaveLength(2);
    // La retombée suit le temps RÉEL écoulé (80 ms), pas le nombre d'images.
    expect(seen[1]?.peak[0]).toBeCloseTo(-10 - FALL_DB_PER_S * 0.08, 4);
  });

  it("profils : le calme mesure 5 fois par seconde, le complet à chaque image", () => {
    expect(FULL_PROFILE.everyMs).toBe(0);
    expect(LITE_PROFILE.everyMs).toBe(80);
    expect(CALM_PROFILE.everyMs).toBe(200);
    expect(Object.isFrozen(FULL_PROFILE)).toBe(true);
  });

  it("statistiques : coût de la dernière image, moyenne glissante, maximum, cadence", () => {
    const { page, feed } = run();
    // Une lecture d'horloge au début et une à la fin de chaque image mesurée.
    const clock = [100, 104, 200, 202, 300, 310];
    vi.spyOn(performance, "now").mockImplementation(() => clock.shift() ?? 0);
    page.step(1000);
    expect(feed.stats).toEqual({
      lastMs: 4,
      meanMs: 4,
      maxMs: 4,
      frames: 1,
      fps: 0,
    });
    page.step(1020); // 20 ms : 50 images par seconde
    expect(feed.stats.lastMs).toBe(2);
    expect(feed.stats.meanMs).toBeCloseTo(4 * 0.95 + 2 * 0.05, 10);
    expect(feed.stats.maxMs).toBe(4);
    expect(feed.stats.fps).toBeCloseTo(50, 6);
    page.step(1045); // 25 ms : 40 images par seconde
    expect(feed.stats.lastMs).toBe(10);
    expect(feed.stats.maxMs).toBe(10);
    expect(feed.stats.frames).toBe(3);
    expect(feed.stats.fps).toBeCloseTo(50 * 0.9 + 40 * 0.1, 6);
  });
});

// ───────────────────────── LevelFeed ─────────────────────────

/** Un nœud source factice : une amplitude constante par canal. */
function fakeNode(left: number, right: number) {
  return { level: [left, right], connected: 0, disconnected: 0 };
}
type FakeNode = ReturnType<typeof fakeNode>;
const asNode = (n: FakeNode) =>
  Object.assign(n, {
    connect(target: { from?: FakeNode }) {
      n.connected++;
      target.from = n;
    },
    disconnect() {
      n.disconnected++;
    },
  }) as unknown as AudioNode;

/**
 * Un contexte audio factice, réduit à ce que pose un `LevelTap` : un
 * répartiteur et deux analyseurs, dont la fenêtre rend l'amplitude du nœud
 * mesuré (signal constant : crête = valeur efficace).
 */
function fakeGraph(sampleRate = 48_000) {
  interface ISplitter {
    from?: FakeNode;
    disconnected: number;
    connect(
      a: { splitter?: ISplitter | undefined; channel: number },
      ch: number,
    ): void;
    disconnect(): void;
  }
  const analysers: {
    fftSize: number;
    smoothingTimeConstant: number;
    channel: number;
    splitter?: ISplitter | undefined;
  }[] = [];
  const splitters: ISplitter[] = [];
  const ctx = {
    sampleRate,
    currentTime: 0,
    createChannelSplitter() {
      const s: ISplitter = {
        disconnected: 0,
        connect(a, ch) {
          a.splitter = s;
          a.channel = ch;
        },
        disconnect() {
          s.disconnected++;
        },
      };
      splitters.push(s);
      return s;
    },
    createAnalyser() {
      const a = {
        fftSize: 0,
        smoothingTimeConstant: 1,
        channel: -1,
        splitter: undefined as ISplitter | undefined,
        getFloatTimeDomainData(out: Float32Array) {
          out.fill(a.splitter?.from?.level[a.channel] ?? 0);
        },
      };
      analysers.push(a);
      return a;
    },
  };
  return { ctx: ctx as unknown as BaseAudioContext, analysers, splitters };
}

/** Une banque de crêtes factice : chaque point rend les crêtes posées, en dBFS. */
function fakeBank() {
  const bank = {
    peaks: [-Infinity, -Infinity],
    attached: 0,
    removed: 0,
    size: 0,
    attach(): IPeakReader {
      bank.attached++;
      return {
        readPeak(out) {
          out[0] = bank.peaks[0] ?? -Infinity;
          out[1] = bank.peaks[1] ?? -Infinity;
        },
        remove() {
          bank.removed++;
        },
      };
    },
  };
  return bank;
}

/** Copie d'une image de vumètre (la boucle réutilise ses tableaux). */
interface ILevelSeen {
  peak: number[];
  rms: number[];
  hold: number[];
  clip: boolean;
}
function levelRecorder() {
  const seen: ILevelSeen[] = [];
  const listener = (f: ILevelFrame) => {
    seen.push({
      peak: [...f.peak],
      rms: [...f.rms],
      hold: [...f.hold],
      clip: f.clip,
    });
  };
  return { seen, listener };
}

describe("LevelFeed — points de mesure sur analyseurs", () => {
  it("un signal connu : −6,02 dBFS à gauche (0,5), −12,04 à droite (0,25), crête et valeur efficace", () => {
    const page = fakePage();
    const graph = fakeGraph();
    const feed = createLevelFeed(graph.ctx);
    expect(feed.engine).toBe("analysers");
    expect(feed.size).toBe(0);
    expect(page.requested).toBe(0);
    const node = fakeNode(0.5, -0.25);
    const { seen, listener } = levelRecorder();
    feed.watch(asNode(node), listener);
    expect(feed.size).toBe(1);
    expect(node.connected).toBe(1);
    // Fenêtre de 2048 échantillons, lissage de l'analyseur écarté.
    expect(graph.analysers.map((a) => [a.fftSize, a.channel])).toEqual([
      [2048, 0],
      [2048, 1],
    ]);
    expect(graph.analysers.every((a) => a.smoothingTimeConstant === 0)).toBe(
      true,
    );
    page.step(1000);
    expect(seen).toHaveLength(1);
    expect(seen[0]?.peak[0]).toBeCloseTo(db(0.5), 4);
    expect(seen[0]?.peak[1]).toBeCloseTo(db(0.25), 4);
    expect(seen[0]?.rms[0]).toBeCloseTo(db(0.5), 4);
    expect(seen[0]?.rms[1]).toBeCloseTo(db(0.25), 4);
    expect(seen[0]?.hold[0]).toBeCloseTo(db(0.5), 4);
    expect(seen[0]?.clip).toBe(false);
  });

  it("crête seule (`rms: false`) : la valeur efficace reste au plancher", () => {
    const page = fakePage();
    const feed = createLevelFeed(fakeGraph().ctx, { rms: false });
    const { seen, listener } = levelRecorder();
    feed.watch(asNode(fakeNode(0.5, 0.5)), listener);
    page.step(1000);
    expect(seen[0]?.peak[0]).toBeCloseTo(db(0.5), 4);
    expect(seen[0]?.rms).toEqual([-60, -60]);
  });

  it("silence numérique : tout au plancher, jamais −Infinity ni NaN", () => {
    const page = fakePage();
    const feed = createLevelFeed(fakeGraph().ctx);
    const { seen, listener } = levelRecorder();
    const node = fakeNode(0, NaN);
    feed.watch(asNode(node), listener);
    page.step(1000);
    page.step(1016);
    for (const s of seen) {
      expect(s.peak).toEqual([-60, -60]);
      expect(s.rms).toEqual([-60, -60]);
      expect(s.hold).toEqual([-60, -60]);
      expect(s.clip).toBe(false);
    }
  });

  it("retombée : 20 dB en 1,7 s ; maintien de crête : 1,5 s", () => {
    const page = fakePage();
    const feed = createLevelFeed(fakeGraph().ctx);
    const node = fakeNode(0.1, 0.1); // −20 dBFS
    const { seen, listener } = levelRecorder();
    feed.watch(asNode(node), listener);
    page.step(1000);
    node.level = [0, 0];
    page.step(1170);
    expect(seen[1]?.peak[0]).toBeCloseTo(-22, 4);
    expect(seen[1]?.rms[1]).toBeCloseTo(-22, 4);
    expect(seen[1]?.hold[0]).toBeCloseTo(-20, 4);
    page.step(1670);
    page.step(2170);
    page.step(2500); // 1,5 s après la crête : encore tenue
    expect(seen[4]?.hold[0]).toBeCloseTo(-20, 4);
    page.step(2670);
    expect(seen[5]?.hold[0]).toBeCloseTo(-20 - FALL_DB_PER_S * 0.17, 4);
    // Une image en retard de 10 s ne retombe que de 0,5 s.
    const before = seen[5]?.hold[0] ?? 0;
    page.step(12_670);
    expect(seen[6]?.hold[0]).toBeCloseTo(before - FALL_DB_PER_S * 0.5, 4);
  });

  it("écrêtage : pleine échelle sur un canal, voyant tenu 1,2 s", () => {
    const page = fakePage();
    const feed = createLevelFeed(fakeGraph().ctx);
    const node = fakeNode(0.96, 0.5); // −0,35 dBFS : sous le seuil de −0,3
    const { seen, listener } = levelRecorder();
    feed.watch(asNode(node), listener);
    page.step(1000);
    expect(seen[0]?.clip).toBe(false);
    node.level = [0.5, 1];
    page.step(1016);
    expect(seen[1]?.clip).toBe(true);
    node.level = [0.5, 0.5];
    page.step(2215);
    expect(seen[2]?.clip).toBe(true);
    page.step(2216);
    expect(seen[3]?.clip).toBe(false);
  });

  it("`everyMs` : la première image mesure toujours, les trop proches sont sautées", () => {
    const page = fakePage();
    const feed = createLevelFeed(fakeGraph().ctx, { everyMs: 33 });
    const { seen, listener } = levelRecorder();
    feed.watch(asNode(fakeNode(0.5, 0.5)), listener);
    page.step(1000);
    page.step(1016);
    page.step(1032);
    expect(seen).toHaveLength(1);
    expect(page.pending).toBe(1);
    page.step(1033);
    expect(seen).toHaveLength(2);
  });

  it("`everyMs` négatif : traité comme 0, chaque image mesure", () => {
    const page = fakePage();
    const feed = createLevelFeed(fakeGraph().ctx, { everyMs: -50 });
    const { seen, listener } = levelRecorder();
    feed.watch(asNode(fakeNode(0.5, 0.5)), listener);
    page.step(1000);
    page.step(1001);
    expect(seen).toHaveLength(2);
  });
});

describe("LevelFeed — une boucle pour tous les points, arrêtée avec le dernier", () => {
  it("trois points : une seule image demandée par tour, chacun son niveau", () => {
    const page = fakePage();
    const graph = fakeGraph();
    const feed = createLevelFeed(graph.ctx);
    const recs = [0.5, 0.25, 0.125].map((amplitude) => {
      const rec = levelRecorder();
      feed.watch(asNode(fakeNode(amplitude, amplitude)), rec.listener);
      return rec;
    });
    expect(feed.size).toBe(3);
    expect(page.pending).toBe(1);
    expect(page.visibilityListeners).toBe(1);
    page.step(1000);
    expect(page.pending).toBe(1);
    expect(recs.map((r) => r.seen[0]?.peak[0])).toEqual([
      expect.closeTo(db(0.5), 4),
      expect.closeTo(db(0.25), 4),
      expect.closeTo(db(0.125), 4),
    ]);
  });

  it("retirer un point : débranché une fois, les autres continuent ; le dernier arrête tout", () => {
    const page = fakePage();
    const graph = fakeGraph();
    const feed = createLevelFeed(graph.ctx);
    const a = levelRecorder();
    const b = levelRecorder();
    const nodeA = fakeNode(0.5, 0.5);
    const offA = feed.watch(asNode(nodeA), a.listener);
    const offB = feed.watch(asNode(fakeNode(0.5, 0.5)), b.listener);
    page.step(1000);
    offA();
    expect(feed.size).toBe(1);
    expect(nodeA.disconnected).toBe(1);
    expect(graph.splitters[0]?.disconnected).toBe(1);
    expect(page.pending).toBe(1);
    page.step(1016);
    expect(a.seen).toHaveLength(1);
    expect(b.seen).toHaveLength(2);
    offB();
    expect(feed.size).toBe(0);
    expect(page.pending).toBe(0);
    expect(page.cancelled).toBe(1);
    expect(page.visibilityListeners).toBe(0);
    // Plus aucun rappel, même si une image arrive ou si l'onglet revient.
    expect(page.step(1032)).toBe(0);
    page.setHidden(false);
    expect(page.pending).toBe(0);
    expect(b.seen).toHaveLength(2);
    // Retraits répétés : sans effet, le point n'est pas débranché deux fois.
    offA();
    offB();
    expect(nodeA.disconnected).toBe(1);
    expect(graph.splitters[1]?.disconnected).toBe(1);
    expect(feed.size).toBe(0);
  });

  it("après un arrêt complet, un nouveau point relance une boucle entière", () => {
    const page = fakePage();
    const feed = createLevelFeed(fakeGraph().ctx);
    const first = levelRecorder();
    const off = feed.watch(asNode(fakeNode(0.5, 0.5)), first.listener);
    page.step(1000);
    off();
    expect(page.visibilityListeners).toBe(0);
    const { seen, listener } = levelRecorder();
    feed.watch(asNode(fakeNode(0.25, 0.25)), listener);
    expect(page.pending).toBe(1);
    // L'écoute du document est reposée : cacher l'onglet suspend de nouveau.
    expect(page.visibilityListeners).toBe(1);
    page.step(60_000);
    expect(first.seen).toHaveLength(1);
    expect(seen[0]?.peak[0]).toBeCloseTo(db(0.25), 4);
    page.setHidden(true);
    expect(page.pending).toBe(0);
  });

  it("un point qui se retire pendant son image : la boucle s'arrête sur-le-champ", () => {
    const page = fakePage();
    const feed = createLevelFeed(fakeGraph().ctx);
    let calls = 0;
    const off = feed.watch(asNode(fakeNode(0.5, 0.5)), () => {
      calls++;
      off();
    });
    page.step(1000);
    expect(calls).toBe(1);
    expect(page.pending).toBe(0);
    expect(page.step(1016)).toBe(0);
  });

  it("onglet caché : boucle suspendue, points gardés ; au retour, reprise sans retombée fantôme", () => {
    const page = fakePage({ hidden: true });
    const feed = createLevelFeed(fakeGraph().ctx);
    const node = fakeNode(0.1, 0.1);
    const { seen, listener } = levelRecorder();
    feed.watch(asNode(node), listener);
    expect(page.pending).toBe(0);
    page.setHidden(false);
    expect(page.pending).toBe(1);
    page.step(1000);
    page.setHidden(true);
    expect(page.pending).toBe(0);
    expect(feed.size).toBe(1);
    expect(node.disconnected).toBe(0);
    expect(page.step(1016)).toBe(0);
    node.level = [0, 0];
    page.setHidden(false);
    page.setHidden(false);
    expect(page.pending).toBe(1);
    page.step(31_000);
    expect(seen).toHaveLength(2);
    expect(seen[1]?.peak[0]).toBeCloseTo(-20, 4);
  });
});

describe("LevelFeed — sur la banque de crêtes", () => {
  it("les crêtes viennent de la banque ; aucun analyseur n'est créé ; la valeur efficace reste au plancher", () => {
    const page = fakePage();
    const graph = fakeGraph();
    const bank = fakeBank();
    const feed = createLevelFeed(graph.ctx, { peaks: bank as IPeakBank });
    expect(feed.engine).toBe("worklet");
    const { seen, listener } = levelRecorder();
    const off = feed.watch(asNode(fakeNode(1, 1)), listener);
    expect(bank.attached).toBe(1);
    expect(graph.analysers).toEqual([]);
    bank.peaks = [-12, -0.2];
    page.step(1000);
    expect(seen[0]?.peak[0]).toBeCloseTo(-12, 4);
    expect(seen[0]?.peak[1]).toBeCloseTo(-0.2, 4);
    expect(seen[0]?.rms).toEqual([-60, -60]);
    expect(seen[0]?.clip).toBe(true);
    off();
    off();
    expect(bank.removed).toBe(1);
  });

  it("écrêtage : une crête à −0,3 dBFS exactement, lue en simple précision, allume le voyant", () => {
    const page = fakePage();
    const bank = fakeBank();
    const feed = createLevelFeed(fakeGraph().ctx, {
      peaks: bank as IPeakBank,
    });
    const { seen, listener } = levelRecorder();
    feed.watch(asNode(fakeNode(1, 1)), listener);
    bank.peaks = [-0.3, -0.31];
    page.step(1000);
    expect(seen[0]?.clip).toBe(true);
    bank.peaks = [-0.31, -0.31];
    page.step(3000);
    expect(seen[1]?.clip).toBe(false);
  });

  it("`createPeakLevelFeed` sans AudioWorklet : repli sur les analyseurs, crête seule", async () => {
    const page = fakePage();
    const graph = fakeGraph();
    const feed = await createPeakLevelFeed(graph.ctx);
    expect(feed.engine).toBe("analysers");
    const { seen, listener } = levelRecorder();
    feed.watch(asNode(fakeNode(0.5, 0.5)), listener);
    page.step(1000);
    expect(seen[0]?.peak[0]).toBeCloseTo(db(0.5), 4);
    expect(seen[0]?.rms).toEqual([-60, -60]);
  });

  /** Un `AudioWorkletNode` factice qui retient ses options. */
  const stubWorklet = () => {
    const built: { every: unknown; posted: unknown[] }[] = [];
    class FakeWorkletNode {
      readonly posted: unknown[] = [];
      readonly port = {
        addEventListener: () => undefined,
        start: () => undefined,
        postMessage: (m: unknown) => {
          this.posted.push(m);
        },
        close: () => undefined,
      };
      constructor(
        _ctx: unknown,
        _name: string,
        options: { processorOptions?: { every?: unknown } },
      ) {
        built.push({
          every: options.processorOptions?.every,
          posted: this.posted,
        });
      }
    }
    vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
    return built;
  };
  const withWorklet = (sampleRate: number, addModule: () => Promise<void>) =>
    Object.assign(fakeGraph(sampleRate).ctx, { audioWorklet: { addModule } });

  it("`createPeakLevelFeed` avec AudioWorklet : un envoi du processeur par image (16 ms), ou par `everyMs`", async () => {
    fakePage();
    const built = stubWorklet();
    const ok = () => Promise.resolve();
    // 48 kHz : 16 ms = 768 échantillons = 6 blocs de 128.
    const feed = await createPeakLevelFeed(withWorklet(48_000, ok));
    expect(feed.engine).toBe("worklet");
    // 80 ms = 3840 échantillons = 30 blocs.
    await createPeakLevelFeed(withWorklet(48_000, ok), { everyMs: 80 });
    // 8 kHz : 16 ms = 128 échantillons = 1 bloc ; jamais moins d'un.
    await createPeakLevelFeed(withWorklet(8000, ok));
    await createPeakLevelFeed(withWorklet(3000, ok), { everyMs: -5 });
    expect(built.map((b) => b.every)).toEqual([6, 30, 1, 1]);
  });

  it("onglet caché : la banque de `createPeakLevelFeed` se tait sans qu'un câble bouge ; celle de l'appelant, jamais", async () => {
    const page = fakePage({ hidden: true });
    const built = stubWorklet();
    const ok = () => Promise.resolve();
    const feed = await createPeakLevelFeed(withWorklet(48_000, ok));
    const node = fakeNode(1, 1);
    // Posé page cachée : muet d'emblée.
    const off = feed.watch(asNode(node), () => undefined);
    expect(built[0]?.posted).toEqual(["mute"]);
    page.setHidden(false);
    page.setHidden(true);
    page.setHidden(false);
    expect(built[0]?.posted).toEqual(["mute", "live", "mute", "live"]);
    expect([node.connected, node.disconnected]).toEqual([1, 0]);
    off();
    expect(built).toHaveLength(1);

    const shared = await createPeakBank(withWorklet(48_000, ok));
    createLevelFeed(fakeGraph().ctx, { peaks: shared }).watch(
      asNode(fakeNode(1, 1)),
      () => undefined,
    );
    page.setHidden(true);
    expect(built[1]?.posted).toEqual([]);
  });

  it("`createPeakLevelFeed` : module refusé (CSP) — repli sur les analyseurs, sans exception", async () => {
    fakePage();
    stubWorklet();
    const refused = () => Promise.reject(new Error("refusé"));
    const feed = await createPeakLevelFeed(withWorklet(48_000, refused));
    expect(feed.engine).toBe("analysers");
  });
});

// ───────────────────────── LedMeter ─────────────────────────

describe("vumètre à LED — dessin, segment par segment", () => {
  /** Canvas factice : chaque rectangle peint, avec sa couleur. */
  const led = () => {
    const rects: { x: number; y: number; w: number; h: number; c: string }[] =
      [];
    const cleared: number[][] = [];
    const g: LedCanvas = {
      fillStyle: "",
      clearRect: (...args) => {
        cleared.push(args);
      },
      fillRect(x, y, w, h) {
        rects.push({
          x,
          y,
          w,
          h,
          c: typeof g.fillStyle === "string" ? g.fillStyle : "motif",
        });
      },
    };
    return { g, rects, cleared };
  };
  const T = { ok: "ok", warn: "warn", bad: "bad", off: "off" };
  const frame = (peak: number, hold = peak, clip = false): ILevelFrame => ({
    peak: Float32Array.of(peak, peak),
    rms: Float32Array.of(-60, -60),
    hold: Float32Array.of(hold, hold),
    clip,
  });

  it("sans image : tout éteint, voyant d'écrêtage compris, sur toute la hauteur", () => {
    const { g, rects, cleared } = led();
    paintLedMeter(g, 10, 310, null, 30, T, 1);
    expect(cleared).toEqual([[0, 0, 10, 310]]);
    // 31 rangées de 10 px (le voyant, puis 30 segments), 9 px peints chacune.
    expect(rects).toHaveLength(31);
    expect(new Set(rects.map((r) => r.c))).toEqual(new Set(["off"]));
    expect(rects[0]).toEqual({ x: 0, y: 0, w: 10, h: 9, c: "off" });
    expect(rects[1]).toEqual({ x: 0, y: 300, w: 10, h: 9, c: "off" });
    expect(rects[30]).toEqual({ x: 0, y: 10, w: 10, h: 9, c: "off" });
  });

  it("pleine échelle : 21 verts (jusqu'à −18 dBFS), 4 ambre (jusqu'à −10), 5 rouges", () => {
    const { g, rects } = led();
    paintLedMeter(g, 10, 310, frame(0), 30, T, 1);
    // Du bas vers le haut, après le voyant ; seuils de 2 dB en 2 dB.
    expect(rects.slice(1).map((r) => r.c)).toEqual([
      ...Array.from({ length: 21 }, () => "ok"),
      ...Array.from({ length: 4 }, () => "warn"),
      ...Array.from({ length: 5 }, () => "bad"),
    ]);
    // Pas d'écrêtage signalé : le voyant reste éteint.
    expect(rects[0]?.c).toBe("off");
  });

  it("maintien de crête : un segment isolé au-dessus du niveau, de la couleur de sa zone", () => {
    const { g, rects } = led();
    // Niveau à −40 dBFS (10 segments), crête tenue à −8 dBFS (26e segment, rouge).
    paintLedMeter(g, 10, 310, frame(-40, -8), 30, T, 1);
    const lit = rects
      .slice(1)
      .map((r, i) => (r.c === "off" ? -1 : i))
      .filter((i) => i >= 0);
    expect(lit).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 25]);
    expect(rects[26]?.c).toBe("bad");
  });

  it("écrêtage : le voyant de tête passe au rouge, sur chaque colonne", () => {
    const { g, rects } = led();
    paintLedMeter(g, 20, 310, frame(-20, -20, true), 30, T, 2);
    const lamps = rects.filter((r) => r.y === 0);
    expect(lamps.map((r) => r.c)).toEqual(["bad", "bad"]);
    // Deux colonnes de 8 px séparées de 3 px (16 % de 20 px, arrondi).
    expect(lamps.map((r) => [r.x, r.w])).toEqual([
      [0, 8],
      [11, 8],
    ]);
  });

  it("NaN, −Infinity, niveau sous le plancher : rien d'allumé, aucune exception", () => {
    for (const level of [NaN, -Infinity, -60, -200]) {
      const { g, rects } = led();
      paintLedMeter(g, 10, 310, frame(level), 30, T, 1);
      expect(new Set(rects.map((r) => r.c))).toEqual(new Set(["off"]));
    }
  });

  it("image à un seul canal : la colonne sans mesure reste éteinte, aucune exception", () => {
    const { g, rects } = led();
    const mono: ILevelFrame = {
      peak: Float32Array.of(-20),
      rms: Float32Array.of(-60),
      hold: Float32Array.of(-20),
      clip: false,
    };
    paintLedMeter(g, 20, 310, mono, 30, T, 2);
    const litAt = (x: number) =>
      rects.filter((r) => r.x === x && r.c !== "off").length;
    expect(litAt(0)).toBe(20);
    expect(litAt(11)).toBe(0);
    // La signature reste un nombre : elle se compare d'une image à l'autre.
    expect(ledSignature(mono, 30, 2)).toBe(ledSignature(mono, 30, 2));
    expect(ledSignature({ ...mono, clip: true }, 30, 2)).not.toBe(
      ledSignature(mono, 30, 2),
    );
  });

  it("réglages par défaut : 30 segments, deux colonnes, thème livré", () => {
    const { g, rects } = led();
    paintLedMeter(g, 20, 310, frame(0));
    expect(rects).toHaveLength(62);
    expect(new Set(rects.map((r) => r.c))).toEqual(
      new Set([LED_THEME.ok, LED_THEME.warn, LED_THEME.bad, LED_THEME.off]),
    );
  });

  it("canvas minuscule : chaque segment garde au moins 1 px", () => {
    const { g, rects } = led();
    paintLedMeter(g, 2, 8, frame(0), 30, T, 2);
    expect(rects.every((r) => r.h === 1)).toBe(true);
  });
});

describe("vumètre à LED — aucun dessin quand rien ne change", () => {
  it("son stable, puis silence retombé : la signature se fige, le canvas n'est plus touché", () => {
    const page = fakePage();
    const feed = createLevelFeed(fakeGraph().ctx, { rms: false });
    const node = fakeNode(0.1, 0.1);
    // Le montage d'une tranche : ne repeindre que si la signature a changé.
    let painted = 0;
    let last = ledSignature(null, 30, 2);
    const paints: number[] = [];
    feed.watch(asNode(node), (f) => {
      const sig = ledSignature(f, 30, 2);
      if (sig === last) return;
      last = sig;
      painted++;
    });
    const play = (from: number, to: number) => {
      for (let t = from; t < to; t += 16) page.step(t);
      paints.push(painted);
    };
    play(1000, 2000); // son stable à −20 dBFS : un seul dessin
    node.level = [0, 0];
    play(2000, 9000); // retombée complète : 20 segments + maintien qui s'éteignent
    play(9000, 12_000); // silence installé
    expect(paints[0]).toBe(1);
    expect(paints[1]).toBeGreaterThan(20);
    // Pas un dessin de plus en 3 s de silence (187 images).
    expect(paints[2]).toBe(paints[1]);
    expect(last).toBe(0);
  });
});
