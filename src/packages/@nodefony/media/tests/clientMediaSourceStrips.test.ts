/**
 * La tranche et sa source (ADR `0034-media-contrat.md`, D26, étape 3) : changer de
 * source en direct, au rendu réel sous Node (`node-web-audio-api`). Le juge
 * est l'écart entre deux échantillons voisins : un clic est un saut plus grand
 * que la pente du signal.
 */
import { AudioWorkletNode, OfflineAudioContext } from "node-web-audio-api";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createConsole } from "../src/web/console/Console";
import type { IConsole } from "../src/web/console/Console";
import { createAudioGraph } from "../src/web/engine/AudioGraph";
import type { IAudioGraph } from "../src/web/engine/AudioGraph";
import { openStrip, sourceLife } from "../src/web/sources/index";
import type {
  IConsoleSource,
  ISourceStrip,
  ISourceTrack,
  SourceFact,
  SourceTracks,
} from "../src/web/sources/index";
import { consolePlacement } from "../src/web/spatial/index";
import type { ChannelLayout, SourceKind } from "../src/model/types";
import { renderScene } from "./offlineRender";
import type { At } from "./offlineRender";

const SR = 48_000;
const AMP = 0.1;
/** La plus grande pente d'un sinus de 200 Hz à `AMP`, par échantillon. */
const SLOPE = (hz: number, amp = AMP): number => (2 * Math.PI * hz * amp) / SR;
const at = (t: number): number => Math.round(t * SR);
const peak = (a: Float32Array): number =>
  a.reduce((m, v) => Math.max(m, Math.abs(v)), 0);
const maxStep = (a: Float32Array): number => {
  let m = 0;
  for (let i = 1; i < a.length; i++)
    m = Math.max(m, Math.abs((a[i] ?? 0) - (a[i - 1] ?? 0)));
  return m;
};
const COUNT: Partial<Record<ChannelLayout, number>> = {
  mono: 1,
  stereo: 2,
  "5.1": 6,
};

interface IFake extends IConsoleSource {
  readonly tell: (fact: SourceFact) => void;
  tracks: SourceTracks | null;
  /** Combien l'écoutent. */
  readonly ears: () => number;
}
/** Un sinus continu par piste : jamais à zéro au moment d'un geste. */
function tone(
  ctx: BaseAudioContext,
  id: string,
  kind: SourceKind,
  layout: ChannelLayout = "stereo",
  hz = 200,
): IFake {
  const track = (n: string, f: number): ISourceTrack => {
    const buffer = ctx.createBuffer(COUNT[layout] ?? 2, SR, SR);
    for (let c = 0; c < buffer.numberOfChannels; c++)
      buffer.copyToChannel(
        Float32Array.from(
          { length: SR },
          (_, i) => AMP * Math.sin((2 * Math.PI * f * i) / SR + 1),
        ),
        c,
      );
    const node = ctx.createBufferSource();
    node.buffer = buffer;
    node.loop = true;
    node.start();
    return { id: n, label: n, lang: null, layout, node };
  };
  const life = sourceLife(() => undefined);
  let ears = 0;
  const fake: IFake = {
    id,
    type: "fake",
    label: id,
    kind,
    tracks: [track("a", hz), track("b", hz * 2)],
    get sound() {
      return fake.tracks;
    },
    image: null,
    transport: null,
    get state() {
      return life.state;
    },
    onChange: (run) => {
      const off = life.onChange(run);
      ears++;
      return () => {
        ears--;
        off();
      };
    },
    ears: () => ears,
    tell: life.tell,
    close: life.close,
  };
  return fake;
}

interface IScene {
  readonly ctx: OfflineAudioContext;
  readonly graph: IAudioGraph;
  readonly desk: IConsole;
  /** L'horloge du rendu : à donner à `openStrip`. */
  readonly after: (seconds: number) => Promise<void>;
}
/** Une scène dont les attentes de la tranche suivent le temps du RENDU. */
function render(
  seconds: number,
  play: (scene: IScene, plan: At) => void,
): Promise<Float32Array[]> {
  return renderScene((plan) => {
    const ctx = new OfflineAudioContext(2, at(seconds), SR);
    const graph = createAudioGraph(ctx);
    const desk = createConsole(graph, { spatial: consolePlacement });
    // Un battement tous les 10 ms : réveille ceux dont l'heure est passée.
    const waiting = new Set<{ until: number; go: () => void }>();
    const beat = async (): Promise<void> => {
      for (const w of waiting)
        if (ctx.currentTime >= w.until - 1e-6) {
          waiting.delete(w);
          w.go();
        }
      // Laisse la tranche reprendre avant que le rendu reparte.
      await new Promise((r) => {
        setTimeout(r, 0);
      });
    };
    play(
      {
        ctx,
        graph,
        desk,
        after: (s) =>
          new Promise((go) => {
            waiting.add({ until: ctx.currentTime + s, go });
          }),
      },
      (t, act) => {
        plan(t, async () => {
          await act();
          await beat();
        });
      },
    );
    for (let i = 1; i < seconds * 100 - 1; i++) plan(i / 100 + 0.003, beat);
    return ctx;
  });
}

/** Change de source à 0,5 s, et juge la gauche. */
async function swap(
  from: readonly [SourceKind, ChannelLayout],
  to: readonly [SourceKind, ChannelLayout],
): Promise<{ left: Float32Array; kept: boolean }> {
  let kept = false;
  const [left = new Float32Array(1)] = await render(
    1.2,
    ({ ctx, desk, after }, plan) => {
      const a = tone(ctx, "a", ...from);
      const b = tone(ctx, "b", ...to);
      const s = openStrip(desk, "s", { source: a }, { after });
      const was = s.channel;
      plan(0.5, () => {
        void s.setInput({ source: b });
      });
      plan(1.1, () => {
        kept = s.channel === was;
        expect(s.input?.source).toBe(b);
        expect(s.channel.kind).toBe(to[0]);
      });
    },
  );
  return { left, kept };
}

describe("la tranche change de source", () => {
  it.each([
    ["voice", "mono"],
    ["music", "stereo"],
    ["broadcast", "stereo"],
    ["broadcast", "5.1"],
  ] as const)(
    "%s %s vers le même : la tranche reste, sans clic ni trou",
    async (kind, layout) => {
      const { left, kept } = await swap([kind, layout], [kind, layout]);
      expect(kept).toBe(true);
      const steady = peak(left.subarray(at(0.3), at(0.5)));
      expect(steady).toBeGreaterThan(0.05);
      // Deux sinus en phase, à puissance constante : √2 au plus fort.
      expect(maxStep(left)).toBeLessThan(
        SLOPE(200, steady) * Math.SQRT2 * 1.15,
      );
      expect(peak(left.subarray(at(0.51), at(0.54)))).toBeGreaterThan(
        steady * 0.9,
      );
      expect(peak(left.subarray(at(1), at(1.2)))).toBeCloseTo(steady, 3);
    },
  );

  it.each([
    [
      ["voice", "mono"],
      ["broadcast", "stereo"],
    ],
    [
      ["broadcast", "stereo"],
      ["voice", "mono"],
    ],
    [
      ["music", "mono"],
      ["music", "stereo"],
    ],
    [
      ["music", "stereo"],
      ["music", "5.1"],
    ],
    [
      ["broadcast", "5.1"],
      ["broadcast", "stereo"],
    ],
  ] as const)(
    "%j vers %j : la tranche est refaite, un court silence, aucun clic",
    async (from, to) => {
      const { left, kept } = await swap(from, to);
      expect(kept).toBe(false);
      const loud = Math.max(
        peak(left.subarray(at(0.3), at(0.5))),
        peak(left.subarray(at(1), at(1.2))),
      );
      expect(maxStep(left)).toBeLessThan(SLOPE(200, loud) * 1.15);
      expect(peak(left.subarray(at(0.58), at(0.62)))).toBeLessThan(1e-3);
      expect(peak(left.subarray(at(0.8), at(1)))).toBeGreaterThan(0.05);
    },
  );

  it("le juge mord : retirer la tranche de la console, sans la porte, claque", async () => {
    const [left = new Float32Array(1)] = await render(
      0.6,
      ({ ctx, desk }, plan) => {
        const a = tone(ctx, "a", "music");
        desk.addChannel("s", {
          node: a.sound?.[0].node ?? ctx.createGain(),
          kind: "music",
        });
        plan(0.301, () => {
          desk.removeChannel("s");
        });
      },
    );
    expect(maxStep(left)).toBeGreaterThan(SLOPE(200) * 3);
  });

  it("fermer se tait en fondu, débrancher aussi ; la source reste ouverte", async () => {
    let a: IFake | null = null;
    const [left = new Float32Array(1)] = await render(
      1.2,
      ({ ctx, desk, after }, plan) => {
        const src = tone(ctx, "a", "broadcast");
        a = src;
        const s = openStrip(desk, "s", { source: src }, { after });
        plan(0.301, () => {
          void s.setInput(null);
        });
        plan(0.601, () => {
          expect(s.input).toBeNull();
          void s.setInput({ source: src });
        });
        plan(0.901, () => {
          void s.close();
        });
        plan(1.1, () => {
          expect(desk.channel("s")).toBeNull();
        });
      },
    );
    expect(maxStep(left)).toBeLessThan(SLOPE(200) * 1.15);
    expect(peak(left.subarray(at(0.4), at(0.6)))).toBe(0);
    expect(peak(left.subarray(at(0.7), at(0.9)))).toBeCloseTo(AMP, 3);
    expect(peak(left.subarray(at(1), at(1.2)))).toBe(0);
    expect((a as IFake | null)?.state.phase).toBe("ready");
  });

  it.each([
    ["même forme", "voice"],
    ["autre type", "music"],
  ] as const)(
    "un micro entre fader fermé (%s) : rien ne passe",
    async (_, first) => {
      let db = 0;
      const [left = new Float32Array(1)] = await render(
        1.2,
        ({ ctx, desk, after }, plan) => {
          const s = openStrip(
            desk,
            "s",
            { source: tone(ctx, "a", first, "mono") },
            { after },
          );
          const mic = tone(ctx, "mic", "voice", "mono", 1000);
          plan(0.5, () => {
            void s.setInput({ source: mic }, { closed: true });
          });
          plan(1.1, () => {
            expect(s.input?.source).toBe(mic);
            db = s.channel.state.faderDb;
          });
        },
      );
      expect(db).toBe(-Infinity);
      expect(maxStep(left)).toBeLessThan(SLOPE(200) * 1.15);
      expect(peak(left.subarray(at(0.62), at(1.2)))).toBeLessThan(1e-3);
    },
  );
});

/** Sans rendu : les attentes de la tranche sont tenues tout de suite. */
const bench = () => {
  const ctx = new OfflineAudioContext(8, 128, SR);
  const graph = createAudioGraph(ctx);
  const desk = createConsole(graph, { spatial: consolePlacement });
  return { ctx, graph, desk };
};

describe("ce que la tranche garde", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });
  it("les réglages reviennent après un programme protégé, ceux changés entre-temps aussi", async () => {
    const { ctx, desk } = bench();
    desk.addGroup("g1");
    desk.addAux("aux1");
    const voice = tone(ctx, "v", "voice", "mono");
    const s = openStrip(desk, "s", { source: voice });
    const eq = { on: true, lowDb: 3, midDb: -2, midHz: 1200, highDb: 1 };
    s.channel.gain(4);
    s.channel.lowCut(true);
    s.channel.eq(eq);
    s.channel.dialogue(true);
    s.channel.fader(-6);
    s.channel.place({ azimuth: 40 });
    s.channel.send("aux1", { db: -12, pre: true });
    s.channel.assign("master", false);
    s.channel.assign("g1", true);
    const before = structuredClone(s.channel.state);
    await s.setInput({ source: tone(ctx, "tv", "broadcast") });
    expect(s.channel.locked).toBe(true);
    expect(s.channel.state).toMatchObject({
      faderDb: -6,
      assigned: ["g1"],
      sends: before.sends,
      position: null,
    });
    s.channel.fader(-9);
    // Une disposition de plus en route : la mémoire tient.
    await s.setInput({ source: tone(ctx, "tv6", "broadcast", "5.1") });
    await s.setInput({ source: voice });
    expect(s.channel.state).toEqual({ ...before, faderDb: -9 });
  });

  it("une diffusion garde ses réglages", async () => {
    const { ctx, desk } = bench();
    const music = tone(ctx, "m", "music");
    const s = openStrip(desk, "s", { source: music });
    s.channel.diffuse("matrix", { levelDb: -9 });
    await s.setInput({ source: tone(ctx, "tv", "broadcast") });
    await s.setInput({ source: music });
    expect(s.channel.state).toMatchObject({
      diffusion: "matrix",
      matrix: { levelDb: -9 },
    });
  });

  it("une musique baissée par cette voix l'est encore à son retour", async () => {
    vi.stubGlobal("AudioWorkletNode", AudioWorkletNode);
    const { ctx, desk } = bench();
    const voice = tone(ctx, "v", "voice", "mono");
    const s = openStrip(desk, "s", { source: voice });
    openStrip(desk, "v2", { source: tone(ctx, "v2", "voice", "mono") });
    const music = openStrip(desk, "m", { source: tone(ctx, "m", "music") });
    const by = (): readonly string[] | undefined =>
      music.channel.state.ducking?.by;
    await music.channel.duck({ by: ["s", "v2"], depthDb: 12 });
    await s.setInput({ source: tone(ctx, "tv", "broadcast") });
    expect(by()).toEqual(["v2"]);
    await s.setInput({ source: voice });
    expect(by()).toEqual(["s", "v2"]);
    // Changée entre-temps : c'est la nouvelle consigne qui reste.
    await s.setInput({ source: tone(ctx, "tv2", "broadcast") });
    await music.channel.duck(null);
    await s.setInput({ source: voice });
    expect(by()).toBeUndefined();
    // La musique change de source à son tour : elle garde sa consigne.
    await music.channel.duck({ by: ["s"], depthDb: 6 });
    await music.setInput({ source: tone(ctx, "tv3", "broadcast") });
    await music.setInput({ source: tone(ctx, "m2", "music") });
    expect(by()).toEqual(["s"]);
  });

  it("ducking : musique et voix devenues des programmes, revenues dans l'autre ordre", async () => {
    vi.stubGlobal("AudioWorkletNode", AudioWorkletNode);
    const { ctx, desk } = bench();
    const voice = tone(ctx, "v", "voice", "mono");
    const music = tone(ctx, "m", "music");
    const tv = tone(ctx, "tv", "broadcast");
    const s = openStrip(desk, "s", { source: voice });
    const m = openStrip(desk, "m", { source: music });
    await m.channel.duck({ by: ["s"], depthDb: 9 });
    await s.setInput({ source: tv });
    await m.setInput({ source: tone(ctx, "tv2", "broadcast") });
    // La musique ne peut plus être baissée : la voix revient sans faute.
    expect(await s.setInput({ source: voice })).toBe("applied");
    expect([s.input?.source, s.channel.kind]).toEqual([voice, "voice"]);
    await s.setInput({ source: tv });
    await m.setInput({ source: music });
    expect(m.channel.state.ducking).toBeNull();
    await s.setInput({ source: voice });
    expect(m.channel.state.ducking).toMatchObject({ by: ["s"], depthDb: 9 });
  });

  it("ducking : une autre musique sous le même nom n'hérite pas de la consigne", async () => {
    vi.stubGlobal("AudioWorkletNode", AudioWorkletNode);
    const { ctx, desk } = bench();
    const voice = tone(ctx, "v", "voice", "mono");
    const s = openStrip(desk, "s", { source: voice });
    const m = desk.addChannel("m", { node: ctx.createGain(), kind: "music" });
    await m.duck({ by: ["s"], depthDb: 12 });
    await s.setInput({ source: tone(ctx, "tv", "broadcast") });
    desk.removeChannel("m");
    const other = desk.addChannel("m", {
      node: ctx.createGain(),
      kind: "music",
    });
    await s.setInput({ source: voice });
    expect(other.state.ducking).toBeNull();
  });

  it("la place garde hauteur et distance en passant par le 5.1, qui ne fait que tourner", async () => {
    const { ctx, desk } = bench();
    const music = tone(ctx, "m", "music");
    const s = openStrip(desk, "s", { source: music });
    s.channel.place({ azimuth: 40, elevation: 20, distance: 3 });
    await s.setInput({ source: tone(ctx, "six", "music", "5.1") });
    s.channel.place({ azimuth: -30 });
    await s.setInput({ source: music });
    expect(s.channel.state.position).toMatchObject({
      azimuth: -30,
      elevation: 20,
      distance: 3,
    });
  });

  it("un micro entre fermé partout : fader, envois pré-fader, solo — dès l'ouverture aussi", async () => {
    const { ctx, desk } = bench();
    desk.addAux("retour");
    desk.addAux("effet");
    const s = openStrip(desk, "s", { source: tone(ctx, "m", "music") });
    s.channel.send("retour", { db: 0, pre: true });
    s.channel.send("effet", { db: -5 });
    s.channel.solo(true);
    await s.setInput(
      { source: tone(ctx, "mic", "voice", "mono") },
      { closed: true },
    );
    expect(s.channel.state).toMatchObject({
      faderDb: -Infinity,
      solo: false,
      sends: {
        retour: { db: 0, pre: true, muted: true },
        effet: { db: -5, muted: false },
      },
    });
    expect(desk.soloing).toBe(false);
    const t = openStrip(
      desk,
      "t",
      { source: tone(ctx, "mic2", "voice", "mono") },
      { closed: true },
    );
    expect(t.channel.state.faderDb).toBe(-Infinity);
  });

  it("vide, elle se règle avant sa source", async () => {
    const { ctx, desk } = bench();
    const s = openStrip(desk, "s", {
      expects: { kind: "voice", layout: "mono" },
      label: "Micro 1",
    });
    expect([s.label, s.input, s.track]).toEqual(["Micro 1", null, null]);
    s.channel.fader(-3);
    const was = s.channel;
    await s.setInput({ source: tone(ctx, "v", "voice", "mono") });
    expect(s.channel).toBe(was);
    expect(s.label).toBe("v");
    expect(s.channel.state.faderDb).toBe(-3);
  });
});

describe("ce qui arrive à la source", () => {
  const settled = () =>
    new Promise((r) => {
      setTimeout(r, 5);
    });
  it("piste choisie, piste disparue, source fermée : la tranche le dit", async () => {
    const { ctx, desk } = bench();
    const src = tone(ctx, "a", "music");
    const s = openStrip(desk, "s", { source: src, track: "b" });
    const facts: string[] = [];
    s.onChange((f) => facts.push(f));
    expect(s.track?.id).toBe("b");
    const [first] = src.tracks ?? [];
    if (first === undefined) throw new Error("sans piste");
    src.tracks = [first];
    src.tell("sound");
    await settled();
    expect([s.track, s.input?.source]).toEqual([null, src]);
    await src.close();
    await settled();
    expect(s.input).toBeNull();
    expect(facts).toEqual(["input", "input"]);
    await expect(s.setInput({ source: src })).rejects.toMatchObject({
      reason: "missing",
    });
  });

  it("la dernière demande gagne ; après la fermeture, plus rien", async () => {
    const { ctx, desk } = bench();
    const [a, b, c] = ["a", "b", "c"].map((id) => tone(ctx, id, "music"));
    if (a === undefined || b === undefined || c === undefined)
      throw new Error("sans source");
    const s = openStrip(desk, "s", { source: a });
    const asked = [
      s.setInput({ source: b }),
      s.setInput({ source: a }),
      s.setInput({ source: c }),
    ];
    expect((await Promise.all(asked)).at(-1)).toBe("applied");
    expect(s.input?.source).toBe(c);
    expect(s.close()).toBe(s.close());
    expect(await s.setInput({ source: a })).toBe("superseded");
  });

  describe("pendant un changement", () => {
    /** Des attentes réelles, sur un contexte dont l'heure n'avance pas : comme suspendu. */
    const slow = {
      after: (s: number) =>
        new Promise<void>((r) => {
          setTimeout(r, s * 200);
        }),
    };
    const long = () =>
      new Promise((r) => {
        setTimeout(r, 120);
      });
    it.each([
      ["même forme", "music", false],
      ["même forme, fermée", "music", true],
      ["autre type", "broadcast", false],
    ] as const)(
      "l'ancienne se ferme ou change de piste : la nouvelle reste (%s)",
      async (_, kind, closed) => {
        const { ctx, desk } = bench();
        const a = tone(ctx, "a", "music");
        const b = tone(ctx, "b", kind);
        const s = openStrip(desk, "s", { source: a }, slow);
        await long();
        const done = s.setInput({ source: b }, { closed });
        await settled();
        a.tracks = tone(ctx, "a2", "music").tracks;
        a.tell("sound");
        await a.close();
        expect(await done).toBe("applied");
        await long();
        expect([s.input?.source, s.channel.kind]).toEqual([b, kind]);
        expect(a.ears()).toBe(0);
      },
    );

    it("la nouvelle se ferme en route : la tranche finit vide, et la lâche", async () => {
      const { ctx, desk } = bench();
      const b = tone(ctx, "b", "broadcast");
      const a = tone(ctx, "a", "music");
      const s = openStrip(desk, "s", { source: a }, slow);
      await long();
      const done = s.setInput({ source: b });
      await settled();
      await b.close();
      await done;
      await long();
      expect([s.input, a.ears(), b.ears()]).toEqual([null, 0, 0]);
    });

    it("la nouvelle se ferme avant son tour : refusée, l'ancienne reste", async () => {
      const { ctx, desk } = bench();
      const [a, b] = [tone(ctx, "a", "music"), tone(ctx, "b", "broadcast")];
      const s = openStrip(desk, "s", { source: a }, slow);
      const done = s.setInput({ source: b });
      await b.close();
      await expect(done).rejects.toMatchObject({ reason: "missing" });
      expect(s.input?.source).toBe(a);
    });

    it("la nouvelle passe en 5.1 en route : la tranche prend la bonne forme", async () => {
      const { ctx, desk } = bench();
      const b = tone(ctx, "b", "broadcast");
      const s = openStrip(desk, "s", { source: tone(ctx, "a", "music") }, slow);
      await long();
      const done = s.setInput({ source: b });
      await settled();
      b.tracks = tone(ctx, "b6", "broadcast", "5.1").tracks;
      b.tell("sound");
      await done;
      await long();
      expect(s.track?.layout).toBe("5.1");
      expect(s.channel.source.layout.input).toBe("5.1");
    });

    it.each([
      ["un nœud qui ne se branche pas", "stereo"],
      ["six canaux sur une voix", "5.1"],
    ] as const)(
      "la source donne ce qu'on ne peut pas prendre (%s) : la tranche se vide, sans tourner",
      async (_, layout) => {
        const { ctx, desk } = bench();
        const a = tone(ctx, "a", "voice");
        const s = openStrip(desk, "s", { source: a }, slow);
        await long();
        let tries = 0;
        const [bad] = tone(ctx, "x", "voice", layout).tracks ?? [];
        if (bad === undefined) throw new Error("sans piste");
        if (layout === "stereo")
          vi.spyOn(bad.node, "connect").mockImplementation(() => {
            tries++;
            // Le garde du test : une boucle synchrone figerait le banc.
            if (tries > 50) a.tracks = null;
            throw new Error("autre contexte");
          });
        a.tracks = [bad];
        a.tell("sound");
        await long();
        await long();
        expect(tries).toBeLessThan(2);
        expect([s.input, a.ears()]).toEqual([null, 0]);
        // Et elle sert encore.
        const b = tone(ctx, "b", "music");
        expect(await s.setInput({ source: b })).toBe("applied");
        expect(s.input?.source).toBe(b);
      },
    );

    it("fermée en route : tout est rendu", async () => {
      const { ctx, desk, graph } = bench();
      const empty = graph.dump();
      const [a, b] = [tone(ctx, "a", "music"), tone(ctx, "b", "broadcast")];
      const s = openStrip(desk, "s", { source: a }, slow);
      void s.setInput({ source: b });
      await settled();
      await s.close();
      expect(graph.dump()).toEqual(empty);
      expect([a.ears(), b.ears()]).toEqual([0, 0]);
    });
  });

  it("refusée (une voix à six canaux) : l'ancienne reste, réglages compris", async () => {
    const { ctx, desk } = bench();
    const a = tone(ctx, "a", "music");
    const s = openStrip(desk, "s", { source: a });
    s.channel.fader(-7);
    await expect(
      s.setInput({ source: tone(ctx, "x", "voice", "5.1") }),
    ).rejects.toMatchObject({ name: "MediaPolicyError" });
    expect(s.input?.source).toBe(a);
    expect(s.channel.state.faderDb).toBe(-7);
  });

  it("200 changements : ni câble, ni source, ni écouteur de trop", async () => {
    const { ctx, desk, graph } = bench();
    const held = new Set<object>();
    const sources = {
      hold: () => {
        const token = {};
        held.add(token);
        return () => {
          held.delete(token);
        };
      },
    };
    const pool = [
      tone(ctx, "v", "voice", "mono"),
      tone(ctx, "m", "music"),
      tone(ctx, "tv", "broadcast"),
      tone(ctx, "tv2", "broadcast"),
      tone(ctx, "six", "music", "5.1"),
    ];
    const empty = graph.dump();
    const [v] = pool;
    if (v === undefined) throw new Error("sans source");
    const s: ISourceStrip = openStrip(desk, "s", { source: v }, { sources });
    const start = graph.dump();
    for (let i = 1; i <= 200; i++) {
      const source = pool[i % pool.length];
      if (source !== undefined) await s.setInput({ source });
      expect(held.size).toBe(1);
    }
    expect(s.input?.source).toBe(v);
    expect(graph.dump().edges.length).toBe(start.edges.length);
    await s.close();
    expect(held.size).toBe(0);
    expect(pool.map((p) => p.ears())).toEqual([0, 0, 0, 0, 0]);
    expect(graph.dump()).toEqual(empty);
    expect(desk.channels).toEqual([]);
  });
});
