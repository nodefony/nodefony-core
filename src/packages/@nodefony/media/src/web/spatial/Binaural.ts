/**
 * Le rendu binaural (ADR `0034-media-contrat.md`, D22) : au casque, toute source
 * placée s'encode sur un bus ambisonique d'ordre 3 (16 canaux, AmbiX) que
 * suivent deux canaux directs — une stéréo non placée — et UN décodeur fixe
 * rend les deux oreilles : un `ConvolverNode` par canal ambisonique (entrée
 * mono, réponse stéréo : gauche et droite), les directs passant tels quels.
 *
 * Pourquoi ce chemin et pas le `PannerNode` HRTF : ses déplacements claquent
 * (veille binaurale du 2026-12-19 ; mesuré : dérivée seconde × 28 à 30
 * sur un glissé), il s'arrête à −45° d'élévation, et chaque source paie ses
 * filtres. Ici un déplacement n'est qu'une rampe de gains (× 1,000, mesuré
 * dans Node et Chrome) et les filtres se paient une fois (D22, étape 1).
 *
 * Les filtres sont des DONNÉES : `media/web/spatial/ku100` porte ceux de la
 * tête KU100 de SADIE II ; tout {@link IBinauralFilters} les remplace.
 */
import {
  AMBISONIC_ORDER,
  HEADPHONE_BUS_CHANNELS,
  HEADPHONE_DIRECT,
  SpatialError,
} from "../../model/spatial";
import type { IBinauralFilters } from "../../model/spatial";

/** Le décodeur posé dans un graphe : 18 canaux en entrée, 2 en sortie. */
export interface IBinauralDecoder {
  /** Le bus casque : {@link HEADPHONE_BUS_CHANNELS} canaux, `discrete` ; son gain porte une rampe d'entrée. */
  readonly input: GainNode;
  /** Les deux oreilles. */
  readonly output: AudioNode;
  disconnect(): void;
}

/** Demi-largeur du noyau de rééchantillonnage, en échantillons à la plus basse fréquence. */
const HALF = 16;
/** Filtres déjà rééchantillonnés, par jeu et par fréquence : calculés une fois. */
const resampled = new WeakMap<
  IBinauralFilters,
  Map<number, IBinauralFilters>
>();

/** Vérifie un jeu de filtres ; `SpatialError` `option` sinon. */
function checked(f: IBinauralFilters): number {
  const k = (f.order + 1) ** 2;
  const taps = f.left[0]?.length ?? 0;
  const fail = (why: string): never => {
    throw new SpatialError("option", `décodeur binaural : ${why}`);
  };
  if (!Number.isInteger(f.order) || f.order < 1 || f.order > AMBISONIC_ORDER)
    fail(`ordre hors de [1, ${AMBISONIC_ORDER}] : ${f.order}`);
  if (!Number.isFinite(f.rate) || f.rate <= 0) fail(`fréquence ${f.rate}`);
  if (f.left.length !== k || f.right.length !== k)
    fail(`${k} filtres par oreille attendus`);
  if (taps === 0) fail("filtres vides");
  for (let i = 0; i < k; i++)
    if (f.left[i]?.length !== taps || f.right[i]?.length !== taps)
      fail("filtres de longueurs différentes");
  return taps;
}

/**
 * Un filtre d'une fréquence à une autre, par interpolation à bande limitée :
 * sinc coupé sous la moitié de la plus basse des deux fréquences, fenêtre de
 * Hann sur ±{@link HALF} échantillons à cette fréquence. Le gain est gardé :
 * `h'[j] = r·ρ·Σ h[k]·sinc(ρ(j·r − k))`, `r` le pas en échantillons
 * d'origine, `ρ = min(1, 1/r)`.
 */
function resample(h: Float32Array, from: number, to: number): Float32Array {
  const r = from / to;
  const rho = Math.min(1, 1 / r);
  const half = HALF / rho;
  const out = new Float32Array(Math.ceil(h.length / r));
  for (let j = 0; j < out.length; j++) {
    const t = j * r;
    let s = 0;
    const hi = Math.min(h.length - 1, Math.floor(t + half));
    for (let k = Math.max(0, Math.ceil(t - half)); k <= hi; k++) {
      const u = t - k;
      const x = Math.PI * rho * u;
      s +=
        (h[k] ?? 0) *
        (x === 0 ? 1 : Math.sin(x) / x) *
        (0.5 + 0.5 * Math.cos((Math.PI * u) / half));
    }
    out[j] = s * rho * r;
  }
  return out;
}

/**
 * Le jeu de filtres à la fréquence `rate` : lui-même, ou sa copie
 * rééchantillonnée (calculée une fois par jeu et par fréquence). Vérifie le
 * jeu (`SpatialError` `option`).
 */
export function binauralFiltersAt(
  filters: IBinauralFilters,
  rate: number,
): IBinauralFilters {
  checked(filters);
  return filtersAt(filters, rate);
}

/** {@link binauralFiltersAt} sur un jeu déjà vérifié. */
function filtersAt(filters: IBinauralFilters, rate: number): IBinauralFilters {
  if (rate === filters.rate) return filters;
  let byRate = resampled.get(filters);
  if (byRate === undefined)
    resampled.set(filters, (byRate = new Map<number, IBinauralFilters>()));
  let at = byRate.get(rate);
  if (at === undefined) {
    const to = (h: Float32Array): Float32Array =>
      resample(h, filters.rate, rate);
    at = {
      order: filters.order,
      rate,
      left: filters.left.map(to),
      right: filters.right.map(to),
    };
    byRate.set(rate, at);
  }
  return at;
}

/**
 * Pose le décodeur dans `nodes` (que l'appelant débranche) : entrée à
 * {@link HEADPHONE_BUS_CHANNELS} canaux `discrete`, sortie à deux. Un
 * décodeur d'ordre N ne lit que les (N + 1)² premiers canaux ambisoniques.
 * Le jeu est vérifié une fois ; une copie rééchantillonnée vient du cache.
 *
 * @internal Le rendu de la lib (`createSpatializer`) ; l'API publique est
 *   {@link createBinauralDecoder}.
 */
export function decoderNodes(
  ctx: BaseAudioContext,
  filters: IBinauralFilters,
  nodes: AudioNode[],
): { input: GainNode; output: AudioNode } {
  checked(filters);
  const f = filtersAt(filters, ctx.sampleRate);
  const taps = f.left[0]?.length ?? 0;
  const input = ctx.createGain();
  input.channelCount = HEADPHONE_BUS_CHANNELS;
  input.channelCountMode = "explicit";
  input.channelInterpretation = "discrete";
  const split = ctx.createChannelSplitter(HEADPHONE_BUS_CHANNELS);
  const output = ctx.createGain();
  output.channelCount = 2;
  output.channelCountMode = "explicit";
  const direct = ctx.createChannelMerger(2);
  input.connect(split);
  split.connect(direct, 0, 0);
  split.connect(direct, 1, 1);
  direct.connect(output);
  nodes.push(input, split, direct, output);
  f.left.forEach((left, k) => {
    const ir = ctx.createBuffer(2, taps, f.rate);
    ir.getChannelData(0).set(left);
    ir.getChannelData(1).set(f.right[k] ?? left);
    const conv = ctx.createConvolver();
    // Avant le tampon : `normalize` s'applique quand `buffer` est affecté
    // (spécification Web Audio, `ConvolverNode`, attribut `normalize`).
    conv.normalize = false;
    conv.buffer = ir;
    split.connect(conv, HEADPHONE_DIRECT + k).connect(output);
    nodes.push(conv);
  });
  return { input, output };
}

/**
 * Le décodeur binaural d'un bus casque, à poser une fois, à la sortie (la
 * console le pose derrière son master). `SpatialError` `option` si le jeu
 * de filtres est mal formé.
 */
export function createBinauralDecoder(
  ctx: BaseAudioContext,
  filters: IBinauralFilters,
): IBinauralDecoder {
  const nodes: AudioNode[] = [];
  const { input, output } = decoderNodes(ctx, filters, nodes);
  return {
    input,
    output,
    disconnect() {
      for (const n of nodes) n.disconnect();
    },
  };
}
