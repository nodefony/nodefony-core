/**
 * Lecture d'en-têtes H.264 (ISO/IEC 14496-10) — sans décoder une image :
 * SPS, PPS et en-tête de tranche jusqu'au marquage des images de référence.
 *
 * Sert à repérer les « bons » points d'entrée d'un enregistrement de
 * diffusion (cf {@link isCleanEntry}) et au réassemblage PAFF (`paff`).
 *
 * Les numéros de paragraphe (§) renvoient à ISO/IEC 14496-10 (= UIT-T H.264).
 *
 * Module pur : des octets en entrée, des valeurs en sortie.
 */

/**
 * Lecteur de bits d'un NAL : saute l'octet de prévention d'émulation
 * (`emulation_prevention_three_byte`, le `03` de `00 00 03` — §7.3.1, §7.4.1)
 * et lit les codes Exp-Golomb (§9.1).
 *
 * @param data - le tampon qui contient le NAL
 * @param from - rang du premier octet à lire (après l'octet d'en-tête du NAL)
 * @param to - rang qui suit le dernier octet
 */
export class NalBitReader {
  readonly #data: Uint8Array;
  #byte: number;
  readonly #end: number;
  #bit = 0;
  #zeros = 0;

  constructor(data: Uint8Array, from: number, to: number) {
    this.#data = data;
    this.#byte = from;
    this.#end = to;
  }

  /**
   * u(1).
   *
   * @throws RangeError au-delà de la fin du NAL
   */
  bit(): number {
    if (this.#byte >= this.#end) throw new RangeError("fin du NAL");
    const value = ((this.#data[this.#byte] ?? 0) >> (7 - this.#bit)) & 1;
    if (++this.#bit === 8) {
      this.#bit = 0;
      this.#zeros = this.#data[this.#byte] === 0 ? this.#zeros + 1 : 0;
      this.#byte++;
      if (this.#zeros >= 2 && this.#data[this.#byte] === 3) {
        this.#byte++;
        this.#zeros = 0;
      }
    }
    return value;
  }

  /** Position du prochain bit, en bits depuis le début du tampon. */
  get position(): number {
    return this.#byte * 8 + this.#bit;
  }

  /** u(n), poids fort d'abord. */
  bits(n: number): number {
    let v = 0;
    for (let i = 0; i < n; i++) v = v * 2 + this.bit();
    return v;
  }

  /** ue(v). */
  ue(): number {
    let zeros = 0;
    while (this.bit() === 0) if (++zeros > 31) throw new RangeError("ue(v)");
    return 2 ** zeros - 1 + this.bits(zeros);
  }

  /** se(v). */
  se(): number {
    const k = this.ue();
    return k % 2 === 1 ? (k + 1) / 2 : -k / 2;
  }
}

/** Profils dont le SPS porte `chroma_format_idc` et la suite (§7.3.2.1.1). */
const HIGH_PROFILES = new Set([
  100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135,
]);

/** Ce que l'en-tête de tranche réclame du SPS (§7.3.2.1.1). */
export interface ISps {
  /** `seq_parameter_set_id`. */
  id: number;
  /**
   * `ChromaArrayType` (§7.4.2.1.1) : `chroma_format_idc`, ou 0 quand les
   * plans de couleur sont codés à part (`separate_colour_plane_flag`).
   */
  chromaArrayType: number;
  /** `separate_colour_plane_flag` : 2 bits de plus dans l'en-tête de tranche. */
  separateColourPlane: boolean;
  /** `log2_max_frame_num_minus4 + 4` : largeur de `frame_num`. */
  frameNumBits: number;
  /** `pic_order_cnt_type` ; 0 : `pic_order_cnt_lsb` est dans la tranche. */
  pocType: number;
  /** `log2_max_pic_order_cnt_lsb_minus4 + 4` (0 si `pocType !== 0`). */
  pocBits: number;
  /** `delta_pic_order_always_zero_flag` (`pocType === 1`). */
  deltaPocAlwaysZero: boolean;
  /** `max_num_ref_frames`. */
  maxRefFrames: number;
  /**
   * `frame_mbs_only_flag` : flux progressif. `false` : des images peuvent
   * être codées en trames séparées (PAFF) ou en macroblocs adaptatifs (MBAFF).
   */
  frameMbsOnly: boolean;
}

/** Ce que l'en-tête de tranche réclame du PPS (§7.3.2.2). */
export interface IPps {
  /** `pic_parameter_set_id`. */
  id: number;
  /** `seq_parameter_set_id` : le SPS auquel ce PPS se rattache. */
  spsId: number;
  /** `bottom_field_pic_order_in_frame_present_flag`. */
  bottomFieldPocPresent: boolean;
  /** `num_ref_idx_l0_default_active_minus1 + 1`. */
  refIdxL0: number;
  /** `num_ref_idx_l1_default_active_minus1 + 1`. */
  refIdxL1: number;
  /** `weighted_pred_flag`. */
  weightedPred: boolean;
  /** `weighted_bipred_idc` (0 à 2). */
  weightedBipred: number;
  /** `redundant_pic_cnt_present_flag`. */
  redundantPicCnt: boolean;
}

/** Saute une matrice de quantification (§7.3.2.1.1.1). */
function skipScalingList(r: NalBitReader, size: number): void {
  let last = 8;
  let next = 8;
  for (let j = 0; j < size; j++) {
    if (next !== 0) next = (last + r.se() + 256) % 256;
    last = next === 0 ? last : next;
  }
}

/**
 * Une valeur lue dans le flux, refusée au-delà de la borne que la norme lui
 * donne : un SPS vient de l'extérieur, et ses champs servent ensuite de
 * largeurs de lecture et de bornes de boucle.
 */
function within(value: number, max: number, name: string): number {
  if (value > max) throw new RangeError(`${name} hors norme`);
  return value;
}

/**
 * Lit un SPS jusqu'à `frame_mbs_only_flag` (le NAL complet, octet d'en-tête
 * compris).
 *
 * @throws RangeError si le NAL est tronqué, ou si un champ sort des bornes de
 *   la norme (§7.4.2.1.1 : `log2_max_frame_num_minus4` et
 *   `log2_max_pic_order_cnt_lsb_minus4` de 0 à 12, `pic_order_cnt_type` de 0
 *   à 2, `num_ref_frames_in_pic_order_cnt_cycle` de 0 à 255,
 *   `max_num_ref_frames` de 0 à 16)
 */
export function readSps(nal: Uint8Array): ISps {
  const r = new NalBitReader(nal, 1, nal.length);
  const profile = r.bits(8);
  r.bits(16); // contraintes, niveau
  const id = r.ue();
  let chromaFormat = 1;
  let separateColourPlane = false;
  if (HIGH_PROFILES.has(profile)) {
    chromaFormat = r.ue();
    if (chromaFormat === 3) separateColourPlane = r.bit() === 1;
    r.ue(); // bit_depth_luma_minus8
    r.ue(); // bit_depth_chroma_minus8
    r.bit(); // qpprime_y_zero_transform_bypass_flag
    if (r.bit() === 1) {
      for (let i = 0; i < (chromaFormat === 3 ? 12 : 8); i++)
        if (r.bit() === 1) skipScalingList(r, i < 6 ? 16 : 64);
    }
  }
  const frameNumBits = within(r.ue(), 12, "log2_max_frame_num_minus4") + 4;
  const pocType = within(r.ue(), 2, "pic_order_cnt_type");
  let pocBits = 0;
  let deltaPocAlwaysZero = false;
  if (pocType === 0)
    pocBits = within(r.ue(), 12, "log2_max_pic_order_cnt_lsb_minus4") + 4;
  else if (pocType === 1) {
    deltaPocAlwaysZero = r.bit() === 1;
    r.se();
    r.se();
    const cycle = within(r.ue(), 255, "num_ref_frames_in_pic_order_cnt_cycle");
    for (let i = 0; i < cycle; i++) r.se();
  }
  const maxRefFrames = within(r.ue(), 16, "max_num_ref_frames");
  r.bit(); // gaps_in_frame_num_value_allowed_flag
  r.ue(); // pic_width_in_mbs_minus1
  r.ue(); // pic_height_in_map_units_minus1
  const frameMbsOnly = r.bit() === 1;
  return {
    id,
    maxRefFrames,
    chromaArrayType: separateColourPlane ? 0 : chromaFormat,
    separateColourPlane,
    frameNumBits,
    pocType,
    pocBits,
    deltaPocAlwaysZero,
    frameMbsOnly,
  };
}

/**
 * Lit un PPS (le NAL complet) jusqu'à `redundant_pic_cnt_present_flag`.
 * Groupes de tranches (FMO, `num_slice_groups_minus1 > 0`) : refusés — la
 * diffusion ne s'en sert pas, et leur description resterait à traverser.
 *
 * @throws RangeError si le NAL est tronqué ou porte des groupes de tranches
 */
export function readPps(nal: Uint8Array): IPps {
  const r = new NalBitReader(nal, 1, nal.length);
  const id = r.ue();
  const spsId = r.ue();
  r.bit(); // entropy_coding_mode_flag
  const bottomFieldPocPresent = r.bit() === 1;
  if (r.ue() !== 0) throw new RangeError("FMO non pris en charge");
  const refIdxL0 = r.ue() + 1;
  const refIdxL1 = r.ue() + 1;
  const weightedPred = r.bit() === 1;
  const weightedBipred = r.bits(2);
  r.se(); // pic_init_qp_minus26
  r.se(); // pic_init_qs_minus26
  r.se(); // chroma_qp_index_offset
  r.bit(); // deblocking_filter_control_present_flag
  r.bit(); // constrained_intra_pred_flag
  const redundantPicCnt = r.bit() === 1;
  return {
    id,
    spsId,
    bottomFieldPocPresent,
    refIdxL0,
    refIdxL1,
    weightedPred,
    weightedBipred,
    redundantPicCnt,
  };
}

/** Types de tranche (`slice_type` modulo 5, §7.4.3, tableau 7-6). */
const P = 0;
const B = 1;
const I = 2;
const SP = 3;
const SI = 4;

/** Ce qu'un en-tête de tranche dit du marquage des références. */
export interface ISliceMarking {
  /** Type de tranche modulo 5 : 0 P, 1 B, 2 I, 3 SP, 4 SI. */
  sliceType: number;
  /** `first_mb_in_slice` : 0 pour la 1re tranche d'une image. */
  firstMb: number;
  /** `frame_num`. */
  frameNum: number;
  /** Image codée en trame (`field_pic_flag`). */
  field: boolean;
  /** Références actives des listes 0 et 1 (`num_ref_idx_lX_active`). */
  l0: number;
  l1: number;
  /**
   * Opérations MMCO (`memory_management_control_operation`, §7.3.3.3 et
   * §7.4.3.3) : vide
   * si l'image suit la fenêtre glissante, ou n'est pas une référence.
   */
  mmco: IMmco[];
}

/** Une opération MMCO, et sa place dans le NAL (en bits, octet d'en-tête compris). */
export interface IMmco {
  /** `memory_management_control_operation` (1 à 6). */
  op: number;
  /** Son premier opérande (0 pour l'opération 5, qui n'en a pas). */
  value: number;
  /** Premier bit de l'opération, et bit qui suit son dernier opérande. */
  from: number;
  to: number;
}

/** Saute `ref_pic_list_modification` d'une liste (§7.3.3.1). */
function skipListModification(r: NalBitReader): void {
  if (r.bit() === 0) return;
  for (let op = r.ue(); op !== 3; op = r.ue()) {
    if (op > 5) throw new RangeError("modification de liste invalide");
    r.ue();
  }
}

/** Saute `pred_weight_table` (§7.3.3.2). `bipred` : tranche B, deux listes. */
function skipWeights(
  r: NalBitReader,
  sps: ISps,
  l0: number,
  l1: number,
  bipred: boolean,
): void {
  r.ue(); // luma_log2_weight_denom
  if (sps.chromaArrayType !== 0) r.ue(); // chroma_log2_weight_denom
  const lists = bipred ? [l0, l1] : [l0];
  for (const n of lists) {
    for (let i = 0; i < n; i++) {
      if (r.bit() === 1) {
        r.se();
        r.se();
      }
      if (sps.chromaArrayType !== 0 && r.bit() === 1) {
        for (let j = 0; j < 2; j++) {
          r.se();
          r.se();
        }
      }
    }
  }
}

/**
 * Lit l'en-tête d'une tranche jusqu'au marquage des références (§7.3.3).
 *
 * @param nal - le NAL complet (type 1 ou 5)
 * @param pps - les PPS connus, par identifiant
 * @param sps - les SPS connus, par identifiant
 * @returns `null` si un paramètre manque (PPS ou SPS pas encore vus)
 */
export function readSliceMarking(
  nal: Uint8Array,
  pps: ReadonlyMap<number, IPps>,
  sps: ReadonlyMap<number, ISps>,
): ISliceMarking | null {
  const head = nal.at(0) ?? 0;
  const refIdc = (head >> 5) & 3;
  const idr = (head & 0x1f) === 5;
  const r = new NalBitReader(nal, 1, nal.length);
  const firstMb = r.ue();
  const sliceType = r.ue() % 5;
  const p = pps.get(r.ue());
  const s = p === undefined ? undefined : sps.get(p.spsId);
  if (p === undefined || s === undefined) return null;
  if (s.separateColourPlane) r.bits(2);
  const frameNum = r.bits(s.frameNumBits);
  let field = false;
  if (!s.frameMbsOnly) {
    field = r.bit() === 1;
    if (field) r.bit(); // bottom_field_flag
  }
  if (idr) r.ue(); // idr_pic_id
  if (s.pocType === 0) {
    r.bits(s.pocBits);
    if (p.bottomFieldPocPresent && !field) r.se();
  } else if (s.pocType === 1 && !s.deltaPocAlwaysZero) {
    r.se();
    if (p.bottomFieldPocPresent && !field) r.se();
  }
  if (p.redundantPicCnt) r.ue();
  if (sliceType === B) r.bit(); // direct_spatial_mv_pred_flag
  let l0 = p.refIdxL0;
  let l1 = p.refIdxL1;
  if (sliceType === P || sliceType === SP || sliceType === B) {
    if (r.bit() === 1) {
      l0 = r.ue() + 1;
      if (sliceType === B) l1 = r.ue() + 1;
    }
  }
  if (sliceType !== I && sliceType !== SI) {
    skipListModification(r);
    if (sliceType === B) skipListModification(r);
  }
  if (
    (p.weightedPred && (sliceType === P || sliceType === SP)) ||
    (p.weightedBipred === 1 && sliceType === B)
  ) {
    skipWeights(r, s, l0, l1, sliceType === B);
  }
  const mmco: IMmco[] = [];
  if (refIdc !== 0) {
    if (idr) r.bits(2);
    else if (r.bit() === 1) {
      for (;;) {
        const from = r.position;
        const op = r.ue();
        if (op === 0) break;
        if (op > 6) throw new RangeError("MMCO invalide");
        // 1, 3 : difference_of_pic_nums_minus1 ; 2 : long_term_pic_num ;
        // 3, 6 : long_term_frame_idx ; 4 : max_long_term_frame_idx_plus1.
        const value = op === 5 ? 0 : r.ue();
        if (op === 3) r.ue();
        mmco.push({ op, value, from, to: r.position });
        if (mmco.length > 64) throw new RangeError("MMCO sans fin");
      }
    }
  }
  return { sliceType, firstMb, frameNum, field, l0, l1, mmco };
}

/** Une unité NAL trouvée dans un flux d'octets (annexe B). */
export interface INal {
  /** `nal_unit_type` (1 tranche, 5 tranche IDR, 7 SPS, 8 PPS…, tableau 7-1). */
  type: number;
  /** Le NAL, octet d'en-tête compris ; une vue sur le flux d'origine, sans copie. */
  data: Uint8Array;
}

/**
 * Découpe un flux d'octets (annexe B, préfixe `00 00 01`) en NAL, octet
 * d'en-tête compris. Les `data` sont des vues sur `stream`.
 */
export function splitNals(stream: Uint8Array): INal[] {
  const starts: number[] = [];
  // `j` regarde le dernier octet d'un code `00 00 01` possible. Un octet > 1
  // ne peut être ni ce `01` ni l'un des deux zéros qui le précèdent : le code
  // suivant possible finit 3 octets plus loin. Même pas après un `01` (trouvé
  // ou non). Seul un zéro oblige à avancer d'un octet. ×5,5 sur un flux réel,
  // et ×3 dans le pire cas (tout à `01`), là où `indexOf(1)` perdait ×16.
  for (let j = 2; j < stream.length;) {
    const b = stream[j] ?? 0;
    if (b > 1) j += 3;
    else if (b === 1) {
      if (stream[j - 1] === 0 && stream[j - 2] === 0) starts.push(j + 1);
      j += 3;
    } else j += 1;
  }
  return starts.map((from, k) => {
    let to = starts[k + 1] ?? stream.length + 3;
    to -= 3;
    // Le zéro de tête d'un code de début sur 4 octets n'appartient pas au NAL.
    while (to > from && stream[to - 1] === 0) to--;
    const data = stream.subarray(from, to);
    return { type: (data.at(0) ?? 0) & 0x1f, data };
  });
}

/** Bits à réécrire dans un NAL : `[from, from + bits.length)`, en bits. */
export interface IBitPatch {
  /** Le NAL visé (la vue rendue par {@link splitNals}). */
  nal: Uint8Array;
  /** Rang du premier bit, octet d'en-tête du NAL compris. */
  from: number;
  /** Les nouveaux bits (0 ou 1), dans l'ordre du flux. */
  bits: number[];
}

/** Verdict sur un point d'entrée, et les réécritures qui le rendent lisible. */
export interface IEntryPlan {
  /** `true` : lisible (après réécriture) ; `false` : non ; `null` : groupe incomplet. */
  verdict: boolean | null;
  patches: IBitPatch[];
  /**
   * Tranches des images à retirer de l'entrée (la vue de chaque NAL) : des
   * images qui ne servent de référence à aucune autre (`nal_ref_idc` 0) et
   * dont la liste de références dépasse les images présentes à l'entrée —
   * les images B de tête d'un GOP ouvert, qui visent le groupe précédent.
   */
  drops: Uint8Array[];
}

/**
 * Le code ue(v) de `v`, bit à bit.
 * @internal Exporté pour les tests ; hors de l'API publiée (`stripInternal`).
 */
export function ueBits(v: number): number[] {
  const x = v + 1;
  const n = Math.floor(Math.log2(x));
  const out: number[] = Array.from({ length: n }, () => 0);
  for (let i = n; i >= 0; i--) out.push(Math.floor(x / 2 ** i) % 2);
  return out;
}

/** MMCO 4 (`max_long_term_frame_idx_plus1`). */
const MMCO_LONG_TERM_MAX = 4;

/**
 * Des MMCO 4 qui tiennent `size` bits exactement : sans image à long terme,
 * elles ne changent rien à la mémoire du décodeur. Leur valeur
 * (`max_long_term_frame_idx_plus1`) reste entre 0 et `max_num_ref_frames`
 * (ISO/IEC 14496-10 §7.4.3.3, non vérifié ; ffmpeg `trace_headers` refuse
 * au-delà). Une seule opération quand elle suffit, sinon plusieurs, la dernière
 * à 0 (« aucune image à long terme », l'état d'un décodeur qui démarre) dès
 * qu'une opération de 6 bits entre dans la place.
 *
 * Une MMCO 1 tient en un nombre pair de bits (ue + ue), une MMCO 4 aussi :
 * 6 bits (valeur 0), 8 (valeur 1), 10 (valeur 3). 4 bits, ou 10 bits sous
 * `maxRef` 3, ne se comblent pas.
 * @internal Exporté pour les tests ; hors de l'API publiée (`stripInternal`).
 */
export function neutralMmco(size: number, maxRef: number): number[] | null {
  const over = size % 6;
  const values =
    over === 0 ? [] : over === 2 ? [1] : size === 10 ? [3] : [1, 1];
  if (values.some((v) => v > maxRef)) return null;
  const out = values.flatMap((v) =>
    ueBits(MMCO_LONG_TERM_MAX).concat(ueBits(v)),
  );
  while (out.length + 6 <= size) out.push(...ueBits(MMCO_LONG_TERM_MAX), 1);
  return out.length === size ? out : null;
}

/**
 * Les MMCO d'une image, réécrites sans celles de `drop` : les autres à
 * l'identique, puis une MMCO 4 qui reprend la place — même longueur en bits.
 * `null` si l'image porte des opérations à long terme (2, 3, 4, 6).
 */
function rewriteMmco(
  mmco: readonly IMmco[],
  drop: ReadonlySet<number>,
  maxRef: number,
): number[] | null {
  if (mmco.some((o) => o.op !== 1 && o.op !== 5)) return null;
  const kept: number[] = [];
  for (const [i, o] of mmco.entries()) {
    if (drop.has(i)) continue;
    kept.push(...ueBits(o.op));
    if (o.op !== 5) kept.push(...ueBits(o.value));
  }
  const size = (mmco.at(-1)?.to ?? 0) - (mmco.at(0)?.from ?? 0);
  const filler = neutralMmco(size - kept.length, maxRef);
  return filler === null ? null : [...kept, ...filler];
}

/** Même suite d'opérations (deux tranches d'une même image). */
const sameMmco = (a: readonly IMmco[], b: readonly IMmco[]) =>
  a.length === b.length &&
  a.every((o, i) => o.op === b.at(i)?.op && o.value === b.at(i)?.value);

/**
 * Le flux vidéo qui suit une image clé peut-il être décodé à partir d'elle ?
 *
 * Des encodeurs de diffusion font suivre certaines images I (non IDR) d'images de
 * référence qui RETIRENT des références antérieures à l'image I (MMCO 1) :
 * en lecture continue, elles existent ; après un déplacement, non — ffmpeg
 * s'en accommode (« mmco: unref short failure »), le décodeur de Chrome
 * refuse tout le flux (`PIPELINE_ERROR_DECODE`). Constaté sur un flux HD de
 * télévision numérique (1080i, MBAFF).
 *
 * On rejoue ce que fait le décodeur (ffmpeg, donc Chrome) à l'entrée : son
 * `prev_frame_num` vaut −1 après une remise à zéro, il comble le « trou »
 * jusqu'à l'image I par des images de remplacement (`frame_num` 0 à I−1),
 * dont la fenêtre glissante ne garde que les `max_num_ref_frames − 1`
 * dernières. Puis on suit les références, chaque MMCO devant viser une image
 * présente, jusqu'à ce que les images reçues remplissent la mémoire : plus rien
 * d'avant l'entrée ne peut alors être visé, ni dans ce groupe ni dans les
 * suivants. Vérifié sur un enregistrement
 * HD réel (194 points d'entrée) contre le verdict de ffmpeg, et sur 7 d'entre
 * eux contre celui de Chrome.
 *
 * @param nals - les NAL à partir de l'image clé (SPS et PPS compris)
 * @returns `true` si toutes les MMCO du groupe visent des images présentes ;
 *   `false` sinon ; `null` si les NAL s'arrêtent avant l'image clé suivante
 *   et avant que la mémoire soit remplie
 */
export function isCleanEntry(nals: readonly INal[]): boolean | null {
  return playEntry(nals, false).verdict;
}

/**
 * Comme {@link isCleanEntry}, mais les MMCO 1 qui visent des images absentes
 * n'arrêtent pas : elles sortent de la liste, dans chaque tranche de l'image,
 * et une MMCO 4 reprend leur place, à longueur égale (cf `rewriteMmco`).
 * Retirer une image qui n'existe pas ne change rien : le décodeur se retrouve
 * dans l'état où l'aurait mis ffmpeg, qui ignore l'ordre — et Chrome, qui le
 * refuse, décode.
 *
 * ⚠ Pour une ENTRÉE seulement : en lecture continue, l'image visée existe et
 * doit sortir.
 */
export function planEntry(nals: readonly INal[]): IEntryPlan {
  return playEntry(nals, true);
}

function playEntry(nals: readonly INal[], patch: boolean): IEntryPlan {
  const sps = new Map<number, ISps>();
  const pps = new Map<number, IPps>();
  const patches: IBitPatch[] = [];
  const drops: Uint8Array[] = [];
  /** L'image en cours est retirée : ses autres tranches aussi. */
  let dropping = false;
  const no = (): IEntryPlan => ({ verdict: false, patches: [], drops: [] });
  /** `frame_num` des images de référence à court terme, de la plus ancienne à la plus récente. */
  let refs: number[] = [];
  /**
   * Parmi `refs`, les images reçues depuis l'entrée : les dernières. Les
   * images de remplacement, plus anciennes, sont toutes devant.
   */
  let real = 0;
  /**
   * La mémoire est celle de l'encodeur : plus aucune image d'avant l'entrée ne
   * peut être visée. Vrai quand les images reçues la remplissent (l'encodeur
   * n'en garde pas plus de `max_num_ref_frames`), ou qu'une IDR ou une MMCO 5
   * l'a vidée.
   */
  let closed = false;
  /** Une image clé a suivi celle d'entrée : le groupe d'entrée est lu en entier. */
  let whole = false;
  let entered = false;
  /** Image en cours : ses MMCO et leur réécriture, à reporter dans ses autres tranches. */
  let fix: { mmco: IMmco[]; bits: number[] } | null = null;
  for (const n of nals) {
    try {
      if (n.type === 7) {
        const s = readSps(n.data);
        sps.set(s.id, s);
        continue;
      }
      if (n.type === 8) {
        const p = readPps(n.data);
        pps.set(p.id, p);
        continue;
      }
      if (n.type !== 1 && n.type !== 5) continue;
      const m = readSliceMarking(n.data, pps, sps);
      if (m === null) continue;
      if (m.firstMb !== 0) {
        if (dropping) {
          drops.push(n.data);
          continue;
        }
        // Autre tranche de la même image : même marquage, même réécriture.
        if (fix === null) continue;
        const from = m.mmco.at(0)?.from ?? 0;
        if (!sameMmco(m.mmco, fix.mmco)) return no();
        if ((m.mmco.at(-1)?.to ?? 0) - from !== fix.bits.length) return no();
        patches.push({ nal: n.data, from, bits: fix.bits });
        continue;
      }
      // Une image de plus : la précédente est finie, toutes tranches comprises.
      if (closed) return { verdict: true, patches, drops };
      fix = null;
      dropping = false;
      const s = sps.get(pps.get(readPpsId(n.data))?.spsId ?? -1);
      if (s === undefined) continue;
      const refWindow = Math.max(1, s.maxRefFrames);
      if (!entered) {
        // Avant l'entrée, on attend l'image I.
        if (m.sliceType !== I) continue;
        entered = true;
        const from = Math.max(0, m.frameNum - (refWindow - 1));
        for (let f = from; f < m.frameNum; f++) refs.push(f);
      } else if (
        m.sliceType === I &&
        // La 2e trame d'une image codée en trames (PAFF) peut être I elle
        // aussi : même `frame_num` que la référence qui la précède, ce n'est
        // pas l'image clé suivante.
        !(m.field && refs.at(-1) === m.frameNum)
      ) {
        // Une IDR vide la mémoire (§8.2.5.1) : rien d'avant elle n'est visé.
        if (n.type === 5) return { verdict: true, patches, drops };
        // Une image I non IDR ne la vide pas : tant que des images d'avant
        // l'entrée ont pu y rester chez l'encodeur, les suivantes les visent.
        whole = true;
      }
      // Listes de références plus longues que les images présentes : ffmpeg
      // complète (« Missing reference picture »), Chrome refuse — même en
      // décodage logiciel, même ses MMCO réécrites (mesuré le 2026-12-20).
      if (
        m.sliceType !== I &&
        m.sliceType !== SI &&
        (m.l0 > refs.length || (m.sliceType === B && m.l1 > refs.length))
      ) {
        // Une image qui ne sert de référence à aucune autre (`nal_ref_idc`
        // 0 : « non-reference picture », ISO/IEC 14496-10 §3 et §7.4.1) se
        // retire sans rien changer au décodage des suivantes : c'est la B de
        // tête d'un GOP ouvert, qui vise le groupe d'avant l'entrée. Ses
        // autres tranches (`fix` nul) sont ignorées ici, et retirées avec
        // elle (cf `prepareEntry`).
        if (!patch || ((n.data.at(0) ?? 0) & 0x60) !== 0) return no();
        drops.push(n.data);
        dropping = true;
        continue;
      }
      const max = 2 ** s.frameNumBits;
      const wrap = (f: number) => (f > m.frameNum ? f - max : f);
      const curr = m.field ? 2 * m.frameNum + 1 : m.frameNum;
      const missing = new Set<number>();
      for (const [index, op] of m.mmco.entries()) {
        if (op.op === 5) {
          refs = [];
          real = 0;
          closed = true;
        }
        if (op.op !== 1 && op.op !== 3) continue;
        const target = curr - (op.value + 1);
        const frame = m.field ? Math.floor(target / 2) : target;
        const hit = refs.findIndex((f) => wrap(f) === frame);
        if (hit < 0) {
          missing.add(index);
          continue;
        }
        if (hit >= refs.length - real) real--;
        refs.splice(hit, 1);
      }
      if (missing.size > 0) {
        // Images absentes : on les retire de la liste des MMCO (cf `rewriteMmco`).
        const bits = patch
          ? rewriteMmco(m.mmco, missing, s.maxRefFrames)
          : null;
        if (bits === null) return no();
        fix = { mmco: m.mmco, bits };
        patches.push({ nal: n.data, from: m.mmco.at(0)?.from ?? 0, bits });
      }
      if (((n.data.at(0) ?? 0) & 0x60) === 0 || refs.at(-1) === m.frameNum)
        continue; // pas une référence, ou 2e trame d'une même image
      // Fenêtre glissante (sans MMCO) : la plus ancienne sort.
      if (m.mmco.length === 0 && refs.length >= refWindow) {
        if (real === refs.length) real--;
        refs.shift();
      }
      refs.push(m.frameNum);
      real++;
      if (refs.length > refWindow) return no(); // mémoire du décodeur débordée
      if (real === refWindow) closed = true;
    } catch {
      return no();
    }
  }
  return { verdict: closed || whole ? true : null, patches, drops };
}

/**
 * Les octets d'un NAL que change une réécriture de bits, ou `null` si elle
 * toucherait un octet d'échappement (`00 00 03`) ou en ferait naître un
 * besoin : les positions en bits ne vaudraient plus.
 *
 * @returns `[rang dans le NAL, nouvel octet][]`
 */
export function patchedBytes(p: IBitPatch): [number, number][] | null {
  const first = p.from >> 3;
  const last = (p.from + p.bits.length - 1) >> 3;
  const lo = Math.max(0, first - 2);
  const hi = Math.min(p.nal.length - 1, last + 2);
  const copy = Array.from(p.nal.subarray(lo, hi + 1));
  for (let i = first; i <= last; i++) {
    if (p.nal[i] === 3 && p.nal[i - 1] === 0 && p.nal[i - 2] === 0) return null;
  }
  p.bits.forEach((bit, k) => {
    const at = p.from + k;
    const i = (at >> 3) - lo;
    const mask = 0x80 >> (at & 7);
    copy[i] = bit === 1 ? (copy[i] ?? 0) | mask : (copy[i] ?? 0) & ~mask;
  });
  for (let i = 0; i + 2 < copy.length; i++) {
    if (copy[i] === 0 && copy[i + 1] === 0 && (copy[i + 2] ?? 0) <= 3)
      return null;
  }
  const out: [number, number][] = [];
  for (let i = first; i <= last; i++) {
    const v = copy[i - lo] ?? 0;
    if (v !== p.nal[i]) out.push([i, v]);
  }
  return out;
}

/** `pic_parameter_set_id` d'une tranche (3e champ de l'en-tête). */
function readPpsId(nal: Uint8Array): number {
  const r = new NalBitReader(nal, 1, nal.length);
  r.ue();
  r.ue();
  return r.ue();
}

/**
 * Le flux code-t-il des images en trames séparées (PAFF) ? Lu sur un extrait
 * du flux élémentaire (annexe B) : le SPS (`frame_mbs_only_flag`), puis
 * `field_pic_flag` des en-têtes de tranche (§7.3.3) — Chrome refuse ces
 * images, un serveur choisit alors une autre variante (ADR lecteur, § a).
 *
 * @returns `true` dès une tranche de trame ; `false` si le SPS les interdit
 *   ou qu'aucune des tranches lues n'en est une ; `null` sans SPS ni tranche
 *   lisible
 */
export function hasFieldPictures(stream: Uint8Array): boolean | null {
  let sps: ISps | null = null;
  let slices = 0;
  for (const nal of splitNals(stream)) {
    try {
      if (nal.type === 7) {
        sps = readSps(nal.data);
        if (sps.frameMbsOnly) return false;
      } else if ((nal.type === 1 || nal.type === 5) && sps !== null) {
        const r = new NalBitReader(nal.data, 1, nal.data.length);
        r.ue(); // first_mb_in_slice
        r.ue(); // slice_type
        r.ue(); // pic_parameter_set_id
        if (sps.separateColourPlane) r.bits(2);
        r.bits(sps.frameNumBits);
        if (r.bit() === 1) return true;
        slices++;
      }
    } catch {
      // NAL tronqué en fin d'extrait.
    }
  }
  return sps === null || slices === 0 ? null : false;
}
