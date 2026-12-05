/**
 * Processeur de TRANCHE : tout le traitement d'une voie de console dans un
 * seul nœud, calculé par un module WebAssembly compilé depuis Rust
 * (`app/frontend/wasm/strip/`). Il remplace la chaîne de nœuds natifs de
 * `ChannelStrip.ts` (une quarantaine de nœuds par tranche) : même calcul,
 * même ordre, en une boucle.
 *
 * - Les réglages arrivent par le port du nœud, en événements
 *   {@link StripEvent} : « paramètre, cible, τ, instant ». Le MODULE calcule
 *   les rampes, comme le navigateur après `cancelAndHoldAtTime` puis
 *   `setTargetAtTime`. Pas d'`AudioParam` : sur le Pi, 16 paramètres en
 *   rampe coûtent au navigateur ~100 µs par nœud et par bloc, plus que tout
 *   le calcul de la tranche. Un événement arrivé en retard (instant déjà
 *   rendu) s'applique au premier échantillon du bloc suivant.
 * - Trois sorties stéréo : PRÉ (avant fader : écoute PFL, envois pré-fader),
 *   POST (après fader, avant mute : écoute AFL), SORTIE (après le mute).
 * - Le binaire arrive par `processorOptions.wasm` (un `ArrayBuffer`) et se
 *   compile dans le fil audio, UNE fois par contexte : une seule instance
 *   tient toutes les tranches (`create()` rend leur numéro). Une instance
 *   par tranche épuise l'espace d'adressage du Pi (~10 Go réservés par
 *   mémoire WebAssembly, 512 Go en tout) vers la cinquantième.
 *
 * Comme les autres processeurs : le module est le TEXTE de
 * {@link stripWorkletMain}, chargé par une adresse `blob:`. La fonction ne
 * doit référencer aucun symbole de module : seul son texte voyage.
 */

export const STRIP_PROCESSOR = "nodefony-strip";

/** Les paramètres, dans l'ordre du module Rust (`src/lib.rs`). */
export const STRIP_PARAMS = [
  "trim",
  "presenceDb",
  "midGain",
  "sideGain",
  "flat",
  "cut",
  "dry",
  "wet",
  "level",
  "eqLowDb",
  "eqMidDb",
  "eqMidHz",
  "eqHighDb",
  "pan",
  "fader",
  "gate",
] as const;
export type StripParam = (typeof STRIP_PARAMS)[number];

/** Valeurs au repos : la tranche neutre (sortie = entrée). */
export const STRIP_DEFAULTS: Readonly<Record<StripParam, number>> = {
  trim: 1,
  presenceDb: 0,
  midGain: 1,
  sideGain: 1,
  flat: 1,
  cut: 0,
  dry: 1,
  wet: 0,
  level: 1,
  eqLowDb: 0,
  eqMidDb: 0,
  eqMidHz: 1000,
  eqHighDb: 0,
  pan: 0,
  fader: 1,
  gate: 1,
};

/** Constantes de la tranche, passées au module (`configure`). */
export interface IStripConstants {
  presenceHz: number;
  presenceQ: number;
  cutHz: number;
  /** Q du passe-haut, en dB (convention Web Audio). */
  cutQDb: number;
  lowShelfHz: number;
  highShelfHz: number;
  midQ: number;
}

/**
 * Un réglage, posté au port du nœud : `[paramètre (indice dans
 * STRIP_PARAMS), cible, τ en secondes (0 : valeur posée), instant en
 * secondes du contexte]`.
 */
export type StripEvent = readonly [
  param: number,
  target: number,
  tau: number,
  time: number,
];

/** Ce que le nœud passe au processeur. */
export interface IStripProcessorOptions {
  wasm: ArrayBuffer;
  constants: IStripConstants;
}

interface IWorkletProcessor {
  readonly port: MessagePort;
}

interface IStripExports {
  memory: WebAssembly.Memory;
  input_ptr(): number;
  output_ptr(): number;
  /** Numéro de la nouvelle tranche, −1 si toutes sont prises. */
  create(): number;
  /** Recalculs de coefficients depuis l'instanciation, toutes tranches. */
  retunes(): number;
  configure(
    id: number,
    sampleRate: number,
    presenceHz: number,
    presenceQ: number,
    cutHz: number,
    cutQDb: number,
    lowHz: number,
    highHz: number,
    midQ: number,
  ): void;
  /** Valeur propre d'un paramètre (sa `defaultValue`), sans événement. */
  preset(id: number, param: number, value: number): void;
  /** 0 si refusé (file pleine). */
  schedule(
    id: number,
    param: number,
    target: number,
    tau: number,
    frame: number,
  ): number;
  process(id: number, start: number): void;
}

/** Ce que le processeur lit de l'`AudioWorkletGlobalScope`. */
export interface IStripScope {
  readonly sampleRate: number;
  /** Image du premier échantillon du bloc en cours. */
  readonly currentFrame: number;
  AudioWorkletProcessor: new () => IWorkletProcessor;
  registerProcessor(
    name: string,
    processor: new (options: {
      processorOptions?: unknown;
    }) => IWorkletProcessor,
  ): void;
}

export function stripWorkletMain(
  scope: IStripScope,
  name: string,
  defaults: readonly number[],
): void {
  const BLOCK = 128;
  const isOptions = (o: unknown): o is IStripProcessorOptions =>
    typeof o === "object" &&
    o !== null &&
    "wasm" in o &&
    o.wasm instanceof ArrayBuffer &&
    "constants" in o;
  const isExports = (
    x: WebAssembly.Exports,
  ): x is WebAssembly.Exports & IStripExports =>
    typeof x.process === "function" &&
    typeof x.schedule === "function" &&
    x.memory instanceof WebAssembly.Memory;
  const isEvent = (d: unknown): d is StripEvent =>
    Array.isArray(d) && d.length === 4 && d.every((v) => typeof v === "number");

  /** L'instance commune à toutes les tranches de ce contexte, et ses vues. */
  interface IShared {
    dsp: IStripExports;
    input: Float32Array;
    output: Float32Array;
  }
  let shared: IShared | null = null;
  const instantiate = (wasm: ArrayBuffer): IShared => {
    if (shared !== null) return shared;
    // Compilation synchrone : permise hors du fil principal, une fois par contexte.
    const x = new WebAssembly.Instance(new WebAssembly.Module(wasm), {})
      .exports;
    if (!isExports(x)) throw new Error("exports WebAssembly inattendus");
    // La mémoire ne grandit jamais (aucune allocation) : les vues restent valides.
    const buf = x.memory.buffer;
    shared = {
      dsp: x,
      input: new Float32Array(buf, x.input_ptr(), 2 * BLOCK),
      output: new Float32Array(buf, x.output_ptr(), 6 * BLOCK),
    };
    return shared;
  };

  class StripProcessor extends scope.AudioWorkletProcessor {
    /** `null` : le module n'a pas pu s'instancier — la tranche rend du silence. */
    io: IShared | null;
    /** Le numéro de cette tranche dans l'instance commune. */
    id: number;
    constructor(options: { processorOptions?: unknown }) {
      super();
      this.io = null;
      this.id = -1;
      const o = options.processorOptions;
      try {
        if (!isOptions(o)) throw new Error("processorOptions.wasm manquant");
        const io = instantiate(o.wasm);
        const id = io.dsp.create();
        if (id < 0) throw new Error("plus de tranche libre dans le module");
        const c = o.constants;
        io.dsp.configure(
          id,
          scope.sampleRate,
          c.presenceHz,
          c.presenceQ,
          c.cutHz,
          c.cutQDb,
          c.lowShelfHz,
          c.highShelfHz,
          c.midQ,
        );
        // Valeurs au repos : celles d'où partent les premières rampes.
        for (const [k, v] of defaults.entries()) io.dsp.preset(id, k, v);
        this.io = io;
        this.id = id;
        this.port.addEventListener("message", (e: MessageEvent<unknown>) => {
          const d = e.data;
          if (isEvent(d)) {
            const [param, target, tau, time] = d;
            io.dsp.schedule(
              id,
              param,
              target,
              tau,
              Math.round(time * scope.sampleRate),
            );
          } else if (d === "stats") {
            // Mesure à la demande (banc) : le fil audio ne poste rien de lui-même.
            // oxlint-disable-next-line unicorn/require-post-message-target-origin
            this.port.postMessage({ retunes: io.dsp.retunes() });
          }
        });
        this.port.start();
      } catch (e) {
        // Dit pourquoi au fil principal (un `processorerror` n'en dit rien).
        // Un `MessagePort` n'a pas d'origine cible (ce n'est pas `window.postMessage`).
        const error = `tranche WebAssembly : ${e instanceof Error ? e.message : String(e)}`;
        // oxlint-disable-next-line unicorn/require-post-message-target-origin
        this.port.postMessage({ error });
      }
    }
    process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
      const io = this.io;
      // Sans module, les sorties restent à zéro (le navigateur les remet à zéro).
      if (io === null) return true;
      // Entrée débranchée : aucun canal. `at()` dit « peut-être absent ».
      const channels = inputs.at(0) ?? [];
      const left = channels.at(0);
      if (left === undefined) io.input.fill(0);
      else {
        io.input.set(left, 0);
        io.input.set(channels.at(1) ?? left, BLOCK);
      }
      io.dsp.process(this.id, scope.currentFrame);
      const out = io.output;
      for (let o = 0; o < 3; o++) {
        const pair = outputs.at(o);
        if (pair === undefined) continue;
        pair[0]?.set(out.subarray(2 * o * BLOCK, (2 * o + 1) * BLOCK));
        pair[1]?.set(out.subarray((2 * o + 1) * BLOCK, (2 * o + 2) * BLOCK));
      }
      return true;
    }
  }
  scope.registerProcessor(name, StripProcessor);
}

/** Le texte du module à charger par `audioWorklet.addModule()`. */
export function stripWorkletSource(): string {
  const defaults = JSON.stringify(STRIP_PARAMS.map((p) => STRIP_DEFAULTS[p]));
  return `(${stripWorkletMain.toString()})(globalThis, ${JSON.stringify(STRIP_PROCESSOR)}, ${defaults});`;
}
