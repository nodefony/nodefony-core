/**
 * Processeur de CRÊTES du fil audio : un seul nœud mesure jusqu'à N points de
 * la console à la fois (une entrée par point), à la place de deux
 * `AnalyserNode` par point lus par le fil principal à chaque image.
 *
 * Chaque bloc de 128 échantillons, il tient le maximum de |x| de chaque canal
 * de chaque entrée ; tous les `every` blocs, il poste ces crêtes LINÉAIRES —
 * `[G0, D0, G1, D1, …]` — puis repart de zéro. Aucune crête n'est perdue :
 * chaque échantillon est vu une fois, ce qu'aucune fenêtre d'analyseur lue à
 * 60 Hz ne garantit. Tout au silence : un dernier envoi à zéro, puis plus
 * rien tant que le silence dure (une console à l'arrêt ne poste rien).
 * « mute » (page cachée) : ni lecture ni envoi, jusqu'à « live », qui repart
 * de zéro.
 *
 * Comme `loudness.worklet.ts` : pas de fichier servi à part, le module est le
 * TEXTE de {@link levelsWorkletMain}, chargé par une adresse `blob:`. La
 * fonction ne doit référencer aucun symbole de module : seul son texte voyage.
 */
import type { IWorkletProcessor } from "./scope";

/** Le nom du processeur des vumètres auprès de l'`AudioWorklet`. */
export const LEVELS_PROCESSOR = "nodefony-levels";

/** Ce que le nœud passe au processeur (`processorOptions`). */
export interface ILevelsProcessorOptions {
  /** Blocs de 128 échantillons entre deux envois (6 ≈ 17 ms à 44,1 kHz). */
  readonly every: number;
}

/** Ce que le processeur lit de l'`AudioWorkletGlobalScope` (Web Audio API §1.32.2). */
export interface ILevelsScope {
  /** La classe de base du processeur. */
  readonly AudioWorkletProcessor: new () => IWorkletProcessor;
  /** Déclare le processeur sous ce nom. */
  registerProcessor(
    name: string,
    processor: new (options: {
      processorOptions?: unknown;
    }) => IWorkletProcessor,
  ): void;
}

/**
 * Le programme du fil audio pour les crêtes : son texte y voyage, elle
 * n'appelle rien d'extérieur. À employer par la banque de crêtes, jamais dans
 * la page.
 */
export function levelsWorkletMain(scope: ILevelsScope, name: string): void {
  /** Ce que le type veut pour un canal absent ; la garde de longueur l'écarte avant. */
  const NONE = new Float32Array(0);
  class LevelsProcessor extends scope.AudioWorkletProcessor {
    /** Crêtes tenues depuis le dernier envoi, deux par entrée. */
    peaks: Float32Array;
    every: number;
    count: number;
    alive: boolean;
    /** Personne ne lit (page cachée) : ne rien mesurer. */
    muted: boolean;
    /** Le dernier envoi portait au moins une crête non nulle. */
    loud: boolean;
    constructor(options: { processorOptions?: unknown }) {
      super();
      const o = options.processorOptions;
      const every =
        typeof o === "object" &&
        o !== null &&
        "every" in o &&
        typeof o.every === "number"
          ? o.every
          : 6;
      this.every = Math.max(1, Math.round(every));
      this.peaks = new Float32Array(0);
      this.count = 0;
      this.alive = true;
      this.muted = false;
      this.loud = true;
      // `onmessage` démarre le port de lui-même ; `addEventListener` exigerait `start()`.
      // oxlint-disable-next-line unicorn/prefer-add-event-listener -- `onmessage` démarre le port ; `addEventListener` demanderait `start()`
      this.port.onmessage = (e: MessageEvent<unknown>) => {
        // « stop » : `process` rend `false`, le nœud peut être libéré.
        if (e.data === "stop") this.alive = false;
        else if (e.data === "mute") this.muted = true;
        else if (e.data === "live") {
          this.muted = false;
          this.peaks.fill(0);
          this.count = 0;
        }
      };
    }
    process(inputs: Float32Array[][]): boolean {
      if (this.muted) return this.alive;
      const width = inputs.length * 2;
      // Une seule allocation, au premier bloc : le nombre d'entrées est fixe.
      if (this.peaks.length !== width) this.peaks = new Float32Array(width);
      const peaks = this.peaks;
      for (let s = 0; s < inputs.length; s++) {
        const channels = inputs[s] ?? [];
        // Entrée libre : aucun canal, rien à lire (coût nul).
        if (channels.length === 0) continue;
        for (let c = 0; c < 2; c++) {
          // Entrées en mode « max » : un mono n'arrive qu'à gauche (la droite
          // reste à zéro, comme dans le répartiteur des analyseurs) et ne coûte
          // plus la lecture de 128 zéros.
          if (c >= channels.length) continue;
          const data = channels[c] ?? NONE;
          // Quatre accumulateurs (ADR console-performance-pi D4) : quatre
          // chaînes indépendantes au lieu d'une. `Math.abs` est compilé sans
          // branchement, là où `x < 0 ? -x : x` dépend du signe du signal.
          // `a > m` (et non `Math.max`) : un `NaN` est ignoré, comme avant.
          let m0 = peaks[2 * s + c] ?? 0;
          let m1 = 0;
          let m2 = 0;
          let m3 = 0;
          const n = data.length;
          const n4 = n - (n % 4);
          let i = 0;
          for (; i < n4; i += 4) {
            const a0 = Math.abs(data[i] ?? 0);
            const a1 = Math.abs(data[i + 1] ?? 0);
            const a2 = Math.abs(data[i + 2] ?? 0);
            const a3 = Math.abs(data[i + 3] ?? 0);
            if (a0 > m0) m0 = a0;
            if (a1 > m1) m1 = a1;
            if (a2 > m2) m2 = a2;
            if (a3 > m3) m3 = a3;
          }
          for (; i < n; i++) {
            const a = Math.abs(data[i] ?? 0);
            if (a > m0) m0 = a;
          }
          if (m1 > m0) m0 = m1;
          if (m3 > m2) m2 = m3;
          peaks[2 * s + c] = m2 > m0 ? m2 : m0;
        }
      }
      this.count++;
      if (this.count >= this.every) {
        this.count = 0;
        let loud = false;
        for (let i = 0; i < peaks.length; i++)
          if ((peaks[i] ?? 0) > 0) loud = true;
        if (!loud && !this.loud) return this.alive;
        this.loud = loud;
        // Copié par le clonage structuré : le tableau reste à nous.
        // Un `MessagePort` n'a pas d'origine cible (ce n'est pas `window.postMessage`).
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- un `MessagePort` n'a pas d'origine cible
        this.port.postMessage(peaks);
        peaks.fill(0);
      }
      return this.alive;
    }
  }
  scope.registerProcessor(name, LevelsProcessor);
}

/** Le texte du module à charger par `audioWorklet.addModule()`. */
export function levelsWorkletSource(): string {
  return `(${levelsWorkletMain.toString()})(globalThis, ${JSON.stringify(LEVELS_PROCESSOR)});`;
}
