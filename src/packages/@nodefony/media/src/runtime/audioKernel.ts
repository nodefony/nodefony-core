import { MediaRuntimeError } from "./errors";

/** Version du contrat entre JavaScript et un noyau audio (`native/README.md`). */
export const AUDIO_KERNEL_ABI = 1;

/** Format demandé à un noyau audio. */
export interface IAudioKernelOptions {
  /** Nombre de canaux. */
  readonly channels: number;
  /** Plus grand bloc que `process` recevra. */
  readonly maxFrames: number;
}

/** Un noyau audio instancié : un tableau par canal, en entrée comme en sortie. */
export interface IAudioKernel {
  readonly inputs: readonly Float32Array<ArrayBuffer>[];
  readonly outputs: readonly Float32Array<ArrayBuffer>[];
  /** Traite les `frames` premiers échantillons de chaque canal. N'alloue rien. */
  process(frames: number): void;
  /** Règle un paramètre du noyau ; sans effet s'il n'en expose pas. */
  setParameter(index: number, value: number): void;
}

type NumericExport = (...args: number[]) => number;

const isFunction = (value: unknown): value is NumericExport =>
  typeof value === "function";

const incompatible = (reason: string): MediaRuntimeError =>
  new MediaRuntimeError(
    "kernel-incompatible",
    `Noyau audio refusé : ${reason}`,
  );

/**
 * Instancie un noyau audio WebAssembly, quel que soit le langage qui l'a produit.
 *
 * Synchrone et sans chargement : c'est la moitié qui tourne DANS l'AudioWorklet,
 * où `fetch` n'existe pas. Le module arrive compilé par `processorOptions`.
 * Une instance par nœud audio : elle porte son propre état.
 *
 * @param source - module compilé par `compileWasm`, ou ses octets
 * @param options - canaux, et taille du plus grand bloc
 * @throws MediaRuntimeError `kernel-incompatible` si le contrat n'est pas tenu
 * @experimental
 */
export function createAudioKernel(
  source: WebAssembly.Module | BufferSource,
  options: IAudioKernelOptions,
): IAudioKernel {
  const { channels, maxFrames } = options;
  const module =
    source instanceof WebAssembly.Module
      ? source
      : new WebAssembly.Module(source);
  const needed = WebAssembly.Module.imports(module).at(0);
  if (needed !== undefined)
    throw incompatible(`il importe « ${needed.module}.${needed.name} »`);

  const { exports } = new WebAssembly.Instance(module);
  const required = (name: string): NumericExport => {
    const value: unknown = exports[name];
    if (!isFunction(value)) throw incompatible(`« ${name} » manque`);
    return value;
  };
  const { memory, _initialize, set_parameter } = exports;
  if (!(memory instanceof WebAssembly.Memory))
    throw incompatible("« memory » manque");
  const version = required("abi_version")();
  if (version !== AUDIO_KERNEL_ABI)
    throw incompatible(
      `contrat version ${version}, version ${AUDIO_KERNEL_ABI} attendue`,
    );
  // Point d'entrée que d'autres compilateurs (C, C++…) émettent.
  if (isFunction(_initialize)) _initialize();
  if (required("init")(channels, maxFrames) !== 0)
    throw incompatible(
      `${channels} canaux de ${maxFrames} échantillons non pris en charge`,
    );

  const planes = (pointer: NumericExport): Float32Array<ArrayBuffer>[] =>
    Array.from({ length: channels }, (_, channel) => {
      const address = pointer(channel);
      if (address === 0) throw incompatible(`canal ${channel} sans mémoire`);
      return new Float32Array(memory.buffer, address, maxFrames);
    });
  const run = required("process");
  return {
    inputs: planes(required("input_ptr")),
    outputs: planes(required("output_ptr")),
    process(frames) {
      if (frames > maxFrames)
        throw new RangeError(`bloc de ${frames}, ${maxFrames} au plus`);
      run(frames);
    },
    setParameter(index, value) {
      if (isFunction(set_parameter)) set_parameter(index, value);
    },
  };
}
