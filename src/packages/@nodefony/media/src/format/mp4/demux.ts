/**
 * Lecture MP4 / ISO BMFF (ISO/IEC 14496-12), progressif et fragmenté (D15).
 * Démultiplexe, ne décode rien : les pistes, leur configuration sous la forme
 * de WebCodecs, et leurs échantillons compressés horodatés, dans l'ordre du
 * fichier — celui de DÉCODAGE.
 *
 * - Jamais le fichier en mémoire : le `moov` (borné par `maxHeaderBytes`) et
 *   une fenêtre de lecture. Les tables d'échantillons ne sont ni copiées ni
 *   développées : chaque piste les parcourt en place, par un curseur.
 * - Les horodatages sont ceux du média : la liste de montage (`elst`) est
 *   signalée (`edit-list`) et rendue en amorçage, jamais appliquée.
 * - Tout ce qui vient du fichier est borné avant d'être cru : seule
 *   `FormatError` sort d'ici.
 */
import { bounded, bytesOf, fourcc, u64, viewOf, within } from "../core/bytes";
import { inWebCodecs } from "../core/codecs";
import { DEFAULT_LIMITS, FormatError } from "../core/error";
import { ByteWindow } from "../core/window";
import type {
  FormatReason,
  FormatNote,
  IByteSource,
  IDemuxer,
  IFormatLimits,
  IMediaInfo,
  ISample,
  ITrack,
  ITrackRole,
} from "../core/types";
import { boxAt, boxes } from "./boxes";
import { cString, readEntry } from "./entry";
import type { Entry } from "./entry";

const fail = (reason: FormatReason, offset: number): FormatError =>
  new FormatError(reason, "mp4", offset);

const EMPTY = new Uint8Array(0);

/** Les boîtes qui peuvent ouvrir un fichier ISO BMFF. */
const TOP = new Set([
  "ftyp",
  "styp",
  "moov",
  "moof",
  "mdat",
  "free",
  "skip",
  "wide",
  "sidx",
  "pnot",
]);

/** Les conteneurs purs que le parcours du `moov` descend. */
const CONTAINERS = new Set([
  "moov",
  "trak",
  "edts",
  "mdia",
  "minf",
  "dinf",
  "stbl",
  "mvex",
  "udta",
]);

/** Étiquettes iTunes courantes → noms usuels ; les autres gardent leurs quatre caractères. */
const TAGS: Readonly<Record<string, string>> = {
  "©nam": "title",
  "©ART": "artist",
  "©alb": "album",
  "©day": "date",
  "©too": "encoder",
  "©cmt": "comment",
  "©gen": "genre",
  "©wrt": "composer",
  aART: "album_artist",
};

/** Une table d'une boîte : la vue de ses entrées, et leur nombre — vérifié. */
interface ITable {
  readonly v: DataView;
  readonly n: number;
}

/** Une piste en cours de lecture : ce que le `moov` en dit, tables en place. */
interface IBuild {
  /** Adresse du `trak` dans la source, pour l'`offset` des refus. */
  at: number;
  id: number;
  enabled: boolean;
  rotation: 0 | 90 | 180 | 270;
  timescale: number;
  duration: number;
  language?: string;
  label?: string;
  /** La boîte `kind` (14496-12, dans `udta`), brute. */
  role: ITrackRole | null;
  handler: string;
  stsd: DataView | null;
  stsdAt: number;
  stts: ITable | null;
  ctts: ITable | null;
  stsc: ITable | null;
  stss: ITable | null;
  /** Tailles : table (`bits` par entrée) ou taille uniforme. */
  sizes: ITable | null;
  bits: number;
  uniform: number;
  count: number;
  chunks: ITable | null;
  wide: boolean;
  /** Liste de montage : temps média du premier montage non vide, durée (ticks du film). */
  edit: { time: number; duration: number; plain: boolean } | null;
  /** Valeurs par défaut des fragments (`trex`) : durée, taille, drapeaux. */
  trex: readonly [number, number, number];
  /** PCM : trames regroupées par paquets (au plus 1024, sans franchir un morceau). */
  packed: boolean;
  /** Fragments sans `tfdt` : le dts qui suit le dernier échantillon lu. */
  next: number;
  /** Fin des échantillons du `moov` (somme de `stts`) : le dts du premier fragment sans `tfdt`. */
  base: number;
  /** `dref` : chaque entrée est-elle dans ce fichier (drapeau `self-contained`) ? */
  local: boolean[];
  entry: Entry | null;
}

/** Une suite d'échantillons d'un fragment (`trun`), parcourue en place. */
interface IRun {
  readonly t: IBuild;
  readonly v: DataView;
  readonly flags: number;
  first: number | null;
  readonly defaults: readonly [number, number, number];
  left: number;
  p: number;
  offset: number;
  dts: number;
  /** Son `traf` porte un `tfdt` : le dts ne dépend pas des fragments d'avant. */
  readonly timed: boolean;
}

/** Un fragment de l'index : son adresse et l'instant de son début, en s. */
interface IFragment {
  readonly offset: number;
  readonly t: number;
  /** Parcours complet (`#scan`) : le dts qui suit, par piste, à l'entrée du fragment. */
  readonly next?: readonly number[];
}

/** Un échantillon situé, avant lecture de ses octets. */
interface IHead {
  offset: number;
  size: number;
  dts: number;
  cts: number;
  dur: number;
  key: boolean;
}

/**
 * Le curseur d'une piste progressive : avance d'un échantillon à la fois dans
 * `stts`/`ctts`/`stsc`/`stsz`/`stco`/`stss` sans rien allouer. Sa tête (les
 * champs de {@link IHead}) est l'échantillon à rendre.
 */
class Cursor implements IHead {
  done = false;
  index = 0;
  offset = 0;
  size = 0;
  dts = 0;
  cts = 0;
  dur = 0;
  key = true;
  #i = 0;
  #next = 0;
  #end = 0;
  #timeRun = 0;
  #timeLeft = 0;
  #delta = 0;
  #shiftRun = 0;
  #shiftLeft = 0;
  #chunkRun = 0;
  #chunk = -1;
  #left = 0;
  #sync = 0;

  constructor(readonly t: IBuild) {
    this.advance();
  }

  advance(): void {
    const t = this.t;
    if (this.#i >= t.count) {
      this.done = true;
      return;
    }
    this.index = this.#i;
    if (this.#left === 0) {
      // Nouveau morceau : son adresse, et combien d'échantillons il porte.
      const { stsc, chunks } = t;
      this.#chunk++;
      if (stsc === null || chunks === null || stsc.n === 0)
        throw fail("corrupt", t.at);
      if (this.#chunk >= chunks.n) throw fail("corrupt", t.at);
      while (
        this.#chunkRun + 1 < stsc.n &&
        stsc.v.getUint32((this.#chunkRun + 1) * 12) <= this.#chunk + 1
      )
        this.#chunkRun++;
      this.#left = stsc.v.getUint32(this.#chunkRun * 12 + 4);
      // Un morceau vide ferait tourner le parcours sur place.
      if (this.#left === 0) throw fail("corrupt", t.at);
      // Une seule description par piste : la première. Une autre changerait
      // la configuration en cours de route — sauf en texte, où elle ne
      // change que le style (même type d'entrée, vérifié par `#finish`).
      if (
        stsc.v.getUint32(this.#chunkRun * 12 + 8) !== 1 &&
        t.entry?.kind !== "text"
      )
        throw fail("unsupported", t.at);
      this.#end = t.wide
        ? bounded("mp4", t.at, () => u64(chunks.v, this.#chunk * 8))
        : chunks.v.getUint32(this.#chunk * 4);
    }
    const take = t.packed ? Math.min(1024, this.#left, t.count - this.#i) : 1;
    const sizes = t.sizes;
    this.size =
      sizes === null
        ? t.uniform * take
        : t.bits === 32
          ? sizes.v.getUint32(this.#i * 4)
          : t.bits === 16
            ? sizes.v.getUint16(this.#i * 2)
            : t.bits === 8
              ? sizes.v.getUint8(this.#i)
              : (sizes.v.getUint8(this.#i >> 1) >>
                  (this.#i % 2 === 0 ? 4 : 0)) &
                15;
    const stts = t.stts;
    if (stts !== null)
      while (this.#timeLeft === 0 && this.#timeRun < stts.n) {
        this.#timeLeft = stts.v.getUint32(this.#timeRun * 8);
        this.#delta = stts.v.getUint32(this.#timeRun * 8 + 4);
        this.#timeRun++;
      }
    if (this.#timeLeft > 0) this.#timeLeft--;
    this.dur = t.packed ? take : this.#delta;
    const ctts = t.ctts;
    this.cts = 0;
    if (ctts !== null) {
      while (this.#shiftLeft === 0 && this.#shiftRun < ctts.n)
        this.#shiftLeft = ctts.v.getUint32(this.#shiftRun++ * 8);
      if (this.#shiftLeft > 0) {
        this.#shiftLeft--;
        // Version 1 : signé (boxes.json `ctts`). Version 0 : non signé selon
        // la syntaxe — une valeur ≥ 2³¹ y serait un décalage de plus de
        // 2³¹ ticks (6 h à 90 kHz), qu'aucun échantillon n'a : elle est lue
        // comme le décalage négatif qu'écrit un multiplexeur qui garde la
        // version 0. TOLÉRANCE hors norme, voulue (même règle pour `trun`).
        this.cts = ctts.v.getInt32(this.#shiftRun * 8 - 4);
      }
    }
    const stss = t.stss;
    if (stss !== null) {
      while (
        this.#sync < stss.n &&
        stss.v.getUint32(this.#sync * 4) < this.#i + 1
      )
        this.#sync++;
      this.key =
        this.#sync < stss.n && stss.v.getUint32(this.#sync * 4) === this.#i + 1;
    }
    this.offset = this.#end;
    this.#end += this.size;
    this.dts = this.#next;
    this.#next += this.dur;
    this.#i += take;
    this.#left -= take;
  }
}

/** Options du lecteur. */
export interface IMp4DemuxerOptions {
  /** Les bornes à changer ; les autres gardent leur défaut. */
  readonly limits?: Partial<IFormatLimits> | undefined;
  /** Taille de la fenêtre de lecture, en octets ; 256 Kio par défaut (`WINDOW_BYTES`). */
  readonly windowBytes?: number | undefined;
}

/** Le lecteur MP4. `reads` : nombre de lectures faites à la source. */
export class Mp4Demuxer implements IDemuxer {
  readonly #window: ByteWindow;
  readonly #limits: IFormatLimits;
  #info: IMediaInfo | null = null;
  #closed = false;
  #builds: IBuild[] = [];
  #cursors: Cursor[] = [];
  readonly #notes = new Set<FormatNote>();
  readonly #tags = new Map<string, string>();
  readonly #trex = new Map<number, readonly [number, number, number]>();
  #movie: [timescale: number, duration: number, fragments: number] = [0, 0, 0];
  #fragmented = false;
  /** Adresse du premier fragment possible (fin du `moov`). */
  #first = 0;
  /** Adresse de la prochaine boîte à examiner, en mode fragmenté. */
  #position = 0;
  #runs: IRun[] = [];
  #run = 0;
  #fragments: IFragment[] | null = null;

  constructor(source: IByteSource, options: IMp4DemuxerOptions = {}) {
    this.#limits = { ...DEFAULT_LIMITS, ...options.limits };
    this.#window = new ByteWindow(source, "mp4", options.windowBytes);
  }

  /** `close` peut tomber entre deux échantillons : revérifié à chacun. */
  #alive(): void {
    if (this.#closed) throw fail("state", 0);
  }

  /** Nombre d'appels à `source.read` depuis la création. */
  get reads(): number {
    return this.#window.reads;
  }

  /**
   * Lit l'en-tête (`moov`), et l'index des fragments si la source sait revenir
   * en arrière. Rappelé, il rend le même objet.
   * @throws FormatError `signature` (pas un MP4), `truncated` (pas de `moov`),
   *   `limit` (en-tête trop gros), `unsupported` (`moov` en fin d'une source
   *   qui ne se lit qu'à la suite), `state` (déjà fermé), `aborted`
   */
  async open(signal?: AbortSignal): Promise<IMediaInfo> {
    if (this.#closed) throw fail("state", 0);
    if (this.#info !== null) return this.#info;
    const source = this.#window;
    let at = 0;
    let moov: Uint8Array | null = null;
    for (;;) {
      const box = await boxAt(source, at, signal);
      if (box === null) break;
      if (at === 0 && !TOP.has(box.type)) throw fail("signature", 0);
      const size = box.size === 0 ? source.endByte - at : box.size;
      if (box.type === "moov") {
        if (size > this.#limits.maxHeaderBytes) throw fail("limit", at);
        moov = await source.bytes(at, size, signal);
        this.#first = this.#position = at + size;
        break;
      }
      // Source séquentielle : seules les structures en tête sont lues.
      if (!source.seekable && (box.type === "mdat" || box.type === "moof"))
        throw fail("unsupported", at);
      at += size;
    }
    if (moov === null)
      throw fail(
        "truncated",
        Number.isFinite(source.endByte) ? source.endByte : 0,
      );
    const header = moov;
    bounded("mp4", at, () => {
      this.#walk(viewOf(header), 0, header.length, at, 0, null);
      for (const t of this.#builds) this.#finish(t);
    });
    this.#builds = this.#builds.filter((t) => t.entry !== null);
    this.#cursors = this.#builds
      .filter((t) => t.count > 0)
      .map((t) => new Cursor(t));
    const [timescale, duration, fragments] = this.#movie;
    let seconds = timescale > 0 ? (duration || fragments) / timescale : 0;
    const ends = new Map<number, number>();
    /** Fragmenté : la fin de la présentation du dernier fragment, `max(cts + durée)`, en ticks. */
    const shown = new Map<number, number>();
    const video = this.#builds.some((t) => t.entry?.kind === "video");
    if (this.#fragmented && source.seekable) {
      await this.#index(signal);
      const last = this.#fragments?.at(-1);
      if (this.#fragments === null) this.#notes.add("no-index");
      else if ((seconds === 0 || video) && last !== undefined) {
        const estimate = seconds === 0;
        // Ni `mvhd` ni `mehd` ne donnent la durée : la fin du dernier
        // fragment de l'index la donne, piste par piste. Un fichier coupé
        // avant ce fragment s'ouvre quand même : sa durée reste inconnue.
        const runs = await this.#moof(last.offset, signal).catch(
          (error: unknown) => {
            if (error instanceof FormatError && error.reason !== "aborted")
              return [];
            throw error;
          },
        );
        if (estimate && runs.length > 0) this.#notes.add("duration-estimated");
        for (const run of runs) {
          let end = run.dts;
          let top = -Infinity;
          for (let s = this.#step(run); s !== null; s = this.#step(run)) {
            end = s.dts + s.dur;
            top = Math.max(top, end + s.cts);
          }
          ends.set(run.t.id, Math.max(end, ends.get(run.t.id) ?? 0));
          if (top > -Infinity)
            shown.set(run.t.id, Math.max(top, shown.get(run.t.id) ?? 0));
          if (estimate) seconds = Math.max(seconds, end / run.t.timescale);
        }
        for (const t of this.#builds) t.next = t.base;
      }
    }
    this.#info = {
      format: "mp4",
      durationS: seconds > 0 ? seconds : null,
      tracks: this.#builds.flatMap((t) =>
        t.entry === null
          ? []
          : [
              this.#track(
                t,
                t.entry,
                ends.get(t.id) ?? null,
                shown.get(t.id) ?? null,
              ),
            ],
      ),
      tags: Object.fromEntries(this.#tags),
      seekable: source.seekable,
      notes: [...this.#notes],
    };
    return this.#info;
  }

  /** Vérifie une table : son nombre d'entrées est borné, et tient dans sa boîte. */
  #table(v: DataView, countAt: number, bytes: number, at: number): ITable {
    const n = v.getUint32(countAt);
    if (n > this.#limits.maxEntries) throw fail("limit", at);
    // Le nombre annoncé vient du fichier : il doit tenir dans les octets présents.
    if (countAt + 4 + n * bytes > v.byteLength) throw fail("corrupt", at);
    return { v: within(v, countAt + 4), n };
  }

  #walk(
    v: DataView,
    from: number,
    to: number,
    base: number,
    depth: number,
    t: IBuild | null,
  ): void {
    if (depth > this.#limits.maxDepth) throw fail("limit", base + from);
    for (const b of boxes(v, from, to, base)) {
      const at = base + b.start;
      const body = within(v, b.body, b.end);
      const version = body.byteLength > 0 ? body.getUint8(0) : 0;
      const wide = version === 1 ? 8 : 0;
      if (b.type === "trak") {
        const track: IBuild = {
          at,
          id: 0,
          enabled: true,
          rotation: 0,
          timescale: 0,
          duration: 0,
          handler: "",
          role: null,
          stsd: null,
          stsdAt: 0,
          stts: null,
          ctts: null,
          stsc: null,
          stss: null,
          sizes: null,
          bits: 32,
          uniform: 0,
          count: 0,
          chunks: null,
          wide: false,
          edit: null,
          trex: [0, 0, 0],
          packed: false,
          next: 0,
          base: 0,
          local: [],
          entry: null,
        };
        this.#walk(v, b.body, b.end, base, depth + 1, track);
        this.#builds.push(track);
      } else if (CONTAINERS.has(b.type)) {
        if (b.type === "mvex") this.#fragmented = true;
        this.#walk(v, b.body, b.end, base, depth + 1, t);
      } else if (b.type === "meta") {
        // `meta` est une boîte complète en ISO, nue en QuickTime.
        const bare = body.byteLength >= 8 && fourcc(body, 4) === "hdlr";
        this.#walk(v, b.body + (bare ? 0 : 4), b.end, base, depth + 1, t);
      } else if (b.type === "mvhd")
        this.#movie = [
          body.getUint32(12 + wide),
          wide ? u64(body, 24) : body.getUint32(16),
          this.#movie[2],
        ];
      else if (b.type === "mehd")
        this.#movie[2] = wide ? u64(body, 4) : body.getUint32(4);
      else if (b.type === "trex")
        this.#trex.set(body.getUint32(4), [
          body.getUint32(12),
          body.getUint32(16),
          body.getUint32(20),
        ]);
      else if (b.type === "ilst") {
        if (t === null) this.#ilst(body, at);
      } else if (t === null) continue;
      else if (b.type === "tkhd") {
        t.enabled = (body.getUint8(3) & 1) !== 0;
        t.id = body.getUint32(12 + wide);
        // Matrice de transformation : seule la rotation par quarts de tour.
        const a = body.getInt32(40 + wide * 1.5);
        const c = body.getInt32(44 + wide * 1.5);
        t.rotation = a > 0 ? 0 : a < 0 ? 180 : c > 0 ? 90 : c < 0 ? 270 : 0;
      } else if (b.type === "mdhd") {
        t.timescale = body.getUint32(12 + wide);
        const duration = wide ? u64(body, 24) : body.getUint32(16);
        t.duration = !wide && duration === 0xffffffff ? 0 : duration;
        const code = body.getUint16(20 + wide * 1.5);
        const language = String.fromCharCode(
          ((code >> 10) & 31) + 96,
          ((code >> 5) & 31) + 96,
          (code & 31) + 96,
        );
        if (/^[a-z]{3}$/.test(language) && language !== "und")
          t.language = language;
      } else if (b.type === "elng") t.language = cString(body, 4)[0];
      else if (b.type === "hdlr") {
        // Le premier `hdlr` de la piste est celui du média ; QuickTime en
        // met un second (`dhlr`) dans `minf`, et nomme par une chaîne à
        // longueur en tête, que le contrat ISO ne lit pas.
        if (t.handler !== "") continue;
        t.handler = fourcc(body, 8);
        const label = body.getUint32(4) === 0 ? cString(body, 24)[0] : "";
        if (label !== "") t.label ??= label;
      } else if (b.type === "name") t.label = cString(body, 0)[0];
      else if (b.type === "kind") {
        // `KindBox` (14496-12, boxes.json) : `schemeURI` puis `value`, deux chaînes.
        const [scheme, next] = cString(body, 4);
        t.role = { scheme, value: cString(body, next)[0] };
      } else if (b.type === "elst") {
        const table = this.#table(body, 4, 12 + wide, at);
        for (let i = 0; i < table.n && t.edit === null; i++) {
          const p = i * (12 + wide);
          const empty = table.v.getInt32(p + 4 + wide / 2) === -1;
          if (!empty)
            t.edit = {
              duration: wide ? u64(table.v, p) : table.v.getUint32(p),
              time: wide ? u64(table.v, p + 8) : table.v.getUint32(p + 4),
              plain: table.n === 1,
            };
        }
        if (t.edit?.plain !== true || t.edit.time !== 0)
          this.#notes.add("edit-list");
      } else if (b.type === "dref") {
        // `dref` (ISO/IEC 14496-12, boxes.json) : une entrée sans le drapeau
        // `same-file-media` (0x000001) met ses échantillons dans un AUTRE
        // fichier — que la lib ne lit pas.
        for (const entry of boxes(body, 8, body.byteLength, base + b.body))
          t.local.push((body.getUint32(entry.body) & 1) === 1);
      } else if (b.type === "stsd") {
        t.stsd = body;
        t.stsdAt = base + b.body;
      } else if (b.type === "stts") t.stts = this.#table(body, 4, 8, at);
      else if (b.type === "ctts") t.ctts = this.#table(body, 4, 8, at);
      else if (b.type === "stsc") t.stsc = this.#table(body, 4, 12, at);
      else if (b.type === "stss") t.stss = this.#table(body, 4, 4, at);
      else if (b.type === "stco") t.chunks = this.#table(body, 4, 4, at);
      else if (b.type === "co64") {
        t.chunks = this.#table(body, 4, 8, at);
        t.wide = true;
      } else if (b.type === "stsz") {
        t.uniform = body.getUint32(4);
        t.count = body.getUint32(8);
        if (t.uniform === 0) t.sizes = this.#table(body, 8, 4, at);
      } else if (b.type === "stz2") {
        t.bits = body.getUint8(7);
        if (![4, 8, 16].includes(t.bits)) throw fail("corrupt", at);
        t.count = body.getUint32(8);
        t.sizes = this.#table(body, 8, t.bits / 8, at);
      }
    }
  }

  /** `ilst` : les étiquettes iTunes en texte ; le reste (images, binaire) est sauté. */
  #ilst(v: DataView, at: number): void {
    for (const item of boxes(v, 0, v.byteLength, at)) {
      let key = TAGS[item.type] ?? item.type;
      for (const b of boxes(v, item.body, item.end, at)) {
        if (b.type === "name")
          key = new TextDecoder().decode(bytesOf(v, b.body + 4, b.end));
        else if (b.type === "data") {
          if (
            (v.getUint32(b.body) & 0xffffff) === 1 &&
            b.end - b.body - 8 <= this.#limits.maxTagBytes
          )
            this.#tags.set(
              key,
              new TextDecoder().decode(bytesOf(v, b.body + 8, b.end)),
            );
          else this.#notes.add("tag-skipped");
        }
      }
    }
  }

  /** Une piste entièrement lue : son entrée d'échantillon, ses valeurs dérivées. */
  #finish(t: IBuild): void {
    const stsd = t.stsd;
    if (stsd === null || stsd.getUint32(4) === 0) return;
    let reference = 1;
    let first = "";
    for (const b of boxes(stsd, 8, stsd.byteLength, t.stsdAt)) {
      if (first !== "") {
        // Plusieurs descriptions d'une piste texte (`09_text.mp4`) : seul le
        // style change d'une à l'autre, pas la façon de lire le texte.
        if (b.type !== first) throw fail("unsupported", t.stsdAt + b.start);
        continue;
      }
      first = b.type;
      reference = stsd.getUint16(b.body + 6);
      t.entry = readEntry(
        within(stsd, b.body, b.end),
        b.type,
        t.handler,
        stsd.getUint8(0),
        t.stsdAt + b.body,
        this.#notes,
      );
      if (t.entry?.kind !== "text") break;
    }
    if (t.entry === null) return;
    // L'entrée d'échantillon désigne son entrée de `dref` (`data_reference_index`).
    if (t.local.at(reference - 1) === false) throw fail("unsupported", t.at);
    t.trex = this.#trex.get(t.id) ?? t.trex;
    // Un fichier qui commence dans le `moov` et continue par fragments : le
    // premier fragment sans `tfdt` reprend là où finit la table `stts`.
    const stts = t.stts;
    if (stts !== null)
      for (let i = 0; i < stts.n; i++)
        t.base += stts.v.getUint32(i * 8) * stts.v.getUint32(i * 8 + 4);
    t.next = t.base;
    // PCM : une « trame » par échantillon ferait des centaines de millions
    // d'échantillons ; ils sont rendus par paquets, comme le fait ffmpeg.
    t.packed =
      t.entry.kind === "audio" &&
      t.uniform > 0 &&
      t.stts?.n === 1 &&
      t.stts.v.getUint32(4) === 1;
    // Sans table, le nombre d'échantillons n'est borné par aucun octet du
    // `moov` : il l'est par la source, qui doit les contenir.
    if (t.uniform * t.count > this.#window.endByte)
      throw fail("truncated", this.#window.endByte);
  }

  /**
   * La piste du contrat. `end` : fin constatée dans le dernier fragment, en
   * ticks ; `shown` : celle de sa présentation (`max(cts + durée)`).
   */
  #track(
    t: IBuild,
    entry: Entry,
    end: number | null,
    shown: number | null,
  ): ITrack {
    const base = {
      id: t.id,
      timescale: t.timescale,
      durationTicks: t.duration > 0 ? t.duration : end,
      ...(t.language === undefined ? {} : { language: t.language }),
      ...(t.label === undefined ? {} : { label: t.label }),
      isDefault: t.enabled,
    };
    if (entry.kind === "metadata")
      return { ...base, kind: "metadata", webCodecs: false, mime: entry.mime };
    if (entry.kind === "text")
      return {
        ...base,
        kind: "text",
        webCodecs: false,
        codec: entry.codec,
        role: t.role,
      };
    const webCodecs = inWebCodecs(entry.config.codec);
    if (entry.kind === "video")
      return {
        ...base,
        kind: "video",
        webCodecs,
        config: entry.config,
        rotation: t.rotation,
        interlaced: entry.interlaced,
        ...(t.edit === null || t.edit.time === 0
          ? {}
          : { startTicks: t.edit.time }),
        ...this.#shownEnd(t, base.durationTicks, shown),
      };
    // Amorçage et remplissage : `iTunSMPB` d'abord (exact), puis la liste de
    // montage, puis ce qu'en dit la configuration du codec.
    const rate = entry.config.sampleRate;
    const frames = (ticks: number): number =>
      t.timescale > 0 ? Math.round((ticks * rate) / t.timescale) : 0;
    const gapless = /^ \w+ (\w+) (\w+)/.exec(this.#tags.get("iTunSMPB") ?? "");
    let delay: { primingFrames: number; paddingFrames: number | null } | null =
      null;
    if (gapless !== null && this.#builds.length === 1)
      delay = {
        primingFrames: parseInt(gapless.at(1) ?? "0", 16),
        paddingFrames: parseInt(gapless.at(2) ?? "0", 16),
      };
    else if (t.edit !== null) {
      const [timescale] = this.#movie;
      const padding =
        t.duration - t.edit.time - (t.edit.duration * t.timescale) / timescale;
      delay = {
        primingFrames: frames(t.edit.time),
        paddingFrames:
          t.edit.plain && t.edit.duration > 0 && padding >= 0
            ? frames(padding)
            : null,
      };
    } else if (entry.priming !== null)
      delay = { primingFrames: entry.priming, paddingFrames: null };
    return {
      ...base,
      kind: "audio",
      webCodecs,
      config: entry.config,
      channelOrder: entry.channelOrder,
      delay,
    };
  }

  /**
   * La fin de la présentation d'une piste d'image (`IVideoTrack.endS`) :
   * celle des échantillons (`shown` au dernier fragment ; sinon leur fin plus
   * le décalage de composition du premier, 1re entrée de `ctts`), ou celle
   * du montage d'un segment — qui l'emporte, sauf à moins d'un tick du film
   * de la fin des échantillons (une échelle de 1000 arrondit à 0,5 ms).
   */
  #shownEnd(
    t: IBuild,
    durationTicks: number | null,
    shown: number | null,
  ): { endS?: number } {
    const start = t.edit?.time ?? 0;
    const first = t.ctts !== null && t.ctts.n > 0 ? t.ctts.v.getInt32(4) : 0;
    const ticks =
      shown ?? (durationTicks === null ? null : durationTicks + first);
    const natural =
      ticks === null || t.timescale <= 0 ? null : (ticks - start) / t.timescale;
    const [movie] = this.#movie;
    const edit =
      t.edit?.plain === true && t.edit.duration > 0 && movie > 0
        ? t.edit.duration / movie
        : null;
    const endS =
      edit === null
        ? natural
        : natural !== null && Math.abs(edit - natural) < 1 / movie
          ? natural
          : edit;
    return endS === null || !(endS > 0) ? {} : { endS };
  }

  /**
   * Les suites d'échantillons du `moof` à `at`, dans l'ordre de leurs octets.
   * Tout est vérifié ici : après, le parcours d'une suite ne peut plus sortir
   * de sa vue.
   */
  async #moof(
    at: number,
    signal?: AbortSignal,
    ahead?: number,
  ): Promise<IRun[]> {
    const source = this.#window;
    const box = await boxAt(source, at, signal, ahead);
    if (box === null) throw fail("truncated", at);
    if (box.type !== "moof" || box.size === 0) throw fail("corrupt", at);
    if (box.size > this.#limits.maxHeaderBytes) throw fail("limit", at);
    const v = viewOf(await source.bytes(at, box.size, signal, ahead));
    const runs: IRun[] = [];
    bounded("mp4", at, () => {
      let end = at;
      let first = true;
      for (const traf of boxes(v, box.header, v.byteLength, at)) {
        if (traf.type !== "traf") continue;
        let t: IBuild | undefined;
        let base = first ? at : end;
        let defaults: readonly [number, number, number] = [0, 0, 0];
        let dts: number | null = null;
        let timed = false;
        let follow: number | null = null;
        first = false;
        for (const b of boxes(v, traf.body, traf.end, at)) {
          const body = within(v, b.body, b.end);
          const flags = body.byteLength > 3 ? body.getUint32(0) & 0xffffff : 0;
          if (b.type === "tfhd") {
            const id = body.getUint32(4);
            t = this.#builds.find((x) => x.id === id);
            if (t === undefined) break;
            let p = 8;
            const field = (bit: number, fallback: number): number => {
              if ((flags & bit) === 0) return fallback;
              p += 4;
              return body.getUint32(p - 4);
            };
            if ((flags & 1) !== 0) {
              base = u64(body, p);
              p += 8;
            } else if ((flags & 0x20000) !== 0) base = at;
            if (field(2, 1) !== 1 && t.entry?.kind !== "text")
              throw fail("unsupported", at);
            defaults = [
              field(8, t.trex[0]),
              field(0x10, t.trex[1]),
              field(0x20, t.trex[2]),
            ];
          } else if (b.type === "tfdt") {
            dts = body.getUint8(0) === 1 ? u64(body, 4) : body.getUint32(4);
            timed = true;
          } else if (b.type === "trun" && t !== undefined) {
            const n = body.getUint32(4);
            let p = 8;
            let offset = follow ?? base;
            if ((flags & 1) !== 0) {
              offset = base + body.getInt32(p);
              p += 4;
            }
            const head = (flags & 4) === 0 ? null : body.getUint32(p);
            if (head !== null) p += 4;
            if (n > this.#limits.maxEntries) throw fail("limit", at);
            // Le nombre annoncé vient du fichier. Avec une table, la mesure
            // de la suite (plus bas) la parcourt : hors du `trun`, `corrupt`.
            // Sans table de tailles, ses octets doivent être dans la source —
            // et une taille nulle ne ferait avancer aucune lecture.
            if ((flags & 0x200) === 0 && n > 0) {
              if (defaults[1] === 0) throw fail("corrupt", at);
              if (n * defaults[1] > source.endByte - at)
                throw fail("truncated", source.endByte);
            }
            const run: IRun = {
              t,
              v: body,
              flags,
              first: head,
              defaults,
              left: n,
              p,
              offset,
              dts: dts ?? t.next,
              timed,
            };
            runs.push(run);
            // Longueur et durée de la suite : la suivante part de là.
            const probe = { ...run };
            let last = run.dts;
            for (let s = this.#step(probe); s !== null; s = this.#step(probe))
              last = s.dts + s.dur;
            dts = t.next = last;
            follow = end = probe.offset;
          }
        }
      }
    });
    // L'ordre du fichier entre les pistes, celui des `trun` dans chacune : les
    // `trun` d'une piste sont dans l'ordre de DÉCODAGE, quelle que soit
    // l'adresse de leurs octets (un fichier peut ranger ses échantillons par
    // niveau temporel). Fusion des pistes par adresse de leur prochaine suite.
    const queues: IRun[][] = [];
    for (const run of runs) {
      const queue = queues.find((q) => q[0]?.t === run.t);
      if (queue === undefined) queues.push([run]);
      else queue.push(run);
    }
    const out: IRun[] = [];
    for (;;) {
      let next: IRun[] | undefined;
      for (const q of queues)
        if (
          q.length > 0 &&
          (next === undefined || (q[0]?.offset ?? 0) < (next[0]?.offset ?? 0))
        )
          next = q;
      const run = next?.shift();
      if (run === undefined) return out;
      out.push(run);
    }
  }

  /** L'échantillon suivant d'une suite, ou `null` à sa fin. */
  #step(run: IRun): IHead | null {
    if (run.left === 0) return null;
    const { v, flags } = run;
    let [dur, size, sample] = run.defaults;
    let cts = 0;
    let p = run.p;
    if ((flags & 0x100) !== 0) {
      dur = v.getUint32(p);
      p += 4;
    }
    if ((flags & 0x200) !== 0) {
      size = v.getUint32(p);
      p += 4;
    }
    if ((flags & 0x400) !== 0) {
      sample = v.getUint32(p);
      p += 4;
    } else if (run.first !== null) sample = run.first;
    if ((flags & 0x800) !== 0) {
      // Signé en version 1 ; en version 0, même tolérance que `ctts`.
      cts = v.getInt32(p);
      p += 4;
    }
    const head: IHead = {
      offset: run.offset,
      size,
      dts: run.dts,
      cts,
      dur,
      key: (sample & 0x10000) === 0,
    };
    run.first = null;
    run.p = p;
    run.left--;
    run.offset += size;
    run.dts += dur;
    return head;
  }

  /** L'index des fragments : `sidx` après le `moov`, sinon `mfra` en fin de source. */
  async #index(signal?: AbortSignal): Promise<void> {
    const source = this.#window;
    const reference = this.#reference();
    if (reference === undefined) return;
    const out: IFragment[] = [];
    const push = (offset: number, t: number): void => {
      const last = out.at(-1);
      if (last === undefined || offset > last.offset) out.push({ offset, t });
    };
    try {
      let at = this.#first;
      for (let i = 0; i < 4; i++) {
        const box = await boxAt(source, at, signal);
        if (box === null || box.size === 0) break;
        if (box.type === "sidx" && box.size <= this.#limits.maxHeaderBytes) {
          const v = viewOf(await source.bytes(at, box.size, signal));
          const wide = v.getUint8(box.header) === 1 ? 8 : 0;
          const p = box.header + 8;
          const timescale = v.getUint32(p);
          let time = wide ? u64(v, p + 4) : v.getUint32(p + 4);
          let offset =
            at + box.size + (wide ? u64(v, p + 12) : v.getUint32(p + 8));
          // Le compte est sur 16 bits, précédé de 16 bits réservés (nuls).
          const table = this.#table(v, p + 12 + wide, 12, at);
          for (let k = 0; k < table.n; k++) {
            // `reference_type` 1 : la référence est un autre `sidx`, pas un
            // fragment ; l'index hiérarchique n'est pas suivi (repli : `mfra`).
            if (table.v.getUint32(k * 12) >= 0x80000000)
              throw fail("unsupported", at);
            push(offset, time / timescale);
            offset += table.v.getUint32(k * 12) & 0x7fffffff;
            time += table.v.getUint32(k * 12 + 4);
          }
        } else if (!["free", "styp", "skip"].includes(box.type)) break;
        at += box.size;
      }
      if (out.length === 0 && source.endByte >= 24) {
        const tail = viewOf(
          await source.bytes(source.endByte - 16, 16, signal, 0),
        );
        const size = tail.getUint32(12);
        if (
          fourcc(tail, 4) === "mfro" &&
          size >= 24 &&
          size <= Math.min(source.endByte, this.#limits.maxHeaderBytes)
        ) {
          const start = source.endByte - size;
          const v = viewOf(await source.bytes(start, size, signal, 0));
          let chosen: [ITable, number, number] | null = null;
          for (const b of boxes(v, 8, size, start)) {
            if (b.type !== "tfra") continue;
            const id = v.getUint32(b.body + 4);
            const lengths = v.getUint32(b.body + 8);
            const wide = v.getUint8(b.body) === 1 ? 8 : 0;
            const bytes =
              11 +
              wide +
              ((lengths >> 4) & 3) +
              ((lengths >> 2) & 3) +
              (lengths & 3);
            const table = this.#table(
              within(v, b.body, b.end),
              12,
              bytes,
              start,
            );
            if (chosen === null || id === reference.id)
              chosen = [table, bytes, wide];
            if (id === reference.id) break;
          }
          if (chosen !== null) {
            const [table, bytes, wide] = chosen;
            for (let k = 0; k < table.n; k++) {
              const p = k * bytes;
              push(
                wide ? u64(table.v, p + 8) : table.v.getUint32(p + 4),
                (wide ? u64(table.v, p) : table.v.getUint32(p)) /
                  reference.timescale,
              );
            }
          }
        }
      }
    } catch (error) {
      // Un index abîmé n'empêche pas de lire : il manque, et c'est dit.
      if (!(error instanceof RangeError) && !(error instanceof FormatError))
        throw error;
      if (error instanceof FormatError && error.reason === "aborted")
        throw error;
      out.length = 0;
    }
    if (out.length > 0) this.#fragments = out;
  }

  /** La piste qui porte les points d'accès : la première vidéo, sinon la première. */
  #reference(): IBuild | undefined {
    return (
      this.#builds.find((t) => t.entry?.kind === "video") ?? this.#builds[0]
    );
  }

  /** Avance jusqu'au prochain `moof` ; faux à la fin de la source. */
  async #nextMoof(signal?: AbortSignal): Promise<boolean> {
    for (;;) {
      const at = this.#position;
      const box = await boxAt(this.#window, at, signal);
      if (box === null || !Number.isFinite(at)) return false;
      const size = box.size === 0 ? Infinity : box.size;
      this.#position = at + size;
      if (box.type === "moof") {
        this.#runs = await this.#moof(at, signal);
        this.#run = 0;
        return true;
      }
    }
  }

  async *samples(
    options: {
      readonly tracks?: readonly number[];
      readonly signal?: AbortSignal;
    } = {},
  ): AsyncIterableIterator<ISample> {
    if (this.#closed || this.#info === null) throw fail("state", 0);
    const { tracks, signal } = options;
    const wanted = (id: number): boolean =>
      tracks === undefined || tracks.includes(id);
    const source = this.#window;
    for (;;) {
      this.#alive();
      let id: number;
      let head: IHead;
      // Progressif : la piste dont le prochain échantillon est le plus tôt
      // dans le fichier.
      let cursor: Cursor | null = null;
      for (const c of this.#cursors)
        if (
          !c.done &&
          wanted(c.t.id) &&
          (cursor === null || c.offset < cursor.offset)
        )
          cursor = c;
      if (cursor !== null) {
        id = cursor.t.id;
        head = {
          offset: cursor.offset,
          size: cursor.size,
          dts: cursor.dts,
          cts: cursor.cts,
          dur: cursor.dur,
          key: cursor.key,
        };
        cursor.advance();
      } else {
        const run = this.#runs.at(this.#run);
        if (run === undefined) {
          if (!this.#fragmented || !(await this.#nextMoof(signal))) return;
          continue;
        }
        const next = wanted(run.t.id) ? this.#step(run) : null;
        if (next === null) {
          this.#run++;
          continue;
        }
        id = run.t.id;
        head = next;
      }
      if (head.size > this.#limits.maxSampleBytes)
        throw fail("limit", head.offset);
      yield {
        trackId: id,
        dts: head.dts,
        pts: head.dts + head.cts,
        durationTicks: head.dur,
        key: head.key,
        data:
          head.size === 0
            ? EMPTY
            : await source.bytes(head.offset, head.size, signal),
      };
    }
  }

  async seek(seconds: number, signal?: AbortSignal): Promise<number> {
    if (this.#closed || this.#info === null) throw fail("state", 0);
    if (!this.#window.seekable) throw fail("seek", 0);
    const reference = this.#reference();
    if (reference === undefined || !(seconds >= 0)) throw fail("seek", 0);
    const target = seconds * reference.timescale;
    let real = 0;
    this.#runs = [];
    this.#run = 0;
    this.#position = this.#first;
    for (const t of this.#builds) t.next = t.base;
    const progressive = this.#builds.filter((t) => t.count > 0);
    // Mi-progressif, mi-fragmenté : au-delà des échantillons du `moov`, le
    // saut se fait dans les fragments, les curseurs épuisés.
    const beyond =
      this.#fragmented && reference.base > 0 && target >= reference.base;
    this.#cursors = progressive.map((t) => new Cursor(t));
    if (beyond) for (const c of this.#cursors) c.done = true;
    else if (this.#cursors.length > 0) {
      // Progressif : la dernière image clé ≤ t de la piste de référence, puis
      // dans chaque autre piste le dernier échantillon qui commence ≤ elle.
      const place = (t: IBuild, at: number, keyed: boolean): Cursor => {
        let found = 0;
        const scan = new Cursor(t);
        while (!scan.done && scan.dts <= at) {
          if ((!keyed || scan.key) && scan.dts + (keyed ? scan.cts : 0) <= at)
            found = scan.index;
          scan.advance();
        }
        const c = new Cursor(t);
        while (!c.done && c.index < found) c.advance();
        return c;
      };
      const first = this.#cursors.some((c) => c.t === reference)
        ? place(reference, target, true)
        : null;
      if (first !== null && !first.done)
        real = (first.dts + first.cts) / reference.timescale;
      this.#cursors = this.#cursors.map((c) =>
        c.t === reference && first !== null
          ? first
          : place(c.t, real * c.t.timescale, false),
      );
      return real;
    }
    if (!this.#fragmented) return 0;
    if (this.#fragments === null) await this.#scan(signal);
    const fragments = this.#fragments ?? [];
    let k = fragments.length - 1;
    while (k > 0 && (fragments[k]?.t ?? 0) > seconds) k--;
    for (; k >= 0; k--) {
      const fragment = fragments.at(k);
      if (fragment === undefined) break;
      const at = fragment.offset;
      fragment.next?.forEach((next, i) => {
        const t = this.#builds.at(i);
        if (t !== undefined) t.next = next;
      });
      const runs = await this.#moof(at, signal);
      // Sans `tfdt`, le dts d'un fragment est la somme des durées d'avant :
      // un index de `mfra` ou de `sidx` ne la donne pas, un parcours oui.
      if (fragment.next === undefined && runs.some((r) => !r.timed)) {
        await this.#scan(signal);
        return this.seek(seconds, signal);
      }
      // La dernière image clé ≤ t de la piste de référence, dans ce fragment :
      // sa suite, ce qu'il y restait à lire, son instant.
      type Place = readonly [run: number, left: number, pts: number] | null;
      let found: Place = null;
      // À défaut, tout au début du fichier : son premier échantillon.
      let first: Place = null;
      for (const [r, run] of runs.entries()) {
        if (run.t !== reference) continue;
        const probe = { ...run };
        for (let s = this.#step(probe); s !== null; s = this.#step(probe)) {
          first ??= [r, probe.left + 1, s.dts + s.cts];
          if (s.key && s.dts + s.cts <= target)
            found = [r, probe.left + 1, s.dts + s.cts];
        }
      }
      if (found === null && k > 0) continue;
      found ??= first;
      real = found === null ? fragment.t : found[2] / reference.timescale;
      for (const [r, run] of runs.entries()) {
        if (run.t === reference) {
          // Les échantillons de la référence qui précèdent l'image clé sont sautés.
          const keep =
            found === null || r > found[0]
              ? run.left
              : r === found[0]
                ? found[1]
                : 0;
          while (run.left > keep) this.#step(run);
          continue;
        }
        // Les autres pistes : ce qui finit avant l'instant atteint est sauté.
        for (;;) {
          const s = this.#step({ ...run });
          if (s === null || (s.dts + s.dur) / run.t.timescale > real) break;
          this.#step(run);
        }
      }
      this.#runs = runs;
      const box = await boxAt(this.#window, at, signal);
      this.#position = at + (box?.size ?? 0);
      break;
    }
    return real;
  }

  /** Sans `sidx` ni `mfra` : l'index se fait en parcourant les en-têtes des fragments. */
  async #scan(signal?: AbortSignal): Promise<void> {
    const reference = this.#reference();
    const out: IFragment[] = [];
    for (const t of this.#builds) t.next = t.base;
    for (let at = this.#first; Number.isFinite(at);) {
      const box = await boxAt(this.#window, at, signal, 0);
      if (box === null) break;
      if (box.type === "moof") {
        if (out.length >= this.#limits.maxEntries) throw fail("limit", at);
        const next = this.#builds.map((t) => t.next);
        const runs = await this.#moof(at, signal, 0);
        const run = runs.find((r) => r.t === reference) ?? runs.at(0);
        if (run !== undefined)
          out.push({ offset: at, t: run.dts / run.t.timescale, next });
      }
      at += box.size === 0 ? Infinity : box.size;
    }
    this.#fragments = out;
  }

  /**
   * Lâche les tables ; tout appel suivant est refusé (`state`). La source reste
   * à l'appelant.
   */
  close(): Promise<void> {
    this.#closed = true;
    this.#runs = [];
    this.#cursors = [];
    this.#builds = [];
    return Promise.resolve();
  }
}

export { readTextSample } from "./text";
