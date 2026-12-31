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
 *  - `binaural` : une voix au casque ({@link createSpatializer}), encodée sur le
 *    bus casque (18 canaux, D22) que le décodeur du master rend aux oreilles
 *    ({@link consolePlacement.decoder}) ;
 *  - `place` : VBAP sur les enceintes ({@link createSpatializer}) ;
 *  - `front`, `matrix`, `all` : la diffusion d'une stéréo `music`
 *    ({@link createDiffusion}) ;
 *  - `route` : une stéréo non placée vers la paire stéréo de la disposition
 *    ({@link stereoPair}), quand ce n'est pas déjà `[0, 1]` ;
 *  - une source MULTICANALE (D21) : `discrete`, sa matrice fixe
 *    ({@link createDiscrete}) ; `rotate` (enceintes) et `virtual` (casque),
 *    sa scène qui tourne ({@link createScene}).
 */
import {
  REFERENCE_DISTANCE_M,
  SPEAKER_LAYOUTS,
  carriesDiffusion,
  centreChannel,
  resolveLayout,
  discreteRoute,
  matrixSettings,
  distanceGain,
  layoutChannels,
  modeChannels,
  busChannels,
  assertChannels,
  HEADPHONE_BUS_CHANNELS,
  HEADPHONE_DIRECT,
  SpatialError,
  nextPosition,
  stereoPair,
  stereoPan,
  FRONT,
  LFE_BUTTERWORTH_Q_DB,
  LFE_CUTOFF_HZ,
  lfeChannel,
} from "../../model/spatial";
import { DECORRELATION_DELAY } from "../../model/decorrelate";
import type {
  IBinauralFilters,
  IMatrixOptions,
  IPlacementSpec,
  ISourcePosition,
  ListeningMode,
  SpeakerLayoutName,
  StageShape,
} from "../../model/spatial";
import type { SourceKind } from "../../model/types";
import { RAMP_TAU_S, dbToGain } from "../../model/units";
import {
  binauralFiltersAt,
  createBinauralDecoder,
  createVirtualSpeakers,
} from "./Binaural";
import { createDiffusion, createSpatializer } from "./Spatializer";

/** Un étage de nœuds : une entrée, une sortie. */
export interface IAudioStage {
  /** Où entre le son. */
  readonly input: AudioNode;
  /** D'où il sort. */
  readonly output: AudioNode;
  /** Débranche ses nœuds. */
  disconnect(): void;
}

/** L'étage de placement d'une tranche. */
export interface IPlacementStage extends IAudioStage {
  /** Déplace la source (glissement, D5). Sans effet pour une diffusion ou un routage. */
  place(position: ISourcePosition): void;
  /** Règle l'envoi LFE en service (D24), en rampe ; absent : l'étage n'en a pas. */
  lfe?(db: number): void;
}

/** Ce que la console sait d'une tranche (un type du modèle, que la console nomme aussi). */
export type { IPlacementSpec } from "../../model/spatial";

/** Le mode stéréo, pour le repli d'une source multicanale. */
const STEREO_MODE: ListeningMode = Object.freeze({ mode: "stereo" });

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

/**
 * Une source MULTICANALE vers le mode, à place fixe (D21, point 5) : la
 * matrice de {@link discreteRoute} sans rotation. Seules les cases non
 * nulles ont un nœud, et une case à 1 est un câble nu : la même disposition
 * est l'identité, bit pour bit. Le LFE va au LFE du mode par un câble nu,
 * ou nulle part.
 */
export function createDiscrete(
  ctx: BaseAudioContext,
  source: SpeakerLayoutName,
  mode: ListeningMode,
): IPlacementStage {
  const r = discreteRoute(source, mode);
  const t = r.targets.length;
  const gains = r.gains(0, new Float64Array(r.mains.length * t));
  const input = passage(ctx, r.inputs, "discrete");
  const split = ctx.createChannelSplitter(r.inputs);
  const merger = ctx.createChannelMerger(r.outputs);
  input.connect(split);
  const nodes: AudioNode[] = [input, split, merger];
  let k = 0;
  for (const from of r.mains)
    for (const to of r.targets) {
      const v = gains[k++] ?? 0;
      if (v === 1) split.connect(merger, from, to);
      else if (v !== 0) {
        const g = passage(ctx, 1);
        g.gain.value = v;
        split.connect(g, from).connect(merger, 0, to);
        nodes.push(g);
      }
    }
  if (r.lfe >= 0 && r.lfeTo >= 0) split.connect(merger, r.lfe, r.lfeTo);
  return stage(input, merger, nodes);
}

/**
 * La SCÈNE d'une source multicanale, qui tourne (D21, points 5 et 10) :
 * chaque canal principal est un point à l'angle de son enceinte plus la
 * rotation — VBAP sur les enceintes, l'encodeur ambisonique au casque
 * (les enceintes virtuelles, rendues par le décodeur du master, D22). Le glissement est celui de
 * {@link createSpatializer} (D14 : la puissance reste constante pendant le
 * trajet ; rien d'alloué par geste). Le LFE ne tourne pas : au LFE du mode
 * par un câble nu, omis au casque (comme dans la descente §4.5).
 */
export function createScene(
  ctx: BaseAudioContext,
  kind: SourceKind,
  source: SpeakerLayoutName,
  mode: ListeningMode,
  rotation: number,
): IPlacementStage {
  const speakers = SPEAKER_LAYOUTS[source];
  const inputs = layoutChannels(source);
  const mains = speakers.filter((s) => !s.lfe);
  const s = createSpatializer(ctx, kind, mode, {
    azimuths: mains.map((m) => m.azimuth),
    position: { azimuth: rotation },
  });
  const input = passage(ctx, inputs, "discrete");
  const split = ctx.createChannelSplitter(inputs);
  const gather = ctx.createChannelMerger(mains.length);
  input.connect(split);
  mains.forEach((m, i) => split.connect(gather, m.channel, i));
  gather.connect(s.input);
  const lfe = speakers.find((x) => x.lfe);
  const to =
    mode.mode === "speakers"
      ? resolveLayout(mode.layout).find((x) => x.lfe)
      : undefined;
  if (lfe !== undefined && to !== undefined)
    split.connect(s.output, lfe.channel, to.channel);
  // La console ne lui donne qu'un azimut (distance de référence, au plan) :
  // la place passe telle quelle, sans objet alloué.
  return stage(input, s.output, [input, split, gather, s], (p) => s.place(p));
}

/** Un vumètre d'une banque de crêtes (structure de `IPeakReader`, sans en tirer le module). */
export interface IPeakSlot {
  /** Écrit la crête depuis la lecture précédente (dBFS) en tête de `out`. */
  readPeak(out: Float32Array): void;
  /** Rend sa place à la banque ; le son n'en change pas. */
  remove(): void;
}

/** Un vumètre par canal d'un bus. */
export interface IChannelMeters {
  /** Canaux mesurés. */
  readonly count: number;
  /** Crête de chaque canal depuis la lecture précédente, en dBFS, dans `out` (longueur `count`). */
  readPeaks(out: Float32Array): void;
  /** Retire les mesures ; le son n'en change pas. */
  remove(): void;
}

/**
 * Un vumètre par canal (une banque de crêtes, `createPeakBank`). D'un mode :
 * `count` = les canaux de la disposition ; le LFE y est, et reste vide tant
 * qu'aucune source multicanale n'y écrit ; à reposer après un changement de
 * mode. D'un nombre : les canaux d'une tranche multicanale (D21, point 4),
 * dans l'ordre de sa disposition.
 */
export function meterChannels(
  bank: { attach(node: AudioNode): IPeakSlot },
  ctx: BaseAudioContext,
  from: AudioNode,
  mode: ListeningMode | number,
): IChannelMeters {
  // Un bus casque (D22) : deux colonnes APPROCHÉES, chaque direct plus le
  // canal omnidirectionnel (W) — le niveau et l'écrêtage, pas la place ; le
  // master se mesure, lui, après le décodeur (un nombre : 2).
  const ambisonic = typeof mode !== "number" && mode.mode === "binaural";
  const count = typeof mode === "number" ? mode : modeChannels(mode);
  const split = ctx.createChannelSplitter(
    ambisonic ? HEADPHONE_BUS_CHANNELS : count,
  );
  from.connect(split);
  const taps: AudioNode[] = [];
  const slots: IPeakSlot[] = [];
  for (let c = 0; c < count; c++) {
    const g = passage(ctx, 1);
    split.connect(g, c);
    // W, le premier canal ambisonique, après les directs.
    if (ambisonic) split.connect(g, HEADPHONE_DIRECT);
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
  let t = ctx.currentTime;
  if (typeof p.cancelAndHoldAtTime === "function") p.cancelAndHoldAtTime(t);
  // Firefox : un peu plus tard, et sans `p.value` (cf `LATE_ORDER_S`, engine/Ramp.ts).
  else p.cancelScheduledValues((t += 0.02));
  p.setTargetAtTime(v, t, RAMP_TAU_S);
}

/**
 * Le nom de l'étage qu'il faut à une tranche ; `""` : aucun nœud. Deux
 * noms égaux : même étage, il suffit de le déplacer.
 */
function baseShape(
  kind: SourceKind,
  mode: ListeningMode,
  spec: IPlacementSpec,
): StageShape {
  const { position, diffusion } = spec;
  // Une source multicanale (D21) : la descente en stéréo (et au casque si
  // on la choisit), les enceintes virtuelles au casque ; sur les enceintes,
  // sans place, l'identité (aucun nœud) ou sa matrice fixe, et avec une
  // place, sa scène qui tourne.
  if (spec.layout !== undefined) {
    if (mode.mode === "binaural")
      return spec.headphones === "downmix" ? "discrete" : "virtual";
    if (mode.mode === "stereo") return "discrete";
    if (position !== null) return "rotate";
    return mode.layout === spec.layout ? "" : "discrete";
  }
  if (mode.mode === "stereo")
    return position === null || kind === "broadcast" ? "" : "pan";
  if (mode.mode === "binaural")
    return position === null ? "" : kind === "voice" ? "binaural" : "pan";
  // Une diffusion que la disposition ne porte pas (pas de paire avant)
  // retombe sur la place, ou sur le routage d'une stéréo.
  if (diffusion !== null && kind === "music" && carriesDiffusion(mode.layout))
    return `${diffusion}${JSON.stringify(spec.matrix ?? {})}`;
  // Une part diffuse déclarée (D23 bis) : ses filtres et son retard sont
  // des nœuds, donc un autre étage — la console fond de l'un à l'autre.
  if (position !== null && kind !== "broadcast")
    return position.diffuse === undefined ? "place" : "place-diffuse";
  return needsRoute(mode) ? "route" : "";
}

/** Fabrique l'étage de placement seul, sans l'envoi LFE. */
function baseStage(
  ctx: BaseAudioContext,
  kind: SourceKind,
  mode: ListeningMode,
  spec: IPlacementSpec,
): IPlacementStage | null {
  const shape = baseShape(kind, mode, spec);
  const position = spec.position ?? FRONT;
  if (shape === "") return null;
  if (spec.layout !== undefined)
    return shape === "discrete"
      ? createDiscrete(ctx, spec.layout, mode)
      : createScene(ctx, kind, spec.layout, mode, position.azimuth);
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
  if (shape === "binaural" || shape === "place" || shape === "place-diffuse") {
    const s = createSpatializer(ctx, kind, mode, {
      channels: spec.channels,
      position,
      diffuse: shape === "place-diffuse",
    });
    // Au casque, ni latence ni filtre ici (D22 : l'encodeur n'est que des
    // gains) : l'étage entre par le fondu croisé de la console, sans rampe.
    return stage(s.input, s.output, [s], (p) => s.place(p));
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
}

/** Un envoi LFE ouvert (D24), sur une disposition qui a un LFE : une tranche mono ou stéréo. */
const lfeOpen = (mode: ListeningMode, spec: IPlacementSpec): boolean =>
  spec.layout === undefined &&
  spec.lfeDb !== undefined &&
  spec.lfeDb > -Infinity &&
  lfeChannel(mode) >= 0;

/**
 * L'envoi LFE d'une tranche (ADR `0034-media-contrat.md`, D24), autour de son
 * étage de placement : la sortie de la tranche (après fader et mute), en mono
 * (½(G + D) d'une stéréo, Web Audio §4.5), passe-bas Linkwitz-Riley du 4e
 * ordre à {@link LFE_CUTOFF_HZ} (deux Butterworth du 2e ordre ; le `Q` d'un
 * biquad passe-bas est en dB), au niveau de l'envoi, vers le canal LFE du
 * mode — dans la même sortie que le placement, donc par les mêmes bus
 * (sous-groupes, master), le même mute et le même solo. `delayed` : le
 * placement retarde le direct de {@link DECORRELATION_DELAY} échantillons
 * (D23 bis), le LFE l'est autant.
 */
function withLfe(
  ctx: BaseAudioContext,
  mode: ListeningMode,
  inner: IPlacementStage | null,
  db: number,
  delayed: boolean,
): IPlacementStage {
  const count = modeChannels(mode);
  const input = ctx.createGain();
  // Les canaux du bus, pris comme le bus les prend (`discrete` au-delà de 2).
  const sum = passage(ctx, count, "discrete");
  if (inner === null) input.connect(sum);
  else {
    input.connect(inner.input);
    inner.output.connect(sum);
  }
  const mono = passage(ctx, 1);
  const nodes: AudioNode[] = [input, sum, mono];
  let last: AudioNode = mono;
  for (let i = 0; i < 2; i++) {
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = LFE_CUTOFF_HZ;
    lp.Q.value = LFE_BUTTERWORTH_Q_DB;
    last.connect(lp);
    nodes.push(lp);
    last = lp;
  }
  if (delayed) {
    const d = ctx.createDelay(1);
    d.delayTime.value = DECORRELATION_DELAY / ctx.sampleRate;
    last.connect(d);
    nodes.push(d);
    last = d;
  }
  const level = ctx.createGain();
  level.gain.value = dbToGain(db);
  const merger = ctx.createChannelMerger(count);
  input.connect(mono);
  last.connect(level).connect(merger, 0, lfeChannel(mode));
  merger.connect(sum);
  nodes.push(level, merger);
  let at = db;
  return {
    input,
    output: sum,
    place: (p) => inner?.place(p),
    lfe(next) {
      if (next !== at) ramp(ctx, level.gain, dbToGain((at = next)));
    },
    disconnect() {
      inner?.disconnect();
      for (const n of nodes) n.disconnect();
    },
  };
}

/**
 * Le kit que la console reçoit (`IConsoleOptions.spatial`). Ses fonctions
 * sont pures ou fabriquent des nœuds ; aucune ne garde d'état.
 */
export const consolePlacement = {
  /**
   * Canaux des BUS du mode (au casque, le bus de D22 : 18), disposition
   * vérifiée ; `SpatialError` `channels` si la sortie n'en a pas assez.
   */
  channels(mode: ListeningMode, maxChannelCount: number): number {
    assertChannels(mode, maxChannelCount);
    return busChannels(mode);
  },
  /**
   * Le décodeur du bus casque (D22), posé une fois derrière le master.
   * `SpatialError` `option` si le jeu de filtres est mal formé.
   */
  decoder(
    ctx: BaseAudioContext,
    filters: IBinauralFilters | undefined,
  ): IAudioStage {
    if (filters === undefined)
      throw new SpatialError(
        "option",
        "mode casque : décodeur binaural absent (`listen(mode, { decoder })`)",
      );
    // Un filtre a une mémoire : une entrée branchée d'un coup y lancerait un
    // transitoire que le fondu de sa sortie n'efface pas (mesuré sous Node,
    // stéréo → 7.1 → casque : dérivée seconde × 2,07 à 2,6 ms). L'entrée
    // du décodeur monte donc en rampe (τ de D5) ; un étage de gains seuls
    // n'en a pas besoin.
    const d = createBinauralDecoder(ctx, filters);
    d.input.gain.value = 0;
    ramp(ctx, d.input.gain, 1);
    return stage(d.input, d.output, [d]);
  },
  /**
   * Les enceintes virtuelles d'un mode d'enceintes (D25, décision 2) : les
   * canaux du master → les deux oreilles, pour une sortie `binaural`. `null`
   * hors d'un mode d'enceintes (la stéréo passe telle quelle ; au casque, le
   * décodeur du master a déjà tout rendu) — les filtres sont vérifiés quand
   * même : la sortie ne lèvera plus au changement de mode. `SpatialError`
   * `option` sans filtres, ou s'ils sont mal formés. Sur une disposition qui
   * a un LFE, l'étage a un réglage `lfe(db)` : le repli du LFE dans les
   * deux oreilles (`lfeDb` : son niveau de départ ; coupé, aucun nœud).
   */
  virtual(
    ctx: BaseAudioContext,
    mode: ListeningMode,
    filters: IBinauralFilters | undefined,
    lfeDb = -Infinity,
  ): (IAudioStage & { lfe?(db: number): void }) | null {
    if (filters === undefined)
      throw new SpatialError(
        "option",
        "sortie binaurale : décodeur absent (`addOutput(id, { decoder })`)",
      );
    if (mode.mode !== "speakers") {
      binauralFiltersAt(filters, filters.sampleRate);
      return null;
    }
    // Comme le décodeur : des filtres ont une mémoire, l'entrée monte en rampe.
    const v = createVirtualSpeakers(ctx, filters, mode.layout);
    v.input.gain.value = 0;
    ramp(ctx, v.input.gain, 1);
    const made = stage(v.input, v.output, [v]);
    // Sans LFE dans la disposition : pas de réglage (ni de témoin à lever).
    if (lfeChannel(mode) < 0) return made;
    // Ouvert dès la création : posé à son niveau, sous la rampe de l'entrée.
    let at = lfeDb;
    if (at > -Infinity) {
      const fold = v.lfe();
      if (fold !== null) fold.gain.value = dbToGain(at);
    }
    return {
      input: made.input,
      output: made.output,
      disconnect: () => {
        made.disconnect();
      },
      // Coupé et jamais ouvert : aucun nœud. Ensuite, une rampe (D5).
      lfe(db) {
        if (db === at) return;
        at = db;
        const fold = v.lfe();
        if (fold !== null) ramp(ctx, fold.gain, dbToGain(db));
      },
    };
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
   * noms égaux : même étage, il suffit de le déplacer. Un envoi LFE ouvert
   * (D24) sur une disposition qui a un LFE ajoute `+lfe` au nom.
   */
  shape(
    kind: SourceKind,
    mode: ListeningMode,
    spec: IPlacementSpec,
  ): StageShape {
    const s = baseShape(kind, mode, spec);
    return lfeOpen(mode, spec) ? `${s}+lfe` : s;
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
    const inner = baseStage(ctx, kind, mode, spec);
    if (!lfeOpen(mode, spec)) return inner;
    return withLfe(
      ctx,
      mode,
      inner,
      spec.lfeDb ?? -Infinity,
      baseShape(kind, mode, spec) === "place-diffuse",
    );
  },
  route: createStereoRoute,
  /**
   * Le repli stéréo d'une source multicanale (D21, point 6) : ce qu'en
   * entendent écoutes, envois, mix-minus et rendu stéréo parallèle.
   */
  downmix(ctx: BaseAudioContext, layout: SpeakerLayoutName): IAudioStage {
    return createDiscrete(ctx, layout, STEREO_MODE);
  },
  /** Canaux d'une disposition nommée (6, 8). */
  layoutChannels,
  /** Le canal central d'une disposition nommée, `-1` sans centre (le dialogue, D21 point 9). */
  centre: centreChannel,
};
