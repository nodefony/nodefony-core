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
  FRONT_SECTOR,
  REFERENCE_DISTANCE_M,
  SIDE_SECTOR,
  SpatialError,
  assertChannels,
  distanceGain,
  frontPair,
  hrtfElevation,
  isPlaneSpeaker,
  layoutChannels,
  nextPosition,
  normalizeAzimuth,
  resolveLayout,
  stereoPan,
  vbapPanner,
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
  /** Largeur d'une source stéréo, en degrés, 0 … 180. Défaut : 60°. */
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
  /** La place DEMANDÉE (celle où la source arrive au bout du glissement). */
  readonly position: ISourcePosition;
  /** Déplace la source (champs absents : inchangés) : elle y glisse (D5). */
  place(patch: Partial<ISourcePosition>): void;
  /**
   * Débranche les nœuds du placement. Le câble amont (`source → input`) et le
   * fondu avant retrait (D5) restent à l'appelant : la console les tient.
   */
  disconnect(): void;
}

/** Durée MINIMALE d'un déplacement, en s : la source glisse de sa place à la nouvelle. */
export const SPATIAL_GLIDE_S = 0.05;
/**
 * Vitesse angulaire maximale d'un glissement, en degrés par seconde : un
 * grand déplacement dure plus que {@link SPATIAL_GLIDE_S}, sinon la source
 * traverse plusieurs enceintes en quelques points et D5 casse (mesuré : 0° →
 * 180° en 50 ms, dérivée seconde × 1,64).
 */
export const SPATIAL_SPEED_DEG_S = 1800;
/** Un point de courbe toutes les 5 ms au moins… */
const GLIDE_STEP_S = 0.005;
/**
 * … et tous les 3° au moins : entre deux points le moteur suit une droite,
 * et une droite entre deux gains VBAP perd de la puissance (mesuré : points à
 * 9°, −0,12 dB au départ d'un demi-tour).
 */
const GLIDE_STEP_DEG = 3;
/** Le plus long glissement : 360° d'azimut et d'élévation cumulés. */
const MAX_TURN_DEG = 360;
const MAX_POINTS =
  Math.max(
    Math.round(
      Math.max(SPATIAL_GLIDE_S, MAX_TURN_DEG / SPATIAL_SPEED_DEG_S) /
        GLIDE_STEP_S,
    ),
    Math.ceil(MAX_TURN_DEG / GLIDE_STEP_DEG),
  ) + 1;
const RAD = Math.PI / 180;

/** Un réglage numérique : absent → défaut ; non fini ou hors bornes → refus codé. */
function option(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
  name: string,
): number {
  if (value === undefined) return fallback;
  if (!Number.isFinite(value) || value < min || value > max)
    throw new SpatialError(
      "option",
      `${name} hors de [${min}, ${max}] : ${value}`,
    );
  return value;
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

/** Un gain à une entrée mono, pour un canal séparé. */
function monoGain(ctx: BaseAudioContext): GainNode {
  const g = ctx.createGain();
  g.channelCount = 1;
  g.channelCountMode = "explicit";
  return g;
}

/**
 * Ce qu'un rendu donne au glissement : ses paramètres, et l'écriture de leur
 * valeur pour une place. Tampon à plat, un paramètre par tranche de
 * {@link MAX_POINTS} : `out[k · MAX_POINTS + i]` est la valeur du paramètre
 * `k` au point `i` — la courbe d'un paramètre est une vue contiguë, sans copie.
 */
interface IRenderer {
  readonly output: AudioNode;
  readonly channels: number;
  /** Le rendu tient-il compte de l'élévation ? Sinon, elle n'allonge pas le glissement. */
  readonly elevation: boolean;
  readonly params: readonly AudioParam[];
  write(az: number, el: number, d: number, out: Float32Array, i: number): void;
}

/** Repli stéréo : niveau de distance, puis balance `sin(azimut)`. */
function stereoRenderer(
  ctx: BaseAudioContext,
  input: AudioNode,
  nodes: AudioNode[],
  sourceChannels: number,
): IRenderer {
  const level = passage(ctx, sourceChannels);
  const panner = ctx.createStereoPanner();
  input.connect(level).connect(panner);
  nodes.push(level, panner);
  return {
    output: panner,
    channels: 2,
    elevation: false,
    params: [panner.pan, level.gain],
    write(az, _el, d, out, i) {
      out[i] = stereoPan(az);
      out[MAX_POINTS + i] = distanceGain(d);
    },
  };
}

/** Casque : un `PannerNode` HRTF par canal source, sommés sur deux canaux. */
function hrtfRenderer(
  ctx: BaseAudioContext,
  split: AudioNode,
  nodes: AudioNode[],
  offsets: Float64Array,
): IRenderer {
  const output = passage(ctx, 2);
  nodes.push(output);
  const params: AudioParam[] = [];
  for (let c = 0; c < offsets.length; c++) {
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
    params.push(p.positionX, p.positionY, p.positionZ);
  }
  return {
    output,
    channels: 2,
    elevation: true,
    params,
    write(az, el, d, out, i) {
      // Sous la distance de référence, le gain reste 1 : la source est posée
      // AU MOINS à cette distance, pour que sa direction reste définie.
      const r = Math.max(d, REFERENCE_DISTANCE_M);
      const e = hrtfElevation(el) * RAD;
      const flat = r * Math.cos(e);
      const up = r * Math.sin(e);
      for (let c = 0; c < offsets.length; c++) {
        const a = (az + (offsets[c] ?? 0)) * RAD;
        const base = 3 * c * MAX_POINTS + i;
        // Repère Web Audio : droite +x, haut +y, devant −z.
        out[base] = flat * Math.sin(a);
        out[base + MAX_POINTS] = up;
        out[base + 2 * MAX_POINTS] = -flat * Math.cos(a);
      }
    },
  };
}

/** Enceintes : VBAP, un gain par enceinte de placement et par canal source. */
function speakersRenderer(
  ctx: BaseAudioContext,
  split: AudioNode,
  nodes: AudioNode[],
  offsets: Float64Array,
  layout: SpeakerLayoutName | readonly ISpeaker[],
): IRenderer {
  const speakers = resolveLayout(layout).filter(isPlaneSpeaker);
  const count = layoutChannels(layout);
  const merger = ctx.createChannelMerger(count);
  nodes.push(merger);
  const pan = vbapPanner(layout);
  const gains = new Float64Array(count);
  const channelOf = Int32Array.from(speakers, (s) => s.channel);
  const params: AudioParam[] = [];
  for (let c = 0; c < offsets.length; c++)
    for (const speaker of speakers) {
      const node = monoGain(ctx);
      split.connect(node, c).connect(merger, 0, speaker.channel);
      nodes.push(node);
      params.push(node.gain);
    }
  const n = channelOf.length;
  return {
    output: merger,
    channels: count,
    elevation: false,
    params,
    write(az, _el, d, out, i) {
      const g = distanceGain(d);
      for (let c = 0; c < offsets.length; c++) {
        pan(az + (offsets[c] ?? 0), gains);
        for (let k = 0; k < n; k++)
          out[(c * n + k) * MAX_POINTS + i] =
            (gains[channelOf[k] ?? 0] ?? 0) * g;
      }
    },
  };
}

/** La valeur d'une courbe de `n` points à la fraction `u`, comme le moteur la rend (linéaire entre points). */
function along(buf: Float32Array, base: number, n: number, u: number): number {
  const k = Math.min(n - 1, Math.max(0, u * (n - 1)));
  const i = Math.min(n - 2, Math.floor(k));
  const a = buf[base + i] ?? 0;
  const b = buf[base + i + 1] ?? a;
  return a + (b - a) * (k - i);
}

/**
 * Construit le placement d'UNE source dans le contexte reçu. Le mode est fixé
 * à la création : changer de mode, c'est reconstruire et fondre (la console
 * s'en charge), parce que le nombre de canaux de sortie change.
 *
 * Politique (D3, D14) : `"stereo"` exige `pan` ; `"speakers"` exige
 * `placement` ; `"hrtf"` exige `spatial` — sauf pour une `music`, qui reste en
 * balance au casque (on ne spatialise pas une musique) et exige `pan`.
 * Un `broadcast` est refusé partout. La sortie doit porter le mode
 * (`destination.maxChannelCount`) : sinon {@link SpatialError} `channels`,
 * sans repli silencieux. La stéréo et le casque passent partout, une sortie
 * mono comprise.
 */
export function createSpatializer(
  ctx: BaseAudioContext,
  kind: SourceKind,
  mode: ListeningMode,
  options: ISpatializerOptions = {},
): ISpatializer {
  const sourceChannels = options.channels ?? 1;
  const width = option(options.width, DEFAULT_STEREO_WIDTH, 0, 180, "width");
  /** Une musique au casque se replie en balance stéréo. */
  const render =
    mode.mode === "hrtf" && kind !== "voice" ? "stereo" : mode.mode;
  assertAllowed(
    kind,
    render === "speakers" ? "placement" : render === "hrtf" ? "spatial" : "pan",
  );
  // Seule une disposition d'enceintes exige ses canaux : la stéréo et le
  // casque se replient en mono sur une sortie qui n'en a qu'un (le moteur
  // mélange, comme pour toute source stéréo).
  if (mode.mode === "speakers")
    assertChannels(mode, ctx.destination.maxChannelCount);

  const input = passage(ctx, sourceChannels);
  const nodes: AudioNode[] = [input];
  /** L'écart de chaque canal source à l'azimut : 0, ou ∓ largeur/2. */
  const offsets =
    sourceChannels === 1
      ? Float64Array.of(0)
      : Float64Array.of(-width / 2, width / 2);
  let renderer: IRenderer;
  if (render === "stereo")
    renderer = stereoRenderer(ctx, input, nodes, sourceChannels);
  else {
    const split = ctx.createChannelSplitter(sourceChannels);
    input.connect(split);
    nodes.push(split);
    renderer =
      mode.mode === "speakers"
        ? speakersRenderer(ctx, split, nodes, offsets, mode.layout)
        : hrtfRenderer(ctx, split, nodes, offsets);
  }
  const start = nextPosition(FRONT, options.position ?? {});
  return glide(ctx, kind, mode, input, nodes, renderer, start);
}

/**
 * Pose les paramètres à la position de départ (à la création, rien ne joue
 * encore : la valeur exacte, sans rampe), puis rend la poignée.
 *
 * Un déplacement fait GLISSER la source le long du plus court chemin : chaque
 * paramètre suit la géométrie point par point (toutes les 5 ms et tous les 3°), si
 * bien qu'en mode enceintes la puissance reste constante pendant tout le
 * trajet. Des rampes indépendantes par gain feraient un fondu enchaîné entre
 * deux paires, pas un mouvement (mesuré : 0,4 dB d'écart de puissance sur un
 * pas de 15°). Une position reçue en plein glissement repart de la valeur que
 * le moteur REND à cet instant (mesuré, sinon : dérivée seconde × 1,56 sur un
 * glissé de souris).
 *
 * Chemin chaud (chaque `pointermove`) : deux tampons réservés à la création,
 * alternés (l'un tient le glissement en cours, l'autre reçoit le suivant) ;
 * tout est calculé AVANT de toucher un paramètre. Programmation :
 *  - `cancelAndHoldAtTime` présent (Chromium, WebKit) : la courbe entière en
 *    un appel par paramètre (`setValueCurveAtTime`, qui copie la vue) ;
 *  - absent (Gecko) : `cancelScheduledValues`, la valeur rendue posée à
 *    l'instant, puis une rampe linéaire par point — même tracé, et jamais deux
 *    courbes qui se chevauchent (mesuré sous Node : le chevauchement claque,
 *    dérivée seconde × 70).
 * Un paramètre au repos qui le reste (gain d'une enceinte loin de la source)
 * n'est pas reprogrammé.
 * Un glissement qui n'a pas encore commencé (deux positions au même
 * `currentTime` : contexte suspendu, ou deux gestes dans un même bloc) est
 * retiré tel quel, et le nouveau part de sa valeur de départ.
 */
function glide(
  ctx: BaseAudioContext,
  kind: SourceKind,
  mode: ListeningMode,
  input: AudioNode,
  nodes: readonly AudioNode[],
  r: IRenderer,
  start: ISourcePosition,
): ISpatializer {
  const { params } = r;
  const count = params.length;
  const hold =
    count > 0 && typeof params[0]?.cancelAndHoldAtTime === "function";
  /** 1 : le paramètre est au repos (sa dernière courbe était constante). */
  const still = new Uint8Array(count).fill(1);
  let current = new Float32Array(count * MAX_POINTS);
  let spare = new Float32Array(count * MAX_POINTS);
  let position = start;
  r.write(start.azimuth, start.elevation, start.distance, current, 0);
  for (let k = 0; k < count; k++) {
    // `at` : `undefined` possible sous toutes les options du compilateur.
    const param = params.at(k);
    if (param !== undefined) param.value = current[k * MAX_POINTS] ?? 0;
  }
  // Le glissement en cours : d'où il part, quand, combien de temps, en combien de points.
  let fromAz = start.azimuth;
  let fromEl = start.elevation;
  let fromD = start.distance;
  let begin = Number.NEGATIVE_INFINITY;
  let span = 0;
  let points = 1;

  return {
    kind,
    mode,
    input,
    output: r.output,
    channels: r.channels,
    get position() {
      return position;
    },
    place(patch) {
      const now = ctx.currentTime;
      const u = span > 0 ? Math.min(1, Math.max(0, (now - begin) / span)) : 1;
      // D'où l'on part : la place de l'instant, en plein glissement ou arrivée.
      const az0 =
        u >= 1
          ? position.azimuth
          : fromAz + normalizeAzimuth(position.azimuth - fromAz) * u;
      const el0 =
        u >= 1
          ? position.elevation
          : fromEl + (position.elevation - fromEl) * u;
      const d0 =
        u >= 1 ? position.distance : fromD + (position.distance - fromD) * u;
      const target = nextPosition(position, patch);
      const dAz = normalizeAzimuth(target.azimuth - az0);
      const dEl = target.elevation - el0;
      const dD = target.distance - d0;
      const turn = Math.abs(dAz) + (r.elevation ? Math.abs(dEl) : 0);
      const duration = Math.max(SPATIAL_GLIDE_S, turn / SPATIAL_SPEED_DEG_S);
      const n = Math.min(
        MAX_POINTS,
        Math.max(
          Math.round(duration / GLIDE_STEP_S),
          Math.ceil(turn / GLIDE_STEP_DEG),
        ) + 1,
      );
      const next = spare;
      for (let i = 0; i < n; i++) {
        const v = i / (n - 1);
        r.write(az0 + dAz * v, el0 + dEl * v, d0 + dD * v, next, i);
      }
      // Le premier point est la valeur que le moteur REND à cet instant :
      // entre deux points, il suit une droite, pas la géométrie.
      if (u < 1)
        for (let k = 0; k < count; k++)
          next[k * MAX_POINTS] = along(current, k * MAX_POINTS, points, u);
      // Tout est calculé : on programme.
      const pending = now <= begin;
      for (let k = 0; k < count; k++) {
        const param = params.at(k);
        if (param === undefined) continue;
        const base = k * MAX_POINTS;
        // Un paramètre au repos qui le reste n'est pas reprogrammé : sur un
        // pas de 2° en 7.1, 10 gains sur 14 restent à 0 (relu par Fable).
        const v = next[base] ?? 0;
        let constant = true;
        for (let i = 1; i < n && constant; i++) constant = next[base + i] === v;
        if (constant && (u >= 1 || still[k] === 1)) {
          still[k] = 1;
          continue;
        }
        still[k] = constant ? 1 : 0;
        if (pending) param.cancelScheduledValues(now);
        if (hold) {
          if (!pending) param.cancelAndHoldAtTime(now);
          param.setValueCurveAtTime(
            next.subarray(base, base + n),
            now,
            duration,
          );
        } else {
          if (!pending) param.cancelScheduledValues(now);
          param.setValueAtTime(next[base] ?? 0, now);
          for (let i = 1; i < n; i++)
            param.linearRampToValueAtTime(
              next[base + i] ?? 0,
              now + (duration * i) / (n - 1),
            );
        }
      }
      spare = current;
      current = next;
      fromAz = az0;
      fromEl = el0;
      fromD = d0;
      position = target;
      begin = now;
      span = duration;
      points = n;
    },
    disconnect() {
      for (const node of nodes) node.disconnect();
    },
  };
}

/** Ce que devient une tranche stéréo sur un ampli multicanal (D14). */
export type Diffusion = "front" | "matrix" | "all";

export interface IMatrixOptions {
  /** Niveau de l'ambiance dans chaque surround, en dB, −60 … 0. Défaut : −6 dB. */
  levelDb?: number;
  /** Retard vers les latéraux, en ms, 0 … 100. Défaut : 12 ms. */
  sideDelayMs?: number;
  /** Retard vers les arrières, en ms, 0 … 100. Défaut : 18 ms. */
  backDelayMs?: number;
  /** Coupure du passe-bas de l'ambiance, en Hz, 20 … Nyquist. Défaut : 7 kHz. */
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

/**
 * La diffusion d'une tranche STÉRÉO sur une disposition d'enceintes.
 *  - `front` : la stéréo, bit pour bit, sur la paire avant ; le reste nul.
 *    Ce n'est pas un traitement : permis à tout `kind`, `broadcast` compris.
 *  - `matrix` (`upmix`) : l'avant intact ; chaque surround reçoit l'ambiance
 *    `L − R`, filtrée, retardée (latéraux, arrières), à gauche en phase, à
 *    droite inversée. Un signal mono (L = R) n'y met RIEN : la voix chantée et
 *    la basse restent devant. Ni centre dérivé, ni LFE.
 *  - `all` (`upmix`) : L sur chaque enceinte de gauche, R sur chaque enceinte
 *    de droite, à puissance constante par côté.
 * Les enceintes dans l'axe (0°, 180°) ne sont ni à gauche ni à droite : rien
 * n'y va, hors de la paire avant. Les enceintes en hauteur non plus.
 */
export function createDiffusion(
  ctx: BaseAudioContext,
  kind: SourceKind,
  layout: SpeakerLayoutName | readonly ISpeaker[],
  diffusion: Diffusion,
  options: IMatrixOptions = {},
): IDiffusion {
  if (diffusion !== "front") assertAllowed(kind, "upmix");
  assertChannels({ mode: "speakers", layout }, ctx.destination.maxChannelCount);
  const levelDb = option(options.levelDb, -6, -60, 0, "levelDb");
  const sideDelayMs = option(options.sideDelayMs, 12, 0, 100, "sideDelayMs");
  const backDelayMs = option(options.backDelayMs, 18, 0, 100, "backDelayMs");
  const lowpassHz = option(
    options.lowpassHz,
    7_000,
    20,
    ctx.sampleRate / 2,
    "lowpassHz",
  );
  const speakers = resolveLayout(layout).filter(isPlaneSpeaker);
  const count = layoutChannels(layout);
  const [left, right] = frontPair(layout);
  const input = passage(ctx, 2);
  const split = ctx.createChannelSplitter(2);
  const merger = ctx.createChannelMerger(count);
  const nodes: AudioNode[] = [input, split, merger];
  input.connect(split);
  /** −1 à gauche, +1 à droite, 0 dans l'axe. */
  const side = (s: ISpeaker): number => {
    const az = normalizeAzimuth(s.azimuth);
    return az === 0 || az === 180 ? 0 : Math.sign(az);
  };

  if (diffusion === "all") {
    for (const [wanted, channel] of [
      [-1, 0],
      [1, 1],
    ] as const) {
      const targets = speakers.filter((s) => side(s) === wanted);
      const gain = 1 / Math.sqrt(targets.length);
      for (const s of targets) {
        const g = monoGain(ctx);
        g.gain.value = gain;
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
    lowpass.frequency.value = lowpassHz;
    const level = passage(ctx, 1);
    level.gain.value = dbToGain(levelDb);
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
      const az = Math.abs(normalizeAzimuth(s.azimuth));
      if (az <= FRONT_SECTOR || side(s) === 0) continue;
      const delay = delayOf(az <= SIDE_SECTOR ? sideDelayMs : backDelayMs);
      const polarity = passage(ctx, 1);
      polarity.gain.value = side(s) < 0 ? 1 : -1;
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
