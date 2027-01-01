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
 * par échantillon) sur l'AVANCÉE de la prise — le plus récent instant reçu,
 * toutes pistes : un morceau va de la coupure précédente à la sienne, les
 * segments se suivent sans trou ni chevauchement, et ni une image arrivée
 * en retard, ni une durée annoncée démesurée (une image tenue 70 s) ne les
 * faussent.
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

/** Réglages d'un écrivain par morceaux ; tous facultatifs. */
export interface IChunkOptions {
  /** Durée visée d'un morceau, en secondes ; 1 par défaut. */
  readonly chunkSeconds?: number | undefined;
  /** Octets d'échantillons gardés avant de fermer le morceau ; 16 Mio par défaut. */
  readonly maxChunkBytes?: number | undefined;
  /** En segments (cible `ISegmentSink`) : durée visée d'un segment, en s ; 6 par défaut. */
  readonly segmentSeconds?: number | undefined;
}

/**
 * En segments, un morceau sans image clé est coupé à `segmentSeconds` + ce
 * reste (s) : la durée ARRONDIE d'un segment ne doit pas dépasser la cible
 * (RFC 8216 §4.3.3.1), elle peut donc aller jusqu'à la cible + 0,5 s ; une
 * image clé en retard (image tenue, `HOLD_S`) coupe d'abord, à l'heure.
 */
export const SEGMENT_SLACK = 0.45;

/** Silence de la vidéo, en `chunkSeconds`, au-delà duquel les autres pistes mènent. */
export const PILOT_SILENCE = 2;

/** La cible d'un écrivain en segments : les octets n'y vont pas, seule la fermeture passe. */
const segmentedSink = (target: ISegmentSink): IByteSink => ({
  write: () => Promise.resolve(),
  close: () => target.close(),
});

/** Une piste en cours d'écriture. */
export interface IMuxTrack {
  /** Numéro de la piste, à partir de 1. */
  readonly id: number;
  /** Ce que l'appelant a déclaré. */
  readonly track: INewTrack;
  /** Fin du dernier échantillon reçu, en ticks de la piste. */
  endTicks: number;
}

/** Un échantillon accepté : son dts est établi (celui donné, sinon son pts). */
export interface IMuxSample extends ISample {
  readonly dts: number;
}

/**
 * La base des écrivains par morceaux. Pour écrire un MP4, prendre `Mp4Muxer` ;
 * celle-ci sert à écrire un format de plus : l'en-tête, un morceau, la fin.
 */
export abstract class ChunkedMuxer implements IMuxer {
  protected readonly tracks: IMuxTrack[] = [];
  /** Octets écrits à la suite dans la cible : l'adresse du prochain. */
  protected positionBytes = 0;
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
  /** La piste pilote (son id) ; la vidéo (son id, `-1` sans vidéo). */
  #pilot = 0;
  #video = -1;
  /** Le dernier échantillon de la vidéo, en s (son silence se mesure là). */
  #videoAt = 0;
  /** Le morceau en attente : son premier échantillon pilote est-il un point d'accès (`null` : aucun) ? */
  #chunkKey: boolean | null = null;
  /**
   * L'avancée de la prise (plus récent instant reçu) ; le début du morceau
   * en attente ; la fin annoncée la plus loin, toutes pistes et sur la
   * pilote (s).
   */
  #frontier = 0;
  #from = -1;
  #reach = 0;
  #pilotReach = -1;
  /** Le segment en cours : ses morceaux écrits, leur taille, ses bornes en s. */
  #parts: Uint8Array<ArrayBuffer>[] = [];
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

  protected fail(reason: FormatError["reason"]): FormatError {
    return new FormatError(reason, this.format, this.positionBytes);
  }

  /** Écrit à la suite, et tient l'adresse ; en segments, les octets attendent leur segment. */
  protected async emit(bytes: Uint8Array<ArrayBuffer>): Promise<void> {
    if (this.#target === null) await this.sink.write(bytes);
    else {
      this.#parts.push(bytes);
      this.#partBytes += bytes.length;
    }
    this.positionBytes += bytes.length;
  }

  /** Les octets en attente, en UNE copie (aucune s'il n'y a qu'un morceau). */
  #take(): Uint8Array<ArrayBuffer> {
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

  /**
   * Déclare une piste avant `start` ; rend son numéro. `state` : déjà parti ;
   * `unsupported` : le format ne la porte pas.
   */
  addTrack(track: INewTrack): number {
    if (this.#state !== "new") throw this.fail("state");
    this.accept(track);
    const id = this.tracks.length + 1;
    this.tracks.push({ id, track, endTicks: 0 });
    return id;
  }

  async start(): Promise<void> {
    if (this.#state !== "new" || this.tracks.length === 0)
      throw this.fail("state");
    // La piste pilote : la première vidéo, sinon la première piste.
    const pilot =
      this.tracks.find((t) => t.track.kind === "video") ?? this.tracks.at(0);
    if (pilot !== undefined) this.#pilot = pilot.id;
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
    // Coupé sur une image clé de la vidéo — sauf sans vidéo, vidéo muette,
    // ou, en segments, un morceau qui atteint la durée d'un segment (une
    // image clé en retard ne le fait jamais déborder).
    const since = seconds - this.#since;
    const due =
      (since >= this.#seconds &&
        (video < 0 ||
          (t.id === video && sample.key) ||
          seconds - this.#videoAt > PILOT_SILENCE * this.#seconds)) ||
      (this.segmented && since >= this.#segmentSeconds + SEGMENT_SLACK);
    if (
      this.#pending.length > 0 &&
      (due || this.#held + sample.data.length > this.#bytes)
    )
      // Sur une image clé à l'heure, la coupure est l'image même (segments
      // ouverts exactement sur leur point d'accès) ; sinon, l'avancée.
      await this.#cut(
        t.id === video && sample.key && seconds >= this.#segmentEnd
          ? seconds
          : Math.max(this.#frontier, seconds),
      );
    if (this.#pending.length === 0) this.#since = seconds;
    this.#last.set(t.id, dts);
    t.endTicks = dts + sample.durationTicks;
    this.#pending.push({ ...sample, dts });
    this.#held += sample.data.length;
    // Les bornes du morceau : O(1), sans allocation.
    if (t.id === this.#pilot && this.#chunkKey === null)
      this.#chunkKey = sample.key;
    if (this.#from < 0) this.#from = seconds;
    if (seconds > this.#frontier) this.#frontier = seconds;
    const end = t.endTicks / scale;
    if (end > this.#reach) this.#reach = end;
    if (t.id === this.#pilot && end > this.#pilotReach) this.#pilotReach = end;
  }

  /**
   * Ferme le morceau en attente ; à la fin, il va jusqu'à la fin annoncée de
   * la pilote (des autres pistes sans elle), un morceau au plus au-delà de
   * l'avancée.
   */
  async flush(): Promise<void> {
    const reach = this.#pilotReach >= 0 ? this.#pilotReach : this.#reach;
    await this.#cut(
      Math.max(this.#frontier, Math.min(reach, this.#frontier + this.#seconds)),
    );
  }

  /** Ferme le morceau en attente, qui finit à `end` (s, temps de la prise). */
  async #cut(end: number): Promise<void> {
    if (this.#state !== "started") throw this.fail("state");
    if (this.#pending.length === 0) return;
    const samples = this.#pending;
    this.#pending = [];
    this.#held = 0;
    if (this.#target !== null) {
      // Ce morceau ferait dépasser le segment : le segment se ferme avant.
      if (
        this.#segmentStart >= 0 &&
        end - this.#segmentStart > this.#segmentSeconds
      )
        await this.#closeSegment();
      if (this.#segmentStart < 0) {
        this.#segmentStart = Math.max(this.#segmentEnd, this.#from);
        this.#segmentKey = this.#chunkKey === true;
      }
      if (end > this.#segmentEnd) this.#segmentEnd = end;
    }
    this.#chunkKey = null;
    this.#from = -1;
    this.#reach = 0;
    this.#pilotReach = -1;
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
