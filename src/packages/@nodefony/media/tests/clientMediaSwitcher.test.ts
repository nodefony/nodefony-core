/**
 * Le mélangeur d'images, son état et ses automatismes (`media/switcher`,
 * ADR D16, maquette `regie-tv.html`) : sans DOM ni horloge, le temps est
 * passé à chaque geste.
 */
import { describe, expect, it } from "vitest";
import {
  ARMED_MAX,
  Director,
  INSTANT_EPS,
  Switcher,
  Watchdog,
  afvDefault,
  afvGainAt,
  LAYERS_MAX,
  SAFE_AREA,
  blackAt,
  cornerLayer,
  gridLayers,
  layersRefusal,
  layoutCells,
  layoutLayers,
  positionAt,
  shareIn,
  type ILayer,
  type ISwitcherState,
  type ITake,
  type LayersRefusal,
  type TransitionShares,
} from "../src/switcher";

/** Un mélangeur à trois sources : `tv` à l'antenne, `cam` en PRÊT, `guest`. */
const rig = (): Switcher => {
  const s = new Switcher();
  s.add("tv", 0);
  s.add("cam", 0);
  s.add("guest", 0);
  return s;
};

describe("media/switcher — Switcher : PRÊT, ANTENNE, levier", () => {
  it("la première source va à l'antenne, la seconde en PRÊT, la suivante attend", () => {
    const s = rig();
    expect([s.program, s.preview]).toEqual(["tv", "cam"]);
    expect([s.tally("tv"), s.tally("cam"), s.tally("guest")]).toEqual([
      "program",
      "preview",
      null,
    ]);
  });

  it("PRÊT refuse la source à l'antenne, une source inconnue, et tout changement pendant une transition", () => {
    const s = rig();
    expect(s.setPreview("tv")).toBe(false);
    expect(s.setPreview("nope")).toBe(false);
    expect(s.setPreview("guest")).toBe(true);
    s.setLever(0.3, 1);
    expect(s.setPreview("cam")).toBe(false);
    expect(s.preview).toBe("guest");
  });

  it("CUT : PRÊT passe à l'antenne d'un coup, l'ancienne va en PRÊT ; le levier ne bouge pas, la prise est annoncée", () => {
    const s = rig();
    const takes: ITake[] = [];
    s.onTake((t) => takes.push(t));
    expect(s.cut(5)).toBe(true);
    expect([s.program, s.preview]).toEqual(["cam", "tv"]);
    expect(s.state).toMatchObject({ direction: 1, lever: 0, programSince: 5 });
    expect(takes).toEqual([{ from: "tv", to: "cam", atS: 5, by: "cut" }]);
  });

  it("le levier : à mi-course les deux sources sont à l'antenne ; au bout, elles s'échangent et le levier RESTE au bout, la suivante se tire dans l'autre sens", () => {
    const s = rig();
    s.setLever(0.5, 1);
    expect(s.transitioning).toBe(true);
    expect([s.tally("tv"), s.tally("cam")]).toEqual(["program", "program"]);
    expect([s.share("tv"), s.share("cam")]).toEqual([0.5, 0.5]);
    s.setLever(1, 2);
    expect([s.program, s.preview]).toEqual(["cam", "tv"]);
    expect(s.state).toMatchObject({ position: 0, lever: 1, direction: -1 });
    // Remonté d'un quart : la transition suivante est au quart.
    s.setLever(0.75, 3);
    expect(s.state.position).toBeCloseTo(0.25);
    // Ramené à son départ : abandonnée, rien n'a changé.
    s.setLever(1, 4);
    expect(s.state).toMatchObject({ position: 0, program: "cam" });
  });

  it("AUTO : la transition se joue à la durée réglée, depuis où en est le levier ; le levier tiré pendant un AUTO est ignoré", () => {
    const s = rig();
    const takes: ITake[] = [];
    s.onTake((t) => takes.push(t));
    s.setLever(0.4, 10);
    expect(s.auto(10)).toBe(true);
    s.setLever(0.9, 10.1);
    s.tick(10.3);
    expect(s.state.position).toBeCloseTo(0.7);
    expect(s.state.auto).toBe(true);
    // 0,4 + 0,6 s à 1 s la course : au bout (10,7, au-delà de l'arrondi de 10,6 − 10).
    s.tick(10.7);
    // La prise est datée de la FIN de la transition (10 + 0,6), pas de l'image qui l'a vue (ADR D18).
    expect([s.program, s.preview]).toEqual(["cam", "tv"]);
    expect(s.state).toMatchObject({ auto: false, lever: 1, direction: -1 });
    expect(takes).toEqual([{ from: "tv", to: "cam", atS: 10.6, by: "mix" }]);
  });

  it("les parts de l'image : fondu et volet linéaires, passage par le noir en deux moitiés", () => {
    const s = rig();
    s.transition = "dip";
    s.setLever(0.25, 1);
    expect([s.share("tv"), s.share("cam")]).toEqual([0.5, 0]);
    s.setLever(0.75, 1);
    expect([s.share("tv"), s.share("cam")]).toEqual([0, 0.5]);
    s.setLever(0, 1);
    s.transition = "wipe";
    s.setLever(0.2, 1);
    expect(s.share("tv")).toBeCloseTo(0.8);
    expect(s.share("guest")).toBe(0);
  });

  it("une transition à soi : ses parts mènent l'image, le son qui suit et la vue d'un autre fil", () => {
    const s = rig();
    s.define("iris", [
      [0, 1, 0],
      [0.5, 1, 0.25],
      [1, 0, 1],
    ]);
    s.transition = "iris";
    const at = (p: number) => {
      s.setLever(p, 1);
      return [s.share("tv"), s.share("cam")];
    };
    expect(at(0.25)).toEqual([1, 0.125]);
    expect(at(0.5)).toEqual([1, 0.25]);
    expect(at(0.75)).toEqual([0.5, 0.625]);
    expect(s.afvGain("cam")).toBeCloseTo(Math.sin((0.625 * Math.PI) / 2));
    // L'état seul suffit : il est passé d'un fil à l'autre, sans la transition.
    expect(shareIn(structuredClone(s.state), "cam")).toBe(0.625);
  });

  it("transition refusée : inconnue, nom pris, parts qui sautent au bout ou reculent", () => {
    const s = rig();
    expect(() => {
      s.transition = "iris";
    }).toThrow(RangeError);
    expect(() => new Switcher({ transition: "iris" })).toThrow(RangeError);
    const good: TransitionShares = [
      [0, 1, 0],
      [1, 0, 1],
    ];
    for (const name of ["", "cut", "mix"])
      expect(() => s.define(name, good)).toThrow(RangeError);
    const bad: readonly TransitionShares[] = [
      [],
      [[0, 1, 0]],
      [
        [0, 1, 0],
        [1, 0, 0.9],
      ],
      [
        [0, 1, 0],
        [0.6, 1, 1],
        [0.6, 0, 1],
        [1, 0, 1],
      ],
      [
        [0, 1, 0],
        [0.5, Number.NaN, 0],
        [1, 0, 1],
      ],
    ];
    for (const shares of bad)
      expect(() => s.define("iris", shares)).toThrow(RangeError);
    expect(s.state.transition).toBe("mix");
  });

  it("le son qui suit l'image : à puissance constante (−3 dB chacune à mi-fondu), éteint par le fondu au noir", () => {
    const s = rig();
    s.setLever(0.5, 1);
    expect(s.afvGain("tv")).toBeCloseTo(Math.SQRT1_2);
    expect(s.afvGain("cam")).toBeCloseTo(Math.SQRT1_2);
    s.setLever(0, 1);
    expect(s.afvGain("tv")).toBe(1);
    s.fadeToBlack(2);
    s.tick(2.5);
    expect(s.afvGain("tv")).toBeCloseTo(0.5);
  });

  it("FONDU AU NOIR : va au noir à la durée réglée, en revient d'où il en est", () => {
    const s = rig();
    s.durationS = 2;
    s.fadeToBlack(0);
    s.tick(1);
    expect(s.state.black).toBeCloseTo(0.5);
    s.tick(3);
    expect(s.state).toMatchObject({ black: 1, toBlack: true });
    s.fadeToBlack(4);
    s.tick(5);
    expect(s.state.black).toBeCloseTo(0.5);
    s.tick(7);
    expect(s.state.black).toBe(0);
  });

  it("une source qui part : à l'antenne, le noir la remplace (rien ne monte seul) et la transition s'arrête ; en PRÊT, PRÊT se vide", () => {
    const s = rig();
    s.setLever(0.5, 1);
    s.remove("tv", 2);
    expect(s.state).toMatchObject({
      program: null,
      preview: "cam",
      position: 0,
    });
    s.remove("cam", 3);
    expect(s.preview).toBeNull();
    expect(s.cut(4)).toBe(false);
  });

  it("CUT direct sur une source, même pendant une transition (qu'il termine d'abord)", () => {
    const s = rig();
    s.setLever(0.5, 1);
    expect(s.cutTo("guest", 2)).toBe(true);
    expect([s.program, s.preview]).toEqual(["guest", "cam"]);
    expect(s.cutTo("guest", 3)).toBe(false);
  });

  it("chaque changement est annoncé ; une durée invalide est refusée", () => {
    const s = rig();
    const seen: number[] = [];
    const off = s.onChange((st) => seen.push(st.position));
    s.setLever(0.2, 1);
    off();
    s.setLever(0.3, 1);
    expect(seen).toEqual([0.2]);
    expect(() => (s.durationS = 0)).toThrow(RangeError);
    expect(() => new Switcher({ durationS: Number.NaN })).toThrow(RangeError);
  });

  it("le son suit l'image par défaut pour une source broadcast seulement", () => {
    expect([
      afvDefault("broadcast"),
      afvDefault("voice"),
      afvDefault("music"),
      afvDefault(null),
    ]).toEqual([true, false, false, false]);
  });
});

describe("media/switcher — les calques", () => {
  const trio = () => {
    const s = new Switcher();
    for (const id of ["tv", "cam", "film"]) s.add(id, 0);
    return s;
  };
  const cam = cornerLayer("cam", "br", 0.3);

  it("fixée à la source : un autre PRÊT, une coupe vers une autre ne l'enlèvent pas ; elle est dite à l'antenne, sa part et son son qui suit restent nuls", () => {
    const s = trio();
    expect(s.setLayers([cam])).toBeNull();
    s.setPreview("film");
    s.cut(1);
    expect(s.state).toMatchObject({
      program: "film",
      preview: "tv",
      layers: [cam],
    });
    expect(s.tally("cam")).toBe("program");
    expect(s.share("cam")).toBe(0);
    expect(s.afvGain("cam")).toBe(0);
    s.setLayers([]);
    expect(s.tally("cam")).toBeNull();
  });

  it("elle passe plein écran (coupe, fin d'un AUTO), ou part : l'incrustation tombe", () => {
    const cut = trio();
    cut.setLayers([cam]);
    cut.cut(1);
    expect(cut.state).toMatchObject({ program: "cam", layers: [] });
    const auto = trio();
    auto.setLayers([cam]);
    auto.auto(1);
    auto.tick(1.5);
    expect(auto.state.layers).toEqual([cam]);
    auto.tick(2);
    expect(auto.state).toMatchObject({ program: "cam", layers: [] });
    const gone = trio();
    gone.setLayers([cam]);
    gone.remove("cam", 1);
    expect(gone.state.layers).toEqual([]);
  });

  it("une composition garde la source qui passe à l'antenne ; une source retirée laisse sa case vide", () => {
    const s = trio();
    const grid = gridLayers(["tv", "cam"]);
    expect(s.setLayers(grid)).toBeNull();
    s.cut(1);
    expect(s.state).toMatchObject({ program: "cam", layers: grid });
    s.remove("cam", 2);
    expect(s.state.layers.map((l) => l.id)).toEqual(["back", "cell-0"]);
  });

  it("invisible (`opacity` 0) : pas à l'antenne", () => {
    const s = trio();
    s.setLayers([{ ...cam, opacity: 0 }]);
    expect(s.tally("cam")).toBe("preview");
    s.setLayers([{ ...cam, opacity: 0.1 }]);
    expect(s.tally("cam")).toBe("program");
  });

  it("une liste refusée ne change rien, et dit pourquoi", () => {
    const s = trio();
    s.setLayers([cam]);
    const rect = { x: 0.6, y: 0, w: 0.5, h: 1 };
    const refused: readonly (readonly [LayersRefusal, readonly ILayer[]])[] = [
      ["on-air", [{ ...cam, source: "tv" }]],
      ["source", [{ ...cam, source: "?" }]],
      ["id", [cam, cam]],
      ["id", [{ ...cam, id: "" }]],
      ["rect", [{ ...cam, rect }]],
      ["rect", [cornerLayer("cam", "br", 0)]],
      ["rect", [cornerLayer("cam", "br", 1.1)]],
      ["rect", [cornerLayer("cam", "br", Number.NaN)]],
      ["crop", [{ ...cam, crop: rect }]],
      ["align", [{ ...cam, align: { x: 2, y: 0 } }]],
      ["opacity", [{ ...cam, opacity: Number.NaN }]],
      [
        "count",
        Array.from({ length: LAYERS_MAX + 1 }, (_, i) => ({
          ...cam,
          id: String(i),
        })),
      ],
    ];
    for (const [why, layers] of refused) expect(s.setLayers(layers)).toBe(why);
    expect(s.state.layers).toEqual([cam]);
  });

  it("la grille : côte à côte, 2 × 2, une dernière ligne incomplète centrée, vide", () => {
    const cells = (n: number) =>
      gridLayers(Array.from({ length: n }, (_, i) => String(i)))
        .slice(1)
        .map((l) => [l.rect.x, l.rect.y, l.rect.w, l.rect.h]);
    expect(cells(1)).toEqual([[0, 0, 1, 1]]);
    expect(cells(2)).toEqual([
      [0, 0, 0.5, 1],
      [0.5, 0, 0.5, 1],
    ]);
    expect(cells(3).at(2)).toEqual([0.25, 0.5, 0.5, 0.5]);
    expect(cells(4).at(3)).toEqual([0.5, 0.5, 0.5, 0.5]);
    expect(gridLayers([])).toEqual([]);
    const all = Array.from({ length: LAYERS_MAX - 1 }, (_, i) => String(i));
    for (let n = 1; n <= all.length; n++)
      expect(
        layersRefusal(gridLayers(all.slice(0, n)), () => true, null),
      ).toBeNull();
  });
});

describe("media/switcher — les dispositions toutes faites", () => {
  const cells = (...a: Parameters<typeof layoutCells>) =>
    layoutCells(...a).map((c) =>
      [c.x, c.y, c.w, c.h].map((v) => Math.round(v * 1e4) / 1e4),
    );

  it("côte à côte, 2 × 2, une grande et des petites, une petite dans un coin", () => {
    expect(cells("side", 2)).toEqual([
      [0, 0, 0.5, 1],
      [0.5, 0, 0.5, 1],
    ]);
    expect(cells("grid", 4)).toEqual([
      [0, 0, 0.5, 0.5],
      [0.5, 0, 0.5, 0.5],
      [0, 0.5, 0.5, 0.5],
      [0.5, 0.5, 0.5, 0.5],
    ]);
    expect(cells("main", 4)).toEqual([
      [0, 0, 0.6667, 1],
      [0.6667, 0, 0.3333, 0.3333],
      [0.6667, 0.3333, 0.3333, 0.3333],
      [0.6667, 0.6667, 0.3333, 0.3333],
    ]);
    // La petite dans l'action sûre (UER R 95, 3,5 %), la grande plein cadre.
    expect(cells("corner", 2)).toEqual([
      [0, 0, 1, 1],
      [0.665, 0.665, 0.3, 0.3],
    ]);
    expect(cells("corner", 2, { corner: "tl", size: 0.25 }).at(1)).toEqual([
      0.035, 0.035, 0.25, 0.25,
    ]);
  });

  it("marge et espace : rien ne sort de la zone sûre, l'espace est le même dans les deux sens à l'écran", () => {
    const { action, graphics } = SAFE_AREA;
    expect([action, graphics]).toEqual([0.035, 0.05]);
    for (const kind of ["side", "grid", "main"] as const)
      for (const n of [2, 3, 4])
        for (const c of layoutCells(kind, n, { margin: action, gap: 0.01 })) {
          expect(c.x).toBeGreaterThanOrEqual(action - 1e-9);
          expect(c.y).toBeGreaterThanOrEqual(action - 1e-9);
          expect(c.x + c.w).toBeLessThanOrEqual(1 - action + 1e-9);
          expect(c.y + c.h).toBeLessThanOrEqual(1 - action + 1e-9);
        }
    const [a, b, c] = layoutCells("grid", 4, { gap: 0.02 });
    if (a === undefined || b === undefined || c === undefined)
      throw new Error("quatre cases");
    const across = (b.x - a.x - a.w) * 1920;
    const down = (c.y - a.y - a.h) * 1080;
    expect(across).toBeCloseTo(38.4, 6);
    expect(down).toBeCloseTo(across, 6);
  });

  it("les calques : un fond noir, une source par case, une case vide garde sa place ; la petite d'un coin y reste collée", () => {
    const l = layoutLayers("grid", ["tv", null, "cam", null], { fit: "cover" });
    expect(l.map((x) => [x.id, x.source])).toEqual([
      ["back", null],
      ["cell-0", "tv"],
      ["cell-2", "cam"],
    ]);
    expect(l.at(2)?.rect).toEqual({ x: 0, y: 0.5, w: 0.5, h: 0.5 });
    expect(l.at(1)?.fit).toBe("cover");
    expect(
      layoutLayers("corner", ["tv", "cam"], { corner: "tr" }).at(2)?.align,
    ).toEqual({ x: 1, y: 0 });
  });

  it("chaque disposition est montrable ; un réglage qui ne laisse plus de place est refusé (`rect`), pas corrigé en silence", () => {
    const known = () => true;
    const ids = ["a", "b", "c", "d"];
    for (const kind of ["side", "grid", "main", "corner"] as const)
      for (const n of kind === "corner" ? [2] : [2, 3, 4])
        expect(
          layersRefusal(
            layoutLayers(kind, ids.slice(0, n), { margin: 0.05, gap: 0.01 }),
            known,
            null,
          ),
        ).toBeNull();
    expect(
      layersRefusal(layoutLayers("side", ids, { margin: 0.6 }), known, null),
    ).toBe("rect");
    expect(
      layersRefusal(layoutLayers("corner", ids, { size: 0.5 }), known, null),
    ).toBe("rect");
  });
});

describe("media/switcher — les compositions", () => {
  const duo = (a: string, b: string) => layoutLayers("side", [a, b]);

  it("une source comme une autre : PRÊT, coupe, AUTO, geste armé ; ses sources sont dites prêtes, puis à l'antenne", () => {
    const s = rig();
    expect(s.compose("duo", duo("cam", "guest"), 0)).toBeNull();
    expect(s.sources).toContain("duo");
    expect(s.tally("guest")).toBeNull();
    expect(s.setPreview("duo")).toBe(true);
    expect([s.tally("duo"), s.tally("cam"), s.tally("guest")]).toEqual([
      "preview",
      "preview",
      "preview",
    ]);
    s.cut(1);
    expect([s.tally("cam"), s.tally("guest"), s.tally("tv")]).toEqual([
      "program",
      "program",
      "preview",
    ]);
    expect(s.arm("retour", "auto", 5, { to: "tv" })).toBe(true);
    s.tick(5.5);
    expect(s.transitioning).toBe(true);
    s.tick(6);
    expect(s.program).toBe("tv");
  });

  it("refusée, sans rien changer : le nom d'une source, une composition dans une composition, une source inconnue", () => {
    const s = rig();
    expect(s.compose("tv", duo("cam", "guest"), 0)).toBe("id");
    expect(s.compose("", duo("cam", "guest"), 0)).toBe("id");
    expect(s.compose("duo", duo("cam", "nobody"), 0)).toBe("source");
    expect(s.compose("duo", duo("cam", "guest"), 0)).toBeNull();
    expect(s.compose("trio", duo("duo", "tv"), 0)).toBe("source");
    expect(s.setLayers(duo("duo", "tv"))).toBe("source");
    expect([...s.scenes.keys()]).toEqual(["duo"]);
  });

  it("remplacée sur place, retirée, et sans la source qui part", () => {
    const s = rig();
    s.compose("duo", duo("cam", "guest"), 0);
    s.cutTo("duo", 1);
    const before = s.scenes;
    s.compose("duo", duo("tv", "guest"), 2);
    expect(s.scenes).not.toBe(before);
    expect(s.program).toBe("duo");
    expect(s.tally("tv")).toBe("program");
    s.remove("guest", 3);
    expect(s.scenes.get("duo")?.map((l) => l.source)).toEqual([null, "tv"]);
    expect(s.compose("duo", null, 4)).toBeNull();
    expect(s.program).toBeNull();
    expect(s.scenes.size).toBe(0);
    expect(s.sources).toEqual(["tv", "cam"]);
  });

  it("le son qui suit l'image : celui de sa PREMIÈRE source ; commune à deux compositions, il ne creuse pas pendant le fondu", () => {
    const s = rig();
    s.compose("a", duo("tv", "cam"), 0);
    s.compose("b", duo("tv", "guest"), 0);
    s.compose("c", duo("cam", "guest"), 0);
    s.cutTo("a", 1);
    expect([s.afvGain("tv"), s.afvGain("cam")]).toEqual([1, 0]);
    s.setPreview("b");
    s.setLever(0.5, 2);
    expect(s.afvGain("tv")).toBeCloseTo(1, 12);
    s.setLever(1, 3);
    s.setPreview("c");
    s.setLever(0.5, 4);
    expect(s.afvGain("tv")).toBeCloseTo(Math.SQRT1_2, 6);
    expect(s.afvGain("cam")).toBeCloseTo(Math.SQRT1_2, 6);
  });
});

describe("media/switcher — Director : la régie auto", () => {
  const view = (program: string, since = 0, transitioning = false) => ({
    program,
    programSince: since,
    transitioning,
  });

  it("une voix compte après 1 s de parole ; le plan en cours tient 3 s, puis la prise", () => {
    const d = new Director();
    d.voice("guest", true, 10);
    expect(d.decide(view("cam", 9), 10.5).reason).toBe("hold");
    const held = d.decide(view("cam", 9), 11.2);
    expect(held).toMatchObject({
      reason: "held",
      preview: "guest",
      take: false,
    });
    expect(held.waitS).toBeCloseTo(0.8);
    expect(d.decide(view("cam", 9), 12.1)).toMatchObject({
      reason: "take",
      preview: "guest",
      take: true,
    });
  });

  it("la source à l'antenne reste tant qu'elle parle ; sinon la dernière voix venue", () => {
    const d = new Director();
    d.voice("cam", true, 0);
    d.voice("guest", true, 1);
    expect(d.decide(view("cam"), 5).reason).toBe("hold");
    d.voice("cam", false, 6);
    expect(d.decide(view("cam"), 7).preview).toBe("guest");
  });

  it("deux voix ensemble : le plan large, s'il existe", () => {
    const d = new Director({ wide: "compo" });
    d.voice("cam", true, 0);
    d.voice("guest", true, 0.5);
    expect(d.decide(view("cam"), 5)).toMatchObject({
      reason: "take",
      preview: "compo",
      speakers: ["cam", "guest"],
    });
  });

  it("un geste à la main la suspend 10 s ; une transition en cours la fait attendre", () => {
    const d = new Director();
    d.voice("guest", true, 0);
    d.manual(2);
    const p = d.decide(view("cam"), 5);
    expect(p.reason).toBe("paused");
    expect(p.waitS).toBeCloseTo(7);
    expect(d.decide(view("cam", 0, true), 13).reason).toBe("busy");
    expect(d.decide(view("cam"), 13).reason).toBe("take");
  });

  it("une voix qui se tait ou une source oubliée ne compte plus", () => {
    const d = new Director();
    d.voice("guest", true, 0);
    d.forget("guest");
    expect(d.decide(view("cam"), 5).reason).toBe("hold");
  });
});

describe("media/switcher — Watchdog : le secours", () => {
  it("une source surveillée sans image nouvelle depuis 2 s est figée ; une image la rétablit", () => {
    const w = new Watchdog();
    w.watch("tv", 0);
    w.frame("tv", 1);
    expect(w.fault("tv", 2.9)).toBeNull();
    expect(w.fault("tv", 3)).toBe("stalled");
    w.frame("tv", 3.1);
    expect(w.fault("tv", 3.2)).toBeNull();
  });

  it("noire depuis 5 s : en défaut ; une image qui n'est plus noire efface le compte", () => {
    const w = new Watchdog();
    w.watch("tv", 0);
    for (let t = 0; t <= 5; t += 0.5) w.frame("tv", t, true);
    expect(w.fault("tv", 5)).toBe("black");
    w.frame("tv", 5.5, false);
    w.frame("tv", 6, true);
    expect(w.fault("tv", 6)).toBeNull();
  });

  it("une source non surveillée (un canvas immobile) n'est jamais en défaut", () => {
    const w = new Watchdog({ stallS: 1 });
    w.frame("board", 0);
    expect(w.fault("board", 100)).toBeNull();
    w.watch("board", 0);
    w.unwatch("board");
    expect(w.fault("board", 100)).toBeNull();
  });
});

describe("media/switcher — les gestes datés (ADR D18)", () => {
  const ends = (s: Switcher) => {
    const out: string[] = [];
    s.onArmedEnd((e) =>
      out.push(`${e.armed.name}:${e.outcome}@${e.atS.toFixed(2)}`),
    );
    return out;
  };

  it("un AUTO armé : rien avant son instant (ni l'état « auto », ni le levier bloqué) ; il part sur la première image qui l'atteint, la position comptée depuis SON instant, la prise datée de sa fin", () => {
    const s = rig();
    const takes: ITake[] = [];
    s.onTake((t) => takes.push(t));
    const out = ends(s);
    expect(s.arm("sortie", "auto", 19)).toBe(true);
    s.tick(18.96);
    expect(s.state).toMatchObject({ auto: false, position: 0 });
    expect(s.state.armed).toMatchObject([
      { name: "sortie", gesture: "auto", to: "cam", atS: 19 },
    ]);
    s.tick(19);
    expect(s.state).toMatchObject({
      auto: true,
      position: 0,
      preview: "cam",
      armed: [],
    });
    expect(out).toEqual(["sortie:fired@19.00"]);
    s.tick(19.5);
    expect(s.position).toBeCloseTo(0.5, 12);
    s.tick(20);
    expect([s.program, s.preview]).toEqual(["cam", "tv"]);
    expect(takes).toEqual([{ from: "tv", to: "cam", atS: 20, by: "mix" }]);
  });

  it("à l'instant près (INSTANT_EPS, un demi-échantillon à 5 kHz… bien sous une case) : une case qui tombe un échantillon AVANT l'instant le sert — départ d'un geste, fin d'un AUTO ; une case franchement avant, non", () => {
    expect(INSTANT_EPS).toBe(1e-4);
    const s = rig();
    const takes: ITake[] = [];
    s.onTake((t) => takes.push(t));
    const out = ends(s);
    // Un instant né d'un compte d'échantillons : 1/48000 s après la case.
    const at = 19 + 1 / 48_000;
    s.arm("sortie", "auto", at);
    s.tick(19 - 2 * INSTANT_EPS);
    expect(s.state.auto).toBe(false);
    s.tick(19);
    expect(s.state).toMatchObject({ auto: true, position: 0, armed: [] });
    expect(out).toEqual(["sortie:fired@19.00"]);
    // Sa fin (départ + 1 s) : la case 20 la sert, sans attendre la suivante.
    s.tick(20 - 2 * INSTANT_EPS);
    expect(s.program).toBe("tv");
    s.tick(20);
    expect([s.program, s.preview]).toEqual(["cam", "tv"]);
    // La prise est datée de la FIN de l'AUTO, pas de la case qui l'a vue.
    expect(takes).toEqual([{ from: "tv", to: "cam", atS: at + 1, by: "mix" }]);
  });

  it("parti en retard (une image vue tard) : la position est déjà celle de l'instant, le retard se lit dans la fin", () => {
    const s = rig();
    const out = ends(s);
    s.arm("x", "auto", 19);
    s.tick(19.3);
    expect(s.position).toBeCloseTo(0.3, 12);
    expect(out).toEqual(["x:fired@19.30"]);
  });

  it("la cible est fixée à l'armement : un autre PRÊT ne la change pas ; changer le PRÊT ne désarme rien", () => {
    const s = rig();
    s.arm("x", "cut", 5);
    expect(s.setPreview("guest")).toBe(true);
    expect(s.state.armed).toHaveLength(1);
    s.tick(5);
    expect(s.program).toBe("cam");
  });

  it("calé sur sa fin (la sortie calée) : il part à fin − durée ; une autre durée déplace son départ, jamais sa fin", () => {
    const s = rig();
    const takes: ITake[] = [];
    s.onTake((t) => takes.push(t));
    s.arm("sortie", "auto", 20, { end: true });
    expect(s.armed[0]).toMatchObject({ atS: 19, endS: 20 });
    s.durationS = 2;
    expect(s.armed[0]).toMatchObject({ atS: 18, endS: 20 });
    s.tick(18);
    s.tick(20);
    expect(takes).toEqual([{ from: "tv", to: "cam", atS: 20, by: "mix" }]);
  });

  it("une coupe, un AUTO, le levier à la main avant l'échéance désarment tout (« débordé ») ; le fondu au noir, non", () => {
    for (const hand of [
      (s: Switcher) => s.cut(3),
      (s: Switcher) => s.cutTo("guest", 3),
      (s: Switcher) => s.auto(3),
      (s: Switcher) => s.setLever(0.2, 3),
    ]) {
      const s = rig();
      const out = ends(s);
      s.arm("a", "auto", 10);
      s.arm("b", "cut", 12, { to: "guest" });
      hand(s);
      expect(s.armed).toEqual([]);
      expect(out).toEqual(["a:overridden@3.00", "b:overridden@3.00"]);
    }
    const s = rig();
    s.arm("a", "auto", 10);
    s.fadeToBlack(3);
    expect(s.armed).toHaveLength(1);
  });

  it("refusé : instant non fini, source inconnue ou à l'antenne, pas de PRÊT ; au-delà de ARMED_MAX ; un nom déjà armé est remplacé", () => {
    const s = rig();
    expect(s.arm("x", "cut", Number.NaN)).toBe(false);
    expect(s.arm("x", "cut", 5, { to: "nope" })).toBe(false);
    expect(s.arm("x", "cut", 5, { to: "tv" })).toBe(false);
    for (let i = 0; i < ARMED_MAX; i++)
      expect(s.arm(`g${String(i)}`, "cut", 10 + i)).toBe(true);
    expect(s.arm("encore", "cut", 30)).toBe(false);
    expect(s.arm("g3", "cut", 1)).toBe(true);
    expect(s.armed).toHaveLength(ARMED_MAX);
    expect(s.armed[0]).toMatchObject({ name: "g3", atS: 1 });
    const empty = new Switcher();
    empty.add("tv", 0);
    expect(empty.arm("x", "auto", 5)).toBe(false);
  });

  it("le levier saisi au repos, ou relâché où il était, n'est pas un geste : rien n'est désarmé", () => {
    const s = rig();
    const out = ends(s);
    s.arm("a", "auto", 10);
    s.setLever(0, 2);
    expect(s.armed).toHaveLength(1);
    expect(out).toEqual([]);
    // Il bouge : un geste à la main, tout est désarmé.
    s.setLever(0.1, 3);
    expect(out).toEqual(["a:overridden@3.00"]);
  });

  it("désarmer : un nom, ou tous ; dit « désarmé »", () => {
    const s = rig();
    const out = ends(s);
    s.arm("a", "auto", 10);
    s.arm("b", "cut", 12, { to: "guest" });
    expect(s.disarm("a", 2)).toBe(true);
    expect(s.disarm("a", 2)).toBe(false);
    expect(s.disarm(null, 3)).toBe(true);
    expect(out).toEqual(["a:disarmed@2.00", "b:disarmed@3.00"]);
  });

  it("sans objet à l'échéance : sa source retirée, ou un AUTO déjà en cours", () => {
    const s = rig();
    const out = ends(s);
    s.arm("a", "cut", 10, { to: "guest" });
    s.remove("guest", 4);
    expect(out).toEqual(["a:void@4.00"]);
    s.add("extra", 4);
    s.arm("b", "auto", 10);
    s.arm("c", "auto", 10.5, { to: "extra" });
    s.tick(10);
    s.tick(10.5);
    expect(out).toEqual(["a:void@4.00", "b:fired@10.00", "c:void@10.50"]);
  });

  it("un AUTO parti est une transition dès son instant (position 0) : PRÊT refusé, une coupe à la main le finit", () => {
    const s = rig();
    s.auto(10);
    expect(s.setPreview("guest")).toBe(false);
    expect(s.cutTo("guest", 10)).toBe(true);
    expect([s.program, s.preview]).toEqual(["guest", "cam"]);
  });

  it("une coupe armée pendant un AUTO armé : la transition est finie d'un coup, puis la coupe", () => {
    const s = rig();
    s.arm("a", "auto", 10);
    s.arm("b", "cut", 10.5, { to: "guest" });
    s.tick(10);
    s.tick(10.5);
    expect([s.program, s.preview]).toEqual(["guest", "cam"]);
    expect(s.position).toBe(0);
  });

  it("la file ne change pas d'une image à l'autre : le même tableau (aucune allocation par image)", () => {
    const s = rig();
    s.arm("a", "auto", 10);
    const before = s.state.armed;
    s.tick(5);
    s.tick(6);
    expect(s.state.armed).toBe(before);
  });

  it("rebase : une transition, le noir, les gestes armés continuent sur la nouvelle horloge", () => {
    const s = rig();
    s.arm("a", "auto", 10);
    s.fadeToBlack(1);
    s.rebase(100);
    expect(s.armed[0]?.atS).toBe(110);
    s.tick(101.5);
    expect(s.black).toBeCloseTo(0.5, 12);
  });
});

describe("media/switcher — l'état dit la position et le noir à tout instant (ADR D18, F7)", () => {
  it("AUTO : son départ (position et instant) est dans l'état ; positionAt rend ce que le Switcher calcule à chaque image ; NaN une fois pris", () => {
    const s = rig();
    s.setLever(0.3, 1);
    s.auto(2);
    const st = s.state;
    expect([st.autoFrom, st.autoSince]).toEqual([0.3, 2]);
    for (const t of [2, 2.1, 2.35, 2.69]) {
      s.tick(t);
      expect(positionAt(st, t)).toBeCloseTo(s.position, 12);
    }
    // Au-delà de la fin : borné à 1 (la prise suit).
    expect(positionAt(st, 5)).toBe(1);
    s.tick(2.7);
    expect(s.state.autoSince).toBeNaN();
    expect(positionAt(s.state, 9)).toBe(0);
  });

  it("le levier à la main : pas d'AUTO, la position est celle de l'état à tout instant", () => {
    const s = rig();
    s.setLever(0.4, 1);
    expect(s.state.autoSince).toBeNaN();
    expect(positionAt(s.state, 50)).toBeCloseTo(0.4, 12);
  });

  it("le fondu au noir : son départ (valeur et instant) ; blackAt rend ce que le Switcher calcule, aller comme retour à mi-course", () => {
    const s = rig();
    s.fadeToBlack(1);
    let st = s.state;
    expect([st.blackFrom, st.blackSince, st.toBlack]).toEqual([0, 1, true]);
    for (const t of [1, 1.2, 1.5]) {
      s.tick(t);
      expect(blackAt(st, t)).toBeCloseTo(s.black, 12);
    }
    s.fadeToBlack(1.5);
    st = s.state;
    expect([st.blackFrom, st.blackSince, st.toBlack]).toEqual([
      0.5,
      1.5,
      false,
    ]);
    for (const t of [1.6, 1.9, 3]) {
      s.tick(t);
      expect(blackAt(st, t)).toBeCloseTo(s.black, 12);
    }
    expect(blackAt(st, 10)).toBe(0);
  });

  it("afvGainAt : le gain du son qui suit à l'instant t, AUTO et noir mêlés, fondu comme passage par le noir", () => {
    for (const kind of ["mix", "dip"] as const) {
      const s = rig();
      s.transition = kind;
      s.auto(0);
      s.fadeToBlack(0.4);
      const st = s.state;
      for (const t of [0, 0.25, 0.5, 0.75, 0.99]) {
        s.tick(t);
        for (const id of ["tv", "cam", "guest"]) {
          expect(afvGainAt(st, id, t)).toBeCloseTo(s.afvGain(id), 12);
        }
      }
    }
  });

  it("un AUTO n'annonce que son départ et sa prise ; un fondu au noir, son départ et son arrivée — jamais une image (critère 7)", () => {
    const s = rig();
    const seen: ISwitcherState[] = [];
    s.onChange((st) => seen.push(st));
    s.auto(0);
    expect(s.moving).toBe(true);
    // L'état de départ : la PRÊTE est déjà à l'antenne, même à la position 0.
    const st0 = seen.at(-1);
    expect(st0?.position).toBe(0);
    if (st0 !== undefined) expect(s.tally("cam")).toBe("program");
    for (let k = 1; k < 25; k++) s.tick(k / 25);
    expect(seen).toHaveLength(1);
    expect(s.position).toBeCloseTo(24 / 25, 12);
    s.tick(1);
    expect(seen).toHaveLength(2);
    expect([seen.at(-1)?.program, s.moving]).toEqual(["cam", false]);

    s.fadeToBlack(2);
    expect([seen.length, s.moving]).toEqual([3, true]);
    for (let k = 1; k < 25; k++) s.tick(2 + k / 25);
    expect(seen).toHaveLength(3);
    s.tick(3);
    expect(seen).toHaveLength(4);
    expect([seen.at(-1)?.black, s.moving]).toEqual([1, false]);
    s.tick(3.04);
    expect(seen).toHaveLength(4);
    // Le retour, interrompu à mi-course : départ, puis arrivée à 0 exact.
    s.fadeToBlack(4);
    s.tick(4.5);
    s.fadeToBlack(4.5);
    s.fadeToBlack(4.6);
    for (const t of [4.8, 5, 5.2, 5.6, 6]) s.tick(t);
    const blacks = seen.map((x) => x.black).slice(4);
    expect(blacks).toHaveLength(4);
    expect(blacks[0]).toBe(1);
    expect(blacks[1]).toBeCloseTo(0.5, 12);
    expect(blacks[2]).toBeCloseTo(0.55, 12);
    expect(blacks[3]).toBe(0);
    expect(s.moving).toBe(false);
  });

  it("la PRÊTE retirée entre le départ d'un AUTO et sa première image : l'AUTO s'arrête, l'antenne reste", () => {
    const s = rig();
    s.auto(0);
    s.remove("cam", 0);
    s.tick(2);
    expect([s.program, s.preview, s.moving, s.transitioning]).toEqual([
      "tv",
      null,
      false,
      false,
    ]);
  });

  it("un AUTO armé : un état à son départ, un à la prise ; une autre durée en route reste lisible à tout instant", () => {
    const s = rig();
    s.arm("a", "auto", 1);
    const seen: ISwitcherState[] = [];
    s.onChange((st) => seen.push(st));
    for (let k = 0; k < 25; k++) s.tick(0.5 + k / 25);
    expect(seen).toHaveLength(1);
    const st = seen.at(-1);
    s.tick(1.4);
    if (st !== undefined)
      expect(positionAt(st, 1.4)).toBeCloseTo(s.position, 12);
    s.durationS = 2;
    const st2 = seen.at(-1);
    expect(seen).toHaveLength(2);
    s.tick(1.8);
    if (st2 !== undefined)
      expect(positionAt(st2, 1.8)).toBeCloseTo(s.position, 12);
    s.tick(3);
    expect(seen).toHaveLength(3);
    expect(seen.at(-1)?.program).toBe("cam");
  });

  it("un AUTO armé parti en retard : son départ est SON instant, pas celui de l'image qui l'a vu", () => {
    const s = rig();
    s.arm("a", "auto", 10);
    s.tick(10.3);
    expect([s.state.autoFrom, s.state.autoSince]).toEqual([0, 10]);
    expect(positionAt(s.state, 10.3)).toBeCloseTo(0.3, 12);
  });

  it("rebase décale les départs et l'annonce : l'état reçu reste juste", () => {
    const s = rig();
    s.auto(1);
    s.fadeToBlack(1);
    const seen: ISwitcherState[] = [];
    s.onChange((st) => seen.push(st));
    s.rebase(100);
    const st = seen.at(-1);
    expect([st?.autoSince, st?.blackSince]).toEqual([101, 101]);
    s.tick(101.25);
    if (st !== undefined) {
      expect(positionAt(st, 101.25)).toBeCloseTo(s.position, 12);
      expect(blackAt(st, 101.25)).toBeCloseTo(s.black, 12);
    }
  });
});
