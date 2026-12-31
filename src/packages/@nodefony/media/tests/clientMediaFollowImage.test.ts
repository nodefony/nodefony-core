/**
 * Le son qui suit l'image (`followImage`, `media/web/mixer`) : le mélangeur
 * mène la tranche — sans navigateur, un mélangeur réduit à son état.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { AFV_HORIZON_S, followImage } from "../src/web/mixer/follow";
import { TRANSITIONS, afvGainAt } from "../src/switcher";
import type { ISwitcherState } from "../src/switcher";

const base: ISwitcherState = {
  program: "tv",
  preview: "cam",
  layers: [],
  scenes: new Map(),
  position: 0,
  lever: 0,
  direction: 1,
  transition: "mix",
  shares: TRANSITIONS.get("mix") ?? [],
  durationS: 1,
  auto: false,
  autoFrom: 0,
  autoSince: Number.NaN,
  black: 0,
  toBlack: false,
  blackFrom: 0,
  blackSince: 0,
  programSince: 0,
  armed: [],
};

function fakeMixer() {
  let state = base;
  /** Maintenant sur l'horloge des gestes. */
  let t = 0;
  const listeners = new Set<(s: ISwitcherState) => void>();
  return {
    get state() {
      return state;
    },
    now: () => t,
    set time(v: number) {
      t = v;
    },
    on(_type: "state", l: (s: ISwitcherState) => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    push(patch: Partial<ISwitcherState>) {
      state = { ...state, ...patch };
      for (const l of listeners) l(state);
    },
    get listeners() {
      return listeners.size;
    },
  };
}

function strips() {
  const calls: string[] = [];
  const channel = (id: string) => ({
    afv: (g: number) => calls.push(`${id}=${g.toFixed(3)}`),
  });
  return { calls, channel };
}

describe("followImage — le son qui suit l'image", () => {
  it("à l'antenne 1, hors antenne 0 ; une tranche qui ne suit pas n'est jamais touchée (rien n'est envoyé deux fois)", () => {
    const m = fakeMixer();
    const s = strips();
    followImage(m, s.channel, [
      ["tv", true],
      ["cam", true],
      ["micro", false],
    ]);
    expect(s.calls).toEqual(["tv=1.000", "cam=0.000"]);
    s.calls.length = 0;
    m.push({ lever: 0 });
    expect(s.calls).toEqual([]);
  });

  it("pendant un fondu : puissance constante (−3 dB chacune à mi-course), puis l'échange", () => {
    const m = fakeMixer();
    const s = strips();
    followImage(m, s.channel, [
      ["tv", true],
      ["cam", true],
    ]);
    s.calls.length = 0;
    m.push({ position: 0.5 });
    expect(s.calls).toEqual(["tv=0.707", "cam=0.707"]);
    s.calls.length = 0;
    m.push({ program: "cam", preview: "tv", position: 0 });
    expect(s.calls).toEqual(["tv=0.000", "cam=1.000"]);
  });

  it("le fondu au noir l'emporte : tout ce qui suit se tait", () => {
    const m = fakeMixer();
    const s = strips();
    followImage(m, s.channel, [["tv", true]]);
    s.calls.length = 0;
    // L'état d'arrivée du noir : la seule chose que le suivi lit est son départ.
    m.time = 2;
    m.push({ black: 1, toBlack: true, blackFrom: 0, blackSince: 1 });
    expect(s.calls).toEqual(["tv=0.000"]);
  });

  it("sans horloge du son, un AUTO dit par ses deux états seulement : le gain relu à l'instant tant qu'il dure, puis plus aucun minuteur", () => {
    vi.useFakeTimers();
    try {
      const m = fakeMixer();
      const s = strips();
      const f = followImage(m, s.channel, [
        ["tv", true],
        ["cam", true],
      ]);
      s.calls.length = 0;
      m.time = 10;
      m.push({ auto: true, autoFrom: 0, autoSince: 10 });
      expect(s.calls).toEqual([]);
      m.time = 10.5;
      vi.advanceTimersByTime(40);
      expect(s.calls).toEqual(["tv=0.707", "cam=0.707"]);
      s.calls.length = 0;
      m.time = 10.75;
      vi.advanceTimersByTime(40);
      expect(s.calls).toEqual([
        `tv=${afvGainAt(m.state, "tv", 10.75).toFixed(3)}`,
        `cam=${afvGainAt(m.state, "cam", 10.75).toFixed(3)}`,
      ]);
      // La prise : l'état d'arrivée, puis le minuteur s'arrête.
      m.time = 11;
      m.push({
        program: "cam",
        preview: "tv",
        auto: false,
        autoSince: Number.NaN,
      });
      expect(vi.getTimerCount()).toBe(0);
      expect(s.calls.slice(-2)).toEqual(["tv=0.000", "cam=1.000"]);
      // Un fondu au noir aussi ; arrêter le suivi arrête le minuteur.
      m.push({ toBlack: true, blackFrom: 0, blackSince: 11 });
      expect(vi.getTimerCount()).toBe(1);
      f.stop();
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("ne plus suivre : le son revient aussitôt ; oublier une tranche qui suivait : idem ; arrêter : tout revient, plus rien n'écoute", () => {
    const m = fakeMixer();
    const s = strips();
    const f = followImage(m, s.channel, [
      ["tv", true],
      ["cam", true],
    ]);
    s.calls.length = 0;
    f.set("cam", false);
    expect(s.calls).toEqual(["cam=1.000"]);
    expect(f.follows("cam")).toBe(false);
    f.set("cam", true);
    f.forget("cam");
    expect(s.calls.slice(-1)).toEqual(["cam=1.000"]);
    m.push({ program: "cam", preview: "tv" });
    s.calls.length = 0;
    f.stop();
    expect(s.calls).toEqual(["tv=1.000"]);
    expect(m.listeners).toBe(0);
  });

  it("une tranche créée APRÈS (webcam d'abord sans son) : `set` lui donne son gain", () => {
    const m = fakeMixer();
    const s = strips();
    let exists = false;
    const f = followImage(m, (id) => (exists ? s.channel(id) : null), [
      ["cam", true],
    ]);
    expect(s.calls).toEqual([]);
    exists = true;
    f.set("cam", true);
    expect(s.calls).toEqual(["cam=0.000"]);
  });

  it("une tranche absente (`null`) : rien n'est appelé, sans erreur", () => {
    const m = fakeMixer();
    expect(() => followImage(m, () => null, [["tv", true]])).not.toThrow();
  });
});

describe("followImage — programmé : le son posé d'avance sur le temps de régie (ADR D18, F7)", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  /** Régie = contexte + 100 s ; LEAD = 20 ms (sans baseLatency). */
  function clock() {
    const context = { currentTime: 0, sampleRate: 48_000 };
    return {
      context: context as unknown as BaseAudioContext,
      offsetS: 100,
      set now(t: number) {
        context.currentTime = t;
      },
    };
  }

  function targets() {
    const calls: string[] = [];
    const curves = new Map<string, Float32Array>();
    const channel = (id: string) => ({
      afv: (g: number, at?: number) =>
        calls.push(
          `${id}=${g.toFixed(3)}${at === undefined ? "" : `@${at.toFixed(3)}`}`,
        ),
      afvCurve: (v: Float32Array, at: number, d: number) => {
        calls.push(`${id}~${at.toFixed(3)}+${d.toFixed(3)}`);
        curves.set(id, v.slice());
      },
    });
    return { calls, curves, channel };
  }

  const rigged = () => {
    const m = fakeMixer();
    const t = targets();
    const c = clock();
    const f = followImage(
      m,
      t.channel,
      [
        ["tv", true],
        ["cam", true],
        ["micro", false],
      ],
      c,
    );
    t.calls.length = 0;
    return { m, t, c, f };
  };

  it("un AUTO : UNE courbe par tranche qui suit, à son départ (temps du contexte), le gain de l'image × (1 − noir) ; la tranche qui ne suit pas n'est pas touchée", () => {
    const { m, t } = rigged();
    m.push({ auto: true, autoFrom: 0, autoSince: 100.5 });
    expect(t.calls).toEqual(["tv~0.500+1.000", "cam~0.500+1.000"]);
    const tv = t.curves.get("tv");
    const s = m.state;
    for (const i of [0, 16, 32, 64])
      expect(tv?.[i]).toBeCloseTo(afvGainAt(s, "tv", 100.5 + i / 64), 6);
  });

  it("les états de chaque image d'un AUTO (position, noir) ne coûtent qu'une comparaison : rien n'est reposé", () => {
    const { m, t } = rigged();
    m.push({ auto: true, autoFrom: 0, autoSince: 100.5 });
    t.calls.length = 0;
    for (const p of [0.1, 0.2, 0.3]) m.push({ position: p });
    expect(t.calls).toEqual([]);
  });

  it("en roue libre (offset NaN) : la même courbe, sur le décalage pris à l'instant — gardé jusqu'au recalage", () => {
    const m = fakeMixer();
    const t = targets();
    const context = { currentTime: 2, sampleRate: 48_000 };
    const c = {
      context: context as unknown as BaseAudioContext,
      offsetS: Number.NaN,
    };
    m.time = 50;
    const f = followImage(
      m,
      t.channel,
      [
        ["tv", true],
        ["cam", true],
      ],
      c,
    );
    t.calls.length = 0;
    m.push({ auto: true, autoFrom: 0, autoSince: 50.5 });
    // régie 50 ↔ contexte 2 : départ à 2,5 s du contexte.
    expect(t.calls).toEqual(["tv~2.500+1.000", "cam~2.500+1.000"]);
    t.calls.length = 0;
    // Le contexte glisse : rien n'est reposé tant que la régie ne recale pas.
    context.currentTime = 2.3;
    m.push({ transition: "mix" });
    expect(t.calls).toEqual([]);
    m.time = 50.2;
    f.resync();
    expect(t.calls).toEqual(["tv~2.600+1.000", "cam~2.600+1.000"]);
  });

  it("un AUTO déjà parti : la fenêtre commence maintenant + LEAD, jamais dans le passé", () => {
    const { m, t } = rigged();
    m.push({ auto: true, autoFrom: 0, autoSince: 99.8 });
    expect(t.calls).toEqual(["tv~0.020+0.780", "cam~0.020+0.780"]);
  });

  it("le fondu au noir : la tranche à l'antenne descend en courbe ; celle qui est déjà à 0 ne reçoit rien", () => {
    const { m, t } = rigged();
    m.push({ toBlack: true, blackFrom: 0, blackSince: 100.5 });
    expect(t.calls).toEqual(["tv~0.500+1.000"]);
  });

  it("un AUTO armé au-delà de l'horizon : rien ; un seul minuteur le pose 2 s avant, À SON INSTANT exact", () => {
    vi.useFakeTimers();
    const { m, t, c } = rigged();
    m.push({
      armed: [{ name: "a", gesture: "auto", to: "cam", atS: 105, endS: NaN }],
    });
    expect(t.calls).toEqual([]);
    expect(vi.getTimerCount()).toBe(1);
    c.now = 3.1;
    vi.advanceTimersByTime(3000);
    expect(t.calls).toEqual(["tv~5.000+1.000", "cam~5.000+1.000"]);
  });

  it("une coupe armée dans l'horizon : une marche posée d'avance, à son instant", () => {
    const { m, t } = rigged();
    m.push({
      armed: [{ name: "c", gesture: "cut", to: "cam", atS: 101, endS: NaN }],
    });
    expect(t.calls).toEqual(["tv=0.000@1.000", "cam=1.000@1.000"]);
  });

  it("une coupe armée pendant un mouvement : pas posée (une marche ne tient pas dans une courbe), le suivi se réveille à la fin du mouvement", () => {
    vi.useFakeTimers();
    const { m, t } = rigged();
    m.push({
      toBlack: true,
      blackFrom: 0,
      blackSince: 100.5,
      armed: [{ name: "c", gesture: "cut", to: "cam", atS: 101, endS: NaN }],
    });
    expect(t.calls).toEqual(["tv~0.500+1.000"]);
    expect(vi.getTimerCount()).toBe(1);
  });

  it("sans temps de régie (roue libre : offset NaN) : par messages, comme sans horloge", () => {
    const m = fakeMixer();
    const t = targets();
    const c = { context: clock().context, offsetS: Number.NaN };
    followImage(m, t.channel, [["tv", true]], c);
    t.calls.length = 0;
    m.push({ position: 0.5 });
    expect(t.calls).toEqual(["tv=0.707"]);
  });

  it("une tranche pas encore là : elle reçoit sa courbe dès qu'elle existe (`set`)", () => {
    const m = fakeMixer();
    const t = targets();
    let exists = false;
    const f = followImage(
      m,
      (id) => (exists ? t.channel(id) : null),
      [["cam", true]],
      clock(),
    );
    m.push({ auto: true, autoFrom: 0, autoSince: 100.5 });
    expect(t.calls).toEqual([]);
    exists = true;
    f.set("cam", true);
    expect(t.calls).toEqual(["cam~0.500+1.000"]);
  });

  it("arrêter : les tranches menées retrouvent leur son, le minuteur est rendu", () => {
    vi.useFakeTimers();
    const { m, t, f } = rigged();
    m.push({
      armed: [{ name: "a", gesture: "auto", to: "cam", atS: 110, endS: NaN }],
    });
    f.stop();
    expect(t.calls).toEqual(["cam=1.000"]);
    expect(vi.getTimerCount()).toBe(0);
  });
});
