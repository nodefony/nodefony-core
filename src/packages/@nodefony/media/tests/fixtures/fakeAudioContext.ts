/**
 * Contexte audio factice, STRICT comme l'est Web Audio — pour les tests de fin
 * de vie et d'erreur du moteur et du lecteur, sans navigateur ni fil audio.
 *
 * Strict, c'est-à-dire qu'il lève là où le vrai lève :
 *  - `createMediaElementSource()` deux fois pour le même élément
 *    (`InvalidStateError`, Web Audio API §1.4.2) ;
 *  - `disconnect(cible)` d'un câble qui n'existe pas (`InvalidAccessError`).
 * Un factice plus tolérant laisserait passer ce que Chrome refuse.
 *
 * Aucune horloge : `resume`, `suspend`, `close` rendent des promesses déjà
 * tenues (ou ce que le test leur fait rendre), `currentTime` ne bouge que si le
 * test l'écrit.
 */
import type { IMediaBus } from "../../src/model/events";

export interface IFakeParam {
  value: number;
  /** Dernière cible demandée par une rampe. */
  target: number | null;
  cancelAndHoldAtTime(): void;
  setTargetAtTime(target: number): void;
}

export interface IFakeNode {
  type: string;
  /** Les nœuds où celui-ci est branché, dans l'ordre des `connect`. */
  to: IFakeNode[];
  /** Nombre de `disconnect` reçus (un débranchement, même refait aussitôt, s'entend). */
  disconnects: number;
  channelCount: number;
  channelCountMode: string;
  channelInterpretation: string;
  gain: IFakeParam;
  pan: IFakeParam;
  frequency: IFakeParam;
  Q: IFakeParam;
  threshold: IFakeParam;
  knee: IFakeParam;
  ratio: IFakeParam;
  attack: IFakeParam;
  release: IFakeParam;
  reduction: number;
  // ── Analyseur ──
  fftSize: number;
  readonly frequencyBinCount: number;
  smoothingTimeConstant: number;
  getFloatTimeDomainData(out: Float32Array): void;
  getFloatFrequencyData(out: Float32Array): void;
  connect(next: IFakeNode): IFakeNode;
  disconnect(next?: IFakeNode): void;
}

const fakeParam = (value: number): IFakeParam => ({
  value,
  target: null,
  cancelAndHoldAtTime: () => undefined,
  setTargetAtTime(target) {
    this.target = target;
  },
});

/** Ce que les analyseurs factices rendent : un échantillon constant, un niveau par raie. */
export interface IFakeSignal {
  /** Valeur de chaque échantillon rendu par `getFloatTimeDomainData`. */
  sample: number;
  /** Niveau de chaque raie rendu par `getFloatFrequencyData`, en dB. */
  binDb: number;
}

export function fakeNode(
  type: string,
  signal: IFakeSignal = { sample: 0, binDb: -Infinity },
): IFakeNode {
  const node: IFakeNode = {
    type,
    to: [],
    disconnects: 0,
    channelCount: 2,
    channelCountMode: "max",
    channelInterpretation: "speakers",
    gain: fakeParam(1),
    pan: fakeParam(0),
    frequency: fakeParam(0),
    Q: fakeParam(0),
    threshold: fakeParam(0),
    knee: fakeParam(0),
    ratio: fakeParam(0),
    attack: fakeParam(0),
    release: fakeParam(0),
    reduction: 0,
    fftSize: 2048,
    get frequencyBinCount() {
      return node.fftSize / 2;
    },
    smoothingTimeConstant: 0.8,
    getFloatTimeDomainData(out) {
      out.fill(signal.sample);
    },
    getFloatFrequencyData(out) {
      out.fill(signal.binDb);
    },
    connect(next) {
      node.to.push(next);
      return next;
    },
    disconnect(next) {
      node.disconnects++;
      if (next === undefined) {
        node.to = [];
        return;
      }
      if (!node.to.includes(next))
        throw new DOMException(
          "the given destination is not connected",
          "InvalidAccessError",
        );
      node.to = node.to.filter((n) => n !== next);
    },
  };
  return node;
}

export interface IFakeContextOptions {
  /** Ce que `resume()` fait ; par défaut, le contexte passe à `running`. */
  resume?: (ctx: IFakeContext) => Promise<void>;
  /** Ce que `suspend()` fait ; par défaut, le contexte passe à `suspended`. */
  suspend?: (ctx: IFakeContext) => Promise<void>;
  /** Ce que `close()` fait ; par défaut, le contexte passe à `closed`. */
  close?: (ctx: IFakeContext) => Promise<void>;
  /** Ce que `audioWorklet.addModule()` rend ; par défaut, une promesse tenue. */
  addModule?: () => Promise<void>;
}

export interface IFakeContext {
  state: string;
  currentTime: number;
  sampleRate: number;
  baseLatency: number;
  outputLatency: number;
  destination: IFakeNode;
  /** Le type de chaque nœud créé, dans l'ordre. */
  created: string[];
  /** Chaque nœud créé, dans le même ordre. */
  nodes: IFakeNode[];
  /** Ce que rendent les analyseurs (modifiable en cours de test). */
  signal: IFakeSignal;
  /** Appels reçus, par méthode de fin de vie. */
  calls: { resume: number; suspend: number; close: number; addModule: number };
  /** La source de chaque élément (créée une fois : la seconde demande lève). */
  elementSources: Map<object, IFakeNode>;
  /** Éléments pour lesquels `createMediaElementSource` doit lever. */
  refused: Set<object>;
  audioWorklet: { addModule(url: string): Promise<void> };
  addEventListener(type: string, listener: () => void): void;
  /** Change l'état comme le ferait le navigateur, et prévient (`statechange`). */
  emit(state: string): void;
  resume(): Promise<void>;
  suspend(): Promise<void>;
  close(): Promise<void>;
  createGain(): IFakeNode;
  createStereoPanner(): IFakeNode;
  createBiquadFilter(): IFakeNode;
  createChannelSplitter(): IFakeNode;
  createChannelMerger(): IFakeNode;
  createDynamicsCompressor(): IFakeNode;
  createAnalyser(): IFakeNode;
  createMediaElementSource(element: object): IFakeNode;
}

/** Un contexte suspendu, que `resume()` fait tourner (comme dans un geste). */
export function fakeAudioContext(
  options: IFakeContextOptions = {},
): IFakeContext {
  const listeners = new Set<() => void>();
  const signal: IFakeSignal = { sample: 0, binDb: -Infinity };
  const created: string[] = [];
  const nodes: IFakeNode[] = [];
  const make = (type: string) => () => {
    created.push(type);
    const node = fakeNode(type, signal);
    nodes.push(node);
    return node;
  };
  const ctx: IFakeContext = {
    state: "suspended",
    currentTime: 0,
    sampleRate: 48000,
    baseLatency: 0.01,
    outputLatency: 0.02,
    destination: fakeNode("destination"),
    created,
    nodes,
    signal,
    calls: { resume: 0, suspend: 0, close: 0, addModule: 0 },
    elementSources: new Map(),
    refused: new Set(),
    audioWorklet: {
      addModule() {
        ctx.calls.addModule++;
        return options.addModule?.() ?? Promise.resolve();
      },
    },
    addEventListener(type, listener) {
      if (type === "statechange") listeners.add(listener);
    },
    emit(state) {
      ctx.state = state;
      for (const l of listeners) l();
    },
    resume() {
      ctx.calls.resume++;
      if (options.resume !== undefined) return options.resume(ctx);
      ctx.emit("running");
      return Promise.resolve();
    },
    suspend() {
      ctx.calls.suspend++;
      if (options.suspend !== undefined) return options.suspend(ctx);
      ctx.emit("suspended");
      return Promise.resolve();
    },
    close() {
      ctx.calls.close++;
      if (options.close !== undefined) return options.close(ctx);
      ctx.emit("closed");
      return Promise.resolve();
    },
    createGain: make("gain"),
    createStereoPanner: make("panner"),
    createBiquadFilter: make("biquad"),
    createChannelSplitter: make("splitter"),
    createChannelMerger: make("merger"),
    createDynamicsCompressor: make("compressor"),
    createAnalyser: make("analyser"),
    createMediaElementSource(element) {
      if (ctx.refused.has(element))
        throw new DOMException(
          "element is bound to another context",
          "InvalidStateError",
        );
      if (ctx.elementSources.has(element))
        throw new DOMException(
          "HTMLMediaElement already connected previously to a different MediaElementSourceNode",
          "InvalidStateError",
        );
      const node = make("element")();
      ctx.elementSources.set(element, node);
      return node;
    },
  };
  return ctx;
}

/** Le moteur ne lit que la surface ci-dessus : le factice lui suffit. */
export const asAudioContext = (fake: IFakeContext): AudioContext =>
  fake as unknown as AudioContext;
export const asAudioNode = (fake: IFakeNode): AudioNode =>
  fake as unknown as AudioNode;

/** Un élément média lu par MSE (`blob:`), sans DOM. */
export interface IFakeElement {
  currentSrc: string;
  src: string;
  crossOrigin: string | null;
}
export const fakeElement = (
  currentSrc = "blob:https://media.example/ch1",
): IFakeElement => ({ currentSrc, src: "", crossOrigin: null });
export const asElement = (fake: IFakeElement): HTMLMediaElement =>
  fake as unknown as HTMLMediaElement;

/** Un bus qui retient tout ce qui y est publié, dans l'ordre. */
export interface IRecordingBus extends IMediaBus {
  /** `[nom, ...arguments]` de chaque événement publié. */
  events: unknown[][];
  /** Les arguments de chaque publication de `name`. */
  of(name: string): unknown[][];
}
export function recordingBus(): IRecordingBus {
  const events: unknown[][] = [];
  return {
    events,
    of: (name) => events.filter((e) => e[0] === name).map((e) => e.slice(1)),
    fire(name, ...args) {
      events.push([name, ...args]);
      return true;
    },
    on: () => undefined,
    off: () => undefined,
  };
}

/** Port factice d'un `AudioWorkletNode` : le test y fait arriver des messages. */
export interface IFakePort {
  posted: unknown[];
  started: boolean;
  /** `close()` appelé : le port ne livre plus rien. */
  closed: boolean;
  listeners: Set<(e: MessageEvent<unknown>) => void>;
  postMessage(data: unknown): void;
  addEventListener(type: string, l: (e: MessageEvent<unknown>) => void): void;
  removeEventListener(
    type: string,
    l: (e: MessageEvent<unknown>) => void,
  ): void;
  start(): void;
  close(): void;
  /** Livre `data` à qui écoute encore. */
  deliver(data: unknown): void;
}

/**
 * `AudioWorkletNode` factice, à poser sur `globalThis` le temps d'un test
 * (`vi.stubGlobal`) : les taps l'instancient par son nom global, comme dans
 * une page. `instances` retient chaque nœud créé.
 */
export function fakeWorkletNodeClass(): {
  Node: new (ctx: unknown, name: string) => IFakeNode & { port: IFakePort };
  instances: (IFakeNode & { port: IFakePort; name: string })[];
} {
  const instances: (IFakeNode & { port: IFakePort; name: string })[] = [];
  class FakeWorkletNode {
    constructor(_ctx: unknown, name: string) {
      const port: IFakePort = {
        posted: [],
        started: false,
        closed: false,
        listeners: new Set(),
        postMessage(data) {
          port.posted.push(data);
        },
        addEventListener(_type, l) {
          port.listeners.add(l);
        },
        removeEventListener(_type, l) {
          port.listeners.delete(l);
        },
        start() {
          port.started = true;
        },
        close() {
          port.closed = true;
        },
        deliver(data) {
          if (port.closed) return;
          for (const l of port.listeners)
            l({ data } as unknown as MessageEvent<unknown>);
        },
      };
      const node = Object.assign(fakeNode("worklet"), { port, name });
      instances.push(node);
      // Un constructeur qui rend un objet : c'est lui que `new` donne.
      return node;
    }
  }
  return {
    Node: FakeWorkletNode as unknown as new (
      ctx: unknown,
      name: string,
    ) => IFakeNode & { port: IFakePort },
    instances,
  };
}
