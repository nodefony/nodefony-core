/**
 * Deux inserts prêts : le COMPRESSEUR et le LIMITEUR à crête vraie. Un morceau
 * à part, chargé par `loadDynamics()` : une console sans eux n'en paie rien.
 *
 * Le calcul, et pourquoi ce n'est pas un `DynamicsCompressorNode`, sont dans
 * `engine/worklets/dynamics.worklet.ts`.
 */
import { rampTo } from "../engine/Ramp";
import {
  COMPRESSOR_PROCESSOR,
  DYNAMICS,
  LIMITER_PROCESSOR,
  dynamicsWorkletSource,
} from "../engine/worklets/dynamics.worklet";
import type { IDynamicsProcessorOptions } from "../engine/worklets/dynamics.worklet";
import { loadWorklet } from "../engine/worklets/loadWorklet";
import type { IInsert, IInsertDriver, IInsertPlace } from "./inserts";

/** Les réglages du compresseur ({@link compressor}). */
export interface ICompressorSettings {
  /** Au-dessus de ce niveau de crête (dBFS), le son est réduit. */
  readonly thresholdDb: number;
  /** Dépasser le seuil de `ratio` dB n'en laisse sortir qu'un. */
  readonly ratio: number;
  /** Le coude (dB) : la réduction s'installe peu à peu, du seuil à seuil + coude. */
  readonly kneeDb: number;
  /** Constantes de temps : 63 % du chemin, en ms. */
  readonly attackMs: number;
  /** Le retour, 63 % du chemin, en ms. */
  readonly releaseMs: number;
  /** Le gain de sortie, réglé à la main : jamais automatique. */
  readonly gainDb: number;
}
/** Les réglages du limiteur à crête vraie ({@link limiter}). */
export interface ILimiterSettings {
  /** Le plafond de crête vraie, en dBTP (UIT-R BS.1770-4, annexe 2). */
  readonly ceilingDbtp: number;
  /** Constante de temps du retour (63 % du chemin), en ms. */
  readonly releaseMs: number;
}
/** Les bornes de chaque réglage : ce qu'un écran donne à ses curseurs. */
export type InsertRanges<Settings extends object> = {
  readonly [K in keyof Settings]: {
    /** Dans l'unité du réglage, que dit son nom (`Db`, `Ms`, `Dbtp`) ; `ratio` : sans unité. */
    readonly min: number;
    /** Voir `min`. */
    readonly max: number;
  };
};

/** Bornes et valeurs de départ : des choix de la lib, aucune norme n'en fixe. */
export const COMPRESSOR_RANGES: InsertRanges<ICompressorSettings> = {
  thresholdDb: { min: -60, max: 0 },
  ratio: { min: 1, max: 20 },
  kneeDb: { min: 0, max: 40 },
  attackMs: { min: 0.1, max: 200 },
  releaseMs: { min: 10, max: 2000 },
  gainDb: { min: -24, max: 24 },
};
export const LIMITER_RANGES: InsertRanges<ILimiterSettings> = {
  ceilingDbtp: { min: -24, max: 0 },
  releaseMs: { min: 10, max: 2000 },
};

/** `v` dans ses bornes ; ce qui n'est pas un nombre rend la valeur de départ. */
const bound = (
  v: number,
  { min, max }: { readonly min: number; readonly max: number },
  rest: number,
): number => (Number.isNaN(v) ? rest : Math.min(max, Math.max(min, v)));

const prepare = (context: BaseAudioContext): Promise<void> => {
  return loadWorklet(
    context,
    COMPRESSOR_PROCESSOR,
    dynamicsWorkletSource,
    () => new URL("../engine/worklets/dynamics.processor.ts", import.meta.url),
  );
};

/** Un nœud de ce module, à la place donnée ; `params` traduit les réglages. */
function openNode<Settings extends object>(
  { context, channels }: IInsertPlace,
  name: string,
  processorOptions: IDynamicsProcessorOptions,
  settings: Readonly<Settings>,
  params: (s: Readonly<Settings>) => Record<string, number>,
  latencyS: number,
): IInsert<Settings> {
  const node = new AudioWorkletNode(context, name, {
    numberOfInputs: 1,
    numberOfOutputs: 1,
    channelCount: channels,
    channelCountMode: "explicit",
    channelInterpretation: channels > 2 ? "discrete" : "speakers",
    outputChannelCount: [channels],
    parameterData: params(settings),
    processorOptions,
  });
  let reduction = 0;
  let asked = false;
  const onMessage = (e: MessageEvent<unknown>): void => {
    asked = false;
    if (typeof e.data === "number") reduction = e.data;
  };
  const tell = (what: "read" | "stop"): void => {
    // oxlint-disable-next-line unicorn/require-post-message-target-origin -- un `MessagePort` n'a pas d'origine cible
    node.port.postMessage(what);
  };
  node.port.addEventListener("message", onMessage);
  node.port.start();
  return {
    input: node,
    output: node,
    latencyS,
    tune: (next) => {
      for (const [key, value] of Object.entries(params(next))) {
        const param = node.parameters.get(key);
        if (param !== undefined) rampTo(context, param, value);
      }
    },
    // Une question à la fois : personne ne lit, rien n'est posté.
    reductionDb: () => {
      if (!asked) {
        asked = true;
        tell("read");
      }
      return reduction;
    },
    onFail: (run) => {
      const fell = (e: Event): void => {
        run(e);
      };
      node.addEventListener("processorerror", fell);
      return () => {
        node.removeEventListener("processorerror", fell);
      };
    },
    close: () => {
      node.port.removeEventListener("message", onMessage);
      tell("stop");
      node.port.close();
      node.disconnect();
    },
  };
}

/**
 * Le compresseur : crête liée sur tous les canaux, aucun retard. Sur un champ
 * ambisonique, le canal 0 seul commande (W, la pression : le niveau sans
 * direction), et le même gain va à tous.
 */
export const COMPRESSOR: IInsertDriver<ICompressorSettings> = {
  label: "Compresseur",
  defaults: {
    thresholdDb: -20,
    ratio: 3,
    kneeDb: 6,
    attackMs: 10,
    releaseMs: 150,
    gainDb: 0,
  },
  prepare,
  clamp: (s) => {
    const to = (k: keyof ICompressorSettings): number =>
      bound(s[k], COMPRESSOR_RANGES[k], COMPRESSOR.defaults[k]);
    return {
      thresholdDb: to("thresholdDb"),
      ratio: to("ratio"),
      kneeDb: to("kneeDb"),
      attackMs: to("attackMs"),
      releaseMs: to("releaseMs"),
      gainDb: to("gainDb"),
    };
  },
  open: (place, settings) =>
    openNode(
      place,
      COMPRESSOR_PROCESSOR,
      {
        channels: place.channels,
        listen: place.bed === "ambisonic" ? 1 : place.channels,
      },
      settings,
      (s) => ({
        threshold: s.thresholdDb,
        ratio: s.ratio,
        knee: s.kneeDb,
        attack: s.attackMs / 1000,
        release: s.releaseMs / 1000,
        gain: s.gainDb,
      }),
      0,
    ),
};

/**
 * Le limiteur : aucune crête vraie au-dessus du plafond, mesurée comme le dit
 * l'UIT-R BS.1770-4, annexe 2. Plafond de départ : −1 dBTP (EBU R 128-2023,
 * recommandation m, production). Son retard est fixe et annoncé.
 *
 * Il tient SA sortie. Après lui, un fader, une balance ou des tranches qui
 * s'additionnent peuvent repasser le plafond : pour borner ce qui sort, le
 * poser sur le master. Au casque, le master porte un champ ambisonique que le
 * décodeur binaural transforme ensuite : le plafond y borne le champ, pas ce
 * qu'entendent les oreilles.
 */
export const LIMITER: IInsertDriver<ILimiterSettings> = {
  label: "Limiteur",
  defaults: { ceilingDbtp: -1, releaseMs: 100 },
  prepare,
  clamp: (s) => ({
    ceilingDbtp: bound(
      s.ceilingDbtp,
      LIMITER_RANGES.ceilingDbtp,
      LIMITER.defaults.ceilingDbtp,
    ),
    releaseMs: bound(
      s.releaseMs,
      LIMITER_RANGES.releaseMs,
      LIMITER.defaults.releaseMs,
    ),
  }),
  open: (place, settings) =>
    openNode(
      place,
      LIMITER_PROCESSOR,
      { channels: place.channels },
      settings,
      (s) => ({ ceiling: s.ceilingDbtp, release: s.releaseMs / 1000 }),
      DYNAMICS.limiterDelay(place.context.sampleRate) /
        place.context.sampleRate,
    ),
};

/** La réduction (dB, ≥ 0) que dit la courbe du compresseur à ce niveau de crête : pour la dessiner. */
export const compressorReduction = (
  levelDb: number,
  s: Pick<ICompressorSettings, "thresholdDb" | "ratio" | "kneeDb">,
): number => DYNAMICS.reduction(levelDb, s.thresholdDb, s.ratio, s.kneeDb);
