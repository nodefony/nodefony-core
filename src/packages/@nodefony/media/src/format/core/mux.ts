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
 */
import { FormatError } from "./error";
import type {
  ContainerFormat,
  IByteSink,
  IMuxer,
  INewTrack,
  ISample,
} from "./types";

export interface IChunkOptions {
  /** Durée visée d'un morceau, en secondes ; 1 par défaut. */
  readonly chunkSeconds?: number;
  /** Octets d'échantillons gardés avant de fermer le morceau ; 16 Mio par défaut. */
  readonly maxChunkBytes?: number;
}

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
  readonly #seconds: number;
  readonly #bytes: number;
  #state: "new" | "started" | "finished" = "new";
  #pending: IMuxSample[] = [];
  #held = 0;
  #since = 0;
  readonly #last = new Map<number, number>();

  constructor(
    protected readonly sink: IByteSink,
    protected readonly format: ContainerFormat,
    options: IChunkOptions = {},
  ) {
    this.#seconds = options.chunkSeconds ?? 1;
    this.#bytes = options.maxChunkBytes ?? 16 * 1024 * 1024;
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

  /** Écrit à la suite, et tient l'adresse. */
  protected async emit(bytes: Uint8Array): Promise<void> {
    await this.sink.write(bytes);
    this.position += bytes.length;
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
    this.#state = "started";
    await this.header();
  }

  async write(sample: ISample): Promise<void> {
    const t = this.tracks.find((x) => x.id === sample.trackId);
    if (this.#state !== "started" || t === undefined) throw this.fail("state");
    const dts = sample.dts ?? sample.pts;
    // Sans horodatage, ou en arrière dans sa piste : rien ne peut l'ordonner.
    if (dts === null || dts < (this.#last.get(t.id) ?? -Infinity))
      throw this.fail("order");
    const seconds = dts / t.track.timescale;
    const pilot = this.tracks.find((x) => x.track.kind === "video") ?? null;
    const due =
      seconds - this.#since >= this.#seconds &&
      (pilot === null || (pilot === t && sample.key));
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
  }

  async flush(): Promise<void> {
    if (this.#state !== "started") throw this.fail("state");
    if (this.#pending.length === 0) return;
    const samples = this.#pending;
    this.#pending = [];
    this.#held = 0;
    await this.chunk(samples);
  }

  async finish(): Promise<void> {
    await this.flush();
    await this.trailer();
    this.#state = "finished";
    await this.sink.close();
  }
}
