/**
 * Banque de crêtes : les vumètres d'une console mesurés par UN processeur du
 * fil audio (`levels.worklet.ts`) au lieu d'un répartiteur et de deux
 * `AnalyserNode` chacun. Chaque point de mesure occupe une entrée d'un nœud ;
 * au-delà de {@link BANK_INPUTS} points, un second nœud s'ouvre.
 *
 * Le processeur poste les crêtes linéaires de toutes ses entrées toutes les
 * ~17 ms ; la page n'a plus qu'à les lire (54 nombres) au lieu de parcourir
 * 54 fenêtres de 2048 échantillons à chaque image.
 */
import { gainToDb } from "../../../model/units";
import { loadWorklet } from "../worklets/loadWorklet";
import {
  LEVELS_PROCESSOR,
  levelsWorkletSource,
} from "../worklets/levels.worklet";
import type { ILevelsProcessorOptions } from "../worklets/levels.worklet";
import type { ITap } from "./Tap";

/** Entrées par nœud de la banque. */
export const BANK_INPUTS = 32;

/** Un point de mesure : ce que `LevelFeed` lit à chaque image. */
export interface IPeakReader extends ITap {
  /** Crêtes G puis D, en dBFS, depuis la lecture précédente, dans `out` (longueur 2). */
  readPeak(out: Float32Array): void;
}

/**
 * Les points de mesure d'une console, tenus par un seul processeur du fil
 * audio.
 */
export interface IPeakBank {
  /** Pose un point de mesure sur `node`. */
  attach(node: AudioNode): IPeakReader;
  /** Points en place. */
  readonly size: number;
}

/** La banque vue de la boucle qui la possède ; hors de l'API publique. */
export interface IMutablePeakBank extends IPeakBank {
  /**
   * `true` : le processeur ne lit ni ne poste plus rien ; `false` : il repart
   * de zéro. Le graphe ne bouge pas : débrancher puis rebrancher les points
   * ferait sauter des blocs aux AUTRES processeurs (le compte de
   * `currentFrame` y a des trous ; la sortie, elle, n'en montre pas).
   */
  mute(on: boolean): void;
}

interface IBlock {
  node: AudioWorkletNode;
  /**
   * Crêtes reçues, deux par entrée. Plusieurs envois entre deux images se
   * cumulent (maximum) ; le premier envoi après une lecture remplace.
   */
  latest: Float32Array;
  consumed: boolean;
  /** Entrées libres (pile). */
  free: number[];
}

/**
 * Charge le processeur, puis rend la banque.
 *
 * @param every - blocs de 128 échantillons entre deux envois du processeur.
 * @throws si `AudioWorklet` manque (page non sécurisée : HTTP hors
 *   `localhost`) ou si le module est refusé : l'appelant garde les analyseurs.
 */
export function createPeakBank(
  ctx: BaseAudioContext,
  every = 6,
): Promise<IPeakBank> {
  return openPeakBank(ctx, every);
}

/**
 * Une banque que plus personne ne tient : ses nœuds SANS point sont rendus. Le
 * premier s'ouvre avant tout `attach` ; jamais employé, rien d'autre ne
 * l'arrêterait avant la fin du contexte.
 */
const forgotten = /* @__PURE__ */ new FinalizationRegistry<() => void>(
  (closeIdle) => {
    closeIdle();
  },
);

/** {@link createPeakBank}, pour la boucle qui la fait taire page cachée. */
export async function openPeakBank(
  ctx: BaseAudioContext,
  every: number,
): Promise<IMutablePeakBank> {
  if (typeof AudioWorkletNode === "undefined" || !("audioWorklet" in ctx))
    throw new Error("AudioWorklet indisponible (contexte non sécurisé ?)");
  await loadWorklet(
    ctx,
    LEVELS_PROCESSOR,
    levelsWorkletSource,
    () => new URL("../worklets/levels.processor.ts", import.meta.url),
  );
  const blocks: IBlock[] = [];
  let size = 0;
  let muted = false;
  /** Hors ligne, un contexte suspendu l'est à un instant choisi : ses crêtes se lisent. */
  const live = !("startRendering" in ctx);
  /** Plus un bloc n'est rendu : le processeur ne dira pas que le son s'est tu. */
  const halted = (): boolean => {
    // `interrupted` (Safari) manque au type du DOM.
    const state: string = ctx.state;
    return live && (state === "suspended" || state === "interrupted");
  };

  const tell = (block: IBlock) => {
    // Un `MessagePort` n'a pas d'origine cible (ce n'est pas `window.postMessage`).
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- un `MessagePort` n'a pas d'origine cible
    block.node.port.postMessage(muted ? "mute" : "live");
  };

  const open = (): IBlock => {
    const processorOptions: ILevelsProcessorOptions = { every };
    const node = new AudioWorkletNode(ctx, LEVELS_PROCESSOR, {
      numberOfInputs: BANK_INPUTS,
      numberOfOutputs: 0,
      // « max » : chaque entrée garde le nombre de canaux de sa source — un
      // mono n'en a qu'un, lu à gauche (le processeur ne lit que les deux
      // premiers) ; « discrete » : rien n'est remixé. ADR
      // console-performance-pi D4 : un mono ne fait plus lire 128 zéros.
      channelCount: 2,
      channelCountMode: "max",
      channelInterpretation: "discrete",
      processorOptions,
    });
    const free: number[] = [];
    for (let i = BANK_INPUTS - 1; i >= 0; i--) free.push(i);
    const block: IBlock = {
      node,
      latest: new Float32Array(BANK_INPUTS * 2),
      consumed: true,
      free,
    };
    node.port.addEventListener("message", (e: MessageEvent<unknown>) => {
      const d = e.data;
      if (!(d instanceof Float32Array)) return;
      const latest = block.latest;
      const n = Math.min(d.length, latest.length);
      if (block.consumed) {
        for (let i = 0; i < n; i++) latest[i] = d[i] ?? 0;
        block.consumed = false;
      } else
        for (let i = 0; i < n; i++) {
          const v = d[i] ?? 0;
          if (v > (latest[i] ?? 0)) latest[i] = v;
        }
    });
    node.port.start();
    blocks.push(block);
    if (muted) tell(block);
    return block;
  };

  const close = (block: IBlock) => {
    // « stop » : le processeur rend `false`, le nœud peut être libéré.
    // Un `MessagePort` n'a pas d'origine cible (ce n'est pas `window.postMessage`).
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- un `MessagePort` n'a pas d'origine cible
    block.node.port.postMessage("stop");
    block.node.port.close();
    const i = blocks.indexOf(block);
    if (i >= 0) blocks.splice(i, 1);
  };

  // Le premier nœud tout de suite : s'il est refusé, l'appelant le sait ici
  // et garde les analyseurs, au lieu d'un vumètre cassé au premier `attach`.
  open();

  // Jamais citée par une fonction d'ici : elles la retiendraient.
  const bank: IMutablePeakBank = {
    get size() {
      return size;
    },
    mute(on) {
      if (on === muted) return;
      muted = on;
      for (const block of blocks) {
        tell(block);
        // Les crêtes d'avant le silence ne s'affichent pas au retour.
        if (!on) block.latest.fill(0);
      }
    },
    attach(from) {
      const block = blocks.find((b) => b.free.length > 0) ?? open();
      const slot = block.free.pop() ?? 0;
      block.latest[2 * slot] = 0;
      block.latest[2 * slot + 1] = 0;
      from.connect(block.node, 0, slot);
      size++;
      let attached = true;
      return {
        readPeak(out) {
          // Sinon la dernière crête, et son écrêtage, s'afficheraient sans fin.
          if (halted()) {
            block.latest[2 * slot] = 0;
            block.latest[2 * slot + 1] = 0;
          }
          out[0] = gainToDb(block.latest[2 * slot] ?? 0);
          out[1] = gainToDb(block.latest[2 * slot + 1] ?? 0);
          block.consumed = true;
        },
        remove() {
          if (!attached) return;
          attached = false;
          // Le point mesuré a pu quitter le graphe avant son vumètre (source
          // retirée, tous ses câbles avec) : `disconnect(cible)` lèverait alors.
          try {
            from.disconnect(block.node, 0, slot);
          } catch {
            // Déjà débranché : rien à défaire.
          }
          block.free.push(slot);
          size--;
          if (block.free.length === BANK_INPUTS) close(block);
        },
      };
    },
  };
  forgotten.register(bank, () => {
    for (const block of blocks.filter((b) => b.free.length === BANK_INPUTS))
      close(block);
  });
  return bank;
}
