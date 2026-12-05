/**
 * Processeur de TRANCHE : tout le traitement d'une voie de console dans un
 * seul nœud, calculé par un module WebAssembly compilé depuis Rust
 * (`app/frontend/wasm/strip/`). Il remplace la chaîne de nœuds natifs de
 * `ChannelStrip.ts` (une quarantaine de nœuds par tranche) : même calcul,
 * même ordre, en une boucle.
 *
 * - Les réglages sont des `AudioParam` du nœud (`parameterDescriptors`) : les
 *   rampes `setTargetAtTime` restent calculées par le navigateur, comme pour
 *   les nœuds natifs ; le module lit la valeur de chaque échantillon.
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
  params_ptr(): number;
  lengths_ptr(): number;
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
  process(id: number, frames: number): void;
}

interface IParamDescriptor {
  name: string;
  defaultValue: number;
  minValue?: number;
  maxValue?: number;
  automationRate: "a-rate" | "k-rate";
}

/** Ce que le processeur lit de l'`AudioWorkletGlobalScope`. */
export interface IStripScope {
  readonly sampleRate: number;
  AudioWorkletProcessor: new () => IWorkletProcessor;
  registerProcessor(
    name: string,
    processor: (new (options: {
      processorOptions?: unknown;
    }) => IWorkletProcessor) & { parameterDescriptors: IParamDescriptor[] },
  ): void;
}

export function stripWorkletMain(
  scope: IStripScope,
  name: string,
  params: readonly string[],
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
    typeof x.create === "function" &&
    x.memory instanceof WebAssembly.Memory;

  /** L'instance commune à toutes les tranches de ce contexte, et ses vues. */
  interface IShared {
    dsp: IStripExports;
    input: Float32Array;
    output: Float32Array;
    values: Float32Array;
    lengths: Uint32Array;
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
      values: new Float32Array(buf, x.params_ptr(), params.length * BLOCK),
      lengths: new Uint32Array(buf, x.lengths_ptr(), params.length),
    };
    return shared;
  };

  class StripProcessor extends scope.AudioWorkletProcessor {
    // Un accesseur, pas un champ statique initialisé : le transpileur pourrait
    // l'écrire avec une aide de module, absente du fil audio.
    static get parameterDescriptors(): IParamDescriptor[] {
      return params.map((p, i) => ({
        name: p,
        defaultValue: defaults[i] ?? 0,
        ...(p === "pan" ? { minValue: -1, maxValue: 1 } : {}),
        automationRate: "a-rate",
      }));
    }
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
        this.io = io;
        this.id = id;
        // Mesure à la demande (banc) : le fil audio ne poste rien de lui-même.
        this.port.addEventListener("message", () => {
          // oxlint-disable-next-line unicorn/require-post-message-target-origin
          this.port.postMessage({ retunes: io.dsp.retunes() });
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
    process(
      inputs: Float32Array[][],
      outputs: Float32Array[][],
      parameters: Readonly<Partial<Record<string, Float32Array>>>,
    ): boolean {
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
      for (let k = 0; k < params.length; k++) {
        const v = parameters[params[k] ?? ""];
        if (v === undefined) continue;
        if (v.length === 1) {
          io.values[k * BLOCK] = v.at(0) ?? 0;
          io.lengths[k] = 1;
        } else {
          io.values.set(v, k * BLOCK);
          io.lengths[k] = BLOCK;
        }
      }
      io.dsp.process(this.id, BLOCK);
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
  const names = JSON.stringify(STRIP_PARAMS);
  const defaults = JSON.stringify(STRIP_PARAMS.map((p) => STRIP_DEFAULTS[p]));
  return `(${stripWorkletMain.toString()})(globalThis, ${JSON.stringify(STRIP_PROCESSOR)}, ${names}, ${defaults});`;
}
