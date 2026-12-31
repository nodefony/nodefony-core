/**
 * L'`AudioWorkletGlobalScope` (Web Audio API §1.32.2) vu d'un fichier
 * `*.processor.ts` : la page n'a pas ces globales, les déclarer mentirait à
 * toute la lib. Vérifiées UNE fois, au chargement du module.
 */

/** Un processeur, tel que la lib s'en sert : son port vers la page. */
export interface IWorkletProcessor {
  /** Les messages avec le nœud (`AudioWorkletNode.port`). */
  readonly port: MessagePort;
}

/** Ce que les processeurs de la lib en lisent, ensemble. */
export interface IAudioWorkletScope {
  readonly currentFrame: number;
  readonly currentTime: number;
  readonly sampleRate: number;
  AudioWorkletProcessor: new () => IWorkletProcessor;
  registerProcessor(
    name: string,
    /** `never` là où les réglages ENTRENT : chaque processeur a les siens. */
    processor: new (options: never) => IWorkletProcessor,
  ): void;
}

const isWorkletScope = (g: object): g is IAudioWorkletScope =>
  "currentFrame" in g &&
  "currentTime" in g &&
  "sampleRate" in g &&
  typeof g.sampleRate === "number" &&
  "AudioWorkletProcessor" in g &&
  typeof g.AudioWorkletProcessor === "function" &&
  "registerProcessor" in g &&
  typeof g.registerProcessor === "function";

/** Les globales du fil audio ; `TypeError` ailleurs : `addModule` est rejeté, et le dit. */
export function workletScope(g: object = globalThis): IAudioWorkletScope {
  if (isWorkletScope(g)) return g;
  throw new TypeError("processeur chargé hors d'un AudioWorklet");
}
