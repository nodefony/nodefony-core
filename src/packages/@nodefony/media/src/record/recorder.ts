/**
 * L'enregistreur de segments (ADR `0034-media-contrat.md`, D17) : reçoit les
 * segments fermés d'un découpage (tout écrivain par morceaux vers une
 * `ISegmentSink`) et les dépose sur un SUPPORT (`IRecordingTarget`), rangés
 * selon une ORGANISATION (`IRecordingLayout` : noms, types, index) — HLS +
 * fMP4 par défaut. Rien ne se perd quand le support ne répond plus : les
 * segments attendent dans une file bornée et repartent, dans l'ordre ; une
 * file pleine arrête l'enregistrement par un refus codé (D11), jamais par
 * une perte silencieuse.
 *
 * Isomorphe : aucun DOM, aucun module Node.
 */
import { EventPlaylist } from "../format/hls";
import type { IRecordedSegment, ISegmentSink } from "../format/core/types";

/** Les refus codés de l'enregistreur (D11) : seuls ces codes font partie du contrat. */
export type RecordReason =
  /** La file d'attente est pleine : le support ne suit plus. */
  | "queue-full"
  /** Le support refuse pour de bon (nom, taille, droits) : réessayer n'y changerait rien. */
  | "refused"
  /** Arrêté par `abort()`. */
  | "aborted";

/** Un enregistrement refusé ou perdu. Lire `reason`. */
export class RecordError extends Error {
  override readonly name = "RecordError";
  constructor(
    readonly reason: RecordReason,
    /** Le statut HTTP d'un refus du support, s'il y en a un. */
    readonly status: number | null = null,
  ) {
    super(`enregistrement : ${reason}${status === null ? "" : ` (${status})`}`);
  }
}

/**
 * Un support (D17) : il dépose un objet sous une clé, en REMPLAÇANT celui qui
 * porterait déjà ce nom (le manifeste est redéposé à chaque segment ; un
 * segment renvoyé après une coupure aussi). Une erreur `RecordError`
 * `refused` est définitive ; toute autre est réessayée.
 */
export interface IRecordingTarget {
  /** Dépose `bytes` sous `key`, du type MIME `type`. */
  put(key: string, bytes: Uint8Array<ArrayBuffer>, type: string): Promise<void>;
}

/**
 * L'index d'un enregistrement (un manifeste) : tenu au fil des segments
 * déposés, redéposé après chacun sous la même clé.
 */
export interface IRecordingIndex {
  /** Le nom de l'index sur le support. */
  readonly key: string;
  /** Son type MIME. */
  readonly type: string;
  /** Un segment de plus, sous `key` ; `date` : l'heure réelle de son début, s'il la faut. */
  add(key: string, segment: IRecordedSegment, date: Date | undefined): void;
  /** L'index tel qu'il est ; `ended` : l'enregistrement est fini. */
  render(ended: boolean): string;
}

/**
 * L'organisation d'un enregistrement sur son support (D17) : comment
 * s'appellent ses objets, leur type, et l'index qui les nomme. Le format
 * des octets (MP4, WebM…) vient du découpage ; l'organisation dit comment
 * les ranger (HLS, DASH, un simple dossier…).
 */
export interface IRecordingLayout {
  /** La section d'initialisation. */
  readonly init: { readonly key: string; readonly type: string };
  /** Le type des segments. */
  readonly segmentType: string;
  /** Le nom du segment n° `sequence` (1, 2, …). */
  segmentKey(sequence: number): string;
  /** Un index neuf, pour UN enregistrement ; `null` : sans index. */
  index(): IRecordingIndex | null;
}

/** Les noms des objets d'un enregistrement HLS + fMP4, et leur type (RFC 8216 §4 ; `video/iso.segment`, IANA). */
export const RECORDING_INDEX = "index.m3u8";
/** Le nom de la section d'initialisation. */
export const RECORDING_INIT = "init.mp4";
/**
 * Le nom du segment n° `sequence` : `000001.m4s`. Au-delà de 999 999, plus de
 * chiffres.
 */
export const segmentKey = (sequence: number): string =>
  `${String(sequence).padStart(6, "0")}.m4s`;

/**
 * L'organisation HLS + fMP4 (D17, par défaut) : `init.mp4`, `000001.m4s`…,
 * et `index.m3u8` (type `EVENT`, RFC 8216 §4.3.3.5 ; {@link EventPlaylist}),
 * relu pendant l'enregistrement, clos par `EXT-X-ENDLIST`.
 *
 * @param targetS - la durée cible : le `segmentSeconds` du découpage (§6.2.1)
 */
export const hlsLayout = (targetS: number): IRecordingLayout => ({
  init: { key: RECORDING_INIT, type: "video/mp4" },
  segmentType: "video/iso.segment",
  segmentKey,
  index: () => {
    const playlist = new EventPlaylist(RECORDING_INIT, targetS);
    return {
      key: RECORDING_INDEX,
      type: "application/vnd.apple.mpegurl",
      add: (key, segment, date) =>
        playlist.add(
          date === undefined
            ? { uri: key, durationS: segment.durationS }
            : { uri: key, durationS: segment.durationS, date },
        ),
      render: (ended) => playlist.render(ended),
    };
  },
});

/** Où en est le dépôt. */
export interface IRecorderState {
  /** Segments reçus, et déposés. */
  readonly segments: number;
  /** Segments déposés. */
  readonly sent: number;
  /** Octets de segments en attente dans la file (l'index, petit, n'y compte pas). */
  readonly queuedBytes: number;
  /** Octets déposés, index compris. */
  readonly sentBytes: number;
  /** La dernière erreur du support pendant qu'il est réessayé ; `null` s'il répond. */
  readonly retrying: Error | null;
  /** Tout est déposé, index final compris. */
  readonly done: boolean;
}

/** Réglages de `segmentRecorder` ; tous facultatifs. */
export interface ISegmentRecorderOptions {
  /** L'organisation ; `hlsLayout(targetS)` par défaut. */
  readonly layout?: IRecordingLayout | undefined;
  /**
   * La durée cible de l'organisation par défaut : le `segmentSeconds` du
   * découpage ; 6 par défaut. Elle ne change jamais (RFC 8216 §6.2.1).
   */
  readonly targetS?: number | undefined;
  /** Octets de segments en attente au plus ; 64 Mio par défaut. Au-delà : `queue-full`. */
  readonly maxQueueBytes?: number | undefined;
  /** L'heure réelle du début : donnée à l'index avec le premier segment. */
  readonly startedAt?: Date | undefined;
  /** Premier délai avant de réessayer, doublé à chaque échec ; 1 000 ms. */
  readonly retryMs?: number | undefined;
  /** Délai maximal entre deux essais ; 30 000 ms. */
  readonly maxRetryMs?: number | undefined;
  /** L'état, à chaque changement. */
  readonly onState?: ((state: IRecorderState) => void) | undefined;
  /** L'attente entre deux essais (tests : une horloge simulée). */
  readonly wait?: ((ms: number) => Promise<void>) | undefined;
}

/**
 * L'enregistreur : une cible de segments à donner à `createMp4Capture`, qui les
 * dépose et réessaie seule.
 */
export interface ISegmentRecorder extends ISegmentSink {
  /** Où en est le dépôt. */
  readonly state: IRecorderState;
  /** Arrête tout : la file est abandonnée, `close` et `segment` rejettent (`aborted`). */
  abort(): void;
}

/** Un dépôt : toujours la même forme (accès monomorphes). */
interface IJob {
  readonly kind: 0 | 1 | 2;
  readonly key: string;
  readonly type: string;
  /** Ses octets ; l'index : lui-même, rendu à son premier essai, puis figé. */
  body: Uint8Array<ArrayBuffer> | IRecordingIndex;
  /** Pour l'index : tout est-il fini ? */
  readonly ended: boolean;
}
const INIT = 0;
const MEDIA = 1;
const INDEX = 2;

const encoder = new TextEncoder();
const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Dépose sur `target` la section d'initialisation, chaque segment et, après
 * chacun, l'index. Un seul dépôt à la fois, dans l'ordre : l'index ne nomme
 * jamais un segment pas encore déposé.
 *
 * Coût, pour un enregistrement sans fin : la file avance par un indice
 * (jamais `shift`), l'index qui attend est toujours le DERNIER de la file —
 * remplacé en O(1) — et n'est rendu qu'au moment de partir, une fois, puis
 * figé pour ses nouveaux essais : un support lent ne fait pas recalculer
 * l'index à chaque segment.
 */
export function segmentRecorder(
  target: IRecordingTarget,
  options: ISegmentRecorderOptions = {},
): ISegmentRecorder {
  const layout = options.layout ?? hlsLayout(options.targetS ?? 6);
  const index = layout.index();
  const max = options.maxQueueBytes ?? 64 * 1024 * 1024;
  const first = options.retryMs ?? 1000;
  const ceiling = options.maxRetryMs ?? 30_000;
  const wait = options.wait ?? sleep;
  /** La file : `queue[head]` part (ou est en cours) ; avant, déjà déposé. */
  let queue: IJob[] = [];
  let head = 0;
  let segments = 0;
  let sent = 0;
  let queuedBytes = 0;
  let sentBytes = 0;
  let retrying: Error | null = null;
  let done = false;
  let failure: RecordError | null = null;
  let pumping: Promise<void> | null = null;
  // Lu par fonction : `failure` change pendant les `await` (`abort`, un
  // refus), ce que l'analyse de flux ignore.
  const failed = (): RecordError | null => failure;

  const state = (): IRecorderState => ({
    segments,
    sent,
    queuedBytes,
    sentBytes,
    retrying,
    done,
  });
  const report = (): void => options.onState?.(state());

  /**
   * L'index qui attend encore (pas en cours de dépôt) est toujours le
   * dernier de la file : retiré AVANT d'y ajouter, le suivant le contiendra.
   */
  const unlist = (): void => {
    const last = queue.length - 1;
    if (last > head && queue[last]?.kind === INDEX) queue.pop();
  };
  /** L'index, en fin de file. */
  const playlist = (ended: boolean): void => {
    if (index === null) return;
    queue.push({
      kind: INDEX,
      key: index.key,
      type: index.type,
      body: index,
      ended,
    });
  };

  /** Dépose la file, un objet après l'autre ; réessaie sans fin, sauf refus. */
  const pump = async (): Promise<void> => {
    let delay = first;
    for (let job = queue.at(head); job !== undefined; job = queue.at(head)) {
      if (failed() !== null) return;
      // L'index se rend ici, une fois : il ne nomme que ce qui le précède.
      if ("render" in job.body)
        job.body = encoder.encode(job.body.render(job.ended));
      const bytes = job.body;
      try {
        await target.put(job.key, bytes, job.type);
      } catch (e) {
        if (failed() !== null) return;
        if (e instanceof RecordError && e.reason === "refused") {
          failure = e;
          report();
          return;
        }
        retrying = e instanceof Error ? e : new Error(String(e));
        report();
        await wait(delay);
        delay = Math.min(ceiling, delay * 2);
        continue;
      }
      if (failed() !== null) return;
      delay = first;
      retrying = null;
      head++;
      sentBytes += bytes.length;
      if (job.kind !== INDEX) queuedBytes -= bytes.length;
      if (job.kind === MEDIA) sent++;
      // Ce qui est déposé ne se garde pas : la file se compacte par moitié.
      if (head >= 64 && head * 2 >= queue.length) {
        queue = queue.slice(head);
        head = 0;
      }
      report();
    }
  };
  const kick = (): void => {
    pumping ??= pump().finally(() => {
      pumping = null;
      // Des objets arrivés pendant la dernière attente : on repart.
      if (head < queue.length && failure === null) kick();
    });
  };

  return {
    get state() {
      return state();
    },
    segment(segment: IRecordedSegment): Promise<void> {
      if (failure !== null) return Promise.reject(failure);
      const size = segment.bytes.length;
      if (queuedBytes + size > max)
        return Promise.reject(new RecordError("queue-full"));
      queuedBytes += size;
      if (segment.kind === "init")
        queue.push({
          kind: INIT,
          key: layout.init.key,
          type: layout.init.type,
          body: segment.bytes,
          ended: false,
        });
      else {
        const key = layout.segmentKey(segment.sequence);
        unlist();
        queue.push({
          kind: MEDIA,
          key,
          type: layout.segmentType,
          body: segment.bytes,
          ended: false,
        });
        if (index !== null) {
          index.add(
            key,
            segment,
            segments === 0 && options.startedAt !== undefined
              ? new Date(options.startedAt.getTime() + segment.startS * 1000)
              : undefined,
          );
          playlist(false);
        }
        segments++;
      }
      kick();
      report();
      return Promise.resolve();
    },
    async close(): Promise<void> {
      if (failure !== null) throw failure;
      unlist();
      playlist(true);
      kick();
      // Jusqu'à ce que la file soit vide, ou un refus.
      for (let p = pumping; p !== null; p = pumping) await p;
      const refused = failed();
      if (refused !== null) throw refused;
      done = true;
      report();
    },
    abort(): void {
      failure ??= new RecordError("aborted");
      queue = [];
      head = 0;
      queuedBytes = 0;
      report();
    },
  };
}
