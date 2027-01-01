/**
 * Fabrique d'octets pour les tests de `media/format` : SPS, PPS et tranches
 * H.264, boîtes ISO BMFF, paquets MPEG-TS — écrits ICI, champ par champ,
 * sans rien emprunter au module testé. Un test qui lit ce que le module a
 * lui-même écrit ne prouverait que sa cohérence avec lui-même.
 *
 * Les champs suivent ISO/IEC 14496-10 (§7.3.2.1.1 SPS, §7.3.2.2 PPS, §7.3.3
 * en-tête de tranche), ISO/IEC 14496-12 (boîtes) et ISO/IEC 13818-1 (paquets).
 */

/** Écrit des bits, poids fort d'abord, et les codes Exp-Golomb (§9.1). */
export class BitWriter {
  readonly #bits: number[] = [];

  /** Nombre de bits écrits. */
  get length(): number {
    return this.#bits.length;
  }

  /** u(n). */
  u(n: number, value: number): this {
    for (let i = n - 1; i >= 0; i--)
      this.#bits.push(Math.floor(value / 2 ** i) % 2);
    return this;
  }

  /** ue(v) : `n − 1` zéros, puis `v + 1` sur `n` bits. */
  ue(value: number): this {
    const x = value + 1;
    let n = 0;
    while (2 ** n <= x) n++;
    for (let i = 0; i < n - 1; i++) this.#bits.push(0);
    return this.u(n, x);
  }

  /** se(v) : 1, −1, 2, −2… → 1, 2, 3, 4… */
  se(value: number): this {
    return this.ue(value > 0 ? 2 * value - 1 : -2 * value);
  }

  /** Les bits écrits (une copie). */
  bits(): number[] {
    return [...this.#bits];
  }

  /**
   * Le NAL : octet d'en-tête, les bits, le bit d'arrêt et le bourrage
   * (`rbsp_trailing_bits`), puis les octets de prévention d'émulation
   * (`00 00 03` devant tout `00 00 0x`, x ≤ 3 — §7.4.1).
   */
  nal(header: number): Uint8Array {
    const bits = [...this.#bits, 1];
    while (bits.length % 8 !== 0) bits.push(0);
    const raw: number[] = [];
    for (let i = 0; i < bits.length; i += 8) {
      let v = 0;
      for (let k = 0; k < 8; k++) v = v * 2 + (bits[i + k] ?? 0);
      raw.push(v);
    }
    const out = [header];
    let zeros = 0;
    for (const b of raw) {
      if (zeros >= 2 && b <= 3) {
        out.push(3);
        zeros = 0;
      }
      out.push(b);
      zeros = b === 0 ? zeros + 1 : 0;
    }
    return Uint8Array.from(out);
  }
}

/** Les bits `[from, to)` d'un tampon, tels qu'ils y sont (octets d'échappement compris). */
export function bitsOf(data: Uint8Array, from: number, to: number): number[] {
  const out: number[] = [];
  for (let at = from; at < to; at++)
    out.push(((data[at >> 3] ?? 0) >> (7 - (at & 7))) & 1);
  return out;
}

/** Un SPS, par ses champs (valeurs par défaut : profil de base, progressif). */
export interface ISpsSpec {
  profile?: number;
  id?: number;
  /** `chroma_format_idc` (profils hauts seulement). */
  chroma?: number;
  separate?: boolean;
  /** Matrices de quantification présentes. */
  scaling?: boolean;
  /** Largeur de `frame_num`, en bits (4 à 16). */
  frameNumBits?: number;
  pocType?: number;
  /** Largeur de `pic_order_cnt_lsb`, en bits (4 à 16). */
  pocBits?: number;
  deltaZero?: boolean;
  /** `offset_for_ref_frame[]` (`pocType === 1`). */
  cycle?: number[];
  maxRef?: number;
  /** `gaps_in_frame_num_value_allowed_flag`. */
  gaps?: boolean;
  frameMbsOnly?: boolean;
}

/** Profil « High » : le SPS porte `chroma_format_idc` et la suite. */
export const HIGH = 100;
/** Profil « Baseline ». */
export const BASELINE = 66;

/** Le NAL d'un SPS (type 7), jusqu'à `frame_mbs_only_flag` et un peu au-delà. */
export function spsNal(spec: ISpsSpec = {}): Uint8Array {
  const profile = spec.profile ?? BASELINE;
  const chroma = spec.chroma ?? 1;
  const w = new BitWriter();
  w.u(8, profile).u(8, 0).u(8, 40);
  w.ue(spec.id ?? 0);
  if (profile === HIGH) {
    w.ue(chroma);
    if (chroma === 3) w.u(1, spec.separate === true ? 1 : 0);
    w.ue(0).ue(0).u(1, 0); // profondeurs, qpprime
    w.u(1, spec.scaling === true ? 1 : 0);
    if (spec.scaling === true) {
      for (let i = 0; i < (chroma === 3 ? 12 : 8); i++) {
        if (i === 0) {
          // Matrice arrêtée dès le 1er coefficient (delta −8 : `next = 0`).
          w.u(1, 1).se(-8);
        } else if (i === 1) {
          // Matrice 4×4 entière : 16 deltas.
          w.u(1, 1);
          for (let j = 0; j < 16; j++) w.se(j % 2 === 0 ? 1 : -1);
        } else if (i === 6) {
          // Matrice 8×8 entière : 64 deltas.
          w.u(1, 1);
          for (let j = 0; j < 64; j++) w.se(0);
        } else w.u(1, 0);
      }
    }
  }
  w.ue((spec.frameNumBits ?? 4) - 4);
  const pocType = spec.pocType ?? 2;
  w.ue(pocType);
  if (pocType === 0) w.ue((spec.pocBits ?? 4) - 4);
  else if (pocType === 1) {
    w.u(1, spec.deltaZero === true ? 1 : 0)
      .se(-3)
      .se(5);
    const cycle = spec.cycle ?? [];
    w.ue(cycle.length);
    for (const c of cycle) w.se(c);
  }
  w.ue(spec.maxRef ?? 2).u(1, spec.gaps === true ? 1 : 0);
  w.ue(119).ue(33); // 1920 × 1088 en macroblocs
  w.u(1, spec.frameMbsOnly === false ? 0 : 1);
  w.u(1, 0).u(1, 1); // (mb_adaptive…), direct_8x8_inference
  return w.nal(0x67);
}

/** Un PPS, par ses champs. */
export interface IPpsSpec {
  id?: number;
  spsId?: number;
  bottomFieldPoc?: boolean;
  /** `num_slice_groups_minus1` : non nul = FMO, refusé par le module. */
  groups?: number;
  l0?: number;
  l1?: number;
  weightedPred?: boolean;
  weightedBipred?: number;
  redundant?: boolean;
  /** `entropy_coding_mode_flag` à 0 (CAVLC). Défaut : CABAC. */
  cavlc?: boolean;
}

/** Le NAL d'un PPS (type 8), jusqu'à `redundant_pic_cnt_present_flag`. */
export function ppsNal(spec: IPpsSpec = {}): Uint8Array {
  const w = new BitWriter();
  w.ue(spec.id ?? 0)
    .ue(spec.spsId ?? 0)
    .u(1, spec.cavlc === true ? 0 : 1);
  w.u(1, spec.bottomFieldPoc === true ? 1 : 0);
  w.ue(spec.groups ?? 0);
  w.ue((spec.l0 ?? 1) - 1).ue((spec.l1 ?? 1) - 1);
  w.u(1, spec.weightedPred === true ? 1 : 0).u(2, spec.weightedBipred ?? 0);
  w.se(0).se(0).se(0).u(1, 1).u(1, 0);
  w.u(1, spec.redundant === true ? 1 : 0);
  return w.nal(0x68);
}

/** Types de tranche (tableau 7-6). */
export const SLICE_P = 0;
export const SLICE_B = 1;
export const SLICE_I = 2;
export const SLICE_SP = 3;
export const SLICE_SI = 4;

/** Une tranche, par les champs de son en-tête. */
export interface ISliceSpec {
  type: number;
  frameNum: number;
  /** Tranche IDR (`nal_unit_type` 5). */
  idr?: boolean;
  /** `nal_ref_idc` (0 : pas une référence). Défaut : 2. */
  refIdc?: number;
  firstMb?: number;
  ppsId?: number;
  /** Image codée en trame : laquelle. Absent : image entière. */
  field?: "top" | "bottom" | undefined;
  poc?: number;
  /** `num_ref_idx_active_override` : listes 0 et 1. */
  override?: [number, number];
  /** `ref_pic_list_modification` de la liste 0 : `[opération, valeur][]`. */
  mods?: [number, number][];
  /** MMCO : `[opération, opérande(s)…][]`. Absent : fenêtre glissante. */
  mmco?: number[][] | undefined;
  /** Octets de données de tranche derrière l'en-tête. */
  tail?: number[];
}

/**
 * Le NAL d'une tranche, dans l'ordre de §7.3.3 — et, avec lui, la place
 * exacte (en bits du NAL, hors octets d'échappement) de ses MMCO.
 */
export function sliceBits(
  sps: ISpsSpec,
  pps: IPpsSpec,
  spec: ISliceSpec,
): { nal: Uint8Array; mmcoFrom: number; mmcoTo: number } {
  const idr = spec.idr === true;
  const refIdc = spec.refIdc ?? 2;
  const pocType = sps.pocType ?? 2;
  const field = spec.field !== undefined;
  const { type } = spec;
  const chromaArrayType =
    sps.profile === HIGH ? (sps.separate === true ? 0 : (sps.chroma ?? 1)) : 1;
  const w = new BitWriter();
  w.ue(spec.firstMb ?? 0)
    .ue(type)
    .ue(spec.ppsId ?? pps.id ?? 0);
  if (sps.separate === true) w.u(2, 1);
  w.u(sps.frameNumBits ?? 4, spec.frameNum);
  if (sps.frameMbsOnly === false) {
    w.u(1, field ? 1 : 0);
    if (field) w.u(1, spec.field === "bottom" ? 1 : 0);
  }
  if (idr) w.ue(7);
  if (pocType === 0) {
    w.u(sps.pocBits ?? 4, spec.poc ?? 0);
    if (pps.bottomFieldPoc === true && !field) w.se(-2);
  } else if (pocType === 1 && sps.deltaZero !== true) {
    w.se(3);
    if (pps.bottomFieldPoc === true && !field) w.se(-1);
  }
  if (pps.redundant === true) w.ue(0);
  if (type === SLICE_B) w.u(1, 1);
  let l0 = pps.l0 ?? 1;
  let l1 = pps.l1 ?? 1;
  if (type === SLICE_P || type === SLICE_SP || type === SLICE_B) {
    w.u(1, spec.override === undefined ? 0 : 1);
    if (spec.override !== undefined) {
      [l0, l1] = spec.override;
      w.ue(l0 - 1);
      if (type === SLICE_B) w.ue(l1 - 1);
    }
  }
  if (type !== SLICE_I && type !== SLICE_SI) {
    w.u(1, spec.mods === undefined ? 0 : 1);
    if (spec.mods !== undefined) {
      for (const [op, value] of spec.mods) w.ue(op).ue(value);
      w.ue(3);
    }
    if (type === SLICE_B) w.u(1, 0);
  }
  if (
    (pps.weightedPred === true && (type === SLICE_P || type === SLICE_SP)) ||
    (pps.weightedBipred === 1 && type === SLICE_B)
  ) {
    w.ue(2);
    if (chromaArrayType !== 0) w.ue(1);
    for (const n of type === SLICE_B ? [l0, l1] : [l0]) {
      for (let i = 0; i < n; i++) {
        // Poids de luminance présents une fois sur deux, de chrominance l'autre.
        w.u(1, i % 2 === 0 ? 1 : 0);
        if (i % 2 === 0) w.se(4).se(-1);
        if (chromaArrayType !== 0) {
          w.u(1, i % 2 === 1 ? 1 : 0);
          if (i % 2 === 1) w.se(1).se(2).se(-3).se(4);
        }
      }
    }
  }
  let mmcoFrom = 0;
  let mmcoTo = 0;
  if (refIdc !== 0) {
    if (idr) w.u(2, 0);
    else if (spec.mmco === undefined) w.u(1, 0);
    else {
      w.u(1, 1);
      mmcoFrom = 8 + w.length;
      // Chaque opération : son code, puis ses opérandes, tous en ue(v).
      for (const operation of spec.mmco)
        for (const value of operation) w.ue(value);
      mmcoTo = 8 + w.length;
      w.ue(0);
    }
  }
  for (const b of spec.tail ?? [0xb5, 0x6d]) w.u(8, b);
  return {
    nal: w.nal((refIdc << 5) | (idr ? 5 : 1)),
    mmcoFrom,
    mmcoTo,
  };
}

/** Le NAL d'une tranche (cf {@link sliceBits}). */
export const sliceNal = (
  sps: ISpsSpec,
  pps: IPpsSpec,
  spec: ISliceSpec,
): Uint8Array => sliceBits(sps, pps, spec).nal;

/** Met des morceaux bout à bout. */
export function concat(parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

/** Flux d'octets de l'annexe B : chaque NAL précédé de `00 00 01`. */
export const annexB = (nals: readonly Uint8Array[]): Uint8Array =>
  concat(nals.flatMap((n) => [Uint8Array.of(0, 0, 1), n]));

/** Un entier de 32 bits, poids fort d'abord. */
export const u32 = (v: number): number[] => [
  Math.floor(v / 2 ** 24) % 256,
  Math.floor(v / 2 ** 16) % 256,
  Math.floor(v / 2 ** 8) % 256,
  v % 256,
];

/** Une boîte ISO BMFF : taille (32 bits), type, contenu. */
export function box(
  type: string,
  ...content: readonly (Uint8Array | readonly number[])[]
): Uint8Array<ArrayBuffer> {
  const body = concat(content.map((c) => Uint8Array.from(c)));
  return concat([
    Uint8Array.from([
      ...u32(8 + body.length),
      ...Array.from(type, (c) => c.charCodeAt(0)),
    ]),
    body,
  ]);
}

/** Un segment d'initialisation, par ce que `readPaffTrack` y cherche. */
export interface IInitSpec {
  sps: Uint8Array;
  trackId?: number;
  /** `lengthSizeMinusOne + 1` de l'`avcC`. */
  nalLengthSize?: number;
  /** `avc1` ou `avc3`. */
  entry?: string;
  /** Version du `tkhd` (1 : dates sur 64 bits). */
  tkhdVersion?: number;
  /** Nombre de SPS annoncé par l'`avcC`. */
  spsCount?: number;
  /** `trex` : `[durée, taille, drapeaux]` par défaut ; absent : pas de `mvex`. */
  trex?: [number, number, number];
  /** Piste que le `trex` nomme (défaut : celle de la vidéo). */
  trexTrack?: number;
}

/** Un `init.mp4` minimal : `moov` › `trak` › … › `avcC`, et `mvex` › `trex`. */
export function initSegment(spec: IInitSpec): Uint8Array<ArrayBuffer> {
  const trackId = spec.trackId ?? 1;
  const tkhd =
    spec.tkhdVersion === 1
      ? box("tkhd", [1, 0, 0, 3], new Uint8Array(16), u32(trackId), u32(0))
      : box("tkhd", [0, 0, 0, 3], new Uint8Array(8), u32(trackId), u32(0));
  const avcC = box(
    "avcC",
    [1, 100, 0, 40, 0xfc | ((spec.nalLengthSize ?? 4) - 1)],
    [0xe0 | (spec.spsCount ?? 1)],
    [spec.sps.length >> 8, spec.sps.length & 0xff],
    spec.sps,
    [0],
  );
  const entry = box(spec.entry ?? "avc1", new Uint8Array(78), avcC);
  const stsd = box("stsd", u32(0), u32(1), entry);
  const trak = box("trak", tkhd, box("mdia", box("minf", box("stbl", stsd))));
  const parts = [box("mvhd", new Uint8Array(100)), trak];
  if (spec.trex !== undefined)
    parts.push(
      box(
        "mvex",
        box(
          "trex",
          u32(0),
          u32(spec.trexTrack ?? trackId),
          u32(1),
          ...spec.trex.map(u32),
        ),
      ),
    );
  return concat([box("ftyp", [0x69, 0x73, 0x6f, 0x35]), box("moov", ...parts)]);
}

/** Des NAL préfixés de leur longueur (un échantillon MP4). */
export function sample(
  nals: readonly Uint8Array[],
  nalLengthSize = 4,
): Uint8Array<ArrayBuffer> {
  return concat(
    nals.flatMap((n) => [
      Uint8Array.from(u32(n.length).slice(4 - nalLengthSize)),
      n,
    ]),
  );
}

/** Un paquet TS de 188 octets : en-tête, champ d'adaptation éventuel, charge complétée de 0xFF. */
export function tsPacket(
  pid: number,
  payload: readonly number[] | Uint8Array,
  options: {
    start?: boolean;
    adaptation?: readonly number[] | undefined;
    afc?: number;
  } = {},
): Uint8Array<ArrayBuffer> {
  const p = new Uint8Array(188).fill(0xff);
  const af = options.adaptation;
  const afc = options.afc ?? (af === undefined ? 1 : 3);
  p.set([
    0x47,
    (options.start === false ? 0 : 0x40) | (pid >> 8),
    pid & 0xff,
    (afc << 4) | 0,
  ]);
  let at = 4;
  if (af !== undefined) {
    p.set([af.length, ...af], at);
    at += 1 + af.length;
  }
  p.set(payload, at);
  return p;
}

/** En-tête PES sans horodatage : 9 octets. */
export const pesHeader = (streamId: number, length = 0): number[] => [
  0,
  0,
  1,
  streamId,
  length >> 8,
  length & 0xff,
  0x80,
  0,
  0,
];

/**
 * Un flux élémentaire mis en paquets TS : un PES, son en-tête dans le 1er
 * paquet, la charge coupée tous les `chunk` octets.
 */
export function packetize(
  pid: number,
  es: Uint8Array,
  chunk = 150,
): Uint8Array<ArrayBuffer> {
  const packets: Uint8Array[] = [];
  for (let at = 0; at < es.length; at += chunk) {
    const part = es.subarray(at, at + chunk);
    // Bourrage par le champ d'adaptation : la charge finit au bout du paquet.
    const head = at === 0 ? pesHeader(0xe0) : [];
    const room = 184 - head.length - part.length;
    const adaptation =
      room === 0
        ? undefined
        : room === 1
          ? []
          : [0, ...Array.from({ length: room - 2 }, () => 0xff)];
    packets.push(
      tsPacket(pid, [...head, ...part], { start: at === 0, adaptation }),
    );
  }
  return concat(packets);
}

/** Générateur pseudo-aléatoire à graine (mulberry32) : le même tirage à chaque run. */
export function prng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * Un NAL après réécriture (`patchedBytes`), relu comme un décodeur le lit : si
 * l'octet −1 change, le code de début a avancé dans le NAL.
 */
export function rewritten(
  nal: Uint8Array,
  bytes: readonly (readonly [number, number])[],
): Uint8Array<ArrayBuffer> {
  const stream = concat([Uint8Array.of(0, 0, 1), nal]);
  for (const [i, value] of bytes) stream[i + 3] = value;
  let at = 0;
  while (stream[at] === 0) at++;
  return stream.slice(at + 1);
}
