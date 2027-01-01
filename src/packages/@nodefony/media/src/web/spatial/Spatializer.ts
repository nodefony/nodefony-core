/**
 * Spatialisation — le RENDU (ADR `0034-media-contrat.md`, D14 ; nodefony-core#1098).
 * La géométrie (angles, VBAP, replis) vit dans `model/spatial.ts` ; ici, les
 * nœuds.
 *
 * Trois rendus, un par mode d'écoute DÉCLARÉ :
 *
 *   "stereo"   entrée ─ niveau ─ StereoPannerNode ─────────────────── 2 canaux
 *   "binaural" entrée ─ encodeur (16 gains par canal source) ─ bus de 18 canaux
 *              (2 directs + ambisonie d'ordre 3, D22) ─ [décodeur] ─ 2 canaux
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
  SIDE_SECTOR,
  SpatialError,
  assertChannels,
  distanceGain,
  frontPair,
  isPlaneSpeaker,
  layoutChannels,
  matrixSettings,
  nextPosition,
  normalizeAzimuth,
  resolveLayout,
  stereoPan,
  vbapPanner,
  AMBISONIC_ORDER,
  HEADPHONE_BUS_CHANNELS,
  HEADPHONE_DIRECT,
  sphericalHarmonics,
} from "../../model/spatial";
import { admDistance, bs2127Panner } from "../../model/bs2127";
import {
  DECORRELATION_DELAY,
  DECORRELATION_SIZE,
  decorrelationFilters,
} from "../../model/decorrelate";
import { decoderNodes } from "./Binaural";
import type {
  IBinauralFilters,
  Diffusion,
  IMatrixOptions,
  ISourcePosition,
  ISpeaker,
  ListeningMode,
  SpeakerLayoutName,
} from "../../model/spatial";
import type { SourceKind } from "../../model/types";
import { dbToGain } from "../../model/units";

/** Réglages de {@link createSpatializer}. */
export interface ISpatializerOptions {
  /** Canaux de la source : 1 (une voix) ou 2 (une stéréo). Défaut : 1. */
  readonly channels?: 1 | 2 | undefined;
  /** Position de départ (champs absents : devant, à la distance de référence). */
  readonly position?: Partial<ISourcePosition> | undefined;
  /** Largeur d'une source stéréo, en degrés, 0 … 180. Défaut : 60°. */
  readonly width?: number | undefined;
  /**
   * Une SCÈNE (ADR D21, points 5 et 10) : l'azimut nominal de chaque canal
   * d'une source multicanale, LFE exclu (remplace `channels` et `width`).
   * La place la fait tourner entière : chaque canal à son azimut plus celui
   * de la place. Rendue sur les enceintes (VBAP) et au casque — des
   * enceintes VIRTUELLES, une `music` comprise : ce sont des enceintes, pas
   * une source spatialisée ; la politique est celle de l'appelant (la
   * console, qui refuse la rotation d'un `broadcast`). Pas en stéréo : la
   * descente n'a pas d'angle (`SpatialError` `option`).
   */
  readonly azimuths?: readonly number[] | undefined;
  /**
   * Au casque, le décodeur binaural (D22) : la sortie est alors stéréo. Sans
   * lui, elle est le bus casque ({@link HEADPHONE_BUS_CHANNELS} canaux), à
   * décoder plus loin — une fois pour toutes les sources (la console).
   */
  readonly decoder?: IBinauralFilters | undefined;
  /**
   * Le chemin DIFFUS de l'ITU-R BS.2127 §7.4 (ADR D23 bis), sur une
   * disposition d'enceintes qui fait le tour : un filtre de décorrélation
   * par enceinte, le chemin direct retardé de {@link DECORRELATION_DELAY}
   * échantillons. La part diffuse est `position.diffuse` (0 … 1). Ignoré en
   * stéréo et au casque. Défaut : `false` (aucun filtre, aucun retard).
   */
  readonly diffuse?: boolean | undefined;
}

/**
 * Une source placée autour de l'auditeur, rendue pour UN mode d'écoute. Dans
 * une console, `IConsoleChannel.place` s'en charge.
 */
export interface ISpatializer {
  /** Le type de la source. */
  readonly kind: SourceKind;
  /** Le mode d'écoute servi : en changer, c'est en créer un autre. */
  readonly mode: ListeningMode;
  /** Où brancher la source. */
  readonly input: AudioNode;
  /**
   * 2 canaux (stéréo ; casque avec `decoder` ; musique au casque), le bus
   * casque sans `decoder` (18), ou ceux de la disposition (enceintes).
   */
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
  /**
   * `w`, `h` : l'étendue (D23), en degrés ; `f` : la part diffuse (D23 bis),
   * 0 … 1 ; ignorées d'un rendu qui ne les porte pas.
   */
  write(
    az: number,
    el: number,
    d: number,
    w: number,
    h: number,
    f: number,
    out: Float32Array,
    i: number,
  ): void;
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
    write(az, _el, d, _w, _h, _f, out, i) {
      out[i] = stereoPan(az);
      out[MAX_POINTS + i] = distanceGain(d);
    },
  };
}

/**
 * Casque (D22) : l'encodeur ambisonique — un gain par harmonique et par
 * canal source, vers les canaux ambisoniques du bus casque (après ses deux
 * directs). Un déplacement n'est qu'une rampe de gains : rien ne claque. La
 * distance est le gain `inverse` de la stéréo et des enceintes.
 */
function ambisonicRenderer(
  ctx: BaseAudioContext,
  split: AudioNode,
  nodes: AudioNode[],
  offsets: Float64Array,
): IRenderer {
  const k = (AMBISONIC_ORDER + 1) ** 2;
  const merger = ctx.createChannelMerger(HEADPHONE_BUS_CHANNELS);
  nodes.push(merger);
  const params: AudioParam[] = [];
  for (let c = 0; c < offsets.length; c++)
    for (let h = 0; h < k; h++) {
      const node = monoGain(ctx);
      split.connect(node, c).connect(merger, 0, HEADPHONE_DIRECT + h);
      nodes.push(node);
      params.push(node.gain);
    }
  const y = new Float64Array(k);
  return {
    output: merger,
    channels: HEADPHONE_BUS_CHANNELS,
    elevation: true,
    params,
    write(az, el, d, _w, _h, _f, out, i) {
      const g = distanceGain(d);
      for (let c = 0; c < offsets.length; c++) {
        sphericalHarmonics(AMBISONIC_ORDER, az + (offsets[c] ?? 0), el, y);
        for (let h = 0; h < k; h++)
          out[(c * k + h) * MAX_POINTS + i] = (y[h] ?? 0) * g;
      }
    },
  };
}

/**
 * Enceintes : un gain par enceinte de placement et par canal source. Sur une
 * couche qui fait le tour de l'auditeur (5.1, 7.1…), le rendu des objets de
 * l'ITU-R BS.2127-1 (D23) : l'élévation et l'étendue y comptent, et une
 * source à moins de la distance de référence s'élargit (§7.3.8.2.1) ; à
 * hauteur d'oreille, ponctuelle, c'est le VBAP à deux dimensions. Sinon
 * (une paire seule, un arc de 180° ou plus), le VBAP à deux dimensions de
 * D14, élévation et étendue ignorées.
 *
 * Avec `diffuse` (D23 bis, BS.2127 §7.4, sur une couche qui fait le tour) :
 * chaque gain se partage en `g·√(1 − f)` vers le chemin direct, retardé de
 * {@link DECORRELATION_DELAY} échantillons, et `g·√f` vers le chemin
 * diffus, où un `ConvolverNode` par enceinte applique son filtre de
 * décorrélation. Le rendu de référence somme le diffus de tous les objets
 * avant de filtrer ; le filtre étant linéaire, filtrer par tranche donne le
 * même signal, et la tranche garde son chemin dans la console (groupes,
 * mute, solo).
 */
function speakersRenderer(
  ctx: BaseAudioContext,
  split: AudioNode,
  nodes: AudioNode[],
  offsets: Float64Array,
  layout: SpeakerLayoutName | readonly ISpeaker[],
  withDiffuse: boolean,
): IRenderer {
  const speakers = resolveLayout(layout).filter(isPlaneSpeaker);
  const count = layoutChannels(layout);
  const merger = ctx.createChannelMerger(count);
  nodes.push(merger);
  const bs = bs2127Panner(layout);
  const diffuse = withDiffuse && bs !== null;
  /** La sortie : le direct seul, ou le direct retardé plus le diffus filtré. */
  let output: AudioNode = merger;
  let wet: ChannelMergerNode | null = null;
  if (diffuse) {
    const sum = ctx.createGain();
    sum.channelCount = count;
    sum.channelCountMode = "explicit";
    sum.channelInterpretation = "discrete";
    const delay = ctx.createDelay(1);
    delay.delayTime.value = DECORRELATION_DELAY / ctx.sampleRate;
    delay.channelCount = count;
    delay.channelCountMode = "explicit";
    delay.channelInterpretation = "discrete";
    merger.connect(delay).connect(sum);
    wet = ctx.createChannelMerger(count);
    const wetSplit = ctx.createChannelSplitter(count);
    const filtered = ctx.createChannelMerger(count);
    wet.connect(wetSplit);
    filtered.connect(sum);
    nodes.push(sum, delay, wet, wetSplit, filtered);
    const filters = decorrelationFilters(layout);
    for (const s of speakers) {
      const h = filters.find((x) => x.channel === s.channel)?.filter;
      if (h === undefined) continue;
      const buffer = ctx.createBuffer(1, DECORRELATION_SIZE, ctx.sampleRate);
      buffer.copyToChannel(Float32Array.from(h), 0);
      const conv = ctx.createConvolver();
      // La réponse est déjà à l'échelle (passe-tout, énergie 1) : aucune normalisation.
      conv.normalize = false;
      conv.buffer = buffer;
      conv.channelCount = 1;
      conv.channelCountMode = "explicit";
      wetSplit.connect(conv, s.channel).connect(filtered, 0, s.channel);
      nodes.push(conv);
    }
    output = sum;
  }
  const pan = bs === null ? vbapPanner(layout) : null;
  // Les gains de chaque canal source à la dernière géométrie écrite : tant
  // qu'elle ne change pas (la part diffuse seule glisse, une place répétée,
  // le premier point d'un glissement), ils ne se recalculent pas — avec une
  // étendue, c'est une somme sur la sphère de la BS.2127 (§7.3.8).
  const held = Array.from(offsets, () => new Float64Array(count));
  const geometry = new Float64Array(5).fill(Number.NaN);
  const channelOf = Int32Array.from(speakers, (s) => s.channel);
  const params: AudioParam[] = [];
  // Les gains directs d'abord (`c · n + k`), puis les diffus (`(C + c) · n + k`).
  for (const to of wet === null ? [merger] : [merger, wet])
    for (let c = 0; c < offsets.length; c++)
      for (const speaker of speakers) {
        const node = monoGain(ctx);
        split.connect(node, c).connect(to, 0, speaker.channel);
        nodes.push(node);
        params.push(node.gain);
      }
  const n = channelOf.length;
  const wetBase = offsets.length * n;
  return {
    output,
    channels: count,
    elevation: bs !== null,
    params,
    write(az, el, d, w, h, f, out, i) {
      const g = distanceGain(d);
      const moved =
        geometry[0] !== az ||
        geometry[1] !== el ||
        geometry[2] !== d ||
        geometry[3] !== w ||
        geometry[4] !== h;
      if (moved) {
        geometry[0] = az;
        geometry[1] = el;
        geometry[2] = d;
        geometry[3] = w;
        geometry[4] = h;
      }
      // La distance de l'ADM : 1 aux enceintes, ici la distance de référence.
      const r = admDistance(d);
      const ce = Math.cos(el * RAD) * r;
      const z = Math.sin(el * RAD) * r;
      for (let c = 0; c < offsets.length; c++) {
        // `at`, comme dans `glide` (options du compilateur).
        const gains = held.at(c);
        if (gains === undefined) continue;
        if (moved) {
          const a = (az + (offsets[c] ?? 0)) * RAD;
          if (bs !== null)
            bs.extent(Math.sin(a) * ce, Math.cos(a) * ce, z, w, h, gains);
          else pan?.(az + (offsets[c] ?? 0), gains);
        }
        if (!diffuse) {
          for (let k = 0; k < n; k++)
            out[(c * n + k) * MAX_POINTS + i] =
              (gains[channelOf[k] ?? 0] ?? 0) * g;
          continue;
        }
        const dry = Math.sqrt(1 - f) * g;
        const damp = Math.sqrt(f) * g;
        for (let k = 0; k < n; k++) {
          const v = gains[channelOf[k] ?? 0] ?? 0;
          out[(c * n + k) * MAX_POINTS + i] = v * dry;
          out[(wetBase + c * n + k) * MAX_POINTS + i] = v * damp;
        }
      }
    },
  };
}

/**
 * Construit le placement d'UNE source dans le contexte reçu. Le mode est fixé
 * à la création : changer de mode, c'est reconstruire et fondre (la console
 * s'en charge), parce que le nombre de canaux de sortie change.
 *
 * Politique (D3, D14) : `"stereo"` exige `pan` ; `"speakers"` exige
 * `placement` ; `"binaural"` exige `spatial` — sauf pour une `music`, qui reste en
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
  const scene = options.azimuths;
  const sourceChannels = scene?.length ?? options.channels ?? 1;
  const width = option(options.width, DEFAULT_STEREO_WIDTH, 0, 180, "width");
  /** Une musique au casque se replie en balance stéréo ; une scène, non. */
  const render =
    mode.mode === "binaural" && kind !== "voice" && scene === undefined
      ? "stereo"
      : mode.mode;
  if (scene === undefined)
    assertAllowed(
      kind,
      render === "speakers"
        ? "placement"
        : render === "binaural"
          ? "spatial"
          : "pan",
    );
  else if (render === "stereo")
    throw new SpatialError("option", "une scène ne se place pas en stéréo");
  // Seule une disposition d'enceintes exige ses canaux : la stéréo et le
  // casque se replient en mono sur une sortie qui n'en a qu'un (le moteur
  // mélange, comme pour toute source stéréo).
  if (mode.mode === "speakers")
    assertChannels(mode, ctx.destination.maxChannelCount);

  const input = passage(ctx, sourceChannels);
  const nodes: AudioNode[] = [input];
  /** L'écart de chaque canal source à l'azimut : 0, ou ∓ largeur/2. */
  const offsets =
    scene !== undefined
      ? Float64Array.from(scene)
      : sourceChannels === 1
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
        ? speakersRenderer(
            ctx,
            split,
            nodes,
            offsets,
            mode.layout,
            options.diffuse === true,
          )
        : ambisonicRenderer(ctx, split, nodes, offsets);
  }
  // Le décodeur demandé, au casque seulement (une disposition d'enceintes
  // peut aussi avoir 18 canaux) : la sortie passe aux deux oreilles.
  if (render === "binaural" && options.decoder !== undefined) {
    const d = decoderNodes(ctx, options.decoder, nodes);
    renderer.output.connect(d.input);
    renderer = { ...renderer, output: d.output, channels: 2 };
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
 * pas de 15°).
 *
 * Un glissement n'est JAMAIS coupé : une place reçue pendant qu'il joue part
 * de son arrivée, à sa fin. Le glissement suivant, tant qu'il n'a pas
 * commencé, prend chaque nouvelle place (il est remplacé) ; trop près de son
 * départ, on n'y touche plus et la place suivante s'enfile derrière lui. La
 * dernière place demandée est donc toujours atteinte, au plus trois
 * glissements après (en pratique deux : 50 à 100 ms derrière le geste).
 * Les seuls événements posés sont des `setValueCurveAtTime` bout à bout, chacun
 * un échantillon après la fin du précédent, et le retrait du suivant avant
 * qu'il commence : `cancelScheduledValues` à son départ (spécification Web
 * Audio 1.1, § 1.6.2 : « Cancels all scheduled parameter changes with times
 * greater than or equal to cancelTime » ; la courbe d'avant, finie un
 * échantillon plus tôt, est hors de « [T0, T0 + TD] » et reste). Un retrait
 * à l'intérieur de la courbe ne suffit pas partout : `node-web-audio-api`
 * 2.2.0 ne retire que par instant de départ (mesuré).
 *
 * « Trop près » : le fil audio rend par rafales — jusqu'à `baseLatency`
 * (§ 1.2.2) d'un coup, plus un quantum (§ 1.1.1, `renderQuantumSize`) — et
 * `currentTime` avance d'autant PENDANT `place()`. Mesuré au banc Chrome 158
 * en `playback` (`baseLatency` 23 ms, `currentTime` qui saute de 1 024
 * échantillons) : avec un seul quantum de garde, un suivant déjà commencé
 * était retiré, la source revenait en arrière puis s'arrêtait 10 ms.
 *
 * Pourquoi pas `cancelAndHoldAtTime(maintenant)` puis une nouvelle courbe
 * (l'ancien chemin, permis par la norme : § 1.6.2 raccourcit la courbe coupée
 * à `t_c − t_3`, et « it's ok to schedule a value curve exactly at the time of
 * another event ») : Chromium pose la valeur tenue en `setValueAtTime` au
 * temps demandé, puis le fil audio la REPOUSSE à son propre instant
 * (`ClampNewEventsToCurrentTime`, `audio_param_handler.cc`) quand il rendait
 * déjà ce quantum — elle passe alors DANS la nouvelle courbe, qui se fige
 * jusqu'à sa fin puis saute (D5 cassé), et le `cancelAndHoldAtTime` suivant,
 * qui ne voit plus la courbe, la laisse entière : la courbe d'après lève
 * `NotSupportedError` (§ 1.6.2 : « any events having a time strictly greater
 * than T, but strictly less than T + D »). Mesuré au banc Chrome 158
 * (`clientMediaSpatialChrome.test.ts`, une place par quantum) : au casque
 * en `playback`, 115 places refusées sur 332 ; en balance, 96 sauts (pire
 * 0,033) en `playback`, 16 en `interactive`. Une courbe et sa fin ne sont
 * jamais repoussées : ce chemin-ci, 0 refus et 0 saut. Reste, comme pour tout
 * chemin qui écrit pendant le rendu, le quantum figé quand le fil audio n'a
 * pas le verrou du paramètre (5 à 10 en 3 s en `playback`, 0 en
 * `interactive`).
 *
 * Chemin chaud (chaque `pointermove`) : un tampon réservé à la création
 * (`setValueCurveAtTime` en fait une copie, § 1.6.2) ; un paramètre que le
 * glissement laisse constant (gain d'une enceinte loin de la source) n'est
 * pas programmé.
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
  /** 1 : le paramètre a une courbe dans le glissement suivant (à retirer s'il change). */
  const queued = new Uint8Array(count);
  const next = new Float32Array(count * MAX_POINTS);
  /**
   * La courbe de chaque paramètre : une vue sur `next`, refaite seulement
   * quand le nombre de points change (presque jamais : 11 points sur tout
   * geste court) — un geste n'alloue rien. Le moteur copie la courbe
   * (§ 1.6.2) : la même vue resert.
   */
  const views: Float32Array[] = [];
  let viewPoints = 0;
  let position = start;
  r.write(
    start.azimuth,
    start.elevation,
    start.distance,
    start.width ?? 0,
    start.height ?? 0,
    start.diffuse ?? 0,
    next,
    0,
  );
  for (let k = 0; k < count; k++) {
    // `at` : `undefined` possible sous toutes les options du compilateur
    // (le core compile avec `noUncheckedIndexedAccess`).
    const param = params.at(k);
    if (param !== undefined) param.value = next[k * MAX_POINTS] ?? 0;
  }
  // La garde : une rafale du fil audio (`baseLatency`, absent d'un contexte
  // hors ligne) et un quantum (`renderQuantumSize`, 128 par défaut).
  const read = (key: string): number => {
    const v: unknown = Reflect.get(ctx, key);
    return typeof v === "number" ? v : 0;
  };
  const lead =
    (read("renderQuantumSize") || 128) / ctx.sampleRate + read("baseLatency");
  const sample = 1 / ctx.sampleRate;
  // Le dernier glissement programmé : d'où il part, l'instant demandé, son
  // départ au plus tard, sa durée.
  let fromAz = start.azimuth;
  let fromEl = start.elevation;
  let fromD = start.distance;
  let fromW = start.width ?? 0;
  let fromH = start.height ?? 0;
  let fromF = start.diffuse ?? 0;
  let asked = Number.NEGATIVE_INFINITY;
  let begin = Number.NEGATIVE_INFINITY;
  let span = 0;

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
      // Le dernier glissement n'a pas commencé, et le fil audio ne peut pas
      // l'atteindre pendant cet appel : on le remplace, il part d'où il
      // partait. Sinon, le nouveau part de son arrivée, à sa fin (ou tout de
      // suite).
      const replace = begin >= now + lead;
      if (!replace) {
        fromAz = position.azimuth;
        fromEl = position.elevation;
        fromD = position.distance;
        fromW = position.width ?? 0;
        fromH = position.height ?? 0;
        fromF = position.diffuse ?? 0;
      }
      const at = replace ? asked : Math.max(now, begin + span + sample);
      const target = nextPosition(position, patch);
      const dAz = normalizeAzimuth(target.azimuth - fromAz);
      const dEl = target.elevation - fromEl;
      const dD = target.distance - fromD;
      const dW = (target.width ?? 0) - fromW;
      const dH = (target.height ?? 0) - fromH;
      const dF = (target.diffuse ?? 0) - fromF;
      const turn = Math.abs(dAz) + (r.elevation ? Math.abs(dEl) : 0);
      const duration = Math.max(SPATIAL_GLIDE_S, turn / SPATIAL_SPEED_DEG_S);
      const n = Math.min(
        MAX_POINTS,
        Math.max(
          Math.round(duration / GLIDE_STEP_S),
          Math.ceil(turn / GLIDE_STEP_DEG),
        ) + 1,
      );
      for (let i = 0; i < n; i++) {
        const v = i / (n - 1);
        r.write(
          fromAz + dAz * v,
          fromEl + dEl * v,
          fromD + dD * v,
          fromW + dW * v,
          fromH + dH * v,
          fromF + dF * v,
          next,
          i,
        );
      }
      if (n !== viewPoints) {
        for (let k = 0; k < count; k++)
          views[k] = next.subarray(k * MAX_POINTS, k * MAX_POINTS + n);
        viewPoints = n;
      }
      // Tout est calculé : on programme.
      for (let k = 0; k < count; k++) {
        // `at`, comme plus haut ; son coût est noyé dans celui de
        // `setValueCurveAtTime` (mesuré au banc Chrome : 280 µs par geste
        // pour une scène 7.1, 112 paramètres).
        const param = params.at(k);
        const curve = views.at(k);
        if (param === undefined || curve === undefined) continue;
        if (replace && queued[k] === 1) param.cancelScheduledValues(asked);
        const base = k * MAX_POINTS;
        // Constant : le paramètre est déjà à cette valeur au départ du
        // glissement (sa courbe précédente y finit) — rien à programmer. Sur
        // un pas de 2° en 7.1, 10 gains sur 14 restent à 0 (relu par Fable).
        const v = next[base] ?? 0;
        let constant = true;
        for (let i = 1; i < n && constant; i++) constant = next[base + i] === v;
        queued[k] = constant ? 0 : 1;
        if (!constant) param.setValueCurveAtTime(curve, at, duration);
      }
      position = target;
      // Le moteur avance le départ d'une courbe posée dans son passé
      // (§ 1.6.2, « clamped to currentTime ») : la borne haute la couvre.
      asked = at;
      begin = Math.max(at, ctx.currentTime);
      span = duration;
    },
    disconnect() {
      for (const node of nodes) node.disconnect();
    },
  };
}

/** Les types de la diffusion vivent dans le modèle (la console les nomme sans tirer le rendu). */
export type { Diffusion, IMatrixOptions } from "../../model/spatial";

/** Une stéréo diffusée sur plusieurs enceintes ({@link createDiffusion}). */
export interface IDiffusion {
  /** Le type de la source. */
  readonly kind: SourceKind;
  /** Avant seul, ambiance, ou copie partout. */
  readonly diffusion: Diffusion;
  /** Entrée stéréo. */
  readonly input: AudioNode;
  /** Les canaux de la disposition. */
  readonly output: AudioNode;
  /** Canaux de {@link IDiffusion.output}. */
  readonly channels: number;
  /** Débranche ses nœuds ; le câble amont et le fondu restent à l'appelant. */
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
  const { levelDb, sideDelayMs, backDelayMs, lowpassHz } = matrixSettings(
    options,
    ctx.sampleRate,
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
