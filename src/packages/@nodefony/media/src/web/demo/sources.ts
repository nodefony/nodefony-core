/**
 * Sources de démonstration, côté Web Audio : la mire (un oscillateur) et les
 * boucles de `loops.ts` lues par un `AudioBufferSourceNode`. Chacune rend le
 * NŒUD à confier à `attachSource(id, { node, kind })`, et de quoi l'arrêter.
 */
import { dbToGain } from "../../model/units";
import type { ILoop } from "./loops";

export interface IDemoSource {
  /** Ce qui sort : à brancher comme source `node`. */
  readonly node: AudioNode;
  /** Arrête le générateur (définitif : un générateur Web Audio ne redémarre pas). */
  stop(): void;
}

/** Fréquence et niveau de la mire : 1 kHz à −20 dBFS de crête. */
export const REFERENCE_HZ = 1000;
export const REFERENCE_DBFS = -20;

/**
 * Mire : un sinus pur, mono, de crête `dbfs`. Un `OscillatorNode` sort à
 * pleine échelle (crête 1) ; le `GainNode` qui suit le ramène au niveau voulu.
 */
export function toneSource(
  ctx: BaseAudioContext,
  hz = REFERENCE_HZ,
  dbfs = REFERENCE_DBFS,
): IDemoSource {
  const osc = ctx.createOscillator();
  osc.type = "sine";
  osc.frequency.value = hz;
  const level = ctx.createGain();
  level.gain.value = dbToGain(dbfs);
  osc.connect(level);
  osc.start();
  return {
    node: level,
    stop() {
      osc.stop();
      osc.disconnect();
    },
  };
}

/**
 * Une boucle, lue sans fin.
 *
 * @param when - instant de départ (horloge du contexte) : le même pour deux
 *   boucles qui doivent rester calées (rythme et basse)
 */
export function loopSource(
  ctx: BaseAudioContext,
  loop: ILoop,
  when = 0,
): IDemoSource {
  const buffer = ctx.createBuffer(2, loop.left.length, loop.sampleRate);
  buffer.getChannelData(0).set(loop.left);
  buffer.getChannelData(1).set(loop.right);
  const player = ctx.createBufferSource();
  player.buffer = buffer;
  player.loop = true;
  player.start(when);
  return {
    node: player,
    stop() {
      player.stop();
      player.disconnect();
    },
  };
}
