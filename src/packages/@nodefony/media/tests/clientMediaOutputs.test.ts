/*
 * Les SORTIES de la console (ADR `0034-media-contrat.md`, D25, étape 1) : le modèle
 * de sortie (`IConsoleOutput` : source, format, retard, fader et mute en
 * fondu, mesure, destination), la sortie PROGRAMME (le master vers la sortie
 * du contexte) et les sorties en flux portées dessus. Les critères de D6
 * (sorties en flux, mix-minus) restent dans `clientMediaRender.test.ts`.
 *
 * Rendu réel sous Node (`node-web-audio-api`). Le temps réel est simulé
 * comme dans `clientMediaSpatialConsole.test.ts` : la console se croit en
 * temps réel, ses minuteurs sont tenus à la main, à l'heure du RENDU.
 */
import { AudioWorkletNode, OfflineAudioContext } from "node-web-audio-api";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ListeningMode } from "../src/model/spatial";
import { silentStereo } from "../src/web/engine/taps/LevelTap";
import {
  OUTPUT_DELAY_MAX_MS,
  createConsole,
} from "../src/web/console/Console";
import type {
  IConsole,
  IConsoleChannel,
  IConsoleOutput,
} from "../src/web/console/Console";
import {
  MediaGraphError,
  createAudioGraph,
} from "../src/web/engine/AudioGraph";
import type { IAudioGraph } from "../src/web/engine/AudioGraph";
import { consolePlacement } from "../src/web/spatial/ConsolePlacement";
import { KU100 } from "../src/web/spatial/ku100";
import { maxDifference, sine } from "../src/web/testing/signals";
import { renderScene } from "./offlineRender";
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
    return e instanceof MediaGraphError ? e.fault : `autre : ${String(e)}`;
  }
}

/** Le code du refus d'une promesse ; « accepté » si elle tient. */
async function rejection(p: Promise<unknown>): Promise<string> {
  try {
    await p;
    return "accepté";
  } catch (e) {
    return e instanceof MediaGraphError ? e.fault : `autre : ${String(e)}`;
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
  const queue: { due: number; fn: () => void }[] = [];
  // Pendant un geste, le rendu hors ligne est suspendu : la console doit y
  // lire un contexte qui tourne, comme en temps réel.
  Object.defineProperty(ctx, "state", {
    configurable: true,
    get: () => "running",
  });
  const capture = <T>(act: () => T): T => {
    const real = globalThis.setTimeout;
    vi.stubGlobal("setTimeout", (fn: () => void, ms = 0) => {
      queue.push({ due: ctx.currentTime + ms / 1000, fn });
      return 0;
    });
    try {
      return act();
    } finally {
      vi.stubGlobal("setTimeout", real);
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
    const direct = out.output;
    out.delay(20);
    expect(out.delayMs).toBe(20);
    expect(out.output).not.toBe(direct);
    const [line] = made(create);
    if (line === undefined) throw new Error("aucune ligne à retard");
    const cutLine = vi.spyOn(line, "disconnect");
    out.delay(0);
    expect(out.output).toBe(direct);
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
      expect(pgm.output).toBe(s.desk.masterOutput);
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
