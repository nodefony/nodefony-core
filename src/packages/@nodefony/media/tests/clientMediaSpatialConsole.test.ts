/*
 * Spatialisation dans la CONSOLE (ADR `0034-media-contrat.md`, D14 ; nodefony-core#1098) :
 * `createConsole(graph, { spatial: consolePlacement })`, `channel.place()`,
 * `channel.diffuse()`, `console.listen()` ; et les fonctions pures qui
 * l'accompagnent (paire stéréo, repli ITU-R BS.775, poids BS.1770).
 *
 * Rendu réel sous Node (`node-web-audio-api`, `OfflineAudioContext` jusqu'à
 * 32 canaux). Hors ligne, la console n'a aucun minuteur : un mode qui rend
 * des canaux garde ses canaux en trop, muets (cf `listen`).
 */
import { AudioWorkletNode, OfflineAudioContext } from "node-web-audio-api";
import { afterEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import { MediaPolicyError } from "../src/model/policy";
import { LOUDNESS } from "../src/model/loudness";
import {
  SPEAKER_LAYOUTS,
  sphericalHarmonics,
  SpatialError,
  discreteRoute,
  downmixMatrix,
  loudnessWeights,
  stereoPair,
  stereoPan,
  vbapGains,
} from "../src/model/spatial";
import type {
  ISourcePosition,
  ISpeaker,
  ListeningMode,
  StageShape,
} from "../src/model/spatial";
import { RAMP_TAU_S, dbToGain } from "../src/model/units";
import type { SourceKind } from "../src/model/types";
import {
  LISTEN_DIP_S,
  createConsole,
} from "../src/web/console/Console";
import type {
  IConsole,
  IConsoleChannel,
  ISpatialKit,
} from "../src/web/console/Console";
import { createChannelStrip } from "../src/web/console/ChannelStrip";
import { DIALOGUE } from "../src/web/console/presets";
import type { IChannelStrip } from "../src/web/console/ChannelStrip";
import {
  MediaGraphError,
  createAudioGraph,
} from "../src/web/engine/AudioGraph";
import type {
  IAudioGraph,
  IInlet,
} from "../src/web/engine/AudioGraph";
import { createLoudnessTap } from "../src/web/engine/taps/LoudnessTap";
import { createPeakBank } from "../src/web/engine/taps/PeakBank";
import {
  consolePlacement,
  meterChannels,
} from "../src/web/spatial/ConsolePlacement";
import { maxDifference, sine } from "../src/web/testing/signals";
import { renderScene } from "./offlineRender";
import type { At } from "./offlineRender";
import { KU100 } from "../src/web/spatial/ku100";
import type { IBinauralFilters } from "../src/model/spatial";
/** Le décodeur binaural de la tête KU100 (D22) : exigé au casque, ignoré ailleurs. */
const HP = { decoder: KU100 };

vi.setConfig({ testTimeout: 60_000 });

const SR = 48_000;
const SEVEN_ONE: ListeningMode = { mode: "speakers", layout: "7.1" };
const FIVE_ONE: ListeningMode = { mode: "speakers", layout: "5.1" };
const STEREO: ListeningMode = { mode: "stereo" };
const BINAURAL: ListeningMode = { mode: "binaural" };
const HALF = Math.SQRT1_2;
/** Les rampes de départ (τ = 10 ms) et les fondus croisés sont finis. */
const SETTLED = 0.15;
/** Le creux d'un changement de mode posé à t = 0 est remonté (20 τ : sous le bit de poids faible). */
const RISEN = LISTEN_DIP_S + 20 * RAMP_TAU_S;
/**
 * En temps réel simulé, un câble qui part est débranché à 8 τ (−70 dB), comme
 * dans le graphe en temps réel ; hors ligne, il reste à zéro : l'écart
 * entre les deux, ≈ 1e-5 sur un signal à −20 dBFS.
 */
const LIVE_MIX = 3e-5;
/** Le mix « inchangé » : à un arrondi flottant près (cf clientMediaRender). */
const SAME_MIX = 1e-7;

// ── Mesures (pures) ──

const db = (x: number): number => (x > 0 ? 20 * Math.log10(x) : -Infinity);

function rmsOf(
  a: Float32Array | undefined,
  from = SETTLED,
  to?: number,
): number {
  if (a === undefined) return 0;
  const start = Math.round(from * SR);
  const end = to === undefined ? a.length : Math.round(to * SR);
  let s = 0;
  for (let i = start; i < end; i++) s += (a[i] ?? 0) ** 2;
  return Math.sqrt(s / (end - start));
}

/** Amplitude (crête) de la raie `hz` entre `t0` et `t1`, par corrélation. */
function ampIn(
  x: Float32Array | undefined,
  hz: number,
  t0: number,
  t1: number,
): number {
  if (x === undefined) return 0;
  const from = Math.round(t0 * SR);
  const to = Math.round(t1 * SR);
  let c = 0;
  let s = 0;
  for (let i = from; i < to; i++) {
    const w = (2 * Math.PI * hz * i) / SR;
    c += (x[i] ?? 0) * Math.cos(w);
    s += (x[i] ?? 0) * Math.sin(w);
  }
  return (2 * Math.hypot(c, s)) / (to - from);
}

/** Plus grande dérivée seconde après `from` : une discontinuité s'y voit. */
function curve(a: Float32Array | undefined, from: number): number {
  if (a === undefined) return 0;
  let m = 0;
  for (let i = Math.round(from * SR) + 2; i < a.length; i++)
    m = Math.max(
      m,
      Math.abs((a[i] ?? 0) - 2 * (a[i - 1] ?? 0) + (a[i - 2] ?? 0)),
    );
  return m;
}

/** Plus grande crête d'un canal après `from`. */
function peak(a: Float32Array | undefined, from = SETTLED): number {
  if (a === undefined) return 0;
  let p = 0;
  for (let i = Math.round(from * SR); i < a.length; i++)
    p = Math.max(p, Math.abs(a[i] ?? 0));
  return p;
}

// ── Rendu ──

/** Un tampon lu dès t = 0 : un canal, ou deux. */
function player(
  ctx: BaseAudioContext,
  left: Float32Array,
  right?: Float32Array,
): AudioBufferSourceNode {
  const buffer = ctx.createBuffer(right === undefined ? 1 : 2, left.length, SR);
  buffer.getChannelData(0).set(left);
  if (right !== undefined) buffer.getChannelData(1).set(right);
  const node = ctx.createBufferSource();
  node.buffer = buffer;
  node.start();
  return node;
}

interface IScene {
  ctx: OfflineAudioContext;
  graph: IAudioGraph;
  desk: IConsole;
  /** Une voix mono déclarée. */
  voice(id: string, hz: number, dbfs?: number): IConsoleChannel;
  /** Une musique stéréo : `hz` à gauche, `hzRight` à droite. */
  music(
    id: string,
    hz: number,
    hzRight: number,
    kind?: SourceKind,
  ): IConsoleChannel;
}

/** Rend une console à `channels` canaux ; `build` la règle et programme ses gestes. */
/**
 * Fait `make` sous un `AudioContext` qui EST l'`OfflineAudioContext` : la
 * console créée là se croit en temps réel (elle lit `AudioContext` à sa
 * création, et arme ses minuteurs). Le global est rendu AUSSITÔT : un rendu
 * hors ligne fait ensuite dans le même test reste hors ligne. (Laissé en
 * place jusqu'à la fin du test, il faisait d'un rendu « hors ligne » un rendu
 * à minuteurs du mur, sans horloge capturée : son résultat dépendait de la
 * charge de la machine.)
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

function render(
  seconds: number,
  build: (scene: IScene, at: At) => void,
  options: {
    channels?: number;
    kit?: boolean | ISpatialKit;
    live?: boolean;
  } = {},
): Promise<Float32Array[]> {
  return renderScene((at) => {
    const ctx = new OfflineAudioContext(
      options.channels ?? 8,
      Math.round(SR * seconds),
      SR,
    );
    const graph = createAudioGraph(ctx);
    const make = () =>
      createConsole(
        graph,
        options.kit === false
          ? {}
          : {
              spatial:
                options.kit === true || options.kit === undefined
                  ? consolePlacement
                  : options.kit,
            },
      );
    const desk = options.live === true ? asRealtime(make) : make();
    build(
      {
        ctx,
        graph,
        desk,
        voice: (id, hz, dbfs = -20) =>
          desk.addChannel(id, {
            node: player(ctx, sine(hz, dbfs, seconds, SR)),
            kind: "voice",
            layout: "mono",
          }),
        music: (id, hz, hzRight, kind = "music") =>
          desk.addChannel(id, {
            node: player(
              ctx,
              sine(hz, -20, seconds, SR),
              sine(hzRight, -20, seconds, SR),
            ),
            kind,
          }),
      },
      at,
    );
    return ctx;
  });
}

/** Le code d'une `SpatialError` levée par `fn`. */
function faultOf(fn: () => unknown): string | undefined {
  try {
    fn();
    return undefined;
  } catch (e) {
    return e instanceof SpatialError ? e.reason : `autre : ${String(e)}`;
  }
}

/** Les canaux qui portent quelque chose (au-dessus de −100 dBFS en régime établi). */
const live = (x: Float32Array[], from = SETTLED): number[] =>
  x.flatMap((c, i) => (db(rmsOf(c, from)) > -100 ? [i] : []));

/** Les minuteurs de la console, tenus à la main, à l'heure du RENDU. */
interface IClock {
  /** Exécute `act` ; les minuteurs qu'il pose sont gardés, avec leur échéance. */
  capture<T>(act: () => T): T;
  /** Lance ceux qui sont dus (`all` : aussi tous ceux qui attendent, dus ou pas). */
  flush(all?: boolean): void;
  /** Combien attendent. */
  pending(): number;
  /** Les délais demandés, en ms, dans l'ordre. */
  readonly delays: number[];
  /**
   * L'état que la console lit (`ctx.state`) : `running` au départ — le rendu
   * hors ligne figure un contexte qui tourne ; le changer émet `statechange`.
   */
  state(next: AudioContextState): void;
}

function makeClock(ctx: BaseAudioContext): IClock {
  const queue: { due: number; fn: () => void }[] = [];
  const delays: number[] = [];
  let state: AudioContextState = "running";
  Object.defineProperty(ctx, "state", { configurable: true, get: () => state });
  const capture = <T>(act: () => T): T => {
    const real = globalThis.setTimeout;
    vi.stubGlobal("setTimeout", (fn: () => void, ms = 0) => {
      queue.push({ due: ctx.currentTime + ms / 1000, fn });
      delays.push(ms);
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
      // `all` : ceux qui attendent déjà, même pas dus (un minuteur du mur en
      // avance sur le rendu) ; ceux qu'ils posent attendent leur heure.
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
    delays,
    state(next) {
      state = next;
      capture(() => ctx.dispatchEvent(new Event("statechange")));
    },
  };
}

/**
 * Comme `render`, mais la console se croit en TEMPS RÉEL (`AudioContext`
 * est l'`OfflineAudioContext`) : ses minuteurs existent, et le test les
 * lance quand il veut (`clock.flush`) — à l'heure, ou en retard.
 */
function renderLive(
  seconds: number,
  build: (scene: IScene, at: At, clock: IClock) => void,
  options: { channels?: number } = {},
): Promise<Float32Array[]> {
  return render(
    seconds,
    (scene, at) => {
      const clock = makeClock(scene.ctx);
      const timed: At = (t, act) => {
        at(t, () => clock.capture(act));
      };
      clock.capture(() => {
        build(scene, timed, clock);
      });
    },
    { ...options, live: true },
  );
}

/** Une sortie en flux du master, seule entendue : les haut-parleurs se taisent. */
/**
 * Les haut-parleurs se taisent : tout câble que la console y pose (master,
 * décodeur binaural au casque, D22 ; solo) part dans un bus muet, relié à
 * rien. Seul ce que le test branche lui-même sur la destination sort. À
 * appeler AVANT tout changement de mode (le câble du moment est celui du
 * master).
 */
function silenceSpeakers(s: IScene): void {
  if (s.desk.masterOutput !== s.desk.master.output)
    throw new Error("silenceSpeakers : à appeler avant le changement de mode");
  const dead = s.graph.createBus("haut-parleurs-muets");
  const to = (inlet: IInlet): IInlet =>
    inlet.id === s.graph.speakers.id ? dead : inlet;
  const connect = s.graph.connect.bind(s.graph);
  const disconnect = s.graph.disconnect.bind(s.graph);
  vi.spyOn(s.graph, "connect").mockImplementation((from, inlet, options) =>
    connect(from, to(inlet), options),
  );
  vi.spyOn(s.graph, "disconnect").mockImplementation((from, inlet) => {
    disconnect(from, to(inlet));
  });
  disconnect(s.desk.master, s.graph.speakers);
  connect(s.desk.master, dead);
}

function recording(s: IScene): void {
  const rec = s.desk.addOutput("rec", {
    source: "master",
    destination: { kind: "stream" },
    format: "stereo",
  });
  silenceSpeakers(s);
  rec.output.connect(s.ctx.destination);
}

/** Plus grande dérivée seconde entre `t0` et `t1`. */
function curveIn(a: Float32Array | undefined, t0: number, t1: number): number {
  if (a === undefined) return 0;
  let m = 0;
  const end = Math.min(a.length, Math.round(t1 * SR));
  for (let i = Math.round(t0 * SR) + 2; i < end; i++)
    m = Math.max(
      m,
      Math.abs((a[i] ?? 0) - 2 * (a[i - 1] ?? 0) + (a[i - 2] ?? 0)),
    );
  return m;
}

/** Plus grand pas entre deux échantillons entre `t0` et `t1`. */
function stepIn(a: Float32Array | undefined, t0: number, t1: number): number {
  if (a === undefined) return 0;
  let m = 0;
  for (let i = Math.round(t0 * SR); i < Math.round(t1 * SR); i++)
    m = Math.max(m, Math.abs((a[i] ?? 0) - (a[i - 1] ?? 0)));
  return m;
}

/** Le premier instant où |x| passe sous `level`, après `from` (s). */
function crossing(
  x: Float32Array | undefined,
  level: number,
  from: number,
): number {
  if (x === undefined) return NaN;
  for (let i = Math.round(from * SR); i < x.length; i++)
    if (Math.abs(x[i] ?? 0) < level) return i / SR;
  return NaN;
}

// ── Le modèle ──

describe("console spatialisée — modèle (pur)", () => {
  it("paire stéréo : [0, 1] en 5.1 et 7.1 ; paire avant ailleurs ; sinon les plus proches de ±30°", () => {
    expect(stereoPair("5.1")).toEqual([0, 1]);
    expect(stereoPair("7.1")).toEqual([0, 1]);
    const swapped: ISpeaker[] = [
      { channel: 0, azimuth: 30 },
      { channel: 1, azimuth: -30 },
    ];
    expect(stereoPair(swapped)).toEqual([1, 0]);
    const late: ISpeaker[] = [
      { channel: 0, azimuth: 0, lfe: true },
      { channel: 1, azimuth: 180 },
      { channel: 2, azimuth: -45 },
      { channel: 3, azimuth: 45 },
    ];
    expect(stereoPair(late)).toEqual([2, 3]);
    // Pas de paire avant : un centre seul, ou un trio 0°, ±120°.
    expect(stereoPair([{ channel: 0, azimuth: 0 }])).toEqual([0, 0]);
    const trio: ISpeaker[] = [
      { channel: 0, azimuth: 120 },
      { channel: 1, azimuth: 0 },
      { channel: 2, azimuth: -120 },
    ];
    expect(stereoPair(trio)).toEqual([1, 1]);
  });

  it("repli ITU-R BS.775 : 5.1 et 7.1 aux coefficients de la norme, LFE omis, aucune normalisation", () => {
    expect([...downmixMatrix("5.1")]).toEqual([
      1,
      0,
      HALF,
      0,
      HALF,
      0,
      0,
      1,
      HALF,
      0,
      0,
      HALF,
    ]);
    expect([...downmixMatrix("7.1")]).toEqual([
      1,
      0,
      HALF,
      0,
      HALF,
      0,
      HALF,
      0,
      0,
      1,
      HALF,
      0,
      0,
      HALF,
      0,
      HALF,
    ]);
    // Disposition quelconque : la paire à 1, l'axe à √½ des deux côtés,
    // le reste à √½ de son côté ; un canal non déclaré, 0.
    const odd: ISpeaker[] = [
      { channel: 1, azimuth: 30 },
      { channel: 3, azimuth: -30 },
      { channel: 4, azimuth: 180 },
      { channel: 5, azimuth: 60, elevation: 45 },
    ];
    expect([...downmixMatrix(odd)]).toEqual([
      0,
      0,
      0,
      1,
      HALF,
      0,
      0,
      1,
      0,
      0,
      HALF,
      HALF,
    ]);
    // Une enceinte seule : √½ des deux côtés.
    expect([...downmixMatrix([{ channel: 0, azimuth: 40 }])]).toEqual([
      HALF,
      HALF,
    ]);
  });

  it("poids BS.1770-4 : 1,41 entre 60° et 120° sous 30° d'élévation, LFE 0", () => {
    expect([...loudnessWeights("5.1")]).toEqual([1, 1, 1, 0, 1.41, 1.41]);
    expect([...loudnessWeights("7.1")]).toEqual([1, 1, 1, 0, 1, 1, 1.41, 1.41]);
    const high: ISpeaker[] = [
      { channel: 0, azimuth: -90, elevation: 35 },
      { channel: 2, azimuth: 120 },
    ];
    expect([...loudnessWeights(high)]).toEqual([1, 0, 1.41]);
  });

  it("LUFS : stéréo sans poids = poids [1, 1] (même nombre) ; un surround pèse +1,49 dB ; le LFE ne compte pas", () => {
    const tone = sine(1000, -23, 3, SR);
    const silence = new Float32Array(tone.length);
    const measure = (
      channels: Float32Array[],
      weights?: ArrayLike<number>,
    ): number => {
      const m = LOUDNESS.createMeter(SR, channels.length, weights);
      m.process(channels, tone.length);
      return m.integrated;
    };
    const plain = measure([tone, tone]);
    expect(measure([tone, tone], [1, 1])).toBe(plain);
    expect(plain).toBeCloseTo(-23, 1);
    const w = loudnessWeights("5.1");
    const on = (c: number): Float32Array[] =>
      Array.from({ length: 6 }, (_, i) => (i === c ? tone : silence));
    expect(measure(on(4), w) - measure(on(0), w)).toBeCloseTo(
      10 * Math.log10(1.41),
      3,
    );
    expect(measure(on(2), w)).toBeCloseTo(measure(on(0), w), 9);
    expect(measure(on(3), w)).toBe(-Infinity);
  });
});

// ── Stéréo : rien ne change ──

describe("console spatialisée — mode stéréo (le défaut)", () => {
  it("place({ azimut }) sonne comme pan(sin(azimut)) d'une console sans le kit, une fois l'étage posé", async () => {
    const gestures = (placed: boolean) => (s: IScene, at: At) => {
      const a = s.voice("a", 1000);
      const b = s.music("b", 500, 700);
      at(0.1, () => {
        if (placed) {
          a.place({ azimuth: 30 });
          b.place({ azimuth: -135 });
        } else {
          a.pan(stereoPan(30));
          b.pan(stereoPan(-135));
        }
      });
    };
    const ref = await render(0.4, gestures(false), { channels: 2, kit: false });
    const x = await render(0.4, gestures(true), { channels: 2 });
    // La place est un étage après le mute (D14, 3b), inséré en fondu croisé :
    // le même son à l'arrondi flottant près, une fois le fondu fini.
    const after = (c: Float32Array | undefined) =>
      (c ?? new Float32Array(0)).subarray(Math.round((0.1 + SETTLED) * SR));
    expect(maxDifference(after(x[0]), after(ref[0]))).toBeLessThan(SAME_MIX);
    expect(maxDifference(after(x[1]), after(ref[1]))).toBeLessThan(SAME_MIX);
    expect(stereoPan(-135)).toBeCloseTo(-HALF, 12);
  });

  it("sans placement, la console avec le kit rend exactement la console sans lui", async () => {
    const scene = (s: IScene) => {
      s.voice("a", 1000).pan(0.4);
      s.music("b", 500, 700).fader(-6);
    };
    const ref = await render(0.2, scene, { channels: 2, kit: false });
    const x = await render(0.2, scene, { channels: 2 });
    expect(maxDifference(x[0] ?? [], ref[0] ?? [])).toBe(0);
    expect(maxDifference(x[1] ?? [], ref[1] ?? [])).toBe(0);
  });

  it("la distance est un gain : 2 m → −6 dB, la balance inchangée", async () => {
    const x = await render(
      0.4,
      (s) => {
        s.voice("a", 1000).place({ azimuth: 0, distance: 2 });
      },
      { channels: 2 },
    );
    expect(db(ampIn(x[0], 1000, 0.25, 0.4))).toBeCloseTo(-26.02, 1);
    expect(db(ampIn(x[1], 1000, 0.25, 0.4))).toBeCloseTo(-26.02, 1);
  });

  it("sans le kit : place, diffuse et un mode autre que stéréo lèvent `unsupported` ; stéréo passe", async () => {
    await render(
      0.01,
      ({ desk, voice }) => {
        const a = voice("a", 1000);
        const code = (fn: () => void): string => {
          try {
            fn();
            return "accepté";
          } catch (e) {
            return e instanceof MediaGraphError ? e.reason : String(e);
          }
        };
        expect(code(() => a.place({ azimuth: 30 }))).toBe("unsupported");
        expect(code(() => desk.listen(SEVEN_ONE, HP))).toBe("unsupported");
        expect(code(() => desk.listen(STEREO, HP))).toBe("accepté");
      },
      { channels: 2, kit: false },
    );
  });
});

// ── Enceintes ──

describe("console spatialisée — enceintes 7.1", () => {
  it("une voix à 0° sort au seul canal C ; à +30°, au seul R ; à +90°, au seul SR (canal 7)", async () => {
    for (const [azimuth, channel] of [
      [0, 2],
      [30, 1],
      [90, 7],
    ] as const) {
      const x = await render(0.3, ({ desk, voice }) => {
        desk.listen(SEVEN_ONE, HP);
        voice("a", 1000).place({ azimuth });
      });
      expect(live(x)).toEqual([channel]);
      expect(db(ampIn(x[channel], 1000, 0.2, 0.3))).toBeCloseTo(-20, 1);
    }
  });

  it("une stéréo placée devant garde ses deux canaux (±30°) : G sur L seul, D sur R seul", async () => {
    const x = await render(0.3, ({ desk, music }) => {
      desk.listen(SEVEN_ONE, HP);
      music("b", 500, 700).place({ azimuth: 0 });
    });
    expect(live(x)).toEqual([0, 1]);
    expect(db(ampIn(x[0], 500, 0.2, 0.3))).toBeCloseTo(-20, 1);
    expect(db(ampIn(x[0], 700, 0.2, 0.3))).toBeLessThan(-100);
    expect(db(ampIn(x[1], 700, 0.2, 0.3))).toBeCloseTo(-20, 1);
  });

  it("une tranche non placée (et un broadcast) sort en stéréo sur L et R, bit pour bit ; LFE nul", async () => {
    const x = await render(0.5, ({ desk, music }) => {
      desk.listen(SEVEN_ONE, HP);
      music("b", 500, 700);
      music("r", 300, 300, "broadcast");
    });
    expect(live(x)).toEqual([0, 1]);
    const ref = await render(0.5, ({ music }) => {
      music("b", 500, 700);
      music("r", 300, 300, "broadcast");
    });
    // Après le creux du changement de mode (posé à t = 0) et sa remontée.
    const after = (c: Float32Array | undefined) =>
      (c ?? new Float32Array(0)).subarray(Math.round(RISEN * SR));
    expect(maxDifference(after(x[0]), after(ref[0]))).toBeLessThan(SAME_MIX);
    expect(maxDifference(after(x[1]), after(ref[1]))).toBeLessThan(SAME_MIX);
  });

  it("sous-groupe à N canaux : une voix placée à −135° passe par lui et sort en BL (canal 4)", async () => {
    let channels = 0;
    const x = await render(0.3, ({ desk, voice }) => {
      desk.listen(SEVEN_ONE, HP);
      const g = desk.addGroup("voix");
      channels = g.channels;
      const a = voice("a", 1000);
      a.assign("voix", true);
      a.assign("master", false);
      a.place({ azimuth: -135 });
    });
    expect(channels).toBe(8);
    expect(live(x)).toEqual([4]);
  });

  it("solo PFL : le bus de solo (stéréo) sort sur L et R seulement ; le master est inchangé", async () => {
    const scene = (solo: boolean, separate: boolean) => (s: IScene, at: At) => {
      s.desk.listen(SEVEN_ONE, HP);
      if (separate) s.desk.setSoloRoute("separate");
      const a = s.voice("a", 1000);
      a.place({ azimuth: 0 });
      s.voice("b", 500).place({ azimuth: 90 });
      if (solo) at(0.1, () => a.solo(true));
    };
    const heard = await render(0.4, scene(true, false));
    expect(live(heard, 0.3)).toEqual([0, 1]);
    expect(db(ampIn(heard[0], 1000, 0.3, 0.4))).toBeCloseTo(-20, 1);
    expect(db(ampIn(heard[0], 500, 0.3, 0.4))).toBeLessThan(-85);
    const ref = await render(0.4, scene(false, true));
    const x = await render(0.4, scene(true, true));
    for (let c = 0; c < 8; c++)
      expect(maxDifference(x[c] ?? [], ref[c] ?? [])).toBeLessThan(SAME_MIX);
  });

  it("envoi post-fader d'une tranche placée : l'auxiliaire reçoit le signal AVANT placement, stéréo", async () => {
    const scene = (placed: boolean) => (s: IScene) => {
      s.desk.listen(SEVEN_ONE, HP);
      s.desk.addAux("x1");
      const a = s.voice("a", 1000);
      if (placed) a.place({ azimuth: 90, distance: 3 });
      a.send("x1", { db: 0 });
      s.desk.soloGroup("x1", true);
    };
    const ref = await render(0.3, scene(false));
    const x = await render(0.3, scene(true));
    expect(live(x)).toEqual([0, 1]);
    expect(maxDifference(x[0] ?? [], ref[0] ?? [])).toBeLessThan(SAME_MIX);
    expect(maxDifference(x[1] ?? [], ref[1] ?? [])).toBeLessThan(SAME_MIX);
  });

  it("solo d'un sous-groupe : son écoute AFL est son jumeau stéréo (le rendu du mode stéréo)", async () => {
    const x = await render(0.3, ({ desk, voice }) => {
      desk.listen(SEVEN_ONE, HP);
      desk.addGroup("voix");
      const a = voice("a", 1000);
      a.assign("voix", true);
      a.assign("master", false);
      a.place({ azimuth: 90 });
      desk.soloGroup("voix", true);
    });
    // À fond à droite, comme en stéréo : G + D sur R (−20 + 6 dB), rien à gauche.
    expect(live(x)).toEqual([1]);
    expect(db(ampIn(x[1], 1000, 0.2, 0.3))).toBeCloseTo(-13.98, 1);
  });

  it("diffusion `matrix` d'une musique : l'avant intact, l'ambiance vers les surrounds ; une voix ne se diffuse pas", async () => {
    const x = await render(0.3, ({ desk, music, voice }) => {
      desk.listen(SEVEN_ONE, HP);
      music("b", 500, 700).diffuse("matrix");
      expect(() => voice("a", 1000).diffuse("all")).toThrow(MediaPolicyError);
    });
    // La voix (non placée) et la musique sur L/R ; L − R vers 4 à 7.
    expect(live(x)).toEqual([0, 1, 4, 5, 6, 7]);
  });

  it("broadcast : place et diffuse refusés (MediaPolicyError)", async () => {
    await render(0.01, ({ desk, music }) => {
      desk.listen(SEVEN_ONE, HP);
      const r = music("r", 300, 300, "broadcast");
      let treatment = "";
      try {
        r.place({ azimuth: 30 });
      } catch (e) {
        if (e instanceof MediaPolicyError) treatment = e.treatment;
      }
      expect(treatment).toBe("placement");
      expect(() => r.diffuse("front")).toThrow(MediaPolicyError);
    });
  });
});

// ── Changement de mode ──

describe("console spatialisée — changement de mode d'écoute", () => {
  it("stéréo → 7.1 → casque → stéréo : places conservées (le son rendu), aucune discontinuité (D5)", async () => {
    const seen: string[] = [];
    const scene =
      (moves: boolean, start: ListeningMode = STEREO) =>
      (s: IScene, at: At) => {
        if (start.mode !== "stereo") s.desk.listen(start, HP);
        const a = s.voice("a", 1000);
        const b = s.music("b", 1000, 1000);
        a.place({ azimuth: 60 });
        b.place({ azimuth: -30, distance: 2 });
        if (!moves) return;
        const step = (t: number, mode: ListeningMode) =>
          at(t, () => {
            s.desk.listen(mode, HP);
            seen.push(s.desk.listening.mode);
          });
        step(0.25, SEVEN_ONE);
        step(0.5, BINAURAL);
        step(0.75, STEREO);
      };
    const x = await render(1, scene(true));
    // Chaque canal, rapporté au sinus le plus fort qu'il porte (D5 : ≤ × 1,44).
    const sineCurve = (amp: number) => amp * ((2 * Math.PI * 1000) / SR) ** 2;
    for (const c of x) {
      const amp = peak(c);
      if (amp < 1e-4) continue;
      expect(curve(c, SETTLED) / sineCurve(amp)).toBeLessThanOrEqual(1.44);
    }
    expect(seen).toEqual(["speakers", "binaural", "stereo"]);
    // Chaque mode sonne comme une console qui y est depuis le début : les
    // places ont suivi (comparé sur le son, canal par canal).
    const same = (ref: Float32Array[], t0: number, t1: number) => {
      for (let c = 0; c < 8; c++) {
        const want = rmsOf(ref[c], t0, t1);
        const got = rmsOf(x[c], t0, t1);
        // Un canal muet le reste (−100 dB) ; un canal qui sonne, au centième de dB.
        if (want < 1e-5) expect(got).toBeLessThan(1e-5);
        else expect(db(got)).toBeCloseTo(db(want), 2);
      }
    };
    same(await render(1, scene(false, SEVEN_ONE)), 0.4, 0.5);
    same(await render(1, scene(false, BINAURAL)), 0.65, 0.75);
    same(await render(1, scene(false)), 0.9, 1);
  });

  it("refus `channels` sur une sortie stéréo : rien ne bouge (mode, canaux, destination, rendu)", async () => {
    const before: number[] = [];
    const after: number[] = [];
    const x = await render(
      0.2,
      ({ ctx, desk, voice }) => {
        const a = voice("a", 1000);
        a.place({ azimuth: 30 });
        before.push(desk.master.channels, ctx.destination.channelCount);
        expect(faultOf(() => desk.listen(SEVEN_ONE, HP))).toBe("channels");
        expect(
          faultOf(() => desk.listen({ mode: "speakers", layout: [] }, HP)),
        ).toBe("empty");
        after.push(desk.master.channels, ctx.destination.channelCount);
        expect(desk.listening).toEqual(STEREO);
        expect(a.state.position?.azimuth).toBe(30);
      },
      { channels: 2 },
    );
    expect(after).toEqual(before);
    const ref = await render(
      0.2,
      ({ voice }) => {
        voice("a", 1000).place({ azimuth: 30 });
      },
      { channels: 2 },
    );
    expect(maxDifference(x[0] ?? [], ref[0] ?? [])).toBe(0);
    expect(maxDifference(x[1] ?? [], ref[1] ?? [])).toBe(0);
  });

  it("casque : une musique reste en balance (repli D14), une voix passe par le HRTF", async () => {
    const music = await render(
      0.3,
      ({ desk, music: m }) => {
        desk.listen(BINAURAL, HP);
        m("b", 1000, 1000).place({ azimuth: 90 });
      },
      { channels: 2 },
    );
    // Balance à fond à droite : rien à gauche.
    expect(db(rmsOf(music[0]))).toBeLessThan(-100);
    const voice = await render(
      0.3,
      ({ desk, voice: v }) => {
        desk.listen(BINAURAL, HP);
        v("a", 1000).place({ azimuth: 90 });
      },
      { channels: 2 },
    );
    // HRTF : l'oreille opposée entend quelque chose, plus bas.
    const gap = db(rmsOf(voice[1])) - db(rmsOf(voice[0]));
    expect(gap).toBeGreaterThan(3);
    expect(db(rmsOf(voice[0]))).toBeGreaterThan(-100);
  });
});

// ── Mesures du master ──

describe("console spatialisée — vumètres et LUFS du master", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("un vumètre par canal de la disposition (8 en 7.1) ; le LFE reste vide", async () => {
    vi.stubGlobal("AudioWorkletNode", AudioWorkletNode);
    const ctx = new OfflineAudioContext(8, SR / 2, SR);
    const desk = createConsole(createAudioGraph(ctx), {
      spatial: consolePlacement,
    });
    desk.listen(SEVEN_ONE, HP);
    desk
      .addChannel("a", {
        node: player(ctx, sine(1000, -12, 0.5, SR)),
        kind: "voice",
        layout: "mono",
      })
      .place({ azimuth: 0 });
    const bank = await createPeakBank(ctx, 6);
    const meters = meterChannels(bank, ctx, desk.master.output, SEVEN_ONE);
    expect(meters.count).toBe(8);
    await ctx.startRendering();
    const out = new Float32Array(8);
    await vi.waitFor(() => {
      meters.readPeaks(out);
      expect(out[2]).toBeCloseTo(-12, 0);
    }, 5000);
    meters.readPeaks(out);
    expect(out[3]).toBe(-Infinity);
    meters.remove();
  });

  it("LUFS 5.1 par le processeur : une voix sur un surround mesure +1,49 dB de plus que devant", async () => {
    vi.stubGlobal("AudioWorkletNode", AudioWorkletNode);
    const measure = async (azimuth: number): Promise<number> => {
      const ctx = new OfflineAudioContext(6, SR * 3, SR);
      const desk = createConsole(createAudioGraph(ctx), {
        spatial: consolePlacement,
      });
      desk.listen(FIVE_ONE, HP);
      desk
        .addChannel("a", {
          node: player(ctx, sine(1000, -20, 3, SR)),
          kind: "voice",
          layout: "mono",
        })
        .place({ azimuth });
      const tap = await createLoudnessTap(
        ctx,
        desk.master.output,
        loudnessWeights("5.1"),
      );
      let integrated = NaN;
      let blocks = 0;
      tap.onReading = (r, n) => {
        integrated = r.integrated;
        blocks = n;
      };
      await ctx.startRendering();
      await vi.waitFor(() => expect(blocks).toBeGreaterThanOrEqual(29), 5000);
      tap.remove();
      return integrated;
    };
    const front = await measure(-30);
    const surround = await measure(-110);
    expect(surround - front).toBeCloseTo(10 * Math.log10(1.41), 1);
  });
});

// ── Limites ──

describe("console spatialisée — limites (dispositions quelconques)", () => {
  it("disposition à paire avant sur 2 et 3 : solo et tranche non placée y vont, pas sur 0 et 1", async () => {
    const layout: ISpeaker[] = [
      { channel: 0, azimuth: 0, lfe: true },
      { channel: 1, azimuth: 180 },
      { channel: 2, azimuth: -45 },
      { channel: 3, azimuth: 45 },
    ];
    const mode: ListeningMode = { mode: "speakers", layout };
    const unplaced = await render(
      0.3,
      ({ desk, music }) => {
        desk.listen(mode, HP);
        music("b", 500, 700);
      },
      { channels: 4 },
    );
    expect(live(unplaced)).toEqual([2, 3]);
    expect(db(ampIn(unplaced[2], 500, 0.2, 0.3))).toBeCloseTo(-20, 1);
    expect(db(ampIn(unplaced[3], 700, 0.2, 0.3))).toBeCloseTo(-20, 1);
    const solo = await render(
      0.3,
      ({ desk, voice }) => {
        desk.listen(mode, HP);
        const a = voice("a", 1000);
        a.place({ azimuth: 180 });
        a.solo(true);
      },
      { channels: 4 },
    );
    expect(live(solo)).toEqual([2, 3]);
  });

  it("disposition mono (une enceinte) : tout y va ; le refus vient d'une sortie trop étroite seulement", async () => {
    const mode: ListeningMode = {
      mode: "speakers",
      layout: [{ channel: 0, azimuth: 0 }],
    };
    const x = await render(
      0.3,
      ({ desk, voice, music }) => {
        desk.listen(mode, HP);
        voice("a", 1000).place({ azimuth: 120 });
        music("b", 500, 500);
      },
      { channels: 1 },
    );
    expect(db(ampIn(x[0], 1000, 0.2, 0.3))).toBeCloseTo(-20, 1);
    expect(db(ampIn(x[0], 500, 0.2, 0.3))).toBeCloseTo(-20, 1);
  });

  it("dispose en 7.1, avec replis, routage et étages posés : rien ne lève, tout part", async () => {
    const x = await render(0.2, ({ desk, voice, music }) => {
      desk.listen(SEVEN_ONE, HP);
      desk.addGroup("voix");
      const a = voice("a", 1000);
      a.assign("voix", true);
      a.place({ azimuth: 45 });
      music("b", 500, 700).diffuse("all");
      desk.soloGroup("voix", true);
      desk.addOutput("rec", {
        source: "voix",
        destination: { kind: "stream" },
        format: "stereo",
      });
      desk.dispose();
      expect(desk.channels).toHaveLength(0);
    });
    expect(live(x)).toEqual([]);
  });

  it("32 canaux : une voix sur l'azimut de chaque enceinte d'un cercle sort sur son seul canal", async () => {
    const layout: ISpeaker[] = Array.from({ length: 32 }, (_, i) => ({
      channel: i,
      azimuth: (360 / 32) * i,
    }));
    const mode: ListeningMode = { mode: "speakers", layout };
    for (const target of [0, 7, 31]) {
      const x = await render(
        0.2,
        ({ desk, voice }) => {
          desk.listen(mode, HP);
          voice("a", 1000).place({ azimuth: (360 / 32) * target });
        },
        { channels: 32 },
      );
      expect(x).toHaveLength(32);
      expect(live(x)).toEqual([target]);
    }
  });
});

// ── Corrections de la relecture ──

describe("console spatialisée — corrections de la relecture", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("diffuse() vérifie `matrix` à l'appel, en stéréo aussi ; une diffusion que la disposition ne porte pas retombe", async () => {
    const x = await render(
      0.5,
      ({ desk, music }) => {
        const b = music("b", 500, 700);
        expect(faultOf(() => b.diffuse("matrix", { levelDb: 5 }))).toBe(
          "option",
        );
        expect(b.state.diffusion).toBeNull();
        b.diffuse("matrix");
        // Une enceinte seule : pas de paire avant ; le mode passe quand même.
        desk.listen(
          { mode: "speakers", layout: [{ channel: 0, azimuth: 0 }] },
          HP,
        );
        expect(desk.listening.mode).toBe("speakers");
      },
      { channels: 1 },
    );
    expect(db(ampIn(x[0], 500, 0.35, 0.5))).toBeGreaterThan(-30);
  });

  it("dispose() rend à la destination ce qu'elle était", async () => {
    await render(0.05, ({ ctx, desk }) => {
      const before = ctx.destination.channelInterpretation;
      desk.listen(SEVEN_ONE, HP);
      expect(ctx.destination.channelInterpretation).toBe("discrete");
      desk.dispose();
      expect(ctx.destination.channelInterpretation).toBe(before);
    });
  });

  it("un programme protégé mono reste au centre (G = D) après 7.1 → stéréo hors ligne", async () => {
    const x = await render(0.6, ({ ctx, desk }, at) => {
      desk.addChannel("r", {
        node: player(ctx, sine(300, -20, 0.6, SR)),
        kind: "broadcast",
      });
      desk.listen(SEVEN_ONE, HP);
      at(0.2, () => {
        desk.listen(STEREO, HP);
      });
    });
    expect(db(ampIn(x[0], 300, 0.45, 0.6))).toBeCloseTo(-20, 1);
    expect(db(ampIn(x[1], 300, 0.45, 0.6))).toBeCloseTo(-20, 1);
  });

  it("pan() d'une tranche placée ≡ place({ azimuth: asin }) dans tous les modes ; state.pan suit la place ; la première place part de la balance", async () => {
    await render(0.05, ({ desk, voice }) => {
      const a = voice("a", 1000);
      a.place({ azimuth: 30, distance: 2 });
      expect(a.state.pan).toBeCloseTo(0.5, 12);
      a.pan(-1);
      expect(a.state.position?.azimuth).toBeCloseTo(-90, 9);
      expect(a.state.position?.distance).toBe(2);
      expect(a.state.pan).toBeCloseTo(-1, 12);
      desk.listen(SEVEN_ONE, HP);
      a.pan(0.5);
      expect(a.state.position?.azimuth).toBeCloseTo(30, 9);
      expect(a.state.pan).toBeCloseTo(0.5, 12);
      // L'arrière ne se restaure pas par pan() (arc avant) : par la position.
      a.place({ azimuth: 135 });
      expect(a.state.pan).toBeCloseTo(HALF, 12);
      a.pan(a.state.pan);
      expect(a.state.position?.azimuth).toBeCloseTo(45, 9);
      // Non placée : la balance d'avant devient l'azimut de la première place.
      const b = voice("b", 500);
      b.pan(0.5);
      b.place({ elevation: 0 });
      expect(b.state.position?.azimuth).toBeCloseTo(30, 9);
      expect(b.state.pan).toBeCloseTo(0.5, 12);
    });
  });

  it("listening est une copie gelée du mode demandé", async () => {
    await render(
      0.05,
      ({ desk }) => {
        const layout: ISpeaker[] = [
          { channel: 0, azimuth: -30 },
          { channel: 1, azimuth: 30 },
        ];
        desk.listen({ mode: "speakers", layout }, HP);
        layout[0] = { channel: 0, azimuth: 90 };
        expect(desk.listening).toEqual({
          mode: "speakers",
          layout: [
            { channel: 0, azimuth: -30 },
            { channel: 1, azimuth: 30 },
          ],
        });
        expect(Object.isFrozen(desk.listening)).toBe(true);
      },
      { channels: 2 },
    );
  });

  it("temps réel : le fond du creux rend les canaux ; celui d'un mode dépassé ne fait rien", async () => {
    const run = async (back: boolean): Promise<number> => {
      let channels = 0;
      await renderLive(0.5, ({ desk }, at, clock) => {
        desk.listen(SEVEN_ONE, HP);
        at(0.1, () => {
          desk.listen(STEREO, HP);
        });
        if (back)
          at(0.13, () => {
            desk.listen(SEVEN_ONE, HP);
          });
        at(0.4, () => {
          clock.flush(true);
          channels = desk.master.channels;
        });
      });
      return channels;
    };
    expect(await run(false)).toBe(2);
    expect(await run(true)).toBe(8);
  });

  it("chemin chaud : place() dans le même étage n'alloue aucun nœud ; une tranche placée ne touche plus sa balance (seulement pour la centrer à sa première place)", async () => {
    const ctx = new OfflineAudioContext(8, SR, SR);
    const made: IChannelStrip[] = [];
    const desk = createConsole(createAudioGraph(ctx), {
      spatial: consolePlacement,
      strips: (c, kind, o) => {
        const strip = createChannelStrip(c, kind, o);
        made.push(strip);
        return strip;
      },
    });
    const add = (id: string) =>
      desk.addChannel(id, {
        node: player(ctx, sine(1000, -20, 1, SR)),
        kind: "voice",
        layout: "mono",
      });
    const a = add("a");
    const b = add("b");
    const [sa, sb] = made;
    if (sa === undefined || sb === undefined)
      throw new Error("aucune tranche fabriquée");
    const panA = vi.spyOn(sa, "pan");
    a.place({ azimuth: 30 });
    a.place({ distance: 2 });
    a.pan(-0.5);
    expect(panA).not.toHaveBeenCalled();
    expect(sa.panValue).toBe(0);
    b.pan(0.5);
    const panB = vi.spyOn(sb, "pan");
    b.place({ distance: 2 });
    expect(panB.mock.calls).toEqual([[0]]);
    for (const mode of [STEREO, SEVEN_ONE]) {
      desk.listen(mode, HP);
      a.place({ azimuth: 10 });
      const factories = [
        vi.spyOn(ctx, "createGain"),
        vi.spyOn(ctx, "createStereoPanner"),
        vi.spyOn(ctx, "createChannelSplitter"),
        vi.spyOn(ctx, "createChannelMerger"),
        vi.spyOn(ctx, "createPanner"),
        vi.spyOn(ctx, "createDelay"),
      ];
      for (let i = 0; i < 50; i++) a.place({ azimuth: 10 + i });
      for (const f of factories) {
        expect(f).not.toHaveBeenCalled();
        f.mockRestore();
      }
    }
  });

  it("solo d'un sous-groupe : son écoute suit le mode (stéréo → 7.1) ; le solo levé ferme le jumeau", async () => {
    const x = await render(0.6, ({ desk, voice }, at) => {
      desk.addGroup("voix");
      const a = voice("a", 1000);
      a.assign("voix", true);
      a.assign("master", false);
      a.place({ azimuth: 90 });
      desk.soloGroup("voix", true);
      at(0.2, () => {
        desk.listen(SEVEN_ONE, HP);
      });
    });
    expect(db(ampIn(x[1], 1000, 0.45, 0.6))).toBeCloseTo(-13.98, 1);
    expect(db(rmsOf(x[0], 0.45))).toBeLessThan(-100);
    let open = true;
    await renderLive(0.4, ({ desk, voice }, at, clock) => {
      desk.listen(SEVEN_ONE, HP);
      desk.addGroup("voix");
      voice("a", 1000).assign("voix", true);
      desk.soloGroup("voix", true);
      expect(desk.master.twin).not.toBeNull();
      at(0.1, () => {
        desk.soloGroup("voix", false);
      });
      at(0.3, () => {
        clock.flush(true);
        open = desk.master.twin !== null;
      });
    });
    expect(open).toBe(false);
  });

  it("un bus refuse un nombre de canaux impossible sans mentir sur les siens", () => {
    const ctx = new OfflineAudioContext(2, 128, SR);
    const bus = createAudioGraph(ctx).createBus("g", "g");
    expect(() => bus.setChannels(0)).toThrow();
    expect(bus.channels).toBe(2);
  });

  it("le creux : au fond ≈ −70 dB, τ = 10 ms (D5), remonté ensuite ; un master coupé ne remonte pas", async () => {
    const dc = (s: IScene): void => {
      const c = s.ctx.createConstantSource();
      c.offset.value = 0.5;
      c.start();
      s.desk.addChannel("dc", { node: c, kind: "music" });
    };
    const x = await render(0.6, (s, at) => {
      dc(s);
      at(0.2, () => {
        s.desk.listen(SEVEN_ONE, HP);
      });
    });
    const at = (t: number) => Math.abs(x[0]?.[Math.round(t * SR)] ?? 0);
    expect(at(0.19)).toBeCloseTo(0.5, 6);
    const t1 = crossing(x[0], 0.5 * Math.exp(-1), 0.19);
    const t2 = crossing(x[0], 0.5 * Math.exp(-2), 0.19);
    expect((t2 - t1) * 1000).toBeCloseTo(RAMP_TAU_S * 1000, 0);
    expect(db(at(t1 - RAMP_TAU_S + LISTEN_DIP_S) / 0.5)).toBeLessThan(-65);
    expect(at(0.59)).toBeCloseTo(0.5, 4);
    const muted = await render(0.6, (s, at2) => {
      dc(s);
      s.desk.master.mute(true);
      at2(0.2, () => {
        s.desk.listen(SEVEN_ONE, HP);
      });
    });
    expect(peak(muted[0], 0.2)).toBeLessThan(1e-6);
  });

  it("à 300 Hz aussi, le passage stéréo → 7.1 tient D5 (dérivée seconde ≤ × 1,44)", async () => {
    const x = await render(0.6, ({ desk, voice, music }, at) => {
      voice("a", 300).place({ azimuth: 45 });
      music("b", 300, 300);
      at(0.2, () => {
        desk.listen(SEVEN_ONE, HP);
      });
    });
    const sineCurve = (amp: number) => amp * ((2 * Math.PI * 300) / SR) ** 2;
    for (const c of x) {
      const amp = peak(c);
      if (amp < 1e-4) continue;
      expect(curve(c, SETTLED) / sineCurve(amp)).toBeLessThanOrEqual(1.44);
    }
  });

  it("5.1 → 7.1 : le même étage est REFAIT pour la nouvelle disposition (place et diffusion)", async () => {
    const placed = await render(0.6, ({ desk, voice }, at) => {
      desk.listen(FIVE_ONE, HP);
      voice("a", 1000).place({ azimuth: 90 });
      at(0.2, () => {
        desk.listen(SEVEN_ONE, HP);
      });
    });
    expect(live(placed, 0.45)).toEqual([7]);
    const diffused = await render(0.6, ({ desk, music }, at) => {
      desk.listen(FIVE_ONE, HP);
      music("b", 500, 700).diffuse("matrix");
      at(0.2, () => {
        desk.listen(SEVEN_ONE, HP);
      });
    });
    expect(live(diffused, 0.45)).toEqual([0, 1, 4, 5, 6, 7]);
  });

  it("removeChannel retire l'étage de placement et ses câbles", async () => {
    await render(0.05, ({ graph, desk, voice }) => {
      desk.listen(SEVEN_ONE, HP);
      voice("a", 1000).place({ azimuth: 45 });
      expect(graph.dump().edges.some((e) => e.from.startsWith("a:"))).toBe(
        true,
      );
      desk.removeChannel("a");
      expect(graph.dump().edges.filter((e) => e.from.startsWith("a:"))).toEqual(
        [],
      );
    });
  });

  it("un étage refusé ne laisse rien derrière lui : le mode suivant reprend l'état d'avant", async () => {
    let refuse = false;
    const kit: ISpatialKit = {
      ...consolePlacement,
      stage: (ctx, kind, mode, spec) => {
        if (refuse) throw new SpatialError("channels", "refus d'essai");
        return consolePlacement.stage(ctx, kind, mode, spec);
      },
    };
    const x = await render(
      0.4,
      ({ desk, voice }) => {
        const a = voice("a", 1000);
        refuse = true;
        expect(faultOf(() => a.place({ azimuth: 30 }))).toBe("channels");
        expect(a.state.position).toBeNull();
        refuse = false;
        desk.listen(SEVEN_ONE, HP);
      },
      { kit },
    );
    // Toujours non placée : au centre, sur L et R.
    expect(live(x)).toEqual([0, 1]);
    expect(db(ampIn(x[1], 1000, 0.3, 0.4))).toBeCloseTo(-20, 1);
  });
});

// ── Enregistrement et sorties en flux ──

describe("console spatialisée — enregistrement : le mix tel qu'en mode stéréo", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("même niveau en stéréo, 5.1 et 7.1, pour `front`, `all` et `matrix` (≤ 0,01 dB) ; rien d'autre ne sort", async () => {
    for (const d of ["front", "all", "matrix"] as const) {
      const levels: number[][] = [];
      for (const mode of [STEREO, FIVE_ONE, SEVEN_ONE]) {
        const x = await render(0.5, (s) => {
          if (mode.mode !== "stereo") s.desk.listen(mode, HP);
          s.music("b", 500, 700).diffuse(d);
          s.voice("v", 1000).place({ azimuth: 60, distance: 2 });
          recording(s);
        });
        expect(live(x, 0.3)).toEqual([0, 1]);
        levels.push([
          db(ampIn(x[0], 500, 0.35, 0.5)),
          db(ampIn(x[1], 700, 0.35, 0.5)),
          db(ampIn(x[0], 1000, 0.35, 0.5)),
          db(ampIn(x[1], 1000, 0.35, 0.5)),
        ]);
      }
      const [ref = [], ...others] = levels;
      for (const l of others)
        l.forEach((v, i) => {
          expect(Math.abs(v - (ref[i] ?? NaN))).toBeLessThanOrEqual(0.01);
        });
    }
  });

  it("aucun peigne : en 5.1 et 7.1, l'enregistrement d'une `matrix` est celui de `front`", async () => {
    for (const mode of [FIVE_ONE, SEVEN_ONE]) {
      const rec = (d: "front" | "matrix") =>
        render(0.4, (s) => {
          s.desk.listen(mode, HP);
          s.music("b", 500, 700).diffuse(d);
          recording(s);
        });
      const a = await rec("front");
      const b = await rec("matrix");
      const after = (c: Float32Array | undefined) =>
        (c ?? new Float32Array(0)).subarray(Math.round(RISEN * SR));
      expect(maxDifference(after(a[0]), after(b[0]))).toBeLessThan(SAME_MIX);
      expect(maxDifference(after(a[1]), after(b[1]))).toBeLessThan(SAME_MIX);
    }
  });

  it("une voix placée à 180° s'enregistre au centre (repliée devant)", async () => {
    const x = await render(0.4, (s) => {
      s.desk.listen(SEVEN_ONE, HP);
      s.voice("a", 1000).place({ azimuth: 180 });
      recording(s);
    });
    expect(db(ampIn(x[0], 1000, 0.3, 0.4))).toBeCloseTo(-20, 2);
    expect(db(ampIn(x[1], 1000, 0.3, 0.4))).toBeCloseTo(-20, 2);
  });

  it("en mode stéréo, la sortie en flux n'ajoute que ses propres nœuds (comme sans le kit) et copie le master bit pour bit", async () => {
    const count = new Map<string, number>();
    const scene = (kit: boolean, rec: boolean) => (s: IScene) => {
      const spies = [
        vi.spyOn(s.ctx, "createGain"),
        vi.spyOn(s.ctx, "createStereoPanner"),
        vi.spyOn(s.ctx, "createChannelSplitter"),
        vi.spyOn(s.ctx, "createChannelMerger"),
      ];
      const a = s.voice("a", 1000);
      const b = s.music("b", 500, 700);
      if (kit) {
        a.place({ azimuth: 30 });
        b.place({ azimuth: -60 });
      } else {
        a.pan(stereoPan(30));
        b.pan(stereoPan(-60));
      }
      const before = spies.reduce((n, f) => n + f.mock.calls.length, 0);
      if (rec) recording(s);
      count.set(
        `${String(kit)} ${String(rec)}`,
        spies.reduce((n, f) => n + f.mock.calls.length, 0) - before,
      );
    };
    await render(0.05, scene(false, true), { channels: 2, kit: false });
    const heard = await render(0.4, scene(true, false), { channels: 2 });
    const recorded = await render(0.4, scene(true, true), { channels: 2 });
    expect(count.get("true true")).toBe(count.get("false true"));
    const after = (c: Float32Array | undefined) =>
      (c ?? new Float32Array(0)).subarray(Math.round(0.3 * SR));
    expect(maxDifference(after(recorded[0]), after(heard[0]))).toBe(0);
    expect(maxDifference(after(recorded[1]), after(heard[1]))).toBe(0);
  });

  it("changements de mode : l'enregistrement est celui d'une console restée en stéréo (minuteurs à l'heure ou en retard), sans claquement", async () => {
    const scene =
      (late: boolean, moves: boolean) => (s: IScene, at: At, clock: IClock) => {
        const a = s.voice("a", 300);
        a.place({ azimuth: 60 });
        const b = s.music("b", 1000, 1000);
        b.place({ azimuth: -30, distance: 2 });
        b.diffuse("matrix");
        recording(s);
        const step = (t: number, mode: ListeningMode) => {
          at(t, () => {
            s.desk.listen(mode, HP);
          });
          if (!late)
            for (const dt of [0.083, 0.133, 0.183, 0.233, 0.283, 0.37])
              at(t + dt, () => {
                clock.flush();
              });
        };
        if (moves) {
          step(0.2, SEVEN_ONE);
          step(0.6, BINAURAL);
          step(1.0, FIVE_ONE);
          step(1.4, STEREO);
        }
        at(1.95, () => {
          clock.flush(true);
        });
      };
    const still = await renderLive(2, scene(true, false));
    for (const late of [false, true]) {
      const x = await renderLive(2, scene(late, true));
      for (const c of [0, 1]) {
        const tail = (v: Float32Array | undefined) =>
          (v ?? new Float32Array(0)).subarray(Math.round(0.1 * SR));
        expect(maxDifference(tail(x[c]), tail(still[c]))).toBeLessThan(
          SAME_MIX,
        );
        expect(
          curveIn(x[c], 0.19, 2) / curveIn(x[c], 0.1, 0.19),
        ).toBeLessThanOrEqual(1.1);
      }
    }
  });

  it("un rendu « temps réel » simulé rend le global `AudioContext` aussitôt : le rendu hors ligne d'après reste hors ligne", async () => {
    const before = Object.getOwnPropertyDescriptor(globalThis, "AudioContext");
    await renderLive(0.1, () => undefined);
    expect(Object.getOwnPropertyDescriptor(globalThis, "AudioContext")).toEqual(
      before,
    );
  });

  it("REC hors stéréo ≡ REC d'une console restée en stéréo, sous les gestes (fader et mute des bus, tranches, assignations, ajouts et retraits, solos)", async () => {
    type Gesture = (s: IScene, at: At, moving: boolean) => void;
    const scenes: Record<string, Gesture> = {
      rien: () => undefined,
      busfader: (s, at) => {
        at(0.2, () => s.desk.groups[0]?.fader(-12));
        at(0.3, () => {
          s.desk.master.fader(-6);
        });
        at(0.4, () => s.desk.groups[0]?.mute(true));
        at(0.5, () => s.desk.groups[0]?.mute(false));
        at(0.6, () => {
          s.desk.master.mute(true);
        });
        at(0.7, () => {
          s.desk.master.mute(false);
        });
      },
      tranches: (s, at) => {
        const a = s.desk.channel("a");
        at(0.2, () => a?.fader(-10));
        at(0.3, () => a?.mute(true));
        at(0.4, () => a?.mute(false));
        at(0.5, () => s.desk.channel("b")?.pan(0.5));
        at(0.6, () => a?.place({ azimuth: -100 }));
        at(0.65, () => a?.place({ distance: 3 }));
        at(0.7, () => s.desk.channel("p")?.fader(-6));
      },
      assignations: (s, at) => {
        const a = s.desk.channel("a");
        const b = s.desk.channel("b");
        at(0.2, () => a?.assign("master", true));
        at(0.3, () => a?.assign("grp", false));
        at(0.4, () => b?.assign("grp", true));
        at(0.5, () => b?.assign("master", false));
        at(0.6, () => a?.assign("grp", true));
      },
      ajouts: (s, at) => {
        at(0.2, () => {
          s.voice("c", 1500).place({ azimuth: -45 });
        });
        at(0.3, () => {
          s.desk.addGroup("g2");
          s.desk.channel("a")?.assign("g2", true);
        });
        at(0.5, () => {
          s.desk.removeChannel("b");
        });
        at(0.6, () => {
          s.desk.removeChannel("a");
        });
      },
      solos: (s, at) => {
        // Solo à part : la régie n'est pas rebranchée sur la destination,
        // qui ne porte que l'enregistrement.
        s.desk.setSoloRoute("separate");
        const a = s.desk.channel("a");
        at(0.2, () => a?.solo(true));
        at(0.4, () => a?.solo(false));
        at(0.5, () => {
          s.desk.soloGroup("grp", true);
        });
        at(0.7, () => {
          s.desk.soloGroup("grp", false);
        });
      },
      allers: (s, at, moving) => {
        if (!moving) return;
        at(0.2, () => {
          s.desk.listen(STEREO, HP);
        });
        at(0.3, () => {
          s.desk.listen(SEVEN_ONE, HP);
        });
      },
    };
    const scene =
      (mode: ListeningMode, gesture: Gesture, feed: string) =>
      (s: IScene, at: At, clock?: IClock) => {
        s.desk.addGroup("grp");
        // Fader et mute posés AVANT l'ouverture du jumeau.
        s.desk.master.fader(-2);
        s.desk.groups[0]?.fader(-3);
        s.desk.addGroup("muet").mute(true);
        const a = s.voice("a", 1000);
        a.place({ azimuth: 60, distance: 1.5 });
        a.assign("grp", true);
        a.assign("master", false);
        const b = s.music("b", 500, 700);
        b.diffuse("all");
        s.music("p", 250, 250, "broadcast");
        const m = s.voice("m", 800);
        m.assign("muet", true);
        m.assign("master", false);
        const rec = s.desk.addOutput("rec", {
          source: feed,
          destination: { kind: "stream" },
          format: "stereo",
        });
        silenceSpeakers(s);
        rec.output.connect(s.ctx.destination);
        if (mode.mode !== "stereo") s.desk.listen(mode, HP);
        gesture(s, at, mode.mode !== "stereo");
        if (clock !== undefined)
          for (let t = 0.29; t < 1; t += 0.1)
            at(t, () => {
              clock.flush();
            });
      };
    const runs: [string, string][] = [
      ...Object.keys(scenes).map((k): [string, string] => [k, "master"]),
      ["rien", "grp"],
    ];
    for (const [name, feed] of runs) {
      const gesture = scenes[name] ?? (() => undefined);
      for (const liveRun of [false, true]) {
        if (name === "allers" && !liveRun) continue;
        const go = (mode: ListeningMode) =>
          liveRun
            ? renderLive(1, scene(mode, gesture, feed))
            : render(1, scene(mode, gesture, feed));
        const ref = await go(STEREO);
        for (const mode of [SEVEN_ONE, BINAURAL]) {
          const x = await go(mode);
          // Tout, la première place d'une tranche ajoutée comprise
          // (« ajouts », 0,2 s) : le jumeau y fait le fondu croisé de l'étage.
          const outside = (v: Float32Array | undefined): Float32Array =>
            (v ?? new Float32Array(0)).slice(Math.round(SETTLED * SR));
          for (const c of [0, 1])
            expect(
              maxDifference(outside(x[c]), outside(ref[c])),
              `${name} ${feed} ${liveRun ? "temps réel" : "hors ligne"} ${mode.mode}`,
            ).toBeLessThan(liveRun ? LIVE_MIX : SAME_MIX);
        }
      }
    }
  });

  it("mix-minus et sorties d'auxiliaire ne dépendent pas du mode", async () => {
    const outs = async (mode: ListeningMode) =>
      render(0.4, (s) => {
        silenceSpeakers(s);
        s.desk.listen(mode, HP);
        s.desk.addAux("x1");
        const a = s.voice("a", 1000);
        a.place({ azimuth: 60 });
        a.send("x1", { db: 0 });
        s.voice("z", 50).fader(-90);
        const mm = s.desk.createMixMinus(
          "mm",
          { from: "master", exclude: ["z"] },
          { format: "stereo" },
        );
        const aux = s.desk.addOutput("aux", {
          source: "x1",
          destination: { kind: "stream" },
          format: "stereo",
        });
        // Le mix-minus sur 0 et 1, l'auxiliaire sur 2 et 3.
        const merger = s.ctx.createChannelMerger(8);
        const split = (n: AudioNode, at: number) => {
          const sp = s.ctx.createChannelSplitter(2);
          n.connect(sp);
          sp.connect(merger, 0, at);
          sp.connect(merger, 1, at + 1);
        };
        split(mm.output, 0);
        split(aux.output, 2);
        merger.connect(s.ctx.destination);
      });
    const ref = await outs(STEREO);
    for (const mode of [FIVE_ONE, SEVEN_ONE, BINAURAL]) {
      const x = await outs(mode);
      for (let c = 0; c < 4; c++)
        expect(
          maxDifference(
            (x[c] ?? new Float32Array(0)).subarray(Math.round(RISEN * SR)),
            (ref[c] ?? new Float32Array(0)).subarray(Math.round(RISEN * SR)),
          ),
        ).toBeLessThan(SAME_MIX);
    }
    // Pris avant la place : au centre, en stéréo aussi.
    expect(db(ampIn(ref[0], 1000, 0.3, 0.4))).toBeCloseTo(-20, 1);
    expect(db(ampIn(ref[2], 1000, 0.3, 0.4))).toBeCloseTo(-20, 1);
  });

  it("le rendu parallèle : retirer une tranche débranche son entrée et ses câbles", async () => {
    await render(0.05, (s) => {
      s.desk.addGroup("grp");
      s.desk.listen(SEVEN_ONE, HP);
      recording(s);
      const pans = vi.spyOn(s.ctx, "createStereoPanner");
      const a = s.voice("a", 1000);
      a.place({ azimuth: 30 });
      const gains = vi.spyOn(s.ctx, "createGain");
      a.assign("grp", true);
      const made = [...pans.mock.results, ...gains.mock.results].flatMap((r) =>
        r.type === "return" ? [r.value] : [],
      );
      // L'entrée de la tranche (sa balance) et son câble vers le jumeau du groupe.
      expect(made.length).toBeGreaterThanOrEqual(2);
      const cut = made.map((n) => vi.spyOn(n, "disconnect"));
      s.desk.removeChannel("a");
      for (const d of cut) expect(d).toHaveBeenCalled();
    });
  });

  it("le rendu parallèle se ferme quand plus rien ne l'écoute, et avec la console", async () => {
    let afterRemove = true;
    await renderLive(0.4, (s, at, clock) => {
      s.desk.listen(SEVEN_ONE, HP);
      recording(s);
      expect(s.desk.master.twin).not.toBeNull();
      at(0.1, () => {
        s.desk.removeOutput("rec");
      });
      at(0.25, () => {
        clock.flush();
        afterRemove = s.desk.master.twin !== null;
      });
    });
    expect(afterRemove).toBe(false);
    await render(0.05, (s) => {
      const g = s.desk.addGroup("grp");
      s.desk.listen(SEVEN_ONE, HP);
      recording(s);
      expect(g.twin).not.toBeNull();
      const master = s.desk.master;
      s.desk.dispose();
      expect(g.twin).toBeNull();
      expect(master.twin).toBeNull();
    });
  });

  it("[C] lever le solo d'un sous-groupe hors stéréo, sans sortie en flux : pas plus marqué qu'en stéréo", async () => {
    const release = async (mode: ListeningMode): Promise<number> => {
      const x = await renderLive(1, (s, at, clock) => {
        s.desk.addGroup("grp");
        const a = s.voice("a", 300);
        a.assign("grp", true);
        a.assign("master", false);
        s.desk.listen(mode, HP);
        s.desk.soloGroup("grp", true);
        at(0.5, () => {
          s.desk.soloGroup("grp", false);
        });
        for (const t of [0.2, 0.59, 0.7])
          at(t, () => {
            clock.flush();
          });
      });
      return Math.max(
        ...[0, 1].map(
          (c) => curveIn(x[c], 0.498, 0.7) / curveIn(x[c], 0.3, 0.49),
        ),
      );
    };
    // La levée d'un solo est un fondu croisé de la régie (≈ × 1,34 à 300 Hz,
    // en stéréo comme ailleurs) ; le jumeau fermé trop tôt donnait × 400.
    const stereo = await release(STEREO);
    expect(await release(SEVEN_ONE)).toBeLessThanOrEqual(stereo + 0.01);
    expect(stereo).toBeLessThan(1.4);
  });

  it("[D] dispose() dans le creux : les minuteurs du mode ne touchent plus la destination", async () => {
    let before = "";
    let after = "";
    await renderLive(0.5, (s, at, clock) => {
      before = s.ctx.destination.channelInterpretation;
      s.voice("a", 300);
      at(0.1, () => {
        s.desk.listen(SEVEN_ONE, HP);
        s.desk.dispose();
      });
      at(0.3, () => {
        clock.flush(true);
        after = s.ctx.destination.channelInterpretation;
      });
    });
    expect(after).toBe(before);
  });

  it("[E] jumeau ouvert pendant la rampe d'un mute du master : il la rejoint, sans saut", async () => {
    const x = await renderLive(0.8, (s, at, clock) => {
      s.voice("a", 300);
      recording(s);
      at(0.295, () => {
        s.desk.master.mute(true);
      });
      at(0.3, () => {
        s.desk.listen(SEVEN_ONE, HP);
      });
      at(0.5, () => {
        s.desk.master.mute(false);
      });
      for (const t of [0.39, 0.6])
        at(t, () => {
          clock.flush();
        });
    });
    // Le plus grand pas d'un sinus de 300 Hz : 2π·300/48 000 ≈ 0,039 de sa crête.
    const before = peak(x[0]?.subarray(0, Math.round(0.29 * SR)), 0.1);
    expect(stepIn(x[0], 0.29, 0.32) / before).toBeLessThan(0.045);
  });

  it("[F] minuteurs du mur en avance sur l'horloge audio : ils attendent le rendu", async () => {
    for (const early of [0.02, 0.1, 0.2]) {
      const x = await renderLive(1, (s, at, clock) => {
        s.voice("a", 300).place({ azimuth: 60 });
        recording(s);
        s.desk.listen(SEVEN_ONE, HP);
        for (const t of [0.1, 0.3])
          at(t, () => {
            clock.flush();
          });
        at(0.5, () => {
          s.desk.listen(STEREO, HP);
        });
        // L'horloge du mur a couru, pas le rendu : tout ce qui attend part.
        at(0.5 + early, () => {
          clock.flush(true);
        });
        for (const t of [0.75, 0.8, 0.85, 0.9])
          at(t, () => {
            clock.flush();
          });
      });
      for (const c of [0, 1])
        expect(
          curveIn(x[c], 0.498, 0.95) / curveIn(x[c], 0.35, 0.49),
          `${String(early)} s`,
        ).toBeLessThanOrEqual(1.1);
    }
  });
});

describe("console spatialisée — troisième relecture", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("[D1] contexte suspendu : aucun minuteur tant qu'il l'est ; le rendez-vous part à la reprise", async () => {
    let pending = -1;
    let openWhileSuspended = false;
    let closedAfter = false;
    await renderLive(1, (s, at, clock) => {
      s.voice("a", 300).place({ azimuth: 60 });
      recording(s);
      s.desk.listen(SEVEN_ONE, HP);
      at(0.2, () => {
        clock.flush();
      });
      at(0.3, () => {
        clock.state("suspended");
        s.desk.listen(STEREO, HP);
        clock.flush(true);
        clock.flush(true);
      });
      at(0.6, () => {
        // L'horloge du mur a couru bien au-delà des rendez-vous.
        clock.flush(true);
        clock.flush(true);
        pending = clock.pending();
        openWhileSuspended = s.desk.master.twin !== null;
      });
      at(0.7, () => {
        clock.state("running");
      });
      at(0.85, () => {
        clock.flush();
        closedAfter = s.desk.master.twin === null;
      });
    });
    expect(pending).toBe(0);
    expect(openWhileSuspended).toBe(true);
    expect(closedAfter).toBe(true);
  });

  it("[D1] contexte fermé, ou dispose() : aucun minuteur ne reste, rien n'est appliqué", async () => {
    for (const end of ["fermé", "dispose"] as const) {
      let left = -1;
      let before = "";
      let after = "";
      await renderLive(0.4, (s, at, clock) => {
        before = s.ctx.destination.channelInterpretation;
        s.voice("a", 300);
        at(0.1, () => {
          s.desk.listen(SEVEN_ONE, HP);
          if (end === "fermé") clock.state("closed");
          else s.desk.dispose();
          // Horloge du rendu figée, celle du mur court : tout ce qui attend part.
          clock.flush(true);
          clock.flush(true);
          left = clock.pending();
        });
        at(0.3, () => {
          clock.flush(true);
          after = s.ctx.destination.channelInterpretation;
        });
      });
      expect(left, end).toBe(0);
      expect(after, end).toBe(before);
    }
  });

  it("[D1] un rendez-vous presque dû se réarme à 10 ms au moins", async () => {
    let delays: number[] = [];
    await renderLive(0.4, (s, at, clock) => {
      s.voice("a", 300);
      at(0.1, () => {
        s.desk.listen(SEVEN_ONE, HP);
      });
      // ≈ 2,7 ms avant le fond du creux.
      at(0.177, () => {
        const n = clock.delays.length;
        clock.flush(true);
        delays = clock.delays.slice(n);
      });
    });
    expect(delays.length).toBeGreaterThan(0);
    expect(Math.min(...delays)).toBeGreaterThanOrEqual(10);
  });

  it("[D2] solo de groupe levé, reposé à +40 ms, relevé à +60 ms : pas plus marqué qu'en stéréo", async () => {
    const run = async (mode: ListeningMode): Promise<number> => {
      const x = await renderLive(
        1,
        (s, at, clock) => {
          s.desk.addGroup("grp");
          const a = s.voice("a", 300);
          a.assign("grp", true);
          a.assign("master", false);
          const b = s.voice("b", 1000);
          b.fader(-60);
          b.solo(true);
          s.desk.listen(mode, HP);
          s.desk.soloGroup("grp", true);
          at(0.5, () => {
            s.desk.soloGroup("grp", false);
          });
          at(0.54, () => {
            s.desk.soloGroup("grp", true);
          });
          at(0.56, () => {
            s.desk.soloGroup("grp", false);
          });
          // Toutes les 10 ms (sauf aux gestes) : la fermeture dépassée tombe
          // à 0,581 s, hors d'un passage à zéro du 300 Hz.
          for (const t of [
            0.2,
            ...Array.from({ length: 24 }, (_, i) => 0.51 + i * 0.01).filter(
              (u) => Math.abs(u - 0.54) > 1e-9 && Math.abs(u - 0.56) > 1e-9,
            ),
          ])
            at(t, () => {
              clock.flush();
            });
        },
        { channels: 8 },
      );
      return curveIn(x[0], 0.498, 0.75) / curveIn(x[0], 0.3, 0.49);
    };
    const stereo = await run(STEREO);
    expect(await run(SEVEN_ONE)).toBeLessThanOrEqual(Math.max(stereo, 1) * 1.1);
  });

  it("[place] première place (tranche ajoutée, ou qui sonne déjà) : le jumeau fait le fondu croisé du mode stéréo — REC hors stéréo ≡ REC stéréo", async () => {
    const scene =
      (mode: ListeningMode) =>
      (s: IScene, at: At): void => {
        s.voice("a", 1000);
        recording(s);
        if (mode.mode !== "stereo") s.desk.listen(mode, HP);
        at(0.2, () => {
          s.voice("c", 1500).place({ azimuth: -45, distance: 2 });
        });
        at(0.4, () => {
          s.music("m", 500, 700).place({ azimuth: 70 });
        });
        at(0.5, () => {
          s.desk.channel("a")?.place({ azimuth: -100, distance: 1.5 });
        });
      };
    const ref = await render(0.7, scene(STEREO));
    const x = await render(0.7, scene(SEVEN_ONE));
    for (const c of [0, 1])
      expect(
        maxDifference(
          (x[c] ?? new Float32Array(0)).slice(Math.round(SETTLED * SR)),
          (ref[c] ?? new Float32Array(0)).slice(Math.round(SETTLED * SR)),
        ),
      ).toBeLessThan(SAME_MIX);
  });

  it("[P1] un geste de bus isolé (la rampe d'avant finie) ne calcule aucune exponentielle", async () => {
    let calls = -1;
    await render(0.6, (s, at) => {
      at(0.5, () => {
        const exp = vi.spyOn(Math, "exp");
        s.desk.master.fader(-6);
        s.desk.master.mute(true);
        calls = exp.mock.calls.length;
        exp.mockRestore();
      });
    });
    expect(calls).toBe(0);
  });

  it("[P2] la distance seule ne reprogramme pas la balance (étage stéréo, entrée du jumeau)", async () => {
    for (const mode of [STEREO, SEVEN_ONE]) {
      let calls = -1;
      await render(0.3, (s, at) => {
        const panners: StereoPannerNode[] = [];
        const make = s.ctx.createStereoPanner.bind(s.ctx);
        vi.spyOn(s.ctx, "createStereoPanner").mockImplementation(() => {
          const p = make();
          panners.push(p);
          return p;
        });
        const a = s.voice("a", 300);
        a.place({ azimuth: 30 });
        recording(s);
        s.desk.listen(mode, HP);
        at(0.2, () => {
          const spies = panners.map((p) => vi.spyOn(p.pan, "setTargetAtTime"));
          a.place({ distance: 2 });
          calls = spies.reduce((n, f) => n + f.mock.calls.length, 0);
        });
      });
      expect(calls, mode.mode).toBe(0);
    }
  });

  it("[P5] le kit satisfait ISpatialKit ; shape() rend un nom d'étage", () => {
    const kit = consolePlacement satisfies ISpatialKit;
    expectTypeOf(kit.shape).returns.toEqualTypeOf<StageShape>();
    const spec = { channels: 1, position: null, diffusion: null } as const;
    expect(kit.shape("voice", STEREO, spec)).toBe("");
    expect(
      kit.shape(
        "music",
        { mode: "speakers", layout: "5.1" },
        {
          ...spec,
          channels: 2,
          diffusion: "front",
        },
      ),
    ).toBe("front{}");
  });
});

// ── D21 : la tranche multicanale (étape 1 : un `broadcast` 5.1 ou 7.1) ──

/** Une fréquence par canal, pour lire chaque canal dans un mélange (le LFE grave). */
const TONES: Readonly<Record<"5.1" | "7.1", readonly number[]>> = {
  "5.1": [300, 500, 700, 50, 900, 1100],
  "7.1": [300, 500, 700, 50, 900, 1100, 1300, 1500],
};

/** Un tampon à N canaux lu dès t = 0 : la fréquence `hz[c]` au canal c, à `dbfs`. */
function playerN(
  ctx: BaseAudioContext,
  hz: readonly number[],
  seconds: number,
  dbfs: number | readonly number[] = -20,
): AudioBufferSourceNode {
  const buffer = ctx.createBuffer(hz.length, Math.round(SR * seconds), SR);
  hz.forEach((f, c) => {
    const level = typeof dbfs === "number" ? dbfs : (dbfs[c] ?? -20);
    buffer.getChannelData(c).set(sine(f, level, seconds, SR));
  });
  const node = ctx.createBufferSource();
  node.buffer = buffer;
  node.start();
  return node;
}

/** Le programme multicanal `id` : un `broadcast` à la disposition nommée. */
function program(
  s: IScene,
  layout: "5.1" | "7.1",
  seconds: number,
  id = "mire",
  kind: SourceKind = "broadcast",
): IConsoleChannel {
  return s.desk.addChannel(id, {
    node: playerN(s.ctx, TONES[layout], seconds),
    kind,
    layout,
  });
}

/** Niveau (dB) de la fréquence `hz` au canal `x`, en régime établi. */
const toneDb = (x: Float32Array | undefined, hz: number): number =>
  db(ampIn(x, hz, 0.2, 0.4));

/**
 * Chaque canal principal de la source, posé à son azimut par VBAP sur le
 * mode : le niveau attendu de chaque fréquence à chaque sortie.
 */
function expectVbap(
  x: Float32Array[],
  source: "5.1" | "7.1",
  mode: ListeningMode & { mode: "speakers" },
  rotation = 0,
): void {
  const hz = TONES[source];
  for (const s of SPEAKER_LAYOUTS[source]) {
    if (s.lfe) continue;
    const g = vbapGains(s.azimuth + rotation, mode.layout);
    let power = 0;
    g.forEach((v, c) => {
      power += v * v;
      const got = toneDb(x[c], hz[s.channel] ?? 0);
      if (v < 1e-6) expect(got).toBeLessThan(-100);
      else expect(got).toBeCloseTo(-20 + db(v), 1);
    });
    expect(power).toBeCloseTo(1, 9);
  }
}

describe("D21 — tranche multicanale : la matrice (pur)", () => {
  it("5.1 sur 5.1 : l'identité, LFE au LFE ; 360° = 0°", () => {
    const r = discreteRoute("5.1", FIVE_ONE);
    expect(r.mains).toEqual([0, 1, 2, 4, 5]);
    expect(r.targets).toEqual([0, 1, 2, 4, 5]);
    expect([r.lfe, r.lfeTo]).toEqual([3, 3]);
    const g = r.gains(0, new Float64Array(25));
    for (let i = 0; i < 5; i++)
      for (let j = 0; j < 5; j++)
        expect(g[i * 5 + j]).toBeCloseTo(i === j ? 1 : 0, 12);
    const turned = Array.from(r.gains(360, new Float64Array(25)));
    turned.forEach((v, k) => {
      expect(v).toBeCloseTo(g[k] ?? NaN, 12);
    });
  });

  it("une rotation de l'écart entre deux enceintes pose chaque canal ENTIER sur la suivante", () => {
    // L (−30°) tourné de 60° : sur R (+30°), seul.
    const r = discreteRoute("5.1", FIVE_ONE);
    const g = r.gains(60, new Float64Array(25));
    // Ligne 0 (L), colonnes : L R C SL SR.
    expect(g[1]).toBeCloseTo(1, 12);
    expect(g[0]).toBeCloseTo(0, 12);
  });

  it("stéréo et casque : le repli de Web Audio §4.5 (L + √½·C + √½·SL), LFE omis, rotation sans effet", () => {
    for (const mode of [STEREO, BINAURAL]) {
      const r = discreteRoute("5.1", mode);
      expect(r.targets).toEqual([0, 1]);
      expect(r.lfeTo).toBe(-1);
      expect(r.turns).toBe(false);
      const g = Array.from(r.gains(90, new Float64Array(10)));
      expect(g).toEqual([1, 0, 0, 1, HALF, HALF, HALF, 0, 0, HALF]);
    }
    // 7.1 (BS.775 étendue, D14) : chaque surround √½ dans son côté.
    const g7 = Array.from(
      discreteRoute("7.1", STEREO).gains(0, new Float64Array(14)),
    );
    expect(g7).toEqual([
      1,
      0,
      0,
      1,
      HALF,
      HALF,
      HALF,
      0,
      0,
      HALF,
      HALF,
      0,
      0,
      HALF,
    ]);
  });

  it("forme de l'étage : identité sans nœud sur la même disposition, matrice ailleurs, tournante avec une place", () => {
    const spec = (position: ISourcePosition | null) => ({
      channels: 2 as const,
      layout: "5.1" as const,
      position,
      diffusion: null,
    });
    expect(consolePlacement.shape("broadcast", FIVE_ONE, spec(null))).toBe("");
    expect(consolePlacement.shape("broadcast", SEVEN_ONE, spec(null))).toBe(
      "discrete",
    );
    expect(consolePlacement.shape("broadcast", STEREO, spec(null))).toBe(
      "discrete",
    );
    const at = { azimuth: 10, elevation: 0, distance: 1 };
    expect(consolePlacement.shape("music", FIVE_ONE, spec(at))).toBe("rotate");
    expect(consolePlacement.shape("music", STEREO, spec(at))).toBe("discrete");
  });
});

describe("D21 — tranche multicanale : un `broadcast` 5.1 ou 7.1 dans la console", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("5.1 sur un ampli 5.1 : chaque canal sort sur le sien, bit pour bit (LFE compris)", async () => {
    const seconds = 0.5;
    const x = await render(
      seconds,
      (s) => {
        s.desk.listen(FIVE_ONE, HP);
        program(s, "5.1", seconds);
      },
      { channels: 6 },
    );
    const after = (c: Float32Array | undefined) =>
      (c ?? new Float32Array(0)).subarray(Math.round(RISEN * SR));
    TONES["5.1"].forEach((hz, c) => {
      expect(
        maxDifference(after(x[c]), after(sine(hz, -20, seconds, SR))),
      ).toBeLessThan(SAME_MIX);
    });
  });

  it("7.1 sur un ampli 7.1 : de même", async () => {
    const x = await render(0.5, (s) => {
      s.desk.listen(SEVEN_ONE, HP);
      program(s, "7.1", 0.5);
    });
    TONES["7.1"].forEach((hz, c) => {
      expect(toneDb(x[c], hz)).toBeCloseTo(-20, 2);
      x.forEach((other, o) => {
        if (o !== c) expect(toneDb(other, hz)).toBeLessThan(-100);
      });
    });
  });

  it("5.1 sur un ampli 7.1 et 7.1 sur un ampli 5.1 : chaque canal à son azimut par VBAP, LFE au LFE", async () => {
    const a = await render(0.5, (s) => {
      s.desk.listen(SEVEN_ONE, HP);
      program(s, "5.1", 0.5);
    });
    expectVbap(a, "5.1", SEVEN_ONE as ListeningMode & { mode: "speakers" });
    expect(toneDb(a[3], 50)).toBeCloseTo(-20, 2);
    const b = await render(
      0.5,
      (s) => {
        s.desk.listen(FIVE_ONE, HP);
        program(s, "7.1", 0.5);
      },
      { channels: 6 },
    );
    expectVbap(b, "7.1", FIVE_ONE as ListeningMode & { mode: "speakers" });
    expect(toneDb(b[3], 50)).toBeCloseTo(-20, 2);
  });

  it("en stéréo : le repli §4.5 (5.1) et sa règle étendue (7.1), LFE omis", async () => {
    const half = -20 + db(HALF);
    const a = await render(0.5, (s) => {
      program(s, "5.1", 0.5);
    });
    expect(live(a)).toEqual([0, 1]);
    expect(toneDb(a[0], 300)).toBeCloseTo(-20, 2);
    expect(toneDb(a[0], 700)).toBeCloseTo(half, 2);
    expect(toneDb(a[0], 900)).toBeCloseTo(half, 2);
    expect(toneDb(a[0], 1100)).toBeLessThan(-100);
    expect(toneDb(a[1], 1100)).toBeCloseTo(half, 2);
    expect(toneDb(a[0], 50)).toBeLessThan(-100);
    const b = await render(0.5, (s) => {
      program(s, "7.1", 0.5);
    });
    // BL (900) et SL (1300) à gauche, BR (1100) et SR (1500) à droite.
    for (const hz of [900, 1300]) expect(toneDb(b[0], hz)).toBeCloseTo(half, 2);
    for (const hz of [1100, 1500])
      expect(toneDb(b[1], hz)).toBeCloseTo(half, 2);
    expect(toneDb(b[0], 1500)).toBeLessThan(-100);
  });

  it("stéréo → 5.1 → 7.1 → stéréo : aucune discontinuité (D5)", async () => {
    const x = await render(1, (s, at) => {
      s.desk.addChannel("mire", {
        node: playerN(
          s.ctx,
          Array.from({ length: 6 }, () => 1000),
          1,
        ),
        kind: "broadcast",
        layout: "5.1",
      });
      at(0.25, () => s.desk.listen(FIVE_ONE, HP));
      at(0.5, () => s.desk.listen(SEVEN_ONE, HP));
      at(0.75, () => s.desk.listen(STEREO, HP));
    });
    const sineCurve = (amp: number) => amp * ((2 * Math.PI * 1000) / SR) ** 2;
    for (const c of x) {
      const amp = peak(c);
      if (amp < 1e-4) continue;
      expect(curve(c, SETTLED) / sineCurve(amp)).toBeLessThanOrEqual(1.44);
    }
  });

  it("solo PFL et enregistrement : le repli stéréo, même sur un ampli 7.1", async () => {
    const half = -20 + db(HALF);
    const solo = await render(0.5, (s) => {
      s.desk.listen(SEVEN_ONE, HP);
      program(s, "7.1", 0.5).solo(true);
    });
    expect(live(solo)).toEqual([0, 1]);
    expect(toneDb(solo[0], 700)).toBeCloseTo(half, 2);
    expect(toneDb(solo[0], 1300)).toBeCloseTo(half, 2);
    expect(toneDb(solo[1], 1500)).toBeCloseTo(half, 2);
    const rec = await render(0.5, (s) => {
      s.desk.listen(SEVEN_ONE, HP);
      program(s, "7.1", 0.5);
      recording(s);
    });
    expect(live(rec, 0.3)).toEqual([0, 1]);
    expect(toneDb(rec[0], 300)).toBeCloseTo(-20, 2);
    expect(toneDb(rec[0], 900)).toBeCloseTo(half, 2);
    expect(toneDb(rec[1], 1100)).toBeCloseTo(half, 2);
  });

  it("un vumètre par canal de la tranche, dans l'ordre de sa disposition", async () => {
    vi.stubGlobal("AudioWorkletNode", AudioWorkletNode);
    const levels = [-6, -8, -10, -12, -14, -16];
    const ctx = new OfflineAudioContext(6, SR / 2, SR);
    const desk = createConsole(createAudioGraph(ctx), {
      spatial: consolePlacement,
    });
    const mire = desk.addChannel("mire", {
      node: playerN(ctx, TONES["5.1"], 0.5, levels),
      kind: "broadcast",
      layout: "5.1",
    });
    const bank = await createPeakBank(ctx, 6);
    const meters = meterChannels(bank, ctx, mire.meterOut, 6);
    expect(meters.count).toBe(6);
    await ctx.startRendering();
    const out = new Float32Array(6);
    await vi.waitFor(() => {
      meters.readPeaks(out);
      expect(out[5]).toBeCloseTo(-16, 0);
    }, 5000);
    meters.readPeaks(out);
    levels.forEach((l, c) => {
      expect(out[c]).toBeCloseTo(l, 0);
    });
    meters.remove();
  });

  it("refus codés : une voix 5.1, une console sans placement ; rien n'est branché", async () => {
    await render(0.1, (s) => {
      expect(() => program(s, "5.1", 0.1, "film")).not.toThrow();
      expect(() => program(s, "5.1", 0.1, "musique", "music")).not.toThrow();
      expect(() => program(s, "5.1", 0.1, "voix", "voice")).toThrow(
        MediaPolicyError,
      );
      expect(s.graph.sources.map((x) => x.id)).toEqual(["film", "musique"]);
    });
    await render(
      0.1,
      (s) => {
        expect(() => program(s, "5.1", 0.1)).toThrow(MediaGraphError);
        expect(s.graph.sources).toEqual([]);
      },
      { kit: false },
    );
  });

  it("retirée, la tranche se tait sur tous les canaux, et ses replis avec elle", async () => {
    const x = await render(0.6, (s, at) => {
      s.desk.listen(FIVE_ONE, HP);
      const m = program(s, "5.1", 0.6);
      m.solo(true);
      recording(s);
      at(0.3, () => s.desk.removeChannel("mire"));
    });
    for (const c of x) expect(peak(c, 0.45)).toBe(0);
  });
});

describe("D21 — tranche multicanale : une `music` 5.1 ou 7.1 (étape 2)", () => {
  it("5.1 sur un ampli 5.1, tout à zéro : chaque canal à l'identique ; sa sortie garde sa disposition", async () => {
    const seconds = 0.5;
    let layout: unknown = null;
    const x = await render(
      seconds,
      (s) => {
        s.desk.listen(FIVE_ONE, HP);
        const m = program(s, "5.1", seconds, "film", "music");
        layout = m.source.layout.output;
        expect(() => {
          m.source.layout.output = "stereo";
        }).toThrow(MediaPolicyError);
      },
      { channels: 6 },
    );
    expect(layout).toBe("5.1");
    const after = (c: Float32Array | undefined) =>
      (c ?? new Float32Array(0)).subarray(Math.round(RISEN * SR));
    TONES["5.1"].forEach((hz, c) => {
      expect(
        maxDifference(after(x[c]), after(sine(hz, -20, seconds, SR))),
      ).toBeLessThan(SAME_MIX);
    });
  });

  it("trim, coupe-bas, égaliseur et fader : chaque canal traité comme la gauche d'une tranche stéréo aux mêmes réglages", async () => {
    const seconds = 0.6;
    const settle = (ch: IConsoleChannel) => {
      ch.gain(4);
      ch.lowCut(true);
      ch.eq({ lowDb: 9, midDb: -6, midHz: 400, highDb: 7 });
      ch.fader(-5);
    };
    // Le même bruit large (une somme de raies) sur tous les canaux.
    const tones = [60, 250, 1000, 4000, 9000];
    const mix = (): Float32Array => {
      const out = new Float32Array(Math.round(SR * seconds));
      for (const hz of tones) {
        const s1 = sine(hz, -26, seconds, SR);
        for (let i = 0; i < out.length; i++)
          out[i] = (out[i] ?? 0) + (s1[i] ?? 0);
      }
      return out;
    };
    const signal = mix();
    const multi = await render(
      seconds,
      (s) => {
        s.desk.listen(FIVE_ONE, HP);
        const buffer = s.ctx.createBuffer(6, signal.length, SR);
        for (let c = 0; c < 6; c++) buffer.getChannelData(c).set(signal);
        const node = s.ctx.createBufferSource();
        node.buffer = buffer;
        node.start();
        settle(
          s.desk.addChannel("film", { node, kind: "music", layout: "5.1" }),
        );
      },
      { channels: 6 },
    );
    const ref = await render(seconds, (s) => {
      settle(
        s.desk.addChannel("st", {
          node: player(s.ctx, signal, signal),
          kind: "music",
        }),
      );
    });
    const after = (c: Float32Array | undefined) =>
      (c ?? new Float32Array(0)).subarray(Math.round(RISEN * SR));
    // Le traitement a bien agi (ce n'est pas l'identité)…
    expect(maxDifference(after(ref[0]), after(signal))).toBeGreaterThan(1e-3);
    // … et chaque canal (LFE compris : la tranche le traite comme les autres) est la gauche de la stéréo.
    for (let c = 0; c < 6; c++)
      expect(
        maxDifference(after(multi[c]), after(ref[0])),
        `canal ${c}`,
      ).toBeLessThan(1e-6);
  });

  it("mute et retrait : tous les canaux se taisent", async () => {
    const x = await render(
      0.8,
      (s, at) => {
        s.desk.listen(FIVE_ONE, HP);
        const m = program(s, "5.1", 0.8, "film", "music");
        at(0.3, () => m.mute(true));
        at(0.45, () => m.mute(false));
        at(0.6, () => s.desk.removeChannel("film"));
      },
      { channels: 6 },
    );
    for (const c of x) {
      // Muet : le reste de la rampe (10 τ après le geste), sous −100 dB.
      expect(db(rmsOf(c, 0.4, 0.45))).toBeLessThan(-100);
      expect(peak(c, 0.75)).toBe(0);
    }
  });

  it("refus codés : balance, mono, diffusion ; la tranche le dit par `allows`", async () => {
    await render(0.1, (s) => {
      const m = program(s, "5.1", 0.1, "film", "music");
      for (const t of ["pan", "channels", "upmix"] as const)
        expect(m.allows(t)).toBe(false);
      expect(m.allows("placement")).toBe(true);
      expect(m.allows("insert")).toBe(true);
      expect(m.allows("ducking")).toBe(true);
      const code = (fn: () => void): string | undefined => {
        try {
          fn();
          return undefined;
        } catch (e) {
          return e instanceof MediaPolicyError ? e.treatment : String(e);
        }
      };
      expect(code(() => m.pan(0.3))).toBe("pan");
      expect(code(() => m.mono(true))).toBe("channels");
      expect(code(() => m.diffuse("all"))).toBe("upmix");
      // La tranche elle-même : la nuit, et le dialogue sans canal central.
      const strip = createChannelStrip(s.ctx, "music", { channels: 6 });
      expect(code(() => strip.night(true))).toBe("channels");
      expect(code(() => strip.dialogue(true))).toBe("channels");
      expect(code(() => strip.pan(-1))).toBe("channels");
      expect(() => strip.night(false)).not.toThrow();
    });
  });

  it("solo PFL, envoi auxiliaire et enregistrement : le repli stéréo d'une music 7.1, même sur un ampli 7.1", async () => {
    const half = -20 + db(HALF);
    const solo = await render(0.5, (s) => {
      s.desk.listen(SEVEN_ONE, HP);
      program(s, "7.1", 0.5, "film", "music").solo(true);
    });
    expect(live(solo)).toEqual([0, 1]);
    expect(toneDb(solo[0], 300)).toBeCloseTo(-20, 2);
    expect(toneDb(solo[0], 700)).toBeCloseTo(half, 2);
    expect(toneDb(solo[1], 1500)).toBeCloseTo(half, 2);
    const aux = await render(0.5, (s) => {
      silenceSpeakers(s);
      s.desk.listen(SEVEN_ONE, HP);
      const a = s.desk.addAux("x");
      const m = program(s, "7.1", 0.5, "film", "music");
      m.send("x", { db: 0 });
      a.output.connect(s.ctx.destination);
    });
    expect(live(aux, 0.3)).toEqual([0, 1]);
    expect(toneDb(aux[0], 900)).toBeCloseTo(half, 2);
    expect(toneDb(aux[1], 1100)).toBeCloseTo(half, 2);
    const rec = await render(0.5, (s) => {
      s.desk.listen(SEVEN_ONE, HP);
      program(s, "7.1", 0.5, "film", "music");
      recording(s);
    });
    expect(live(rec, 0.3)).toEqual([0, 1]);
    expect(toneDb(rec[0], 1300)).toBeCloseTo(half, 2);
    expect(toneDb(rec[1], 500)).toBeCloseTo(-20, 2);
  });

  it("stéréo → 5.1 → 7.1 → stéréo sous un fader qui bouge : aucune discontinuité (D5)", async () => {
    const x = await render(1, (s, at) => {
      const m = s.desk.addChannel("film", {
        node: playerN(
          s.ctx,
          Array.from({ length: 6 }, () => 1000),
          1,
        ),
        kind: "music",
        layout: "5.1",
      });
      at(0.2, () => m.fader(-8));
      at(0.25, () => s.desk.listen(FIVE_ONE, HP));
      at(0.5, () => s.desk.listen(SEVEN_ONE, HP));
      at(0.6, () => m.eq({ highDb: 6 }));
      at(0.75, () => s.desk.listen(STEREO, HP));
    });
    const sineCurve = (amp: number) => amp * ((2 * Math.PI * 1000) / SR) ** 2;
    for (const c of x) {
      const amp = peak(c);
      if (amp < 1e-4) continue;
      expect(curve(c, SETTLED) / sineCurve(amp)).toBeLessThanOrEqual(1.44);
    }
  });
});

/**
 * Les enceintes virtuelles À LA MAIN (D21, point 5 ; D22) : par canal
 * principal, UN `ConvolverNode` portant la HRIR que rend le décodeur à
 * l'angle de son enceinte plus `rotation`, Σ_k y_k · filtre_k — ni
 * encodeur, ni bus, ni décodeur de la console.
 */
async function virtualReference(
  layout: "5.1" | "7.1",
  seconds: number,
  rotation = 0,
): Promise<Float32Array[]> {
  const ctx = new OfflineAudioContext(2, Math.round(SR * seconds), SR);
  const taps = KU100.left[0]?.length ?? 0;
  const y = new Float64Array(16);
  for (const s of SPEAKER_LAYOUTS[layout]) {
    if (s.lfe) continue;
    sphericalHarmonics(3, s.azimuth + rotation, 0, y);
    const ir = ctx.createBuffer(2, taps, SR);
    for (const [c, bank] of [
      [0, KU100.left],
      [1, KU100.right],
    ] as const) {
      const d = ir.getChannelData(c);
      for (let k = 0; k < 16; k++)
        for (let i = 0; i < taps; i++)
          d[i] = (d[i] ?? 0) + (y[k] ?? 0) * (bank[k]?.[i] ?? 0);
    }
    const conv = ctx.createConvolver();
    conv.normalize = false;
    conv.buffer = ir;
    player(ctx, sine(TONES[layout][s.channel] ?? 0, -20, seconds, SR))
      .connect(conv)
      .connect(ctx.destination);
  }
  const b = await ctx.startRendering();
  return [b.getChannelData(0), b.getChannelData(1)];
}

describe("D21 — tranche multicanale : casque, dialogue, rotation (étape 3)", () => {
  const settled = (c: Float32Array | undefined): Float32Array =>
    (c ?? new Float32Array(0)).subarray(Math.round(RISEN * SR));

  it.each(["5.1", "7.1"] as const)(
    "%s au casque : chaque canal principal rendu par le décodeur binaural à l'angle de son enceinte (D22), LFE omis",
    async (layout) => {
      const seconds = 0.6;
      const x = await render(seconds, (s) => {
        s.desk.listen(BINAURAL, HP);
        program(s, layout, seconds, "film", "music");
      });
      const ref = await virtualReference(layout, seconds);
      expect(live(x)).toEqual([0, 1]);
      for (const c of [0, 1])
        expect(maxDifference(settled(x[c]), settled(ref[c]))).toBeLessThan(
          1e-6,
        );
      // Le LFE (50 Hz) n'y est pas.
      expect(toneDb(x[0], 50)).toBeLessThan(-100);
    },
  );

  it("un `broadcast` 5.1 au casque : les mêmes enceintes virtuelles (point 7)", async () => {
    const seconds = 0.6;
    const x = await render(seconds, (s) => {
      s.desk.listen(BINAURAL, HP);
      program(s, "5.1", seconds);
    });
    const ref = await virtualReference("5.1", seconds);
    for (const c of [0, 1])
      expect(maxDifference(settled(x[c]), settled(ref[c]))).toBeLessThan(1e-6);
  });

  it('au casque, `headphones("downmix")` : la descente stéréo, comme en mode stéréo', async () => {
    const seconds = 0.6;
    const x = await render(seconds, (s) => {
      s.desk.listen(BINAURAL, HP);
      const m = program(s, "5.1", seconds, "film", "music");
      m.headphones("downmix");
      expect(m.state.headphones).toBe("downmix");
    });
    const ref = await render(seconds, (s) => {
      program(s, "5.1", seconds, "film", "music");
    });
    for (const c of [0, 1])
      expect(maxDifference(settled(x[c]), settled(ref[c]))).toBeLessThan(1e-6);
  });

  it("dialogue : C relevé avec sa présence (comme ½(G + D) d'une stéréo), tous les autres canaux à `sideDb`", async () => {
    const seconds = 0.6;
    const x = await render(
      seconds,
      (s) => {
        s.desk.listen(FIVE_ONE, HP);
        const m = program(s, "5.1", seconds, "film", "music");
        m.dialogue(true);
        expect(m.state.dialogue).toBe(true);
      },
      { channels: 6 },
    );
    // La voix d'une stéréo L = R = la tonalité de C : son côté est nul, sa
    // somme passe par le relevé et la présence — ce que reçoit C.
    const ref = await render(seconds, (s) => {
      s.music("st", TONES["5.1"][2] ?? 0, TONES["5.1"][2] ?? 0).dialogue(true);
    });
    expect(maxDifference(settled(x[2]), settled(ref[0]))).toBeLessThan(
      SAME_MIX,
    );
    for (const c of [0, 1, 3, 4, 5])
      expect(toneDb(x[c], TONES["5.1"][c] ?? 0)).toBeCloseTo(
        -20 + DIALOGUE.sideDb + DIALOGUE.trimDb,
        2,
      );
  });

  it("dialogue : refus codés — `broadcast`, et une tranche multicanale sans canal central", async () => {
    await render(0.1, (s) => {
      expect(() => program(s, "5.1", 0.1).dialogue(true)).toThrow(
        MediaPolicyError,
      );
      const strip = createChannelStrip(s.ctx, "music", { channels: 6 });
      expect(() => strip.dialogue(true)).toThrow(MediaPolicyError);
      expect(() =>
        createChannelStrip(s.ctx, "music", { channels: 6, centre: 2 }).dialogue(
          true,
        ),
      ).not.toThrow();
    });
  });

  it("rotation sur les enceintes : chaque canal à son azimut + la rotation, par VBAP ; le LFE ne tourne pas", async () => {
    for (const rotation of [30, -75, 180]) {
      const x = await render(
        0.6,
        (s) => {
          s.desk.listen(FIVE_ONE, HP);
          const m = program(s, "5.1", 0.6, "film", "music");
          m.place({ azimuth: rotation, distance: 5, elevation: 40 });
          // Une scène : l'azimut seul.
          expect(m.state.position).toEqual({
            azimuth: rotation,
            elevation: 0,
            distance: 1,
          });
          expect(m.state.pan).toBe(0);
        },
        { channels: 6 },
      );
      expectVbap(x, "5.1", { mode: "speakers", layout: "5.1" }, rotation);
      expect(toneDb(x[3], 50)).toBeCloseTo(-20, 2);
    }
  });

  it("rotation de 0° : l'identité ; de 360° : celle de 0°", async () => {
    const run = (azimuth: number | null) =>
      render(
        0.5,
        (s) => {
          s.desk.listen(SEVEN_ONE, HP);
          const m = program(s, "7.1", 0.5, "film", "music");
          if (azimuth !== null) m.place({ azimuth });
        },
        { channels: 8 },
      );
    const [none, zero, full] = await Promise.all([run(null), run(0), run(360)]);
    for (let c = 0; c < 8; c++) {
      expect(maxDifference(settled(zero[c]), settled(none[c]))).toBeLessThan(
        1e-6,
      );
      expect(maxDifference(settled(full[c]), settled(zero[c]))).toBeLessThan(
        1e-7,
      );
    }
  });

  it("rotation au casque : les enceintes virtuelles tournées", async () => {
    const seconds = 0.6;
    const x = await render(seconds, (s) => {
      s.desk.listen(BINAURAL, HP);
      program(s, "5.1", seconds, "film", "music").place({ azimuth: 50 });
    });
    const ref = await virtualReference("5.1", seconds, 50);
    for (const c of [0, 1])
      expect(maxDifference(settled(x[c]), settled(ref[c]))).toBeLessThan(1e-6);
  });

  it("en stéréo, la rotation est sans effet ; l'enregistrement ne la voit dans aucun mode", async () => {
    const stereo = (azimuth: number | null) =>
      render(0.5, (s) => {
        const m = program(s, "5.1", 0.5, "film", "music");
        if (azimuth !== null) m.place({ azimuth });
      });
    const [a, b] = await Promise.all([stereo(null), stereo(120)]);
    for (const c of [0, 1]) {
      const x = a.at(c);
      const y = b.at(c);
      if (x === undefined || y === undefined) throw new Error("canal absent");
      expect(maxDifference(x, y)).toBeLessThan(SAME_MIX);
    }
    const rec = (azimuth: number | null) =>
      render(0.5, (s) => {
        s.desk.listen(FIVE_ONE, HP);
        const m = program(s, "5.1", 0.5, "film", "music");
        if (azimuth !== null) m.place({ azimuth });
        recording(s);
      });
    const [r0, r1] = await Promise.all([rec(null), rec(-140)]);
    for (const c of [0, 1])
      expect(maxDifference(settled(r0[c]), settled(r1[c]))).toBeLessThan(
        SAME_MIX,
      );
  });

  it("refus codés : la rotation d'un `broadcast` ; `headphones` d'une tranche stéréo", async () => {
    await render(0.1, (s) => {
      const code = (fn: () => void): string | undefined => {
        try {
          fn();
          return undefined;
        } catch (e) {
          return e instanceof MediaPolicyError ? e.treatment : String(e);
        }
      };
      expect(code(() => program(s, "5.1", 0.1).place({ azimuth: 30 }))).toBe(
        "placement",
      );
      expect(code(() => s.music("st", 300, 500).headphones("downmix"))).toBe(
        "channels",
      );
    });
  });

  /*
   * Sans rotation AU CASQUE : sous Node, le `PannerNode` HRTF change de
   * filtre de tête d'un bloc à l'autre, sans fondu (mesuré le 2026-12-10,
   * `clientMediaSpatial.test.ts` : × 10,5 à × 11,4 sur un nœud nu) — D5 au
   * casque se mesure au banc Chrome (`clientMediaMultichannelChrome`).
   */
  it("rotations sur les enceintes, modes, dialogue et descente sous le son : aucune discontinuité (D5)", async () => {
    const x = await render(1.2, (s, at) => {
      const m = s.desk.addChannel("film", {
        node: playerN(
          s.ctx,
          Array.from({ length: 6 }, () => 1000),
          1.2,
        ),
        kind: "music",
        layout: "5.1",
      });
      at(0.2, () => s.desk.listen(FIVE_ONE, HP));
      at(0.35, () => m.place({ azimuth: 60 }));
      at(0.45, () => m.place({ azimuth: -150 }));
      at(0.6, () => s.desk.listen(BINAURAL, HP));
      at(0.85, () => m.dialogue(true));
      at(0.9, () => m.headphones("downmix"));
      at(1.0, () => s.desk.listen(STEREO, HP));
    });
    const sineCurve = (amp: number) => amp * ((2 * Math.PI * 1000) / SR) ** 2;
    for (const c of x) {
      const amp = peak(c);
      if (amp < 1e-4) continue;
      expect(curve(c, SETTLED) / sineCurve(amp)).toBeLessThanOrEqual(1.44);
    }
  });
});

describe("console spatialisée — D22 : le décodeur binaural du master (relecture de Fable)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("binaural sans décodeur : refus codé si aucun n'est en service ; sinon celui en service est repris", () => {
    const ctx = new OfflineAudioContext(2, SR / 10, SR);
    const desk = createConsole(createAudioGraph(ctx), {
      spatial: consolePlacement,
    });
    expect(faultOf(() => desk.listen(BINAURAL))).toBe("option");
    // Le refus ne change rien.
    expect(desk.listening.mode).toBe("stereo");
    expect(desk.masterOutput).toBe(desk.master.output);
    desk.listen(BINAURAL, HP);
    const decoded = desk.masterOutput;
    expect(decoded).not.toBe(desk.master.output);
    expect(decoded.channelCount).toBe(2);
    // Rappelé sans `decoder` : le même, rien ne bouge.
    desk.listen(BINAURAL);
    expect(desk.masterOutput).toBe(decoded);
    // Hors du casque, plus de décodeur en service : refus à nouveau.
    desk.listen(STEREO);
    expect(desk.masterOutput).toBe(desk.master.output);
    expect(faultOf(() => desk.listen(BINAURAL))).toBe("option");
    desk.dispose();
  });

  it("I-4 : binaural → 7.1, rien de l'ambisonie ne fuit dans le centre ni le LFE pendant le creux (< −100 dB)", async () => {
    const x = await render(1, (s, at) => {
      s.desk.listen(BINAURAL, HP);
      s.voice("a", 1000).place({ azimuth: 90 });
      at(0.5, () => s.desk.listen(SEVEN_ONE));
    });
    // Sans le câble retardé : W et Y passaient à −36,6 dBFS (mesuré).
    for (const c of [2, 3]) expect(db(peak(x[c], 0.5))).toBeLessThan(-100);
    // Et la voix arrive à sa place, à droite (canal 7 : arrière… côté droit).
    expect(db(peak(x[7], 0.8))).toBeCloseTo(-20, 0);
  });

  it("I-4 : le câble montant attend le fond du creux, puis monte en rampe (D5), même rappelé pendant son fondu", async () => {
    const x = await render(1.2, (s, at) => {
      s.voice("a", 1000).place({ azimuth: 30 });
      s.music("b", 500, 700);
      at(0.3, () => s.desk.listen(BINAURAL, HP));
      // Rappelé avant la fin du fondu du câble stéréo (< 8 τ).
      at(0.33, () => s.desk.listen(SEVEN_ONE));
      at(0.7, () => s.desk.listen(BINAURAL, HP));
    });
    const sineCurve = (amp: number) => amp * ((2 * Math.PI * 1000) / SR) ** 2;
    for (const c of x) {
      const amp = peak(c);
      if (amp < 1e-4) continue;
      expect(curve(c, SETTLED) / sineCurve(amp)).toBeLessThanOrEqual(1.44);
    }
  });

  it("changer de décodeur au casque : le nouveau sonne comme une console qui l'avait dès le départ", async () => {
    const order1: IBinauralFilters = {
      order: 1,
      sampleRate: KU100.sampleRate,
      left: KU100.left.slice(0, 4),
      right: KU100.right.slice(0, 4),
    };
    const scene =
      (swap: boolean) =>
      (s: IScene, at: At): void => {
        s.desk.listen(BINAURAL, swap ? HP : { decoder: order1 });
        s.voice("a", 1000).place({ azimuth: 60, elevation: 20 });
        if (swap) at(0.3, () => s.desk.listen(BINAURAL, { decoder: order1 }));
      };
    const got = await render(1, scene(true), { channels: 2 });
    const want = await render(1, scene(false), { channels: 2 });
    for (let c = 0; c < 2; c++) {
      const w = rmsOf(want[c], 0.7, 1);
      expect(Math.abs(db(rmsOf(got[c], 0.7, 1)) - db(w))).toBeLessThan(0.01);
    }
  });

  it("une musique en balance passe au casque par le chemin direct : identique bit à bit au mode stéréo", async () => {
    const scene =
      (mode: ListeningMode) =>
      (s: IScene): void => {
        if (mode.mode !== "stereo") s.desk.listen(mode, HP);
        s.music("b", 500, 700);
      };
    const hp = await render(0.5, scene(BINAURAL), { channels: 2 });
    const st = await render(0.5, scene(STEREO), { channels: 2 });
    for (let c = 0; c < 2; c++) {
      let worst = 0;
      const a = hp[c]!;
      const b = st[c]!;
      // Après la rampe d'entrée du décodeur (posée au `listen`, à t = 0).
      for (let i = Math.round(0.3 * SR); i < a.length; i++)
        worst = Math.max(worst, Math.abs((a[i] ?? 0) - (b[i] ?? 0)));
      expect(worst).toBe(0);
    }
  });

  it("un sous-groupe au casque porte le bus de 18 canaux : la voix groupée sonne comme sans groupe", async () => {
    const scene =
      (grouped: boolean) =>
      (s: IScene): void => {
        s.desk.listen(BINAURAL, HP);
        const a = s.voice("a", 1000);
        a.place({ azimuth: -50, elevation: 10 });
        if (grouped) {
          s.desk.addGroup("voix");
          a.assign("voix", true);
          a.assign("master", false);
        }
      };
    const got = await render(0.6, scene(true), { channels: 2 });
    const want = await render(0.6, scene(false), { channels: 2 });
    for (let c = 0; c < 2; c++)
      expect(
        Math.abs(db(rmsOf(got[c], 0.3, 0.6)) - db(rmsOf(want[c], 0.3, 0.6))),
      ).toBeLessThan(0.01);
  });

  it("vumètres au casque : deux colonnes (direct + W) ; masterOutput porte deux oreilles ; dispose laisse le silence", async () => {
    vi.stubGlobal("AudioWorkletNode", AudioWorkletNode);
    const ctx = new OfflineAudioContext(2, SR / 2, SR);
    const desk = createConsole(createAudioGraph(ctx), {
      spatial: consolePlacement,
    });
    desk.listen(BINAURAL, HP);
    desk.addChannel("m", {
      node: player(ctx, sine(500, -12, 0.5, SR), sine(500, -12, 0.5, SR)),
      kind: "music",
    });
    const bank = await createPeakBank(ctx, 6);
    const meters = meterChannels(bank, ctx, desk.master.output, BINAURAL);
    expect(meters.count).toBe(2);
    await ctx.startRendering();
    const out = new Float32Array(2);
    await vi.waitFor(() => {
      meters.readPeaks(out);
      expect(out[0]).toBeCloseTo(-12, 0);
    }, 5000);
    meters.remove();
    desk.dispose();
  });
});

describe("console spatialisée — brassage de sortie (speakerPatch)", () => {
  /** C (2) et SR (7) échangés : ce qui va à C sort sur la 7, et l'inverse. */
  const SWAP_C_SR = [0, 1, 7, 3, 4, 5, 6, 2] as const;

  it("en 7.1 : une voix à 0° (C) sort sur le canal 7 ; à +90° (SR), sur le canal 2", async () => {
    for (const [azimuth, channel] of [
      [0, 7],
      [90, 2],
      [30, 1],
    ] as const) {
      const x = await render(0.3, ({ desk, voice }) => {
        desk.listen(SEVEN_ONE, HP);
        desk.speakerPatch(SWAP_C_SR);
        voice("a", 1000).place({ azimuth });
      });
      expect(live(x)).toEqual([channel]);
      expect(db(ampIn(x[channel], 1000, 0.2, 0.3))).toBeCloseTo(-20, 1);
    }
  });

  it("retenu d'un mode à l'autre : demandé en stéréo, rien n'est posé ; posé au passage en 7.1", async () => {
    let graphOf: IAudioGraph | null = null;
    let seen: readonly number[] | null = [];
    const x = await render(0.3, ({ desk, graph, voice }) => {
      graphOf = graph;
      desk.speakerPatch(SWAP_C_SR);
      seen = graph.speakerPatch;
      desk.listen(SEVEN_ONE, HP);
      voice("a", 1000).place({ azimuth: 0 });
    });
    expect(seen).toBeNull();
    expect((graphOf as IAudioGraph | null)?.speakerPatch).toEqual(SWAP_C_SR);
    expect(live(x)).toEqual([7]);
  });

  it("l'identité et null : aucun nœud, la sortie va droit", async () => {
    let patch: readonly number[] | null = [];
    const x = await render(0.3, ({ desk, graph, voice }) => {
      desk.listen(SEVEN_ONE, HP);
      desk.speakerPatch([0, 1, 2, 3, 4, 5, 6, 7]);
      patch = graph.speakerPatch;
      voice("a", 1000).place({ azimuth: 0 });
    });
    expect(patch).toBeNull();
    expect(live(x)).toEqual([2]);
  });

  it("refusé s'il n'est pas une permutation (deux canaux sur la même sortie, un perdu, hors bornes)", async () => {
    await render(0.1, ({ desk, graph }) => {
      desk.listen(SEVEN_ONE, HP);
      for (const bad of [
        [0, 1, 2, 2, 4, 5, 6, 7],
        [0, 1, 2, 3, 4, 5, 6, 8],
        [],
        [0.5],
      ])
        expect(() => desk.speakerPatch(bad)).toThrow(MediaGraphError);
      expect(graph.speakerPatch).toBeNull();
    });
  });
});
