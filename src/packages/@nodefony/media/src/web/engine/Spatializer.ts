/**
 * Spatialisation — le RENDU (ADR `0034-media-contrat.md`, D14 ; nodefony-core#1098).
 * La géométrie (angles, VBAP, replis) vit dans `model/spatial.ts` ; ici, les
 * nœuds.
 *
 * Trois rendus, un par mode d'écoute DÉCLARÉ :
 *
 *   "stereo"   entrée ─ niveau ─ StereoPannerNode ─────────────────── 2 canaux
 *   "hrtf"     entrée ─ PannerNode HRTF (un par canal source) ─ somme ─ 2 canaux
 *   "speakers" entrée ─ ┬─ gain enceinte 1 ─┐
 *                       ├─ gain enceinte 2 ─┼─ ChannelMergerNode ─── N canaux
 *                       └─ …               ─┘   (destination en "discrete")
 *
 * Pourquoi pas un `PannerNode` pour les enceintes : il sort TOUJOURS en
 * stéréo (spécification § 1.27). Et la spécification ne définit ni l'ordre ni
 * le mixage `"speakers"` au-delà du 5.1 : une source branchée telle quelle sur
 * une destination à 8 canaux sort dans l'avant gauche seul (mesuré). Chaque
 * canal est donc écrit ici, explicitement — aucun mixage implicite.
 *
 * Une tranche STÉRÉO placée garde ses deux canaux, posés à
 * `azimut ± largeur/2`. Tout mouvement est un GLISSEMENT le long du plus
 * court chemin (D5) : la source passe par les places intermédiaires, elle ne
 * s'éteint pas ici pour se rallumer là.
 *
 * La DIFFUSION ({@link createDiffusion}) est l'autre moitié : ce que devient
 * une tranche stéréo `music` sur un ampli multicanal — `front` (la stéréo
 * intacte sur la paire avant), `matrix` (l'ambiance L−R, retardée et filtrée,
 * vers les surrounds), `all` (la copie sur toutes les enceintes).
 */
import { assertAllowed } from "../../model/policy";
import {
  DEFAULT_STEREO_WIDTH,
  FRONT,
  REFERENCE_DISTANCE_M,
  SpatialError,
  distanceGain,
  hrtfElevation,
  layoutChannels,
  nextPosition,
  normalizeAzimuth,
  resolveLayout,
  stereoPan,
  toCartesian,
  vbapGains,
} from "../../model/spatial";
import type {
  ISourcePosition,
  ISpeaker,
  ListeningMode,
  SpeakerLayoutName,
} from "../../model/spatial";
import type { SourceKind } from "../../model/types";
import { dbToGain } from "../../model/units";

export interface ISpatializerOptions {
  /** Canaux de la source : 1 (une voix) ou 2 (une stéréo). Défaut : 1. */
  channels?: 1 | 2;
  /** Position de départ (champs absents : devant, à la distance de référence). */
  position?: Partial<ISourcePosition>;
  /** Largeur d'une source stéréo, en degrés. Défaut : 60°. */
  width?: number;
}

export interface ISpatializer {
  readonly kind: SourceKind;
  readonly mode: ListeningMode;
  /** Où brancher la source. */
  readonly input: AudioNode;
  /** 2 canaux (stéréo, casque) ou ceux de la disposition (enceintes). */
  readonly output: AudioNode;
  /** Nombre de canaux de {@link ISpatializer.output}. */
  readonly channels: number;
  readonly position: ISourcePosition;
  /** Déplace la source (champs absents : inchangés), en rampe. */
  place(patch: Partial<ISourcePosition>): void;
  /** Débranche tous les nœuds. */
  disconnect(): void;
}

/** Durée d'un déplacement, en s : la source glisse de sa place à la nouvelle. */
export const SPATIAL_GLIDE_S = 0.05;
/** Points de la courbe d'un glissement : un toutes les 5 ms. */
const GLIDE_POINTS = 11;

/** Un paramètre, et sa valeur pour une position. */
interface ITarget {
  readonly param: AudioParam;
  readonly of: (p: ISourcePosition) => number;
}

/**
 * La valeur d'une courbe à la fraction `u` de sa durée, comme le moteur la
 * rend (`setValueCurveAtTime`, spécification § 1.6.3 : interpolation linéaire
 * entre points voisins).
 */
function alongCurve(curve: Float32Array, u: number): number {
  const last = curve.length - 1;
  const k = Math.min(last, Math.max(0, u * last));
  const i = Math.min(last - 1, Math.floor(k));
  const a = curve[i] ?? 0;
  const b = curve[i + 1] ?? a;
  return a + (b - a) * (k - i);
}

/** La position à la fraction `u` du plus court chemin de `a` à `b`. */
function between(
  a: ISourcePosition,
  b: ISourcePosition,
  u: number,
): ISourcePosition {
  return {
    azimuth: normalizeAzimuth(
      a.azimuth + normalizeAzimuth(b.azimuth - a.azimuth) * u,
    ),
    elevation: a.elevation + (b.elevation - a.elevation) * u,
    distance: a.distance + (b.distance - a.distance) * u,
  };
}

/** Un nœud de passage, aux canaux fixés : rien ne s'y mélange en silence. */
function passage(
  ctx: BaseAudioContext,
  channels: number,
  interpretation: ChannelInterpretation = "speakers",
): GainNode {
  const g = ctx.createGain();
  g.channelCount = channels;
  g.channelCountMode = "explicit";
  g.channelInterpretation = interpretation;
  return g;
}

/**
 * Construit le placement d'UNE source dans le contexte reçu. Le mode est fixé
 * à la création : changer de mode, c'est reconstruire et fondre (la console
 * s'en charge), parce que le nombre de canaux de sortie change.
 *
 * Politique (D3, D14) : `"stereo"` exige `pan` ; `"speakers"` exige
 * `placement` ; `"hrtf"` exige `spatial` — sauf pour une `music`, qui reste en
 * balance au casque (on ne spatialise pas une musique) et exige `pan`.
 * Un `broadcast` est refusé partout.
 */
export function createSpatializer(
  ctx: BaseAudioContext,
  kind: SourceKind,
  mode: ListeningMode,
  options: ISpatializerOptions = {},
): ISpatializer {
  const sourceChannels = options.channels ?? 1;
  const width = options.width ?? DEFAULT_STEREO_WIDTH;
  let position = nextPosition(FRONT, options.position ?? {});
  /** Une musique au casque se replie en balance stéréo. */
  const render =
    mode.mode === "hrtf" && kind !== "voice" ? "stereo" : mode.mode;
  assertAllowed(
    kind,
    render === "speakers" ? "placement" : render === "hrtf" ? "spatial" : "pan",
  );

  const input = passage(ctx, sourceChannels);
  /** Les azimuts des canaux de la source : un seul, ou deux écartés de `width`. */
  const azimuths = (p: ISourcePosition): number[] =>
    sourceChannels === 1
      ? [p.azimuth]
      : [
          normalizeAzimuth(p.azimuth - width / 2),
          normalizeAzimuth(p.azimuth + width / 2),
        ];
  const nodes: AudioNode[] = [input];

  if (render === "stereo") {
    const level = passage(ctx, sourceChannels);
    const panner = ctx.createStereoPanner();
    input.connect(level).connect(panner);
    nodes.push(level, panner);
    return handle(panner, 2, [
      { param: panner.pan, of: (p) => stereoPan(p.azimuth) },
      { param: level.gain, of: (p) => distanceGain(p.distance) },
    ]);
  }

  // Les canaux de la source, un par un (une voix : le seul).
  const split = ctx.createChannelSplitter(sourceChannels);
  input.connect(split);
  nodes.push(split);

  if (render === "hrtf") {
    const output = passage(ctx, 2);
    nodes.push(output);
    const targets: ITarget[] = [];
    for (let c = 0; c < sourceChannels; c++) {
      const p = ctx.createPanner();
      p.panningModel = "HRTF";
      p.distanceModel = "inverse";
      p.refDistance = REFERENCE_DISTANCE_M;
      p.rolloffFactor = 1;
      p.maxDistance = 10_000;
      p.channelCount = 1;
      p.channelCountMode = "explicit";
      split.connect(p, c).connect(output);
      nodes.push(p);
      // Sous la distance de référence, le gain reste 1 : on pose la source AU
      // MOINS à cette distance, pour que sa direction reste définie.
      const at = (q: ISourcePosition) =>
        toCartesian({
          azimuth: azimuths(q)[c] ?? q.azimuth,
          elevation: hrtfElevation(q.elevation),
          distance: Math.max(q.distance, REFERENCE_DISTANCE_M),
        });
      targets.push(
        { param: p.positionX, of: (q) => at(q).x },
        { param: p.positionY, of: (q) => at(q).y },
        { param: p.positionZ, of: (q) => at(q).z },
      );
    }
    return handle(output, 2, targets);
  }

  // "speakers" : VBAP, un gain par enceinte et par canal source.
  if (mode.mode !== "speakers") throw new Error("mode inattendu");
  const layout = mode.layout;
  const speakers = resolveLayout(layout).filter((s) => !s.lfe);
  const count = layoutChannels(layout);
  const merger = ctx.createChannelMerger(count);
  nodes.push(merger);
  const targets: ITarget[] = [];
  for (let c = 0; c < sourceChannels; c++)
    for (const speaker of speakers) {
      const node = ctx.createGain();
      node.channelCount = 1;
      node.channelCountMode = "explicit";
      split.connect(node, c).connect(merger, 0, speaker.channel);
      nodes.push(node);
      targets.push({
        param: node.gain,
        of: (q) =>
          (vbapGains(azimuths(q)[c] ?? q.azimuth, layout)[speaker.channel] ??
            0) * distanceGain(q.distance),
      });
    }
  return handle(merger, count, targets);

  /**
   * Pose les paramètres à la position de départ (à la création, rien ne joue
   * encore : la valeur exacte, sans rampe), puis rend la poignée. Un
   * déplacement fait GLISSER la source le long du plus court chemin, en
   * {@link SPATIAL_GLIDE_S} : chaque paramètre suit la géométrie point par
   * point (`setValueCurveAtTime`), si bien qu'en mode enceintes la puissance
   * reste constante pendant tout le trajet. Des rampes indépendantes par gain
   * feraient un fondu enchaîné entre deux paires, pas un mouvement (mesuré :
   * 0,4 dB d'écart de puissance sur un pas de 15°).
   */
  function handle(
    output: AudioNode,
    channels: number,
    params: readonly ITarget[],
  ): ISpatializer {
    for (const { param, of } of params) param.value = of(position);
    let glide: {
      from: ISourcePosition;
      start: number;
      curves: Float32Array[];
    } | null = null;
    /** La fraction du glissement en cours parcourue à l'instant `now`, 0 … 1. */
    const progress = (now: number): number =>
      glide === null
        ? 1
        : Math.min(1, Math.max(0, (now - glide.start) / SPATIAL_GLIDE_S));
    return {
      kind,
      mode,
      input,
      output,
      channels,
      get position() {
        return position;
      },
      place(patch) {
        const now = ctx.currentTime;
        const u = progress(now);
        const previous = glide;
        // D'où l'on part : la place de l'instant, en plein glissement ou arrivée.
        const from =
          previous === null || u >= 1
            ? position
            : between(previous.from, position, u);
        position = nextPosition(position, patch);
        const path = Array.from({ length: GLIDE_POINTS }, (_, i) =>
          between(from, position, i / (GLIDE_POINTS - 1)),
        );
        const curves = params.map(({ param, of }, k) => {
          const curve = Float32Array.from(path, of);
          // Le premier point est la valeur que le moteur REND à cet instant :
          // entre deux points, il suit une droite, pas la géométrie. Partir de
          // la géométrie ferait un petit saut à chaque position reçue
          // (mesuré : dérivée seconde × 1,56 sur un glissé de souris).
          const held = previous?.curves[k];
          if (held !== undefined && u < 1) curve[0] = alongCurve(held, u);
          if (typeof param.cancelAndHoldAtTime === "function")
            param.cancelAndHoldAtTime(now);
          else param.cancelScheduledValues(now);
          param.setValueCurveAtTime(curve, now, SPATIAL_GLIDE_S);
          return curve;
        });
        glide = { from, start: now, curves };
      },
      disconnect() {
        for (const n of nodes) n.disconnect();
      },
    };
  }
}

/** Ce que devient une tranche stéréo sur un ampli multicanal (D14). */
export type Diffusion = "front" | "matrix" | "all";

export interface IMatrixOptions {
  /** Niveau de l'ambiance dans chaque surround, en dB. Défaut : −6 dB. */
  levelDb?: number;
  /** Retard vers les latéraux, en ms. Défaut : 12 ms. */
  sideDelayMs?: number;
  /** Retard vers les arrières, en ms. Défaut : 18 ms. */
  backDelayMs?: number;
  /** Coupure du passe-bas de l'ambiance, en Hz. Défaut : 7 kHz. */
  lowpassHz?: number;
}

export interface IDiffusion {
  readonly kind: SourceKind;
  readonly diffusion: Diffusion;
  /** Entrée stéréo. */
  readonly input: AudioNode;
  /** Les canaux de la disposition. */
  readonly output: AudioNode;
  readonly channels: number;
  disconnect(): void;
}

/** Au-delà de cet angle (en valeur absolue), une enceinte est un surround. */
const FRONT_SECTOR = 60;
/** Au-delà de cet angle, un surround est un ARRIÈRE (en deçà, un latéral). */
const SIDE_SECTOR = 112.5;

/**
 * La paire avant d'une disposition : à gauche, l'enceinte de ]−90°, 0[ la
 * plus proche de −30° ; à droite, celle de ]0, 90°] la plus proche de +30°.
 */
export function frontPair(
  layout: SpeakerLayoutName | readonly ISpeaker[],
): readonly [ISpeaker, ISpeaker] {
  const speakers = resolveLayout(layout).filter((s) => !s.lfe);
  const nearest = (side: -1 | 1): ISpeaker | undefined => {
    const candidates = speakers.filter((s) => {
      const az = normalizeAzimuth(s.azimuth) * side;
      return az > 0 && az <= 90;
    });
    // ES2022 (lib du paquet) : `toSorted` (ES2023) n'existe pas ; tableau propre
    // à cette fonction, trié en place.
    // oxlint-disable-next-line unicorn/no-array-sort
    return candidates.sort(
      (a, b) =>
        Math.abs(normalizeAzimuth(a.azimuth) - 30 * side) -
        Math.abs(normalizeAzimuth(b.azimuth) - 30 * side),
    )[0];
  };
  const left = nearest(-1);
  const right = nearest(1);
  if (left === undefined || right === undefined)
    throw new SpatialError("empty", "pas de paire avant dans la disposition");
  return [left, right];
}

/**
 * La diffusion d'une tranche STÉRÉO sur une disposition d'enceintes.
 *  - `front` : la stéréo, bit pour bit, sur la paire avant ; le reste nul.
 *    Ce n'est pas un traitement : permis à tout `kind`, `broadcast` compris.
 *  - `matrix` (`upmix`) : l'avant intact ; chaque surround reçoit l'ambiance
 *    `L − R`, filtrée, retardée (latéraux, arrières), à gauche en phase, à
 *    droite inversée. Un signal mono (L = R) n'y met RIEN : la voix chantée et
 *    la basse restent devant. Ni centre dérivé, ni LFE.
 *  - `all` (`upmix`) : L sur chaque enceinte de gauche, R sur chaque enceinte
 *    de droite, à puissance constante par côté ; rien au centre ni au LFE.
 */
export function createDiffusion(
  ctx: BaseAudioContext,
  kind: SourceKind,
  layout: SpeakerLayoutName | readonly ISpeaker[],
  diffusion: Diffusion,
  options: IMatrixOptions = {},
): IDiffusion {
  if (diffusion !== "front") assertAllowed(kind, "upmix");
  const speakers = resolveLayout(layout).filter((s) => !s.lfe);
  const count = layoutChannels(layout);
  const [left, right] = frontPair(layout);
  const input = passage(ctx, 2);
  const split = ctx.createChannelSplitter(2);
  const merger = ctx.createChannelMerger(count);
  const nodes: AudioNode[] = [input, split, merger];
  input.connect(split);

  if (diffusion === "all") {
    for (const [side, channel] of [
      [-1, 0],
      [1, 1],
    ] as const) {
      const targets = speakers.filter(
        (s) => Math.sign(normalizeAzimuth(s.azimuth)) === side,
      );
      for (const s of targets) {
        const g = ctx.createGain();
        g.channelCount = 1;
        g.channelCountMode = "explicit";
        g.gain.value = 1 / Math.sqrt(targets.length);
        split.connect(g, channel).connect(merger, 0, s.channel);
        nodes.push(g);
      }
    }
  } else {
    // L'avant, sans aucun nœud entre le séparateur et le fusionneur : bit pour bit.
    split.connect(merger, 0, left.channel);
    split.connect(merger, 1, right.channel);
  }

  if (diffusion === "matrix") {
    const diff = passage(ctx, 1);
    const plus = passage(ctx, 1);
    const minus = passage(ctx, 1);
    minus.gain.value = -1;
    split.connect(plus, 0).connect(diff);
    split.connect(minus, 1).connect(diff);
    const lowpass = ctx.createBiquadFilter();
    lowpass.type = "lowpass";
    lowpass.frequency.value = options.lowpassHz ?? 7_000;
    const level = passage(ctx, 1);
    level.gain.value = dbToGain(options.levelDb ?? -6);
    diff.connect(lowpass).connect(level);
    nodes.push(diff, plus, minus, lowpass, level);
    const delays = new Map<number, DelayNode>();
    const delayOf = (ms: number): DelayNode => {
      const existing = delays.get(ms);
      if (existing !== undefined) return existing;
      const d = ctx.createDelay(0.1);
      d.delayTime.value = ms / 1000;
      level.connect(d);
      delays.set(ms, d);
      nodes.push(d);
      return d;
    };
    for (const s of speakers) {
      const az = normalizeAzimuth(s.azimuth);
      if (Math.abs(az) <= FRONT_SECTOR) continue;
      const delay = delayOf(
        Math.abs(az) <= SIDE_SECTOR
          ? (options.sideDelayMs ?? 12)
          : (options.backDelayMs ?? 18),
      );
      const polarity = passage(ctx, 1);
      polarity.gain.value = az < 0 ? 1 : -1;
      delay.connect(polarity).connect(merger, 0, s.channel);
      nodes.push(polarity);
    }
  }

  return {
    kind,
    diffusion,
    input,
    output: merger,
    channels: count,
    disconnect() {
      for (const n of nodes) n.disconnect();
    },
  };
}
