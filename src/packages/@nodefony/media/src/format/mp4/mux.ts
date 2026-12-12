/**
 * Écriture MP4 FRAGMENTÉE (ISO/IEC 14496-12 §8.8, D15) : `ftyp` + `moov`
 * (avec `mvex`), puis un `moof` + `mdat` par fragment, puis `mfra`. Une
 * coupure ne perd que le fragment en cours ; adresses relatives au `moof` et
 * `tfdt` sur 64 bits : aucune limite de 4 Gio. Le MP4 progressif (`moov` en
 * tête d'un fichier fini) n'est pas écrit ici : c'est le travail de ffmpeg,
 * côté serveur.
 *
 * Multiplexe, n'encode rien : les échantillons arrivent compressés, la
 * configuration du codec sous la forme de WebCodecs. Le cycle de vie,
 * l'ordre et le découpage en fragments viennent du socle (`ChunkedMuxer`).
 *
 * `Mp4Segmenter` (D17) écrit les mêmes octets en SEGMENTS fermés : une
 * section d'initialisation, puis des segments fMP4 (RFC 8216 §3.3), sans
 * aucun retour en arrière — ni `mehd`, ni `mfra`.
 */
import { viewOf } from "../core/bytes";
import { ChunkedMuxer } from "../core/mux";
import type { IChunkOptions, IMuxSample } from "../core/mux";
import type { IByteSink, INewTrack, ISegmentSink } from "../core/types";
import { textRegion, writeEntry } from "./entry";
import type { IWrittenEntry } from "./entry";
import { Writer } from "./writer";

/** Les réglages de l'écrivain MP4. */
export interface IMp4MuxerOptions extends IChunkOptions {
  /**
   * Gestionnaire (`hdlr`) des pistes de sous-titres : `sbtl` par défaut
   * (« Subtitle media » de QuickTime ; essai du 2026-12-11 : seul `sbtl` est
   * proposé en sous-titres par QuickTime Player), `text` pour la norme 3GPP
   * stricte (TS 26.245 §5.13).
   */
  readonly textHandler?: "sbtl" | "text";
}

/** Ce que l'écrivain tient d'une piste : son entrée d'échantillon, son index. */
interface IWritten extends IWrittenEntry {
  /** `tfra` : instant, adresse du `moof`, rang du `traf` — par fragment qui s'ouvre sur un point d'accès. */
  readonly index: number[];
}

export { textSamples } from "./text";

/** L'écrivain MP4 fragmenté. */
export class Mp4Muxer extends ChunkedMuxer {
  readonly #written = new Map<INewTrack, IWritten>();
  #sequence = 0;
  /** Adresse, dans la cible, de la durée de `mehd`. */
  #durationAt = 0;
  readonly #textHandler: "sbtl" | "text";

  constructor(sink: IByteSink, options: IMp4MuxerOptions = {}) {
    super(sink, "mp4", options);
    this.#textHandler = options.textHandler ?? "sbtl";
  }

  /** L'entrée d'échantillon dit si la piste s'écrit : un codec hors de la table est refusé ici. */
  protected accept(track: INewTrack): void {
    const entry = writeEntry(track);
    if (entry === null) throw this.fail("unsupported");
    this.#written.set(track, { ...entry, index: [] });
  }

  /** Écrire l'index (`mfra`) et la durée (`mehd`) : un fichier, pas des segments. */
  protected get indexed(): boolean {
    return true;
  }

  protected async header(): Promise<void> {
    const w = new Writer();
    // Marques (brands.json) : `iso6` en tête, `isom` (exigée par FLAC dans
    // ISO BMFF §3.1), et celles qu'exige la spec d'un codec écrit (`iso2`
    // pour Opus §4.1, `av01` pour AV1 §2.1). Ce que `iso6` exige des
    // boîtes est dans le texte ISO [NV].
    const brands = new Set(["iso6", "isom"]);
    for (const { brand } of this.#written.values())
      if (brand !== null) brands.add(brand);
    w.box("ftyp", () =>
      w
        .text("iso6")
        .u32(0)
        .text([...brands].join("")),
    );
    const empty = (type: string, words: number): Writer =>
      w.full(type, 0, 0, () => w.zeros(words * 4));
    w.box("moov", () => {
      w.full("mvhd", 0, 0, () =>
        w
          .zeros(8)
          .u32(1000)
          .u32(0)
          .u32(0x10000)
          .u16(0x100)
          .zeros(10)
          .u32(0x10000)
          .zeros(12)
          .u32(0x10000)
          .zeros(12)
          .u32(0x40000000)
          .zeros(24)
          .u32(this.tracks.length + 1),
      );
      // La taille affichée de la première vidéo : la région des sous-titres.
      const film = this.tracks.find((t) => t.track.kind === "video")?.track;
      const frame: [number, number] =
        film?.kind === "video"
          ? [
              film.config.displayAspectWidth !== undefined &&
              film.config.displayAspectHeight !== undefined
                ? (film.config.codedHeight * film.config.displayAspectWidth) /
                  film.config.displayAspectHeight
                : film.config.codedWidth,
              film.config.codedHeight,
            ]
          : [0, 0];
      for (const { id, track } of this.tracks) {
        const video = track.kind === "video" ? track : null;
        const audio = track.kind === "audio" ? track : null;
        const text = track.kind === "text" ? track : null;
        const region = textRegion(...frame);
        const width = video?.config.codedWidth ?? 0;
        const height = video?.config.codedHeight ?? region.height;
        const shown =
          video?.config.displayAspectWidth !== undefined &&
          video.config.displayAspectHeight !== undefined
            ? (height * video.config.displayAspectWidth) /
              video.config.displayAspectHeight
            : text === null
              ? width
              : region.width;
        // Rotation par quarts de tour, l'image ramenée dans le cadre.
        const turn = (video?.rotation ?? 0) / 90;
        const cos = [1, 0, -1, 0][turn] ?? 1;
        const sin = [0, 1, 0, -1][turn] ?? 0;
        const written = this.#written.get(track);
        const priming =
          audio === null
            ? 0
            : Math.round(
                ((written?.priming ?? 0) * track.timescale) /
                  audio.config.sampleRate,
              );
        const language = track.language ?? "und";
        const packed = /^[a-z]{3}$/.test(language) ? language : "und";
        w.box("trak", () => {
          w.full("tkhd", 0, track.isDefault ? 3 : 2, () =>
            w
              .zeros(8)
              .u32(id)
              .zeros(16)
              // `layer` : −1, devant la vidéo (« More negative layer values
              // are towards the viewer », TS 26.245 §5.7).
              .u16(text === null ? 0 : 0xffff)
              .u16(0)
              .u16(audio === null ? 0 : 0x100)
              .u16(0)
              .u32(cos * 0x10000)
              .u32(sin * 0x10000)
              .u32(0)
              .u32(-sin * 0x10000)
              .u32(cos * 0x10000)
              .u32(0)
              .u32((turn === 1 ? height : turn === 2 ? shown : 0) * 0x10000)
              .u32(
                (text !== null
                  ? region.ty
                  : turn === 2
                    ? height
                    : turn === 3
                      ? shown
                      : 0) * 0x10000,
              )
              .u32(0x40000000)
              .u32(shown * 0x10000)
              .u32(height * 0x10000),
          );
          // L'amorçage du codec, dit par une liste de montage que les
          // lecteurs appliquent ; la durée du montage reste ouverte.
          if (priming > 0 || written?.edit === true)
            w.box("edts", () =>
              w.full("elst", 0, 0, () =>
                w.u32(1).u32(0).u32(priming).u32(0x10000),
              ),
            );
          w.box("mdia", () => {
            w.full("mdhd", 0, 0, () =>
              w
                .zeros(8)
                .u32(track.timescale)
                .u32(0)
                .u16(
                  [0, 1, 2].reduce(
                    (code, i) => code * 32 + packed.charCodeAt(i) - 96,
                    0,
                  ),
                )
                .u16(0),
            );
            if (packed !== language)
              w.full("elng", 0, 0, () => w.text(language).u8(0));
            w.full("hdlr", 0, 0, () =>
              w
                .u32(0)
                .text(
                  video !== null
                    ? "vide"
                    : audio !== null
                      ? "soun"
                      : text !== null
                        ? this.#textHandler
                        : "meta",
                )
                .zeros(12)
                .text(track.label ?? "")
                .u8(0),
            );
            w.box("minf", () => {
              if (video !== null) w.full("vmhd", 0, 1, () => w.zeros(8));
              else if (audio !== null) empty("smhd", 1);
              else empty("nmhd", 0);
              w.box("dinf", () =>
                w.full("dref", 0, 0, () =>
                  w.u32(1).full("url ", 0, 1, () => {}),
                ),
              );
              w.box("stbl", () => {
                // La région d'une piste texte n'est connue qu'ici (la vidéo).
                w.bytes(
                  (text === null ? written : writeEntry(text, frame))?.stsd ??
                    new Uint8Array(0),
                );
                empty("stts", 1);
                empty("stsc", 1);
                empty("stsz", 2);
                empty("stco", 1);
              });
            });
          });
          // Le rôle (`KindBox`, 14496-12 : deux chaînes terminées par un zéro).
          if (text !== null && text.role !== null) {
            const { scheme, value } = text.role;
            w.box("udta", () =>
              w.full("kind", 0, 0, () =>
                w.text(scheme).u8(0).text(value).u8(0),
              ),
            );
          }
        });
      }
      w.box("mvex", () => {
        // `mehd` est facultative (14496-12, `mvex`) ; sans retour en
        // arrière, sa durée resterait fausse.
        if (this.indexed)
          w.full("mehd", 1, 0, () => {
            this.#durationAt = w.length;
            w.u64(0);
          });
        for (const { id } of this.tracks)
          w.full("trex", 0, 0, () => w.u32(id).u32(1).zeros(12));
      });
    });
    await this.emit(w.done());
  }

  protected async chunk(samples: readonly IMuxSample[]): Promise<void> {
    const groups = this.tracks
      .map((t) => ({ t, list: samples.filter((s) => s.trackId === t.id) }))
      .filter((g) => g.list.length > 0);
    const w = new Writer();
    const offsets: number[] = [];
    w.box("moof", () => {
      w.full("mfhd", 0, 0, () => w.u32(++this.#sequence));
      groups.forEach(({ t, list }, rank) => {
        const first = list.at(0);
        if (first === undefined) return;
        const flag = (s: IMuxSample): number => (s.key ? 0x2000000 : 0x1010000);
        const duration = (i: number): number => {
          const next = list.at(i + 1);
          return next === undefined
            ? (list[i]?.duration ?? 0)
            : next.dts - (list[i]?.dts ?? 0);
        };
        // Durée ou drapeaux identiques dans tout le fragment : dits une fois.
        const steady = list.every((_, i) => duration(i) === duration(0));
        const alike = list.every((s) => s.key === first.key);
        const shifted = list.some((s) => s.pts !== null && s.pts !== s.dts);
        const written = this.#written.get(t.track);
        if (first.key) written?.index.push(first.dts, this.position, rank + 1);
        const roll = written?.roll ?? 0;
        w.box("traf", () => {
          w.full(
            "tfhd",
            0,
            0x20000 | (steady ? 8 : 0) | (alike ? 0x20 : 0),
            () => {
              w.u32(t.id);
              if (steady) w.u32(duration(0));
              if (alike) w.u32(flag(first));
            },
          );
          w.full("tfdt", 1, 0, () => w.u64(first.dts));
          w.full(
            "trun",
            1,
            0x201 |
              (steady ? 0 : 0x100) |
              (alike ? 0 : 0x400) |
              (shifted ? 0x800 : 0),
            () => {
              w.u32(list.length);
              offsets.push(w.length);
              w.u32(0);
              list.forEach((s, i) => {
                if (!steady) w.u32(duration(i));
                w.u32(s.data.length);
                if (!alike) w.u32(flag(s));
                if (shifted) w.u32((s.pts ?? s.dts) - s.dts);
              });
            },
          );
          // Pré-roulage (ISO/IEC 14496-12 §10.1) : combien d'échantillons
          // décoder avant celui qu'on veut entendre. Le groupe est décrit
          // dans le fragment même (index au-delà de 0x10000) : la durée
          // d'un paquet n'est connue qu'ici.
          if (roll > 0 && duration(0) > 0) {
            w.full("sbgp", 0, 0, () =>
              w.text("roll").u32(1).u32(list.length).u32(0x10001),
            );
            w.full("sgpd", 1, 0, () =>
              w
                .text("roll")
                .u32(2)
                .u32(1)
                .u16(
                  65536 -
                    Math.min(
                      32768,
                      Math.ceil((roll * t.track.timescale) / duration(0)),
                    ),
                ),
            );
          }
        });
      });
    });
    let size = w.length + 8;
    groups.forEach(({ list }, rank) => {
      w.patch(offsets[rank] ?? 0, size);
      for (const s of list) size += s.data.length;
    });
    // Adresses relatives au `moof` sur 32 bits signés : un fragment ne les dépasse pas.
    if (size >= 2 ** 31) throw this.fail("limit");
    // Le fragment part en une écriture : entier dans la cible, ou absent.
    const out = new Uint8Array(size);
    out.set(w.done());
    viewOf(out).setUint32(w.length, size - w.length);
    out.set([109, 100, 97, 116], w.length + 4);
    let at = w.length + 8;
    for (const { list } of groups)
      for (const s of list) {
        out.set(s.data, at);
        at += s.data.length;
      }
    await this.emit(out);
  }

  protected async trailer(): Promise<void> {
    const w = new Writer();
    w.box("mfra", () => {
      for (const { id, track } of this.tracks) {
        const index = this.#written.get(track)?.index ?? [];
        w.full("tfra", 1, 0, () => {
          w.u32(id)
            .u32(0)
            .u32(index.length / 3);
          for (let i = 0; i < index.length; i += 3)
            w.u64(index[i] ?? 0)
              .u64(index[i + 1] ?? 0)
              .u8(index[i + 2] ?? 1)
              .u8(1)
              .u8(1);
        });
      }
      w.full("mfro", 0, 0, () => w.u32(w.length + 4));
    });
    await this.emit(w.done());
    // La durée, si la cible sait revenir en arrière : `mehd`, en ms.
    if (this.sink.writeAt !== undefined) {
      const duration = new Writer().u64(
        Math.round(
          1000 * Math.max(...this.tracks.map((t) => t.end / t.track.timescale)),
        ),
      );
      await this.sink.writeAt(this.#durationAt, duration.done());
    }
  }
}

/** Les réglages du découpage en segments. */
export interface IMp4SegmenterOptions extends IMp4MuxerOptions {
  /**
   * Durée visée d'un segment, en s ; 6 par défaut. Un segment se ferme AVANT
   * le fragment qui la dépasserait : aucun ne la dépasse, sauf un fragment
   * seul plus long (groupe d'images plus long que le segment). La
   * `EXT-X-TARGETDURATION` (RFC 8216 §4.3.3.1) se déclare donc d'ici.
   */
  readonly segmentSeconds?: number;
}

/**
 * Le MP4 fragmenté en segments fermés (D17) : la section d'initialisation au
 * `start`, puis un segment de plusieurs fragments chaque `segmentSeconds`,
 * le dernier au `finish`. Bout à bout, ils forment un MP4 fragmenté.
 */
export class Mp4Segmenter extends Mp4Muxer {
  readonly #target: ISegmentSink;
  readonly #seconds: number;
  /** Les fragments du segment en cours. */
  #parts: Uint8Array[] = [];
  #sequence = 0;
  /** Début et point d'accès du segment en cours (piste pilote), sa fin. */
  #first: { readonly at: number; readonly key: boolean } | null = null;
  #end = 0;

  constructor(target: ISegmentSink, options: IMp4SegmenterOptions = {}) {
    // Les octets ne vont pas à une cible : `emit` les garde. Seule la
    // fermeture passe (fin de l'enregistrement).
    super(
      { write: () => Promise.resolve(), close: () => target.close() },
      options,
    );
    this.#target = target;
    this.#seconds = options.segmentSeconds ?? 6;
  }

  protected override get indexed(): boolean {
    return false;
  }

  protected override async emit(bytes: Uint8Array): Promise<void> {
    this.position += bytes.length;
    if (this.#sequence === 0) {
      this.#sequence = 1;
      await this.#target.segment({
        kind: "init",
        sequence: 0,
        bytes,
        startS: 0,
        durationS: 0,
        independent: true,
      });
    } else this.#parts.push(bytes);
  }

  protected override async chunk(
    samples: readonly IMuxSample[],
  ): Promise<void> {
    const pilot =
      this.tracks.find((t) => t.track.kind === "video") ?? this.tracks.at(0);
    const own = samples.filter((s) => s.trackId === pilot?.id);
    const head = own.at(0);
    const tail = own.at(-1);
    if (pilot !== undefined && head !== undefined && tail !== undefined) {
      const scale = pilot.track.timescale;
      const end = (tail.dts + tail.duration) / scale;
      if (this.#first !== null && end - this.#first.at > this.#seconds)
        await this.#close();
      this.#first ??= { at: head.dts / scale, key: head.key };
      this.#end = end;
    }
    await super.chunk(samples);
  }

  protected override async trailer(): Promise<void> {
    await this.#close();
  }

  /** Ferme le segment en cours : ses fragments, en une fois. */
  async #close(): Promise<void> {
    if (this.#parts.length === 0) return;
    const bytes = new Uint8Array(this.#parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of this.#parts) {
      bytes.set(p, at);
      at += p.length;
    }
    const first = this.#first;
    this.#parts = [];
    this.#first = null;
    await this.#target.segment({
      kind: "media",
      sequence: this.#sequence++,
      bytes,
      startS: first?.at ?? this.#end,
      durationS: first === null ? 0 : this.#end - first.at,
      independent: first?.key ?? false,
    });
  }
}
