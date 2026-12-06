/**
 * Réassemblage des images PAFF d'un segment fMP4 — sans décoder, sans toucher
 * au flux H.264 : seule la table des échantillons (`trun`) est réécrite.
 *
 * Certaines chaînes de diffusion sont codées en PAFF :
 * chaque TRAME est une image codée à part (`field_pic_flag = 1`, ISO/IEC
 * 14496-10 §7.3.3). En `-c:v copy`, ffmpeg en fait un échantillon MP4 par
 * trame : 50 échantillons/s de 20 ms, que Chrome refuse de décoder et que
 * Safari présente comme 50 « images »/s. Ici, les deux trames d'une même image
 * redeviennent UN échantillon (taille et durée additionnées, leurs octets se
 * suivant déjà dans le `mdat`) : 25 échantillons/s, comme une chaîne ordinaire.
 *
 * Module pur : des octets en entrée, des octets en sortie.
 */

/** Ce qu'il faut savoir du flux vidéo pour lire ses en-têtes de tranche (lu dans `init.mp4`). */
export interface IPaffTrack {
  /** Identifiant de la piste vidéo (`tkhd`). */
  trackId: number;
  /** Taille du préfixe de longueur des NAL (`avcC` : 1, 2 ou 4 octets). */
  nalLengthSize: number;
  /** `log2_max_frame_num_minus4 + 4` : largeur de `frame_num`. */
  frameNumBits: number;
  /** `separate_colour_plane_flag` : 2 bits de plus dans l'en-tête de tranche. */
  separateColourPlane: boolean;
  /** `pic_order_cnt_type` ; 0 : `pic_order_cnt_lsb` est lisible dans la tranche. */
  pocType: number;
  /** `log2_max_pic_order_cnt_lsb_minus4 + 4` (si `pocType === 0`). */
  pocBits: number;
  /** Valeurs par défaut de `trex` (durée, taille, drapeaux d'un échantillon). */
  defaultDuration: number;
  defaultSize: number;
  defaultFlags: number;
}

/** Ce que l'en-tête de la première tranche d'un échantillon dit de lui. */
export interface ISliceInfo {
  frameNum: number;
  /** `field_pic_flag` : l'échantillon ne porte qu'une trame. */
  field: boolean;
  /** `bottom_field_flag`. */
  bottom: boolean;
  /** `pic_order_cnt_lsb`, ou `null` s'il n'est pas dans la tranche. */
  poc: number | null;
}

interface IBox {
  type: string;
  /** Début de la boîte, début de son contenu, fin. */
  start: number;
  body: number;
  end: number;
}

const view = (b: Uint8Array) =>
  new DataView(b.buffer, b.byteOffset, b.byteLength);

/** Les boîtes ISO BMFF (ISO/IEC 14496-12 §4.2) contenues entre `from` et `to`. */
function boxes(b: Uint8Array, from: number, to: number): IBox[] {
  const dv = view(b);
  const out: IBox[] = [];
  let at = from;
  while (at + 8 <= to) {
    let size = dv.getUint32(at);
    let header = 8;
    if (size === 1) {
      if (at + 16 > to) break;
      size = Number(dv.getBigUint64(at + 8));
      header = 16;
    } else if (size === 0) size = to - at;
    if (size < header || at + size > to) break;
    out.push({
      type: String.fromCharCode(
        b[at + 4] ?? 0,
        b[at + 5] ?? 0,
        b[at + 6] ?? 0,
        b[at + 7] ?? 0,
      ),
      start: at,
      body: at + header,
      end: at + size,
    });
    at += size;
  }
  return out;
}

const child = (b: Uint8Array, parent: IBox, type: string): IBox | undefined =>
  boxes(b, parent.body, parent.end).find((x) => x.type === type);

/**
 * Lecteur de bits d'un NAL : saute les octets d'émulation (`00 00 03`,
 * ISO/IEC 14496-10 §7.4.1) et lit les codes Exp-Golomb (§9.1).
 */
class Bits {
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

/** Profils dont le SPS porte `chroma_format_idc` et la suite (ISO/IEC 14496-10 §7.3.2.1.1). */
const HIGH_PROFILES = new Set([
  100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135,
]);

/**
 * Lit dans un SPS ce que l'en-tête de tranche réclame.
 *
 * @param sps - le NAL complet (octet d'en-tête compris)
 * @returns `null` si le flux est `frame_mbs_only` (jamais de trames codées à part)
 */
export function parseSps(
  sps: Uint8Array,
): Pick<
  IPaffTrack,
  "frameNumBits" | "separateColourPlane" | "pocType" | "pocBits"
> | null {
  const r = new Bits(sps, 1, sps.length);
  const profile = r.bits(8);
  r.bits(16); // contraintes, niveau
  r.ue(); // seq_parameter_set_id
  let separateColourPlane = false;
  if (HIGH_PROFILES.has(profile)) {
    const chroma = r.ue();
    if (chroma === 3) separateColourPlane = r.bit() === 1;
    r.ue(); // bit_depth_luma_minus8
    r.ue(); // bit_depth_chroma_minus8
    r.bit(); // qpprime_y_zero_transform_bypass_flag
    if (r.bit() === 1) {
      // Matrices de quantification : à traverser pour atteindre la suite (§7.3.2.1.1.1).
      for (let i = 0; i < (chroma === 3 ? 12 : 8); i++) {
        if (r.bit() === 0) continue;
        let last = 8;
        let next = 8;
        for (let j = 0; j < (i < 6 ? 16 : 64); j++) {
          if (next !== 0) next = (last + r.se() + 256) % 256;
          last = next === 0 ? last : next;
        }
      }
    }
  }
  const frameNumBits = r.ue() + 4;
  const pocType = r.ue();
  let pocBits = 0;
  if (pocType === 0) pocBits = r.ue() + 4;
  else if (pocType === 1) {
    r.bit();
    r.se();
    r.se();
    const cycle = r.ue();
    for (let i = 0; i < cycle; i++) r.se();
  }
  r.ue(); // max_num_ref_frames
  r.bit(); // gaps_in_frame_num_value_allowed_flag
  r.ue(); // pic_width_in_mbs_minus1
  r.ue(); // pic_height_in_map_units_minus1
  const frameMbsOnly = r.bit() === 1;
  return frameMbsOnly
    ? null
    : { frameNumBits, separateColourPlane, pocType, pocBits };
}

/**
 * Lit `init.mp4` : la piste vidéo H.264, son SPS, ses valeurs par défaut.
 *
 * @returns `null` si rien n'est à réassembler : pas de piste `avc1`, ou flux
 *   progressif (`frame_mbs_only_flag = 1`)
 */
export function parseInit(init: Uint8Array): IPaffTrack | null {
  try {
    const moov = boxes(init, 0, init.length).find((x) => x.type === "moov");
    if (moov === undefined) return null;
    const dv = view(init);
    for (const trak of boxes(init, moov.body, moov.end)) {
      if (trak.type !== "trak") continue;
      const tkhd = child(init, trak, "tkhd");
      const mdia = child(init, trak, "mdia");
      const minf = mdia && child(init, mdia, "minf");
      const stbl = minf && child(init, minf, "stbl");
      const stsd = stbl && child(init, stbl, "stsd");
      if (tkhd === undefined || stsd === undefined) continue;
      // stsd : version/drapeaux (4), nombre d'entrées (4), puis les entrées.
      const entry = boxes(init, stsd.body + 8, stsd.end).find(
        (x) => x.type === "avc1" || x.type === "avc3",
      );
      if (entry === undefined) continue;
      // VisualSampleEntry : 78 octets fixes avant les boîtes filles (14496-12 §12.1.3).
      const avcC = boxes(init, entry.body + 78, entry.end).find(
        (x) => x.type === "avcC",
      );
      if (avcC === undefined) continue;
      // avcC (14496-15 §5.3.3.1) : version, profil, compat, niveau, puis
      // 6 bits réservés + lengthSizeMinusOne, 3 bits + nombre de SPS.
      const nalLengthSize = ((init[avcC.body + 4] ?? 0) & 3) + 1;
      const spsCount = (init[avcC.body + 5] ?? 0) & 31;
      if (spsCount === 0) continue;
      const spsLength = dv.getUint16(avcC.body + 6);
      const sps = parseSps(
        init.subarray(avcC.body + 8, avcC.body + 8 + spsLength),
      );
      if (sps === null) return null;
      const version = init[tkhd.body] ?? 0;
      const trackId = dv.getUint32(tkhd.body + (version === 1 ? 20 : 12));
      let defaultDuration = 0;
      let defaultSize = 0;
      let defaultFlags = 0;
      const mvex = child(init, moov, "mvex");
      if (mvex !== undefined)
        for (const trex of boxes(init, mvex.body, mvex.end)) {
          if (trex.type !== "trex" || dv.getUint32(trex.body + 4) !== trackId)
            continue;
          defaultDuration = dv.getUint32(trex.body + 12);
          defaultSize = dv.getUint32(trex.body + 16);
          defaultFlags = dv.getUint32(trex.body + 20);
        }
      return {
        trackId,
        nalLengthSize,
        ...sps,
        defaultDuration,
        defaultSize,
        defaultFlags,
      };
    }
    return null;
  } catch {
    // Fichier tronqué ou SPS illisible : on ne touche à rien.
    return null;
  }
}

/**
 * En-tête de la première tranche d'un échantillon (ISO/IEC 14496-10 §7.3.3) :
 * `first_mb_in_slice`, `slice_type`, `pic_parameter_set_id`, `frame_num`,
 * `field_pic_flag`, `bottom_field_flag`, puis `idr_pic_id` (IDR) et
 * `pic_order_cnt_lsb`.
 *
 * @param sample - l'échantillon : des NAL préfixés de leur longueur
 * @returns `null` s'il ne contient pas de tranche lisible
 */
export function sliceInfo(
  sample: Uint8Array,
  track: IPaffTrack,
): ISliceInfo | null {
  const dv = view(sample);
  let at = 0;
  try {
    while (at + track.nalLengthSize < sample.length) {
      let length = 0;
      for (let i = 0; i < track.nalLengthSize; i++)
        length = length * 256 + dv.getUint8(at + i);
      const nal = at + track.nalLengthSize;
      if (length === 0 || nal + length > sample.length) return null;
      const type = (sample[nal] ?? 0) & 31;
      if (type === 1 || type === 5) {
        const r = new Bits(sample, nal + 1, nal + length);
        r.ue(); // first_mb_in_slice
        r.ue(); // slice_type
        r.ue(); // pic_parameter_set_id
        if (track.separateColourPlane) r.bits(2);
        const frameNum = r.bits(track.frameNumBits);
        const field = r.bit() === 1;
        const bottom = field && r.bit() === 1;
        if (type === 5) r.ue(); // idr_pic_id
        const poc = track.pocType === 0 ? r.bits(track.pocBits) : null;
        return { frameNum, field, bottom, poc };
      }
      at = nal + length;
    }
  } catch {
    // Tranche tronquée.
  }
  return null;
}

/**
 * Deux trames qui se suivent forment-elles UNE image ? Même `frame_num`,
 * parités opposées, et — quand il est lisible — un compteur d'ordre voisin
 * (les deux trames d'une image se suivent à l'affichage ; deux images B
 * consécutives partagent leur `frame_num` mais pas leur compteur).
 */
export function isPair(
  a: ISliceInfo | null,
  b: ISliceInfo | null,
  track: IPaffTrack,
): boolean {
  if (a === null || b === null) return false;
  if (!a.field || !b.field || a.bottom === b.bottom) return false;
  if (a.frameNum !== b.frameNum) return false;
  if (a.poc === null || b.poc === null) return true;
  const wrap = 2 ** track.pocBits;
  const gap = (((b.poc - a.poc) % wrap) + wrap) % wrap;
  return gap === 1 || gap === wrap - 1;
}

const median = (values: readonly number[]): number =>
  values.toSorted((x, y) => x - y)[values.length >> 1] ?? 0;

/**
 * Instants d'affichage, recalés sur le compteur d'ordre des images.
 *
 * En `-c:v copy`, ffmpeg devine l'instant d'affichage de chaque trame, et se
 * trompe autour des images clés (constaté : la 1re trame d'une image I à
 * 0,08 s, la 2e à 0,587 s ; deux échantillons au même instant). Or le flux
 * dit lui-même l'ordre d'affichage : `pic_order_cnt_lsb` (ISO/IEC 14496-10
 * §8.2.1) avance d'un pas par trame. On cale donc une droite « instant =
 * décalage + compteur × durée d'une trame » sur l'ensemble du segment
 * (médiane : les quelques instants faux ne pèsent pas) et on la suit.
 *
 * Si les trois quarts des échantillons ne tombent pas sur cette droite (autre
 * convention de compteur), les instants d'origine sont gardés.
 *
 * @param times - instants d'affichage d'origine
 * @returns les instants à retenir, un par échantillon
 */
export function presentation(
  times: readonly number[],
  infos: readonly (ISliceInfo | null)[],
  durations: readonly number[],
  track: IPaffTrack,
): number[] {
  if (track.pocType !== 0 || times.length < 4) return [...times];
  const wrap = 2 ** track.pocBits;
  const step = median(durations);
  // Compteur déroulé : d'un échantillon au suivant, l'écart tient dans une demi-période.
  const counts: (number | null)[] = [];
  let last: number | null = null;
  let unrolled = 0;
  for (const info of infos) {
    const poc = info?.field === true ? info.poc : null;
    if (poc === null) {
      counts.push(null);
      continue;
    }
    if (last !== null)
      unrolled += ((((poc - last + wrap / 2) % wrap) + wrap) % wrap) - wrap / 2;
    else unrolled = poc;
    last = poc;
    counts.push(unrolled);
  }
  const offsets: number[] = [];
  counts.forEach((c, i) => {
    if (c !== null) offsets.push((times[i] ?? 0) - c * step);
  });
  if (offsets.length < 4) return [...times];
  const origin = median(offsets);
  const fit = offsets.filter((o) => Math.abs(o - origin) <= step / 2).length;
  if (fit < offsets.length * 0.75) return [...times];
  return times.map((t, i) => {
    const c = counts[i];
    return c === null ? t : origin + c * step;
  });
}

interface ISample {
  duration: number;
  size: number;
  flags: number;
  /** Décalage de composition (signé en version 1). */
  offset: number;
}

// Drapeaux de `tfhd` et `trun` (ISO/IEC 14496-12 §8.8.7 et §8.8.8).
const TFHD_BASE = 0x1;
const TFHD_DESCRIPTION = 0x2;
const TFHD_DURATION = 0x8;
const TFHD_SIZE = 0x10;
const TFHD_FLAGS = 0x20;
const TRUN_OFFSET = 0x1;
const TRUN_FIRST_FLAGS = 0x4;
const TRUN_DURATION = 0x100;
const TRUN_SIZE = 0x200;
const TRUN_FLAGS = 0x400;
const TRUN_CTO = 0x800;

/**
 * Réassemble les images PAFF d'un segment.
 *
 * Forme attendue (celle du muxeur HLS/fMP4 de ffmpeg) : un `moof` suivi de
 * son `mdat`, données adressées depuis le début du `moof`
 * (`default-base-is-moof`), un seul `trun` pour la piste vidéo. Toute autre
 * forme rend `null` : le segment est servi tel quel.
 *
 * @param track - la piste vidéo (`parseInit`)
 * @param segment - le segment (`.m4s`)
 * @returns le segment réécrit, ou `null` s'il n'y a rien à fusionner
 */
export function mergeSegment(
  track: IPaffTrack,
  segment: Uint8Array,
): Uint8Array | null {
  try {
    const top = boxes(segment, 0, segment.length);
    const moofs = top.filter((x) => x.type === "moof");
    if (moofs.length !== 1) return null;
    const moof = moofs[0];
    const dv = view(segment);

    // La piste vidéo, et tous les `trun` du `moof` (leur adresse de données bougera).
    let run: IBox | undefined;
    let defaults: ISample | undefined;
    const runs: IBox[] = [];
    for (const traf of boxes(segment, moof.body, moof.end)) {
      if (traf.type !== "traf") continue;
      const inside = boxes(segment, traf.body, traf.end);
      const tfhd = inside.find((x) => x.type === "tfhd");
      const truns = inside.filter((x) => x.type === "trun");
      if (tfhd === undefined) return null;
      const flags = dv.getUint32(tfhd.body) & 0xffffff;
      // Adresses absolues : un `moof` qui rétrécit les fausserait toutes.
      if ((flags & TFHD_BASE) !== 0) return null;
      runs.push(...truns);
      if (dv.getUint32(tfhd.body + 4) !== track.trackId) continue;
      if (truns.length !== 1) return null;
      run = truns[0];
      let at = tfhd.body + 8;
      if ((flags & TFHD_DESCRIPTION) !== 0) at += 4;
      const read = (flag: number, fallback: number) => {
        if ((flags & flag) === 0) return fallback;
        const v = dv.getUint32(at);
        at += 4;
        return v;
      };
      defaults = {
        duration: read(TFHD_DURATION, track.defaultDuration),
        size: read(TFHD_SIZE, track.defaultSize),
        flags: read(TFHD_FLAGS, track.defaultFlags),
        offset: 0,
      };
    }
    if (run === undefined || defaults === undefined) return null;

    // Les échantillons de la piste vidéo, valeurs par défaut résolues.
    const word = dv.getUint32(run.body);
    const version = word >>> 24;
    const flags = word & 0xffffff;
    if ((flags & TRUN_OFFSET) === 0) return null;
    const count = dv.getUint32(run.body + 4);
    let at = run.body + 8;
    const dataOffset = dv.getInt32(at);
    at += 4;
    let firstFlags: number | null = null;
    if ((flags & TRUN_FIRST_FLAGS) !== 0) {
      firstFlags = dv.getUint32(at);
      at += 4;
    }
    const samples: ISample[] = [];
    for (let i = 0; i < count; i++) {
      const s: ISample = { ...defaults };
      if ((flags & TRUN_DURATION) !== 0) {
        s.duration = dv.getUint32(at);
        at += 4;
      }
      if ((flags & TRUN_SIZE) !== 0) {
        s.size = dv.getUint32(at);
        at += 4;
      }
      if ((flags & TRUN_FLAGS) !== 0) {
        s.flags = dv.getUint32(at);
        at += 4;
      } else if (i === 0 && firstFlags !== null) s.flags = firstFlags;
      if ((flags & TRUN_CTO) !== 0) {
        s.offset = version === 0 ? dv.getUint32(at) : dv.getInt32(at);
        at += 4;
      }
      samples.push(s);
    }
    if (at > run.end) return null;

    // Ce que chaque échantillon porte, et quand il se décode (depuis le début du segment).
    const infos: (ISliceInfo | null)[] = [];
    const starts: number[] = [];
    let data = moof.start + dataOffset;
    let clock = 0;
    for (const s of samples) {
      if (data + s.size > segment.length) return null;
      infos.push(sliceInfo(segment.subarray(data, data + s.size), track));
      starts.push(clock);
      data += s.size;
      clock += s.duration;
    }
    const shown = presentation(
      samples.map((s, i) => (starts[i] ?? 0) + s.offset),
      infos,
      samples.map((s) => s.duration),
      track,
    );

    // Fusion : la trame 2k et la trame 2k+1 d'une même image.
    const merged: ISample[] = [];
    let fused = 0;
    for (let i = 0; i < samples.length; i++) {
      const a = samples[i];
      const b = samples[i + 1];
      const start = starts[i] ?? 0;
      const at0 = shown[i] ?? start + a.offset;
      if (
        i + 1 < samples.length &&
        isPair(infos[i] ?? null, infos[i + 1] ?? null, track)
      ) {
        // Taille et durée additionnées ; drapeaux de la PREMIÈRE trame ;
        // instant d'affichage : celui de la trame montrée en premier.
        const at1 = shown[i + 1] ?? at0;
        merged.push({
          duration: a.duration + b.duration,
          size: a.size + b.size,
          flags: a.flags,
          offset: Math.min(at0, at1) - start,
        });
        fused++;
        i++;
      } else merged.push({ ...a, offset: at0 - start });
    }
    if (fused === 0) return null;

    // Nouveau `trun` : tout par échantillon (durée, taille, drapeaux, décalage signé).
    const body = new Uint8Array(12 + merged.length * 16);
    const out = view(body);
    out.setUint32(
      0,
      (1 << 24) |
        TRUN_OFFSET |
        TRUN_DURATION |
        TRUN_SIZE |
        TRUN_FLAGS |
        TRUN_CTO,
    );
    out.setUint32(4, merged.length);
    merged.forEach((s, i) => {
      out.setUint32(12 + i * 16, s.duration);
      out.setUint32(16 + i * 16, s.size);
      out.setUint32(20 + i * 16, s.flags);
      out.setInt32(24 + i * 16, s.offset);
    });
    const delta = 8 + body.length - (run.end - run.start);

    // Recopie, `trun` vidéo remplacé ; tailles des boîtes englobantes et
    // adresses de données décalées d'autant que le `moof` a rétréci.
    const result = new Uint8Array(segment.length + delta);
    const res = view(result);
    result.set(segment.subarray(0, run.start), 0);
    res.setUint32(run.start, 8 + body.length);
    result.set([0x74, 0x72, 0x75, 0x6e], run.start + 4); // « trun »
    result.set(body, run.start + 8);
    result.set(segment.subarray(run.end), run.start + 8 + body.length);
    for (const box of [moof, ...boxes(segment, moof.body, moof.end)]) {
      if (box.start <= run.start && box.end >= run.end)
        res.setUint32(box.start, box.end - box.start + delta);
    }
    for (const t of runs) {
      const moved = t.start > run.start ? delta : 0;
      const old = t === run ? dataOffset : dv.getInt32(t.body + 8);
      if ((dv.getUint32(t.body) & TRUN_OFFSET) !== 0)
        res.setInt32(t.start + moved + 16, old + delta);
    }
    // `sidx` (§8.16.3) : la taille référencée couvre `moof` + `mdat`.
    for (const sidx of top) {
      if (sidx.type !== "sidx" || sidx.start > moof.start) continue;
      const v = segment[sidx.body] ?? 0;
      const refs = sidx.body + (v === 0 ? 20 : 28);
      const n = dv.getUint16(refs + 2);
      if (n !== 1) continue;
      const ref = dv.getUint32(refs + 4);
      // Bit de poids fort : type de référence ; le reste : la taille.
      res.setUint32(
        refs + 4,
        (ref & 0x80000000) | ((ref & 0x7fffffff) + delta),
      );
    }
    return result;
  } catch {
    // Segment tronqué (écriture en cours) : servi tel quel.
    return null;
  }
}

/**
 * Réassemble les images PAFF d'un segment, d'après son `init.mp4`.
 *
 * @returns le segment réécrit, ou `null` s'il n'y a rien à fusionner (flux
 *   progressif, codé par images entières, ou ré-encodé)
 */
export function paffMerge(
  init: Uint8Array,
  segment: Uint8Array,
): Uint8Array | null {
  const track = parseInit(init);
  return track === null ? null : mergeSegment(track, segment);
}
