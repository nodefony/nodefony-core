/**
 * Les points de mesure (`web/engine/taps/`) sur un graphe FACTICE : des nœuds
 * qui notent leurs branchements et lèvent, comme les vrais, quand on défait
 * un câble qui n'existe pas (Web Audio API §1.5.3 : `disconnect(destination)`
 * → `InvalidAccessError`). Le son réel est prouvé ailleurs
 * (`clientMediaRender.test.ts`) ; ici, ce que le rendu ne montre pas : les
 * réglages posés sur les nœuds, les chemins d'erreur, la fin de vie.
 *
 * Aucune horloge réelle : les événements de l'enregistreur factice sont
 * livrés à la main, dans l'ordre où un navigateur les livre.
 */
import { setFlagsFromString } from "node:v8";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createChannelLevels } from "../src/web/engine/taps/ChannelLevels";
import { createLevelTap, silentStereo } from "../src/web/engine/taps/LevelTap";
import { createLoudnessTap } from "../src/web/engine/taps/LoudnessTap";
import {
  BANK_INPUTS,
  createPeakBank,
  openPeakBank,
} from "../src/web/engine/taps/PeakBank";
import {
  createRecorderTap,
  recordingType,
} from "../src/web/engine/taps/RecorderTap";
import type { IRecordingDevice } from "../src/web/engine/taps/RecorderTap";
import { createSpectrumTap } from "../src/web/engine/taps/SpectrumTap";
import {
  createVoiceActivityNode,
  createVoiceActivityTap,
} from "../src/web/engine/taps/VoiceActivityTap";
import { loadWorklet } from "../src/web/engine/worklets/loadWorklet";
import { sine } from "../src/web/testing/signals";

afterEach(() => {
  vi.unstubAllGlobals();
});

/** Un nœud qui note ses câbles, et refuse de défaire celui qui n'existe pas. */
class FakeNode {
  /** Câbles en place : `cible`, `sortie`, `entrée`. */
  readonly links: [unknown, number, number][] = [];
  /** Appels à `disconnect`, réussis ou non. */
  disconnects = 0;

  connect(target: unknown, output = 0, input = 0): void {
    this.links.push([target, output, input]);
  }

  disconnect(target?: unknown, output?: number, input?: number): void {
    this.disconnects++;
    if (target === undefined) {
      this.links.length = 0;
      return;
    }
    const at = this.links.findIndex(
      ([t, o, i]) =>
        t === target &&
        (output === undefined || o === output) &&
        (input === undefined || i === input),
    );
    if (at < 0)
      throw new DOMException("pas de câble vers ce nœud", "InvalidAccessError");
    this.links.splice(at, 1);
  }

  get targets(): unknown[] {
    return this.links.map(([t]) => t);
  }

  get node(): AudioNode {
    return this as unknown as AudioNode;
  }
}

/** Un `AnalyserNode` dont les relevés sont ceux qu'on lui donne. */
class FakeAnalyser extends FakeNode {
  fftSize = 0;
  smoothingTimeConstant = 0.8;
  channelCount = 2;
  channelCountMode = "max";
  channelInterpretation = "speakers";
  /** Raies en dB rendues par `getFloatFrequencyData`. */
  spectrum: (bin: number) => number = () => -Infinity;
  /** Échantillons rendus par `getFloatTimeDomainData`. */
  wave: Float32Array = new Float32Array(0);

  get frequencyBinCount(): number {
    return this.fftSize / 2;
  }

  getFloatFrequencyData(out: Float32Array): void {
    for (let k = 0; k < out.length; k++) out[k] = this.spectrum(k);
  }

  getFloatTimeDomainData(out: Float32Array): void {
    out.set(this.wave.subarray(0, out.length));
  }
}

/** Le port d'un `AudioWorkletNode` : un `EventTarget` qui note ce qu'il reçoit. */
class FakePort extends EventTarget {
  readonly posted: unknown[] = [];
  started = false;
  closed = false;

  postMessage(message: unknown): void {
    this.posted.push(message);
  }

  start(): void {
    this.started = true;
  }

  close(): void {
    this.closed = true;
  }

  /** Un message du fil audio (rien n'arrive par un port fermé ou pas démarré). */
  deliver(data: unknown): void {
    if (this.started && !this.closed)
      this.dispatchEvent(new MessageEvent("message", { data }));
  }
}

/** L'`AudioWorkletNode` posé sur `globalThis` le temps d'un test. */
class FakeWorkletNode extends FakeNode {
  static readonly made: FakeWorkletNode[] = [];
  readonly port = new FakePort();
  readonly context: unknown;
  readonly name: string;
  readonly options: AudioWorkletNodeOptions;

  constructor(
    context: unknown,
    name: string,
    options: AudioWorkletNodeOptions,
  ) {
    super();
    this.context = context;
    this.name = name;
    this.options = options;
    FakeWorkletNode.made.push(this);
  }
}

/** Un contexte : fabrique d'analyseurs, horloge, chargeur de modules. */
class FakeContext {
  sampleRate = 48_000;
  currentTime = 0;
  readonly analysers: FakeAnalyser[] = [];
  readonly splitters: FakeNode[] = [];
  /** Adresses passées à `addModule`. */
  readonly modules: string[] = [];
  /** Le prochain `addModule` échoue (CSP, contexte non sécurisé). */
  refuse = false;
  readonly audioWorklet = {
    addModule: (url: string): Promise<void> => {
      this.modules.push(url);
      if (this.refuse) return Promise.reject(new Error("module refusé"));
      return Promise.resolve();
    },
  };

  createAnalyser(): FakeAnalyser {
    const a = new FakeAnalyser();
    this.analysers.push(a);
    return a;
  }

  createChannelSplitter(): FakeNode {
    const s = new FakeNode();
    this.splitters.push(s);
    return s;
  }

  get ctx(): BaseAudioContext {
    return this as unknown as BaseAudioContext;
  }
}

const useWorklets = (): FakeWorkletNode[] => {
  FakeWorkletNode.made.length = 0;
  vi.stubGlobal("AudioWorkletNode", FakeWorkletNode);
  return FakeWorkletNode.made;
};

/** L'état d'une promesse une fois passées les microtâches en attente. */
function stateOf(p: Promise<unknown>): Promise<"tenue" | "en attente"> {
  const later = async (): Promise<"en attente"> => {
    for (let i = 0; i < 5; i++) await Promise.resolve();
    return "en attente";
  };
  return Promise.race([p.then((): "tenue" => "tenue"), later()]);
}

describe("SpectrumTap — barre-graphe sur un analyseur", () => {
  /** Carré moyen de la fenêtre de Blackman de l'analyseur (α = 0,16). */
  const BLACKMAN = 0.42 ** 2 + 0.5 ** 2 / 2 + 0.08 ** 2 / 2;

  it("analyseur réglé pour une mesure : somme mono, aucun lissage, taille demandée ; la source y est branchée", () => {
    const context = new FakeContext();
    const from = new FakeNode();
    const tap = createSpectrumTap(context.ctx, from.node, {
      resolution: "third",
      fftSize: 2048,
    });
    const [analyser] = context.analysers;
    expect(context.analysers).toHaveLength(1);
    expect(analyser?.fftSize).toBe(2048);
    expect(analyser?.smoothingTimeConstant).toBe(0);
    expect(analyser?.channelCount).toBe(1);
    expect(analyser?.channelCountMode).toBe("explicit");
    expect(analyser?.channelInterpretation).toBe("speakers");
    expect(from.targets).toEqual([analyser]);
    // Dérivation : l'analyseur ne renvoie rien dans le graphe.
    expect(analyser?.links).toEqual([]);
    expect(tap.layout.count).toBe(28);
    expect(tap.layout.resolution).toBe("third");
  });

  it("un sinus de crête −20 dBFS à 1 kHz se lit −23,01 dBFS efficaces dans la bande de 1 kHz, et nulle part ailleurs", () => {
    const context = new FakeContext();
    const from = new FakeNode();
    const tap = createSpectrumTap(context.ctx, from.node, {
      resolution: "octave",
      fftSize: 2048,
    });
    expect(tap.layout.count).toBe(10);
    // Raies de 23,4 Hz ; 1 kHz tombe sur la raie 43 (1 007,8 Hz). Un sinus
    // d'amplitude A laisse à l'analyseur une puissance totale A²/4 × le carré
    // moyen de la fenêtre, étalée ici sur trois raies voisines.
    const amplitude = 10 ** (-20 / 20);
    const total = (amplitude ** 2 / 4) * BLACKMAN;
    const lobe = new Map([
      [42, 0.25 * total],
      [43, 0.5 * total],
      [44, 0.25 * total],
    ]);
    const analyser = context.analysers[0];
    if (analyser === undefined) throw new Error("analyseur absent");
    analyser.spectrum = (k) => {
      const power = lobe.get(k);
      return power === undefined ? -Infinity : 10 * Math.log10(power);
    };
    const out = new Float32Array(10).fill(123);
    tap.read(out);
    // Octaves de 31,5 Hz à 16 kHz : 1 kHz est la 6e.
    expect(tap.layout.nominal[5]).toBe(1000);
    expect(out[5]).toBeCloseTo(-20 - 10 * Math.log10(2), 3);
    expect(Array.from(out).filter((_, b) => b !== 5)).toEqual(
      Array.from({ length: 9 }, () => -Infinity),
    );
  });

  it("chaque lecture reprend les raies de l'instant : rien ne reste de la précédente", () => {
    const context = new FakeContext();
    const tap = createSpectrumTap(context.ctx, new FakeNode().node, {
      resolution: "octave",
      fftSize: 1024,
    });
    const analyser = context.analysers[0];
    if (analyser === undefined) throw new Error("analyseur absent");
    const out = new Float32Array(10);
    analyser.spectrum = () => -40;
    tap.read(out);
    expect(out.every((v) => Number.isFinite(v))).toBe(true);
    analyser.spectrum = () => -Infinity;
    tap.read(out);
    expect(Array.from(out)).toEqual(
      Array.from({ length: 10 }, () => -Infinity),
    );
  });

  it.each(["suspended", "interrupted"])(
    "contexte « %s » : le silence, pas les dernières raies ; hors ligne, elles se lisent",
    (state) => {
      const context = new FakeContext();
      const tap = createSpectrumTap(context.ctx, new FakeNode().node, {
        resolution: "octave",
        fftSize: 1024,
      });
      for (const a of context.analysers) a.spectrum = () => -40;
      const read = () => {
        const out = new Float32Array(10);
        tap.read(out);
        return Array.from(out);
      };
      const playing = read();
      expect(playing.every((v) => Number.isFinite(v))).toBe(true);
      Object.assign(context, { state });
      expect(read()).toEqual(Array.from({ length: 10 }, () => -Infinity));
      Object.assign(context, { startRendering: () => undefined });
      expect(read()).toEqual(playing);
    },
  );

  it("retiré : seul son câble est défait", () => {
    const context = new FakeContext();
    const from = new FakeNode();
    const other = new FakeNode();
    from.connect(other);
    const tap = createSpectrumTap(context.ctx, from.node, {
      resolution: "octave",
      fftSize: 2048,
    });
    tap.remove();
    expect(from.targets).toEqual([other]);
  });

  it("retiré après que la source a quitté le graphe, ou deux fois : rien ne lève", () => {
    const context = new FakeContext();
    const from = new FakeNode();
    const tap = createSpectrumTap(context.ctx, from.node, {
      resolution: "octave",
      fftSize: 2048,
    });
    from.disconnect();
    expect(() => tap.remove()).not.toThrow();
    expect(() => tap.remove()).not.toThrow();
  });
});

/** Un `MediaRecorder` dont les événements se livrent à la main. */
class FakeMediaRecorder extends EventTarget {
  static supported: readonly string[] = [];
  static readonly made: FakeMediaRecorder[] = [];
  static isTypeSupported(type: string): boolean {
    return FakeMediaRecorder.supported.includes(type);
  }

  state: "inactive" | "recording" = "inactive";
  readonly stream: unknown;
  readonly options: { mimeType?: string };
  /** Pas des morceaux de chaque `start()`. */
  readonly starts: number[] = [];
  stops = 0;
  /** Le prochain `start()` lève (format refusé, piste terminée). */
  failNextStart = false;
  /** Événements en file : un navigateur les livre après coup, dans l'ordre. */
  readonly #queue: Event[] = [];

  constructor(stream: unknown, options: { mimeType?: string }) {
    super();
    this.stream = stream;
    this.options = options;
    FakeMediaRecorder.made.push(this);
  }

  get mimeType(): string {
    return this.options.mimeType ?? "audio/webm;codecs=opus";
  }

  start(timeslice: number): void {
    if (this.failNextStart) {
      this.failNextStart = false;
      throw new DOMException("format refusé", "NotSupportedError");
    }
    if (this.state !== "inactive")
      throw new DOMException("déjà en marche", "InvalidStateError");
    this.state = "recording";
    this.starts.push(timeslice);
  }

  /** Un morceau de `bytes` octets, mis en file. */
  chunk(bytes: number): void {
    this.#queue.push(
      Object.assign(new Event("dataavailable"), {
        data: new Blob([new Uint8Array(bytes).fill(bytes)]),
      }),
    );
  }

  /** Octets du dernier morceau, celui que `stop()` fait sortir. */
  tail = 0;

  /** `stop()` : inactif tout de suite ; dernier morceau puis « stop » en file. */
  stop(): void {
    if (this.state === "inactive")
      throw new DOMException("à l'arrêt", "InvalidStateError");
    this.stops++;
    this.state = "inactive";
    this.chunk(this.tail);
    this.tail = 0;
    this.#queue.push(new Event("stop"));
  }

  /** Le navigateur livre ce qui attend. */
  flush(): void {
    for (const e of this.#queue.splice(0)) this.dispatchEvent(e);
  }
}

/** Le nœud de `createMediaStreamDestination()`. */
class FakeStreamDestination extends FakeNode {
  readonly stream = { id: "flux" };
  channelCount = 2;
  channelCountMode = "max";
  channelInterpretation = "discrete";
}

/** Un `AudioContext` (temps réel) : le seul qui sache ouvrir un flux. */
class FakeAudioContext extends FakeContext {
  readonly destinations: FakeStreamDestination[] = [];
  createMediaStreamDestination(): FakeStreamDestination {
    const d = new FakeStreamDestination();
    this.destinations.push(d);
    return d;
  }
}

const useRecorder = (supported: readonly string[]) => {
  FakeMediaRecorder.supported = supported;
  FakeMediaRecorder.made.length = 0;
  vi.stubGlobal("MediaRecorder", FakeMediaRecorder);
  vi.stubGlobal("AudioContext", FakeAudioContext);
};

describe("RecorderTap — format d'enregistrement", () => {
  it("sans MediaRecorder (Node, vieux navigateur) : aucun", () => {
    expect(recordingType()).toBeNull();
  });

  it("Opus en MP4 d'abord, puis le MP4 du navigateur, puis Opus en WebM", () => {
    useRecorder([
      "audio/webm;codecs=opus",
      "audio/mp4",
      "audio/mp4;codecs=opus",
    ]);
    expect(recordingType()).toEqual({
      mimeType: "audio/mp4;codecs=opus",
      ext: "m4a",
    });
    FakeMediaRecorder.supported = ["audio/webm;codecs=opus", "audio/mp4"];
    expect(recordingType()).toEqual({ mimeType: "audio/mp4", ext: "m4a" });
    FakeMediaRecorder.supported = ["audio/webm;codecs=opus"];
    expect(recordingType()).toEqual({
      mimeType: "audio/webm;codecs=opus",
      ext: "webm",
    });
  });

  it("un MediaRecorder qui ne sait aucun de ces formats : aucun", () => {
    useRecorder(["audio/ogg"]);
    expect(recordingType()).toBeNull();
  });
});

describe("RecorderTap — l'enregistreur du navigateur", () => {
  const boot = (options: Parameters<typeof createRecorderTap>[2] = {}) => {
    const context = new FakeAudioContext();
    const from = new FakeNode();
    const tap = createRecorderTap(context.ctx, from.node, options);
    const recorder = FakeMediaRecorder.made.at(-1);
    const input = context.destinations.at(-1);
    if (recorder === undefined || input === undefined)
      throw new Error("enregistreur absent");
    return { context, from, tap, recorder, input };
  };

  it("un contexte hors ligne, ou pas d'AudioContext du tout : refus explicite, rien n'est branché", () => {
    const from = new FakeNode();
    // Node : ni `AudioContext` ni `MediaRecorder`.
    expect(() => createRecorderTap(new FakeContext().ctx, from.node)).toThrow(
      "enregistrer exige un AudioContext",
    );
    useRecorder(["audio/mp4"]);
    // `FakeContext` n'est pas un `AudioContext` : un contexte hors ligne.
    expect(() => createRecorderTap(new FakeContext().ctx, from.node)).toThrow(
      "enregistrer exige un AudioContext",
    );
    expect(from.links).toEqual([]);
    expect(FakeMediaRecorder.made).toEqual([]);
  });

  it("dérivation vers un flux à deux canaux « speakers », au premier format que le navigateur sait écrire", () => {
    useRecorder(["audio/mp4", "audio/webm;codecs=opus"]);
    const { from, tap, recorder, input } = boot();
    expect(from.targets).toEqual([input]);
    expect(input.channelCount).toBe(2);
    expect(input.channelCountMode).toBe("explicit");
    expect(input.channelInterpretation).toBe("speakers");
    expect(recorder.stream).toBe(input.stream);
    expect(recorder.options).toEqual({ mimeType: "audio/mp4" });
    expect(tap.mimeType).toBe("audio/mp4");
    expect(tap.recording).toBe(false);
    // Rien ne démarre avant `start()`.
    expect(recorder.starts).toEqual([]);
  });

  it("format et canaux demandés ; aucun format connu : le navigateur choisit, et le dit", () => {
    useRecorder(["audio/mp4"]);
    const asked = boot({ mimeType: "audio/ogg;codecs=opus", channels: 1 });
    expect(asked.input.channelCount).toBe(1);
    expect(asked.recorder.options).toEqual({
      mimeType: "audio/ogg;codecs=opus",
    });
    FakeMediaRecorder.supported = [];
    const free = boot();
    // Pas de `mimeType: ""`, que `MediaRecorder` refuserait de comprendre.
    expect(free.recorder.options).toEqual({});
    expect(free.tap.mimeType).toBe("audio/webm;codecs=opus");
  });

  it("une prise : les morceaux non vides, dans l'ordre, au format de l'enregistreur", async () => {
    useRecorder(["audio/mp4"]);
    const { tap, recorder } = boot();
    tap.start(250);
    expect(recorder.starts).toEqual([250]);
    expect(tap.recording).toBe(true);
    recorder.chunk(3);
    recorder.chunk(0); // morceau vide : rien à garder
    recorder.chunk(5);
    recorder.flush();
    recorder.tail = 2;
    const take = tap.stop();
    expect(tap.recording).toBe(false);
    expect(recorder.stops).toBe(1);
    // L'enregistrement attend le « stop » de l'enregistreur.
    expect(await stateOf(take)).toBe("en attente");
    recorder.flush();
    const blob = await take;
    expect(blob.type).toBe("audio/mp4");
    expect(Array.from(new Uint8Array(await blob.arrayBuffer()))).toEqual([
      3, 3, 3, 5, 5, 5, 5, 5, 2, 2,
    ]);
  });

  it("pas de morceaux par défaut : un par seconde", () => {
    useRecorder(["audio/mp4"]);
    const { tap, recorder } = boot();
    tap.start();
    expect(recorder.starts).toEqual([1000]);
  });

  it("deuxième prise : ni les morceaux de la première, ni les siens en double", async () => {
    useRecorder(["audio/mp4"]);
    const { tap, recorder } = boot();
    tap.start();
    recorder.chunk(4);
    const first = tap.stop();
    recorder.flush();
    expect((await first).size).toBe(4);

    tap.start();
    recorder.chunk(1);
    recorder.chunk(2);
    const second = tap.stop();
    recorder.flush();
    expect(
      Array.from(new Uint8Array(await (await second).arrayBuffer())),
    ).toEqual([1, 2, 2]);
  });

  it("relancé avant que l'arrêt soit livré : chaque prise garde ses morceaux, et chacune aboutit", async () => {
    useRecorder(["audio/mp4"]);
    const { tap, recorder } = boot();
    tap.start();
    recorder.chunk(3);
    recorder.flush();
    // `stop()` rend la main avant le dernier morceau et l'événement « stop ».
    recorder.chunk(1);
    const first = tap.stop();
    tap.start();
    expect(tap.recording).toBe(true);
    recorder.flush();
    expect(await stateOf(first)).toBe("tenue");
    expect(
      Array.from(new Uint8Array(await (await first).arrayBuffer())),
    ).toEqual([3, 3, 3, 1]);

    recorder.chunk(6);
    const second = tap.stop();
    recorder.flush();
    expect((await second).size).toBe(6);
  });

  it("démarrage refusé par l'enregistreur : l'erreur remonte, rien ne reste « en cours », la prise suivante marche", async () => {
    useRecorder(["audio/mp4"]);
    const { tap, recorder } = boot();
    recorder.failNextStart = true;
    expect(() => tap.start()).toThrow("format refusé");
    expect(tap.recording).toBe(false);
    // Rien n'a été démarré : un enregistrement vide, tout de suite.
    const none = tap.stop();
    expect(await stateOf(none)).toBe("tenue");
    expect((await none).size).toBe(0);
    expect(recorder.stops).toBe(0);

    tap.start();
    recorder.chunk(7);
    const take = tap.stop();
    recorder.flush();
    expect((await take).size).toBe(7);
  });

  it("start() pendant une prise : sans effet ; stop() deux fois : un seul arrêt, le second rend du vide", async () => {
    useRecorder(["audio/mp4"]);
    const { tap, recorder } = boot();
    tap.start(100);
    tap.start(500);
    expect(recorder.starts).toEqual([100]);
    recorder.chunk(9);
    const take = tap.stop();
    const again = tap.stop();
    expect(recorder.stops).toBe(1);
    expect(await stateOf(again)).toBe("tenue");
    expect((await again).size).toBe(0);
    expect((await again).type).toBe("audio/mp4");
    recorder.flush();
    expect((await take).size).toBe(9);
  });

  it("l'enregistreur s'arrête de lui-même (flux terminé) : plus « en cours », et stop() rend la prise", async () => {
    useRecorder(["audio/mp4"]);
    const { tap, recorder } = boot();
    tap.start();
    recorder.chunk(5);
    recorder.tail = 1;
    recorder.stop();
    recorder.flush();
    expect(tap.recording).toBe(false);
    const take = tap.stop();
    // Déjà à l'arrêt : pas de second `stop()` sur l'enregistreur (il lèverait).
    expect(recorder.stops).toBe(1);
    expect((await take).size).toBe(6);
  });

  it("retiré en pleine prise : l'enregistreur s'arrête, le câble est défait, le flux libéré", () => {
    useRecorder(["audio/mp4"]);
    const { from, tap, recorder, input } = boot();
    const other = new FakeNode();
    from.connect(other);
    input.connect("ailleurs");
    tap.start();
    tap.remove();
    expect(tap.recording).toBe(false);
    expect(recorder.stops).toBe(1);
    expect(from.targets).toEqual([other]);
    expect(input.links).toEqual([]);
  });
});

describe("RecorderTap — fin de vie, avec un appareil injecté", () => {
  const device = () => {
    const calls: string[] = [];
    const input = new FakeNode();
    const hooks: { stop: (() => void) | null } = { stop: null };
    const fake: IRecordingDevice = {
      input: input.node,
      mimeType: "audio/x-essai",
      start: (_slice, _data, stop) => {
        calls.push("start");
        hooks.stop = stop;
      },
      stop: () => {
        calls.push("stop");
        hooks.stop?.();
      },
      close: () => {
        calls.push("close");
      },
    };
    return { fake, calls, input };
  };

  it("l'appareil reçoit le contexte, les canaux et le format ; sans MediaRecorder, un format vide", () => {
    const context = new FakeContext();
    const { fake } = device();
    const seen: unknown[][] = [];
    const open = (...args: unknown[]) => {
      seen.push(args);
      return fake;
    };
    createRecorderTap(context.ctx, new FakeNode().node, { open });
    createRecorderTap(context.ctx, new FakeNode().node, {
      open,
      channels: 1,
      mimeType: "audio/mp4",
    });
    expect(seen).toEqual([
      [context, 2, ""],
      [context, 1, "audio/mp4"],
    ]);
  });

  it("retiré sans prise en cours : pas d'arrêt, câble défait, appareil fermé", () => {
    const { fake, calls, input } = device();
    const from = new FakeNode();
    const tap = createRecorderTap(new FakeContext().ctx, from.node, {
      open: () => fake,
    });
    expect(from.targets).toEqual([input]);
    tap.remove();
    expect(calls).toEqual(["close"]);
    expect(from.links).toEqual([]);
  });

  it("retiré après que la source a quitté le graphe : l'appareil est fermé quand même", () => {
    const { fake, calls } = device();
    const from = new FakeNode();
    const tap = createRecorderTap(new FakeContext().ctx, from.node, {
      open: () => fake,
    });
    tap.start();
    from.disconnect();
    expect(() => tap.remove()).not.toThrow();
    expect(calls).toEqual(["start", "stop", "close"]);
  });

  it("retiré deux fois : l'appareil n'est fermé qu'une fois", () => {
    const { fake, calls } = device();
    const tap = createRecorderTap(new FakeContext().ctx, new FakeNode().node, {
      open: () => fake,
    });
    tap.remove();
    expect(() => tap.remove()).not.toThrow();
    expect(calls).toEqual(["close"]);
  });
});

describe("LevelTap — deux analyseurs derrière un répartiteur", () => {
  it("crête et valeur efficace de chaque canal, datées à l'horloge du contexte", () => {
    const context = new FakeContext();
    const from = new FakeNode();
    const tap = createLevelTap(context.ctx, from.node, 1024);
    const [left, right] = context.analysers;
    const [splitter] = context.splitters;
    if (left === undefined || right === undefined || splitter === undefined)
      throw new Error("graphe incomplet");
    expect(from.targets).toEqual([splitter]);
    expect(splitter.links).toEqual([
      [left, 0, 0],
      [right, 1, 0],
    ]);
    expect([left.fftSize, right.fftSize]).toEqual([1024, 1024]);
    expect(left.smoothingTimeConstant).toBe(0);

    // 48 périodes entières de 2 250 Hz dans la fenêtre : efficace = crête − 3,01 dB.
    left.wave = sine(2250, -20, 1024 / 48_000, 48_000);
    right.wave = new Float32Array(1024);
    context.currentTime = 1.5;
    const out = silentStereo();
    tap.read(out);
    expect(out.left.peak).toBeCloseTo(-20, 1);
    expect(out.left.rms).toBeCloseTo(-20 - 10 * Math.log10(2), 2);
    expect(out.left.atMs).toBe(1500);
    expect(out.right).toEqual({ peak: -Infinity, rms: -Infinity, atMs: 1500 });

    const peaks = new Float32Array(2);
    right.wave = new Float32Array(1024).fill(-0.5);
    tap.readPeak(peaks);
    expect(peaks[0]).toBeCloseTo(-20, 1);
    expect(peaks[1]).toBeCloseTo(20 * Math.log10(0.5), 4);
  });

  it.each(["suspended", "interrupted"])(
    "contexte « %s » : le silence, pas la dernière fenêtre ; hors ligne, elle se lit",
    (state) => {
      const context = new FakeContext();
      const tap = createLevelTap(context.ctx, new FakeNode().node, 256);
      for (const a of context.analysers) a.wave = new Float32Array(256).fill(1);
      const out = silentStereo();
      const peaks = new Float32Array(2);
      const read = () => {
        tap.read(out);
        tap.readPeak(peaks);
        return [out.left.peak, out.left.rms, out.right.peak, ...peaks];
      };
      expect(read()).toEqual([0, 0, 0, 0, 0]);
      Object.assign(context, { state });
      expect(read()).toEqual(Array.from({ length: 5 }, () => -Infinity));
      Object.assign(context, { startRendering: () => undefined });
      expect(read()).toEqual([0, 0, 0, 0, 0]);
    },
  );

  it("tampon partagé : la lecture passe par le tampon fourni", () => {
    const context = new FakeContext();
    const shared = new Float32Array(256);
    const tap = createLevelTap(context.ctx, new FakeNode().node, 256, shared);
    const [left, right] = context.analysers;
    if (left === undefined || right === undefined)
      throw new Error("graphe incomplet");
    left.wave = new Float32Array(256).fill(0.25);
    right.wave = new Float32Array(256).fill(0.125);
    tap.readPeak(new Float32Array(2));
    // Le dernier canal lu y est resté.
    expect(Array.from(shared)).toEqual(Array.from(right.wave));
  });

  it("niveau au silence : −∞ partout", () => {
    expect(silentStereo()).toEqual({
      left: { peak: -Infinity, rms: -Infinity, atMs: 0 },
      right: { peak: -Infinity, rms: -Infinity, atMs: 0 },
    });
    // Deux objets distincts : remplir l'un ne touche pas l'autre.
    expect(silentStereo().left).not.toBe(silentStereo().left);
  });

  it("retiré : le répartiteur est détaché ; la source déjà partie, rien ne lève", () => {
    const context = new FakeContext();
    const from = new FakeNode();
    const tap = createLevelTap(context.ctx, from.node);
    const splitter = context.splitters[0];
    expect(context.analysers[0]?.fftSize).toBe(2048);
    tap.remove();
    expect(from.links).toEqual([]);
    expect(splitter?.links).toEqual([]);

    const gone = createLevelTap(context.ctx, from.node);
    from.disconnect();
    expect(() => gone.remove()).not.toThrow();
    expect(context.splitters[1]?.links).toEqual([]);
  });
});

describe("ChannelLevels — un analyseur par canal d'une sortie", () => {
  it.each(["suspended", "interrupted"])(
    "contexte « %s » : le silence, pas la dernière fenêtre ; hors ligne, elle se lit",
    (state) => {
      const context = new FakeContext();
      const from = new FakeNode().node;
      const tap = createChannelLevels(context.ctx, from, 6, 256);
      for (const a of context.analysers) a.wave = new Float32Array(256).fill(1);
      const read = () => {
        const peak = new Float32Array(6);
        const rms = new Float32Array(6);
        tap.read(peak, rms);
        return [...peak, ...rms];
      };
      const all = (v: number) => Array.from({ length: 12 }, () => v);
      expect(read()).toEqual(all(0));
      Object.assign(context, { state });
      expect(read()).toEqual(all(-Infinity));
      Object.assign(context, { startRendering: () => undefined });
      expect(read()).toEqual(all(0));
    },
  );
});

describe("chargeur de processeurs", () => {
  it("un module par contexte et par nom, chargé une fois, son adresse blob: révoquée", async () => {
    const context = new FakeContext();
    const revoked: string[] = [];
    const revoke = vi
      .spyOn(URL, "revokeObjectURL")
      .mockImplementation((url) => {
        revoked.push(url);
      });
    let built = 0;
    const source = () => `/* module ${String(++built)} */`;
    const first = loadWorklet(context.ctx, "a", source);
    expect(loadWorklet(context.ctx, "a", source)).toBe(first);
    await first;
    await loadWorklet(context.ctx, "b", source);
    const other = new FakeContext();
    await loadWorklet(other.ctx, "a", source);
    revoke.mockRestore();
    expect(built).toBe(3);
    expect(context.modules).toHaveLength(2);
    expect(context.modules.every((u) => u.startsWith("blob:"))).toBe(true);
    expect(revoked).toEqual([...context.modules, ...other.modules]);
  });

  it("un échec n'est pas gardé : l'appel suivant retente, et réussit", async () => {
    const context = new FakeContext();
    context.refuse = true;
    await expect(loadWorklet(context.ctx, "a", () => "")).rejects.toThrow(
      "module refusé",
    );
    context.refuse = false;
    await expect(loadWorklet(context.ctx, "a", () => "")).resolves.toBe(
      undefined,
    );
    expect(context.modules).toHaveLength(2);
  });

  const BUILT = "https://app.test/assets/a.processor.js";

  it("le fichier bâti d'abord, seul : le texte n'est pas fabriqué", async () => {
    const context = new FakeContext();
    let built = 0;
    const source = () => String(++built);
    await loadWorklet(context.ctx, "a", source, () => new URL(BUILT));
    expect(context.modules).toEqual([BUILT]);
    expect(built).toBe(0);
  });

  it("fichier refusé ou absent : le texte prend le relais, un seul chargement gardé", async () => {
    const context = new FakeContext();
    context.refuse = true;
    const file = () => new URL(BUILT);
    const first = loadWorklet(context.ctx, "a", () => "", file);
    context.refuse = false;
    await first;
    expect(context.modules).toEqual([BUILT, expect.stringMatching(/^blob:/)]);
    expect(loadWorklet(context.ctx, "a", () => "", file)).toBe(first);
  });

  it.each([
    ["source recopiée sans être compilée", "https://app.test/a.processor.ts"],
    ["incorporé en data:", "data:text/javascript;base64,YS5qcw=="],
    ["module lu du disque (Node)", "file:///lib/a.processor.js"],
    ["pas d'import.meta.url (script classique)", "./a.processor.js"],
  ])(
    "pas bâti ou pas servi — %s : le texte, sans essai perdu",
    async (_, url) => {
      const context = new FakeContext();
      await loadWorklet(
        context.ctx,
        "a",
        () => "",
        () => new URL(url),
      );
      expect(context.modules).toEqual([expect.stringMatching(/^blob:/)]);
    },
  );
});

describe("LoudnessTap — relevés du processeur d'intensité", () => {
  it("nœud sans sortie, deux canaux « speakers » ; chaque relevé met à jour la lecture, daté à l'horloge du contexte", async () => {
    const made = useWorklets();
    const context = new FakeContext();
    const from = new FakeNode();
    const tap = await createLoudnessTap(context.ctx, from.node);
    const node = made[0];
    if (node === undefined) throw new Error("nœud absent");
    expect(context.modules).toHaveLength(1);
    expect(node.name).toBe("nodefony-loudness");
    expect(node.options).toEqual({
      numberOfInputs: 1,
      numberOfOutputs: 0,
      channelCount: 2,
      channelCountMode: "explicit",
      channelInterpretation: "speakers",
    });
    expect(from.targets).toEqual([node]);
    expect(node.port.started).toBe(true);
    expect(tap.reading).toEqual({
      momentary: -Infinity,
      shortTerm: -Infinity,
      integrated: -Infinity,
      maxPeak: -Infinity,
      atMs: 0,
    });

    const seen: [number, number][] = [];
    tap.onReading = (reading, blocks) => {
      seen.push([reading.momentary, blocks]);
    };
    context.currentTime = 2.5;
    node.port.deliver({ m: -23, s: -24, i: -25, p: -3, n: 7 });
    expect(tap.reading).toEqual({
      momentary: -23,
      shortTerm: -24,
      integrated: -25,
      maxPeak: -3,
      atMs: 2500,
    });
    expect(tap.blocks).toBe(7);
    expect(seen).toEqual([[-23, 7]]);

    // Ce qui n'est pas un relevé est ignoré.
    for (const junk of [null, "reset", 12, { m: -1 }, { n: 3 }])
      node.port.deliver(junk);
    expect(tap.blocks).toBe(7);
    expect(seen).toHaveLength(1);

    // Sans rappel : la lecture suit quand même.
    tap.onReading = null;
    node.port.deliver({ m: -20, s: -20, i: -20, p: -1, n: 8 });
    expect(tap.reading.momentary).toBe(-20);
  });

  it("reset : le processeur est prévenu, la lecture retombe à −∞ sans attendre", async () => {
    const made = useWorklets();
    const context = new FakeContext();
    const tap = await createLoudnessTap(context.ctx, new FakeNode().node);
    const node = made[0];
    if (node === undefined) throw new Error("nœud absent");
    context.currentTime = 1;
    node.port.deliver({ m: -23, s: -24, i: -25, p: -3, n: 7 });
    tap.reset();
    expect(node.port.posted).toEqual(["reset"]);
    expect(tap.blocks).toBe(0);
    expect(tap.reading).toEqual({
      momentary: -Infinity,
      shortTerm: -Infinity,
      integrated: -Infinity,
      maxPeak: -Infinity,
      atMs: 1000,
    });
  });

  it("retiré : câble défait, plus aucun relevé ; la source déjà partie, ou deux fois, rien ne lève", async () => {
    const made = useWorklets();
    const context = new FakeContext();
    const from = new FakeNode();
    const tap = await createLoudnessTap(context.ctx, from.node);
    const node = made[0];
    if (node === undefined) throw new Error("nœud absent");
    let calls = 0;
    tap.onReading = () => {
      calls++;
    };
    tap.remove();
    expect(from.links).toEqual([]);
    node.port.deliver({ m: -23, s: -24, i: -25, p: -3, n: 7 });
    expect(calls).toBe(0);
    expect(tap.blocks).toBe(0);
    expect(() => tap.remove()).not.toThrow();

    const gone = await createLoudnessTap(context.ctx, from.node);
    from.disconnect();
    expect(() => gone.remove()).not.toThrow();
    // Le module n'a été chargé qu'une fois pour les deux points.
    expect(context.modules).toHaveLength(1);
  });

  it("module refusé : la création échoue, rien n'est branché ; un nouvel essai retente", async () => {
    const made = useWorklets();
    const context = new FakeContext();
    const from = new FakeNode();
    context.refuse = true;
    await expect(createLoudnessTap(context.ctx, from.node)).rejects.toThrow(
      "module refusé",
    );
    expect(made).toEqual([]);
    expect(from.links).toEqual([]);
    context.refuse = false;
    await createLoudnessTap(context.ctx, from.node);
    expect(made).toHaveLength(1);
  });
});

describe("VoiceActivityTap — changements d'état du processeur de parole", () => {
  it("nœud de mesure : aucune sortie, les options passent au processeur ; nœud de commande : une sortie mono", () => {
    const made = useWorklets();
    const context = new FakeContext();
    createVoiceActivityNode(context.ctx);
    createVoiceActivityNode(context.ctx, { holdMs: 200 }, 1);
    expect(made.map((n) => n.name)).toEqual([
      "nodefony-voice-activity",
      "nodefony-voice-activity",
    ]);
    expect(made[0]?.options).toEqual({
      numberOfInputs: 1,
      numberOfOutputs: 0,
      channelCount: 2,
      channelCountMode: "explicit",
      channelInterpretation: "speakers",
      processorOptions: {},
    });
    expect(made[1]?.options).toEqual({
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [1],
      channelCount: 2,
      channelCountMode: "explicit",
      channelInterpretation: "speakers",
      processorOptions: { holdMs: 200 },
    });
  });

  it("chaque changement d'état est rendu avec son instant ; ce qui n'en est pas un est ignoré", async () => {
    const made = useWorklets();
    const context = new FakeContext();
    const from = new FakeNode();
    const tap = await createVoiceActivityTap(context.ctx, from.node, {
      voicing: 0.7,
    });
    const node = made[0];
    if (node === undefined) throw new Error("nœud absent");
    expect(node.options.processorOptions).toEqual({ voicing: 0.7 });
    expect(node.options.numberOfOutputs).toBe(0);
    expect(from.targets).toEqual([node]);
    expect(tap.speaking).toBe(false);

    // Sans rappel : l'état suit quand même.
    node.port.deliver({ s: true, atS: 0.5 });
    expect(tap.speaking).toBe(true);

    const seen: [boolean, number][] = [];
    tap.onChange = (speaking, at) => {
      seen.push([speaking, at]);
    };
    node.port.deliver({ s: false, atS: 1.25 });
    for (const junk of [null, "x", { s: true }, { atS: 3 }, 4])
      node.port.deliver(junk);
    expect(seen).toEqual([[false, 1.25]]);
    expect(tap.speaking).toBe(false);
  });

  it("retiré : port fermé, câble défait, plus aucun rappel ; la source déjà partie, ou deux fois, rien ne lève", async () => {
    const made = useWorklets();
    const context = new FakeContext();
    const from = new FakeNode();
    const tap = await createVoiceActivityTap(context.ctx, from.node);
    const node = made[0];
    if (node === undefined) throw new Error("nœud absent");
    let calls = 0;
    tap.onChange = () => {
      calls++;
    };
    tap.remove();
    expect(node.port.closed).toBe(true);
    expect(from.links).toEqual([]);
    // Même livré de force (port factice rouvert), le message n'a plus d'écouteur.
    node.port.closed = false;
    node.port.deliver({ s: true, atS: 1 });
    expect(calls).toBe(0);
    expect(tap.speaking).toBe(false);
    expect(() => tap.remove()).not.toThrow();

    const gone = await createVoiceActivityTap(context.ctx, from.node);
    from.disconnect();
    expect(() => gone.remove()).not.toThrow();
    expect(made[1]?.port.closed).toBe(true);
  });

  it("module refusé : la création échoue, aucun nœud n'est fabriqué", async () => {
    const made = useWorklets();
    const context = new FakeContext();
    context.refuse = true;
    await expect(
      createVoiceActivityTap(context.ctx, new FakeNode().node),
    ).rejects.toThrow("module refusé");
    expect(made).toEqual([]);
  });
});

describe("PeakBank — les vumètres d'une console sur un processeur", () => {
  const bank = async (every?: number) => {
    const made = useWorklets();
    const context = new FakeContext();
    const peaks = await createPeakBank(context.ctx, every);
    return { made, context, peaks };
  };
  /** Les crêtes linéaires qu'un processeur poste : deux par entrée. */
  const posted = (values: Record<number, number>): Float32Array => {
    const out = new Float32Array(BANK_INPUTS * 2);
    for (const [at, v] of Object.entries(values)) out[Number(at)] = v;
    return out;
  };
  const db = (gain: number) => 20 * Math.log10(Math.fround(gain));

  it("AudioWorklet absent (page non sécurisée) : refus explicite, l'appelant garde les analyseurs", async () => {
    const context = new FakeContext();
    // Node : pas d'`AudioWorkletNode`.
    await expect(createPeakBank(context.ctx)).rejects.toThrow(
      "AudioWorklet indisponible",
    );
    useWorklets();
    const bare = { sampleRate: 48_000 } as unknown as BaseAudioContext;
    await expect(createPeakBank(bare)).rejects.toThrow(
      "AudioWorklet indisponible",
    );
    expect(context.modules).toEqual([]);
  });

  it("module refusé : l'échec remonte, aucun nœud", async () => {
    const made = useWorklets();
    const context = new FakeContext();
    context.refuse = true;
    await expect(createPeakBank(context.ctx)).rejects.toThrow("module refusé");
    expect(made).toEqual([]);
  });

  it("le premier nœud s'ouvre tout de suite : 32 entrées à deux canaux « discrete », sans sortie, à la cadence demandée", async () => {
    const { made, peaks } = await bank(3);
    expect(peaks.size).toBe(0);
    expect(made).toHaveLength(1);
    expect(made[0]?.name).toBe("nodefony-levels");
    expect(made[0]?.options).toEqual({
      numberOfInputs: 32,
      numberOfOutputs: 0,
      channelCount: 2,
      channelCountMode: "max", // ADR console-performance-pi D4 : un mono ne lit plus 128 zéros
      channelInterpretation: "discrete",
      processorOptions: { every: 3 },
    });
    expect(made[0]?.port.started).toBe(true);
    const other = await bank();
    expect(other.made[0]?.options.processorOptions).toEqual({ every: 6 });
  });

  it("chaque point occupe une entrée ; sa lecture rend les crêtes de SON entrée, en dBFS", async () => {
    const { made, peaks } = await bank();
    const a = new FakeNode();
    const b = new FakeNode();
    const readA = peaks.attach(a.node);
    const readB = peaks.attach(b.node);
    const node = made[0];
    if (node === undefined) throw new Error("nœud absent");
    expect(peaks.size).toBe(2);
    expect(a.links).toEqual([[node, 0, 0]]);
    expect(b.links).toEqual([[node, 0, 1]]);

    const out = new Float32Array(2);
    // Avant tout envoi : le silence.
    readA.readPeak(out);
    expect(Array.from(out)).toEqual([-Infinity, -Infinity]);

    node.port.deliver(posted({ 0: 0.5, 1: 0.25, 2: 1, 3: 0 }));
    readA.readPeak(out);
    expect(out[0]).toBeCloseTo(db(0.5), 5);
    expect(out[1]).toBeCloseTo(db(0.25), 5);
    readB.readPeak(out);
    expect(Array.from(out)).toEqual([0, -Infinity]);
  });

  it("plusieurs envois entre deux lectures : le maximum ; le premier envoi après une lecture remplace", async () => {
    const { made, peaks } = await bank();
    const reader = peaks.attach(new FakeNode().node);
    const node = made[0];
    if (node === undefined) throw new Error("nœud absent");
    const out = new Float32Array(2);
    node.port.deliver(posted({ 0: 0.25, 1: 0.5 }));
    node.port.deliver(posted({ 0: 0.75, 1: 0.125 }));
    node.port.deliver(posted({ 0: 0.5, 1: 0.25 }));
    reader.readPeak(out);
    expect(out[0]).toBeCloseTo(db(0.75), 5);
    expect(out[1]).toBeCloseTo(db(0.5), 5);
    // Lue : la crête suivante, plus basse, la remplace.
    node.port.deliver(posted({ 0: 0.125, 1: 0 }));
    reader.readPeak(out);
    expect(out[0]).toBeCloseTo(db(0.125), 5);
    expect(out[1]).toBe(-Infinity);
  });

  it("un message qui n'est pas un tableau de crêtes est ignoré ; un tableau plus court ne touche que ses entrées", async () => {
    const { made, peaks } = await bank();
    const reader = peaks.attach(new FakeNode().node);
    const node = made[0];
    if (node === undefined) throw new Error("nœud absent");
    const out = new Float32Array(2);
    node.port.deliver(posted({ 0: 0.5, 1: 0.5 }));
    for (const junk of [null, "stop", [1, 1], new Float64Array([1, 1])])
      node.port.deliver(junk);
    reader.readPeak(out);
    expect(out[0]).toBeCloseTo(db(0.5), 5);
    node.port.deliver(new Float32Array([0.25]));
    reader.readPeak(out);
    expect(out[0]).toBeCloseTo(db(0.25), 5);
    expect(out[1]).toBeCloseTo(db(0.5), 5);
  });

  it("33e point : un second nœud s'ouvre ; vidé, il est arrêté et fermé ; l'entrée libérée resservira, remise à zéro", async () => {
    const { made, peaks } = await bank();
    const sources = Array.from({ length: 33 }, () => new FakeNode());
    const readers = sources.map((s) => peaks.attach(s.node));
    expect(made).toHaveLength(2);
    expect(peaks.size).toBe(33);
    const [first, second] = made;
    if (first === undefined || second === undefined)
      throw new Error("nœuds absents");
    expect(sources[31]?.links).toEqual([[first, 0, 31]]);
    expect(sources[32]?.links).toEqual([[second, 0, 0]]);

    // Le second nœud se vide : « stop » au processeur, port fermé.
    readers[32]?.remove();
    expect(peaks.size).toBe(32);
    expect(sources[32]?.links).toEqual([]);
    expect(second.port.posted).toEqual(["stop"]);
    expect(second.port.closed).toBe(true);
    expect(first.port.closed).toBe(false);

    // Une entrée du premier se libère avec une crête dedans, puis ressert.
    first.port.deliver(posted({ 10: 0.9, 11: 0.9 }));
    readers[5]?.remove();
    readers[5]?.remove(); // deux fois : compté une fois
    expect(peaks.size).toBe(31);
    const again = new FakeNode();
    const reader = peaks.attach(again.node);
    expect(again.links).toEqual([[first, 0, 5]]);
    expect(made).toHaveLength(2);
    const out = new Float32Array(2).fill(1);
    reader.readPeak(out);
    expect(Array.from(out)).toEqual([-Infinity, -Infinity]);
  });

  it("`mute` : chaque nœud est prévenu une fois, aucun câble ne bouge ; au retour, la crête d'avant est oubliée", async () => {
    const made = useWorklets();
    const peaks = await openPeakBank(new FakeContext().ctx, 6);
    const sources = Array.from({ length: 33 }, () => new FakeNode());
    const readers = sources.slice(0, 32).map((s) => peaks.attach(s.node));
    made[0]?.port.deliver(posted({ 0: 1, 1: 1 }));
    peaks.mute(true);
    peaks.mute(true);
    expect(made[0]?.port.posted).toEqual(["mute"]);
    expect(sources[0]?.links).toEqual([[made[0], 0, 0]]);
    // Un nœud ouvert pendant ce temps naît muet.
    const last = sources[32];
    if (last === undefined) throw new Error("source absente");
    peaks.attach(last.node);
    expect(made[1]?.port.posted).toEqual(["mute"]);
    peaks.mute(false);
    expect(made.map((n) => n.port.posted)).toEqual([
      ["mute", "live"],
      ["mute", "live"],
    ]);
    const out = new Float32Array(2);
    readers[0]?.readPeak(out);
    expect(Array.from(out)).toEqual([-Infinity, -Infinity]);
  });

  it.each(["suspended", "interrupted"])(
    "contexte « %s » : la dernière crête ne reste pas ; à la reprise, rien d'avant ne revient",
    async (state) => {
      const { made, context, peaks } = await bank();
      const reader = peaks.attach(new FakeNode().node);
      const out = new Float32Array(2);
      const read = () => {
        reader.readPeak(out);
        return Array.from(out);
      };
      made[0]?.port.deliver(posted({ 0: 1, 1: 1 }));
      expect(read()).toEqual([0, 0]);
      expect(read()).toEqual([0, 0]); // pas de nouvel envoi : la même
      Object.assign(context, { state });
      expect(read()).toEqual([-Infinity, -Infinity]);
      Object.assign(context, { state: "running" });
      expect(read()).toEqual([-Infinity, -Infinity]);
      made[0]?.port.deliver(posted({ 0: 1, 1: 0 }));
      expect(read()).toEqual([0, -Infinity]);
      // Hors ligne, on suspend pour lire : la crête reste.
      const offline = new FakeContext();
      Object.assign(offline, { state, startRendering: () => undefined });
      const still = (await createPeakBank(offline.ctx)).attach(
        new FakeNode().node,
      );
      made[1]?.port.deliver(posted({ 0: 1, 1: 1 }));
      still.readPeak(out);
      expect(Array.from(out)).toEqual([0, 0]);
    },
  );

  it("banque oubliée sans un point : son nœud est rendu ; avec un point, il reste", async () => {
    setFlagsFromString("--expose-gc");
    const gc = runInNewContext("gc") as () => void;
    const made = useWorklets();
    await createPeakBank(new FakeContext().ctx);
    const used = new FakeNode();
    const reader = (await createPeakBank(new FakeContext().ctx)).attach(
      used.node,
    );
    await vi.waitFor(() => {
      gc();
      expect(made[0]?.port.closed).toBe(true);
    }, 10_000);
    expect(made[0]?.port.posted).toEqual(["stop"]);
    for (let i = 0; i < 5; i++) {
      gc();
      await new Promise((r) => setTimeout(r, 0));
    }
    expect(made[1]?.port.closed).toBe(false);
    reader.remove();
    expect(made[1]?.port.closed).toBe(true);
  }, 20_000);

  it("tout retiré : le dernier nœud est fermé ; un nouveau point en rouvre un", async () => {
    const { made, peaks } = await bank();
    const from = new FakeNode();
    const reader = peaks.attach(from.node);
    reader.remove();
    expect(peaks.size).toBe(0);
    expect(made[0]?.port.closed).toBe(true);
    const next = peaks.attach(from.node);
    expect(made).toHaveLength(2);
    expect(from.links).toEqual([[made[1], 0, 0]]);
    next.remove();
  });

  it("retiré après que la source a quitté le graphe : rien ne lève, l'entrée est rendue", async () => {
    const { peaks } = await bank();
    const from = new FakeNode();
    const keep = peaks.attach(new FakeNode().node);
    const reader = peaks.attach(from.node);
    from.disconnect();
    expect(() => reader.remove()).not.toThrow();
    expect(peaks.size).toBe(1);
    keep.remove();
  });
});
