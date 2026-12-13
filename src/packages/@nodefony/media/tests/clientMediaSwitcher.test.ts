/**
 * Le mélangeur d'images, son état et ses automatismes (`media/switcher`,
 * ADR D16, maquette `regie-tv.html`) : sans DOM ni horloge, le temps est
 * passé à chaque geste.
 */
import { describe, expect, it } from "vitest";
import {
  Director,
  Switcher,
  Watchdog,
  afvDefault,
  type ITake,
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
    expect(takes).toEqual([{ from: "tv", to: "cam", at: 5, by: "cut" }]);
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
    expect([s.program, s.preview]).toEqual(["cam", "tv"]);
    expect(s.state).toMatchObject({ auto: false, lever: 1, direction: -1 });
    expect(takes).toEqual([{ from: "tv", to: "cam", at: 10.7, by: "mix" }]);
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
