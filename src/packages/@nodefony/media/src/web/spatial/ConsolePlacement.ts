/**
 * Le placement de la CONSOLE (ADR `0034-media-contrat.md`, D14 ; nodefony-core#1098) :
 * ce que `createConsole(graph, { spatial: consolePlacement })` reçoit pour
 * placer ses tranches. Injecté, pour qu'une console qui ne place rien n'en
 * paie pas le poids : sans lui, la console reste la console stéréo.
 *
 * La console tient l'orchestration (quelle tranche, quel bus, quand) ; ce kit
 * fabrique les étages et dit lesquels il faut. Aucune hypothèse sur
 * l'application ni sur le matériel : tout se déduit de la disposition
 * déclarée (1 à 32 canaux).
 *
 * Étages, tous APRÈS le mute de la tranche (le placement est son dernier
 * étage ; PFL, AFL, envois et mix-minus restent stéréo) :
 *  - `pan` : la place en balance — en mode stéréo, et pour une musique au
 *    casque : `sin(azimut)` et la distance. La balance de la tranche reste
 *    au centre (D14, 3b) : PFL, AFL et envois ne voient pas la place ;
 *  - `hrtf` : une voix au casque ({@link createSpatializer}) ;
 *  - `place` : VBAP sur les enceintes ({@link createSpatializer}) ;
 *  - `front`, `matrix`, `all` : la diffusion d'une stéréo `music`
 *    ({@link createDiffusion}) ;
 *  - `route` : une stéréo non placée vers la paire stéréo de la disposition
 *    ({@link stereoPair}), quand ce n'est pas déjà `[0, 1]`.
 */
import {
  REFERENCE_DISTANCE_M,
  carriesDiffusion,
  matrixSettings,
  distanceGain,
  modeChannels,
  assertChannels,
  nextPosition,
  stereoPair,
  stereoPan,
  FRONT,
} from "../../model/spatial";
import type {
  IMatrixOptions,
  IPlacementSpec,
  ISourcePosition,
  ListeningMode,
  StageShape,
} from "../../model/spatial";
import type { SourceKind } from "../../model/types";
import { RAMP_TAU_S } from "../../model/units";
import { createDiffusion, createSpatializer } from "./Spatializer";

/** Un étage de nœuds : une entrée, une sortie. */
export interface IAudioStage {
  readonly input: AudioNode;
  readonly output: AudioNode;
  disconnect(): void;
}

/** L'étage de placement d'une tranche. */
export interface IPlacementStage extends IAudioStage {
  /** Déplace la source (glissement, D5). Sans effet pour une diffusion ou un routage. */
  place(position: ISourcePosition): void;
}

/** Ce que la console sait d'une tranche (un type du modèle, que la console nomme aussi). */
export type { IPlacementSpec } from "../../model/spatial";

/** Un nœud de passage à `count` canaux fixes. */
function passage(
  ctx: BaseAudioContext,
  count: number,
  interpretation: ChannelInterpretation = "speakers",
): GainNode {
  const g = ctx.createGain();
  g.channelCount = count;
  g.channelCountMode = "explicit";
  g.channelInterpretation = interpretation;
  return g;
}

/** Les nœuds d'un étage, débranchés d'un coup. */
const stage = (
  input: AudioNode,
  output: AudioNode,
  nodes: readonly { disconnect(): void }[],
  place: (p: ISourcePosition) => void = () => undefined,
): IPlacementStage => ({
  input,
  output,
  place,
  disconnect() {
    for (const n of nodes) n.disconnect();
  },
});

/**
 * Il faut router une stéréo non placée : sa paire n'est pas `[0, 1]`. Toute
 * tranche arrive en stéréo (un programme protégé mono est copié G = D par
 * la console), qu'une destination « discrete » pose sur 0 et 1.
 */
function needsRoute(mode: ListeningMode): boolean {
  if (mode.mode !== "speakers" || modeChannels(mode) === 1) return false;
  const [l, r] = stereoPair(mode.layout);
  return l !== 0 || r !== 1;
}

/**
 * Une stéréo vers la paire stéréo d'une disposition : gauche sur l'enceinte
 * la plus proche de −30°, droite sur celle de +30° (bit pour bit) ; une
 * paire réduite à une enceinte y reçoit ½(G + D), le repli mono de Web Audio.
 * `null` en stéréo, au casque, ou quand la paire est `[0, 1]`.
 */
export function createStereoRoute(
  ctx: BaseAudioContext,
  mode: ListeningMode,
): IAudioStage | null {
  if (mode.mode !== "speakers" || !needsRoute(mode)) return null;
  const [l, r] = stereoPair(mode.layout);
  const input = passage(ctx, 2);
  const split = ctx.createChannelSplitter(2);
  const merger = ctx.createChannelMerger(modeChannels(mode));
  const nodes: AudioNode[] = [input, split, merger];
  input.connect(split);
  if (l === r) {
    const half = passage(ctx, 1);
    half.gain.value = 0.5;
    split.connect(half, 0);
    split.connect(half, 1);
    half.connect(merger, 0, l);
    nodes.push(half);
  } else {
    split.connect(merger, 0, l);
    split.connect(merger, 1, r);
  }
  return stage(input, merger, nodes);
}

/** Ce que rend un vumètre (structure de `IPeakReader`, sans en tirer le module). */
interface IPeakSlot {
  readPeak(out: Float32Array): void;
  remove(): void;
}

/** Un vumètre par canal d'un bus. */
export interface IChannelMeters {
  readonly count: number;
  /** Crête de chaque canal depuis la lecture précédente, en dBFS, dans `out` (longueur `count`). */
  readPeaks(out: Float32Array): void;
  remove(): void;
}

/**
 * Un vumètre par canal du mode (une banque de crêtes, `createPeakBank`) :
 * `count` = les canaux de la disposition ; le LFE y est, et reste vide, la
 * console n'y écrivant jamais. À reposer après un changement de mode.
 */
export function meterChannels(
  bank: { attach(node: AudioNode): IPeakSlot },
  ctx: BaseAudioContext,
  from: AudioNode,
  mode: ListeningMode,
): IChannelMeters {
  const count = modeChannels(mode);
  const split = ctx.createChannelSplitter(count);
  from.connect(split);
  const taps: AudioNode[] = [];
  const slots: IPeakSlot[] = [];
  for (let c = 0; c < count; c++) {
    const g = passage(ctx, 1);
    split.connect(g, c);
    taps.push(g);
    slots.push(bank.attach(g));
  }
  const pair = new Float32Array(2);
  // La crête, en tête de `pair`. Un indice typé `number` : le paquet compile
  // avec `noUncheckedIndexedAccess` (d'où le `??`), l'application sans.
  const PEAK: number = 0;
  return {
    count,
    readPeaks(out) {
      // 60 Hz × N canaux : ni `.at()` ni chaînage optionnel.
      let c = 0;
      for (const slot of slots) {
        slot.readPeak(pair);
        out[c++] = pair[PEAK] ?? -Infinity;
      }
    },
    remove() {
      for (const s of slots) s.remove();
      for (const t of taps) t.disconnect();
      try {
        from.disconnect(split);
      } catch {
        // Déjà débranché (le bus a quitté le graphe).
      }
    },
  };
}

/**
 * Mène un paramètre vers `v` (τ de D5), depuis sa valeur de l'instant : la
 * rampe du moteur (`rampTo`), que cette zone n'importe pas — elle ne tire que
 * le modèle, pour qu'une console sans placement n'en paie pas le poids.
 */
function ramp(ctx: BaseAudioContext, p: AudioParam, v: number): void {
  const t = ctx.currentTime;
  if (typeof p.cancelAndHoldAtTime === "function") p.cancelAndHoldAtTime(t);
  else {
    p.cancelScheduledValues(t);
    p.setValueAtTime(p.value, t);
  }
  p.setTargetAtTime(v, t, RAMP_TAU_S);
}

/**
 * Le kit que la console reçoit (`IConsoleOptions.spatial`). Ses fonctions
 * sont pures ou fabriquent des nœuds ; aucune ne garde d'état.
 */
export const consolePlacement = {
  /** Canaux du mode, disposition vérifiée ; `SpatialError` `channels` si la sortie n'en a pas assez. */
  channels(mode: ListeningMode, maxChannelCount: number): number {
    assertChannels(mode, maxChannelCount);
    return modeChannels(mode);
  },
  /** La balance d'un azimut : `sin(azimut)`, l'arrière replié sur l'avant. */
  pan: stereoPan,
  /**
   * Le gain d'une distance en mode stéréo (1 à la distance de référence).
   * Avec `pan`, le rendu stéréo d'une place : la console en tire son rendu
   * stéréo parallèle (enregistrement, sorties en flux, D14).
   */
  gain(distance: number): number {
    return distanceGain(distance, REFERENCE_DISTANCE_M);
  },
  /** La position suivante, bornée ; `null` part de devant. */
  next(
    position: ISourcePosition | null,
    patch: Partial<ISourcePosition>,
  ): ISourcePosition {
    return nextPosition(position ?? FRONT, patch);
  },
  /**
   * Le nom de l'étage qu'il faut à une tranche ; `""` : aucun nœud. Deux
   * noms égaux : même étage, il suffit de le déplacer.
   */
  shape(
    kind: SourceKind,
    mode: ListeningMode,
    spec: IPlacementSpec,
  ): StageShape {
    const { position, diffusion } = spec;
    if (mode.mode === "stereo")
      return position === null || kind === "broadcast" ? "" : "pan";
    if (mode.mode === "hrtf")
      return position === null ? "" : kind === "voice" ? "hrtf" : "pan";
    // Une diffusion que la disposition ne porte pas (pas de paire avant)
    // retombe sur la place, ou sur le routage d'une stéréo.
    if (diffusion !== null && kind === "music" && carriesDiffusion(mode.layout))
      return `${diffusion}${JSON.stringify(spec.matrix ?? {})}`;
    if (position !== null && kind !== "broadcast") return "place";
    return needsRoute(mode) ? "route" : "";
  },
  /**
   * Vérifie une diffusion demandée, quel que soit le mode en service
   * (`SpatialError` `option`) : elle ne lèvera plus au changement de mode.
   */
  check(matrix: IMatrixOptions | undefined, sampleRate: number): void {
    matrixSettings(matrix ?? {}, sampleRate);
  },
  /** Fabrique l'étage que {@link consolePlacement.shape} a nommé. */
  stage(
    ctx: BaseAudioContext,
    kind: SourceKind,
    mode: ListeningMode,
    spec: IPlacementSpec,
  ): IPlacementStage | null {
    const shape = consolePlacement.shape(kind, mode, spec);
    const position = spec.position ?? FRONT;
    if (shape === "") return null;
    if (shape === "pan") {
      // La place en balance (stéréo ; musique au casque), après le mute.
      const pan = ctx.createStereoPanner();
      const g = passage(ctx, 2);
      pan.connect(g);
      // Chemin chaud (un glissé de souris) : rien d'alloué, et un paramètre
      // inchangé (l'azimut seul a bougé, ou la distance seule) n'est pas
      // reprogrammé.
      let balance = stereoPan(position.azimuth);
      let gain = distanceGain(position.distance, REFERENCE_DISTANCE_M);
      pan.pan.value = balance;
      g.gain.value = gain;
      return stage(pan, g, [pan, g], (p) => {
        const b = stereoPan(p.azimuth);
        const d = distanceGain(p.distance, REFERENCE_DISTANCE_M);
        if (b !== balance) ramp(ctx, pan.pan, (balance = b));
        if (d !== gain) ramp(ctx, g.gain, (gain = d));
      });
    }
    if (shape === "route") {
      const r = createStereoRoute(ctx, mode);
      return r === null ? null : stage(r.input, r.output, [r]);
    }
    if (shape === "hrtf" || shape === "place") {
      const s = createSpatializer(ctx, kind, mode, {
        channels: spec.channels,
        position,
      });
      if (shape === "place")
        return stage(s.input, s.output, [s], (p) => s.place(p));
      // Le HRTF a une latence (un filtre de tête) : branché d'un coup, sa
      // sortie démarrerait net APRÈS le début du fondu croisé (mesuré sous
      // Node : dérivée seconde × 2,6). L'entrée monte donc en rampe.
      const fade = passage(ctx, spec.channels);
      fade.gain.value = 0;
      ramp(ctx, fade.gain, 1);
      fade.connect(s.input);
      return stage(fade, s.output, [fade, s], (p) => s.place(p));
    }
    if (mode.mode !== "speakers" || spec.diffusion === null) return null;
    const d = createDiffusion(
      ctx,
      kind,
      mode.layout,
      spec.diffusion,
      spec.matrix,
    );
    return stage(d.input, d.output, [d]);
  },
  route: createStereoRoute,
};
