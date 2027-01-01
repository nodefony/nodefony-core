/*
 * Les SORTIES de la console (ADR `0034-media-contrat.md`, D25, étape 1) : le modèle
 * de sortie (`IConsoleOutput` : source, format, retard, fader et mute en
 * fondu, mesure, destination), la sortie PROGRAMME (le master vers la sortie
 * du contexte) et les sorties en flux portées dessus. Les critères de D6
 * (sorties en flux, mix-minus) restent dans `clientMediaRender.test.ts`.
 * Étape 2, en fin de fichier : la sortie BINAURALE (le casque de la régie par
 * enceintes virtuelles).
 *
 * Rendu réel sous Node (`node-web-audio-api`). Le temps réel est simulé
 * comme dans `clientMediaSpatialConsole.test.ts` : la console se croit en
 * temps réel, ses minuteurs sont tenus à la main, à l'heure du RENDU.
 */
import { AudioWorkletNode, OfflineAudioContext } from "node-web-audio-api";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  HEADPHONE_BUS_CHANNELS,
  HEADPHONE_DIRECT,
  SPEAKER_LAYOUTS,
  SpatialError,
  sphericalHarmonics,
} from "../src/model/spatial";
import type {
  ISpeaker,
  ListeningMode,
  SpeakerLayoutName,
} from "../src/model/spatial";
import { silentStereo } from "../src/web/engine/taps/LevelTap";
import {
  MONITOR_SOURCE,
  OUTPUT_DELAY_MAX_MS,
  createConsole,
} from "../src/web/console/Console";
import type {
  IBinauralOutput,
  IConsole,
  IConsoleChannel,
  IConsoleOutput,
  OutputSpec,
} from "../src/web/console/Console";
import {
  MediaGraphError,
  createAudioGraph,
} from "../src/web/engine/AudioGraph";
import type { IAudioGraph } from "../src/web/engine/AudioGraph";
import {
  createBinauralDecoder,
  createVirtualSpeakers,
} from "../src/web/spatial/Binaural";
import { consolePlacement } from "../src/web/spatial/ConsolePlacement";
import { KU100 } from "../src/web/spatial/ku100";
import {
  maxDifference,
  maxStep,
  noise,
  sine,
} from "../src/web/testing/signals";
import { renderChannels, renderScene } from "./offlineRender";
import type { At } from "./offlineRender";

vi.setConfig({ testTimeout: 60_000 });

const SR = 48_000;
const STREAM = { kind: "stream" } as const;
const CONTEXT = { kind: "context" } as const;
/** Le mix « inchangé » : à un arrondi flottant près (cf clientMediaRender). */
const SAME_MIX = 1e-7;
/**
 * Le même signal après une ligne à retard : le retard est un nombre entier
 * d'échantillons, mais `delayTime` est un flottant simple (10 ms × 48 kHz
 * = 479,99998) ; la ligne interpole sur ce reste, à 3·10⁻⁷ près pour une
 * raie de 1 kHz à −20 dBFS.
 */
const DELAYED = 1e-6;
/** Les rampes de départ (τ = 10 ms) sont finies : e⁻²⁵. */
const SETTLED = 0.25;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

// ── Mesures (pures) ──

const db = (x: number): number => (x > 0 ? 20 * Math.log10(x) : -Infinity);
const EMPTY = new Float32Array(0);
const ch = (x: Float32Array[], c: number): Float32Array => x[c] ?? EMPTY;
const cut = (
  a: Float32Array,
  t0: number,
  t1: number,
  shift = 0,
): Float32Array =>
  a.subarray(Math.round(t0 * SR) + shift, Math.round(t1 * SR) + shift);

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

/** Plus grande crête entre `t0` et `t1`. */
function peakIn(x: Float32Array, t0: number, t1: number): number {
  let p = 0;
  for (let i = Math.round(t0 * SR); i < Math.round(t1 * SR); i++)
    p = Math.max(p, Math.abs(x[i] ?? 0));
  return p;
}

/** Plus grande dérivée seconde après `from` s : une discontinuité s'y voit. */
function curve(a: Float32Array, from = 0.15): number {
  let m = 0;
  for (let i = Math.round(from * SR) + 2; i < a.length; i++)
    m = Math.max(
      m,
      Math.abs((a[i] ?? 0) - 2 * (a[i - 1] ?? 0) + (a[i - 2] ?? 0)),
    );
  return m;
}

/** Le code du refus levé par `act` ; « accepté » s'il ne lève pas. */
function faultOf(act: () => unknown): string {
  try {
    act();
    return "accepté";
  } catch (e) {
    return e instanceof MediaGraphError ? e.reason : `autre : ${String(e)}`;
  }
}

/** Le code du refus d'une promesse ; « accepté » si elle tient. */
async function rejection(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "accepté";
  } catch (e) {
    return e instanceof MediaGraphError ? e.reason : `autre : ${String(e)}`;
  }
}

// ── Rendu ──

/** Un tampon stéréo (le même à gauche et à droite) lu dès t = 0. */
function player(ctx: BaseAudioContext, tone: Float32Array): AudioNode {
  const buffer = ctx.createBuffer(2, tone.length, SR);
  buffer.getChannelData(0).set(tone);
  buffer.getChannelData(1).set(tone);
  const node = ctx.createBufferSource();
  node.buffer = buffer;
  node.start();
  return node;
}

/** Les minuteurs de la console, tenus à la main, à l'heure du RENDU. */
interface IClock {
  capture<T>(act: () => T): T;
  /** Lance ceux qui sont dus (`all` : aussi tous ceux qui attendent). */
  flush(all?: boolean): void;
  pending(): number;
}

function makeClock(ctx: BaseAudioContext): IClock {
  const queue: { id: number; due: number; fn: () => void }[] = [];
  let ids = 0;
  // Pendant un geste, le rendu hors ligne est suspendu : la console doit y
  // lire un contexte qui tourne, comme en temps réel.
  Object.defineProperty(ctx, "state", {
    configurable: true,
    get: () => "running",
  });
  const capture = <T>(act: () => T): T => {
    const real = globalThis.setTimeout;
    const realClear = globalThis.clearTimeout;
    vi.stubGlobal("setTimeout", (fn: () => void, ms = 0) => {
      queue.push({ id: ++ids, due: ctx.currentTime + ms / 1000, fn });
      return ids;
    });
    // Un minuteur annulé ne sonne pas, comme sur le mur.
    vi.stubGlobal("clearTimeout", (id: unknown) => {
      const at = queue.findIndex((q) => q.id === id);
      if (at >= 0) queue.splice(at, 1);
    });
    try {
      return act();
    } finally {
      vi.stubGlobal("setTimeout", real);
      vi.stubGlobal("clearTimeout", realClear);
    }
  };
  return {
    capture,
    flush(all = false) {
      const late = new Set(all ? queue : []);
      for (;;) {
        queue.sort((a, b) => a.due - b.due);
        const next = queue.find(
          (q) => late.has(q) || q.due <= ctx.currentTime + 1e-9,
        );
        if (next === undefined) return;
        queue.splice(queue.indexOf(next), 1);
        capture(next.fn);
      }
    },
    pending: () => queue.length,
  };
}

/**
 * Fait `make` sous un `AudioContext` qui EST l'`OfflineAudioContext` : la
 * console créée là se croit en temps réel. Le global est rendu aussitôt.
 */
function asRealtime<R>(make: () => R): R {
  const had = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
  Object.defineProperty(globalThis, "AudioContext", {
    value: OfflineAudioContext,
    configurable: true,
    writable: true,
  });
  try {
    return make();
  } finally {
    if (had === undefined) Reflect.deleteProperty(globalThis, "AudioContext");
    else Object.defineProperty(globalThis, "AudioContext", had);
  }
}

interface ISceneOptions {
  channels?: number;
  /** La console se croit en temps réel (ses minuteurs existent). */
  live?: boolean;
  /** Le graphe aussi : ses câbles fondus sont retirés par minuteur. */
  liveGraph?: boolean;
  /** Console spatialisée (`listen`). */
  spatial?: boolean;
  /**
   * Le contexte « fabrique des flux » : un `GainNode` tient lieu de
   * `MediaStreamAudioDestinationNode` (ce paquet n'en a pas hors temps
   * réel), et se mesure — c'est ce qui PART dans le flux.
   */
  sinks?: boolean;
}

interface IScene {
  ctx: OfflineAudioContext;
  graph: IAudioGraph;
  desk: IConsole;
  clock: IClock;
  /** Une musique à 1 kHz, −20 dBFS. */
  a: IConsoleChannel;
  /** Les faux flux, dans l'ordre de leur création. */
  sinks: AudioNode[];
  /** Dérive un nœud stéréo vers les canaux 2 et 3 du rendu. */
  capture(node: AudioNode): void;
}

function open(seconds: number, options: ISceneOptions = {}): IScene {
  const ctx = new OfflineAudioContext(
    options.channels ?? 4,
    Math.round(SR * seconds),
    SR,
  );
  const sinks: AudioNode[] = [];
  if (options.sinks === true)
    Object.defineProperty(ctx, "createMediaStreamDestination", {
      value: () => {
        const sink = ctx.createGain();
        Object.defineProperty(sink, "stream", { value: null });
        sinks.push(sink);
        return sink;
      },
    });
  if (options.liveGraph === true)
    Object.defineProperty(ctx, "createMediaStreamSource", {
      value: () => {
        throw new Error("pas de flux dans ce banc");
      },
    });
  const clock = makeClock(ctx);
  const graph = createAudioGraph(ctx);
  const make = (): IConsole =>
    createConsole(
      graph,
      options.spatial === true ? { spatial: consolePlacement } : {},
    );
  const desk = options.live === true ? asRealtime(make) : make();
  const a = desk.addChannel("a", {
    node: player(ctx, sine(1000, -20, seconds, SR)),
    kind: "music",
  });
  return {
    ctx,
    graph,
    desk,
    clock,
    a,
    sinks,
    capture(node) {
      const split = ctx.createChannelSplitter(2);
      const merge = ctx.createChannelMerger(options.channels ?? 4);
      node.connect(split);
      split.connect(merge, 0, 2);
      split.connect(merge, 1, 3);
      merge.connect(ctx.destination);
    },
  };
}

/** Rend une scène ; ses gestes (`at`) posent leurs minuteurs dans son horloge. */
function render(
  seconds: number,
  options: ISceneOptions,
  build: (scene: IScene, at: At) => void | Promise<void>,
): Promise<Float32Array[]> {
  return renderScene(async (at) => {
    const scene = open(seconds, options);
    const timed: At = (t, act) => {
      at(t, () => scene.clock.capture(act));
    };
    await scene.clock.capture(() => build(scene, timed));
    return scene.ctx;
  });
}

/** Les nœuds qu'a rendus une fabrique espionnée du contexte. */
const made = <N extends AudioNode>(spy: {
  mock: { results: { type: string; value: N }[] };
}): N[] =>
  spy.mock.results.flatMap((r) => (r.type === "return" ? [r.value] : []));

const LIVE_STREAM: ISceneOptions = { live: true, sinks: true };
/** Une sortie en flux stéréo du master, mesurée à son flux (canaux 2 et 3). */
const recOf = (s: IScene, delayMs?: number): IConsoleOutput => {
  const out = s.desk.addOutput("rec", {
    source: "master",
    destination: STREAM,
    format: "stereo",
    ...(delayMs === undefined ? {} : { delayMs }),
  });
  const sink = s.sinks.at(-1);
  if (sink === undefined) throw new Error("pas de flux : option sinks");
  s.capture(sink);
  return out;
};

describe("sorties (D25) — le modèle et ses refus codés", () => {
  it("une sortie en flux dit ce qu'elle est ; un mix-minus aussi, par addOutput comme par createMixMinus", () => {
    const { desk } = open(0.1);
    desk.addAux("x1");
    const rec = desk.addOutput("rec", {
      source: "master",
      destination: STREAM,
    });
    expect(rec).toMatchObject({
      id: "rec",
      label: "rec",
      source: "master",
      destination: { kind: "stream" },
      format: "mono",
      channels: 1,
      delayMs: 0,
      faderDb: 0,
      muted: false,
      stream: null,
      meter: null,
    });
    const aux = desk.addOutput("retour", {
      source: "x1",
      destination: STREAM,
      format: "stereo",
      label: "Retour",
      delayMs: 12.5,
    });
    expect(aux).toMatchObject({
      label: "Retour",
      format: "stereo",
      channels: 2,
      delayMs: 12.5,
    });
    const mm = desk.addOutput("mm", {
      source: { from: "master", exclude: ["a"] },
      destination: STREAM,
    });
    expect(mm.source).toEqual({ from: "master", exclude: ["a"] });
    expect("members" in mm && mm.members).toEqual([]);
    const mm2 = desk.createMixMinus(
      "mm2",
      { from: "master", exclude: [] },
      { format: "stereo", delayMs: 5 },
    );
    expect(mm2.members).toEqual(["a"]);
    expect(mm2).toMatchObject({ format: "stereo", delayMs: 5 });
    mm2.exclude(["a"]);
    expect(mm2.source).toEqual({ from: "master", exclude: ["a"] });
    expect(desk.outputs.map((o) => o.id)).toEqual([
      "rec",
      "retour",
      "mm",
      "mm2",
    ]);
    // La liste rend l'objet du mix-minus lui-même.
    expect(desk.outputs[3]).toBe(mm2);
    rec.fader(-6);
    rec.mute(true);
    expect(rec.faderDb).toBe(-6);
    expect(rec.muted).toBe(true);
  });

  it("refus codés : bus inconnu, identifiant pris, retard hors bornes, format ou destination hors du possible", () => {
    const { desk } = open(0.1);
    desk.addAux("x1");
    const stream = (extra: object): unknown =>
      Reflect.apply(desk.addOutput, desk, [
        "x",
        { source: "master", destination: STREAM, ...extra },
      ]);
    expect(faultOf(() => stream({ source: "nulle-part" }))).toBe("unknown");
    expect(
      faultOf(() => stream({ source: { from: "nulle-part", exclude: [] } })),
    ).toBe("unknown");
    for (const delayMs of [
      -1,
      OUTPUT_DELAY_MAX_MS + 1,
      Number.NaN,
      Infinity,
      "5",
    ])
      expect(
        faultOf(() => stream({ delayMs })),
        String(delayMs),
      ).toBe("unsupported");
    for (const format of ["5.1", "7.1", "binaural", 6])
      expect(
        faultOf(() => stream({ format })),
        String(format),
      ).toBe("unsupported");
    expect(faultOf(() => stream({ destination: { kind: "device" } }))).toBe(
      "unsupported",
    );
    // Aucun refus n'a rien laissé : ni sortie, ni bus.
    expect(desk.outputs).toHaveLength(0);
    expect(desk.graph.buses.map((b) => b.id)).not.toContain("x");
    desk.addOutput("x", { source: "master", destination: STREAM });
    expect(faultOf(() => stream({}))).toBe("duplicate");
    const out = desk.outputs[0];
    expect(faultOf(() => out?.delay(-0.5))).toBe("unsupported");
    expect(faultOf(() => out?.delay(1000.5))).toBe("unsupported");
    expect(out?.delayMs).toBe(0);
    // Le programme : le master seul, une seule fois, sous un nom libre.
    const program = (id: string, source: string): unknown =>
      Reflect.apply(desk.addOutput, desk, [
        id,
        { source, destination: CONTEXT },
      ]);
    expect(faultOf(() => program("pgm", "x1"))).toBe("unsupported");
    expect(faultOf(() => program("x", "master"))).toBe("duplicate");
    expect(faultOf(() => program("a", "master"))).toBe("duplicate");
    expect(faultOf(() => program("master", "master"))).toBe("duplicate");
    expect(
      faultOf(() =>
        Reflect.apply(desk.addOutput, desk, [
          "pgm",
          { source: "master", destination: CONTEXT, delayMs: 2000 },
        ]),
      ),
    ).toBe("unsupported");
    expect(faultOf(() => program("pgm", "master"))).toBe("accepté");
    expect(faultOf(() => program("pgm2", "master"))).toBe("unsupported");
    // Retirée, la place est libre.
    desk.removeOutput("pgm");
    expect(faultOf(() => program("pgm2", "master"))).toBe("accepté");
  });
});

describe("sorties (D25) — une sortie en flux : retard, fader, mute", () => {
  it("sans retard : aucun DelayNode ; avec : un seul, et le flux est le bus décalé d'un nombre entier d'échantillons", async () => {
    let lines = -1;
    const x = await render(0.5, { sinks: true }, (s) => {
      const create = vi.spyOn(s.ctx, "createDelay");
      s.desk.addOutput("sec", { source: "master", destination: STREAM });
      expect(create).not.toHaveBeenCalled();
      const out = recOf(s, 10);
      expect(out.delayMs).toBe(10);
      lines = create.mock.calls.length;
    });
    expect(lines).toBe(1);
    // 10 ms à 48 kHz : 480 échantillons.
    expect(
      maxDifference(
        cut(ch(x, 2), SETTLED, 0.45, 480),
        cut(ch(x, 0), SETTLED, 0.45),
      ),
    ).toBeLessThan(DELAYED);
    // Avant le retard, rien ne sort : la ligne est vide.
    expect(peakIn(ch(x, 2), 0, 0.0099)).toBe(0);
  });

  it("hors ligne, le retard se pose d'un coup ; remis à 0, la ligne est retirée", () => {
    const s = open(0.1, { sinks: true });
    const create = vi.spyOn(s.ctx, "createDelay");
    const out = recOf(s);
    const point = out.output;
    out.delay(20);
    expect(out.delayMs).toBe(20);
    // Le point de sortie est stable : le même nœud, avec ou sans ligne.
    expect(out.output).toBe(point);
    const [line] = made(create);
    if (line === undefined) throw new Error("aucune ligne à retard");
    const cutLine = vi.spyOn(line, "disconnect");
    out.delay(0);
    expect(out.output).toBe(point);
    expect(cutLine).toHaveBeenCalled();
    expect(create).toHaveBeenCalledTimes(1);
  });

  /**
   * Le flux après un changement de retard à 0,3 s, et le même sans geste.
   * Les minuteurs de la console sont lancés à l'heure (toutes les 10 ms du
   * rendu), ou tous ensemble à `lateAt` : un minuteur du mur en retard.
   */
  const change = async (
    from: number,
    to: number,
    lateAt: number | null,
    options: ISceneOptions = LIVE_STREAM,
  ): Promise<{ x: Float32Array; ref: Float32Array }> => {
    const ref = await render(1.3, options, (s) => {
      recOf(s);
    });
    const x = await render(1.3, options, (s, at) => {
      const out = recOf(s, from);
      at(0.3, () => {
        out.delay(to);
      });
      const flush = (): void => {
        s.clock.flush();
      };
      if (lateAt !== null) at(lateAt, flush);
      else for (let k = 31; k <= 95; k++) at(k / 100, flush);
    });
    return { x: ch(x, 2), ref: ch(ref, 2) };
  };

  it.each([
    ["0 → 50 ms", 0, 50, null],
    ["50 → 0 ms", 50, 0, null],
    ["50 → 20 ms", 50, 20, null],
    ["500 → 20 ms", 500, 20, null],
    ["0 → 50 ms, minuteur en retard de 0,3 s", 0, 50, 0.7],
    ["50 → 0 ms, minuteur en retard de 0,3 s", 50, 0, 0.75],
  ] as const)(
    "en temps réel, %s : aucun clic (D5), puis le flux est le bus au nouveau retard",
    async (_, from, to, lateAt) => {
      const { x, ref } = await change(from, to, lateAt);
      expect(curve(x) / curve(ref)).toBeLessThanOrEqual(2);
      expect(
        maxDifference(
          cut(x, 1.05, 1.2, Math.round((to / 1000) * SR)),
          cut(ref, 1.05, 1.2),
        ),
      ).toBeLessThan(to === 0 ? SAME_MIX : DELAYED);
      // Le flux s'est tu avant que la ligne soit changée (bus tenu coupé,
      // ancienne ligne vidée) : 8 τ, puis l'ancien retard.
      const posed = lateAt ?? 0.3 + 0.08 + from / 1000;
      expect(db(peakIn(x, posed - 0.008, posed - 0.001))).toBeLessThan(-80);
    },
  );

  it("TÉMOIN : le même retard posé sans tenir le bus coupé (console hors ligne) claque", async () => {
    const { x, ref } = await change(0, 50, null, { sinks: true });
    expect(curve(x) / curve(ref)).toBeGreaterThan(5);
  });

  it("plusieurs réglages pendant le changement : le dernier vaut, une seule ligne est posée", async () => {
    let lines = -1;
    const ref = await render(1.1, LIVE_STREAM, (s) => {
      recOf(s);
    });
    const x = await render(1.1, LIVE_STREAM, (s, at) => {
      const create = vi.spyOn(s.ctx, "createDelay");
      const out = recOf(s);
      at(0.3, () => {
        out.delay(100);
        out.delay(500);
      });
      at(0.33, () => {
        out.delay(30);
        expect(out.delayMs).toBe(30);
      });
      at(0.45, () => {
        s.clock.flush();
        lines = create.mock.calls.length;
        expect(s.clock.pending()).toBe(0);
      });
    });
    expect(lines).toBe(1);
    expect(curve(ch(x, 2)) / curve(ch(ref, 2))).toBeLessThanOrEqual(2);
    expect(
      maxDifference(
        cut(ch(x, 2), 0.7, 1.05, 0.03 * SR),
        cut(ch(ref, 2), 0.7, 1.05),
      ),
    ).toBeLessThan(DELAYED);
  });

  it("le mute demandé pendant le changement vaut à sa fin, jamais avant ; fader et mute en fondu", async () => {
    const ref = await render(1.1, LIVE_STREAM, (s) => {
      recOf(s);
    });
    const x = await render(1.1, LIVE_STREAM, (s, at) => {
      const out = recOf(s);
      out.mute(true);
      at(0.3, () => {
        out.delay(20);
      });
      // Rouverte pendant que le bus est tenu coupé : rien ne sort d'ici la fin.
      at(0.32, () => {
        out.mute(false);
        expect(out.muted).toBe(false);
      });
      at(0.4, () => {
        s.clock.flush();
      });
      at(0.7, () => {
        out.fader(-6);
      });
      at(0.9, () => {
        out.mute(true);
      });
    });
    const out = ch(x, 2);
    expect(db(peakIn(out, 0.1, 0.4))).toBeLessThan(-80);
    expect(ampIn(out, 1000, 0.55, 0.69)).toBeCloseTo(-20, 1);
    expect(ampIn(out, 1000, 0.8, 0.9)).toBeCloseTo(-26, 1);
    expect(db(peakIn(out, 1.05, 1.1))).toBeLessThan(-80);
    expect(curve(out) / curve(ch(ref, 2))).toBeLessThanOrEqual(2);
  });

  it("retirée, une sortie se démonte en entier : bus, ligne, mesure débranchés, rendez-vous sans effet", async () => {
    const s = open(0.1, LIVE_STREAM);
    const gains = vi.spyOn(s.ctx, "createGain");
    const delays = vi.spyOn(s.ctx, "createDelay");
    const splitters = vi.spyOn(s.ctx, "createChannelSplitter");
    const before = gains.mock.calls.length;
    const out = s.clock.capture(() =>
      s.desk.createMixMinus(
        "mm",
        { from: "master", exclude: [] },
        { delayMs: 20 },
      ),
    );
    const meter = await out.openMeter({ loudness: false });
    expect(out.meter).toBe(meter);
    // Le bus (somme, mute), le faux flux, l'envoi de la tranche, l'entrée de la mesure.
    const nodes = [
      ...made(gains).slice(before),
      ...made(delays),
      ...made(splitters),
    ];
    expect(made(delays)).toHaveLength(1);
    expect(nodes.length).toBeGreaterThanOrEqual(7);
    const cuts = nodes.map((n) => vi.spyOn(n, "disconnect"));
    // Un changement de retard en cours : son rendez-vous attend.
    s.clock.capture(() => {
      out.delay(40);
    });
    expect(s.clock.pending()).toBe(1);
    s.clock.capture(() => {
      s.desk.removeOutput("mm");
    });
    for (const c of cuts) expect(c).toHaveBeenCalled();
    expect(out.meter).toBeNull();
    expect(s.desk.outputs).toHaveLength(0);
    expect(s.graph.buses.map((b) => b.id)).not.toContain("mm");
    expect(s.graph.dump().edges.filter((e) => e.to === "mm")).toHaveLength(0);
    // Le rendez-vous du retard, dû ou pas : il ne pose rien et ne se réarme pas.
    s.clock.flush(true);
    expect(s.clock.pending()).toBe(0);
    expect(made(delays)).toHaveLength(1);
    // Retirée, elle ne se règle plus et ne se mesure plus.
    out.delay(60);
    expect(s.clock.pending()).toBe(0);
    expect(made(delays)).toHaveLength(1);
    expect(await rejection(out.openMeter({ loudness: false }))).toBe("unknown");
    // La console rendue ne laisse aucun câble.
    s.desk.dispose();
    expect(s.graph.dump().edges).toHaveLength(0);
  });
});

describe("sorties (D25) — la sortie PROGRAMME : le master vers la sortie du contexte", () => {
  const program = (s: IScene, delayMs?: number): IConsoleOutput =>
    s.desk.addOutput("pgm", {
      source: "master",
      destination: CONTEXT,
      label: "Programme",
      ...(delayMs === undefined ? {} : { delayMs }),
    });

  it("sans retard, à 0 dB : aucun nœud de plus, et les haut-parleurs reçoivent le master bit pour bit", async () => {
    const ref = await render(0.4, {}, () => undefined);
    let nodes = -1;
    const x = await render(0.4, {}, (s) => {
      const spies = (
        [
          "createGain",
          "createDelay",
          "createChannelSplitter",
          "createAnalyser",
        ] as const
      ).map((f) => vi.spyOn(s.ctx, f));
      const pgm = program(s);
      pgm.fader(0);
      pgm.mute(false);
      nodes = spies.reduce((n, spy) => n + spy.mock.calls.length, 0);
      expect(pgm).toMatchObject({
        id: "pgm",
        label: "Programme",
        source: "master",
        destination: { kind: "context" },
        format: "stereo",
        channels: 2,
        delayMs: 0,
        stream: null,
        meter: null,
      });
      // Le point de sortie : un seul nœud, posé à la première lecture.
      const gains = vi.spyOn(s.ctx, "createGain");
      const point = pgm.output;
      expect(pgm.output).toBe(point);
      expect(gains).toHaveBeenCalledTimes(1);
    });
    expect(nodes).toBe(0);
    for (const c of [0, 1]) expect(maxDifference(ch(x, c), ch(ref, c))).toBe(0);
  });

  it("fader et mute du programme : en fondu (D5), sur les haut-parleurs ; retirée, le master revient à 0 dB", async () => {
    const ref = await render(1.4, {}, () => undefined);
    const x = await render(1.4, {}, (s, at) => {
      const pgm = program(s);
      at(0.3, () => {
        pgm.fader(-6);
      });
      at(0.6, () => {
        pgm.mute(true);
      });
      at(0.8, () => {
        pgm.mute(false);
      });
      at(1.1, () => {
        s.desk.removeOutput("pgm");
      });
    });
    const out = ch(x, 0);
    expect(ampIn(out, 1000, 0.2, 0.3)).toBeCloseTo(-20, 1);
    expect(ampIn(out, 1000, 0.45, 0.6)).toBeCloseTo(-26, 1);
    expect(db(peakIn(out, 0.75, 0.8))).toBeLessThan(-80);
    expect(ampIn(out, 1000, 0.95, 1.1)).toBeCloseTo(-26, 1);
    expect(ampIn(out, 1000, 1.25, 1.4)).toBeCloseTo(-20, 1);
    expect(curve(out) / curve(ch(ref, 0))).toBeLessThanOrEqual(2);
  });

  it("un solo sur les haut-parleurs remplace le programme, qui revient à SON niveau ; solo à part, il reste", async () => {
    const x = await render(1.1, {}, (s, at) => {
      const pgm = program(s);
      pgm.fader(-6);
      s.a.fader(-12);
      at(0.3, () => {
        s.a.solo(true);
      });
      at(0.6, () => {
        s.a.solo(false);
      });
      at(0.8, () => {
        s.desk.setSoloRoute("separate");
        s.a.solo(true);
      });
    });
    const out = ch(x, 0);
    // Le master : −20 − 12 (fader de la tranche) − 6 (programme) ; le PFL : −20.
    expect(ampIn(out, 1000, 0.15, 0.3)).toBeCloseTo(-38, 1);
    expect(ampIn(out, 1000, 0.45, 0.6)).toBeCloseTo(-20, 1);
    expect(ampIn(out, 1000, 0.72, 0.8)).toBeCloseTo(-38, 1);
    expect(ampIn(out, 1000, 0.95, 1.1)).toBeCloseTo(-38, 1);
  });

  it("retard posé à la création : une ligne, et les haut-parleurs reçoivent le master décalé d'autant", async () => {
    const ref = await render(0.6, {}, () => undefined);
    let lines = -1;
    const x = await render(0.6, {}, (s) => {
      const create = vi.spyOn(s.ctx, "createDelay");
      const pgm = program(s, 10);
      lines = create.mock.calls.length;
      expect(pgm.output).not.toBe(s.desk.masterOutput);
    });
    expect(lines).toBe(1);
    for (const c of [0, 1])
      expect(
        maxDifference(
          cut(ch(x, c), 0.35, 0.55, 480),
          cut(ch(ref, c), 0.35, 0.55),
        ),
      ).toBeLessThan(DELAYED);
  });

  it("changer le retard du programme : fondu croisé des câbles, aucun clic, puis le master au nouveau retard", async () => {
    const ref = await render(1.4, {}, () => undefined);
    const x = await render(1.4, {}, (s, at) => {
      const pgm = program(s);
      at(0.3, () => {
        pgm.delay(40);
      });
      at(0.7, () => {
        pgm.delay(15);
      });
      at(1.0, () => {
        pgm.delay(0);
      });
    });
    const out = ch(x, 0);
    expect(curve(out) / curve(ch(ref, 0))).toBeLessThanOrEqual(2);
    const shifted = (t0: number, t1: number, ms: number): number =>
      maxDifference(
        cut(out, t0, t1, Math.round((ms / 1000) * SR)),
        cut(ch(ref, 0), t0, t1),
      );
    expect(shifted(0.6, 0.65, 40)).toBeLessThan(DELAYED);
    expect(shifted(0.95, 0.98, 15)).toBeLessThan(DELAYED);
    expect(shifted(1.3, 1.39, 0)).toBeLessThan(SAME_MIX);
    // La ligne neuve est vide : le nouveau câble ne monte qu'une fois pleine.
    expect(ampIn(out, 1000, 0.31, 0.34)).toBeLessThan(-22);
  });

  it("le programme suit le mode d'écoute : format, canaux, et le même retard après listen (7.1, casque)", async () => {
    const modes: [ListeningMode, string, number][] = [
      [{ mode: "speakers", layout: "7.1" }, "7.1", 8],
      [{ mode: "binaural" }, "binaural", 2],
    ];
    for (const [mode, format, channels] of modes) {
      const scene = (delayMs: number | null, first: boolean) =>
        render(1, { channels: 8, spatial: true }, (s, at) => {
          s.a.place({ azimuth: 40 });
          const add = (): void => {
            if (delayMs === null) return;
            const pgm = program(s, delayMs);
            if (!first) return;
            expect(pgm.format).toBe("stereo");
          };
          if (first) add();
          at(0.2, () => {
            s.desk.listen(mode, { decoder: KU100 });
            if (!first) add();
          });
          at(0.9, () => {
            const pgm = s.desk.outputs[0];
            if (pgm === undefined) return;
            expect(pgm.format).toBe(format);
            expect(pgm.channels).toBe(channels);
          });
        });
      const ref = await scene(null, true);
      for (const first of [true, false]) {
        const x = await scene(20, first);
        for (let c = 0; c < 8; c++)
          expect(
            maxDifference(
              cut(ch(x, c), 0.7, 0.95, 960),
              cut(ch(ref, c), 0.7, 0.95),
            ),
            `${format} canal ${String(c)} ${first ? "avant" : "après"} listen`,
          ).toBeLessThan(1e-6);
      }
      // Le mode porte du son : la comparaison ne compare pas deux silences.
      expect(
        db(Math.max(...ref.map((c) => peakIn(c, 0.7, 0.95)))),
      ).toBeGreaterThan(-40);
    }
  });

  it("retirée ou réglée, la sortie programme rend ses lignes à retard ; la console rendue ne laisse aucun câble", () => {
    const s = open(0.1, { live: true, liveGraph: true });
    const delays = vi.spyOn(s.ctx, "createDelay");
    const feed = vi.spyOn(s.desk.master.output, "disconnect");
    const toSpeakers = (): string[] =>
      s.graph
        .dump()
        .edges.filter((e) => e.to === "speakers")
        .map((e) => e.from);
    const pgm = s.clock.capture(() => program(s, 30));
    const [first] = made(delays);
    if (first === undefined) throw new Error("aucune ligne à retard");
    const cutFirst = vi.spyOn(first, "disconnect");
    s.clock.capture(() => {
      pgm.delay(60);
    });
    const second = made(delays)[1];
    if (second === undefined) throw new Error("pas de seconde ligne");
    const cutSecond = vi.spyOn(second, "disconnect");
    s.clock.flush(true);
    // L'ancienne ligne : débranchée du master, et son câble retiré du graphe.
    expect(feed).toHaveBeenCalledWith(first);
    expect(cutFirst).toHaveBeenCalled();
    expect(toSpeakers()).toHaveLength(1);
    expect(toSpeakers()[0]).toMatch(/^pgm:retard/);
    s.clock.capture(() => {
      s.desk.removeOutput("pgm");
    });
    s.clock.flush(true);
    expect(feed).toHaveBeenCalledWith(second);
    expect(cutSecond).toHaveBeenCalled();
    expect(toSpeakers()).toEqual(["master"]);
    expect(made(delays)).toHaveLength(2);
    expect(s.clock.pending()).toBe(0);
    // Avec une ligne en service : la console rendue la retire tout de suite.
    const again = s.clock.capture(() => program(s, 30));
    const third = made(delays)[2];
    if (third === undefined) throw new Error("pas de troisième ligne");
    const cutThird = vi.spyOn(third, "disconnect");
    expect(again.delayMs).toBe(30);
    s.clock.capture(() => {
      s.desk.dispose();
    });
    expect(feed).toHaveBeenCalledWith(third);
    expect(cutThird).toHaveBeenCalled();
    expect(s.graph.dump().edges).toHaveLength(0);
  });
});

describe("sorties (D25) — mémoire : brancher et débrancher, 200 fois", () => {
  it("200 cycles (flux retardé et mesuré, mix-minus, programme retardé) : chaque nœud est débranché, aucun câble, bus, minuteur ni écouteur ne reste, rien ne grossit", async () => {
    const s = open(0.1, { live: true, liveGraph: true, sinks: true });
    s.desk.addAux("x1");
    /** Les débranchements de chaque nœud fabriqué pendant les cycles. */
    const cuts: { mock: { calls: unknown[] } }[] = [];
    const watch = (node: AudioNode): void => {
      cuts.push(vi.spyOn(node, "disconnect"));
    };
    const gain = s.ctx.createGain.bind(s.ctx);
    const delay = s.ctx.createDelay.bind(s.ctx);
    const splitter = s.ctx.createChannelSplitter.bind(s.ctx);
    vi.spyOn(s.ctx, "createGain").mockImplementation(() => {
      const node = gain();
      watch(node);
      return node;
    });
    vi.spyOn(s.ctx, "createDelay").mockImplementation((max) => {
      const node = delay(max);
      watch(node);
      return node;
    });
    vi.spyOn(s.ctx, "createChannelSplitter").mockImplementation((n) => {
      const node = splitter(n);
      watch(node);
      return node;
    });
    const listen = vi.spyOn(s.ctx, "addEventListener");
    const unlisten = vi.spyOn(s.ctx, "removeEventListener");
    const state = (): string =>
      JSON.stringify([
        s.graph.dump(),
        s.graph.buses.map((b) => b.id),
        s.desk.outputs.length,
      ]);
    const before = state();
    const perCycle: number[] = [];
    for (let i = 0; i < 200; i++) {
      const from = cuts.length;
      const outs = s.clock.capture(() => [
        s.desk.addOutput("rec", {
          source: "master",
          destination: STREAM,
          format: "stereo",
          delayMs: 20,
        }),
        s.desk.addOutput("retour", { source: "x1", destination: STREAM }),
        s.desk.createMixMinus("mm", { from: "master", exclude: [] }),
        s.desk.addOutput("pgm", {
          source: "master",
          destination: CONTEXT,
          delayMs: 30,
        }),
      ]);
      for (const out of outs) await out.openMeter({ loudness: false });
      // Le point de sortie de chacune, posé (un nœud) : rendu au retrait.
      for (const out of outs) expect(out.output).toBeDefined();
      // Des réglages en cours au moment du retrait : leurs rendez-vous attendent.
      s.clock.capture(() => {
        for (const out of outs) {
          out.delay(40);
          out.fader(-3);
          out.mute(true);
        }
        for (const out of outs) s.desk.removeOutput(out.id);
      });
      // Les fondus des câbles et les rendez-vous, tous échus.
      s.clock.flush(true);
      expect(s.clock.pending()).toBe(0);
      perCycle.push(cuts.length - from);
    }
    // Tout nœud fabriqué a été débranché.
    expect(cuts.filter((c) => c.mock.calls.length === 0)).toHaveLength(0);
    // Le graphe est celui d'avant : mêmes câbles, mêmes bus, aucune sortie.
    expect(state()).toBe(before);
    // Autant de nœuds au dernier cycle qu'au premier : rien ne s'accumule.
    expect(new Set(perCycle).size).toBe(1);
    // Aucun écouteur du contexte ne reste.
    expect(listen.mock.calls.length).toBe(unlisten.mock.calls.length);
  });
});

describe("sorties (D25) — la mesure : ce qui sort, après le retard, chargée à l'ouverture", () => {
  it("fermée, la mesure ne pose rien ; ouverte, elle lit après le retard ; refermée, ses nœuds sont rendus", async () => {
    vi.stubGlobal("AudioWorkletNode", AudioWorkletNode);
    const read: Record<string, number> = {};
    await render(1, { sinks: true }, async (s, at) => {
      const taps = (
        ["createGain", "createChannelSplitter", "createAnalyser"] as const
      ).map((f) => vi.spyOn(s.ctx, f));
      const count = (): number =>
        taps.reduce((n, spy) => n + spy.mock.calls.length, 0);
      const out = recOf(s, 200);
      const closed = count();
      expect(out.meter).toBeNull();
      const opening = out.openMeter();
      expect(out.openMeter()).toBe(opening);
      const meter = await opening;
      expect(out.meter).toBe(meter);
      expect(count()).toBeGreaterThan(closed);
      const nodes = [taps[0], taps[1]].flatMap((spy) =>
        spy === undefined ? [] : made(spy).slice(-1),
      );
      const cuts = nodes.map((n) => vi.spyOn(n, "disconnect"));
      const level = silentStereo();
      const peaks = new Float32Array(2);
      at(0.15, () => {
        meter.read(level);
        read.early = level.left.peak;
      });
      at(0.5, () => {
        meter.read(level);
        meter.readPeak(peaks);
        read.late = level.left.peak;
        read.right = peaks[1] ?? Number.NaN;
        // Le retard change : la mesure garde ses nœuds et suit le nouveau point.
        out.delay(100);
      });
      at(0.95, () => {
        meter.read(level);
        read.moved = level.left.peak;
        read.lufs = meter.loudness?.reading.momentary ?? Number.NaN;
        read.blocks = meter.loudness?.blocks ?? 0;
        meter.remove();
        expect(out.meter).toBeNull();
        for (const c of cuts) expect(c).toHaveBeenCalled();
      });
    });
    // À 0,15 s, le master sonne depuis 150 ms, mais rien n'est sorti : 200 ms de retard.
    expect(read.early).toBeLessThan(-100);
    expect(read.late).toBeCloseTo(-20, 1);
    expect(read.right).toBeCloseTo(-20, 1);
    expect(read.moved).toBeCloseTo(-20, 1);
    // Un sinus de 1 kHz à −20 dBFS sur deux canaux : −20 − 3 + 3 ≈ −20 LUFS (BS.1770-4, pondération K ≈ +0,7 dB à 1 kHz).
    expect(read.lufs).toBeGreaterThan(-22);
    expect(read.lufs).toBeLessThan(-18);
    expect(read.blocks).toBeGreaterThan(3);
  });

  it("la mesure du programme suit son fader et son mute, qui se jouent sur un câble", async () => {
    const read: Record<string, number> = {};
    await render(1, {}, async (s, at) => {
      const pgm = s.desk.addOutput("pgm", {
        source: "master",
        destination: CONTEXT,
      });
      pgm.fader(-6);
      const meter = await pgm.openMeter({ loudness: false });
      expect(meter.loudness).toBeNull();
      const level = silentStereo();
      at(0.3, () => {
        meter.read(level);
        read.down = level.left.peak;
        pgm.fader(0);
      });
      at(0.6, () => {
        meter.read(level);
        read.unity = level.left.peak;
        pgm.mute(true);
      });
      at(0.9, () => {
        meter.read(level);
        read.muted = level.left.peak;
      });
    });
    expect(read.down).toBeCloseTo(-26, 1);
    expect(read.unity).toBeCloseTo(-20, 1);
    expect(read.muted).toBeLessThan(-100);
  });

  it("sonie refusée par le contexte : refus codé, rien ne reste, le vumètre seul s'ouvre", async () => {
    // Sans `AudioWorkletNode` global, le module de la sonie ne s'instancie pas.
    const s = open(0.1);
    const out = s.desk.addOutput("rec", {
      source: "master",
      destination: STREAM,
    });
    const splitters = vi.spyOn(s.ctx, "createChannelSplitter");
    expect(await rejection(out.openMeter())).toBe("unsupported");
    expect(out.meter).toBeNull();
    const [left] = made(splitters);
    if (left === undefined) throw new Error("aucun vumètre posé");
    const meter = await out.openMeter({ loudness: false });
    expect(out.meter).toBe(meter);
    // Fermée pendant son ouverture : la promesse est refusée, rien ne reste.
    meter.remove();
    vi.stubGlobal("AudioWorkletNode", AudioWorkletNode);
    const opening = out.openMeter();
    s.desk.removeOutput("rec");
    expect(await rejection(opening)).toBe("unknown");
    expect(out.meter).toBeNull();
  });
});

// ── D25, étape 2 : la sortie binaurale ──

const FIVE: ListeningMode = { mode: "speakers", layout: "5.1" };
const SEVEN: ListeningMode = { mode: "speakers", layout: "7.1" };
/** Une console spatialisée, des flux mesurables, 14 canaux rendus : 8 … 13 pour les mesures. */
const EARS: ISceneOptions = { channels: 14, spatial: true, sinks: true };

/** Dérive un nœud stéréo vers les canaux `to` et `to + 1` du rendu. */
function tap(ctx: BaseAudioContext, node: AudioNode, to: number): void {
  const split = ctx.createChannelSplitter(2);
  const merge = ctx.createChannelMerger(ctx.destination.channelCount);
  node.connect(split);
  split.connect(merge, 0, to);
  split.connect(merge, 1, to + 1);
  merge.connect(ctx.destination);
}

/** Le faux flux de la dernière sortie ouverte. */
function lastSink(s: IScene): AudioNode {
  const sink = s.sinks.at(-1);
  if (sink === undefined) throw new Error("pas de flux : option sinks");
  return sink;
}

/** Ouvre une sortie binaurale (filtres KU100), mesurée aux canaux `to`, `to + 1`. */
function earsOf(
  s: IScene,
  id: string,
  source: "master" | "monitor",
  to: number,
  delayMs = 0,
  lfeDb = -Infinity,
): IBinauralOutput {
  const out = s.desk.addOutput(id, {
    source,
    destination: STREAM,
    format: "binaural",
    decoder: KU100,
    delayMs,
    lfeDb,
  });
  tap(s.ctx, lastSink(s), to);
  return out;
}

/** Plus grande dérivée seconde entre `t0` et `t1`. */
function curveIn(a: Float32Array, t0: number, t1: number): number {
  let m = 0;
  for (let i = Math.round(t0 * SR) + 2; i < Math.round(t1 * SR); i++)
    m = Math.max(
      m,
      Math.abs((a[i] ?? 0) - 2 * (a[i - 1] ?? 0) + (a[i - 2] ?? 0)),
    );
  return m;
}

describe("sorties (D25, étape 2) — les enceintes virtuelles : matrice et décodeur en UN filtre par enceinte", () => {
  /**
   * La chaîne ÉCRITE EN ENTIER (D25, décision 2) : chaque canal encodé à
   * l'angle de son enceinte dans le bus ambisonique (matrice statique,
   * N → 16), puis le décodeur fixe de D22. Le LFE n'y entre pas.
   */
  const written = (
    ctx: BaseAudioContext,
    speakers: readonly ISpeaker[],
    count: number,
  ): { input: AudioNode; output: AudioNode } => {
    const input = ctx.createGain();
    input.channelCount = count;
    input.channelCountMode = "explicit";
    input.channelInterpretation = "discrete";
    const split = ctx.createChannelSplitter(count);
    const bus = ctx.createChannelMerger(HEADPHONE_BUS_CHANNELS);
    const decoder = createBinauralDecoder(ctx, KU100);
    input.connect(split);
    const y = new Float64Array(16);
    for (const s of speakers) {
      if (s.lfe === true) continue;
      sphericalHarmonics(3, s.azimuth, s.elevation ?? 0, y);
      y.forEach((g, h) => {
        const cell = ctx.createGain();
        cell.gain.value = g;
        split.connect(cell, s.channel);
        cell.connect(bus, 0, HEADPHONE_DIRECT + h);
      });
    }
    bus.connect(decoder.input);
    return { input, output: decoder.output };
  };

  /** Un bruit différent par canal (ou sur le seul canal `only`). */
  const noises = (
    ctx: BaseAudioContext,
    count: number,
    only = -1,
  ): AudioNode => {
    const buffer = ctx.createBuffer(count, Math.round(0.3 * SR), SR);
    for (let c = 0; c < count; c++)
      if (only < 0 || only === c)
        buffer.getChannelData(c).set(noise(0.1, 0.3, SR, c + 1));
    const node = ctx.createBufferSource();
    node.buffer = buffer;
    node.start();
    return node;
  };

  /** Rend les enceintes virtuelles de `layout` (canaux 0, 1) et la chaîne écrite de `reference` (2, 3). */
  const both = async (
    layout: SpeakerLayoutName | readonly ISpeaker[],
    reference: readonly ISpeaker[],
    count: number,
    only = -1,
  ): Promise<{ x: Float32Array[]; convolvers: number }> => {
    const ctx = new OfflineAudioContext(4, Math.round(0.3 * SR), SR);
    const source = noises(ctx, count, only);
    const spy = vi.spyOn(ctx, "createConvolver");
    const v = createVirtualSpeakers(ctx, KU100, layout);
    const convolvers = spy.mock.calls.length;
    const w = written(ctx, reference, count);
    source.connect(v.input);
    source.connect(w.input);
    tap(ctx, v.output, 0);
    tap(ctx, w.output, 2);
    return { x: await renderChannels(ctx), convolvers };
  };

  it.each([
    ["5.1", 6, 5],
    ["7.1", 8, 7],
  ] as const)(
    "%s : le même son que la matrice suivie du décodeur, avec un filtre stéréo par enceinte (LFE omis)",
    async (layout, count, mains) => {
      const { x, convolvers } = await both(
        layout,
        SPEAKER_LAYOUTS[layout],
        count,
      );
      // 16 dans le décodeur seul : ici, un par enceinte de placement.
      expect(convolvers).toBe(mains);
      expect(peakIn(ch(x, 0), 0, 0.3)).toBeGreaterThan(0.05);
      expect(maxDifference(ch(x, 0), ch(x, 2))).toBeLessThan(2e-6);
      expect(maxDifference(ch(x, 1), ch(x, 3))).toBeLessThan(2e-6);
      // Les deux oreilles ne sont pas la même : la comparaison juge un rendu.
      expect(maxDifference(ch(x, 0), ch(x, 1))).toBeGreaterThan(0.01);
    },
  );

  it("TÉMOIN : une enceinte déplacée de 10° s'entend ; le LFE seul ne rend rien", async () => {
    const moved = SPEAKER_LAYOUTS["5.1"].map((s) =>
      s.label === "SL" ? { ...s, azimuth: -100 } : s,
    );
    const { x } = await both(moved, SPEAKER_LAYOUTS["5.1"], 6);
    expect(maxDifference(ch(x, 0), ch(x, 2))).toBeGreaterThan(1e-3);
    const lfe = await both("5.1", SPEAKER_LAYOUTS["5.1"], 6, 3);
    expect(peakIn(ch(lfe.x, 0), 0, 0.3)).toBe(0);
    expect(peakIn(ch(lfe.x, 1), 0, 0.3)).toBe(0);
  });
});

describe("sorties (D25, étape 2) — la sortie binaurale : le casque de la régie pendant que la salle reste en enceintes", () => {
  it("en 5.1 : la sortie est le master rendu par ses enceintes virtuelles ; une source à droite sonne à droite", async () => {
    const x = await render(0.6, EARS, (s) => {
      s.desk.listen(FIVE);
      s.a.place({ azimuth: 90 });
      const out = earsOf(s, "casque", "master", 8);
      expect(out.format).toBe("binaural");
      expect(out.channels).toBe(2);
      expect(out.destination).toEqual(STREAM);
      expect(out.source).toBe("master");
      expect(s.desk.outputs).toEqual([out]);
      const ref = createVirtualSpeakers(s.ctx, KU100, "5.1");
      s.desk.master.output.connect(ref.input);
      tap(s.ctx, ref.output, 10);
    });
    for (const ear of [0, 1])
      expect(
        maxDifference(
          cut(ch(x, 8 + ear), 0.4, 0.59),
          cut(ch(x, 10 + ear), 0.4, 0.59),
        ),
      ).toBeLessThan(1e-6);
    // La salle garde ses enceintes : droite et arrière droite (VBAP, D14).
    expect(ampIn(ch(x, 1), 1000, 0.4, 0.59)).toBeGreaterThan(-40);
    expect(ampIn(ch(x, 5), 1000, 0.4, 0.59)).toBeGreaterThan(-40);
    // À 90° à droite, l'oreille droite est plus forte que la gauche.
    expect(
      ampIn(ch(x, 9), 1000, 0.4, 0.59) - ampIn(ch(x, 8), 1000, 0.4, 0.59),
    ).toBeGreaterThan(3);
  });

  it("coût fixe : aucun nœud de plus par tranche, sortie ouverte ou non", () => {
    const perStrip = (ears: boolean): number => {
      const s = open(0.1, EARS);
      s.desk.listen(FIVE);
      if (ears) earsOf(s, "casque", "monitor", 8);
      const spies = [
        vi.spyOn(s.ctx, "createGain"),
        vi.spyOn(s.ctx, "createConvolver"),
        vi.spyOn(s.ctx, "createChannelSplitter"),
        vi.spyOn(s.ctx, "createChannelMerger"),
        vi.spyOn(s.ctx, "createDelay"),
      ];
      const b = s.desk.addChannel("b", {
        node: player(s.ctx, sine(3000, -20, 0.1, SR)),
        kind: "voice",
      });
      b.place({ azimuth: -40 });
      return spies.reduce((n, spy) => n + spy.mock.calls.length, 0);
    };
    const without = perStrip(false);
    expect(without).toBeGreaterThan(0);
    expect(perStrip(true)).toBe(without);
  });

  it("refus codés : sans placement, autre source, sans filtres ou filtres faux, identifiant pris — et rien ne reste", () => {
    const bare = open(0.1, { sinks: true });
    expect(
      faultOf(() =>
        bare.desk.addOutput("casque", {
          source: "master",
          destination: STREAM,
          format: "binaural",
          decoder: KU100,
        }),
      ),
    ).toBe("unsupported");
    const s = open(0.1, EARS);
    s.desk.listen(FIVE);
    s.desk.addGroup("g");
    const before = JSON.stringify(s.graph.dump());
    const ofGroup = JSON.parse(
      '{"source":"g","destination":{"kind":"stream"},"format":"binaural"}',
    ) as OutputSpec;
    expect(faultOf(() => s.desk.addOutput("casque", ofGroup))).toBe(
      "unsupported",
    );
    // Aucun filtre donné, aucun en service (le mode casque n'a jamais été pris).
    expect(() =>
      s.desk.addOutput("casque", {
        source: "master",
        destination: STREAM,
        format: "binaural",
      }),
    ).toThrow(SpatialError);
    expect(() =>
      s.desk.addOutput("casque", {
        source: "master",
        destination: STREAM,
        format: "binaural",
        decoder: { order: 3, sampleRate: SR, left: [], right: [] },
      }),
    ).toThrow(SpatialError);
    expect(
      faultOf(() =>
        s.desk.addOutput("casque", {
          source: "master",
          destination: STREAM,
          format: "binaural",
          decoder: KU100,
          delayMs: OUTPUT_DELAY_MAX_MS + 1,
        }),
      ),
    ).toBe("unsupported");
    expect(s.desk.outputs).toHaveLength(0);
    expect(JSON.stringify(s.graph.dump())).toBe(before);
    earsOf(s, "casque", "master", 8);
    const held = JSON.stringify(s.graph.dump());
    expect(
      faultOf(() =>
        s.desk.addOutput("casque", {
          source: "monitor",
          destination: STREAM,
          format: "binaural",
          decoder: KU100,
        }),
      ),
    ).toBe("duplicate");
    expect(JSON.stringify(s.graph.dump())).toBe(held);
    expect(s.desk.outputs).toHaveLength(1);
  });

  it.each(["solo", "solo à part", "écoute avant de prendre"] as const)(
    "source « monitor », %s : le bus de solo remplace le master, au centre de la tête, puis le master revient ; source « master » : jamais",
    async (how) => {
      const x = await render(1, EARS, (s, at) => {
        s.desk.listen(FIVE);
        s.a.place({ azimuth: 90 });
        if (how === "solo à part") s.desk.setSoloRoute("separate");
        const tone = player(s.ctx, sine(3000, -20, 1, SR));
        // Hors du master (fader fermé) : seul son PFL la fait entendre.
        const b =
          how === "écoute avant de prendre"
            ? null
            : s.desk.addChannel("b", { node: tone, kind: "music" });
        b?.fader(-Infinity);
        const out = earsOf(s, "casque", MONITOR_SOURCE, 8);
        expect(out.source).toBe("monitor");
        earsOf(s, "mix", "master", 10);
        at(0.3, () => {
          if (b === null) s.desk.audition({ node: tone });
          else b.solo(true);
        });
        at(0.6, () => {
          if (b === null) s.desk.audition(null);
          else b.solo(false);
        });
      });
      const [l, r, mix] = [ch(x, 8), ch(x, 9), ch(x, 10)];
      // Avant : le master (1 kHz), par ses enceintes virtuelles.
      expect(ampIn(r, 1000, 0.2, 0.29)).toBeGreaterThan(-40);
      expect(ampIn(r, 3000, 0.2, 0.29)).toBeLessThan(-70);
      // Pendant : le solo seul, le même aux deux oreilles (aucun filtre).
      expect(ampIn(l, 3000, 0.5, 0.59)).toBeGreaterThan(-40);
      expect(ampIn(l, 1000, 0.5, 0.59)).toBeLessThan(-70);
      // (À 10⁻⁸ près : le master, fondu, finit de s'éteindre sous le solo.)
      expect(maxDifference(cut(l, 0.5, 0.59), cut(r, 0.5, 0.59))).toBeLessThan(
        1e-8,
      );
      // La sortie du master, elle, ne voit pas le solo.
      expect(ampIn(mix, 1000, 0.5, 0.59)).toBeGreaterThan(-40);
      expect(ampIn(mix, 3000, 0.5, 0.59)).toBeLessThan(-70);
      // Après : le master revient.
      expect(ampIn(r, 1000, 0.9, 0.99)).toBeGreaterThan(-40);
      expect(ampIn(r, 3000, 0.9, 0.99)).toBeLessThan(-70);
      // Les deux bascules sont des fondus (D5) : aucune discontinuité.
      const steady = Math.max(
        curveIn(l, 0.2, 0.29),
        curveIn(l, 0.5, 0.59),
        curveIn(l, 0.9, 0.99),
      );
      expect(curveIn(l, 0.2, 0.99) / steady).toBeLessThanOrEqual(2);
    },
  );

  it("la sortie suit le mode d'écoute, sans clic : stéréo telle quelle, 5.1 et 7.1 par enceintes virtuelles, casque par le décodeur du master", async () => {
    const x = await render(1.5, { ...EARS, live: true }, (s, at) => {
      s.a.place({ azimuth: 90 });
      earsOf(s, "casque", MONITOR_SOURCE, 8);
      const five = createVirtualSpeakers(s.ctx, KU100, "5.1");
      const seven = createVirtualSpeakers(s.ctx, KU100, "7.1");
      s.desk.master.output.connect(five.input);
      s.desk.master.output.connect(seven.input);
      tap(s.ctx, five.output, 10);
      tap(s.ctx, seven.output, 12);
      at(0.2, () => {
        s.desk.listen(FIVE);
      });
      at(0.6, () => {
        s.desk.listen({ mode: "binaural" }, { decoder: KU100 });
      });
      at(1, () => {
        s.desk.listen(SEVEN);
      });
      for (let k = 20; k < 149; k++)
        at((k + 0.5) / 100, () => {
          s.clock.flush();
        });
    });
    const same = (t0: number, t1: number, ref: number): number =>
      Math.max(
        maxDifference(cut(ch(x, 8), t0, t1), cut(ch(x, ref), t0, t1)),
        maxDifference(cut(ch(x, 9), t0, t1), cut(ch(x, ref + 1), t0, t1)),
      );
    // Stéréo : ce que reçoivent les haut-parleurs.
    expect(same(0.16, 0.19, 0)).toBeLessThan(1e-6);
    // 5.1 : les enceintes virtuelles du 5.1.
    expect(same(0.5, 0.59, 10)).toBeLessThan(1e-6);
    // Casque : ce que rend le décodeur du master (les haut-parleurs).
    expect(same(0.9, 0.99, 0)).toBeLessThan(1e-6);
    // 7.1 : les enceintes virtuelles du 7.1.
    expect(same(1.4, 1.49, 12)).toBeLessThan(1e-6);
    const windows = [
      [0.16, 0.19],
      [0.5, 0.59],
      [0.9, 0.99],
      [1.4, 1.49],
    ] as const;
    for (const [t0, t1] of windows)
      expect(db(peakIn(ch(x, 9), t0, t1))).toBeGreaterThan(-40);
    for (const ear of [8, 9]) {
      const e = ch(x, ear);
      const steady = Math.max(...windows.map(([t0, t1]) => curveIn(e, t0, t1)));
      expect(curveIn(e, 0.16, 1.49) / steady).toBeLessThanOrEqual(2);
    }
  });
});

describe("sorties (D25, étape 2) — le repli du LFE au casque : coupé par défaut, réglable, avec son témoin", () => {
  /** Le canal LFE du master (5.1 : le canal 3), dérivé vers le canal `to` du rendu. */
  const lfeTap = (s: IScene, to: number): void => {
    const split = s.ctx.createChannelSplitter(6);
    const merge = s.ctx.createChannelMerger(s.ctx.destination.channelCount);
    s.desk.master.output.connect(split);
    split.connect(merge, 3, to);
    merge.connect(s.ctx.destination);
  };
  /** Une musique à 60 Hz dont l'envoi LFE (D24) est ouvert à 0 dB. */
  const bass = (s: IScene, seconds: number): void => {
    s.desk
      .addChannel("b", {
        node: player(s.ctx, sine(60, -20, seconds, SR)),
        kind: "music",
      })
      .lfe(0);
  };
  /** Ce qu'une sortie (canal `on`) a de plus que l'autre (`off`), entre `t0` et `t1`. */
  const more = (
    x: Float32Array[],
    on: number,
    off: number,
    t0: number,
    t1: number,
  ): Float32Array =>
    cut(ch(x, on), t0, t1).map((v, i) => v - (cut(ch(x, off), t0, t1)[i] ?? 0));

  it("coupé par défaut : rien du LFE ; ouvert à −6 dB : le canal LFE tel quel, à ce niveau, le même aux deux oreilles", async () => {
    const x = await render(0.6, EARS, (s) => {
      s.desk.listen(FIVE);
      bass(s, 0.6);
      const off = earsOf(s, "sans", "master", 8);
      const on = earsOf(s, "avec", "master", 10, 0, -6);
      lfeTap(s, 12);
      expect(off.lfeDb).toBe(-Infinity);
      expect(off.lfeUnrendered).toBe(true);
      expect(on.lfeDb).toBe(-6);
      expect(on.lfeUnrendered).toBe(false);
    });
    const lfe = cut(ch(x, 12), 0.4, 0.59);
    expect(peakIn(ch(x, 12), 0.4, 0.59)).toBeGreaterThan(0.01);
    const wanted = lfe.map((v) => v * 10 ** (-6 / 20));
    for (const ear of [0, 1])
      expect(
        maxDifference(more(x, 10 + ear, 8 + ear, 0.4, 0.59), wanted),
      ).toBeLessThan(1e-6);
    // TÉMOIN : sans le repli, cet écart serait le LFE entier.
    expect(
      maxDifference(wanted, new Float32Array(wanted.length)),
    ).toBeGreaterThan(0.005);
  });

  it("le témoin « LFE non restitué » : vrai seulement quand l'écoute a un LFE et que le repli est coupé ; un seul nœud, à la première ouverture", () => {
    const s = open(0.1, EARS);
    const out = earsOf(s, "casque", MONITOR_SOURCE, 8);
    // Stéréo : aucun LFE à restituer.
    expect(out.lfeUnrendered).toBe(false);
    s.desk.listen(FIVE);
    expect(out.lfeUnrendered).toBe(true);
    const gains = vi.spyOn(s.ctx, "createGain");
    out.lfe(-10);
    expect(out.lfeDb).toBe(-10);
    expect(out.lfeUnrendered).toBe(false);
    expect(gains).toHaveBeenCalledTimes(1);
    out.lfe(-20);
    out.lfe(-Infinity);
    expect(gains).toHaveBeenCalledTimes(1);
    expect(out.lfeUnrendered).toBe(true);
    s.desk.listen(SEVEN);
    expect(out.lfeUnrendered).toBe(true);
    // Le casque du master (D22) et une disposition sans LFE : rien à dire.
    s.desk.listen({ mode: "binaural" }, { decoder: KU100 });
    expect(out.lfeUnrendered).toBe(false);
    s.desk.listen({
      mode: "speakers",
      layout: [
        { channel: 0, azimuth: -30 },
        { channel: 1, azimuth: 30 },
      ],
    });
    expect(out.lfeUnrendered).toBe(false);
    // Le niveau est retenu d'un mode à l'autre.
    out.lfe(-3);
    expect(out.lfeUnrendered).toBe(false);
    s.desk.listen(FIVE);
    expect(out.lfeDb).toBe(-3);
    expect(out.lfeUnrendered).toBe(false);
    // Refus codés : rien ne change.
    expect(faultOf(() => out.lfe(Number.NaN))).toBe("unsupported");
    expect(faultOf(() => out.lfe(Infinity))).toBe("unsupported");
    expect(out.lfeDb).toBe(-3);
    const before = JSON.stringify(s.graph.dump());
    expect(
      faultOf(() =>
        s.desk.addOutput("autre", {
          source: "master",
          destination: STREAM,
          format: "binaural",
          decoder: KU100,
          lfeDb: Number.NaN,
        }),
      ),
    ).toBe("unsupported");
    expect(JSON.stringify(s.graph.dump())).toBe(before);
    expect(s.desk.outputs).toHaveLength(1);
  });

  it("réglé à chaud : ouvert, baissé, coupé — en rampe (D5), jamais un saut ; le niveau suit", async () => {
    const x = await render(1.05, { ...EARS, live: true }, (s, at) => {
      s.desk.listen(FIVE);
      bass(s, 1.05);
      earsOf(s, "sans", "master", 8);
      const on = earsOf(s, "avec", "master", 10);
      lfeTap(s, 12);
      at(0.3, () => {
        on.lfe(0);
      });
      at(0.5, () => {
        on.lfe(-12);
      });
      at(0.7, () => {
        on.lfe(-Infinity);
      });
      for (let k = 0; k < 104; k++)
        at((k + 0.5) / 100, () => {
          s.clock.flush();
        });
    });
    const lfe = (t0: number, t1: number): Float32Array =>
      cut(ch(x, 12), t0, t1);
    const zero = new Float32Array(SR);
    // Avant : coupé. Puis 0 dB, −12 dB, et coupé de nouveau.
    expect(maxDifference(more(x, 10, 8, 0.2, 0.29), zero)).toBeLessThan(1e-6);
    expect(
      maxDifference(more(x, 10, 8, 0.44, 0.49), lfe(0.44, 0.49)),
    ).toBeLessThan(1e-6);
    expect(
      maxDifference(
        more(x, 10, 8, 0.64, 0.69),
        lfe(0.64, 0.69).map((v) => v * 10 ** (-12 / 20)),
      ),
    ).toBeLessThan(1e-6);
    expect(maxDifference(more(x, 10, 8, 0.9, 0.99), zero)).toBeLessThan(1e-6);
    expect(peakIn(ch(x, 12), 0.44, 0.49)).toBeGreaterThan(0.01);
    // Le repli seul (ce que la sortie a de plus) : d'un échantillon au
    // suivant, il ne bouge jamais plus que le LFE établi à 0 dB (60 Hz :
    // 0,8 % de sa crête ; la rampe de D5 y ajoute 0,2 %). Un niveau posé
    // d'un coup ferait un pas de la taille du signal : cent fois plus.
    const fold = more(x, 10, 8, 0.2, 1.04);
    expect(maxStep(fold) / maxStep(lfe(0.44, 0.49))).toBeLessThanOrEqual(1.5);
  });
});

describe("sorties (D25, étape 3) — les retours : un auxiliaire, un mix-minus, le casque vers des CANAUX de la carte", () => {
  /** Une carte à 12 canaux. */
  const CARD: ISceneOptions = { channels: 12, spatial: true, sinks: true };
  const toCard = (
    channels: readonly number[],
  ): { kind: "context"; channels: readonly number[] } => ({
    kind: "context",
    channels,
  });
  const silent = (x: Float32Array[], c: number): boolean =>
    peakIn(ch(x, c), 0, 0.39) === 0;

  it("un auxiliaire en stéréo sur les canaux 4 et 5 : ce qui sort est le bus, À L'ÉCHANTILLON ; le programme ne change pas ; les autres canaux restent muets", async () => {
    const scene = (withReturn: boolean): Promise<Float32Array[]> =>
      render(0.4, CARD, (s) => {
        s.desk.addAux("x1");
        s.a.send("x1", { db: -6 });
        if (!withReturn) return;
        const out = s.desk.addOutput("retour", {
          source: "x1",
          destination: toCard([4, 5]),
          format: "stereo",
        });
        tap(s.ctx, out.output, 8);
        expect(out.aligned).toBe(true);
        expect(out.destination).toEqual({ kind: "context", channels: [4, 5] });
        expect(out.channels).toBe(2);
        expect(out.stream).toBeNull();
        // Aucun faux flux : la sortie ne passe pas par un MediaStream.
        expect(s.sinks).toHaveLength(0);
      });
    const x = await scene(true);
    const alone = await scene(false);
    expect(peakIn(ch(x, 4), 0.1, 0.39)).toBeGreaterThan(0.01);
    // Le même échantillon au même instant : aucune latence, aucun rééchantillonnage.
    for (const c of [0, 1])
      expect(maxDifference(ch(x, 4 + c), ch(x, 8 + c))).toBe(0);
    // Le programme (canaux 0 et 1) : celui de la scène sans retour, au bit près.
    for (const c of [0, 1]) {
      expect(peakIn(ch(x, c), 0.1, 0.39)).toBeGreaterThan(0.01);
      expect(maxDifference(ch(x, c), ch(alone, c))).toBe(0);
    }
    for (const c of [2, 3, 6, 7, 10, 11]) expect(silent(x, c)).toBe(true);
  });

  it("le programme sur SES canaux : un retour du master n'est pas remplacé par un solo écouté sur les haut-parleurs", async () => {
    const x = await render(0.5, { ...CARD, live: true }, (s, at) => {
      const b = s.desk.addChannel("b", {
        node: player(s.ctx, sine(300, -20, 0.5, SR)),
        kind: "music",
      });
      s.desk.addOutput("antenne", {
        source: "master",
        destination: toCard([4, 5]),
        format: "stereo",
      });
      at(0.2, () => {
        b.solo(true);
      });
      for (let k = 0; k < 49; k++)
        at((k + 0.5) / 100, () => {
          s.clock.flush();
        });
    });
    // Sur les haut-parleurs, le solo a remplacé le mix : plus de 1 kHz (dBFS).
    expect(ampIn(ch(x, 0), 1000, 0.05, 0.15)).toBeGreaterThan(-30);
    expect(ampIn(ch(x, 0), 1000, 0.4, 0.49)).toBeLessThan(-80);
    expect(ampIn(ch(x, 0), 300, 0.4, 0.49)).toBeGreaterThan(-30);
    // Sur ses canaux, le programme porte toujours les deux tranches, au même niveau.
    for (const hz of [1000, 300]) {
      expect(ampIn(ch(x, 4), hz, 0.05, 0.15)).toBeGreaterThan(-30);
      expect(
        Math.abs(
          ampIn(ch(x, 4), hz, 0.4, 0.49) - ampIn(ch(x, 4), hz, 0.05, 0.15),
        ),
      ).toBeLessThan(0.01);
    }
  });

  it("mono sur un canal : ce que porterait un flux mono du même bus, au bit près ; un mix-minus sur un canal : de même", async () => {
    const x = await render(0.4, CARD, (s) => {
      const aux = s.desk.addAux("x1");
      s.a.send("x1", { db: -6 });
      s.a.pan(-0.5);
      const mono = s.desk.addOutput("m", {
        source: "x1",
        destination: toCard([3]),
      });
      const mm = s.desk.createMixMinus(
        "mm",
        { from: "master", exclude: [] },
        { destination: toCard([2]) },
      );
      // Le témoin : la même sortie vers un flux (son faux flux, mesuré).
      s.desk.addOutput("flux", { source: "x1", destination: STREAM });
      tap(s.ctx, lastSink(s), 8);
      s.desk.createMixMinus("mm2", { from: "master", exclude: [] });
      tap(s.ctx, lastSink(s), 10);
      expect(aux.id).toBe("x1");
      expect(mono.channels).toBe(1);
      expect(mm.aligned).toBe(true);
      expect(mm.destination).toEqual({ kind: "context", channels: [2] });
    });
    expect(peakIn(ch(x, 3), 0.1, 0.39)).toBeGreaterThan(0.005);
    expect(maxDifference(ch(x, 3), ch(x, 8))).toBe(0);
    expect(peakIn(ch(x, 2), 0.1, 0.39)).toBeGreaterThan(0.005);
    expect(maxDifference(ch(x, 2), ch(x, 10))).toBe(0);
    expect(silent(x, 4)).toBe(true);
  });

  it("le casque de la régie sur deux canaux de la carte, la salle en 5.1 : les deux oreilles, à l'échantillon", async () => {
    const x = await render(0.4, CARD, (s) => {
      s.desk.listen(FIVE);
      s.a.place({ azimuth: -60 });
      const out = s.desk.addOutput("casque", {
        source: "master",
        destination: toCard([6, 7]),
        format: "binaural",
        decoder: KU100,
      });
      tap(s.ctx, out.output, 8);
      expect(out.aligned).toBe(true);
      expect(out.format).toBe("binaural");
    });
    for (const c of [0, 1]) {
      expect(peakIn(ch(x, 6 + c), 0.2, 0.39)).toBeGreaterThan(0.001);
      expect(maxDifference(ch(x, 6 + c), ch(x, 8 + c))).toBe(0);
    }
    // À gauche : l'oreille gauche plus forte que la droite.
    expect(peakIn(ch(x, 6), 0.2, 0.39)).toBeGreaterThan(
      peakIn(ch(x, 7), 0.2, 0.39),
    );
  });

  it("les témoins (`aligned`, `cardChannels`) et les refus codés : canal absent, tenu par l'écoute, tenu par un autre retour ; l'écoute ne prend pas un canal tenu ; UNE baie pour tous", () => {
    const s = open(0.1, CARD);
    s.desk.addAux("x1");
    const was = s.ctx.destination.channelInterpretation;
    const mergers = vi.spyOn(s.ctx, "createChannelMerger");
    const free = (): (string | null)[] => [...s.desk.cardChannels];
    expect(free()).toEqual([
      MONITOR_SOURCE,
      MONITOR_SOURCE,
      ...Array.from({ length: 10 }, () => null),
    ]);
    const pick = [4, 5];
    const out = s.desk.addOutput("retour", {
      source: "x1",
      destination: toCard(pick),
      format: "stereo",
    });
    // Le tableau passé peut changer : pas les canaux tenus.
    pick[0] = 9;
    expect(out.destination).toEqual({ kind: "context", channels: [4, 5] });
    expect(free()[4]).toBe("retour");
    expect(free()[5]).toBe("retour");
    expect(free()[9]).toBeNull();
    expect(s.ctx.destination.channelInterpretation).toBe("discrete");
    // Un flux n'est pas calé : un autre appareil, un autre quartz.
    const flow = s.desk.addOutput("flux", {
      source: "x1",
      destination: STREAM,
    });
    expect(flow.aligned).toBe(false);
    s.desk.removeOutput("flux");
    const before = JSON.stringify([s.graph.dump(), free()]);
    const stereo = (id: string, channels: readonly number[]): string =>
      faultOf(() =>
        s.desk.addOutput(id, {
          source: "x1",
          destination: toCard(channels),
          format: "stereo",
        }),
      );
    // La carte a 12 canaux : 12 n'existe pas.
    expect(stereo("a", [11, 12])).toBe("unsupported");
    // Les canaux de l'écoute (stéréo : 0 et 1).
    expect(stereo("a", [1, 2])).toBe("unsupported");
    // Un canal d'un autre retour.
    expect(stereo("a", [5, 6])).toBe("unsupported");
    // Autant de canaux que la sortie en a ; pas deux fois le même ; des entiers.
    expect(stereo("a", [6])).toBe("unsupported");
    expect(stereo("a", [6, 6])).toBe("unsupported");
    expect(stereo("a", [6.5, 7])).toBe("unsupported");
    expect(stereo("a", [-1, 7])).toBe("unsupported");
    expect(
      faultOf(() =>
        s.desk.createMixMinus(
          "a",
          { from: "master", exclude: [] },
          { destination: toCard([4]) },
        ),
      ),
    ).toBe("unsupported");
    // Un refus ne laisse rien : ni bus, ni câble, ni canal tenu, ni sortie.
    expect(JSON.stringify([s.graph.dump(), free()])).toBe(before);
    expect(s.desk.outputs.map((o) => o.id)).toEqual(["retour"]);
    // L'écoute en 5.1 prendrait les canaux 0 à 5 : le 4 est tenu.
    expect(faultOf(() => s.desk.listen(FIVE))).toBe("unsupported");
    expect(free()[2]).toBeNull();
    // Un second retour : la même baie.
    s.desk.addOutput("b", { source: "x1", destination: toCard([8]) });
    expect(mergers).toHaveBeenCalledTimes(1);
    s.desk.removeOutput("retour");
    s.desk.removeOutput("b");
    expect(free().filter((o) => o !== null)).toHaveLength(2);
    expect(s.ctx.destination.channelInterpretation).toBe(was);
    // Les canaux rendus, l'écoute les prend ; un retour va au-delà.
    s.desk.listen(FIVE);
    expect(free().slice(0, 7)).toEqual([
      ...Array.from({ length: 6 }, () => MONITOR_SOURCE),
      null,
    ]);
    expect(stereo("a", [5, 6])).toBe("unsupported");
    s.desk.addOutput("r2", {
      source: "x1",
      destination: toCard([6, 7]),
      format: "stereo",
    });
    expect(free().slice(6, 8)).toEqual(["r2", "r2"]);
  });

  it("mémoire : 200 cycles (auxiliaire stéréo retardé et mesuré, mix-minus mono, casque sur la carte, réglages en cours au retrait) — chaque nœud débranché, la baie rendue, rien ne grossit", async () => {
    const s = open(0.1, { ...CARD, live: true, liveGraph: true });
    s.desk.addAux("x1");
    const was = s.ctx.destination.channelInterpretation;
    const cuts: { mock: { calls: unknown[] } }[] = [];
    const watch = <N extends AudioNode>(node: N): N => {
      const seen: AudioNode = node;
      cuts.push(vi.spyOn(seen, "disconnect"));
      return node;
    };
    const gain = s.ctx.createGain.bind(s.ctx);
    const delay = s.ctx.createDelay.bind(s.ctx);
    const splitter = s.ctx.createChannelSplitter.bind(s.ctx);
    const merger = s.ctx.createChannelMerger.bind(s.ctx);
    vi.spyOn(s.ctx, "createGain").mockImplementation(() => watch(gain()));
    vi.spyOn(s.ctx, "createDelay").mockImplementation((max) =>
      watch(delay(max)),
    );
    vi.spyOn(s.ctx, "createChannelSplitter").mockImplementation((n) =>
      watch(splitter(n)),
    );
    const bays = vi
      .spyOn(s.ctx, "createChannelMerger")
      .mockImplementation((n) => watch(merger(n)));
    const listen = vi.spyOn(s.ctx, "addEventListener");
    const unlisten = vi.spyOn(s.ctx, "removeEventListener");
    const state = (): string =>
      JSON.stringify([
        s.graph.dump(),
        s.graph.buses.map((b) => b.id),
        s.desk.outputs.length,
        s.desk.cardChannels,
      ]);
    const before = state();
    const perCycle: number[] = [];
    for (let i = 0; i < 200; i++) {
      const from = cuts.length;
      const outs = s.clock.capture(() => [
        s.desk.addOutput("retour", {
          source: "x1",
          destination: toCard([4, 5]),
          format: "stereo",
          delayMs: 20,
        }),
        s.desk.createMixMinus(
          "mm",
          { from: "master", exclude: [] },
          { destination: toCard([6]) },
        ),
        s.desk.addOutput("casque", {
          source: MONITOR_SOURCE,
          destination: toCard([8, 9]),
          format: "binaural",
          decoder: KU100,
        }),
      ]);
      for (const out of outs) await out.openMeter({ loudness: false });
      for (const out of outs) expect(out.output).toBeDefined();
      s.clock.capture(() => {
        for (const out of outs) {
          out.delay(40);
          out.fader(-3);
          out.mute(true);
        }
        for (const out of outs) s.desk.removeOutput(out.id);
      });
      s.clock.flush(true);
      expect(s.clock.pending()).toBe(0);
      perCycle.push(cuts.length - from);
    }
    // Une baie par cycle : posée au premier retour, rendue au dernier.
    expect(bays).toHaveBeenCalledTimes(200);
    expect(cuts.filter((c) => c.mock.calls.length === 0)).toHaveLength(0);
    expect(state()).toBe(before);
    expect(new Set(perCycle).size).toBe(1);
    expect(listen.mock.calls.length).toBe(unlisten.mock.calls.length);
    expect(s.ctx.destination.channelInterpretation).toBe(was);
  });
});

describe("sorties (D25) — le point de sortie est STABLE : une dérivation survit au retard et au mode d'écoute", () => {
  it("flux : le même nœud d'un retard à l'autre, et la dérivation porte toujours exactement ce qui part dans le flux", async () => {
    const x = await render(1.3, { ...LIVE_STREAM, channels: 6 }, (s, at) => {
      const out = recOf(s);
      const point = out.output;
      tap(s.ctx, point, 4);
      for (const [t, ms] of [
        [0.3, 50],
        [0.6, 20],
        [0.9, 0],
      ] as const)
        at(t, () => {
          out.delay(ms);
          expect(out.output).toBe(point);
        });
      for (let k = 30; k < 125; k++)
        at((k + 0.5) / 100, () => {
          s.clock.flush();
          expect(out.output).toBe(point);
        });
    });
    expect(maxDifference(ch(x, 4), ch(x, 2))).toBe(0);
    for (const t of [0.2, 0.55, 0.85, 1.2])
      expect(ampIn(ch(x, 4), 1000, t, t + 0.04)).toBeGreaterThan(-21);
  });

  it("programme : le même nœud après delay() et listen() ; la dérivation suit ce que reçoivent les haut-parleurs, sans clic", async () => {
    const x = await render(1.6, { ...EARS, live: true }, (s, at) => {
      s.a.place({ azimuth: -20 });
      const pgm = s.desk.addOutput("pgm", {
        source: "master",
        destination: CONTEXT,
      });
      const point = pgm.output;
      tap(s.ctx, point, 8);
      const gestures: [number, () => void][] = [
        [
          0.2,
          () => {
            pgm.delay(30);
          },
        ],
        [
          0.5,
          () => {
            s.desk.listen({ mode: "binaural" }, { decoder: KU100 });
          },
        ],
        [
          0.9,
          () => {
            s.desk.listen(SEVEN);
          },
        ],
        [
          1.2,
          () => {
            pgm.delay(0);
          },
        ],
      ];
      for (const [t, act] of gestures)
        at(t, () => {
          act();
          expect(pgm.output).toBe(point);
        });
      for (let k = 20; k < 159; k++)
        at((k + 0.5) / 100, () => {
          s.clock.flush();
          expect(pgm.output).toBe(point);
        });
    });
    // Chaque fenêtre : 0,15 s au moins après le geste (les fondus sont finis).
    const windows = [
      [0.15, 0.19],
      [0.44, 0.49],
      [0.84, 0.89],
      [1.15, 1.19],
      [1.54, 1.59],
    ] as const;
    const e = ch(x, 8);
    for (const [t0, t1] of windows) {
      // Le canal gauche : celui des haut-parleurs, au même instant.
      expect(
        maxDifference(cut(e, t0, t1), cut(ch(x, 0), t0, t1)),
        String(t0),
      ).toBeLessThan(1e-6);
      expect(db(peakIn(e, t0, t1)), String(t0)).toBeGreaterThan(-40);
    }
    const steady = Math.max(...windows.map(([t0, t1]) => curveIn(e, t0, t1)));
    expect(curveIn(e, 0.15, 1.59) / steady).toBeLessThanOrEqual(2);
  });
});

describe("sorties (D25, étape 2) — mémoire : la sortie binaurale branchée et débranchée, 200 fois", () => {
  it("200 cycles (casque retardé et mesuré, solo, 5.1 → 7.1 → 5.1, réglages en cours au retrait) : chaque nœud est débranché, rien ne reste, rien ne grossit", async () => {
    const s = open(0.1, {
      channels: 8,
      spatial: true,
      live: true,
      liveGraph: true,
      sinks: true,
    });
    // L'horloge audio, menée à la main : les rendez-vous d'un changement de
    // mode attendent le fond du creux (aucun rendu ne la fait avancer ici).
    let now = 0;
    Object.defineProperty(s.ctx, "currentTime", {
      configurable: true,
      get: () => now,
    });
    const settle = (): void => {
      now += 1;
      s.clock.flush(true);
    };
    s.clock.capture(() => {
      s.desk.listen(FIVE);
      // Le solo à part : le câble du master vers les haut-parleurs, qui
      // n'est pas à la sortie, ne bouge pas (le casque suit quand même).
      s.desk.setSoloRoute("separate");
    });
    settle();
    const cuts: { mock: { calls: unknown[] } }[] = [];
    const watch = <N extends AudioNode>(node: N): N => {
      const seen: AudioNode = node;
      cuts.push(vi.spyOn(seen, "disconnect"));
      return node;
    };
    const gain = s.ctx.createGain.bind(s.ctx);
    const delay = s.ctx.createDelay.bind(s.ctx);
    const splitter = s.ctx.createChannelSplitter.bind(s.ctx);
    const convolver = s.ctx.createConvolver.bind(s.ctx);
    vi.spyOn(s.ctx, "createGain").mockImplementation(() => watch(gain()));
    vi.spyOn(s.ctx, "createDelay").mockImplementation((max) =>
      watch(delay(max)),
    );
    vi.spyOn(s.ctx, "createChannelSplitter").mockImplementation((n) =>
      watch(splitter(n)),
    );
    const convolvers = vi
      .spyOn(s.ctx, "createConvolver")
      .mockImplementation(() => watch(convolver()));
    const listen = vi.spyOn(s.ctx, "addEventListener");
    const unlisten = vi.spyOn(s.ctx, "removeEventListener");
    const state = (): string =>
      JSON.stringify([
        s.graph.dump(),
        s.graph.buses.map((b) => b.id),
        s.desk.outputs.length,
      ]);
    const before = state();
    const perCycle: number[] = [];
    for (let i = 0; i < 200; i++) {
      const from = cuts.length;
      const out = s.clock.capture(() =>
        s.desk.addOutput("casque", {
          source: MONITOR_SOURCE,
          destination: STREAM,
          format: "binaural",
          decoder: KU100,
          delayMs: 20,
          // Le repli du LFE ouvert : son gain, refait à chaque étage.
          lfeDb: -6,
        }),
      );
      await out.openMeter({ loudness: false });
      expect(out.output).toBeDefined();
      s.clock.capture(() => {
        s.a.solo(true);
        s.desk.listen(SEVEN);
        out.lfe(-3);
      });
      settle();
      // Des réglages et un changement de mode en cours au moment du retrait.
      s.clock.capture(() => {
        s.desk.listen(FIVE);
        s.a.solo(false);
        out.delay(40);
        out.fader(-3);
        out.mute(true);
        out.lfe(-Infinity);
        s.desk.removeOutput("casque");
      });
      settle();
      settle();
      expect(s.clock.pending()).toBe(0);
      perCycle.push(cuts.length - from);
    }
    // 5 filtres (5.1), 7 (7.1), 5 (5.1) par cycle : jamais les 16 du décodeur.
    expect(convolvers).toHaveBeenCalledTimes(200 * 17);
    // Tout nœud fabriqué a été débranché.
    expect(cuts.filter((c) => c.mock.calls.length === 0)).toHaveLength(0);
    // Le graphe est celui d'avant : mêmes câbles, mêmes bus, aucune sortie.
    expect(state()).toBe(before);
    // Autant de nœuds au dernier cycle qu'au premier : rien ne s'accumule.
    expect(new Set(perCycle).size).toBe(1);
    // Aucun écouteur du contexte ne reste.
    expect(listen.mock.calls.length).toBe(unlisten.mock.calls.length);
  });
});

/**
 * Une console dont chaque canal du master porte SA raie : canal `c` à
 * (c + 1) × 400 Hz. Un canal au mauvais endroit s'entend à sa fréquence.
 */
function comb(
  ctx: BaseAudioContext,
  count: number,
  seconds: number,
): AudioNode {
  const buffer = ctx.createBuffer(count, Math.round(SR * seconds), SR);
  for (let c = 0; c < count; c++)
    buffer.getChannelData(c).set(sine((c + 1) * 400, -20, seconds, SR));
  const node = ctx.createBufferSource();
  node.buffer = buffer;
  node.start();
  return node;
}
/** Le canal de la console entendu sur cette prise (sa raie la plus forte), ou `null` : silence. */
function heardAt(x: Float32Array, t0: number, t1: number): number | null {
  if (peakIn(x, t0, t1) < 1e-4) return null;
  const amps = Array.from({ length: 8 }, (_, c) =>
    ampIn(x, (c + 1) * 400, t0, t1),
  );
  return amps.indexOf(Math.max(...amps));
}

describe("sorties (D25) — le retour MULTICANAL : un 5.1 ou un 7.1 sur les prises de la carte", () => {
  const BIG: ISceneOptions = { channels: 20, spatial: true, sinks: true };
  const card = (channels: readonly number[]) =>
    ({ kind: "context", channels }) as const;

  it.each([
    ["5.1", [6, 7, 8, 9, 10, 11]],
    ["5.1", [11, 6, 9, 8, 14, 7]],
    ["7.1", [8, 9, 10, 11, 12, 13, 14, 15]],
    ["7.1", [15, 8, 13, 10, 9, 14, 11, 12]],
  ] as const)(
    "%s sur %j : chaque canal sur SA prise, au bit près et au même échantillon que l'écoute",
    async (layout, jacks) => {
      const x = await render(0.4, BIG, (s) => {
        s.desk.listen({ mode: "speakers", layout });
        comb(s.ctx, jacks.length, 0.4).connect(s.desk.master.input);
        const out = s.desk.addOutput("pgm", {
          source: "master",
          destination: card(jacks),
          format: layout,
        });
        expect(out.channels).toBe(jacks.length);
        expect(out.format).toBe(layout);
        expect(out.aligned).toBe(true);
      });
      jacks.forEach((jack, c) => {
        expect(heardAt(ch(x, jack), 0.2, 0.39)).toBe(c);
        // Une fois l'écoute montée (son fondu d'entrée, D5 ; le départ n'en a pas).
        expect(
          maxDifference(cut(ch(x, jack), 0.2, 0.39), cut(ch(x, c), 0.2, 0.39)),
        ).toBe(0);
      });
      for (let c = jacks.length; c < 20; c++)
        if (!(jacks as readonly number[]).includes(c))
          expect([
            c,
            peakIn(ch(x, c), 0, 0.39),
            heardAt(ch(x, c), 0.2, 0.39),
          ]).toEqual([c, 0, null]);
    },
  );

  it("un sous-groupe (« stem ») : lui seul, avec son retard et son fader ; l'écoute n'a pas changé", async () => {
    const scene = (stem: boolean): Promise<Float32Array[]> =>
      render(0.5, BIG, (s) => {
        s.desk.listen(FIVE);
        const g = s.desk.addGroup("g");
        comb(s.ctx, 6, 0.5).connect(g.input);
        if (!stem) return;
        const out = s.desk.addOutput("stem", {
          source: "g",
          destination: card([6, 7, 8, 9, 10, 11]),
          format: "5.1",
          delayMs: 10,
        });
        out.fader(-6);
      });
    const x = await scene(true);
    const alone = await scene(false);
    for (let c = 0; c < 6; c++) {
      expect(maxDifference(ch(x, c), ch(alone, c))).toBe(0);
      expect(heardAt(ch(x, 6 + c), 0.3, 0.49)).toBe(c);
      expect(ampIn(ch(x, 6 + c), (c + 1) * 400, 0.3, 0.49)).toBeCloseTo(-26, 1);
    }
    // La musique au centre de l'écoute (−20 dBFS, 1 kHz) n'est pas dans le stem.
    expect(ampIn(ch(x, 6), 1000, 0.3, 0.49)).toBeLessThan(-80);
  });

  it("refus codés, sans trace : autre format que l'écoute, auxiliaire, mix-minus, flux, mauvais compte ; listen refusé tant qu'il est ouvert", () => {
    const s = open(0.1, BIG);
    s.desk.addAux("x1");
    s.desk.listen(FIVE);
    const six = [6, 7, 8, 9, 10, 11];
    const before = JSON.stringify([s.graph.dump(), s.desk.cardChannels]);
    const ask = (
      source: string,
      format: "5.1" | "7.1",
      channels: readonly number[],
    ): string =>
      faultOf(() =>
        s.desk.addOutput("m", { source, format, destination: card(channels) }),
      );
    expect(ask("master", "7.1", [6, 7, 8, 9, 10, 11, 12, 13])).toBe(
      "unsupported",
    );
    expect(ask("x1", "5.1", six)).toBe("unsupported");
    expect(ask("master", "5.1", [6, 7])).toBe("unsupported");
    expect(ask("master", "5.1", [5, 6, 7, 8, 9, 10])).toBe("unsupported");
    expect(
      faultOf(() =>
        s.desk.addOutput("m", {
          source: { from: "master", exclude: [] },
          format: "5.1",
          destination: card(six),
        }),
      ),
    ).toBe("unsupported");
    expect(JSON.stringify([s.graph.dump(), s.desk.cardChannels])).toBe(before);
    expect(ask("master", "5.1", six)).toBe("accepté");
    expect(faultOf(() => s.desk.listen({ mode: "stereo" }))).toBe(
      "unsupported",
    );
    expect(faultOf(() => s.desk.listen(SEVEN))).toBe("unsupported");
    // Le mode en service, redemandé : sans effet.
    expect(faultOf(() => s.desk.listen(FIVE))).toBe("accepté");
    expect(s.desk.listening).toEqual(FIVE);
    s.desk.removeOutput("m");
    expect(faultOf(() => s.desk.listen({ mode: "stereo" }))).toBe("accepté");
    // Écoute stéréo : aucun bus n'a de 5.1 à donner.
    expect(ask("master", "5.1", six)).toBe("unsupported");
  });

  it("le témoin par canal : chaque canal à SON niveau, un canal muet se voit ; refermé, ses nœuds sont rendus", async () => {
    const peak = new Float32Array(6);
    const rms = new Float32Array(6);
    let gone = false;
    await render(0.4, BIG, async (s, at) => {
      s.desk.listen(FIVE);
      const buffer = s.ctx.createBuffer(6, SR, SR);
      // −10, −20 … dBFS ; le LFE (3) muet.
      for (const c of [0, 1, 2, 4, 5])
        buffer.getChannelData(c).set(sine(1000, -10 * (c + 1), 1, SR));
      const node = s.ctx.createBufferSource();
      node.buffer = buffer;
      node.start();
      node.connect(s.desk.master.input);
      s.a.mute(true);
      const out = s.desk.addOutput("m", {
        source: "master",
        format: "5.1",
        destination: card([6, 7, 8, 9, 10, 11]),
      });
      const splitters = vi.spyOn(s.ctx, "createChannelSplitter");
      const meter = await out.openMeter({ loudness: false });
      const cuts = made(splitters).map((n) =>
        vi.spyOn(n as AudioNode, "disconnect"),
      );
      expect(meter.channels?.count).toBe(6);
      at(0.3, () => {
        meter.channels?.read(peak, rms);
        meter.remove();
        gone = cuts.every((c) => c.mock.calls.length > 0);
      });
    });
    for (const c of [0, 1, 2, 4, 5]) {
      expect(peak[c]).toBeCloseTo(-10 * (c + 1), 0);
      expect(rms[c]).toBeCloseTo(-10 * (c + 1) - 3, 0);
    }
    expect(peak[3]).toBe(-Infinity);
    expect(gone).toBe(true);
  });

  it("la sonie d'un retour prend les poids de sa disposition (BS.1770-4, tableau 3)", async () => {
    const s = open(0.1, BIG);
    s.desk.listen(FIVE);
    const out = s.desk.addOutput("m", {
      source: "master",
      format: "5.1",
      destination: card([6, 7, 8, 9, 10, 11]),
    });
    const seen: AudioWorkletNodeOptions[] = [];
    Object.defineProperty(s.ctx, "audioWorklet", {
      value: { addModule: () => Promise.resolve() },
    });
    vi.stubGlobal(
      "AudioWorkletNode",
      class {
        port = {
          addEventListener: () => undefined,
          start: () => undefined,
        };
        constructor(_: unknown, __: string, o: AudioWorkletNodeOptions) {
          seen.push(o);
          return Object.assign(s.ctx.createGain(), this);
        }
      },
    );
    await out.openMeter();
    expect(seen[0]?.channelCount).toBe(6);
    const weights: unknown = Reflect.get(
      Object(seen[0]?.processorOptions),
      "weights",
    );
    expect(Array.from(weights as Float64Array)).toEqual([
      1, 1, 1, 0, 1.41, 1.41,
    ]);
  });
});

describe("sorties (D25) — le PATCH DE SORTIE de l'écoute", () => {
  const BIG: ISceneOptions = { channels: 20, spatial: true, sinks: true };

  it("un cycle de trois : `jacks[c]` est la prise du canal c (et non l'inverse) ; loin des six premières aussi", async () => {
    for (const jacks of [
      [1, 2, 0, 3, 4, 5],
      [9, 7, 12, 6, 11, 8],
    ]) {
      const x = await render(0.4, BIG, (s) => {
        s.desk.listen(FIVE);
        s.desk.patch(jacks);
        s.a.mute(true);
        comb(s.ctx, 6, 0.4).connect(s.desk.master.input);
        expect(s.desk.patchStandard).toBe(false);
        expect(
          s.desk.cardChannels.flatMap((o, k) => (o === "monitor" ? [k] : [])),
        ).toEqual([...jacks].toSorted((a, b) => a - b));
      });
      for (let k = 0; k < 20; k++) {
        const c = jacks.indexOf(k);
        expect(heardAt(ch(x, k), 0.2, 0.39)).toBe(c < 0 ? null : c);
      }
    }
  });

  it("l'écoute stéréo sur 2-3, le programme sur 0-1 ; un son mono y sort des deux côtés", async () => {
    const x = await render(0.4, BIG, (s) => {
      s.desk.patch([2, 3]);
      s.desk.addOutput("pgm", {
        source: "master",
        format: "stereo",
        destination: { kind: "context", channels: [0, 1] },
      });
      const mono = s.ctx.createOscillator();
      mono.frequency.value = 3000;
      mono.start();
      s.graph.connect({ id: "voix", output: mono }, s.graph.speakers, {
        gainDb: -30,
      });
    });
    for (const c of [0, 1]) {
      expect(ampIn(ch(x, c), 1000, 0.2, 0.39)).toBeGreaterThan(-30);
      expect(ampIn(ch(x, 2 + c), 1000, 0.2, 0.39)).toBeCloseTo(
        ampIn(ch(x, c), 1000, 0.2, 0.39),
        2,
      );
      expect(ampIn(ch(x, 2 + c), 3000, 0.2, 0.39)).toBeCloseTo(-30, 1);
    }
  });

  it("un patch par mode, vérifié par listen ; refus codés sans trace ; null rend l'ordre standard, sans un nœud", () => {
    const s = open(0.1, BIG);
    const far = [6, 7, 8, 9, 10, 11];
    s.desk.patch(far, FIVE);
    expect(s.desk.patchStandard).toBe(true);
    s.desk.addAux("x1");
    const take = (id: string, k: number): string =>
      faultOf(() =>
        s.desk.addOutput(id, {
          source: "x1",
          destination: { kind: "context", channels: [k] },
        }),
      );
    expect(take("r", 7)).toBe("accepté");
    const before = JSON.stringify([s.graph.dump(), s.desk.cardChannels]);
    // Une prise du 5.1 déclaré est tenue : refusé, jamais un retour muet à l'ordre standard.
    expect(faultOf(() => s.desk.listen(FIVE))).toBe("unsupported");
    for (const bad of [[7, 3], [1, 1], [0], [0, 20], [0, -1], [0, 1.5]])
      expect(faultOf(() => s.desk.patch(bad))).toBe("unsupported");
    expect(JSON.stringify([s.graph.dump(), s.desk.cardChannels])).toBe(before);
    s.desk.removeOutput("r");
    s.desk.listen(FIVE);
    expect(s.desk.patchStandard).toBe(false);
    // L'écoute a quitté 0 … 5 : elles sont libres.
    expect(take("r", 0)).toBe("accepté");
    expect(take("q", 8)).toBe("unsupported");
    // L'ordre standard prendrait la 0, tenue.
    expect(faultOf(() => s.desk.patch(null))).toBe("unsupported");
    s.desk.removeOutput("r");
    s.desk.patch(null);
    expect(s.desk.patchStandard).toBe(true);
    expect(s.graph.speakerPatch).toBeNull();
    expect(s.graph.speakers.input).toBe(s.ctx.destination);
  });

  it.each([1000, 300])(
    "posé en plein son (%i Hz) : l'écoute change de prises sans clic, un retour et le casque de la carte n'entendent RIEN",
    async (hz) => {
      const scene = (patched: boolean): Promise<Float32Array[]> =>
        render(1, { ...BIG, live: true }, (s, at) => {
          s.a.mute(true);
          const node = player(s.ctx, sine(hz, -20, 1, SR));
          node.connect(s.desk.master.input);
          s.desk.listen(FIVE);
          s.desk.addOutput("casque", {
            source: "master",
            format: "binaural",
            decoder: KU100,
            destination: { kind: "context", channels: [12, 13] },
          });
          s.desk.addOutput("pgm", {
            source: "master",
            format: "5.1",
            destination: {
              kind: "context",
              channels: [14, 15, 16, 17, 18, 19],
            },
          });
          if (patched)
            at(0.4, () => {
              s.desk.patch([6, 7, 8, 9, 10, 11]);
              // Avant le fond du creux, les prises d'avant et d'après sont tenues.
              const held = s.desk.cardChannels;
              expect(held[0]).toBe("monitor");
              expect(held[6]).toBe("monitor");
            });
          for (let k = 1; k < 99; k++)
            at((k + 0.5) / 100, () => {
              s.clock.flush();
            });
        });
      const x = await scene(true);
      const still = await scene(false);
      for (let c = 12; c < 20; c++)
        expect(maxDifference(ch(x, c), ch(still, c))).toBe(0);
      expect(peakIn(ch(x, 14), 0.3, 0.9)).toBeGreaterThan(0.05);
      // De la prise 0 à la prise 6, au même niveau, sans discontinuité (D5).
      expect(peakIn(ch(x, 0), 0.6, 0.99)).toBe(0);
      expect(ampIn(ch(x, 6), hz, 0.8, 0.99)).toBeCloseTo(
        ampIn(ch(x, 0), hz, 0.3, 0.39),
        1,
      );
      const steady = curveIn(ch(x, 0), 0.3, 0.39);
      expect(curveIn(ch(x, 0), 0.3, 0.99) / steady).toBeLessThanOrEqual(1.44);
      expect(curveIn(ch(x, 6), 0.3, 0.99) / steady).toBeLessThanOrEqual(1.44);
    },
  );

  it("`speakerPatch` non plus ne creuse pas un casque branché sur la carte", async () => {
    const scene = (patched: boolean): Promise<Float32Array[]> =>
      render(0.8, { ...BIG, live: true }, (s, at) => {
        s.desk.listen(FIVE);
        s.desk.addOutput("casque", {
          source: "master",
          format: "binaural",
          decoder: KU100,
          destination: { kind: "context", channels: [12, 13] },
        });
        if (patched)
          at(0.4, () => {
            s.desk.speakerPatch([1, 0, 2, 3, 4, 5]);
          });
        for (let k = 1; k < 79; k++)
          at((k + 0.5) / 100, () => {
            s.clock.flush();
          });
      });
    const x = await scene(true);
    const still = await scene(false);
    expect(peakIn(ch(x, 12), 0.4, 0.79)).toBeGreaterThan(0.01);
    for (const c of [12, 13])
      expect(maxDifference(ch(x, c), ch(still, c))).toBe(0);
  });

  it("patch pendant un solo, : le son attendu, sur les nouvelles prises", async () => {
    const x = await render(1, { ...BIG, live: true }, (s, at) => {
      const b = s.desk.addChannel("b", {
        node: player(s.ctx, sine(3000, -20, 1, SR)),
        kind: "voice",
      });
      b.solo(true);
      at(0.4, () => {
        s.desk.patch([4, 5]);
      });
      for (let k = 1; k < 99; k++)
        at((k + 0.5) / 100, () => {
          s.clock.flush();
        });
    });
    expect(ampIn(ch(x, 4), 3000, 0.7, 0.99)).toBeGreaterThan(-40);
    expect(ampIn(ch(x, 4), 1000, 0.7, 0.99)).toBeLessThan(-70);
    expect(peakIn(ch(x, 0), 0.7, 0.99)).toBe(0);
    expect(ampIn(ch(x, 0), 3000, 0.2, 0.39)).toBeCloseTo(
      ampIn(ch(x, 4), 3000, 0.7, 0.99),
      1,
    );
  });

  it("mémoire : 200 cycles (patch, retour 5.1 mesuré par canal, patch rendu en cours) — chaque nœud débranché, rien ne grossit", async () => {
    const s = open(0.1, { ...BIG, live: true, liveGraph: true });
    // Un rendez-vous attend l'horloge du contexte : elle avance d'une seconde.
    let now = 0;
    Object.defineProperty(s.ctx, "currentTime", { get: () => now });
    const settle = (): void => {
      now += 1;
      s.clock.flush();
    };
    s.clock.capture(() => {
      s.desk.listen(FIVE);
    });
    settle();
    const cuts: { mock: { calls: unknown[] } }[] = [];
    const watch = <N extends AudioNode>(node: N): N => {
      const seen: AudioNode = node;
      cuts.push(vi.spyOn(seen, "disconnect"));
      return node;
    };
    const gain = s.ctx.createGain.bind(s.ctx);
    const splitter = s.ctx.createChannelSplitter.bind(s.ctx);
    const merger = s.ctx.createChannelMerger.bind(s.ctx);
    vi.spyOn(s.ctx, "createGain").mockImplementation(() => watch(gain()));
    vi.spyOn(s.ctx, "createChannelSplitter").mockImplementation((n) =>
      watch(splitter(n)),
    );
    vi.spyOn(s.ctx, "createChannelMerger").mockImplementation((n) =>
      watch(merger(n)),
    );
    const state = (): string =>
      JSON.stringify([
        s.graph.dump(),
        s.desk.cardChannels,
        s.graph.speakerPatch,
      ]);
    const before = state();
    const perCycle: number[] = [];
    for (let i = 0; i < 200; i++) {
      const from = cuts.length;
      s.clock.capture(() => {
        s.desk.patch([6, 7, 8, 9, 10, 11]);
      });
      settle();
      const out = s.desk.addOutput("m", {
        source: "master",
        format: "5.1",
        destination: { kind: "context", channels: [14, 15, 16, 17, 18, 19] },
      });
      await out.openMeter({ loudness: false });
      s.clock.capture(() => {
        s.desk.patch([0, 1, 7, 3, 4, 5]);
        s.desk.patch(null);
        s.desk.removeOutput("m");
      });
      settle();
      expect(s.clock.pending()).toBe(0);
      expect(state()).toBe(before);
      perCycle.push(cuts.length - from);
    }
    // Le tronc, posé au premier patch, reste : un nœud pour toute la console.
    expect(new Set(perCycle.slice(1)).size).toBe(1);
    s.clock.capture(() => {
      s.desk.dispose();
    });
    settle();
    expect(cuts.filter((c) => c.mock.calls.length === 0)).toHaveLength(0);
    expect(s.graph.speakers.input).toBe(s.ctx.destination);
  });
});
