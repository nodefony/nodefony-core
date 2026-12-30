/**
 * Socle navigateur de `@nodefony/media` : charger du WebAssembly et des
 * processeurs audio sous une politique de contenu stricte.
 *
 * @experimental
 */
export { compileWasm, type WasmSource } from "./wasm";
export {
  AUDIO_KERNEL_ABI,
  createAudioKernel,
  type IAudioKernel,
  type IAudioKernelOptions,
} from "./audioKernel";
export { addProcessor } from "./processor";
export { MediaRuntimeError, type MediaRuntimeErrorReason } from "./errors";
