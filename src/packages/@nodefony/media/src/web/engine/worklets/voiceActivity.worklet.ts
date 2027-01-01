/**
 * Processeur de détection de parole du fil audio (nodefony-core#1097).
 *
 * Même patron que `loudness.worklet.ts` : pas de fichier servi, le module est
 * fabriqué à partir du texte de deux fonctions closes
 * ({@link voiceActivityKernel} et {@link voiceActivityWorkletMain}) et chargé
 * par une adresse `blob:`.
 *
 * Deux usages, un seul processeur :
 *  - point de mesure (`VoiceActivityTap`) : aucune sortie ; un message au
 *    fil principal à chaque CHANGEMENT d'état, jamais en continu (un
 *    `postMessage` coûte une pointe de ~300 µs au bloc qui l'envoie, mesuré
 *    sur Pi 3, ADR console-performance-pi M4) ;
 *  - commande de ducking : une sortie d'un canal, la PRÉSENCE de la voix
 *    (0 à 1) échantillon par échantillon, branchée sur le gain d'une tranche.
 *    Le ducking se joue alors tout entier dans le fil audio : aucun aller et
 *    retour par le fil principal, et un rendu hors ligne le reproduit.
 */
import { voiceActivityKernel } from "../../../model/voiceActivity";
import type {
  IVoiceActivityDetector,
  IVoiceActivityKernel,
  IVoiceActivityOptions,
} from "../../../model/voiceActivity";
import type { IWorkletProcessor } from "./scope";

/** Le nom du processeur de détection de parole auprès de l'`AudioWorklet`. */
export const VOICE_ACTIVITY_PROCESSOR = "nodefony-voice-activity";

/** Message envoyé au fil principal à chaque changement d'état. */
export interface IVoiceActivityMessage {
  /** La voix parle. */
  readonly s: boolean;
  /** Instant du changement (s, horloge du contexte). */
  readonly atS: number;
}

/** Ce que le processeur lit de l'`AudioWorkletGlobalScope` (Web Audio API §1.32.2). */
export interface IVoiceWorkletScope {
  /** En Hz. */
  readonly sampleRate: number;
  /** L'instant du bloc en cours, en s (horloge du contexte). */
  readonly currentTime: number;
  /** La classe de base du processeur. */
  readonly AudioWorkletProcessor: new () => IWorkletProcessor;
  /** Déclare le processeur sous ce nom. */
  registerProcessor(
    name: string,
    processor: new (options?: {
      processorOptions?: IVoiceActivityOptions;
    }) => IWorkletProcessor,
  ): void;
}

/**
 * Le programme du fil audio pour la détection de parole : son texte y voyage,
 * elle n'appelle rien d'extérieur. À employer par `createVoiceActivityTap`,
 * jamais dans la page.
 */
export function voiceActivityWorkletMain(
  scope: IVoiceWorkletScope,
  kernel: IVoiceActivityKernel,
  name: string,
): void {
  class VoiceActivityProcessor extends scope.AudioWorkletProcessor {
    detector: IVoiceActivityDetector;
    sent: number;
    alive: boolean;
    constructor(options?: { processorOptions?: IVoiceActivityOptions }) {
      super();
      this.detector = kernel.createDetector(
        scope.sampleRate,
        options?.processorOptions ?? {},
      );
      this.sent = 0;
      this.alive = true;
      // Réglage à chaud de l'enveloppe : `{ configure: { attackMs, … } }`.
      // `onmessage` démarre le port de lui-même ; `addEventListener` exigerait `start()`.
      // oxlint-disable-next-line unicorn/prefer-add-event-listener -- `onmessage` démarre le port ; `addEventListener` demanderait `start()`
      this.port.onmessage = (e: MessageEvent<unknown>) => {
        const d = e.data;
        // « stop » : `process` rend `false`, le nœud peut être libéré. Sans
        // lui, un nœud débranché calculerait jusqu'à la fin du contexte.
        if (d === "stop") this.alive = false;
        else if (typeof d === "object" && d !== null && "configure" in d) {
          const o: unknown = d.configure;
          if (typeof o === "object" && o !== null) this.detector.configure(o);
        }
      };
    }
    process(inputs: Float32Array[][], outputs: Float32Array[][]): boolean {
      // Entrée débranchée : aucun canal. Le temps passe quand même (silence).
      const channels = inputs[0] ?? [];
      const out = outputs[0] ?? [];
      const first = out.length > 0 ? out[0] : undefined;
      const frames =
        first !== undefined ? first.length : (channels[0]?.length ?? 128);
      this.detector.process(channels, frames, first);
      // Une sortie à plusieurs canaux reçoit la même présence partout.
      for (let c = 1; c < out.length; c++) if (first) out[c]?.set(first);
      const n = this.detector.transitions;
      if (n !== this.sent) {
        this.sent = n;
        const message: IVoiceActivityMessage = {
          s: this.detector.speaking,
          atS: scope.currentTime,
        };
        // Un `MessagePort` n'a pas d'origine cible (ce n'est pas `window.postMessage`).
        // oxlint-disable-next-line unicorn/require-post-message-target-origin -- un `MessagePort` n'a pas d'origine cible
        this.port.postMessage(message);
      }
      return this.alive;
    }
  }
  scope.registerProcessor(name, VoiceActivityProcessor);
}

/** Le texte du module à charger par `audioWorklet.addModule()`. */
export function voiceActivityWorkletSource(): string {
  return `(${voiceActivityWorkletMain.toString()})(globalThis, (${voiceActivityKernel.toString()})(), ${JSON.stringify(VOICE_ACTIVITY_PROCESSOR)});`;
}
