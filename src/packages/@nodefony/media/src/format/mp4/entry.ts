/**
 * Les entrées d'échantillon de `stsd` (ISO/IEC 14496-12 §8.5.2, §12) dans les
 * deux sens, SANS nommer un codec : la table (`codecs.ts`) dit ce que portent
 * les boîtes de configuration ; ici ne vit que ce qui est commun à toute
 * entrée audio, vidéo ou de métadonnées. Rien n'est décodé.
 */
import { fourcc, within } from "../core/bytes";
import { colorCodes, colorSpace } from "../core/codecs";
import { FormatError } from "../core/error";
import type {
  FormatNote,
  IAudioConfig,
  INewTrack,
  IVideoColorSpace,
  IVideoConfig,
  Speaker,
} from "../core/types";
import { boxes } from "./boxes";
import { AUDIO_CODECS, VIDEO_CODECS, readChannelLayout } from "./codecs";
import type { IAudioState, IVideoState, IWrittenCodec } from "./codecs";
import { Writer } from "./writer";

export interface IAudioEntry {
  readonly kind: "audio";
  readonly config: IAudioConfig;
  readonly channelOrder: readonly Speaker[] | null;
  /** Amorçage dit par la configuration du codec, en trames ; null si elle n'en dit rien. */
  readonly priming: number | null;
}
export interface IVideoEntry {
  readonly kind: "video";
  readonly config: IVideoConfig;
  readonly interlaced: "progressive" | "fields" | "unknown";
}
export interface IMetadataEntry {
  readonly kind: "metadata";
  readonly mime: string;
}
export interface ITextEntry {
  readonly kind: "text";
  readonly codec: "tx3g" | "wvtt";
}
export type Entry = IAudioEntry | IVideoEntry | IMetadataEntry | ITextEntry;

/**
 * Les gestionnaires d'une piste de sous-titres : `text` (3GPP TS 26.245
 * §5.13), `sbtl` (« Subtitle media », QuickTime File Format d'Apple),
 * `subt` (14496-12, handlers.json « Subtitles »). Lus tous trois, sans note.
 */
const TEXT_HANDLERS: ReadonlySet<string> = new Set(["text", "sbtl", "subt"]);

/** Une chaîne terminée par un zéro, en UTF-8 ; rend aussi l'adresse qui suit. */
export function cString(v: DataView, at: number): [string, number] {
  let end = at;
  while (end < v.byteLength && v.getUint8(end) !== 0) end++;
  return [new TextDecoder().decode(within(v, at, end)), end + 1];
}

/**
 * Lit une entrée d'échantillon. `handler` : le type de `hdlr` (`soun`, `vide`,
 * `meta`, `text`/`sbtl`/`subt`) ; toute autre piste rend `null` (repères
 * temporels, indices : hors contrat), comme une piste texte d'une autre
 * entrée que `tx3g` ou `wvtt` (`stpp`, `stxt`). Un codec hors de la table est DÉCRIT par son type d'entrée.
 * Lève `unsupported` sur un contenu chiffré ; `RangeError` hors de l'entrée
 * (à appeler sous `bounded`).
 *
 * @param v - le corps de l'entrée (après son en-tête de boîte)
 * @param base - adresse de `v` dans la source, pour l'`offset` des refus
 */
export function readEntry(
  v: DataView,
  type: string,
  handler: string,
  stsdVersion: number,
  base: number,
  notes: Set<FormatNote>,
): Entry | null {
  if (type === "enca" || type === "encv")
    throw new FormatError("unsupported", "mp4", base);
  if (TEXT_HANDLERS.has(handler))
    return type === "tx3g" || type === "wvtt"
      ? { kind: "text", codec: type }
      : null;
  if (handler === "meta") {
    if (type !== "mett") return null;
    const [, next] = cString(v, 8);
    return { kind: "metadata", mime: cString(v, next)[0] };
  }
  if (handler === "soun") return audio(v, type, stsdVersion, base, notes);
  if (handler === "vide") return video(v, type, base);
  return null;
}

function audio(
  v: DataView,
  type: string,
  stsdVersion: number,
  base: number,
  notes: Set<FormatNote>,
): IAudioEntry {
  const s: IAudioState = {
    type,
    codec: type.trim(),
    description: undefined,
    channels: v.getUint16(16),
    bits: v.getUint16(18),
    sampleRate: v.getUint32(24) / 65536,
    little: false,
    float: false,
    order: null,
    priming: null,
  };
  // Description sonore QuickTime (QTFF) : version 1 (+16 octets), version 2
  // (fréquence en double, drapeaux de format). L'`AudioSampleEntryV1` d'ISO
  // (dans un `stsd` de version 1) garde la disposition de la version 0.
  const version = stsdVersion === 0 ? v.getUint16(8) : 0;
  if (version === 2) {
    s.sampleRate = v.getFloat64(32);
    s.channels = v.getUint32(40);
    s.bits = v.getUint32(48);
    s.float = (v.getUint32(52) & 1) !== 0;
    s.little = (v.getUint32(52) & 2) === 0;
  }
  const codec = AUDIO_CODECS.find((c) => c.entries.includes(type));
  let layout: DataView | null = null;
  // Les boîtes de l'entrée ; celles d'un `wave` (QuickTime) s'y ajoutent.
  const queue = [
    ...boxes(
      v,
      version === 2 ? 64 : version === 1 ? 44 : 28,
      v.byteLength,
      base,
    ),
  ];
  for (const b of queue) {
    const body = within(v, b.body, b.end);
    if (b.type === "chnl") layout = body;
    else if (b.type === "srat") s.sampleRate = body.getUint32(4);
    else if (b.type === "wave") queue.push(...boxes(v, b.body, b.end, base));
    else if (b.type === "sinf")
      throw new FormatError("unsupported", "mp4", base + b.start);
    else codec?.read[b.type]?.(body, s);
  }
  codec?.finish?.(s);
  if (layout !== null) {
    // `chnl` : ce que le conteneur dit prime ; illisible, c'est dit.
    const order = readChannelLayout(layout, s.channels);
    if (order === null) notes.add("channel-mask");
    else s.order = order;
  }
  return {
    kind: "audio",
    config: {
      codec: s.codec,
      sampleRate: s.sampleRate,
      numberOfChannels: s.channels,
      ...(s.description === undefined ? {} : { description: s.description }),
    },
    channelOrder: s.order,
    priming: s.priming,
  };
}

function video(v: DataView, type: string, base: number): IVideoEntry {
  const s: IVideoState = {
    type,
    codec: type.trim(),
    description: undefined,
  };
  const width = v.getUint16(24);
  const height = v.getUint16(26);
  const codec = VIDEO_CODECS.find((c) => c.entries.includes(type));
  let aspect: readonly [number, number] = [1, 1];
  let color: IVideoColorSpace | undefined;
  let interlaced: IVideoEntry["interlaced"] = "unknown";
  for (const b of boxes(v, 78, v.byteLength, base)) {
    const body = within(v, b.body, b.end);
    if (b.type === "pasp") aspect = [body.getUint32(0), body.getUint32(4)];
    else if (b.type === "colr") {
      const scheme = fourcc(body, 0);
      if (scheme === "nclx" || scheme === "nclc")
        color = colorSpace(
          body.getUint16(4),
          body.getUint16(6),
          body.getUint16(8),
          scheme === "nclx" && body.getUint8(10) >> 7 === 1,
        );
    } else if (b.type === "fiel")
      interlaced = body.getUint8(0) === 1 ? "progressive" : "fields";
    else if (b.type === "sinf")
      throw new FormatError("unsupported", "mp4", base + b.start);
    else codec?.read[b.type]?.(body, s);
  }
  codec?.finish?.(s);
  return {
    kind: "video",
    config: {
      codec: s.codec,
      codedWidth: width,
      codedHeight: height,
      ...(s.description === undefined ? {} : { description: s.description }),
      ...(aspect[0] === aspect[1] || aspect[1] === 0
        ? {}
        : {
            displayAspectWidth: width * aspect[0],
            displayAspectHeight: height * aspect[1],
          }),
      ...(color === undefined ? {} : { colorSpace: color }),
    },
    interlaced,
  };
}

const gcd = (a: number, b: number): number => (b === 0 ? a : gcd(b, a % b));

/** Ce que l'écrivain tire de l'entrée d'une piste. */
export interface IWrittenEntry {
  /** `stsd` entier. */
  readonly stsd: Uint8Array;
  /** Amorçage, en trames : dit par la liste de montage. */
  readonly priming: number;
  /** Pré-roulage, en secondes ; 0 = aucun. */
  readonly roll: number;
  /** Marque que la spec du codec exige dans `ftyp`. */
  readonly brand: string | null;
  /** Liste de montage exigée par la spec du codec, même sans amorçage. */
  readonly edit: boolean;
}

/**
 * La région d'une piste de sous-titres, d'après la taille affichée de la
 * vidéo (`width` × `height`, 0 sans vidéo) :
 *
 * - largeur de la vidéo, hauteur 0,15 × la sienne, posée par la matrice à
 *   0,85 × sa hauteur : la règle d'Apple pour une piste `sbtl` sans
 *   « Vertical Placement » (QTFF, « Subtitle track header size and
 *   placement » : place pour deux lignes, en bas de l'image) — et une région
 *   3GPP ordinaire (TS 26.245 §5.7 : taille dans `tkhd`, position par `tx`,
 *   `ty` entiers) ;
 * - taille de police 5 % de la hauteur de la vidéo, la taille par défaut
 *   d'une phrase WebVTT (W3C WebVTT §7.4 : « 5vh sans-serif »), jamais sous
 *   12 (la taille que tout terminal sait rendre, TS 26.245 §5.4) ni au-delà
 *   d'un octet (§5.15).
 */
export function textRegion(
  width: number,
  height: number,
): { width: number; height: number; ty: number; font: number } {
  const tall = Math.round(height * 0.15);
  return {
    width: Math.round(width),
    height: tall,
    ty: Math.round(height) - tall,
    font: Math.min(255, Math.max(12, Math.round(height * 0.05))),
  };
}

/**
 * La police de la table `ftab` : un des trois noms que tout terminal
 * reconnaît (TS 26.245 §5.4, écrit « Sans-Serif » ; §5.16 l'écrit
 * « Sans-serif »).
 */
const TX3G_FONT = "Sans-Serif";

/**
 * Écrit le `stsd` d'une piste : son entrée d'échantillon, et la boîte de
 * configuration que donne la table des codecs. `null` si aucun codec de la
 * table ne sait écrire cette piste. `frame` : la taille affichée de la vidéo
 * du film, pour la région d'une piste de sous-titres.
 */
export function writeEntry(
  track: INewTrack,
  frame: readonly [number, number] = [0, 0],
): IWrittenEntry | null {
  const w = new Writer();
  const entry = (type: string, body: () => void): Writer =>
    w.box(type, () => {
      w.zeros(6).u16(1);
      body();
    });
  let found: IWrittenCodec | null = null;
  let version = 0;
  if (track.kind === "metadata")
    entry("mett", () => w.u8(0).text(track.mime).u8(0));
  else if (track.kind === "text") {
    // `wvtt` ne s'écrit pas (D15 : ffmpeg ne le relit pas).
    if (track.codec !== "tx3g") return null;
    const region = textRegion(...frame);
    // `TextSampleEntry('tx3g')`, TS 26.245 §5.16.
    entry("tx3g", () => {
      // displayFlags 0 : ni défilement ni karaoké. Justification : centrée
      // (1) à l'horizontale, en bas (−1) à la verticale. Fond transparent
      // (alpha 0, §5.6). Boîte de texte par défaut = la région (`BoxRecord`
      // top, left, bottom, right).
      w.u32(0).u8(1).u8(0xff).u32(0);
      w.u16(0).u16(0).u16(region.height).u16(region.width);
      // Style par défaut (`StyleRecord`, §5.15) : startChar = endChar = 0,
      // police 1, sans style, blanc opaque (W3C WebVTT §7.4 : « rgba(255,255,255,1) »).
      w.u16(0).u16(0).u16(1).u8(0).u8(region.font).u32(0xffffffff);
      // « A font table shall follow » (§5.16) : une police, n° 1.
      w.box("ftab", () => w.u16(1).u16(1).u8(TX3G_FONT.length).text(TX3G_FONT));
    });
  } else if (track.kind === "audio") {
    const { sampleRate, numberOfChannels } = track.config;
    for (const c of AUDIO_CODECS) found ??= c.write(track.config, track);
    if (found === null) return null;
    const codec = found;
    // Au-delà de 65 535 Hz le champ 16.16 ne suffit plus : entrée de
    // version 1 (`samplerate` = 1 << 16), dans un `stsd` de version 1, et
    // boîte `srat` (ISO/IEC 14496-12 §12.2.3 ; syntaxe `AudioSampleEntryV1`
    // de codecs.json, où `SamplingRateBox` vient en tête des boîtes) — sauf
    // si la spec du codec fixe elle-même le champ (`rate`).
    const rate = codec.rate ?? sampleRate;
    version = rate > 65535 ? 1 : 0;
    entry(codec.type, () => {
      w.u16(version)
        .zeros(6)
        .u16(codec.channels ?? numberOfChannels)
        .u16(codec.bits ?? 16);
      w.u32(0)
        .u16(version === 1 ? 1 : rate)
        .u16(0);
      if (version === 1) w.full("srat", 0, 0, () => w.u32(sampleRate));
      codec.config(w);
    });
  } else {
    const {
      codedWidth,
      codedHeight,
      displayAspectWidth: wide,
      displayAspectHeight: tall,
    } = track.config;
    for (const c of VIDEO_CODECS) found ??= c.write(track.config, null);
    if (found === null) return null;
    const codec = found;
    entry(codec.type, () => {
      w.zeros(16).u16(codedWidth).u16(codedHeight);
      w.u32(0x480000).u32(0x480000).u32(0).u16(1).zeros(32).u16(24).u16(65535);
      codec.config(w);
      if (wide !== undefined && tall !== undefined) {
        const h = wide * codedHeight;
        const v = tall * codedWidth;
        w.box("pasp", () => w.u32(h / gcd(h, v)).u32(v / gcd(h, v)));
      }
      const color = track.config.colorSpace;
      if (color !== undefined)
        w.box("colr", () => {
          w.text("nclx");
          for (const code of colorCodes(color)) w.u16(code);
          w.u8(color.fullRange ? 0x80 : 0);
        });
      // Le contrat ne dit pas l'ordre des trames : seul « progressif » s'écrit.
      if (track.interlaced === "progressive")
        w.box("fiel", () => w.u8(1).u8(0));
    });
  }
  const stsd = new Writer();
  stsd.full("stsd", version, 0, () => stsd.u32(1).bytes(w.done()));
  return {
    stsd: stsd.done(),
    priming:
      track.kind !== "audio"
        ? 0
        : (track.delay?.primingFrames ?? found?.priming ?? 0),
    roll: found?.roll ?? 0,
    brand: found?.brand ?? null,
    edit: found?.edit === true,
  };
}
