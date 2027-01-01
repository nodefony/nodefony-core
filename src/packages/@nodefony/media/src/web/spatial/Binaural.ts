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
  isPlaneSpeaker,
  layoutChannels,
  resolveLayout,
  sphericalHarmonics,
} from "../../model/spatial";
import type {
  IBinauralFilters,
  ISpeaker,
  SpeakerLayoutName,
} from "../../model/spatial";

/** Le décodeur posé dans un graphe : 18 canaux en entrée, 2 en sortie. */
export interface IBinauralDecoder {
  /** Le bus casque : {@link HEADPHONE_BUS_CHANNELS} canaux, `discrete` ; son gain porte une rampe d'entrée. */
  readonly input: GainNode;
  /** Les deux oreilles. */
  readonly output: AudioNode;
  /** Débranche ses nœuds. */
  disconnect(): void;
}

/** Les enceintes virtuelles posées dans un graphe : N canaux en entrée, 2 en sortie. */
export interface IVirtualSpeakers {
  /** Les canaux de la disposition, `discrete` ; son gain porte une rampe d'entrée. */
  readonly input: GainNode;
  /** Les deux oreilles. */
  readonly output: AudioNode;
  /**
   * Le repli du LFE dans les deux oreilles : le `GainNode` qui mène le
   * canal LFE de la disposition, tel quel, à gauche et à droite. Posé au
   * premier appel seulement (gain 0), puis toujours le même ; `null` : la
   * disposition n'a pas de LFE.
   */
  lfe(): GainNode | null;
  /** Débranche ses nœuds. */
  disconnect(): void;
}

/** Un filtre absent (le jeu est vérifié : jamais lu). */
const NONE = new Float32Array(0);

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
  if (!Number.isFinite(f.sampleRate) || f.sampleRate <= 0)
    fail(`fréquence ${f.sampleRate}`);
  if (f.left.length !== k || f.right.length !== k)
    fail(`${k} filtres par oreille attendus`);
  if (taps === 0) fail("filtres vides");
  for (let i = 0; i < k; i++)
    if (f.left[i]?.length !== taps || f.right[i]?.length !== taps)
      fail("filtres de longueurs différentes");
  return taps;
}

/**
 * Des filtres de même longueur d'une fréquence à une autre, par interpolation
 * à bande limitée : sinc coupé sous la moitié de la plus basse des deux
 * fréquences, fenêtre de Hann sur ±{@link HALF} échantillons à cette
 * fréquence. Le gain est gardé : `h'[j] = r·ρ·Σ h[k]·sinc(ρ(j·r − k))`, `r`
 * le pas en échantillons d'origine, `ρ = min(1, 1/r)`.
 *
 * Le noyau ne dépend que de `j` et de `k` : calculé une fois par point, il
 * sert à tous les filtres. Ses deux facteurs restent séparés, pour garder
 * l'ordre des produits, donc chaque échantillon au bit près.
 */
function resample(
  filters: readonly Float32Array[],
  taps: number,
  from: number,
  to: number,
): Float32Array[] {
  const r = from / to;
  const rho = Math.min(1, 1 / r);
  const half = HALF / rho;
  const length = Math.ceil(taps / r);
  const out = filters.map(() => new Float32Array(length));
  const sinc = new Float64Array(Math.floor(2 * half) + 2);
  const hann = new Float64Array(sinc.length);
  for (let j = 0; j < length; j++) {
    const t = j * r;
    const lo = Math.max(0, Math.ceil(t - half));
    const n = Math.min(taps - 1, Math.floor(t + half)) - lo + 1;
    for (let i = 0; i < n; i++) {
      const u = t - (lo + i);
      const x = Math.PI * rho * u;
      sinc[i] = x === 0 ? 1 : Math.sin(x) / x;
      hann[i] = 0.5 + 0.5 * Math.cos((Math.PI * u) / half);
    }
    for (let f = 0; f < filters.length; f++) {
      const h = filters[f] ?? NONE;
      let s = 0;
      for (let i = 0; i < n; i++)
        s += (h[lo + i] ?? 0) * (sinc[i] ?? 0) * (hann[i] ?? 0);
      (out[f] ?? NONE)[j] = s * rho * r;
    }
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
  if (rate === filters.sampleRate) return filters;
  let byRate = resampled.get(filters);
  if (byRate === undefined)
    resampled.set(filters, (byRate = new Map<number, IBinauralFilters>()));
  let at = byRate.get(rate);
  if (at === undefined) {
    const taps = filters.left[0]?.length ?? 0;
    const count = filters.left.length;
    const all = resample(
      [...filters.left, ...filters.right],
      taps,
      filters.sampleRate,
      rate,
    );
    at = {
      order: filters.order,
      sampleRate: rate,
      left: all.slice(0, count),
      right: all.slice(count),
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
    const ir = ctx.createBuffer(2, taps, f.sampleRate);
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
 * Les ENCEINTES VIRTUELLES d'une disposition (ADR D25, décision 2) : le mix
 * des enceintes rendu au casque. Chaque canal est encodé à l'angle de son
 * enceinte dans le bus ambisonique de D22 (une matrice statique, N canaux →
 * (ordre + 1)²), que le décodeur fixe rend aux deux oreilles.
 *
 * La matrice et le décodeur sont linéaires et fixes : leur produit se calcule
 * UNE fois, ici — par enceinte et par oreille, `h = Σ Y_k(enceinte) · filtre_k`
 * (`Y_k` : {@link sphericalHarmonics}, AmbiX). Le graphe ne porte donc qu'UN
 * `ConvolverNode` stéréo par enceinte (5 en 5.1, 7 en 7.1) au lieu des gains
 * de la matrice suivis des 16 convolutions du décodeur : le même son (à
 * l'arrondi flottant près, tenu par un test contre la chaîne écrite en
 * entier), pour moins de calcul.
 *
 * Les enceintes sont celles du PLACEMENT ({@link isPlaneSpeaker}), à leur
 * azimut et à leur élévation déclarés (tables de la lib : ITU-R BS.775-4 et
 * BS.2051-3, système I). Le LFE est omis, comme dans la descente stéréo (Web
 * Audio §4.5, ITU-R BS.775-4 annexe 4) et dans la scène d'une tranche
 * multicanale au casque (D21) — sauf si l'on ouvre son repli (`lfe()`,
 * décision de l'auteur du 2026-12-22) : un seul gain, sans filtre, le même
 * signal aux deux oreilles. Une enceinte haute ne reçoit rien du placement
 * (D14), elle n'a donc pas de filtre.
 *
 * Entrée à N canaux `discrete` (ceux de la disposition), sortie à deux.
 * `SpatialError` `option` si le jeu de filtres est mal formé.
 */
export function createVirtualSpeakers(
  ctx: BaseAudioContext,
  filters: IBinauralFilters,
  layout: SpeakerLayoutName | readonly ISpeaker[],
): IVirtualSpeakers {
  checked(filters);
  const f = filtersAt(filters, ctx.sampleRate);
  const taps = f.left[0]?.length ?? 0;
  const k = (f.order + 1) ** 2;
  const count = layoutChannels(layout);
  const input = ctx.createGain();
  input.channelCount = count;
  input.channelCountMode = "explicit";
  input.channelInterpretation = "discrete";
  const split = ctx.createChannelSplitter(count);
  const output = ctx.createGain();
  output.channelCount = 2;
  output.channelCountMode = "explicit";
  input.connect(split);
  const nodes: AudioNode[] = [input, split, output];
  const y = new Float64Array(k);
  // Un tampon de travail par oreille, repris d'une enceinte à l'autre : le
  // `ConvolverNode` garde sa copie (`copyToChannel`).
  const left = new Float32Array(taps);
  const right = new Float32Array(taps);
  for (const s of resolveLayout(layout)) {
    if (!isPlaneSpeaker(s)) continue;
    sphericalHarmonics(f.order, s.azimuth, s.elevation ?? 0, y);
    left.fill(0);
    right.fill(0);
    for (let h = 0; h < k; h++) {
      const g = y[h] ?? 0;
      // À hauteur d'oreille, six harmoniques sur seize sont nulles.
      if (g === 0) continue;
      const l = f.left[h] ?? NONE;
      const r = f.right[h] ?? NONE;
      for (let i = 0; i < taps; i++) {
        left[i] = (left[i] ?? 0) + g * (l[i] ?? 0);
        right[i] = (right[i] ?? 0) + g * (r[i] ?? 0);
      }
    }
    const ir = ctx.createBuffer(2, taps, f.sampleRate);
    ir.copyToChannel(left, 0);
    ir.copyToChannel(right, 1);
    const conv = ctx.createConvolver();
    // Avant le tampon, comme le décodeur (attribut `normalize`).
    conv.normalize = false;
    conv.buffer = ir;
    split.connect(conv, s.channel).connect(output);
    nodes.push(conv);
  }
  let lfeChannel = -1;
  for (const s of resolveLayout(layout))
    if (s.lfe === true) lfeChannel = s.channel;
  let fold: GainNode | null = null;
  return {
    input,
    output,
    lfe() {
      if (fold !== null || lfeChannel < 0) return fold;
      // Mono vers la sortie à deux canaux (« speakers ») : le même signal à
      // gauche et à droite (Web Audio §4.5, 1 → 2).
      fold = ctx.createGain();
      fold.channelCount = 1;
      fold.channelCountMode = "explicit";
      fold.gain.value = 0;
      split.connect(fold, lfeChannel).connect(output);
      nodes.push(fold);
      return fold;
    },
    disconnect() {
      for (const n of nodes) n.disconnect();
    },
  };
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
