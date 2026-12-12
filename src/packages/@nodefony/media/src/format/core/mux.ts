/**
 * Le multiplexage commun aux conteneurs écrits par MORCEAUX — fragment d'un
 * MP4, cluster d'un WebM : cycle de vie, ordre des horodatages, entrelacement
 * des pistes dans le temps, tampon borné. Un format n'écrit que ses octets :
 * l'en-tête, un morceau, la fin.
 *
 * Règles (D15) :
 * - un morceau dure `chunkSeconds` ; s'il y a de la vidéo, il ne se ferme que
 *   sur une image clé de la première piste vidéo, pour que chacun se décode
 *   seul ;
 * - le tampon est borné par `maxChunkBytes` : au-delà le morceau est fermé
 *   quand même, image clé ou non (une prise ne s'arrête pas parce qu'un
 *   groupe d'images est long) ;
 * - les octets d'un échantillon sont lus à la fermeture de son morceau :
 *   l'appelant ne réutilise pas son tampon avant.
 *
 * En SEGMENTS (D17) — la cible est une `ISegmentSink` — les mêmes octets sont
 * livrés en segments fermés : l'en-tête seul (la section d'initialisation),
 * puis des morceaux regroupés jusqu'à `segmentSeconds` de la piste pilote (la
 * première vidéo, sinon la première piste). Un segment se ferme AVANT le
 * morceau qui le ferait dépasser ; ce que la fin écrit va dans le dernier. Un
 * format y renonce à ce qui exige un retour en arrière ou un index global
 * (`segmented`). Les bornes se suivent au fil de `write` (aucune allocation
 * par échantillon), sur la piste pilote quand elle parle.
 *
 * La vidéo qui se TAIT (onglet caché, encodeur figé, machine saturée) ne
 * fige rien : au-delà de {@link PILOT_SILENCE} fois `chunkSeconds` sans un
 * échantillon de la vidéo, les morceaux se coupent sans attendre d'image
 * clé, et les segments se mesurent sur les autres pistes (le son) — ils
 * continuent de partir à leur durée, ouverts sans point d'accès
 * (`independent: false`) jusqu'au retour de l'image.
 */
import { FormatError } from "./error";
import type {
  ContainerFormat,
  IByteSink,
  IMuxer,
  INewTrack,
  ISample,
  ISegmentSink,
} from "./types";

export interface IChunkOptions {
  /** Durée visée d'un morceau, en secondes ; 1 par défaut. */
  readonly chunkSeconds?: number;
  /** Octets d'échantillons gardés avant de fermer le morceau ; 16 Mio par défaut. */
  readonly maxChunkBytes?: number;
  /** En segments (cible `ISegmentSink`) : durée visée d'un segment, en s ; 6 par défaut. */
  readonly segmentSeconds?: number;
}

/** Silence de la vidéo, en `chunkSeconds`, au-delà duquel les autres pistes mènent. */
export const PILOT_SILENCE = 2;

/** La cible d'un écrivain en segments : les octets n'y vont pas, seule la fermeture passe. */
const segmentedSink = (target: ISegmentSink): IByteSink => ({
  write: () => Promise.resolve(),
  close: () => target.close(),
});

/** Une piste en cours d'écriture. */
export interface IMuxTrack {
  readonly id: number;
  readonly track: INewTrack;
  /** Fin du dernier échantillon reçu, en ticks de la piste. */
  end: number;
}

/** Un échantillon accepté : son dts est établi (celui donné, sinon son pts). */
export interface IMuxSample extends ISample {
  readonly dts: number;
}

export abstract class ChunkedMuxer implements IMuxer {
  protected readonly tracks: IMuxTrack[] = [];
  /** Octets écrits à la suite dans la cible : l'adresse du prochain. */
  protected position = 0;
  protected readonly sink: IByteSink;
  /** En segments : ni retour en arrière, ni index global. */
  protected readonly segmented: boolean;
  readonly #seconds: number;
  readonly #bytes: number;
  #state: "new" | "started" | "finished" = "new";
  #pending: IMuxSample[] = [];
  #held = 0;
  #since = 0;
  readonly #last = new Map<number, number>();
  // ── En segments ──
  readonly #target: ISegmentSink | null;
  readonly #segmentSeconds: number;
  /** La piste pilote (son id), son échelle ; la vidéo (son id, `-1` sans vidéo). */
  #pilot = 0;
  #scale = 1;
  #video = -1;
  /** Le dernier échantillon de la vidéo, en s (son silence se mesure là). */
  #videoAt = 0;
  /** Le morceau en attente, sur la piste pilote : premier dts, point d'accès, fin (ticks). */
  #chunkStart = -1;
  #chunkKey = false;
  #chunkEnd = 0;
  /** Le morceau en attente, toutes pistes : début et fin, en s. */
  #anyStart = -1;
  #anyEnd = 0;
  /** Le segment en cours : ses morceaux écrits, leur taille, ses bornes en s. */
  #parts: Uint8Array[] = [];
  #partBytes = 0;
  #segmentStart = -1;
  #segmentKey = false;
  #segmentEnd = 0;
  #sequence = 0;

  constructor(
    sink: IByteSink | ISegmentSink,
    protected readonly format: ContainerFormat,
    options: IChunkOptions = {},
  ) {
    this.#seconds = options.chunkSeconds ?? 1;
    this.#bytes = options.maxChunkBytes ?? 16 * 1024 * 1024;
    this.#segmentSeconds = options.segmentSeconds ?? 6;
    if ("segment" in sink) {
      this.#target = sink;
      this.sink = segmentedSink(sink);
      this.segmented = true;
    } else {
      this.#target = null;
      this.sink = sink;
      this.segmented = false;
    }
  }

  /** Refuse (`unsupported`) une piste que le format ne sait pas écrire. */
  protected abstract accept(track: INewTrack): void;
  protected abstract header(): Promise<void>;
  /** Écrit un morceau : ses échantillons, dans l'ordre reçu. */
  protected abstract chunk(samples: readonly IMuxSample[]): Promise<void>;
  protected abstract trailer(): Promise<void>;

  protected fail(fault: FormatError["fault"]): FormatError {
    return new FormatError(fault, this.format, this.position);
  }

  /** Écrit à la suite, et tient l'adresse ; en segments, les octets attendent leur segment. */
  protected async emit(bytes: Uint8Array): Promise<void> {
    if (this.#target === null) await this.sink.write(bytes);
    else {
      this.#parts.push(bytes);
      this.#partBytes += bytes.length;
    }
    this.position += bytes.length;
  }

  /** Les octets en attente, en UNE copie (aucune s'il n'y a qu'un morceau). */
  #take(): Uint8Array {
    const parts = this.#parts;
    const only = parts.length === 1 ? parts.at(0) : undefined;
    this.#parts = [];
    if (only !== undefined) {
      this.#partBytes = 0;
      return only;
    }
    const bytes = new Uint8Array(this.#partBytes);
    let at = 0;
    for (const p of parts) {
      bytes.set(p, at);
      at += p.length;
    }
    this.#partBytes = 0;
    return bytes;
  }

  /** Ferme le segment en cours : ses bornes, en ticks de la piste pilote. */
  async #closeSegment(): Promise<void> {
    const target = this.#target;
    if (target === null || this.#parts.length === 0) return;
    const start =
      this.#segmentStart < 0 ? this.#segmentEnd : this.#segmentStart;
    const segment = {
      kind: "media" as const,
      sequence: this.#sequence++,
      bytes: this.#take(),
      startS: start,
      durationS: this.#segmentEnd - start,
      independent: this.#segmentKey,
    };
    this.#segmentStart = -1;
    this.#segmentKey = false;
    await target.segment(segment);
  }

  addTrack(track: INewTrack): number {
    if (this.#state !== "new") throw this.fail("state");
    this.accept(track);
    const id = this.tracks.length + 1;
    this.tracks.push({ id, track, end: 0 });
    return id;
  }

  async start(): Promise<void> {
    if (this.#state !== "new" || this.tracks.length === 0)
      throw this.fail("state");
    // La piste pilote : la première vidéo, sinon la première piste.
    const pilot =
      this.tracks.find((t) => t.track.kind === "video") ?? this.tracks.at(0);
    if (pilot !== undefined) {
      this.#pilot = pilot.id;
      this.#scale = pilot.track.timescale;
    }
    this.#video = this.tracks.find((t) => t.track.kind === "video")?.id ?? -1;
    this.#state = "started";
    await this.header();
    // En segments : l'en-tête entier (en un ou plusieurs morceaux) est la
    // section d'initialisation.
    const target = this.#target;
    if (target !== null && this.#parts.length > 0) {
      this.#sequence = 1;
      await target.segment({
        kind: "init",
        sequence: 0,
        bytes: this.#take(),
        startS: 0,
        durationS: 0,
        independent: true,
      });
    }
  }

  async write(sample: ISample): Promise<void> {
    const t = this.tracks.find((x) => x.id === sample.trackId);
    if (this.#state !== "started" || t === undefined) throw this.fail("state");
    const dts = sample.dts ?? sample.pts;
    // Sans horodatage, ou en arrière dans sa piste : rien ne peut l'ordonner.
    if (dts === null || dts < (this.#last.get(t.id) ?? -Infinity))
      throw this.fail("order");
    const scale = t.track.timescale;
    const seconds = dts / scale;
    const video = this.#video;
    if (t.id === video) this.#videoAt = seconds;
    // Coupé sur une image clé de la vidéo — sauf sans vidéo, ou vidéo muette.
    const due =
      seconds - this.#since >= this.#seconds &&
      (video < 0 ||
        (t.id === video && sample.key) ||
        seconds - this.#videoAt > PILOT_SILENCE * this.#seconds);
    if (
      this.#pending.length > 0 &&
      (due || this.#held + sample.data.length > this.#bytes)
    )
      await this.flush();
    if (this.#pending.length === 0) this.#since = seconds;
    this.#last.set(t.id, dts);
    t.end = dts + sample.duration;
    this.#pending.push({ ...sample, dts });
    this.#held += sample.data.length;
    // Les bornes du morceau, pilote et toutes pistes : O(1), sans allocation.
    if (t.id === this.#pilot) {
      if (this.#chunkStart < 0) {
        this.#chunkStart = dts;
        this.#chunkKey = sample.key;
      }
      this.#chunkEnd = t.end;
    }
    if (this.#anyStart < 0) this.#anyStart = seconds;
    const end = t.end / scale;
    if (end > this.#anyEnd) this.#anyEnd = end;
  }

  async flush(): Promise<void> {
    if (this.#state !== "started") throw this.fail("state");
    if (this.#pending.length === 0) return;
    const samples = this.#pending;
    this.#pending = [];
    this.#held = 0;
    if (this.#target !== null) {
      // Mesuré sur la pilote si elle est dans le morceau ; sinon, ou si
      // elle s'y est tue (les autres pistes la dépassent de plus d'un
      // morceau), sur toutes les pistes.
      const piloted = this.#chunkStart >= 0;
      const start = piloted ? this.#chunkStart / this.#scale : this.#anyStart;
      const pilotEnd = this.#chunkEnd / this.#scale;
      const end =
        piloted && this.#anyEnd - pilotEnd <= this.#seconds
          ? pilotEnd
          : this.#anyEnd;
      // Ce morceau ferait dépasser le segment : le segment se ferme avant.
      if (
        this.#segmentStart >= 0 &&
        end - this.#segmentStart > this.#segmentSeconds
      )
        await this.#closeSegment();
      if (this.#segmentStart < 0) {
        this.#segmentStart = start;
        this.#segmentKey = piloted && this.#chunkKey;
      }
      if (end > this.#segmentEnd) this.#segmentEnd = end;
      this.#chunkStart = -1;
      this.#anyStart = -1;
      this.#anyEnd = 0;
    }
    await this.chunk(samples);
  }

  async finish(): Promise<void> {
    await this.flush();
    await this.trailer();
    await this.#closeSegment();
    this.#state = "finished";
    await this.sink.close();
  }
}
