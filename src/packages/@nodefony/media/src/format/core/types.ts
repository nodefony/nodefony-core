/**
 * Le contrat commun des conteneurs (ADR `0034-media-contrat.md`, D15) :
 * démultiplexer, multiplexer, jamais décoder. Des types seuls — aucun octet
 * de code. Les configurations ont la FORME de celles de WebCodecs sans en
 * importer le type : une entrée isomorphe ne nomme pas `AudioDecoderConfig`.
 */

/** Où lire : des plages d'octets, jamais un fichier entier. */
export interface IByteSource {
  /** Taille si connue (fichier, Content-Length) ; null en direct. */
  readonly size: number | null;
  /** Au plus `length` octets depuis `offset` ; moins = fin de la source. */
  read(
    offset: number,
    length: number,
    signal?: AbortSignal,
  ): Promise<Uint8Array>;
}

/** Où écrire. `writeAt` seulement si la cible sait revenir en arrière. */
export interface IByteSink {
  write(chunk: Uint8Array): Promise<void>;
  writeAt?(offset: number, chunk: Uint8Array): Promise<void>;
  close(): Promise<void>;
}

export type ContainerFormat =
  | "mp4"
  | "wav"
  | "matroska"
  | "webm"
  | "ogg"
  | "flac"
  | "mp3"
  | "adts"
  | "mpegts"
  | "mpegps"
  | "avi"
  | "flv";

export type Speaker =
  | "FL"
  | "FR"
  | "FC"
  | "LFE"
  | "BL"
  | "BR"
  | "FLC"
  | "FRC"
  | "BC"
  | "SL"
  | "SR"
  | "TC"
  | "TFL"
  | "TFC"
  | "TFR"
  | "TBL"
  | "TBC"
  | "TBR";

/** Forme de `AudioDecoderConfig` (WebCodecs), sans type DOM. */
export interface IAudioConfig {
  /** `"flac"`, `"opus"`, `"mp4a.40.2"`, `"pcm-s24"`, `"ac-3"`… */
  readonly codec: string;
  readonly sampleRate: number;
  readonly numberOfChannels: number;
  readonly description?: Uint8Array;
}

/**
 * Forme de `VideoColorSpaceInit` (WebCodecs). EXTENSION du contrat écrit en
 * D15 (qui cite `colr` sans lui donner de champ) : optionnelle, absente si
 * le conteneur ne dit rien ; un champ vaut `null` quand sa valeur n'a pas de
 * nom dans WebCodecs.
 */
export interface IVideoColorSpace {
  readonly primaries: string | null;
  readonly transfer: string | null;
  readonly matrix: string | null;
  readonly fullRange: boolean;
}

/** Forme de `VideoDecoderConfig` (WebCodecs), sans type DOM. */
export interface IVideoConfig {
  /** `"avc1.64001f"`, `"hvc1.1.6.L93.B0"`, `"av01.0.04M.08"`, `"vp09.00.10.08"`… */
  readonly codec: string;
  /** `avcC`, `hvcC`, `av1C` ; absente = Annex B. */
  readonly description?: Uint8Array;
  readonly codedWidth: number;
  readonly codedHeight: number;
  readonly displayAspectWidth?: number;
  readonly displayAspectHeight?: number;
  readonly colorSpace?: IVideoColorSpace;
}

export interface ITrackBase {
  readonly id: number;
  /** Ticks par seconde des horodatages de la piste. */
  readonly timescale: number;
  readonly durationTicks: number | null;
  /**
   * Tel que le conteneur le dit, sans conversion : ISO 639-2 (`fra`, `mdhd`
   * d'un MP4 — le code qu'emploient aussi `trackLabel` et `trackRole`) ou
   * BCP 47 (`elng`, Matroska).
   */
  readonly language?: string;
  readonly label?: string;
  readonly isDefault: boolean;
  /** Le codec est-il dans le registre WebCodecs ? Sinon : serveur seulement. */
  readonly webCodecs: boolean;
}

export interface IAudioTrack extends ITrackBase {
  readonly kind: "audio";
  readonly config: IAudioConfig;
  /** Ordre des canaux tel que le conteneur le dit ; null s'il ne dit rien. */
  readonly channelOrder: readonly Speaker[] | null;
  /** Amorçage et remplissage, en trames : rendus, jamais appliqués. */
  readonly delay: {
    readonly primingFrames: number;
    readonly paddingFrames: number | null;
  } | null;
}

export interface IVideoTrack extends ITrackBase {
  readonly kind: "video";
  readonly config: IVideoConfig;
  /**
   * Le début de la présentation, en ticks de la piste : l'instant que la liste
   * de montage (`elst`, ISO/IEC 14496-12 §8.6.6) place à 0 — les deux images
   * de retard d'un encodage avec images B, par exemple. Rendu, jamais
   * appliqué (comme l'amorçage du son) ; absent : 0.
   */
  readonly startTicks?: number;
  /**
   * La fin de la présentation, en s depuis le début de la présentation
   * (`startTicks`) : la dernière image affichée plus sa durée — pas la
   * dernière décodée (images B). Une liste de montage d'UN segment la dit
   * (`segment_duration` / échelle du film, ISO/IEC 14496-12 §8.6.6 [NV]) ;
   * sinon la fin des échantillons plus le décalage de composition du premier
   * (le premier décodé est le premier montré : une image clé fermée en tête),
   * ou, fragmenté, `max(cts + durée)` du dernier fragment. Un montage vide en
   * tête et `media_rate` ne sont pas lus. Absent : inconnue.
   */
  readonly endS?: number;
  readonly rotation: 0 | 90 | 180 | 270;
  readonly interlaced: "progressive" | "fields" | "unknown";
}

export interface IMetadataTrack extends ITrackBase {
  readonly kind: "metadata";
  /** `"application/vnd.nodefony.scene+json"`… */
  readonly mime: string;
}

/**
 * Le rôle d'une piste, tel que l'écrit la boîte `kind` d'ISO/IEC 14496-12
 * (`udta`, `schemeURI` + `value`) : rendu BRUT, jamais interprété. Pour des
 * sous-titres, le schéma de rôles DASH : `urn:mpeg:dash:role:2011`, valeur
 * `subtitle` ou `caption` (DASH-IF IOP Part 9 V5.0.0, §5.1.1).
 */
export interface ITrackRole {
  readonly scheme: string;
  readonly value: string;
}

/**
 * Une piste de sous-titres (ADR `0034-media-contrat.md`, D15, « Les
 * sous-titres ») : des phrases horodatées, lues par `readTextSample`,
 * écrites par `textSamples`. `tx3g` : 3GPP TS 26.245 ; `wvtt` : WebVTT dans
 * ISO/IEC 14496-30 (lu seulement).
 */
export interface ITextTrack extends ITrackBase {
  readonly kind: "text";
  readonly codec: "tx3g" | "wvtt";
  /** La boîte `kind` de la piste ; `null` si elle n'en a pas. */
  readonly role: ITrackRole | null;
}

/** Une phrase horodatée d'une piste de sous-titres. */
export interface ITextCue {
  /** Début, en ticks de la piste. */
  readonly start: number;
  /** Fin (exclue), en ticks de la piste. */
  readonly end: number;
  /** Le texte, lignes séparées par `\n` ; brut (balises WebVTT comprises en `wvtt`). */
  readonly text: string;
  /** Les réglages WebVTT d'un `sttg` (W3C WebVTT §4.4), tels quels ; absents en `tx3g`. */
  readonly settings?: string;
}

export type ITrack = IAudioTrack | IVideoTrack | IMetadataTrack | ITextTrack;

/** Ce que `IMuxer.addTrack` reçoit : une piste sans ce que l'écrivain attribue. */
export type INewTrack =
  | Omit<IAudioTrack, "id" | "durationTicks">
  | Omit<IVideoTrack, "id" | "durationTicks">
  | Omit<IMetadataTrack, "id" | "durationTicks">
  | Omit<ITextTrack, "id" | "durationTicks">;

export interface ISample {
  readonly trackId: number;
  /** Ordre de décodage ; null si le conteneur ne le dit pas. */
  readonly dts: number | null;
  /** Instant d'affichage ; null si irreconstructible. */
  readonly pts: number | null;
  readonly duration: number;
  readonly key: boolean;
  readonly data: Uint8Array;
  /** Trames à jeter au début ou à la fin de ce morceau (Opus, MP3, AAC). */
  readonly discard?: { readonly start: number; readonly end: number };
}

/** Les anomalies tolérées : le lecteur continue, et le dit. */
export type FormatNote =
  | "size-unknown"
  | "no-index"
  | "continuity"
  | "discontinuity"
  | "chain"
  | "pmt-change"
  | "duration-estimated"
  | "sbr-implicit"
  | "no-pts"
  | "tag-skipped"
  | "channel-mask"
  | "edit-list"
  | "field-pictures";

export interface IMediaInfo {
  readonly format: ContainerFormat;
  readonly durationS: number | null;
  readonly tracks: readonly ITrack[];
  readonly tags: Readonly<Record<string, string>>;
  readonly seekable: boolean;
  readonly notes: readonly FormatNote[];
}

export interface IDemuxer {
  open(signal?: AbortSignal): Promise<IMediaInfo>;
  /** Dans l'ordre du fichier, c'est-à-dire de DÉCODAGE, toutes pistes entrelacées. */
  samples(options?: {
    readonly tracks?: readonly number[];
    readonly signal?: AbortSignal;
  }): AsyncIterableIterator<ISample>;
  /** Se place sur le dernier point d'accès ≤ t ; rend l'instant réel, en s. */
  seek(seconds: number, signal?: AbortSignal): Promise<number>;
  close(): Promise<void>;
}

/**
 * Un segment fermé d'un enregistrement découpé (D17) : il ne changera plus,
 * sa taille est connue — la forme que tout support accepte.
 */
export interface IRecordedSegment {
  /**
   * `init` : `ftyp` + `moov`, la section d'initialisation (`EXT-X-MAP`,
   * RFC 8216 §4.3.2.5) ; `media` : un segment fMP4, `moof` + `mdat` (§3.3).
   */
  readonly kind: "init" | "media";
  /** 0 pour l'initialisation, puis 1, 2, … dans l'ordre. */
  readonly sequence: number;
  readonly bytes: Uint8Array;
  /** Début, en s, à l'horloge de la piste pilote (la vidéo, sinon la première). */
  readonly startS: number;
  /** Durée, en s (`EXTINF`) ; 0 pour l'initialisation. */
  readonly durationS: number;
  /** S'ouvre sur un point d'accès de la piste pilote : se décode seul. */
  readonly independent: boolean;
}

/** Où vont les segments d'un enregistrement découpé (D17). */
export interface ISegmentSink {
  segment(segment: IRecordedSegment): Promise<void>;
  /** Plus aucun segment : l'enregistrement est fini. */
  close(): Promise<void>;
}

export interface IMuxer {
  addTrack(track: INewTrack): number;
  /** En-tête : `ftyp` + `moov`, RIFF, EBML, OpusHead… */
  start(): Promise<void>;
  /** `order` si le dts recule dans une piste. */
  write(sample: ISample): Promise<void>;
  /** Ferme le fragment, le cluster ou la page en cours. */
  flush(): Promise<void>;
  /** Index, durée, tailles (par `writeAt` si possible). */
  finish(): Promise<void>;
}

export interface IFormatLimits {
  /** Un `moov`, une PMT, un ID3v2 : 64 Mio par défaut. */
  readonly maxHeaderBytes: number;
  /** 64 Mio par défaut. */
  readonly maxSampleBytes: number;
  /** 1 Mio par défaut ; une image d'étiquette au-delà est sautée. */
  readonly maxTagBytes: number;
  /** Imbrication des boîtes et éléments : 32. */
  readonly maxDepth: number;
  /** Entrées d'une table : 2^24. */
  readonly maxEntries: number;
}

/** Les refus codés (D11) : seuls ces codes font partie du contrat. */
export type FormatReason =
  | "signature"
  | "truncated"
  | "corrupt"
  | "unsupported"
  | "limit"
  | "seek"
  | "order"
  | "state"
  | "aborted";
