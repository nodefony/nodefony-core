/*
 * Le moteur média en RENDU RÉEL, sous Node : chaque mesure construit un vrai
 * graphe Web Audio dans un `OfflineAudioContext` (paquet `node-web-audio-api`,
 * IRCAM — l'implémentation Rust de la spécification), le rend, et juge les
 * ÉCHANTILLONS obtenus. Ce sont les mesures du banc Chrome hors temps réel,
 * avec les mêmes critères et les mêmes tolérances.
 *
 * Restent au banc Chrome (Playwright), parce qu'elles exigent un navigateur —
 * 8 mesures :
 *  - `LevelTap` contre `ffmpeg -af astats` sur le même fichier (2) : il faut
 *    `decodeAudioData` d'un WAV et un `ffmpeg` sur la machine ;
 *  - la session (6) : politique d'autoplay (`unlock()` sans geste →
 *    `suspended`), clic → `running`, `suspend()`, `close()`, ordre des
 *    événements, latences, graphe temps réel. Rien de cela n'existe hors
 *    d'une page.
 * Et tout ce qui touche un `<video>` : `MediaElementAudioSourceNode` n'existe
 * pas dans ce paquet.
 *
 * Typage : `node-web-audio-api` déclare ses classes comme celles du DOM
 * (`OfflineAudioContext = globalThis.OfflineAudioContext`). Le contexte passe
 * donc tel quel là où le moteur attend un `BaseAudioContext` — aucun
 * adaptateur. Rien n'est posé sur `globalThis`, sauf `AudioWorkletNode` le
 * temps du test LUFS (le moteur l'instancie par son nom global), retiré après.
 */
import { AudioWorkletNode, OfflineAudioContext } from "node-web-audio-api";
import { afterEach, describe, expect, it, vi } from "vitest";
import { MediaPolicyError, dbToGain } from "../src/index";
import type {
  IDuckingSpec,
  ILoudness,
  SourceKind,
} from "../src/index";
import {
  EQ_HIGH_HZ,
  EQ_LOW_HZ,
  createChannelStrip,
} from "../src/web/console/ChannelStrip";
import type { IEqSettings } from "../src/web/console/ChannelStrip";
import { createConsole } from "../src/web/console/Console";
import type {
  IConsole,
  IConsoleChannel,
  IConsoleOutput,
} from "../src/web/console/Console";
import type { SoloMode } from "../src/web/console/SoloLogic";
import { createAudioGraph } from "../src/web/engine/AudioGraph";
import type {
  IAudioGraph,
  IBus,
  ISource,
} from "../src/web/engine/AudioGraph";
import { createMonitor } from "../src/web/engine/Monitor";
import { silentStereo } from "../src/web/engine/taps/LevelTap";
import { createProgramSelector } from "../src/web/engine/ProgramSelector";
import { createLoudnessTap } from "../src/web/engine/taps/LoudnessTap";
import { createRecorderTap } from "../src/web/engine/taps/RecorderTap";
import type { IRecordingDevice } from "../src/web/engine/taps/RecorderTap";
import { createVoiceActivityTap } from "../src/web/engine/taps/VoiceActivityTap";
import { MediaGraphError } from "../src/web/engine/AudioGraph";
import { calibrationNoise } from "../src/generate";
import { renderChannels, renderScene } from "./offlineRender";
import type { At } from "./offlineRender";
import { VOICE_SECONDS, voiceTrack } from "./referenceVoice";
import {
  BANK_INPUTS,
  createPeakBank,
} from "../src/web/engine/taps/PeakBank";
import { createPeakLevelFeed } from "../src/web/ui/LevelFeed";
import {
  maxDifference,
  noise,
  sine,
} from "../src/web/testing/signals";

/**
 * Aucun test d'ici ne mesure SON temps : sous la suite entière en parallèle,
 * un rendu de 100 ms en prend parfois plusieurs secondes (cf {@link HEAVY}).
 * Les 5 s par défaut de Vitest passent à 30 s, pour ce fichier seulement.
 */
vi.setConfig({ testTimeout: 30_000 });

const SR = 48000;
const A20 = dbToGain(-20);

// ── Outils de mesure (purs) ──

const db = (x: number): number => (x > 0 ? 20 * Math.log10(x) : -Infinity);

function peakOf(a: Float32Array, from = 0): number {
  let p = 0;
  for (let i = Math.round(from); i < a.length; i++)
    p = Math.max(p, Math.abs(a[i] ?? 0));
  return p;
}

function rmsOf(a: Float32Array, from = 0): number {
  const start = Math.round(from);
  let s = 0;
  for (let i = start; i < a.length; i++) s += (a[i] ?? 0) ** 2;
  return Math.sqrt(s / (a.length - start));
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

/** Amplitude (dBFS) de la raie `hz` entre `t0` et `t1`, par corrélation. */
function ampIn(x: Float32Array, hz: number, t0: number, t1: number): number {
  const from = Math.round(t0 * SR);
  const to = Math.round(t1 * SR);
  let c = 0;
  let s = 0;
  for (let i = from; i < to; i++) {
    const w = (2 * Math.PI * hz * i) / SR;
    c += (x[i] ?? 0) * Math.cos(w);
    s += (x[i] ?? 0) * Math.sin(w);
  }
  return db((2 * Math.hypot(c, s)) / (to - from));
}

// ── Outils de rendu ──

/** Un tampon stéréo lu dès t = 0. */
function player(
  ctx: BaseAudioContext,
  left: Float32Array,
  right: Float32Array = left,
): AudioBufferSourceNode {
  const buffer = ctx.createBuffer(2, left.length, SR);
  buffer.getChannelData(0).set(left);
  buffer.getChannelData(1).set(right);
  const node = ctx.createBufferSource();
  node.buffer = buffer;
  node.start();
  return node;
}

/**
 * Rend `seconds` sur `channels` canaux ; `build` construit le graphe et peut
 * programmer des gestes (`at`) pendant le rendu.
 *
 * Les échantillons rendus sont COPIÉS hors du tampon du paquet, et un rendu
 * dont un geste a manqué (`suspend()` refusé) n'est jamais jugé : la scène est
 * refaite à neuf. Les deux défauts de l'instrument (node-web-audio-api 2.2.0),
 * leur cause et leurs mesures sont écrits en tête de `offlineRender.ts`.
 */
function render(
  seconds: number,
  build: (ctx: OfflineAudioContext, at: At) => void,
  channels = 2,
): Promise<Float32Array[]> {
  return renderScene((at) => {
    const ctx = new OfflineAudioContext(channels, Math.round(SR * seconds), SR);
    build(ctx, at);
    return ctx;
  });
}

/** Dérive la sortie d'un nœud stéréo vers les canaux 2 et 3 d'un rendu à 4 canaux. */
function capture(ctx: BaseAudioContext, node: AudioNode): void {
  const split = ctx.createChannelSplitter(2);
  const merge = ctx.createChannelMerger(4);
  node.connect(split);
  split.connect(merge, 0, 2);
  split.connect(merge, 1, 3);
  merge.connect(ctx.destination);
}

const FACTORIES = [
  "createGain",
  "createStereoPanner",
  "createBiquadFilter",
  "createChannelSplitter",
  "createChannelMerger",
  "createDynamicsCompressor",
  "createDelay",
  "createWaveShaper",
  "createAnalyser",
] as const;

/** Compte les nœuds de traitement créés dans ce contexte à partir de maintenant. */
function counted(ctx: BaseAudioContext): string[] {
  const names: string[] = [];
  for (const name of FACTORIES) {
    const original: unknown = Reflect.get(ctx, name);
    if (typeof original !== "function") continue;
    Reflect.set(ctx, name, (...args: unknown[]): unknown => {
      names.push(name);
      return Reflect.apply(original, ctx, args);
    });
  }
  return names;
}

const isParam = (value: unknown): value is AudioParam =>
  typeof value === "object" &&
  value !== null &&
  "cancelScheduledValues" in value;

/**
 * Pose le gain d'un nœud D'UN COUP, sans rampe — ce que le moteur ne fait
 * jamais : c'est le témoin qui doit claquer. (Le nœud est un `GainNode` vu
 * comme `AudioNode` : son paramètre est lu par son nom.)
 */
function slam(node: AudioNode, value: number): void {
  const gain: unknown = Reflect.get(node, "gain");
  if (!isParam(gain)) throw new Error("ce nœud n'a pas de gain");
  gain.cancelScheduledValues(0);
  gain.value = value;
}

const nameOf = (e: unknown): string =>
  e instanceof Error ? e.name : "pas une erreur";

/** Ce que rend un geste : « accepté », ou le nom de l'erreur levée. */
function outcome(act: () => void): string {
  try {
    act();
  } catch (e) {
    return nameOf(e);
  }
  return "accepté";
}

describe("rendu réel — deux sources sur un bus donnent leur somme", () => {
  const a = sine(1000, -20, 1, SR);
  const b = sine(3000, -26, 1, SR);
  const from = SR * 0.4;
  const gapToSum = (x: Float32Array): number => {
    let d = 0;
    for (let i = from; i < x.length; i++)
      d = Math.max(d, Math.abs((x[i] ?? 0) - ((a[i] ?? 0) + (b[i] ?? 0))));
    return d;
  };

  it("bus = a + b, échantillon par échantillon (après 0,4 s)", async () => {
    const [left, right] = await render(1, (ctx) => {
      const g = createAudioGraph(ctx);
      const sa = g.attachSource("a", { node: player(ctx, a), kind: "music" });
      const sb = g.attachSource("b", { node: player(ctx, b), kind: "voice" });
      const bus = g.createBus("room");
      g.connect(sa, bus);
      g.connect(sb, bus);
      g.connect(bus, g.speakers);
    });
    expect(gapToSum(left ?? new Float32Array(SR))).toBeLessThan(1e-6);
    expect(gapToSum(right ?? new Float32Array(SR))).toBeLessThan(1e-6);
  });

  it("témoin : une source seule n'est pas a + b", async () => {
    const [left] = await render(1, (ctx) => {
      const g = createAudioGraph(ctx);
      const sa = g.attachSource("a", { node: player(ctx, a), kind: "music" });
      const bus = g.createBus("room");
      g.connect(sa, bus);
      g.connect(bus, g.speakers);
    });
    expect(gapToSum(left ?? new Float32Array(SR))).toBeGreaterThan(0.04);
  });
});

describe("rendu réel — aucun gain ne produit de discontinuité", () => {
  const s = sine(1000, -20, 1, SR);
  interface IScene {
    g: IAudioGraph;
    desk: IConsole;
    ch: IConsoleChannel;
    extra: ISource;
  }
  /**
   * Un geste à 0,25 s sur un sinus établi. Rend la dérivée seconde maximale,
   * rapportée à celle du sinus le plus fort des deux états (un gain qui MONTE
   * n'est pas un clic), et les crêtes finales G et D en dBFS.
   */
  const gesture = async (
    act: (scene: IScene) => void,
  ): Promise<{ ratio: number; left: number; right: number }> => {
    const [l, r] = await render(0.6, (ctx, at) => {
      const g = createAudioGraph(ctx);
      const desk = createConsole(g);
      const ch = desk.addChannel("a", { node: player(ctx, s), kind: "music" });
      desk.addGroup("g1");
      const extra = g.attachSource("x", {
        node: player(ctx, s),
        kind: "voice",
      });
      at(0.25, () => act({ g, desk, ch, extra }));
    });
    const left = l ?? new Float32Array(1);
    const right = r ?? new Float32Array(1);
    const end = SR * 0.55;
    const amp = Math.max(A20, peakOf(left, end), peakOf(right, end));
    return {
      ratio:
        Math.max(curve(left, SR * 0.15), curve(right, SR * 0.15)) /
        sineCurve(amp, 1000),
      left: db(peakOf(left, end)),
      right: db(peakOf(right, end)),
    };
  };

  /** Geste, et la crête finale attendue à gauche (dBFS ; `null` : non jugée). */
  const cases: readonly [string, (scene: IScene) => void, number | null][] = [
    ["rien (référence)", () => undefined, -20],
    ["fader de tranche −12 dB", ({ ch }) => ch.fader(-12), -32],
    ["fader de tranche +10 dB", ({ ch }) => ch.fader(10), -10],
    ["fader de tranche fermé (−∞)", ({ ch }) => ch.fader(-Infinity), -Infinity],
    ["gain d'entrée −12 dB", ({ ch }) => ch.gain(-12), -32],
    ["mute", ({ ch }) => ch.mute(true), -Infinity],
    // Le son suit l'image (AFV, D16) : porté par le gain du mute.
    ["son qui suit l'image : AFV 0", ({ ch }) => ch.afv(0), -Infinity],
    ["son qui suit l'image : AFV 0,5 (−6 dB)", ({ ch }) => ch.afv(0.5), -26.02],
    [
      "AFV 1 sous un mute : la tranche reste coupée",
      ({ ch }) => {
        ch.mute(true);
        ch.afv(1);
      },
      -Infinity,
    ],
    [
      "AFV 0,5, mute puis réouverture : l'AFV est tenu",
      ({ ch }) => {
        ch.afv(0.5);
        ch.mute(true);
        ch.mute(false);
      },
      -26.02,
    ],
    [
      "solo de la tranche elle-même (régie : master → bus de solo, même signal)",
      ({ ch }) => ch.solo(true),
      -20,
    ],
    // Balance à +0,7 : le côté quitté est reversé dans l'autre (cf l'aide).
    [
      "balance (première insertion du panner) à +0,7",
      ({ ch }) => ch.pan(0.7),
      null,
    ],
    ["mono (tranche)", ({ ch }) => ch.mono(true), -20],
    ["coupe-bas", ({ ch }) => ch.lowCut(true), -20],
    [
      "désaffectation du master",
      ({ ch }) => ch.assign("master", false),
      -Infinity,
    ],
    [
      "réaffectation master → sous-groupe",
      ({ ch }) => {
        ch.assign("master", false);
        ch.assign("g1", true);
      },
      -20,
    ],
    ["fader du master −12 dB", ({ desk }) => desk.master.fader(-12), -32],
    ["mute du master", ({ desk }) => desk.master.mute(true), -Infinity],
    // Insertion des trois filtres À CHAUD, puis cloche à +12 dB sur la raie.
    ["égaliseur : médium +12 dB à 1 kHz", ({ ch }) => ch.eq({ midDb: 12 }), -8],
    [
      "mute d'un envoi ouvert (le mix ne bouge pas)",
      ({ desk, ch }) => {
        desk.addAux("x1");
        ch.send("x1", { db: 0 });
        ch.send("x1", { muted: true });
      },
      -20,
    ],
    [
      "envoi pré-fader ouvert vers un auxiliaire (le mix ne bouge pas)",
      ({ desk, ch }) => {
        desk.addAux("x1");
        ch.send("x1", { db: 0, pre: true });
      },
      -20,
    ],
    // La crête finale n'est pas jugée : elle dépend de la phase d'une source
    // qui démarre à la connexion (cf le rapport, « source non reliée »).
    [
      "connexion à chaud d'une 2ᵉ source",
      ({ g, extra, desk }) => {
        g.connect(extra, desk.master);
      },
      null,
    ],
    [
      "niveau d'une connexion −6 dB",
      ({ g, ch, desk }) => {
        g.connect(
          { id: "a:tranche", output: ch.meterOut, kind: "music" },
          desk.master,
          { gainDb: -6 },
        );
      },
      -26,
    ],
  ];

  it.each(cases)("sans clic : %s", async (_name, act, final) => {
    const { ratio, left } = await gesture(act);
    expect(ratio).toBeLessThanOrEqual(2);
    if (final === -Infinity) expect(left).toBeLessThan(-100);
    else if (final !== null) expect(left).toBeCloseTo(final, 1);
  });

  /*
   * Égaliseur : un gain de FILTRE posé d'un coup ne claque pas comme un gain
   * d'amplitude — l'état du filtre lisse la transition. Mesuré : une
   * correction qui MONTE ne distingue pas la rampe du saut (le signal grandit
   * de toute façon) ; une correction qui DESCEND, si : médium −15 dB sur la
   * raie, saut × 2,18, rampe × 1,00. La garde est donc écrite sur une coupe,
   * au seuil de l'ADR (× 1,44).
   */
  it("sans clic : égaliseur, médium −15 dB à chaud sur la raie (seuil × 1,44)", async () => {
    const { ratio, left } = await gesture(({ ch }) => ch.eq({ midDb: -15 }));
    expect(ratio).toBeLessThanOrEqual(1.44);
    expect(left).toBeCloseTo(-35, 1);
  });

  it("balance à +0,7 : la droite gagne, la gauche perd (loi du StereoPannerNode)", async () => {
    const { left, right } = await gesture(({ ch }) => ch.pan(0.7));
    // Chrome : G −26,86, D −14,47 dBFS.
    expect(left).toBeCloseTo(-26.86, 1);
    expect(right).toBeCloseTo(-14.47, 1);
  });

  it("TÉMOIN : un gain posé d'un coup claque", async () => {
    const { ratio } = await gesture(({ desk }) =>
      slam(desk.master.output, 0.25),
    );
    expect(ratio).toBeGreaterThan(15);
  });
});

describe("rendu réel — mono : G = D sommés gardent leur niveau", () => {
  const s = sine(1000, -20, 1, SR);
  const s2 = sine(1500, -20, 1, SR);
  const half = SR * 0.5;
  const mono = (
    left: Float32Array,
    right: Float32Array,
    how: "moteur" | "tranche",
  ): Promise<Float32Array[]> =>
    render(1, (ctx) => {
      const g = createAudioGraph(ctx);
      if (how === "tranche") {
        createConsole(g)
          .addChannel("a", { node: player(ctx, left, right), kind: "music" })
          .mono(true);
        return;
      }
      const src = g.attachSource("a", {
        node: player(ctx, left, right),
        kind: "music",
      });
      src.layout.output = "mono";
      const bus = g.createBus("room");
      g.connect(src, bus, { fixed: true });
      g.connect(bus, g.speakers, { fixed: true });
    });

  /** Une source DÉCLARÉE mono, rendue par la console (tranche au neutre). */
  const declared = (
    left: Float32Array,
    right: Float32Array,
  ): Promise<Float32Array[]> =>
    render(1, (ctx) => {
      createConsole(createAudioGraph(ctx)).addChannel("a", {
        node: player(ctx, left, right),
        kind: "voice",
        layout: "mono",
      });
    });

  it("déclarée mono : un flux à deux canaux est sommé ½(G + D) dès l'entrée", async () => {
    // G seul : −20 à gauche, rien à droite → −26 des deux côtés.
    const [l, r] = await declared(s, new Float32Array(s.length));
    const lv = l ?? new Float32Array(1);
    const rv = r ?? new Float32Array(1);
    expect(db(peakOf(lv, half))).toBeCloseTo(-26, 1);
    expect(maxDifference(lv.subarray(half), rv.subarray(half))).toBe(0);
  });

  it("déclarée mono : la retirer, puis tout démonter, ne lève pas", () => {
    // Le défaut : `raw.disconnect(sortie)` alors que la source n'est branchée
    // qu'à la somme mono → InvalidAccessError, et le démontage s'arrêtait là.
    const ctx = new OfflineAudioContext(2, SR, SR);
    const d = createConsole(createAudioGraph(ctx));
    d.addChannel("a", {
      node: player(ctx, s, s),
      kind: "voice",
      layout: "mono",
    });
    d.addChannel("b", {
      node: player(ctx, s, s),
      kind: "voice",
      layout: "mono",
    });
    expect(() => d.removeChannel("a")).not.toThrow();
    expect(() => d.dispose()).not.toThrow();
  });

  it("déclarée mono : G = D identiques (micro dupliqué) gardent −20 dBFS", async () => {
    const [l] = await declared(s, s);
    expect(db(peakOf(l ?? new Float32Array(1), half))).toBeCloseTo(-20, 1);
  });

  it.each(["moteur", "tranche"] as const)(
    "mono (%s) : G = D identiques gardent −20 dBFS",
    async (how) => {
      const [l, r] = await mono(s, s, how);
      expect(db(peakOf(l ?? s, half))).toBeCloseTo(-20, 2);
      expect(db(peakOf(r ?? s, half))).toBeCloseTo(-20, 2);
    },
  );

  it.each(["moteur", "tranche"] as const)(
    "mono (%s) : G ≠ D décorrélés = ½(G+D), −3 dB",
    async (how) => {
      const [l, r] = await mono(s, s2, how);
      const left = l ?? s;
      const right = r ?? s;
      expect(db(rmsOf(left, half)) - db(rmsOf(s, half))).toBeCloseTo(-3.01, 1);
      let gap = 0;
      for (let i = half; i < left.length; i++)
        gap = Math.max(
          gap,
          Math.abs((left[i] ?? 0) - (right[i] ?? 0)),
          Math.abs((left[i] ?? 0) - 0.5 * ((s[i] ?? 0) + (s2[i] ?? 0))),
        );
      expect(gap).toBeLessThan(1e-6);
    },
  );

  it("témoin : en stéréo, une droite vide reste vide", async () => {
    const [, right] = await render(1, (ctx) => {
      const g = createAudioGraph(ctx);
      const src = g.attachSource("a", {
        node: player(ctx, s, new Float32Array(s.length)),
        kind: "music",
      });
      const bus = g.createBus("room");
      g.connect(src, bus, { fixed: true });
      g.connect(bus, g.speakers, { fixed: true });
    });
    expect(peakOf(right ?? s)).toBe(0);
  });

  it('constat : `layout.output = "mono"` (moteur) sur G seul bascule d\'un coup', async () => {
    const [left] = await render(0.6, (ctx, at) => {
      const g = createAudioGraph(ctx);
      const src = g.attachSource("a", {
        node: player(ctx, s, new Float32Array(s.length)),
        kind: "music",
      });
      g.connect(src, g.speakers, { fixed: true });
      at(0.25, () => {
        src.layout.output = "mono";
      });
    });
    expect(curve(left ?? s, SR * 0.15) / sineCurve(A20, 1000)).toBeGreaterThan(
      5,
    );
  });

  it("sans clic : le mono de la TRANCHE sur G seul fond (−6 dB à gauche)", async () => {
    const [l] = await render(0.6, (ctx, at) => {
      const ch = createConsole(createAudioGraph(ctx)).addChannel("a", {
        node: player(ctx, s, new Float32Array(s.length)),
        kind: "music",
      });
      at(0.25, () => ch.mono(true));
    });
    const left = l ?? s;
    expect(curve(left, SR * 0.15) / sineCurve(A20, 1000)).toBeLessThanOrEqual(
      2,
    );
    expect(db(peakOf(left, SR * 0.55))).toBeCloseTo(-26.02, 1);
  });
});

describe("rendu réel — broadcast : programme protégé", () => {
  const l0 = sine(1000, -20, 1, SR);
  const r0 = noise(0.3, 1, SR, 5);

  /** Couche 1 : `attachSource` + `connect` d'une source de ce `kind`, vers un bus. */
  const layer1 = async (kind: SourceKind) => {
    let created = -1;
    const refused: string[] = [];
    const [l, r] = await render(1, (ctx) => {
      const g = createAudioGraph(ctx);
      const bus = g.createBus("room");
      g.connect(bus, g.speakers, { fixed: true });
      const node = player(ctx, l0, r0);
      const names = counted(ctx);
      const src = g.attachSource("apport", { node, kind });
      const cable = g.connect(src, bus);
      created = names.length;
      refused.push(outcome(() => cable.gain(-3)));
      if (kind !== "broadcast") cable.gain(0);
      else
        refused.push(
          outcome(() => {
            src.layout.output = "mono";
          }),
        );
    });
    return {
      created,
      refused,
      gap: Math.max(maxDifference(l ?? l0, l0), maxDifference(r ?? r0, r0)),
    };
  };

  it("moteur : aucun nœud créé, sortie = entrée bit pour bit dès le 1ᵉʳ échantillon", async () => {
    const { created, gap } = await layer1("broadcast");
    expect(created).toBe(0);
    expect(gap).toBe(0);
  });

  it("moteur : gain du câble et conversion de canaux refusés", async () => {
    const { refused } = await layer1("broadcast");
    expect(refused).toEqual(["MediaPolicyError", "MediaPolicyError"]);
  });

  it("témoin : une source music crée bien des nœuds, et sa rampe d'entrée se voit", async () => {
    const { created, gap, refused } = await layer1("music");
    expect(created).toBeGreaterThanOrEqual(2);
    expect(gap).toBeGreaterThan(0);
    expect(refused).toEqual(["accepté"]);
  });

  it("console : son fader, son mute et un câble — rien d'autre ; tout traitement refusé", async () => {
    let created: string[] = [];
    const errors: string[] = [];
    await render(0.1, (ctx) => {
      const desk = createConsole(createAudioGraph(ctx));
      const node = player(ctx, l0, l0);
      const names = counted(ctx);
      const ch = desk.addChannel("concert", { node, kind: "broadcast" });
      created = [...names];
      for (const act of [
        () => ch.gain(3),
        () => ch.mono(true),
        () => ch.pan(0.5),
        () => ch.lowCut(true),
      ])
        errors.push(outcome(act));
      expect(() => ch.gain(3)).toThrow(MediaPolicyError);
    });
    expect(created).toEqual(["createGain", "createGain", "createGain"]);
    expect(errors).toEqual(Array.from({ length: 4 }, () => "MediaPolicyError"));
  });

  it("console : à 0 dB, la sortie de la tranche = l'entrée bit pour bit ; les haut-parleurs aussi, câbles ouverts", async () => {
    const x = await render(
      1,
      (ctx) => {
        const ch = createConsole(createAudioGraph(ctx)).addChannel("concert", {
          node: player(ctx, l0, r0),
          kind: "broadcast",
        });
        capture(ctx, ch.meterOut);
      },
      4,
    );
    const [spkL, spkR, outL, outR] = x;
    expect(
      Math.max(maxDifference(outL ?? l0, l0), maxDifference(outR ?? r0, r0)),
    ).toBe(0);
    let gap = 0;
    for (let i = SR * 0.5; i < SR; i++)
      gap = Math.max(
        gap,
        Math.abs((spkL?.[i] ?? 0) - (l0[i] ?? 0)),
        Math.abs((spkR?.[i] ?? 0) - (r0[i] ?? 0)),
      );
    expect(gap).toBeLessThan(1e-7);
  });

  it.each([
    ["fader −12 dB", (ch: IConsoleChannel) => ch.fader(-12), -32],
    ["mute", (ch: IConsoleChannel) => ch.mute(true), -Infinity],
    [
      "son qui suit l'image : AFV 0",
      (ch: IConsoleChannel) => ch.afv(0),
      -Infinity,
    ],
    [
      "AFV 0,5, fader −6 dB, mute puis réouverture",
      (ch: IConsoleChannel) => {
        ch.fader(-6);
        ch.afv(0.5);
        ch.mute(true);
        ch.mute(false);
      },
      -32.02,
    ],
    [
      "mute puis réouverture",
      (ch: IConsoleChannel) => {
        ch.fader(-6);
        ch.mute(true);
        ch.mute(false);
      },
      -26,
    ],
  ] as const)("console : %s en rampe, sans clic", async (_name, act, want) => {
    const [l] = await render(0.6, (ctx, at) => {
      const ch = createConsole(createAudioGraph(ctx)).addChannel("concert", {
        node: player(ctx, l0),
        kind: "broadcast",
      });
      at(0.25, () => act(ch));
    });
    const left = l ?? l0;
    expect(curve(left, SR * 0.15) / sineCurve(A20, 1000)).toBeLessThanOrEqual(
      1.05,
    );
    const end = db(peakOf(left, SR * 0.55));
    if (want === -Infinity) expect(end).toBeLessThan(-100);
    else expect(end).toBeCloseTo(want, 1);
  });

  it("console : le solo d'une autre tranche → la régie n'entend que la voix", async () => {
    const [left] = await render(1, (ctx) => {
      const desk = createConsole(createAudioGraph(ctx));
      desk.addChannel("concert", { node: player(ctx, l0), kind: "broadcast" });
      desk
        .addChannel("voix", {
          node: player(ctx, sine(3000, -20, 1, SR)),
          kind: "voice",
        })
        .solo(true);
    });
    expect(ampIn(left ?? l0, 1000, 0.5, 1)).toBeLessThan(-90);
    expect(ampIn(left ?? l0, 3000, 0.5, 1)).toBeCloseTo(-20, 2);
  });
});

/** Trois sinus sur une console : a (1 kHz, music), b (3 kHz, voice), c (5 kHz, broadcast). */
const HZ = { a: 1000, b: 3000, c: 5000 } as const;
const TONES = {
  a: sine(HZ.a, -20, 1.2, SR),
  b: sine(HZ.b, -20, 1.2, SR),
  c: sine(HZ.c, -20, 1.2, SR),
};
interface IDeskScene {
  desk: IConsole;
  a: IConsoleChannel;
  b: IConsoleChannel;
  c: IConsoleChannel;
  g1: IBus;
}
/**
 * Rend 1,1 s sur 4 canaux : 0-1 = les haut-parleurs (ce que la régie
 * entend), 2-3 = la sortie du master (le mix), par dérivation.
 *
 * @param group - `b` part dans le sous-groupe `g1` au lieu du master
 */
function deskScene(
  group: boolean,
  setup: (scene: IDeskScene) => void,
  script?: (scene: IDeskScene, at: At) => void,
): Promise<Float32Array[]> {
  return render(
    1.1,
    (ctx, at) => {
      const desk = createConsole(createAudioGraph(ctx));
      const a = desk.addChannel("a", {
        node: player(ctx, TONES.a),
        kind: "music",
      });
      const b = desk.addChannel("b", {
        node: player(ctx, TONES.b),
        kind: "voice",
      });
      const c = desk.addChannel("c", {
        node: player(ctx, TONES.c),
        kind: "broadcast",
      });
      const g1 = desk.addGroup("g1");
      if (group) {
        b.assign("master", false);
        b.assign("g1", true);
      }
      capture(ctx, desk.master.output);
      const scene = { desk, a, b, c, g1 };
      setup(scene);
      script?.(scene, at);
    },
    4,
  );
}
const ch0 = (x: Float32Array[], i: number): Float32Array =>
  x[i] ?? new Float32Array(1);
/** Niveaux (dBFS) des trois raies dans le canal `i`, sur une fenêtre. */
const tones = (
  x: Float32Array[],
  i: number,
  window: readonly [number, number],
) => ({
  a: ampIn(ch0(x, i), HZ.a, ...window),
  b: ampIn(ch0(x, i), HZ.b, ...window),
  c: ampIn(ch0(x, i), HZ.c, ...window),
});
/** Plus grand écart du MIX (canaux 2-3) entre deux rendus. */
const mixGap = (x: Float32Array[], ref: Float32Array[]): number =>
  Math.max(
    maxDifference(ch0(x, 2), ch0(ref, 2)),
    maxDifference(ch0(x, 3), ch0(ref, 3)),
  );
/**
 * Rendus à AudioWorklet : chaque bloc de 128 échantillons fait un aller-retour
 * entre le fil de rendu (Rust) et le fil JavaScript du processeur, et ce
 * passage de main s'effondre dès que les cœurs manquent. Mesuré le 2026-12-06
 * sur le rendu de 7 s du ducking (12 cœurs) : 2,6 à 3,0 s seul ; 9,8 à 10,8 s
 * quand trois exemplaires tournent ensemble ; 18,7 s à côté de 12 boucles
 * vides. Les échantillons, eux, sont les mêmes à chaque fois (Σ x² =
 * 631,717512). Seul le temps est donc relevé — aucune mesure n'est relâchée.
 * À 30 s, deux rendus de 7 s en parallèle dépassaient encore (« Test timed out
 * in 30000ms »), et le rendu abandonné, que rien n'arrête, faisait dépasser
 * les tests suivants.
 */
const HEAVY = { timeout: 120_000 } as const;
/** Absent : sous −85 dBFS. */
const GONE = -85;
/**
 * Le mix « inchangé » : à un arrondi flottant près. L'ordre dans lequel le
 * moteur additionne les entrées d'un nœud peut changer quand la topologie
 * change ; un écart d'un ulp (1,5·10⁻⁸, −156 dB) n'est pas un changement du
 * mix. Même tolérance que dans Chrome.
 */
const SAME_MIX = 1e-7;

describe("rendu réel — solo : écoute sur un bus à part, le mix intact", () => {
  const BEFORE = [0.15, 0.28] as const;
  const DURING = [0.5, 0.68] as const;
  const AFTER = [0.95, 1.08] as const;
  /** Dérivée seconde des haut-parleurs, rapportée à celle du même mix sans solo. */
  const click = (x: Float32Array[], ref: Float32Array[]): number =>
    curve(ch0(x, 0), SR * 0.15) / curve(ch0(ref, 0), SR * 0.15);
  const muted = ({ a }: IDeskScene) => {
    a.mute(true);
    a.fader(-Infinity);
  };
  const soloA = ({ a }: IDeskScene, at: At) => {
    at(0.3, () => a.solo(true));
    at(0.7, () => a.solo(false));
  };

  it("PFL : tranche MUTE + fader −∞ soloée → entendue aux haut-parleurs, seule", async () => {
    const x = await deskScene(true, muted, soloA);
    const during = tones(x, 0, DURING);
    expect(during.a).toBeCloseTo(-20, 1);
    expect(during.b).toBeLessThan(GONE);
    expect(during.c).toBeLessThan(GONE);
  });

  it("PFL : avant et après, les haut-parleurs rendent le master (sans la tranche coupée)", async () => {
    const x = await deskScene(true, muted, soloA);
    for (const window of [BEFORE, AFTER]) {
      const t = tones(x, 0, window);
      expect(t.a).toBeLessThan(GONE);
      expect(t.b).toBeCloseTo(-20, 1);
      expect(t.c).toBeCloseTo(-20, 1);
    }
  });

  it("PFL : le master est inchangé avant, pendant et après (à un arrondi flottant près)", async () => {
    const ref = await deskScene(true, muted);
    const x = await deskScene(true, muted, soloA);
    expect(mixGap(x, ref)).toBeLessThan(SAME_MIX);
    expect(tones(x, 2, DURING).b).toBeCloseTo(-20, 1);
  });

  it("bascule master ⇄ solo sans discontinuité", async () => {
    const ref = await deskScene(true, muted);
    const x = await deskScene(true, muted, soloA);
    expect(click(x, ref)).toBeLessThanOrEqual(1.1);
  });

  it("solo À PART : les haut-parleurs rendent le master, inchangé, pendant le solo", async () => {
    const separate = (scene: IDeskScene) => {
      muted(scene);
      scene.desk.setSoloRoute("separate");
    };
    const ref = await deskScene(true, separate);
    const x = await deskScene(true, separate, soloA);
    expect(maxDifference(ch0(x, 0), ch0(ref, 0))).toBeLessThan(SAME_MIX);
    expect(tones(x, 0, DURING).a).toBeLessThan(GONE);
    expect(tones(x, 0, DURING).b).toBeCloseTo(-20, 1);
  });

  it("solo : passer de la régie à « à part » pendant le solo, sans discontinuité", async () => {
    const ref = await deskScene(true, muted);
    const x = await deskScene(true, muted, (scene, at) => {
      soloA(scene, at);
      at(0.5, () => scene.desk.setSoloRoute("separate"));
    });
    expect(click(x, ref)).toBeLessThanOrEqual(1.1);
    expect(tones(x, 0, [0.6, 0.68]).b).toBeCloseTo(-20, 1);
  });

  it("TÉMOIN : une coupure franche des haut-parleurs claque", async () => {
    const ref = await deskScene(true, muted);
    const x = await deskScene(true, muted, ({ desk }, at) => {
      at(0.3, () => slam(desk.master.postFader, 0));
    });
    expect(click(x, ref)).toBeGreaterThan(1.5);
  });

  it("TÉMOIN : un mute DANS le mix change bien la sortie du master", async () => {
    const ref = await deskScene(true, muted);
    const x = await deskScene(true, muted, ({ b }, at) => {
      at(0.3, () => b.mute(true));
    });
    expect(mixGap(x, ref)).toBeGreaterThan(0.05);
  });

  it("PFL : tranche affectée à un bus COUPÉ → entendue", async () => {
    const setup = ({ g1 }: IDeskScene) => g1.mute(true);
    const ref = await deskScene(true, setup);
    const x = await deskScene(true, setup, ({ b }, at) => {
      at(0.3, () => b.solo(true));
      at(0.7, () => b.solo(false));
    });
    expect(tones(x, 0, DURING).b).toBeCloseTo(-20, 1);
    expect(tones(x, 0, DURING).a).toBeLessThan(GONE);
    expect(tones(x, 0, BEFORE).b).toBeLessThan(GONE);
    expect(mixGap(x, ref)).toBeLessThan(SAME_MIX);
  });

  it("PFL : tranche affectée à AUCUN bus → entendue", async () => {
    const x = await deskScene(
      true,
      ({ b }) => b.assign("g1", false),
      ({ b }, at) => {
        at(0.3, () => b.solo(true));
      },
    );
    expect(tones(x, 0, DURING).b).toBeCloseTo(-20, 1);
  });

  it("AFL : sous-groupe (coupé, fader −6 dB) → ses tranches à −26 dBFS, rien d'autre ; master inchangé", async () => {
    const setup = ({ g1 }: IDeskScene) => {
      g1.fader(-6);
      g1.mute(true);
    };
    const ref = await deskScene(true, setup);
    const x = await deskScene(true, setup, ({ desk }, at) => {
      at(0.3, () => desk.soloGroup("g1", true));
      at(0.7, () => desk.soloGroup("g1", false));
    });
    const during = tones(x, 0, DURING);
    expect(during.b).toBeCloseTo(-26, 1);
    expect(during.a).toBeLessThan(GONE);
    expect(during.c).toBeLessThan(GONE);
    expect(mixGap(x, ref)).toBeLessThan(SAME_MIX);
  });

  it("plusieurs solos se cumulent sur le bus (tranche PFL + sous-groupe AFL)", async () => {
    const x = await deskScene(
      true,
      ({ g1 }) => {
        g1.fader(-6);
        g1.mute(true);
      },
      ({ desk, a }, at) => {
        at(0.3, () => {
          desk.soloGroup("g1", true);
          a.solo(true);
        });
      },
    );
    const during = tones(x, 0, DURING);
    expect(during.a).toBeCloseTo(-20, 1);
    expect(during.b).toBeCloseTo(-26, 1);
    expect(during.c).toBeLessThan(GONE);
  });

  it("source broadcast soloée → entendue seule, à 0 dB", async () => {
    const x = await deskScene(
      true,
      () => undefined,
      ({ c }, at) => {
        at(0.3, () => c.solo(true));
        at(0.7, () => c.solo(false));
      },
    );
    const during = tones(x, 0, DURING);
    expect(during.c).toBeCloseTo(-20, 1);
    expect(during.a).toBeLessThan(GONE);
    expect(during.b).toBeLessThan(GONE);
  });

  it("solo d'une AUTRE → la source broadcast quitte les haut-parleurs mais reste dans le master", async () => {
    const ref = await deskScene(true, () => undefined);
    const x = await deskScene(
      true,
      () => undefined,
      ({ a }, at) => {
        at(0.3, () => a.solo(true));
        at(0.7, () => a.solo(false));
      },
    );
    expect(tones(x, 0, DURING).c).toBeLessThan(GONE);
    expect(tones(x, 2, DURING).c).toBeCloseTo(-20, 1);
    expect(tones(x, 0, AFTER).c).toBeCloseTo(-20, 1);
    expect(mixGap(x, ref)).toBeLessThan(SAME_MIX);
  });

  it("bascule sans discontinuité (broadcast soloé puis relâché)", async () => {
    const ref = await deskScene(true, () => undefined);
    const x = await deskScene(
      true,
      () => undefined,
      ({ c }, at) => {
        at(0.3, () => c.solo(true));
        at(0.7, () => c.solo(false));
      },
    );
    expect(click(x, ref)).toBeLessThanOrEqual(1.1);
  });
});

describe("rendu réel — mode de solo des tranches : PFL | AFL", () => {
  const W1 = [0.42, 0.56] as const;
  const W2 = [0.85, 1.05] as const;
  /** Tranche a : fader −6 dB et MUTE. */
  const setup = ({ a }: IDeskScene) => {
    a.fader(-6);
    a.mute(true);
  };
  /** Solo dès 0,3 s dans le mode `first`, bascule à 0,65 s. */
  const switching =
    (first: SoloMode, then: SoloMode) =>
    ({ a, desk }: IDeskScene, at: At) => {
      desk.setSoloMode(first);
      at(0.3, () => a.solo(true));
      at(0.65, () => desk.setSoloMode(then));
    };
  /** Dérivée seconde après 0,5 s, rapportée au sinus soloé à −20 dBFS. */
  const click = (x: Float32Array[]): number =>
    curve(ch0(x, 0), SR * 0.5) / sineCurve(A20, HZ.a);

  it("PFL : tranche (fader −6 dB, MUTE) soloée → −20,0 aux haut-parleurs", async () => {
    const x = await deskScene(false, setup, switching("pfl", "afl"));
    expect(tones(x, 0, W1).a).toBeCloseTo(-20, 1);
    expect(tones(x, 0, W1).b).toBeLessThan(GONE);
  });

  it("AFL : la même tranche → −26,0 (après le fader, avant le mute)", async () => {
    const x = await deskScene(false, setup, switching("pfl", "afl"));
    const t = tones(x, 0, W2);
    expect(t.a).toBeCloseTo(-26, 1);
    expect(t.b).toBeLessThan(GONE);
    expect(t.c).toBeLessThan(GONE);
  });

  it("PFL ⇄ AFL : master inchangé (à un arrondi flottant près)", async () => {
    const ref = await deskScene(false, setup);
    const x = await deskScene(false, setup, switching("pfl", "afl"));
    expect(mixGap(x, ref)).toBeLessThan(SAME_MIX);
  });

  it("PFL → AFL pendant un solo : sans discontinuité", async () => {
    const x = await deskScene(false, setup, switching("pfl", "afl"));
    expect(click(x)).toBeLessThanOrEqual(1.05);
  });

  it("AFL → PFL pendant un solo : sans discontinuité, −26,0 puis −20,0", async () => {
    const x = await deskScene(false, setup, switching("afl", "pfl"));
    expect(click(x)).toBeLessThanOrEqual(1.05);
    expect(tones(x, 0, W1).a).toBeCloseTo(-26, 1);
    expect(tones(x, 0, W2).a).toBeCloseTo(-20, 1);
  });

  it("TÉMOIN : un saut de niveau franc sur le bus de solo claque", async () => {
    const x = await deskScene(false, setup, ({ a, desk }, at) => {
      at(0.3, () => a.solo(true));
      at(0.65, () => slam(desk.soloBus.postFader, 0.5));
    });
    expect(click(x)).toBeGreaterThan(5);
  });

  it("AFL : fader −∞ → solo muet", async () => {
    const x = await deskScene(
      false,
      ({ a, desk }) => {
        a.fader(-Infinity);
        desk.setSoloMode("afl");
      },
      ({ a }, at) => {
        at(0.3, () => a.solo(true));
      },
    );
    expect(tones(x, 0, W2).a).toBeLessThan(GONE);
    expect(tones(x, 0, W2).b).toBeLessThan(GONE);
  });

  it.each(["pfl", "afl"] as const)(
    "%s : la balance (tout à gauche) est conservée dans l'écoute",
    async (mode) => {
      const x = await deskScene(
        false,
        ({ a, desk }) => {
          a.pan(-1);
          desk.setSoloMode(mode);
        },
        ({ a }, at) => {
          at(0.3, () => a.solo(true));
        },
      );
      expect(tones(x, 1, W2).a).toBeLessThan(GONE);
      expect(tones(x, 0, W2).a).toBeGreaterThan(-21);
    },
  );

  it("une source broadcast suit le même commutateur (PFL −20,0 ; AFL −26,0)", async () => {
    const x = await deskScene(
      false,
      ({ c }) => {
        c.fader(-6);
        c.mute(true);
      },
      ({ c, desk }, at) => {
        at(0.3, () => c.solo(true));
        at(0.65, () => desk.setSoloMode("afl"));
      },
    );
    expect(tones(x, 0, W1).c).toBeCloseTo(-20, 1);
    expect(tones(x, 0, W2).c).toBeCloseTo(-26, 1);
  });
});

describe("rendu réel — tranche du lecteur : neutre = identité", () => {
  const l0 = noise(0.5, 1, SR, 3);
  const r0 = sine(440, -6, 1, SR);

  it("tout éteint, la sortie est l'entrée (à l'arrondi de la matrice M/S près)", async () => {
    const [l, r] = await render(1, (ctx) => {
      const strip = createChannelStrip(ctx, "music");
      player(ctx, l0, r0).connect(strip.input);
      strip.output.connect(ctx.destination);
    });
    // Chrome : 2,98·10⁻⁸ (deux ulp : ½(G+D) puis M + S).
    expect(
      Math.max(maxDifference(l ?? l0, l0), maxDifference(r ?? r0, r0)),
    ).toBeLessThan(1e-7);
  });

  it("mode nuit éteint hors ligne : aucun minuteur mural armé", () => {
    vi.useFakeTimers();
    try {
      const ctx = new OfflineAudioContext(2, SR, SR);
      const strip = createChannelStrip(ctx, "music");
      strip.night(true);
      strip.night(false);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it("AFV 0 : la sortie (mix, envois post-fader, mix-minus) se tait, le point pré-fader entend tout", async () => {
    const [pre] = await render(1, (ctx) => {
      const strip = createChannelStrip(ctx, "music");
      player(ctx, l0, r0).connect(strip.input);
      strip.afv(0);
      strip.preFader.connect(ctx.destination);
    });
    expect(maxDifference(pre ?? l0, l0)).toBeLessThan(1e-7);
    const [out] = await render(1, (ctx) => {
      const strip = createChannelStrip(ctx, "music");
      player(ctx, l0, r0).connect(strip.input);
      strip.afv(0);
      strip.output.connect(ctx.destination);
    });
    expect(db(peakOf(out ?? l0, SR))).toBeLessThan(-100);
  });

  it("le point pré-fader est avant le mute", async () => {
    const [l] = await render(1, (ctx) => {
      const strip = createChannelStrip(ctx, "music");
      player(ctx, l0, r0).connect(strip.input);
      strip.mute(true);
      strip.preFader.connect(ctx.destination);
    });
    expect(maxDifference(l ?? l0, l0)).toBeLessThan(1e-7);
  });
});

describe("rendu réel — intensité (LUFS) par l'AudioWorklet", HEAVY, () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("1 kHz stéréo à −23 dBFS (EBU Tech 3341 n° 1) : M, S, I = −23,0 LUFS", async () => {
    // Le moteur instancie `AudioWorkletNode` par son nom global, comme dans
    // un navigateur : posé pour ce test seulement, retiré par `afterEach`.
    vi.stubGlobal("AudioWorkletNode", AudioWorkletNode);
    const tone = sine(1000, -23, 5, SR);
    const ctx = new OfflineAudioContext(2, SR * 5, SR);
    const source = player(ctx, tone);
    source.connect(ctx.destination);
    const tap = await createLoudnessTap(ctx, source);
    let last: ILoudness | null = null;
    let readings = 0;
    tap.onReading = (reading) => {
      last = { ...reading };
      readings++;
    };
    await ctx.startRendering();
    // Les relevés traversent un port de messages : ils arrivent après le rendu.
    await vi.waitFor(() => expect(readings).toBeGreaterThanOrEqual(40), 5000);
    const reading: ILoudness = last ?? {
      momentary: NaN,
      shortTerm: NaN,
      integrated: NaN,
      maxPeak: NaN,
      atMs: 0,
    };
    expect(reading.momentary).toBeCloseTo(-23, 1);
    expect(reading.shortTerm).toBeCloseTo(-23, 1);
    expect(reading.integrated).toBeCloseTo(-23, 1);
    tap.remove();
  });
});

describe(
  "rendu réel — vumètres par la banque de crêtes (AudioWorklet)",
  HEAVY,
  () => {
    afterEach(() => {
      vi.unstubAllGlobals();
    });

    it("chaque point rend la crête de SON signal ; un mono reste à gauche", async () => {
      vi.stubGlobal("AudioWorkletNode", AudioWorkletNode);
      const ctx = new OfflineAudioContext(2, SR, SR);
      const loud = player(ctx, sine(1000, -6, 1, SR));
      const soft = player(ctx, sine(1000, -20, 1, SR), new Float32Array(SR));
      const mono = ctx.createGain();
      mono.channelCount = 1;
      mono.channelCountMode = "explicit";
      const monoSrc = player(ctx, sine(1000, -12, 1, SR));
      monoSrc.connect(mono);
      const bank = await createPeakBank(ctx, 6);
      const a = bank.attach(loud);
      const b = bank.attach(soft);
      const c = bank.attach(mono);
      expect(bank.size).toBe(3);
      const out = new Float32Array(2);
      let messages = 0;
      await ctx.startRendering();
      // Les envois traversent un port : ils arrivent après le rendu, et se
      // cumulent (maximum) tant que personne ne lit.
      await vi.waitFor(() => {
        a.readPeak(out);
        messages++;
        expect(out[0]).toBeCloseTo(-6, 1);
      }, 5000);
      expect(messages).toBeGreaterThan(0);
      a.readPeak(out);
      expect(out[0]).toBeCloseTo(-6, 1);
      expect(out[1]).toBeCloseTo(-6, 1);
      b.readPeak(out);
      expect(out[0]).toBeCloseTo(-20, 1);
      expect(out[1]).toBe(-Infinity);
      c.readPeak(out);
      expect(out[0]).toBeCloseTo(-12, 1);
      expect(out[1]).toBe(-Infinity);
      a.remove();
      b.remove();
      c.remove();
      // Retirer deux fois ne lève pas.
      c.remove();
      expect(bank.size).toBe(0);
    });

    it(`au-delà de ${String(BANK_INPUTS)} points, un second nœud ; tout se retire`, async () => {
      vi.stubGlobal("AudioWorkletNode", AudioWorkletNode);
      const ctx = new OfflineAudioContext(2, SR / 10, SR);
      const bank = await createPeakBank(ctx, 6);
      const readers = Array.from({ length: BANK_INPUTS + 3 }, () =>
        bank.attach(ctx.createGain()),
      );
      expect(bank.size).toBe(BANK_INPUTS + 3);
      for (const r of readers) r.remove();
      expect(bank.size).toBe(0);
      // Le premier nœud a été fermé : un nouveau point en rouvre un.
      const again = bank.attach(ctx.createGain());
      expect(bank.size).toBe(1);
      again.remove();
    });

    it("sans AudioWorklet (page non sécurisée), la boucle garde les analyseurs", async () => {
      const ctx = new OfflineAudioContext(2, SR / 10, SR);
      expect((await createPeakLevelFeed(ctx)).engine).toBe("analysers");
      vi.stubGlobal("AudioWorkletNode", AudioWorkletNode);
      expect((await createPeakLevelFeed(ctx)).engine).toBe("worklet");
    });
  },
);

// ── Égaliseur 3 bandes et auxiliaires (console) ──

describe("rendu réel — égaliseur 3 bandes de la tranche", () => {
  /** Trois raies à −20 dBFS : sous le plateau grave, au médium, au-dessus du plateau aigu. */
  const LOW = 30;
  const MID = 1000;
  const HIGH = 18_000;
  const mix = (() => {
    const [a, b, c] = [LOW, MID, HIGH].map((hz) => sine(hz, -20, 1, SR));
    const out = new Float32Array(a?.length ?? 0);
    for (let i = 0; i < out.length; i++)
      out[i] = (a?.[i] ?? 0) + (b?.[i] ?? 0) + (c?.[i] ?? 0);
    return out;
  })();
  /** Niveaux des trois raies à la sortie de la tranche, en régime établi. */
  const eqScene = async (
    setup: (ch: IConsoleChannel) => void,
  ): Promise<{ low: number; mid: number; high: number; out: Float32Array }> => {
    const [l] = await render(1, (ctx) => {
      const desk = createConsole(createAudioGraph(ctx));
      const ch = desk.addChannel("a", {
        node: player(ctx, mix),
        kind: "music",
      });
      setup(ch);
    });
    const out = l ?? new Float32Array(1);
    return {
      low: ampIn(out, LOW, 0.4, 0.9),
      mid: ampIn(out, MID, 0.4, 0.9),
      high: ampIn(out, HIGH, 0.4, 0.9),
      out,
    };
  };

  it("à plat (inséré puis éteint), la sortie est l'entrée — à l'arrondi flottant près", async () => {
    const ref = await eqScene(() => undefined);
    const x = await eqScene((ch) => {
      ch.eq({ lowDb: 12, midDb: -9, highDb: 6 });
      ch.eq({ on: false });
    });
    expect(
      maxDifference(x.out.subarray(SR * 0.3), ref.out.subarray(SR * 0.3)),
    ).toBeLessThan(1e-6);
  });

  it("grave +6 dB : la raie de 30 Hz monte, le médium et l'aigu ne bougent pas", async () => {
    const x = await eqScene((ch) => ch.eq({ lowDb: 6 }));
    expect(x.low).toBeGreaterThan(-20 + 5);
    expect(x.low).toBeLessThan(-20 + 6.1);
    expect(x.mid).toBeCloseTo(-20, 0);
    expect(x.high).toBeCloseTo(-20, 1);
  });

  it("aigu +6 dB : la raie de 18 kHz monte, le grave et le médium ne bougent pas", async () => {
    const x = await eqScene((ch) => ch.eq({ highDb: 6 }));
    expect(x.high).toBeGreaterThan(-20 + 4.5);
    expect(x.high).toBeLessThan(-20 + 6.1);
    expect(x.mid).toBeCloseTo(-20, 0);
    expect(x.low).toBeCloseTo(-20, 1);
  });

  it("médium −15 dB centré sur 1 kHz : la raie de 1 kHz perd 15 dB, exactement", async () => {
    const x = await eqScene((ch) => ch.eq({ midDb: -15, midHz: 1000 }));
    expect(x.mid).toBeCloseTo(-35, 1);
    expect(x.low).toBeCloseTo(-20, 0);
    expect(x.high).toBeCloseTo(-20, 0);
  });

  it("médium déplacé à 4 kHz : la raie de 1 kHz s'en écarte (moins de la moitié de la correction)", async () => {
    const x = await eqScene((ch) => ch.eq({ midDb: 12, midHz: 4000 }));
    expect(x.mid).toBeLessThan(-20 + 6);
  });

  it("éteint, les réglages restent ; rallumé, la correction revient", async () => {
    const x = await eqScene((ch) => {
      ch.eq({ midDb: -15 });
      ch.eq({ on: false });
      expect(ch.state.eq).toMatchObject({ on: false, midDb: -15 });
      ch.eq({ on: true });
    });
    expect(x.mid).toBeCloseTo(-35, 1);
  });

  it("repères à −3 dB : grave et aigu à +15 dB donnent +12 dB à 80 Hz et à 12 kHz", async () => {
    const at = async (hz: number, patch: Partial<IEqSettings>) => {
      const [l] = await render(1, (ctx) => {
        const desk = createConsole(createAudioGraph(ctx));
        const ch = desk.addChannel("a", {
          node: player(ctx, sine(hz, -20, 1, SR)),
          kind: "music",
        });
        ch.eq(patch);
      });
      return ampIn(l ?? new Float32Array(1), hz, 0.4, 0.9) + 20;
    };
    expect(await at(EQ_LOW_HZ, { lowDb: 15 })).toBeCloseTo(12, 0);
    expect(await at(EQ_HIGH_HZ, { highDb: 15 })).toBeCloseTo(12, 0);
    // Une octave plus loin, le plateau est presque entier.
    expect(await at(EQ_LOW_HZ / 2, { lowDb: 15 })).toBeGreaterThan(13.5);
  });

  it("broadcast : l'égaliseur est un traitement, refusé", async () => {
    await render(0.1, (ctx) => {
      const desk = createConsole(createAudioGraph(ctx));
      const c = desk.addChannel("c", {
        node: player(ctx, mix),
        kind: "broadcast",
      });
      expect(outcome(() => c.eq({ lowDb: 3 }))).toBe("MediaPolicyError");
    });
  });
});

describe("rendu réel — auxiliaires : envois pré et post fader", () => {
  const WINDOW = [0.5, 0.9] as const;
  /**
   * Rend 1,1 s sur 4 canaux : 0-1 = les haut-parleurs, 2-3 = la sortie de
   * l'auxiliaire `x1` (relié à rien, capté par dérivation).
   */
  const auxScene = (
    setup: (scene: IDeskScene & { aux: IBus }) => void,
    script?: (scene: IDeskScene & { aux: IBus }, at: At) => void,
  ): Promise<Float32Array[]> =>
    render(
      1.1,
      (ctx, at) => {
        const desk = createConsole(createAudioGraph(ctx));
        const a = desk.addChannel("a", {
          node: player(ctx, TONES.a),
          kind: "music",
        });
        const b = desk.addChannel("b", {
          node: player(ctx, TONES.b),
          kind: "voice",
        });
        const c = desk.addChannel("c", {
          node: player(ctx, TONES.c),
          kind: "broadcast",
        });
        const g1 = desk.addGroup("g1");
        const aux = desk.addAux("x1", "Aux 1");
        capture(ctx, aux.output);
        const scene = { desk, a, b, c, g1, aux };
        setup(scene);
        script?.(scene, at);
      },
      4,
    );

  it("un auxiliaire neuf est muet, et ne part pas aux haut-parleurs", async () => {
    const x = await auxScene(({ a }) => a.send("x1", { db: 0 }));
    const speakers = tones(x, 0, WINDOW);
    expect(speakers.a).toBeCloseTo(-20, 1);
    expect(tones(x, 2, WINDOW).a).toBeCloseTo(-20, 1);
    // Les rotatifs fermés n'envoient rien.
    expect(tones(x, 2, WINDOW).b).toBeLessThan(GONE);
    expect(tones(x, 2, WINDOW).c).toBeLessThan(GONE);
  });

  it("post-fader : l'envoi suit le fader (−6) et son propre niveau (−6) → −32", async () => {
    const x = await auxScene(({ a }) => {
      a.fader(-6);
      a.send("x1", { db: -6 });
    });
    expect(tones(x, 2, WINDOW).a).toBeCloseTo(-32, 1);
  });

  it("post-fader : tranche coupée → envoi muet", async () => {
    const x = await auxScene(({ a }) => {
      a.send("x1", { db: 0 });
      a.mute(true);
    });
    expect(tones(x, 2, WINDOW).a).toBeLessThan(GONE);
  });

  it("pré-fader : fader fermé → l'envoi reste à son niveau (−20 −6 = −26)", async () => {
    const x = await auxScene(({ b }) => {
      b.fader(-Infinity);
      b.send("x1", { db: -6, pre: true });
    });
    expect(tones(x, 2, WINDOW).b).toBeCloseTo(-26, 1);
    expect(tones(x, 0, WINDOW).b).toBeLessThan(GONE);
  });

  it("pré-fader : tranche coupée → envoi muet (la prise est avant le mute, le câble suit)", async () => {
    const x = await auxScene(({ b }) => {
      b.send("x1", { db: 0, pre: true });
      b.mute(true);
    });
    expect(tones(x, 2, WINDOW).b).toBeLessThan(GONE);
  });

  it("mute de l'envoi : l'auxiliaire se tait, les haut-parleurs gardent la tranche", async () => {
    const x = await auxScene(({ a }) => {
      a.send("x1", { db: 0 });
      a.send("x1", { muted: true });
    });
    expect(tones(x, 2, WINDOW).a).toBeLessThan(GONE);
    expect(tones(x, 0, WINDOW).a).toBeCloseTo(-20, 1);
  });

  it("broadcast : envoyé à 0 dB, il arrive dans l'auxiliaire bit pour bit", async () => {
    const x = await auxScene(({ c }) => c.send("x1", { db: 0 }));
    const from = SR * 0.5;
    const tone = TONES.c.subarray(from, SR * 1.1);
    expect(maxDifference(ch0(x, 2).subarray(from), tone)).toBe(0);
    expect(maxDifference(ch0(x, 3).subarray(from), tone)).toBe(0);
  });

  it("le solo d'une tranche ne change pas l'auxiliaire (à l'arrondi flottant près)", async () => {
    const setup = ({ a, b }: IDeskScene) => {
      a.send("x1", { db: -3 });
      b.send("x1", { db: -3, pre: true });
    };
    const ref = await auxScene(setup);
    const x = await auxScene(setup, ({ c }, at) => at(0.3, () => c.solo(true)));
    expect(mixGap(x, ref)).toBeLessThan(SAME_MIX);
  });

  it("solo AFL de l'auxiliaire : la régie l'entend, le master est intact", async () => {
    const x = await auxScene(
      ({ a }) => a.send("x1", { db: -6 }),
      ({ desk }, at) => at(0.3, () => desk.soloGroup("x1", true)),
    );
    const heard = tones(x, 0, WINDOW);
    expect(heard.a).toBeCloseTo(-26, 1);
    expect(heard.b).toBeLessThan(GONE);
  });

  it("pré ⇄ post à chaud : fondu croisé sans discontinuité", async () => {
    const setup = ({ a }: IDeskScene) => {
      a.fader(-6);
      a.send("x1", { db: 0 });
    };
    const ref = await auxScene(setup);
    const x = await auxScene(setup, ({ a }, at) =>
      at(0.3, () => a.send("x1", { pre: true })),
    );
    expect(
      curve(ch0(x, 2), SR * 0.15) / curve(ch0(ref, 2), SR * 0.15),
    ).toBeLessThanOrEqual(2);
    // Après la bascule, la prise pré ignore le fader : −20.
    expect(tones(x, 2, [0.7, 1.0]).a).toBeCloseTo(-20, 1);
  });
});

describe("rendu réel — sorties en flux et mix-minus (nodefony-core#1095)", () => {
  const WINDOW = [0.5, 1.0] as const;
  const STREAM = { kind: "stream" } as const;
  interface IOutScene extends IDeskScene {
    out: IConsoleOutput;
  }
  /**
   * Rend 1,1 s sur 4 canaux : 0-1 = les haut-parleurs, 2-3 = la SORTIE (son
   * bus), par dérivation. `make` ouvre la sortie une fois la console posée.
   */
  const outScene = (
    make: (scene: IDeskScene) => IConsoleOutput,
    setup?: (scene: IOutScene) => void,
    script?: (scene: IOutScene, at: At) => void,
  ): Promise<Float32Array[]> =>
    render(
      1.1,
      (ctx, at) => {
        const desk = createConsole(createAudioGraph(ctx));
        const a = desk.addChannel("a", {
          node: player(ctx, TONES.a),
          kind: "music",
        });
        const b = desk.addChannel("b", {
          node: player(ctx, TONES.b),
          kind: "voice",
        });
        const c = desk.addChannel("c", {
          node: player(ctx, TONES.c),
          kind: "broadcast",
        });
        const g1 = desk.addGroup("g1");
        const base = { desk, a, b, c, g1 };
        const out = make(base);
        capture(ctx, out.output);
        const scene = { ...base, out };
        setup?.(scene);
        script?.(scene, at);
      },
      4,
    );
  const minusB = ({ desk }: IDeskScene) =>
    desk.createMixMinus("mm", { from: "master", exclude: ["b"] });

  it("mix-minus sans b : b n'y est qu'au bruit de rendu, a et c à leur niveau ; les haut-parleurs gardent b", async () => {
    const x = await outScene(minusB);
    const out = tones(x, 2, WINDOW);
    expect(out.a).toBeCloseTo(-20, 1);
    expect(out.c).toBeCloseTo(-20, 1);
    expect(out.b).toBeLessThan(GONE);
    expect(tones(x, 0, WINDOW).b).toBeCloseTo(-20, 1);
  });

  it("broadcast seul dans un mix-minus : il y arrive bit pour bit", async () => {
    const x = await outScene(({ desk }) =>
      desk.createMixMinus("mm", { from: "master", exclude: ["a", "b"] }),
    );
    const from = SR * 0.5;
    const tone = TONES.c.subarray(from, SR * 1.1);
    expect(maxDifference(ch0(x, 2).subarray(from), tone)).toBe(0);
    expect(maxDifference(ch0(x, 3).subarray(from), tone)).toBe(0);
  });

  it("mix-minus d'un sous-groupe : seules ses tranches y entrent", async () => {
    const x = await outScene(
      ({ desk }) => desk.createMixMinus("mm", { from: "g1", exclude: [] }),
      ({ b }) => {
        b.assign("master", false);
        b.assign("g1", true);
      },
    );
    const out = tones(x, 2, WINDOW);
    expect(out.b).toBeCloseTo(-20, 1);
    expect(out.a).toBeLessThan(GONE);
    expect(out.c).toBeLessThan(GONE);
  });

  it("mix-minus du master : une tranche passée par un sous-groupe y reste", async () => {
    const x = await outScene(minusB, ({ a }) => {
      a.assign("master", false);
      a.assign("g1", true);
    });
    expect(tones(x, 2, WINDOW).a).toBeCloseTo(-20, 1);
  });

  it("sortie du master : elle rend le mix du master", async () => {
    const x = await outScene(({ desk }) =>
      desk.addOutput("rec", { source: "master", destination: STREAM }),
    );
    expect(
      maxDifference(ch0(x, 2).subarray(SR * 0.5), ch0(x, 0).subarray(SR * 0.5)),
    ).toBeLessThan(SAME_MIX);
  });

  it("sortie d'un auxiliaire : elle rend ses envois", async () => {
    const x = await outScene(({ desk, a }) => {
      desk.addAux("x1");
      a.send("x1", { db: -6 });
      return desk.addOutput("retour", { source: "x1", destination: STREAM });
    });
    const out = tones(x, 2, WINDOW);
    expect(out.a).toBeCloseTo(-26, 1);
    expect(out.b).toBeLessThan(GONE);
  });

  it.each([
    ["mix-minus", minusB],
    [
      "sortie du master",
      ({ desk }: IDeskScene) =>
        desk.addOutput("rec", { source: "master", destination: STREAM }),
    ],
  ] as const)(
    "le solo ne change pas la %s (à l'arrondi flottant près)",
    async (_, make) => {
      const ref = await outScene(make);
      const x = await outScene(make, undefined, ({ a, c }, at) => {
        at(0.3, () => a.solo(true));
        at(0.6, () => c.solo(true));
      });
      expect(mixGap(x, ref)).toBeLessThan(SAME_MIX);
    },
  );

  /** Dérivée seconde de la sortie, rapportée à celle du même rendu sans geste. */
  const click = (x: Float32Array[], ref: Float32Array[]): number =>
    curve(ch0(x, 2), SR * 0.15) / curve(ch0(ref, 2), SR * 0.15);
  /**
   * Les gestes tombent sur une frontière de bloc (128 échantillons) : les
   * raies b (3 kHz) y passent par zéro, et a + c (1 et 5 kHz) s'y annulent —
   * un saut y serait invisible. La raie a SEULE y vaut ±0,087 : un saut s'y
   * voit (rapport ≈ 50), une rampe non.
   */
  const onlyA = ({ desk }: IDeskScene) =>
    desk.createMixMinus("mm", { from: "master", exclude: ["b", "c"] });
  const groupMinus = ({ desk }: IDeskScene) =>
    desk.createMixMinus("mm", { from: "g1", exclude: [] });

  it("une tranche qui QUITTE `from` sort du mix-minus en fondu (D5)", async () => {
    const ref = await outScene(onlyA);
    const x = await outScene(onlyA, undefined, ({ a }, at) =>
      at(0.3, () => a.assign("master", false)),
    );
    expect(click(x, ref)).toBeLessThanOrEqual(2);
    expect(tones(x, 2, [0.7, 1.0]).a).toBeLessThan(GONE);
  });

  it("une tranche qui REJOINT `from` entre dans le mix-minus en fondu (D5)", async () => {
    const ref = await outScene(groupMinus, ({ a }) => a.assign("g1", true));
    const x = await outScene(groupMinus, undefined, ({ a }, at) =>
      at(0.3, () => a.assign("g1", true)),
    );
    expect(click(x, ref)).toBeLessThanOrEqual(2);
    expect(tones(x, 2, [0.7, 1.0]).a).toBeCloseTo(-20, 1);
  });

  it("TÉMOIN : la même sortie coupée d'un SAUT au même instant claque", async () => {
    const ref = await outScene(onlyA);
    const x = await outScene(onlyA, undefined, ({ desk, out }, at) =>
      at(0.3, () => {
        // Le bus de la sortie, dans le graphe : son fader, d'un coup.
        const bus = desk.graph.buses.find((b) => b.id === out.id);
        if (bus === undefined) throw new Error("bus de la sortie introuvable");
        slam(bus.postFader, 0);
      }),
    );
    expect(click(x, ref)).toBeGreaterThan(5);
  });

  it("hors ligne, une sortie n'a pas de flux ; mono par défaut ; retirée, elle n'est plus listée", () => {
    const ctx = new OfflineAudioContext(2, SR / 10, SR);
    const desk = createConsole(createAudioGraph(ctx));
    for (const id of ["a", "b", "c"])
      desk.addChannel(id, { node: player(ctx, TONES.a), kind: "music" });
    const mm = desk.createMixMinus("mm", { from: "master", exclude: ["b"] });
    const rec = desk.addOutput("rec", {
      source: "master",
      destination: STREAM,
      format: "stereo",
    });
    expect(mm.stream).toBeNull();
    expect(mm.channels).toBe(1);
    expect(rec.channels).toBe(2);
    expect(mm.members).toEqual(["a", "c"]);
    expect(desk.outputs.map((o) => o.id)).toEqual(["mm", "rec"]);
    desk.removeOutput("rec");
    desk.removeChannel("a");
    expect(desk.outputs.map((o) => o.id)).toEqual(["mm"]);
    expect(mm.members).toEqual(["c"]);
    // Changer l'exclue : b revient, c part.
    mm.exclude(["c"]);
    expect(mm.members).toEqual(["b"]);
    expect(mm.spec.exclude).toEqual(["c"]);
  });

  it("une tranche remise par exclude() entre dans le mix-minus en fondu (D5)", async () => {
    const none = ({ desk }: IDeskScene) =>
      desk.createMixMinus("mm", { from: "master", exclude: ["a", "b", "c"] });
    const ref = await outScene(onlyA);
    const x = await outScene(none, undefined, ({ out }, at) =>
      at(0.3, () => {
        if ("exclude" in out && typeof out.exclude === "function")
          out.exclude(["b", "c"]);
      }),
    );
    expect(click(x, ref)).toBeLessThanOrEqual(2);
    expect(tones(x, 2, [0.7, 1.0]).a).toBeCloseTo(-20, 1);
    expect(tones(x, 2, [0.1, 0.25]).a).toBeLessThan(GONE);
  });
});

/** Le titre à part : la ligne du `describe` tient dans la largeur, son corps n'est pas réindenté. */
const VAD_SUITE =
  "rendu réel — détection de parole, ducking, enregistrement (nodefony-core#1097)";
describe(VAD_SUITE, HEAVY, () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  /** Un tampon mono lu dès t = 0. */
  const mono = (
    ctx: BaseAudioContext,
    data: Float32Array,
  ): AudioBufferSourceNode => {
    const buffer = ctx.createBuffer(1, data.length, SR);
    buffer.getChannelData(0).set(data);
    const node = ctx.createBufferSource();
    node.buffer = buffer;
    node.start();
    return node;
  };

  /** Les changements d'état d'un point de détection, sur un signal rendu. */
  const transitions = async (signal: Float32Array, seconds: number) => {
    vi.stubGlobal("AudioWorkletNode", AudioWorkletNode);
    const ctx = new OfflineAudioContext(1, SR * seconds, SR);
    const source = mono(ctx, signal);
    source.connect(ctx.destination);
    const tap = await createVoiceActivityTap(ctx, source);
    const seen: { speaking: boolean; at: number }[] = [];
    tap.onChange = (speaking, at) => seen.push({ speaking, at });
    await ctx.startRendering();
    return { seen, tap };
  };

  it("VoiceActivityTap : la voix allume « parle » au début, l'éteint après la tenue", async () => {
    const { seen, tap } = await transitions(voiceTrack(SR, 0.5, 6), 6);
    // Les changements traversent un port de messages : ils arrivent après le rendu.
    await vi.waitFor(() => expect(seen.length).toBeGreaterThanOrEqual(2), 5000);
    expect(seen[0]?.speaking).toBe(true);
    expect(seen[0]?.at).toBeGreaterThan(0.5);
    expect(seen[0]?.at).toBeLessThan(0.8);
    const off = seen.at(-1);
    expect(off?.speaking).toBe(false);
    expect(off?.at).toBeGreaterThan(0.5 + VOICE_SECONDS + 0.3);
    expect(off?.at).toBeLessThan(0.5 + VOICE_SECONDS + 0.6);
    expect(tap.speaking).toBe(false);
    tap.remove();
  });

  it("VoiceActivityTap : un bruit rose et un silence ne disent rien", async () => {
    // Le bruit rose de la lib (ST 2095-1), 4 s de sa période.
    const [rose] = calibrationNoise({ sampleRate: SR, rmsDbfs: -20 }).channels;
    if (rose === undefined) throw new Error("bruit rose : aucune voie");
    const pink = await transitions(rose.subarray(0, 4 * SR), 4);
    const silent = await transitions(new Float32Array(SR * 2), 2);
    // Rien ne doit arriver : on laisse au port le temps qu'il faudrait.
    await new Promise((r) => setTimeout(r, 300));
    expect(pink.seen).toEqual([]);
    expect(silent.seen).toEqual([]);
  });

  it("retirer un VoiceActivityTap ou un RecorderTap laisse le signal identique (écart nul)", async () => {
    vi.stubGlobal("AudioWorkletNode", AudioWorkletNode);
    const signal = voiceTrack(SR, 0.1, 1);
    const once = async (withTaps: boolean) => {
      const ctx = new OfflineAudioContext(1, SR, SR);
      const source = mono(ctx, signal);
      source.connect(ctx.destination);
      if (withTaps) {
        await createVoiceActivityTap(ctx, source);
        // L'enregistreur du navigateur n'existe pas sous Node : un faux, qui
        // avale ce qu'on lui branche.
        const sink = ctx.createGain();
        sink.gain.value = 0;
        sink.connect(ctx.destination);
        createRecorderTap(ctx, source, {
          open: () => ({
            input: sink,
            mimeType: "audio/test",
            start: () => undefined,
            stop: () => undefined,
            close: () => sink.disconnect(),
          }),
        }).start();
      }
      return ch0(await renderChannels(ctx), 0);
    };
    const [bare, tapped] = await Promise.all([once(false), once(true)]);
    expect(maxDifference(tapped, bare)).toBe(0);
  });

  it("RecorderTap : start, morceaux, stop → un enregistrement non vide, au format de l'appareil", async () => {
    const ctx = new OfflineAudioContext(1, SR / 10, SR);
    const source = mono(ctx, new Float32Array(SR / 10));
    // Les rappels que l'enregistreur reçoit à `start()`.
    const hooks: {
      data: ((chunk: Blob) => void) | null;
      stop: (() => void) | null;
    } = {
      data: null,
      stop: null,
    };
    const device: IRecordingDevice = {
      input: ctx.createGain(),
      mimeType: "audio/webm;codecs=opus",
      start: (_slice, data, stop) => {
        hooks.data = data;
        hooks.stop = stop;
      },
      stop: () => {
        hooks.data?.(new Blob([new Uint8Array(3)]));
        hooks.stop?.();
      },
      close: () => undefined,
    };
    const tap = createRecorderTap(ctx, source, { open: () => device });
    expect(await tap.stop()).toHaveProperty("size", 0);
    tap.start(250);
    expect(tap.recording).toBe(true);
    hooks.data?.(new Blob([new Uint8Array(5)]));
    const take = await tap.stop();
    expect(tap.recording).toBe(false);
    expect(take.size).toBe(8);
    expect(take.type).toBe("audio/webm;codecs=opus");
    tap.remove();
  });

  /**
   * Une musique (1 kHz à −20 dBFS, tranche `music`) et l'extrait vocal à
   * partir de 1 s (tranche `voice`, HORS du master : le mix ne contient que
   * la musique, dont on lit le niveau). Rendu 7 s, canaux 2-3 = master.
   */
  const duckScene = async (
    setup: (scene: {
      desk: IConsole;
      music: IConsoleChannel;
      voice: IConsoleChannel;
    }) => Promise<void> | void,
  ): Promise<Float32Array> => {
    vi.stubGlobal("AudioWorkletNode", AudioWorkletNode);
    const ctx = new OfflineAudioContext(4, SR * 7, SR);
    const desk = createConsole(createAudioGraph(ctx));
    const music = desk.addChannel("m", {
      node: player(ctx, sine(HZ.a, -20, 7, SR)),
      kind: "music",
    });
    const voice = desk.addChannel("v", {
      node: mono(ctx, voiceTrack(SR, 1, 7)),
      kind: "voice",
    });
    voice.assign("master", false);
    capture(ctx, desk.master.output);
    await setup({ desk, music, voice });
    return ch0(await renderChannels(ctx), 2);
  };

  it("ducking : la musique baisse de 12 dB pendant la voix et remonte, sans saut (D5)", async () => {
    const mix = await duckScene(({ music }) =>
      music.duck({ by: ["v"], depthDb: 12 }),
    );
    expect(ampIn(mix, HZ.a, 0.3, 0.9)).toBeCloseTo(-20, 1);
    expect(ampIn(mix, HZ.a, 2, 4.5)).toBeCloseTo(-32, 1);
    // Voix finie à 5 s, tenue 400 ms, remontée 800 ms : revenue avant 6,3 s.
    expect(ampIn(mix, HZ.a, 6.4, 7)).toBeCloseTo(-20, 1);
    // Aucune discontinuité : la dérivée seconde ne dépasse pas celle du sinus.
    expect(curve(mix, SR * 0.1) / sineCurve(A20, HZ.a)).toBeLessThanOrEqual(
      1.02,
    );
  });

  /**
   * La scène de {@link duckScene} sur `seconds`, dont le réglage du ducking
   * passe de `before` à `after` à 3 s, en pleine voix. Rend le master.
   */
  const duckChange = async (
    seconds: number,
    before: Omit<IDuckingSpec, "by">,
    after: Omit<IDuckingSpec, "by">,
  ): Promise<Float32Array> => {
    vi.stubGlobal("AudioWorkletNode", AudioWorkletNode);
    const rendered = await renderScene(async (at) => {
      const ctx = new OfflineAudioContext(4, SR * seconds, SR);
      const desk = createConsole(createAudioGraph(ctx));
      const music = desk.addChannel("m", {
        node: player(ctx, sine(HZ.a, -20, seconds, SR)),
        kind: "music",
      });
      const voice = desk.addChannel("v", {
        node: mono(ctx, voiceTrack(SR, 1, seconds)),
        kind: "voice",
      });
      voice.assign("master", false);
      capture(ctx, desk.master.output);
      await music.duck({ by: ["v"], ...before });
      at(3, () => music.duck({ by: ["v"], ...after }));
      return ctx;
    });
    return ch0(rendered, 2);
  };

  it("ducking : changer la profondeur pendant la voix passe de −32 à −44 sans remonter entre les deux", async () => {
    // Le changement est asynchrone (`duck()` rend une promesse) : il se joue
    // pendant une suspension du rendu, attendue avant de reprendre.
    const mix = await duckChange(6, { depthDb: 12 }, { depthDb: 24 });
    expect(ampIn(mix, HZ.a, 2, 2.9)).toBeCloseTo(-32, 1);
    expect(ampIn(mix, HZ.a, 3.5, 4.5)).toBeCloseTo(-44, 1);
    // Pendant le passage, jamais au-dessus de −32 : la détection a gardé son état.
    for (let t = 3; t < 3.4; t += 0.02)
      expect(ampIn(mix, HZ.a, t, t + 0.02)).toBeLessThan(-31.5);
    expect(curve(mix, SR * 0.1) / sineCurve(A20, HZ.a)).toBeLessThanOrEqual(
      1.02,
    );
  });

  /** Niveau (dBFS) de la raie de la musique par fenêtres de 20 ms, entre t0 et t1. */
  const trajectory = (mix: Float32Array, t0: number, t1: number): number[] => {
    const out: number[] = [];
    for (let t = t0; t < t1 - 1e-9; t += 0.02)
      out.push(ampIn(mix, HZ.a, t, t + 0.02));
    return out;
  };
  /** Pas (dB par 20 ms) de la remontée, entre −31 et −21 dB : le plus grand sur le plus petit. */
  const evenness = (levels: number[]): number => {
    const steps: number[] = [];
    for (let i = 1; i < levels.length; i++) {
      const a = levels[i - 1] ?? 0;
      const b = levels[i] ?? 0;
      if (a > -31 && b < -21 && b > a) steps.push(b - a);
    }
    return Math.max(...steps) / Math.min(...steps);
  };

  it("ducking : courbe db, la remontée est droite en décibels ; amplitude, elle ne l'est pas", async () => {
    const release = (shape: "amplitude" | "db") =>
      duckScene(({ music }) =>
        music.duck({ by: ["v"], depthDb: 12, releaseMs: 1500, curve: shape }),
      );
    const [amp, decibels] = await Promise.all([
      release("amplitude"),
      release("db"),
    ]);
    // Même profondeur une fois baissée, quelle que soit la courbe.
    expect(ampIn(decibels, HZ.a, 2, 4.5)).toBeCloseTo(-32, 1);
    const dbSteps = evenness(trajectory(decibels, 5, 7));
    const ampSteps = evenness(trajectory(amp, 5, 7));
    // Mesuré : 1,000 en db, 3,02 en amplitude (le pas en dB y suit 1/gain).
    expect(dbSteps).toBeLessThan(1.2);
    expect(ampSteps).toBeGreaterThan(2);
    expect(
      curve(decibels, SR * 0.1) / sineCurve(A20, HZ.a),
    ).toBeLessThanOrEqual(1.02);
  });

  it("ducking : la tenue retarde la remontée (200 ms contre 800 ms)", async () => {
    const hold = (holdMs: number) =>
      duckScene(({ music }) =>
        music.duck({ by: ["v"], depthDb: 12, holdMs, releaseMs: 300 }),
      );
    const [short, long] = await Promise.all([hold(200), hold(800)]);
    // Voix finie à 5 s : tenue 200 + remontée 300 → revenue vers 5,55 s.
    expect(ampIn(short, HZ.a, 5.65, 5.75)).toBeCloseTo(-20, 0);
    // Tenue 800 ms : toujours baissée au même instant.
    expect(ampIn(long, HZ.a, 5.65, 5.75)).toBeLessThan(-31);
  });

  it("ducking : changer le retour pendant la voix garde la détection (pas de remontée) et vaut pour la suite", async () => {
    const mix = await duckChange(
      7,
      { depthDb: 12, releaseMs: 300 },
      { depthDb: 12, releaseMs: 3000 },
    );
    for (const level of trajectory(mix, 3, 3.4))
      expect(level).toBeLessThan(-31.5);
    // Retour de 3 s : une seconde après la fin de la tenue, encore loin de −20.
    expect(ampIn(mix, HZ.a, 6.3, 6.4)).toBeLessThan(-26);
  });

  it("ducking : une voix coupée (MUTE) ne baisse plus la musique", async () => {
    const mix = await duckScene(async ({ music, voice }) => {
      voice.mute(true);
      await music.duck({ by: ["v"], depthDb: 12 });
    });
    expect(ampIn(mix, HZ.a, 2, 4.5)).toBeCloseTo(-20, 1);
  });

  it("ducking retiré (duck(null)) : la musique reste à son niveau ; l'état le dit", async () => {
    let state: unknown = "?";
    const mix = await duckScene(async ({ music }) => {
      await music.duck({ by: ["v"], depthDb: 12 });
      await music.duck(null);
      state = music.state.ducking;
    });
    expect(state).toBeNull();
    expect(ampIn(mix, HZ.a, 2, 4.5)).toBeCloseTo(-20, 1);
  });

  it("ducking : refusé à broadcast et à voice (MediaPolicyError), voix inconnue ou non voice (MediaGraphError)", () => {
    const ctx = new OfflineAudioContext(2, SR / 10, SR);
    const desk = createConsole(createAudioGraph(ctx));
    const music = desk.addChannel("m", {
      node: player(ctx, TONES.a),
      kind: "music",
    });
    const voice = desk.addChannel("v", {
      node: player(ctx, TONES.b),
      kind: "voice",
    });
    const tv = desk.addChannel("tv", {
      node: player(ctx, TONES.c),
      kind: "broadcast",
    });
    const spec = { by: ["v"], depthDb: 12 };
    expect(() => tv.duck(spec)).toThrow(MediaPolicyError);
    expect(() => voice.duck(spec)).toThrow(MediaPolicyError);
    const fault = (act: () => unknown): string => {
      try {
        act();
        return "accepté";
      } catch (e) {
        return e instanceof MediaGraphError ? e.reason : "autre";
      }
    };
    expect(fault(() => music.duck({ by: ["personne"], depthDb: 12 }))).toBe(
      "unknown",
    );
    expect(fault(() => music.duck({ by: ["tv"], depthDb: 12 }))).toBe(
      "unsupported",
    );
    expect(fault(() => music.duck({ by: [], depthDb: 12 }))).toBe(
      "unsupported",
    );
    expect(fault(() => music.duck({ by: ["v"], depthDb: 0 }))).toBe(
      "unsupported",
    );
    expect(music.state.ducking).toBeNull();
  });
});

describe("rendu réel — programmes : bascule sans trou, mode contrôle (nodefony-core#1099)", () => {
  /** Niveau efficace (dB) par fenêtres de 5 ms — 5 périodes de 1 kHz, 15 de 3 kHz. */
  const rmsTrack = (x: Float32Array, t0: number, t1: number): number[] => {
    const n = Math.round(SR * 0.005);
    const out: number[] = [];
    for (let i = Math.round(t0 * SR); i + n <= Math.round(t1 * SR); i += n) {
      let e = 0;
      for (let j = i; j < i + n; j++) e += (x[j] ?? 0) ** 2;
      out.push(10 * Math.log10(e / n));
    }
    return out;
  };
  /** Valeur efficace (dB) d'un sinus de crête `peakDb`. */
  const sineRms = (peakDb: number) => peakDb - 10 * Math.log10(2);

  const twoPrograms = async (dbA: number, dbB: number, linear = false) => {
    const a = sine(HZ.a, dbA, 0.6, SR);
    const b = sine(HZ.b, dbB, 0.6, SR);
    const out = await render(0.6, (ctx, at) => {
      if (linear) {
        // TÉMOIN : un fondu croisé linéaire, ce que le sélecteur ne fait pas.
        const [ga, gb] = [ctx.createGain(), ctx.createGain()];
        gb.gain.value = 0;
        player(ctx, a).connect(ga).connect(ctx.destination);
        player(ctx, b).connect(gb).connect(ctx.destination);
        at(0.3, () => {
          const now = ctx.currentTime;
          ga.gain.setValueAtTime(1, now);
          ga.gain.linearRampToValueAtTime(0, now + 0.04);
          gb.gain.setValueAtTime(0, now);
          gb.gain.linearRampToValueAtTime(1, now + 0.04);
        });
        return;
      }
      const selector = createProgramSelector(ctx);
      selector.add("a", player(ctx, a));
      selector.add("b", player(ctx, b));
      selector.output.connect(ctx.destination);
      at(0.3, () => selector.select("b"));
    });
    return { out: ch0(out, 0), b };
  };

  it("bascule entre deux niveaux : jamais sous le plus faible, jamais au-dessus du plus fort", async () => {
    const { out } = await twoPrograms(-20, -26);
    const levels = rmsTrack(out, 0.29, 0.4);
    expect(Math.min(...levels)).toBeGreaterThan(sineRms(-26) - 0.2);
    expect(Math.max(...levels)).toBeLessThan(sineRms(-20) + 0.2);
  });

  it("à niveaux égaux, le niveau ne bouge pas ; TÉMOIN : un fondu linéaire creuse de 3 dB", async () => {
    const [ours, linear] = await Promise.all([
      twoPrograms(-20, -20),
      twoPrograms(-20, -20, true),
    ]);
    const flat = rmsTrack(ours.out, 0.29, 0.4);
    expect(Math.min(...flat)).toBeGreaterThan(sineRms(-20) - 0.2);
    expect(Math.max(...flat)).toBeLessThan(sineRms(-20) + 0.2);
    expect(Math.min(...rmsTrack(linear.out, 0.29, 0.4))).toBeLessThan(
      sineRms(-20) - 2.5,
    );
  });

  it("une fois le fondu fini, la sortie est le programme choisi, échantillon pour échantillon", async () => {
    const { out, b } = await twoPrograms(-20, -26);
    const from = Math.round(0.36 * SR);
    expect(maxDifference(out.subarray(from), b.subarray(from))).toBe(0);
  });

  it("rebasculer pendant le fondu repart du gain en cours : aucun saut", async () => {
    const out = ch0(
      await render(0.6, (ctx, at) => {
        // a : une constante à 1, b : rien ; la sortie EST le gain de a.
        const one = ctx.createConstantSource();
        one.start();
        const selector = createProgramSelector(ctx);
        selector.add("a", one);
        selector.add("b", ctx.createGain());
        selector.output.connect(ctx.destination);
        at(0.3, () => selector.select("b"));
        at(0.32, () => selector.select("a"));
      }),
      0,
    );
    let jump = 0;
    for (let i = 1; i < out.length; i++)
      jump = Math.max(jump, Math.abs((out[i] ?? 0) - (out[i - 1] ?? 0)));
    // Pente la plus forte de la loi : (π/2)/1 920 échantillons ≈ 0,0008.
    expect(jump).toBeLessThan(0.002);
    expect(Math.min(...out.subarray(SR * 0.3, SR * 0.4))).toBeGreaterThan(0.5);
    expect(out[Math.round(SR * 0.45)]).toBe(1);
  });

  it("défauts : programme déjà branché (duplicate), inconnu (unknown)", () => {
    const ctx = new OfflineAudioContext(2, SR, SR);
    const selector = createProgramSelector(ctx);
    selector.add("a", ctx.createGain());
    expect(selector.selected).toBe("a");
    expect(() => selector.add("a", ctx.createGain())).toThrow(MediaGraphError);
    expect(() => selector.select("z")).toThrow(MediaGraphError);
  });

  it("mode contrôle : un vumètre par programme, écouté ou non, sans jamais demander le micro", async () => {
    const getUserMedia = vi.fn();
    vi.stubGlobal("navigator", { mediaDevices: { getUserMedia } });
    const levels = { a: silentStereo(), b: silentStereo() };
    let latency: unknown = undefined;
    let labels: string[] = [];
    const out = await render(0.6, (ctx, at) => {
      const monitor = createMonitor(ctx, [
        {
          id: "a",
          label: "Mixage",
          node: player(ctx, sine(HZ.a, -20, 0.6, SR)),
        },
        {
          id: "b",
          label: "Ambiance",
          node: player(ctx, sine(HZ.b, -26, 0.6, SR)),
        },
      ]);
      monitor.output.connect(ctx.destination);
      at(0.5, () => {
        monitor.read("a", levels.a);
        monitor.read("b", levels.b);
        latency = monitor.latency;
        labels = monitor.programs.map((p) => p.label);
      });
    });
    vi.unstubAllGlobals();
    expect(getUserMedia).not.toHaveBeenCalled();
    expect(labels).toEqual(["Mixage", "Ambiance"]);
    expect(levels.a.left.peak).toBeCloseTo(-20, 0);
    // b n'est pas écouté, mais son vumètre le montre.
    expect(levels.b.left.peak).toBeCloseTo(-26, 0);
    expect(ampIn(ch0(out, 0), HZ.b, 0.2, 0.5)).toBeLessThan(GONE);
    expect(ampIn(ch0(out, 0), HZ.a, 0.2, 0.5)).toBeCloseTo(-20, 1);
    // Hors temps réel, le contexte ne dit pas sa latence.
    expect(latency).toEqual({ base: null, output: null });
  });

  // ── Subtilités : ce qu'un écouteur exigeant entendrait ──

  /** Instant du `k`-ième quantum de rendu (128 échantillons) : là où `suspend()` s'arrête. */
  const Q = (k: number): number => (k * 128) / SR;
  /** Le plus grand écart entre deux échantillons successifs (un clic). */
  const maxJump = (x: Float32Array): number => {
    let jump = 0;
    for (let i = 1; i < x.length; i++)
      jump = Math.max(jump, Math.abs((x[i] ?? 0) - (x[i - 1] ?? 0)));
    return jump;
  };
  /** Une constante à `v`, lancée à t = 0. */
  const dc = (ctx: BaseAudioContext, v = 1): ConstantSourceNode => {
    const one = ctx.createConstantSource();
    one.offset.value = v;
    one.start();
    return one;
  };

  it("VF et VO d'une même chaîne (même fond) : fondu à amplitude constante, rien ne bouge ; TÉMOIN : à puissance constante, +3 dB", async () => {
    // Deux pistes IDENTIQUES — une chaîne qui ne diffuse pas vraiment en VO :
    // la même constante sous deux noms. La sortie EST la somme des gains.
    const scene =
      (law: "auto" | "power", seen: string[]) =>
      (ctx: OfflineAudioContext, at: At) => {
        const one = dc(ctx);
        const selector = createProgramSelector(ctx, { law });
        selector.add("ch1/fra", one, "ch1");
        selector.add("ch1/qaa", one, "ch1");
        selector.output.connect(ctx.destination);
        at(Q(120), () => {
          selector.select("ch1/qaa");
          seen.push(selector.law ?? "aucune");
        });
      };
    const lawAuto: string[] = [];
    const lawPower: string[] = [];
    const [same, power] = await Promise.all([
      render(0.5, scene("auto", lawAuto)).then((x) => ch0(x, 0)),
      render(0.5, scene("power", lawPower)).then((x) => ch0(x, 0)),
    ]);
    expect(lawAuto).toEqual(["amplitude"]);
    expect(lawPower).toEqual(["power"]);
    let drift = 0;
    for (const v of same) drift = Math.max(drift, Math.abs(v - 1));
    expect(drift).toBeLessThan(1e-6);
    // sin + cos au milieu : √2, soit +3 dB sur tout ce qui est commun.
    expect(db(Math.max(...power))).toBeGreaterThan(2.9);
    expect(db(Math.max(...power))).toBeLessThan(3.1);
  });

  it("deux sources différentes (deux radios) : puissance constante d'office", () => {
    const ctx = new OfflineAudioContext(2, SR, SR);
    const selector = createProgramSelector(ctx);
    selector.add("fip", ctx.createGain(), "fip");
    selector.add("inter", ctx.createGain(), "inter");
    selector.add("ch1/fra", ctx.createGain(), "ch1");
    expect(selector.law).toBeNull();
    selector.select("inter");
    expect(selector.law).toBe("power");
    selector.select("ch1/fra");
    expect(selector.law).toBe("power");
  });

  it("rebasculer en chaîne pendant les fondus garde l'invariant : Σ gains = 1 à amplitude constante", async () => {
    const out = ch0(
      await render(0.5, (ctx, at) => {
        const one = dc(ctx);
        const selector = createProgramSelector(ctx);
        for (const id of ["fra", "qaa", "qad"]) selector.add(id, one, "ch1");
        selector.output.connect(ctx.destination);
        at(Q(120), () => selector.select("qaa"));
        at(Q(123), () => selector.select("qad"));
        at(Q(125), () => selector.select("fra"));
        at(Q(131), () => selector.select("qaa"));
      }),
      0,
    );
    let drift = 0;
    for (const v of out) drift = Math.max(drift, Math.abs(v - 1));
    expect(drift).toBeLessThan(1e-5);
  });

  it("le doigt reste sur la flèche : 30 bascules plus rapides que le fondu, sans erreur ni clic, et la dernière gagne", async () => {
    const tones3 = [HZ.a, HZ.b, HZ.c].map((hz) => sine(hz, -20, 0.6, SR));
    const ids = ["a", "b", "c"];
    const errors: unknown[] = [];
    const [music, levels] = await Promise.all([
      render(0.6, (ctx, at) => {
        const selector = createProgramSelector(ctx);
        tones3.forEach((t, i) => selector.add(ids[i] ?? "", player(ctx, t)));
        selector.output.connect(ctx.destination);
        // Une bascule tous les 3 quanta (8 ms) : cinq par fondu de 40 ms.
        for (let k = 0; k < 30; k++)
          at(Q(60 + 3 * k), () => {
            try {
              selector.select(ids[(k + 1) % 3] ?? "");
            } catch (e) {
              errors.push(e);
            }
          });
      }).then((x) => ch0(x, 0)),
      // Même rafale sur des constantes : la sortie montre les gains eux-mêmes.
      render(0.6, (ctx, at) => {
        const selector = createProgramSelector(ctx);
        [1, -1, 0.5].forEach((v, i) => selector.add(ids[i] ?? "", dc(ctx, v)));
        selector.output.connect(ctx.destination);
        for (let k = 0; k < 30; k++)
          at(Q(60 + 3 * k), () => selector.select(ids[(k + 1) % 3] ?? ""));
      }).then((x) => ch0(x, 0)),
    ]);
    expect(errors).toEqual([]);
    // Pente la plus forte : (π/2)/1 920 par gain ; trois gains, |v| ≤ 1.
    expect(maxJump(levels)).toBeLessThan(0.005);
    // 30 bascules à partir de a : la dernière est sur a (30 mod 3 = 0).
    const from = Math.round((Q(60 + 3 * 29) + 0.06) * SR);
    expect(
      maxDifference(
        music.subarray(from),
        tones3[0]?.subarray(from) ?? new Float32Array(),
      ),
    ).toBe(0);
  });

  it("retirer le programme écouté en plein fondu : la sortie s'éteint sans clic, et repart", async () => {
    const seen: (string | null)[] = [];
    const out = ch0(
      await render(0.6, (ctx, at) => {
        const selector = createProgramSelector(ctx);
        selector.add("a", dc(ctx));
        selector.add("b", dc(ctx, 0.5));
        selector.output.connect(ctx.destination);
        at(Q(120), () => selector.select("b"));
        at(Q(124), () => selector.remove("b"));
        at(Q(170), () => {
          seen.push(selector.selected);
          selector.select("a");
        });
      }),
      0,
    );
    expect(seen).toEqual([null]);
    expect(maxJump(out)).toBeLessThan(0.002);
    expect(out[Math.round((Q(124) + 0.05) * SR)]).toBe(0);
    expect(out[Math.round(0.55 * SR)]).toBe(1);
  });

  it("un programme mono (audiodescription) : le vumètre montre les deux côtés, comme l'oreille l'entend", async () => {
    const level = silentStereo();
    let left = Number.NaN;
    await render(0.4, (ctx, at) => {
      const tone = sine(HZ.a, -20, 0.4, SR);
      const buffer = ctx.createBuffer(1, tone.length, SR);
      buffer.getChannelData(0).set(tone);
      const mono = ctx.createBufferSource();
      mono.buffer = buffer;
      mono.start();
      const monitor = createMonitor(ctx, [
        { id: "ad", label: "AD", node: mono },
      ]);
      monitor.output.connect(ctx.destination);
      at(Q(120), () => {
        monitor.read("ad", level);
        left = level.left.peak;
      });
    });
    expect(left).toBeCloseTo(-20, 0);
    expect(level.right.peak).toBeCloseTo(-20, 0);
  });

  it("un même nœud sous deux noms : en retirer un ne coupe pas l'autre", async () => {
    const out = ch0(
      await render(0.4, (ctx, at) => {
        const one = dc(ctx);
        const selector = createProgramSelector(ctx);
        selector.add("direct", one);
        selector.add("copie", one);
        selector.output.connect(ctx.destination);
        at(Q(60), () => selector.remove("copie"));
      }),
      0,
    );
    expect(Math.min(...out)).toBe(1);
    expect(Math.max(...out)).toBe(1);
  });
});
