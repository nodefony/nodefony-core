/**
 * Les codecs vus du conteneur : la chaîne du registre WebCodecs construite
 * depuis l'ENREGISTREMENT DE CONFIGURATION du codec (celui que portent
 * `avcC`/`hvcC`/`av1C` en MP4, `CodecPrivate` en Matroska, l'en-tête de
 * séquence en FLV), et ce que cet enregistrement dit du flux. Rien n'est
 * décodé. Les lectures hors de l'enregistrement lèvent `RangeError` : à
 * appeler sous `bounded`.
 */
import type {
  IVideoColorSpace,
  VideoMatrix,
  VideoPrimaries,
  VideoTransfer,
} from "./types";

const hex = (n: number): string => n.toString(16).padStart(2, "0");
const two = (n: number): string => String(n).padStart(2, "0");

/** `avc1.PPCCLL` depuis un `AVCDecoderConfigurationRecord` (ISO/IEC 14496-15 §5.3.3). */
export const avcCodec = (record: DataView, prefix = "avc1"): string =>
  `${prefix}.${hex(record.getUint8(1))}${hex(record.getUint8(2))}${hex(record.getUint8(3))}`;

/**
 * `hvc1.…` depuis un `HEVCDecoderConfigurationRecord` (ISO/IEC 14496-15,
 * annexe E) : espace de profil, profil, bits de compatibilité (ordre
 * inversé), étage et niveau, octets de contraintes sans leurs zéros de fin.
 */
export function hevcCodec(record: DataView, prefix = "hvc1"): string {
  const first = record.getUint8(1);
  let compatibility = 0;
  for (let i = 0, bits = record.getUint32(2); i < 32; i++, bits >>>= 1)
    compatibility = ((compatibility << 1) | (bits & 1)) >>> 0;
  let last = 11;
  while (last > 5 && record.getUint8(last) === 0) last--;
  let codec = `${prefix}.${["", "A", "B", "C"][first >> 6] ?? ""}${first & 31}.${compatibility.toString(16).toUpperCase()}.${(first & 32) === 0 ? "L" : "H"}${record.getUint8(12)}`;
  for (let i = 6; i <= last; i++)
    codec += `.${record.getUint8(i).toString(16).toUpperCase()}`;
  return codec;
}

/** `av01.P.LLT.DD` depuis un `AV1CodecConfigurationRecord` (AV1 dans ISO BMFF §2.3). */
export function av1Codec(record: DataView): string {
  const level = record.getUint8(1);
  const flags = record.getUint8(2);
  const depth = (flags & 0x40) === 0 ? 8 : (flags & 0x20) === 0 ? 10 : 12;
  return `av01.${level >> 5}.${two(level & 31)}${(flags & 0x80) === 0 ? "M" : "H"}.${two(depth)}`;
}

/** `vp09.PP.LL.DD` (VP9 dans ISO BMFF, « Codecs Parameter String »). */
/**
 * VP9 : `vp09.PP.LL.DD`, puis sous-échantillonnage, primaires, transfert,
 * matrice et plage s'ils diffèrent des valeurs que vaut leur absence (1, 1,
 * 1, 1, 0 — « Codecs Parameter String » de VP dans ISO BMFF).
 */
export const vp9Codec = (
  profile: number,
  level: number,
  depth: number,
  more: readonly number[] = [],
): string =>
  ["vp09", profile, level, depth, ...(more.join() === "1,1,1,1,0" ? [] : more)]
    .map((n) => (typeof n === "string" ? n : two(n)))
    .join(".");

const AAC_RATES = [
  96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025,
  8000, 7350,
];

/**
 * Ce que dit un `AudioSpecificConfig` (ISO/IEC 14496-3 §1.6.2.1) : le type
 * d'objet (le `x` de `mp4a.40.x`), la fréquence et le nombre de canaux quand
 * ils y sont écrits en clair (`null` sinon : fréquence explicite, canaux
 * décrits dans le flux).
 */
export function aacConfig(asc: DataView): {
  readonly objectType: number;
  /** En Hz. */
  readonly sampleRate: number | null;
  readonly channels: number | null;
} {
  const a = asc.getUint8(0);
  const b = asc.getUint8(1);
  if (a >> 3 === 31)
    return {
      objectType: 32 + (((a & 7) << 3) | (b >> 5)),
      sampleRate: null,
      channels: null,
    };
  const config = (b >> 3) & 15;
  return {
    objectType: a >> 3,
    sampleRate: AAC_RATES[((a & 7) << 1) | (b >> 7)] ?? null,
    channels: config === 7 ? 8 : config > 0 && config < 7 ? config : null,
  };
}

/** L'en-tête `OpusHead` (RFC 7845 §5.1) : canaux, pré-saut à 48 kHz, famille de canaux. */
export const opusHead = (
  head: DataView,
): {
  readonly channels: number;
  /** Trames à jeter au début, à 48 kHz. */
  readonly preSkip: number;
  readonly family: number;
} => ({
  channels: head.getUint8(9),
  preSkip: head.getUint16(10, true),
  family: head.getUint8(18),
});

/**
 * Le bloc `STREAMINFO` d'un flux FLAC (RFC 9639 §8.2), `at` étant l'adresse
 * de son contenu (après l'en-tête de bloc de 4 octets).
 */
export const flacStreamInfo = (
  v: DataView,
  at: number,
): {
  /** En Hz. */
  readonly sampleRate: number;
  readonly channels: number;
  readonly bits: number;
} => ({
  sampleRate: v.getUint32(at + 10) >>> 12,
  channels: ((v.getUint8(at + 12) >> 1) & 7) + 1,
  bits: ((v.getUint16(at + 12) >> 4) & 31) + 1,
});

/** `pcm-s16`, `pcm-s24`, `pcm-f32`… ; suffixe `be` pour le gros-boutiste (hors WebCodecs). */
export const pcmCodec = (
  bits: number,
  float: boolean,
  little: boolean,
): string =>
  `pcm-${float ? "f" : bits === 8 ? "u" : "s"}${bits}${little || bits === 8 ? "" : "be"}`;

/**
 * Ce codec est-il dans le registre WebCodecs ? AC-3, E-AC-3, MPEG-2 vidéo,
 * MPEG-4 partie 2, MJPEG, DTS n'y sont pas : décrits, rendus, décodés par le
 * serveur seulement (D15).
 */
export const inWebCodecs = (codec: string): boolean =>
  /^(avc[13]|hvc1|hev1|av01|vp09)\.|^(vp8|opus|flac|mp3|vorbis|ulaw|alaw|pcm-(u8|s16|s24|s32|f32))$|^mp4a\.(40|6[678])/.test(
    codec,
  );

/** `Colour primaries`, `transfer`, `matrix` (ITU-T H.273) → noms de WebCodecs. */
const PRIMARIES: Readonly<Record<number, VideoPrimaries>> = {
  1: "bt709",
  5: "bt470bg",
  6: "smpte170m",
  9: "bt2020",
  12: "smpte432",
};
const TRANSFER: Readonly<Record<number, VideoTransfer>> = {
  1: "bt709",
  6: "smpte170m",
  8: "linear",
  13: "iec61966-2-1",
  16: "pq",
  18: "hlg",
};
const MATRIX: Readonly<Record<number, VideoMatrix>> = {
  0: "rgb",
  1: "bt709",
  5: "bt470bg",
  6: "smpte170m",
  9: "bt2020-ncl",
};

/** Les codes de couleur d'ITU-T H.273 (`colr`, `Colour` de Matroska) sous la forme de WebCodecs. */
export const colorSpace = (
  primaries: number,
  transfer: number,
  matrix: number,
  fullRange: boolean,
): IVideoColorSpace => ({
  primaries: PRIMARIES[primaries] ?? null,
  transfer: TRANSFER[transfer] ?? null,
  matrix: MATRIX[matrix] ?? null,
  fullRange,
});

/** L'inverse : les codes H.273 d'un espace de couleur ; 2 (« non précisé ») pour un nom inconnu. */
export const colorCodes = (
  space: IVideoColorSpace,
): [primaries: number, transfer: number, matrix: number] => {
  const code = (table: Readonly<Record<number, string>>, name: string | null) =>
    Number(Object.keys(table).find((k) => table[Number(k)] === name) ?? 2);
  return [
    code(PRIMARIES, space.primaries),
    code(TRANSFER, space.transfer),
    code(MATRIX, space.matrix),
  ];
};
