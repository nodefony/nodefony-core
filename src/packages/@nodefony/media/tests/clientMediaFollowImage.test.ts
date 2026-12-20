/**
 * Le son qui suit l'image (`followImage`, `media/web/mixer`) : le mélangeur
 * mène la tranche — sans navigateur, un mélangeur réduit à son état.
 */
import { describe, expect, it } from "vitest";
import { followImage } from "../src/web/mixer/follow";
import type { ISwitcherState } from "../src/switcher";

const base: ISwitcherState = {
  program: "tv",
  preview: "cam",
  position: 0,
  lever: 0,
  direction: 1,
  transition: "mix",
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
  const listeners = new Set<(s: ISwitcherState) => void>();
  return {
    get state() {
      return state;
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
  it("à l'antenne 1, hors antenne 0 ; une tranche qui ne suit pas reste à 1 (rien n'est envoyé deux fois)", () => {
    const m = fakeMixer();
    const s = strips();
    followImage(m, s.channel, [
      ["tv", true],
      ["cam", true],
      ["micro", false],
    ]);
    expect(s.calls).toEqual(["tv=1.000", "cam=0.000", "micro=1.000"]);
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
    m.push({ black: 1 });
    expect(s.calls).toEqual(["tv=0.000"]);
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
