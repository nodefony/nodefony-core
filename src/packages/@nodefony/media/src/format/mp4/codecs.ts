/**
 * LA TABLE DES CODECS du MP4 : une entrée par codec, et rien d'autre dans
 * `mp4/` ne nomme un codec. Chaque entrée dit, dans les deux sens :
 *
 * - LECTURE : ses types d'entrée d'échantillon (`avc1`, `Opus`…) et ce que
 *   disent ses boîtes de configuration (`avcC`, `dOps`…) ;
 * - ÉCRITURE : si une piste (sa chaîne de codec, sa description — la forme de
 *   WebCodecs) est de ce codec, son type d'entrée et sa boîte de
 *   configuration ; `null` sinon.
 *
 * Ajouter un codec = ajouter une entrée ici, et son test d'aller-retour. Un
 * codec absent, ou une piste à qui il manque ce que sa boîte exige, n'est pas
 * écrit : `unsupported` à `addTrack`, jamais un fichier faux.
 */
import { bytesOf, viewOf, within } from "../core/bytes";
import { flacChannelOrder, vorbisChannelOrder } from "../core/channels";
import {
  aacConfig,
  av1Codec,
  avcCodec,
  flacStreamInfo,
  hevcCodec,
  opusHead,
  pcmCodec,
  vp9Codec,
} from "../core/codecs";
import type { IAudioConfig, IVideoConfig, Speaker } from "../core/types";
import type { Writer } from "./writer";

/** Ce que les boîtes d'une entrée audio établissent, parti des champs de l'entrée. */
export interface IAudioState {
  /** Type de l'entrée d'échantillon. */
  readonly type: string;
  codec: string;
  sampleRate: number;
  channels: number;
  bits: number;
  /** PCM : petit-boutiste, flottant (dits par le type, `pcmC` ou les drapeaux QuickTime). */
  little: boolean;
  float: boolean;
  description: Uint8Array | undefined;
  /** Ordre des canaux quand le codec le fixe. */
  order: readonly Speaker[] | null;
  /** Amorçage dit par la configuration du codec, en trames. */
  priming: number | null;
}

/** Ce que les boîtes d'une entrée vidéo établissent. */
export interface IVideoState {
  readonly type: string;
  codec: string;
  description: Uint8Array | undefined;
}

/** Ce qu'une entrée de la table écrit pour une piste. */
export interface IWrittenCodec {
  /** Type de l'entrée d'échantillon. */
  readonly type: string;
  /** Écrit la ou les boîtes de configuration. */
  readonly config: (w: Writer) => void;
  /** Audio : taille d'échantillon de l'entrée ; 16 par défaut. */
  readonly bits?: number;
  /** Audio : amorçage, en trames, quand la piste ne le dit pas elle-même. */
  readonly priming?: number;
  /** Audio : pré-roulage, en secondes (groupe d'échantillons `roll`). */
  readonly roll?: number;
}

interface ICodec<State, Config, Track> {
  /** Les types d'entrée d'échantillon de ce codec. */
  readonly entries: readonly string[];
  /** Boîte de configuration → ce qu'elle dit. Hors de la boîte : `RangeError`. */
  readonly read: Readonly<Record<string, (body: DataView, s: State) => void>>;
  /** Une fois toutes les boîtes lues. */
  readonly finish?: (s: State) => void;
  /** `null` si la piste n'est pas de ce codec, ou ne porte pas ce que sa boîte exige. */
  readonly write: (config: Config, track: Track) => IWrittenCodec | null;
}

/** Ce que la table lit d'une piste audio à écrire. */
export interface IAudioWrite {
  readonly channelOrder: readonly Speaker[] | null;
}

export type AudioCodec = ICodec<IAudioState, IAudioConfig, IAudioWrite>;
export type VideoCodec = ICodec<IVideoState, IVideoConfig, null>;

/** `esds` (ISO/IEC 14496-1 §7.2.6) : le type d'objet et la configuration du décodeur. */
function readEsds(v: DataView): { oti: number; dsi?: Uint8Array } {
  let p = 4;
  const head = (): [number, number] => {
    const tag = v.getUint8(p++);
    let length = 0;
    let byte: number;
    do {
      byte = v.getUint8(p++);
      length = (length << 7) | (byte & 0x7f);
    } while ((byte & 0x80) !== 0);
    return [tag, length];
  };
  if (head()[0] !== 3) return { oti: 0 };
  const flags = v.getUint8(p + 2);
  p += 3;
  if ((flags & 0x80) !== 0) p += 2;
  if ((flags & 0x40) !== 0) p += 1 + v.getUint8(p);
  if ((flags & 0x20) !== 0) p += 2;
  if (head()[0] !== 4) return { oti: 0 };
  const oti = v.getUint8(p);
  p += 13;
  if (p >= v.byteLength) return { oti };
  const [tag, length] = head();
  if (tag !== 5) return { oti };
  return { oti, dsi: bytesOf(within(v, p, p + length)) };
}

/**
 * `esds` d'un flux audio MPEG-4 : ES_Descriptor > DecoderConfigDescriptor
 * > DecoderSpecificInfo (la configuration du décodeur), puis SLConfig.
 */
const writeEsds = (w: Writer, oti: number, dsi: Uint8Array): Writer =>
  w.full("esds", 0, 0, () =>
    w
      .u8(3)
      .u8(dsi.length + 23)
      .u16(0)
      .u8(0)
      .u8(4)
      .u8(dsi.length + 15)
      .u8(oti)
      .u8(0x15)
      .zeros(11)
      .u8(5)
      .u8(dsi.length)
      .bytes(dsi)
      .u8(6)
      .u8(1)
      .u8(2),
  );

/**
 * Les positions d'enceinte de CICP (ISO/IEC 23091-3, `OutputChannelPosition`)
 * que le contrat sait nommer ; les autres rendent un ordre `null`.
 */
const POSITIONS: readonly (Speaker | null)[] = [
  "FL",
  "FR",
  "FC",
  "LFE",
  "SL",
  "SR",
  "FLC",
  "FRC",
  "BL",
  "BR",
  "BC",
  null,
  null,
  "SL",
  "SR",
  null,
  null,
  "TFL",
  "TFR",
  "TFC",
  "TBL",
  "TBR",
  "TBC",
  null,
  null,
  "TC",
];

/** Les dispositions prédéfinies de CICP (`ChannelConfiguration`), en positions. */
const LAYOUTS: Readonly<Record<number, readonly number[] | undefined>> = {
  1: [2],
  2: [0, 1],
  3: [2, 0, 1],
  4: [2, 0, 1, 10],
  5: [2, 0, 1, 4, 5],
  6: [2, 0, 1, 4, 5, 3],
  7: [2, 6, 7, 0, 1, 4, 5, 3],
  11: [2, 0, 1, 4, 5, 10, 3],
  12: [2, 0, 1, 4, 5, 8, 9, 3],
};

/**
 * `chnl` (ISO/IEC 14496-12 §12.2.4, version 0) : l'ordre des canaux que dit
 * le conteneur. `null` si la boîte décrit des objets, une position sans nom
 * dans le contrat, ou une disposition prédéfinie qui n'est pas celle de la
 * piste.
 */
export function readChannelLayout(
  v: DataView,
  channels: number,
): Speaker[] | null {
  if ((v.getUint8(4) & 1) === 0) return null;
  const layout = v.getUint8(5);
  const positions =
    layout === 0 ? bytesOf(v, 6, 6 + channels) : LAYOUTS[layout];
  if (positions?.length !== channels) return null;
  const out: Speaker[] = [];
  for (const position of positions) {
    const speaker = POSITIONS[position] ?? null;
    if (speaker === null) return null;
    out.push(speaker);
  }
  return out;
}

/**
 * `chnl` à écrire pour cet ordre de canaux : une position CICP par canal,
 * explicite — jamais de disposition prédéfinie, dont l'ordre varie d'un
 * lecteur à l'autre. Rien à écrire si la piste ne dit pas son ordre ; `null`
 * si l'ordre ne peut pas se dire (autre nombre de canaux, enceinte sans
 * position CICP).
 */
function writeChannelLayout(
  order: readonly Speaker[] | null,
  config: IAudioConfig,
): ((w: Writer) => void) | null {
  const positions = order?.map((o) => POSITIONS.indexOf(o)) ?? [];
  if (order === null) return () => {};
  if (order.length !== config.numberOfChannels || positions.includes(-1))
    return null;
  return (w) =>
    w.full("chnl", 0, 0, () => w.u8(1).u8(0).bytes(Uint8Array.from(positions)));
}

const PCM = /^pcm-([sf])(16|24|32)$/;

export const AUDIO_CODECS: readonly AudioCodec[] = [
  {
    // PCM (ISO/IEC 23003-5 : `ipcm`, `fpcm` ; QuickTime : `lpcm`, `sowt`,
    // `twos`). Écrit petit-boutiste, avec `chnl` si la piste dit son ordre.
    entries: ["ipcm", "fpcm", "lpcm", "sowt", "twos"],
    read: {
      pcmC: (body, s) => {
        s.little = (body.getUint8(4) & 1) !== 0;
        s.bits = body.getUint8(5);
      },
    },
    finish: (s) => {
      s.codec = pcmCodec(
        s.bits,
        s.float || s.type === "fpcm",
        s.little || s.type === "sowt",
      );
    },
    write: (config, track) => {
      const pcm = PCM.exec(config.codec);
      const layout = writeChannelLayout(track.channelOrder, config);
      if (pcm === null || layout === null) return null;
      const bits = Number(pcm[2]);
      return {
        type: pcm[1] === "f" ? "fpcm" : "ipcm",
        bits,
        config: (w) => {
          w.full("pcmC", 0, 0, () => w.u8(1).u8(bits));
          layout(w);
        },
      };
    },
  },
  {
    // FLAC (FLAC dans ISO BMFF §3.3) : `dfLa` porte les blocs de
    // métadonnées ; WebCodecs les attend précédés de la signature `fLaC`.
    // Le codec fixe l'ordre des canaux mais pas « arrière ou latéral » :
    // `chnl` le dit si la piste le dit.
    entries: ["fLaC"],
    read: {
      dfLa: (body, s) => {
        const head = new Uint8Array(body.byteLength);
        head.set([102, 76, 97, 67]);
        head.set(bytesOf(body, 4), 4);
        s.description = head;
        s.codec = "flac";
        ({ sampleRate: s.sampleRate, channels: s.channels } = flacStreamInfo(
          body,
          8,
        ));
        s.order = flacChannelOrder(s.channels);
      },
    },
    write: (config, track) => {
      const { codec, description } = config;
      const layout = writeChannelLayout(track.channelOrder, config);
      if (codec !== "flac" || description === undefined || layout === null)
        return null;
      const record = viewOf(description);
      if (record.byteLength < 42 || record.getUint32(0) !== 0x664c6143)
        return null;
      return {
        type: "fLaC",
        bits: flacStreamInfo(record, 8).bits,
        config: (w) => {
          w.full("dfLa", 0, 0, () => w.bytes(bytesOf(record, 4)));
          layout(w);
        },
      };
    },
  },
  {
    // Opus (Opus dans ISO BMFF §4.3) : `dOps` porte les champs d'`OpusHead`
    // (RFC 7845 §5.1), gros-boutistes — l'en-tête qu'attend et que rend
    // WebCodecs. Sans en-tête fourni : celui d'un flux mono ou stéréo. Le
    // pré-saut est l'amorçage ; le pré-roulage vaut 80 ms (RFC 7845 §4.6).
    entries: ["Opus"],
    read: {
      dOps: (body, s) => {
        const head = new Uint8Array(8 + body.byteLength);
        head.set([79, 112, 117, 115, 72, 101, 97, 100, 1]);
        head.set(bytesOf(body, 1), 9);
        const out = viewOf(head);
        out.setUint16(10, body.getUint16(2), true);
        out.setUint32(12, body.getUint32(4), true);
        out.setUint16(16, body.getUint16(8), true);
        const { channels, preSkip, family } = opusHead(out);
        s.description = head;
        s.codec = "opus";
        s.sampleRate = 48000;
        s.channels = channels;
        s.priming = preSkip;
        if (family === 1) s.order = vorbisChannelOrder(channels);
      },
    },
    write: ({ codec, description, numberOfChannels, sampleRate }) => {
      if (codec !== "opus") return null;
      const head = description === undefined ? null : viewOf(description);
      if (head === null ? numberOfChannels > 2 : head.byteLength < 19)
        return null;
      return {
        type: "Opus",
        roll: 0.08,
        ...(head === null ? {} : { priming: opusHead(head).preSkip }),
        config: (w) =>
          w.box("dOps", () =>
            head === null
              ? w.u8(0).u8(numberOfChannels).u16(0).u32(sampleRate).zeros(3)
              : w
                  .u8(0)
                  .u8(opusHead(head).channels)
                  .u16(opusHead(head).preSkip)
                  .u32(head.getUint32(12, true))
                  .u16(head.getUint16(16, true))
                  .bytes(bytesOf(head, 18)),
          ),
      };
    },
  },
  {
    // AAC et l'audio MPEG (ISO/IEC 14496-14) : `esds` porte le type d'objet
    // (0x40 : MPEG-4 ; 0x69, 0x6B : MP3) et l'AudioSpecificConfig, qui est la
    // description de WebCodecs. Écrit : AAC MPEG-4 seulement.
    entries: ["mp4a"],
    read: {
      esds: (body, s) => {
        const { oti, dsi } = readEsds(body);
        s.description = dsi;
        s.codec = `mp4a.${oti.toString(16)}`;
        if (oti === 0x69 || oti === 0x6b) s.codec = "mp3";
        else if (
          dsi !== undefined &&
          (oti === 0x40 || (oti > 0x65 && oti < 0x69))
        ) {
          const config = aacConfig(viewOf(dsi));
          s.codec += `.${config.objectType}`;
          s.sampleRate = config.sampleRate ?? s.sampleRate;
          s.channels = config.channels ?? s.channels;
        }
      },
    },
    write: ({ codec, description }) =>
      !codec.startsWith("mp4a.40.") ||
      description === undefined ||
      description.length > 100
        ? null
        : { type: "mp4a", config: (w) => writeEsds(w, 0x40, description) },
  },
  {
    // AC-3 et E-AC-3 (ETSI TS 102 366, annexe F) : `fscod`, puis `acmod` et
    // `lfeon`, à 2 octets du début dans `dec3`. Décrits, hors WebCodecs ; pas
    // écrits (la description de WebCodecs ne porte pas ces boîtes).
    entries: ["ac-3", "ec-3"],
    read: {
      dac3: (body, s) => {
        const mode = body.getUint16(0) >> 2;
        s.sampleRate =
          [48000, 44100, 32000][body.getUint8(0) >> 6] ?? s.sampleRate;
        s.channels =
          ([2, 1, 2, 3, 3, 4, 4, 5][(mode >> 1) & 7] ?? 2) + (mode & 1);
      },
      dec3: (body, s) => {
        const mode = body.getUint8(3);
        s.sampleRate =
          [48000, 44100, 32000][body.getUint8(2) >> 6] ?? s.sampleRate;
        s.channels =
          ([2, 1, 2, 3, 3, 4, 4, 5][(mode >> 1) & 7] ?? 2) + (mode & 1);
      },
    },
    write: () => null,
  },
];

/** `avcC`, `hvcC`, `av1C` : l'enregistrement est la description de WebCodecs, telle quelle. */
const record = (
  box: string,
  entries: readonly string[],
  codec: (record: DataView, type: string) => string,
): VideoCodec => ({
  entries,
  read: {
    [box]: (body, s) => {
      s.description = bytesOf(body);
      s.codec = codec(body, s.type);
    },
  },
  write: ({ codec: name, description }) => {
    const type = name.split(".")[0] ?? "";
    return !entries.includes(type) || description === undefined
      ? null
      : { type, config: (w) => w.box(box, () => w.bytes(description)) };
  },
});

/** Les nombres d'une chaîne de codec : `vp09.00.10.08` → [0, 10, 8]. */
const numbers = (codec: string): number[] =>
  codec
    .split(".")
    .slice(1)
    .map((part) => parseInt(part, 10));

export const VIDEO_CODECS: readonly VideoCodec[] = [
  // H.264 (ISO/IEC 14496-15 §5) : paramètres hors flux (`avc1`) ou dans le flux (`avc3`).
  record("avcC", ["avc1", "avc3"], avcCodec),
  // H.265 (ISO/IEC 14496-15 §8) : `hvc1` ou `hev1`, même règle.
  record("hvcC", ["hvc1", "hev1"], hevcCodec),
  {
    // AV1 (AV1 dans ISO BMFF §2). WebCodecs n'exige pas de description : sans
    // elle, l'enregistrement est celui que dit la chaîne de codec (profil,
    // niveau, étage, profondeur ; 4:2:0 hors profil 1).
    entries: ["av01"],
    read: {
      av1C: (body, s) => {
        s.description = bytesOf(body);
        s.codec = av1Codec(body);
      },
    },
    write: ({ codec, description }) => {
      const fields = numbers(codec);
      const profile = fields.at(0);
      const level = fields.at(1);
      const depth = fields.at(2);
      if (!codec.startsWith("av01.")) return null;
      if (description !== undefined)
        return {
          type: "av01",
          config: (w) => w.box("av1C", () => w.bytes(description)),
        };
      if (profile === undefined || level === undefined || depth === undefined)
        return null;
      return {
        type: "av01",
        config: (w) =>
          w.box("av1C", () =>
            w
              .u8(0x81)
              .u8((profile << 5) | (level & 31))
              .u8(
                (/\.\d+H\./.test(codec) ? 0x80 : 0) |
                  (depth > 8 ? 0x40 : 0) |
                  (depth > 10 ? 0x20 : 0) |
                  (profile === 1 ? 0 : 0x0c),
              )
              .u8(0),
          ),
      };
    },
  },
  {
    // VP9 et VP8 (VP dans ISO BMFF) : WebCodecs n'a pas de description ;
    // `vpcC` dit le profil, le niveau et la profondeur de la chaîne de
    // codec, en 4:2:0, couleurs non précisées.
    entries: ["vp09", "vp08"],
    read: {
      vpcC: (body, s) => {
        s.codec =
          s.type === "vp08"
            ? "vp8"
            : vp9Codec(
                body.getUint8(4),
                body.getUint8(5),
                body.getUint8(6) >> 4,
              );
      },
    },
    finish: (s) => {
      if (s.type === "vp08") s.codec = "vp8";
    },
    write: ({ codec }) => {
      const [profile = 0, level = 0, depth = 8] = numbers(codec);
      if (codec !== "vp8" && !/^vp09(\.\d+){3}/.test(codec)) return null;
      return {
        type: codec === "vp8" ? "vp08" : "vp09",
        config: (w) =>
          w.full("vpcC", 1, 0, () =>
            w
              .u8(profile)
              .u8(level)
              .u8((depth << 4) | 2)
              .u8(2)
              .u8(2)
              .u8(2)
              .u16(0),
          ),
      };
    },
  },
  {
    // MPEG-4 partie 2 et MPEG-2 vidéo dans `mp4v` : `esds` dit lequel (type
    // d'objet 0x20, 0x60 à 0x65). Décrits, hors WebCodecs ; pas écrits.
    entries: ["mp4v"],
    read: {
      esds: (body, s) => {
        const { oti, dsi } = readEsds(body);
        s.description = dsi;
        s.codec = `mp4v.${oti.toString(16)}`;
      },
    },
    write: () => null,
  },
];
