/**
 * Les trois processeurs du fil audio, éprouvés DANS ce fil-ci.
 *
 * Dans un navigateur — et dans `node-web-audio-api`, dont l'`AudioWorklet`
 * ouvre un `Worker` — un processeur n'est jamais le module importé : c'est le
 * TEXTE de sa fonction (`toString()`), chargé par une adresse `blob:` et
 * exécuté dans un autre fil. La couverture v8 du fil de test n'en voit rien,
 * quoi que prouvent les rendus de `clientMediaRender.test.ts`.
 *
 * Ici, la fonction `…WorkletMain` est appelée directement, avec un
 * `AudioWorkletGlobalScope` factice (`AudioWorkletProcessor`,
 * `registerProcessor`, `sampleRate`, `currentTime`, un `port`), et `process()`
 * reçoit des blocs de 128 échantillons de signaux connus. Les valeurs
 * attendues sont recalculées dans ce fichier, sans le code testé : crête et
 * silence à la main, LUFS par le filtre K aux coefficients des tableaux 1 et 2
 * de l'UIT-R BS.1770-4, détection de parole par ses délais documentés.
 *
 * Le texte envoyé au fil audio est éprouvé lui aussi (`…WorkletSource()`),
 * dans un contexte `node:vm` qui ne contient QUE les globales d'un worklet :
 * une référence à un symbole de module y lèverait.
 */
import vm from "node:vm";
import { describe, expect, it } from "vitest";
import { LOUDNESS } from "../src/model/loudness";
import { voiceActivityKernel } from "../src/model/voiceActivity";
import {
  LEVELS_PROCESSOR,
  levelsWorkletMain,
  levelsWorkletSource,
} from "../src/web/engine/worklets/levels.worklet";
import {
  LOUDNESS_PROCESSOR,
  loudnessWorkletMain,
  loudnessWorkletSource,
} from "../src/web/engine/worklets/loudness.worklet";
import {
  VOICE_ACTIVITY_PROCESSOR,
  voiceActivityWorkletMain,
  voiceActivityWorkletSource,
} from "../src/web/engine/worklets/voiceActivity.worklet";
import { concat, noise, sine } from "../src/web/testing/signals";
import { voiceTrack } from "./referenceVoice";

/** Un bloc de rendu (Web Audio API §1.32.4 : 128 échantillons). */
const QUANTUM = 128;

/** Le port du processeur : garde ce qui est posté, livre ce qu'on lui remet. */
class FakePort {
  onmessage: ((e: MessageEvent<unknown>) => void) | null = null;
  readonly posted: unknown[] = [];

  /** Comme un vrai port : le message est COPIÉ (clonage structuré). */
  postMessage(message: unknown): void {
    this.posted.push(structuredClone(message));
  }

  /** Un message du fil principal. */
  deliver(data: unknown): void {
    this.onmessage?.(new MessageEvent("message", { data }));
  }
}

/** Ce que le fil audio appelle sur un processeur. */
interface IRunnable {
  readonly port: MessagePort;
  process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean;
}

/** Un `AudioWorkletGlobalScope` factice, et le processeur qu'on y enregistre. */
class FakeScope<O> {
  readonly port = new FakePort();
  readonly sampleRate: number;
  currentTime = 0;
  readonly AudioWorkletProcessor: new () => { readonly port: MessagePort };
  #name = "";
  #ctor: (new (options: O) => { readonly port: MessagePort }) | null = null;

  constructor(sampleRate: number) {
    this.sampleRate = sampleRate;
    const port = this.port as unknown as MessagePort;
    this.AudioWorkletProcessor = class {
      readonly port = port;
    };
  }

  readonly registerProcessor = (
    name: string,
    ctor: new (options: O) => { readonly port: MessagePort },
  ): void => {
    this.#name = name;
    this.#ctor = ctor;
  };

  get registered(): string {
    return this.#name;
  }

  create(options: O): IRunnable {
    if (this.#ctor === null) throw new Error("aucun processeur enregistré");
    return new this.#ctor(options) as IRunnable;
  }
}

/**
 * Joue `channels` (une entrée) bloc par bloc ; l'horloge du contexte avance
 * d'un bloc à chaque appel, comme `currentTime` dans le fil audio.
 *
 * @returns ce que `process` a rendu à chaque bloc
 */
function play(
  scope: { currentTime: number; readonly sampleRate: number },
  processor: IRunnable,
  channels: readonly Float32Array[],
  frames: number,
  outputs: (at: number) => Float32Array[][] = () => [],
): boolean[] {
  const alive: boolean[] = [];
  for (let at = 0; at + QUANTUM <= frames; at += QUANTUM) {
    const input = channels.map((c) => c.subarray(at, at + QUANTUM));
    alive.push(processor.process([input], outputs(at)));
    scope.currentTime += QUANTUM / scope.sampleRate;
  }
  return alive;
}

const SR = 48_000;

describe("processeur de crêtes (levels.worklet)", () => {
  const boot = (options: { processorOptions?: unknown } = {}) => {
    const scope = new FakeScope<{ processorOptions?: unknown }>(SR);
    levelsWorkletMain(scope, LEVELS_PROCESSOR);
    return { scope, processor: scope.create(options) };
  };
  /** Maximum de |x| sur `[from, to)`, à la précision des échantillons (32 bits). */
  const peakOf = (x: Float32Array, from: number, to: number): number => {
    let max = 0;
    for (let i = from; i < to; i++) max = Math.max(max, Math.abs(x[i] ?? 0));
    return max;
  };
  const silence = () => new Float32Array(QUANTUM);

  it("s'enregistre sous son nom", () => {
    expect(boot().scope.registered).toBe("nodefony-levels");
  });

  it("poste tous les 6 blocs le maximum de |x| de chaque canal de chaque entrée, puis repart de zéro", () => {
    const { scope, processor } = boot();
    const left = sine(1000, -6, 0.1, SR);
    const hiss = noise(0.25, 0.1, SR, 7);
    const hiss2 = noise(0.1, 0.1, SR, 11);
    for (let b = 0; b < 12; b++) {
      const at = b * QUANTUM;
      const cut = (x: Float32Array) => x.subarray(at, at + QUANTUM);
      // Entrée 0 : mono (gauche seule) ; entrée 1 : stéréo ; entrée 2 : libre.
      expect(
        processor.process([[cut(left)], [cut(hiss), cut(hiss2)], []], []),
      ).toBe(true);
    }
    expect(scope.port.posted).toHaveLength(2);
    const [first, second] = scope.port.posted;
    expect(first).toBeInstanceOf(Float32Array);
    expect(Array.from(first as Float32Array)).toEqual([
      peakOf(left, 0, 768),
      0,
      peakOf(hiss, 0, 768),
      peakOf(hiss2, 0, 768),
      0,
      0,
    ]);
    // Le 2e envoi ne porte que les blocs 6 à 11 : rien ne traîne du premier.
    expect(Array.from(second as Float32Array)).toEqual([
      peakOf(left, 768, 1536),
      0,
      peakOf(hiss, 768, 1536),
      peakOf(hiss2, 768, 1536),
      0,
      0,
    ]);
    // Sinus de crête −6 dBFS : 10^(−6/20), atteint dès le premier quart de période.
    expect((first as Float32Array)[0]).toBeCloseTo(10 ** (-6 / 20), 3);
  });

  it("aucune crête perdue : un seul échantillon, négatif, au milieu d'un bloc", () => {
    const { scope, processor } = boot({ processorOptions: { every: 4 } });
    for (let b = 0; b < 8; b++) {
      const block = silence();
      if (b === 2) block[77] = -0.9;
      processor.process([[block, silence()]], []);
    }
    const sent = scope.port.posted.map((m) => Array.from(m as Float32Array));
    // Le 2e envoi est le « dernier envoi à zéro » ; rien n'y reste du clic.
    expect(sent).toEqual([
      [Math.fround(0.9), 0],
      [0, 0],
    ]);
  });

  it("quatre accumulateurs : la crête trouvée quelle que soit sa place (modulo 4, reste d'un bloc impair) ; un NaN ignoré", () => {
    for (const [len, at] of [
      [128, 0],
      [128, 1],
      [128, 2],
      [128, 127],
      [131, 129],
      [131, 130],
      [3, 2],
    ] as const) {
      const { scope, processor } = boot({ processorOptions: { every: 1 } });
      const block = new Float32Array(len).fill(0.1);
      block[at] = -0.75;
      block[0] = at === 0 ? -0.75 : Number.NaN;
      processor.process([[block]], []);
      expect(Array.from(scope.port.posted[0] as Float32Array)).toEqual([
        Math.fround(0.75),
        0,
      ]);
    }
  });

  it("silence : un dernier envoi à zéro, puis plus rien tant qu'il dure ; le son revenu, les envois reprennent", () => {
    const { scope, processor } = boot({ processorOptions: { every: 1 } });
    const loud = silence().fill(0.5);
    const feed = (block: Float32Array) => processor.process([[block]], []);
    feed(loud);
    expect(scope.port.posted).toHaveLength(1);
    feed(silence());
    expect(scope.port.posted).toHaveLength(2);
    expect(Array.from(scope.port.posted[1] as Float32Array)).toEqual([0, 0]);
    for (let b = 0; b < 50; b++) feed(silence());
    expect(scope.port.posted).toHaveLength(2);
    feed(loud);
    expect(scope.port.posted).toHaveLength(3);
    expect(Array.from(scope.port.posted[2] as Float32Array)).toEqual([0.5, 0]);
  });

  it("une console à l'arrêt dès le départ : un seul envoi, à zéro", () => {
    const { scope, processor } = boot({ processorOptions: { every: 2 } });
    for (let b = 0; b < 20; b++) processor.process([[silence()], []], []);
    expect(scope.port.posted.map((m) => Array.from(m as Float32Array))).toEqual(
      [[0, 0, 0, 0]],
    );
  });

  it("« stop » : process rend false (le nœud peut être libéré) ; tout autre message est ignoré", () => {
    const { scope, processor } = boot();
    expect(processor.process([[silence()]], [])).toBe(true);
    scope.port.deliver("reset");
    scope.port.deliver({ stop: true });
    scope.port.deliver(null);
    expect(processor.process([[silence()]], [])).toBe(true);
    scope.port.deliver("stop");
    expect(processor.process([[silence()]], [])).toBe(false);
    // Y compris au bloc d'un envoi, et à celui d'un silence qui n'envoie rien.
    const stopped = Array.from({ length: 12 }, () =>
      processor.process([[silence()]], []),
    );
    expect(stopped).toEqual(Array.from({ length: 12 }, () => false));
  });

  it("« mute » : ni lecture ni envoi ; « live » repart de zéro, sans rien garder d'avant ni de l'entre-deux", () => {
    const { scope, processor } = boot({ processorOptions: { every: 2 } });
    const feed = (x: number) => processor.process([[silence().fill(x)]], []);
    feed(0.75); // un bloc sur deux : pas encore posté
    scope.port.deliver("mute");
    for (let b = 0; b < 50; b++) expect(feed(1)).toBe(true);
    expect(scope.port.posted).toEqual([]);
    scope.port.deliver("live");
    feed(0.25);
    expect(scope.port.posted).toEqual([]);
    feed(0.125);
    expect(scope.port.posted).toEqual([new Float32Array([0.25, 0])]);
    // Arrêté pendant le silence : le nœud est rendu quand même.
    scope.port.deliver("mute");
    scope.port.deliver("stop");
    expect(feed(1)).toBe(false);
  });

  it.each([
    ["absente", {}, 6],
    ["nulle", { processorOptions: null }, 6],
    ["sans `every`", { processorOptions: {} }, 6],
    ["pas un nombre", { processorOptions: { every: "3" } }, 6],
    ["arrondie", { processorOptions: { every: 2.4 } }, 2],
    ["zéro : au moins 1", { processorOptions: { every: 0 } }, 1],
    ["négative : au moins 1", { processorOptions: { every: -5 } }, 1],
  ])("cadence des envois — option %s", (_label, options, every) => {
    const { scope, processor } = boot(options);
    const loud = silence().fill(0.25);
    for (let b = 0; b < every - 1; b++) processor.process([[loud]], []);
    expect(scope.port.posted).toHaveLength(0);
    processor.process([[loud]], []);
    expect(scope.port.posted).toHaveLength(1);
  });

  it("aucune entrée : un tableau vide, posté une fois (silence)", () => {
    const { scope, processor } = boot({ processorOptions: { every: 1 } });
    expect(processor.process([], [])).toBe(true);
    expect(processor.process([], [])).toBe(true);
    expect(scope.port.posted.map((m) => Array.from(m as Float32Array))).toEqual(
      [[]],
    );
  });

  it("le nombre d'entrées change : la table des crêtes suit, sans rien garder de l'ancienne", () => {
    const { scope, processor } = boot({ processorOptions: { every: 2 } });
    const loud = silence().fill(0.75);
    processor.process([[loud, loud]], []);
    processor.process([[silence()], [loud]], []);
    expect(Array.from(scope.port.posted[0] as Float32Array)).toEqual([
      0, 0, 0.75, 0,
    ]);
  });

  it("un échantillon qui n'est pas un nombre ne passe pas pour une crête", () => {
    const { scope, processor } = boot({ processorOptions: { every: 1 } });
    const block = silence().fill(0.125);
    block[5] = Number.NaN;
    processor.process([[block]], []);
    expect(Array.from(scope.port.posted[0] as Float32Array)).toEqual([
      0.125, 0,
    ]);
  });
});

/**
 * La référence : UIT-R BS.1770-4, sans rien du code testé. Filtre K aux
 * coefficients des tableaux 1 (plateau) et 2 (passe-haut), donnés par la norme
 * pour 48 kHz ; forme directe I ; carré moyen des échantillons `[from, to)` de
 * chaque canal (poids 1 : gauche, droite) ; −0,691 + 10·log10(somme).
 */
function bs1770(
  channels: readonly Float32Array[],
  from: number,
  to: number,
): number {
  const shelf = {
    b: [1.53512485958697, -2.69169618940638, 1.19839281085285],
    a: [-1.69065929318241, 0.73248077421585],
  };
  const highpass = {
    b: [1, -2, 1],
    a: [-1.99004745483398, 0.99007225036621],
  };
  const biquad = (
    x: ArrayLike<number>,
    f: { b: number[]; a: number[] },
  ): Float64Array => {
    const y = new Float64Array(x.length);
    for (let n = 0; n < x.length; n++)
      y[n] =
        (f.b[0] ?? 0) * (x[n] ?? 0) +
        (f.b[1] ?? 0) * (x[n - 1] ?? 0) +
        (f.b[2] ?? 0) * (x[n - 2] ?? 0) -
        (f.a[0] ?? 0) * (y[n - 1] ?? 0) -
        (f.a[1] ?? 0) * (y[n - 2] ?? 0);
    return y;
  };
  let total = 0;
  for (const channel of channels) {
    // Sommes cumulées des carrés du signal pondéré, calculées une fois par
    // signal : les fenêtres se lisent ensuite par différence.
    let squares = weightedSquares.get(channel);
    if (squares === undefined) {
      const weighted = biquad(biquad(channel, shelf), highpass);
      squares = new Float64Array(weighted.length + 1);
      for (let n = 0; n < weighted.length; n++)
        squares[n + 1] = (squares[n] ?? 0) + (weighted[n] ?? 0) ** 2;
      weightedSquares.set(channel, squares);
    }
    total += ((squares[to] ?? 0) - (squares[from] ?? 0)) / (to - from);
  }
  return total > 0 ? -0.691 + 10 * Math.log10(total) : -Infinity;
}
const weightedSquares = new WeakMap<Float32Array, Float64Array>();

interface IReading {
  m: number;
  s: number;
  i: number;
  p: number;
  n: number;
}

describe("processeur d'intensité (loudness.worklet)", () => {
  const boot = (sampleRate = SR) => {
    const scope = new FakeScope<void>(sampleRate);
    loudnessWorkletMain(scope, LOUDNESS, LOUDNESS_PROCESSOR);
    return { scope, processor: scope.create() };
  };
  const readings = (scope: FakeScope<void>) => scope.port.posted as IReading[];
  /** Blocs de 100 ms à 48 kHz. */
  const STEP = 4800;

  it("s'enregistre sous son nom", () => {
    expect(boot().scope.registered).toBe("nodefony-loudness");
  });

  it("« stop » : process rend false, plus rien ne calcule", () => {
    const { scope, processor } = boot();
    scope.port.deliver("reset");
    expect(processor.process([[new Float32Array(128)]], [])).toBe(true);
    scope.port.deliver("stop");
    expect(processor.process([[new Float32Array(128)]], [])).toBe(false);
    expect(processor.process([], [])).toBe(false);
  });

  it("un relevé par bloc de 100 ms ; le momentané (400 ms) suit la formule de BS.1770", () => {
    const { scope, processor } = boot();
    // 1 kHz à −23 dBFS sur les deux canaux, 2 s : 750 blocs de 128.
    const tone = sine(1000, -23, 2, SR);
    const alive = play(scope, processor, [tone, tone], tone.length);
    expect(alive.every(Boolean)).toBe(true);
    const got = readings(scope);
    expect(got.map((r) => r.n)).toEqual(
      Array.from({ length: 20 }, (_, k) => k + 1),
    );
    // Avant 400 ms : pas de fenêtre entière, rien à dire.
    for (const r of got.slice(0, 3)) {
      expect(r.m).toBe(-Infinity);
      expect(r.s).toBe(-Infinity);
      expect(r.i).toBe(-Infinity);
    }
    for (const r of got.slice(3)) {
      const end = r.n * STEP;
      // Momentané : les 400 dernières ms.
      expect(r.m).toBeCloseTo(bs1770([tone, tone], end - 4 * STEP, end), 3);
      // « Short-term » avant 3 s : tout ce qui existe.
      expect(r.s).toBeCloseTo(bs1770([tone, tone], 0, end), 3);
    }
    // EBU Tech 3341, cas 1 : sinus stéréo 1 kHz à −23 dBFS → −23,0 ± 0,1 LU.
    const last = got.at(-1);
    expect(last?.m).toBeGreaterThan(-23.1);
    expect(last?.m).toBeLessThan(-22.9);
    expect(last?.i).toBeGreaterThan(-23.1);
    expect(last?.i).toBeLessThan(-22.9);
    // Crête d'échantillon : celle du sinus.
    expect(last?.p).toBeCloseTo(-23, 2);
  });

  it("un seul canal alimenté : 3,01 LU de moins que les deux", () => {
    const { scope, processor } = boot();
    const tone = sine(1000, -23, 1, SR);
    play(scope, processor, [tone], tone.length);
    const last = readings(scope).at(-1);
    expect(last?.n).toBe(10);
    expect(last?.m).toBeCloseTo(bs1770([tone], 6 * STEP, 10 * STEP), 3);
    expect(last?.m).toBeCloseTo(-23 - 10 * Math.log10(2), 1);
  });

  it("le filtre K pèse les fréquences : 100 Hz se lit plus bas, 4 kHz plus haut qu'à 1 kHz", () => {
    const at = (hz: number): number => {
      const { scope, processor } = boot();
      const tone = sine(hz, -20, 1, SR);
      play(scope, processor, [tone, tone], tone.length);
      const m = readings(scope).at(-1)?.m ?? Number.NaN;
      expect(m).toBeCloseTo(bs1770([tone, tone], 6 * STEP, 10 * STEP), 3);
      return m;
    };
    const [low, mid, high] = [at(100), at(1000), at(4000)];
    expect(mid).toBeCloseTo(-20, 1);
    expect(low).toBeLessThan(mid - 0.5);
    expect(high).toBeGreaterThan(mid + 2);
  });

  it("44,1 kHz : blocs de 4 410 échantillons, à cheval sur les blocs de 128 — même lecture à 0,1 LU", () => {
    const { scope, processor } = boot(44_100);
    const tone = sine(1000, -23, 1, 44_100);
    // 44 100 = 344 × 128 + 68 : le 10e bloc de 100 ms n'est pas fini.
    play(scope, processor, [tone, tone], tone.length);
    const got = readings(scope);
    expect(got.map((r) => r.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(got.at(-1)?.m).toBeGreaterThan(-23.1);
    expect(got.at(-1)?.m).toBeLessThan(-22.9);
  });

  it("entrée débranchée (aucun canal, ou aucune entrée) : le temps passe quand même, en silence", () => {
    const { scope, processor } = boot();
    // 38 blocs de 128 = 4 864 échantillons : un bloc de 100 ms, pas deux.
    for (let b = 0; b < 19; b++) expect(processor.process([[]], [])).toBe(true);
    for (let b = 0; b < 19; b++) expect(processor.process([], [])).toBe(true);
    expect(readings(scope)).toEqual([
      { m: -Infinity, s: -Infinity, i: -Infinity, p: -Infinity, n: 1 },
    ]);
    // 500 ms de silence : la fenêtre est entière, et vide.
    for (let b = 0; b < 150; b++) processor.process([], []);
    const last = readings(scope).at(-1);
    expect(last).toEqual({
      m: -Infinity,
      s: -Infinity,
      i: -Infinity,
      p: -Infinity,
      n: 5,
    });
  });

  it("« reset » : la mesure repart de zéro, la numérotation aussi ; tout autre message est ignoré", () => {
    const { scope, processor } = boot();
    const tone = sine(1000, -23, 1, SR);
    play(scope, processor, [tone, tone], tone.length);
    expect(readings(scope).at(-1)?.n).toBe(10);
    scope.port.deliver("stop");
    scope.port.deliver({ reset: true });
    play(scope, processor, [tone, tone], STEP + QUANTUM);
    expect(readings(scope).at(-1)?.n).toBe(11);

    scope.port.deliver("reset");
    const quiet = new Float32Array(SR);
    play(scope, processor, [quiet, quiet], quiet.length);
    const after = readings(scope).slice(11);
    expect(after.map((r) => r.n)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    // Plus rien du sinus : ni crête, ni intégrée.
    expect(after.at(-1)).toEqual({
      m: -Infinity,
      s: -Infinity,
      i: -Infinity,
      p: -Infinity,
      n: 10,
    });
  });

  it("l'intégrée écarte le silence (porte absolue à −70 LUFS) : 1 s de son puis 2 s de silence se lit comme le son", () => {
    const { scope, processor } = boot();
    const tone = sine(1000, -23, 1, SR);
    const track = concat(tone, new Float32Array(2 * SR));
    play(scope, processor, [track, track], track.length);
    const last = readings(scope).at(-1);
    expect(last?.n).toBe(30);
    expect(last?.m).toBe(-Infinity);
    // À cheval sur la fin du son, le momentané ne porte que sur 400 ms :
    // trois quarts, la moitié, puis un quart de l'énergie.
    for (const n of [11, 12, 13]) {
      const m = readings(scope).at(n - 1)?.m;
      expect(m).toBeCloseTo(
        bs1770([track, track], (n - 4) * STEP, n * STEP),
        3,
      );
      expect(m).toBeCloseTo(-23 + 10 * Math.log10((14 - n) / 4), 1);
    }
    // BS.1770-4, annexe 1 : blocs de 400 ms tous les 100 ms ; porte absolue,
    // puis porte relative 10 LU sous la moyenne des blocs gardés.
    const energies: number[] = [];
    for (let n = 4; n <= 30; n++) {
      const l = bs1770([track, track], (n - 4) * STEP, n * STEP);
      if (l > -70) energies.push(10 ** ((l + 0.691) / 10));
    }
    const lufs = (e: number[]) =>
      -0.691 + 10 * Math.log10(e.reduce((a, b) => a + b, 0) / e.length);
    const gate = lufs(energies) - 10;
    const kept = energies.filter((e) => -0.691 + 10 * Math.log10(e) > gate);
    // Restent 7 blocs pleins et 3 à cheval sur la fin du son ; le silence —
    // et la traîne du filtre, 10 LU sous la moyenne — sortent.
    expect(kept).toHaveLength(10);
    // Histogramme au pas de 0,1 LU : la moyenne reste exacte.
    expect(last?.i).toBeCloseTo(lufs(kept), 3);
    expect(last?.i).toBeCloseTo(-23 + 10 * Math.log10(8.5 / 10), 1);
    // Le « short-term » (3 s), lui, compte le silence : un tiers de l'énergie.
    expect(last?.s).toBeCloseTo(bs1770([track, track], 0, 3 * SR), 3);
  });
});

interface IVoiceMessage {
  s: boolean;
  atS: number;
}

describe("processeur de détection de parole (voiceActivity.worklet)", () => {
  type Options = { processorOptions?: Record<string, number> } | undefined;
  const KERNEL = voiceActivityKernel();
  const boot = (options?: Options) => {
    const scope = new FakeScope<Options>(SR);
    voiceActivityWorkletMain(scope, KERNEL, VOICE_ACTIVITY_PROCESSOR);
    return { scope, processor: scope.create(options) };
  };
  const messages = (scope: FakeScope<Options>) =>
    scope.port.posted as IVoiceMessage[];

  /**
   * Un son VOISÉ de synthèse : les harmoniques 2 à 8 d'un fondamental de
   * 125 Hz (250 Hz à 1 kHz, dans la bande 200–1 500 Hz de la voix),
   * périodique à 8 ms.
   */
  const voiced = (seconds: number, dbfs: number): Float32Array => {
    const out = new Float32Array(Math.round(seconds * SR));
    for (let h = 2; h <= 8; h++) {
      const part = sine(125 * h, dbfs - 20 * Math.log10(h), seconds, SR);
      for (let i = 0; i < out.length; i++)
        out[i] = (out[i] ?? 0) + (part[i] ?? 0);
    }
    return out;
  };
  const quiet = (seconds: number) => new Float32Array(Math.round(seconds * SR));
  /** 0,5 s de silence, 1 s de voix, 1,5 s de silence. */
  const scene = (dbfs = -20) => concat(quiet(0.5), voiced(1, dbfs), quiet(1.5));

  it("s'enregistre sous son nom", () => {
    expect(boot().scope.registered).toBe("nodefony-voice-activity");
  });

  it("« stop » : process rend false, plus rien ne calcule ; un réglage, non", () => {
    const { scope, processor } = boot();
    scope.port.deliver({ configure: { holdMs: 200 } });
    expect(processor.process([[new Float32Array(128)]], [])).toBe(true);
    scope.port.deliver("stop");
    expect(processor.process([[new Float32Array(128)]], [])).toBe(false);
    expect(processor.process([], [])).toBe(false);
  });

  it("un message par CHANGEMENT d'état, daté à l'horloge du contexte : la voix s'allume en 2 trames, tient 400 ms", () => {
    const { scope, processor } = boot();
    const track = scene();
    const alive = play(scope, processor, [track], track.length);
    expect(alive.every(Boolean)).toBe(true);
    const got = messages(scope);
    expect(got.map((m) => m.s)).toEqual([true, false]);
    // Allumage : la voix commence à 0,5 s ; deux trames voisées de suite, une
    // toutes les 20 ms, sur une fenêtre de 40 ms → entre 20 et 100 ms après.
    expect(got[0]?.atS).toBeGreaterThan(0.52);
    expect(got[0]?.atS).toBeLessThan(0.6);
    // Extinction : 400 ms après la dernière trame voisée (la voix cesse à
    // 1,5 s, sa fenêtre de 40 ms se vide ensuite).
    expect(got[1]?.atS).toBeGreaterThan(1.5 + 0.4 - 0.04);
    expect(got[1]?.atS).toBeLessThan(1.5 + 0.4 + 0.08);
    // Daté au début d'un bloc de 128 : un multiple de 128/48 000 s.
    for (const m of got)
      expect((m.atS * SR) / QUANTUM).toBeCloseTo(
        Math.round((m.atS * SR) / QUANTUM),
        6,
      );
  });

  it("ni un bruit blanc ni un silence ne sont une voix : aucun message", () => {
    const hiss = boot();
    const white = noise(0.3, 3, SR, 3);
    play(hiss.scope, hiss.processor, [white, white], white.length);
    expect(messages(hiss.scope)).toEqual([]);

    const mute = boot();
    const nothing = quiet(3);
    play(mute.scope, mute.processor, [nothing], nothing.length);
    expect(messages(mute.scope)).toEqual([]);
  });

  it("deux canaux : mélangés (moyenne) avant l'analyse — voix à gauche, silence à droite, même détection", () => {
    const mono = boot();
    const track = scene();
    play(mono.scope, mono.processor, [track], track.length);
    const stereo = boot();
    play(stereo.scope, stereo.processor, [track, quiet(3)], track.length);
    expect(messages(stereo.scope).map((m) => m.s)).toEqual([true, false]);
    // 6 dB de moins ne changent rien à −20 dBFS (seuil : −50 dB).
    expect(messages(stereo.scope)[0]?.atS).toBeCloseTo(
      messages(mono.scope)[0]?.atS ?? Number.NaN,
      2,
    );
  });

  it("options du nœud : le seuil d'énergie et la tenue sont ceux de `processorOptions`", () => {
    // −70 dBFS : sous le seuil par défaut (−50 dB), rien.
    const faint = boot();
    const low = scene(-70);
    play(faint.scope, faint.processor, [low], low.length);
    expect(messages(faint.scope)).toEqual([]);
    // Seuil abaissé : détectée.
    const keen = boot({ processorOptions: { thresholdDb: -100 } });
    play(keen.scope, keen.processor, [low], low.length);
    expect(messages(keen.scope).map((m) => m.s)).toEqual([true, false]);

    // Tenue de 100 ms au lieu de 400.
    const short = boot({ processorOptions: { holdMs: 100 } });
    const track = scene();
    play(short.scope, short.processor, [track], track.length);
    const off = messages(short.scope)[1]?.atS ?? Number.NaN;
    expect(off).toBeGreaterThan(1.5 + 0.1 - 0.04);
    expect(off).toBeLessThan(1.5 + 0.1 + 0.08);
  });

  it("sortie de commande : la présence monte de 0 à 1 en 150 ms, redescend en 800 ms, sans saut, identique sur tous les canaux", () => {
    const { scope, processor } = boot();
    const track = scene();
    const presence = new Float32Array(track.length);
    const twin = new Float32Array(track.length);
    play(scope, processor, [track], track.length, (at) => [
      [presence.subarray(at, at + QUANTUM), twin.subarray(at, at + QUANTUM)],
    ]);
    expect(Array.from(twin)).toEqual(Array.from(presence));
    const [on, off] = messages(scope);
    const sampleOf = (t: number) => Math.round(t * SR);
    // Le message est daté du DÉBUT du bloc où l'état change : la rampe part
    // dans ce bloc, au plus 127 échantillons après.
    const onAt = sampleOf(on?.atS ?? Number.NaN);
    const offAt = sampleOf(off?.atS ?? Number.NaN);
    expect(presence[onAt]).toBe(0);
    expect(presence[onAt + QUANTUM]).toBeGreaterThan(0);
    // Pentes : 1/(0,15 × 48 000) et 1/(0,8 × 48 000) par échantillon.
    const up = 1 / (0.15 * SR);
    const down = 1 / (0.8 * SR);
    let maxUp = 0;
    let maxDown = 0;
    for (let i = 1; i < presence.length; i++) {
      const d = (presence[i] ?? 0) - (presence[i - 1] ?? 0);
      if (d > maxUp) maxUp = d;
      if (-d > maxDown) maxDown = -d;
    }
    expect(maxUp).toBeCloseTo(up, 6);
    expect(maxDown).toBeCloseTo(down, 6);
    // Montée finie 150 ms après l'allumage (à un bloc près), pas avant.
    expect(presence[onAt + sampleOf(0.15) + QUANTUM]).toBe(1);
    expect(presence[onAt + sampleOf(0.15) - QUANTUM]).toBeLessThan(1);
    expect(presence[onAt + sampleOf(0.075)]).toBeGreaterThan(0.45);
    expect(presence[onAt + sampleOf(0.075)]).toBeLessThan(0.55);
    // Tenue : la présence reste à 1 jusqu'à l'extinction.
    expect(presence[offAt]).toBe(1);
    expect(presence[offAt + QUANTUM]).toBeLessThan(1);
    // Descente : la moitié du chemin 400 ms après, à zéro 800 ms après.
    expect(presence[offAt + sampleOf(0.4)]).toBeGreaterThan(0.45);
    expect(presence[offAt + sampleOf(0.4)]).toBeLessThan(0.55);
    expect(presence[offAt + sampleOf(0.8) - QUANTUM]).toBeGreaterThan(0);
    expect(presence[offAt + sampleOf(0.8) + QUANTUM]).toBe(0);
    // Jamais hors de [0, 1].
    expect(presence.every((v) => v >= 0 && v <= 1)).toBe(true);
  });

  it("« configure » règle l'enveloppe à chaud ; les messages malformés sont ignorés", () => {
    const { scope, processor } = boot();
    scope.port.deliver("configure");
    scope.port.deliver(null);
    scope.port.deliver({ configure: 12 });
    scope.port.deliver({ configure: null });
    scope.port.deliver({ autre: { attackMs: 1 } });
    const track = scene();
    const presence = new Float32Array(track.length);
    // Un nombre entier de blocs (1,49 s) : la voix parle encore.
    const half = 560 * QUANTUM;
    const outputs = (at: number) => [[presence.subarray(at, at + QUANTUM)]];
    // Première moitié : enveloppe par défaut (les messages ci-dessus n'ont rien changé).
    play(scope, processor, [track.subarray(0, half)], half, outputs);
    let max = 0;
    for (let i = 1; i < half; i++)
      max = Math.max(max, (presence[i] ?? 0) - (presence[i - 1] ?? 0));
    expect(max).toBeCloseTo(1 / (0.15 * SR), 6);
    // Puis une descente de 10 ms, réglée pendant que la voix parle.
    scope.port.deliver({ configure: { releaseMs: 10 } });
    play(scope, processor, [track.subarray(half)], track.length - half, (at) =>
      outputs(at + half),
    );
    const off = messages(scope)[1]?.atS ?? Number.NaN;
    // `configure` rend aussi à la tenue sa valeur par défaut (400 ms) : même extinction.
    expect(off).toBeGreaterThan(1.5 + 0.4 - 0.04);
    expect(off).toBeLessThan(1.5 + 0.4 + 0.08);
    const offAt = Math.round(off * SR);
    expect(presence[offAt]).toBe(1);
    // 480 échantillons de descente, partis dans le bloc de l'extinction.
    expect(presence[offAt + Math.round(0.01 * SR) + QUANTUM]).toBe(0);
    expect(presence[offAt + Math.round(0.01 * SR) - QUANTUM]).toBeGreaterThan(
      0,
    );
  });

  it("silence après une voix : aucun nombre dénormalisé dans les filtres (jusqu'à 20 fois plus lents)", () => {
    // Ce que le noyau range dans ses tableaux : la sortie de ses filtres.
    const tiny: number[] = [];
    let kept = 0;
    class Spied {
      constructor(length: number) {
        return new Proxy(new Float32Array(length), {
          set(target, key, value: number) {
            kept++;
            if (value !== 0 && Math.abs(value) < 2 ** -1022) tiny.push(value);
            target[Number(key)] = value;
            return true;
          },
          get: (target, key) => Reflect.get(target, key, target) as unknown,
        });
      }
    }
    const kernel = vm.runInNewContext(`(${voiceActivityKernel.toString()})()`, {
      Float32Array: Spied,
    }) as typeof KERNEL;
    const detector = kernel.createDetector(SR);
    const track = concat(voiced(0.2, -20), quiet(3));
    for (let at = 0; at + QUANTUM <= track.length; at += QUANTUM)
      detector.process([track.subarray(at, at + QUANTUM)], QUANTUM);
    expect(kept).toBeGreaterThan(10_000);
    expect(tiny).toHaveLength(0);
  });

  it("entrée débranchée : la présence reste à zéro sur la longueur de la sortie ; sans sortie non plus, rien ne lève", () => {
    const { scope, processor } = boot();
    const out = new Float32Array(QUANTUM).fill(0.5);
    expect(processor.process([], [[out]])).toBe(true);
    expect(Array.from(out)).toEqual(Array.from(new Float32Array(QUANTUM)));
    expect(processor.process([[]], [[out]])).toBe(true);
    expect(processor.process([], [])).toBe(true);
    expect(processor.process([[]], [[]])).toBe(true);
    for (let b = 0; b < 400; b++) processor.process([], []);
    expect(messages(scope)).toEqual([]);
  });

  it("une voix réelle (4 s de lecture après 0,5 s de silence) : allumée à son début, éteinte après sa fin", () => {
    const { scope, processor } = boot();
    const track = voiceTrack(SR, 0.5, 6);
    play(scope, processor, [track], track.length);
    const got = messages(scope);
    // Les états alternent, du premier « parle » au dernier « se tait ».
    expect(got.length % 2).toBe(0);
    expect(got.map((m) => m.s)).toEqual(got.map((_, k) => k % 2 === 0));
    expect(got[0]?.atS).toBeGreaterThan(0.5);
    expect(got[0]?.atS).toBeLessThan(1);
    // Fin de l'extrait à 4,5 s ; la tenue (400 ms) court depuis la dernière trame voisée.
    expect(got.at(-1)?.atS).toBeGreaterThan(4);
    expect(got.at(-1)?.atS).toBeLessThan(4.5 + 0.4 + 0.1);
    // La parole continue tient l'état : la voix parle plus de 3 des 4 secondes.
    let speaking = 0;
    for (let k = 0; k + 1 < got.length; k += 2)
      speaking += (got[k + 1]?.atS ?? 0) - (got[k]?.atS ?? 0);
    expect(speaking).toBeGreaterThan(3);
    // … et pas plus que l'extrait et ses tenues.
    expect(speaking).toBeLessThan(4.5);
  });
});

describe("le texte envoyé au fil audio se suffit à lui-même", () => {
  /**
   * Charge `source` comme le ferait `audioWorklet.addModule()` : un contexte
   * neuf, où n'existent que les globales d'un `AudioWorkletGlobalScope`.
   */
  const load = (source: string, sampleRate: number) => {
    const port = new FakePort();
    const registry = new Map<string, new (options?: unknown) => IRunnable>();
    const globals = {
      sampleRate,
      currentTime: 0,
      AudioWorkletProcessor: class {
        readonly port = port;
      },
      registerProcessor(
        name: string,
        ctor: new (options?: unknown) => IRunnable,
      ) {
        registry.set(name, ctor);
      },
    };
    vm.runInNewContext(source, globals);
    return { port, registry, globals };
  };
  const only = (
    registry: Map<string, new (options?: unknown) => IRunnable>,
  ) => [...registry.keys()];

  it("crêtes : mêmes envois que la fonction appelée directement", () => {
    const { port, registry } = load(levelsWorkletSource(), SR);
    expect(only(registry)).toEqual([LEVELS_PROCESSOR]);
    const Processor = registry.get(LEVELS_PROCESSOR);
    if (Processor === undefined) throw new Error("processeur absent");
    const processor = new Processor({ processorOptions: { every: 3 } });
    const tone = sine(440, -12, 0.05, SR);
    for (let b = 0; b < 3; b++)
      processor.process([[tone.subarray(b * QUANTUM, (b + 1) * QUANTUM)]], []);
    let peak = 0;
    for (let i = 0; i < 3 * QUANTUM; i++)
      peak = Math.max(peak, Math.abs(tone[i] ?? 0));
    expect(port.posted.map((m) => Array.from(m as Float32Array))).toEqual([
      [peak, 0],
    ]);
    port.deliver("stop");
    expect(processor.process([[]], [])).toBe(false);
  });

  it("intensité : le noyau voyage avec le processeur, et lit −23 LUFS", () => {
    const { port, registry } = load(loudnessWorkletSource(), SR);
    expect(only(registry)).toEqual([LOUDNESS_PROCESSOR]);
    const Processor = registry.get(LOUDNESS_PROCESSOR);
    if (Processor === undefined) throw new Error("processeur absent");
    const processor = new Processor();
    const tone = sine(1000, -23, 1, SR);
    for (let at = 0; at + QUANTUM <= tone.length; at += QUANTUM) {
      const block = tone.subarray(at, at + QUANTUM);
      processor.process([[block, block]], []);
    }
    const got = port.posted as IReading[];
    expect(got).toHaveLength(10);
    expect(got.at(-1)?.m).toBeCloseTo(bs1770([tone, tone], 28_800, 48_000), 3);
  });

  it("détection de parole : le noyau voyage avec le processeur, et date à l'horloge du contexte", () => {
    const { port, registry, globals } = load(voiceActivityWorkletSource(), SR);
    expect(only(registry)).toEqual([VOICE_ACTIVITY_PROCESSOR]);
    const Processor = registry.get(VOICE_ACTIVITY_PROCESSOR);
    if (Processor === undefined) throw new Error("processeur absent");
    const processor = new Processor({ processorOptions: { holdMs: 100 } });
    const track = voiceTrack(SR, 0.5, 6);
    for (let at = 0; at + QUANTUM <= track.length; at += QUANTUM) {
      processor.process([[track.subarray(at, at + QUANTUM)]], []);
      globals.currentTime += QUANTUM / SR;
    }
    const got = port.posted as IVoiceMessage[];
    expect(got.length).toBeGreaterThanOrEqual(2);
    expect(got[0]?.s).toBe(true);
    expect(got[0]?.atS).toBeGreaterThan(0.5);
    expect(got[0]?.atS).toBeLessThan(1);
    expect(got.at(-1)?.s).toBe(false);
  });
});
