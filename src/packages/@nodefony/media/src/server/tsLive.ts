/**
 * Un direct HLS découpé dans un flux MPEG-TS qui arrive, sans encodeur ni
 * multiplexeur : la vidéo recopiée paquet par paquet, chaque piste de son AAC
 * remise en trames entières, un segment par piste (RFC 8216 §3.2, §4.3.4.1).
 *
 * Fait pour OUVRIR VITE : les premiers segments sont courts, et le premier
 * part de la première image clé reçue.
 *
 * Module pur : des paquets en entrée, des fichiers (nom, contenu) en sortie.
 */
import {
  TS_PACKET,
  payloadAt,
  pesTimes,
  pidOf,
  psiOf,
  pmtPidOf,
  ptsGap,
  streamsOf,
  u8,
} from "../format/mpegts";
import type { ITsStream } from "../format/mpegts";
import {
  PES_PAYLOAD_MAX,
  audioPes,
  renumber,
  singleStreamPsi,
  splitPes,
  unboundedPes,
} from "../format/tsWrite";

/** `stream_type` (ISO/IEC 13818-1, tableau 2-34). */
const H264 = 0x1b;
const ADTS = 0x0f;
/** Unités de 90 kHz par ms (§2.4.3.7). */
const PER_MS = 90;
/** Au-delà, l'horloge de la source a sauté : discontinuité (RFC 8216 §4.3.2.3). */
const JUMP = 5_000 * PER_MS;
/** Son gardé avant la première image clé, au plus. */
const EARLY_SOUND = 3_000 * PER_MS;
/** `sampling_frequency_index` → Hz (ISO/IEC 14496-3, tableau 1.18). */
const RATES = [
  96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025,
  8000, 7350,
] as const;

/** Les fichiers d'une piste. */
export interface ITsLiveNames {
  /** Le nom de sa liste. */
  readonly list: string;
  /** Le nom de son segment `n`. */
  segment(n: number): string;
}

/** Une piste de son retenue par l'application. */
export interface ITsLiveSound {
  /** Son PID dans le flux. */
  readonly pid: number;
  /** Ses fichiers. */
  readonly names: ITsLiveNames;
}

/** Ce que l'en-tête ADTS d'une piste dit (ISO/IEC 13818-7 §6.2). */
export interface ITsLiveSoundLayout {
  /** En Hz. */
  readonly sampleRate: number;
  /** `channel_configuration`. */
  readonly channels: number;
}

/** Ce qu'il faut pour découper un flux MPEG-TS en direct HLS. */
export interface ITsLiveOptions {
  /** Les fichiers de la vidéo. */
  readonly video: ITsLiveNames;
  /**
   * Choisit les pistes de son parmi celles, en AAC ADTS, que le flux déclare
   * (PMT). Appelé une fois, au premier programme lu.
   */
  readonly sounds: (streams: readonly ITsStream[]) => readonly ITsLiveSound[];
  /** Un fichier à écrire : un segment, puis la liste qui le nomme. */
  readonly onFile: (name: string, content: Uint8Array | string) => void;
  /** Un segment sorti de la liste depuis assez longtemps pour s'effacer. */
  readonly onExpired: (name: string) => void;
  /** Première trame d'une piste de son. */
  readonly onLayout?:
    ((pid: number, layout: ITsLiveSoundLayout) => void) | undefined;
  /**
   * Le flux ne peut pas continuer ainsi : `unsupported` (ni H.264, ni AAC en
   * ADTS), `changed` (d'autres pistes qu'à l'ouverture).
   */
  readonly onEnd: (reason: "unsupported" | "changed") => void;
  /** Une image ou du son abîmé à la réception, écarté. */
  readonly onDamage?: (() => void) | undefined;
  /** Numéro du premier segment (0) ; au-delà de 0, une discontinuité l'annonce. */
  readonly startNumber?: number | undefined;
  /** Durée visée d'un segment (1000 ms), coupé sur une image clé. */
  readonly segmentMs?: number | undefined;
  /**
   * Durée du tout premier (120 ms) : l'image clé et de quoi réveiller le
   * décodeur, qui met le plus long (~1 s sur une puce) à démarrer.
   */
  readonly firstSegmentMs?: number | undefined;
  /**
   * Le son reçu juste avant la première image, gardé (500 ms). En diffusion
   * le son arrive APRÈS l'image du même instant : l'attendre retarderait le
   * premier segment d'autant.
   */
  readonly soundLeadMs?: number | undefined;
  /** Durée visée des suivants (400 ms), coupés sur n'importe quelle image. */
  readonly startSegmentMs?: number | undefined;
  /** Combien de segments courts au départ, le premier compris (4). */
  readonly startSegments?: number | undefined;
  /** Segments listés (10). */
  readonly listSize?: number | undefined;
  /** Segments gardés après leur sortie de la liste (3). */
  readonly keep?: number | undefined;
  /** L'heure du premier échantillon (`EXT-X-PROGRAM-DATE-TIME`). */
  readonly now?: (() => number) | undefined;
}

/** Un découpeur de direct. */
export interface ITsLive {
  /** Des paquets TS entiers, dans l'ordre. Gardés tels quels jusqu'au segment. */
  push(ts: Uint8Array): void;
}

interface IListed {
  readonly name: string;
  readonly ms: number;
  readonly date: number;
  readonly discontinuity: boolean;
}

/** La liste d'une piste, et ses segments passés. */
class LiveList {
  readonly #listed: IListed[] = [];
  readonly #expired: string[] = [];
  #sequence: number;
  /** Discontinuités sorties de la liste (RFC 8216 §4.3.3.3). */
  #dropped = 0;
  #target: number;
  /** Segments écrits depuis l'ouverture. */
  count = 0;
  /** Le prochain segment suit une coupure. */
  broken: boolean;

  constructor(
    readonly names: ITsLiveNames,
    readonly options: {
      readonly [
        K in
          | "startNumber"
          | "segmentMs"
          | "listSize"
          | "keep"
          | "onFile"
          | "onExpired"
      ]: NonNullable<ITsLiveOptions[K]>;
    },
  ) {
    this.#sequence = options.startNumber;
    this.#target = Math.ceil(options.segmentMs / 1000);
    this.broken = options.startNumber > 0;
  }

  add(content: Uint8Array, ms: number, date: number): void {
    const { onFile, onExpired, listSize, keep, startNumber } = this.options;
    const name = this.names.segment(startNumber + this.count);
    this.count++;
    // §4.3.3.1 : aucune durée arrondie ne dépasse la durée cible.
    this.#target = Math.max(this.#target, Math.round(ms / 1000));
    this.#listed.push({ name, ms, date, discontinuity: this.broken });
    this.broken = false;
    if (this.#listed.length > listSize) {
      const old = this.#listed.shift();
      this.#sequence++;
      if (old?.discontinuity === true) this.#dropped++;
      if (old !== undefined) this.#expired.push(old.name);
    }
    onFile(name, content);
    onFile(this.names.list, this.render());
    while (this.#expired.length > keep) onExpired(this.#expired.shift() ?? "");
  }

  render(): string {
    const lines = [
      "#EXTM3U",
      "#EXT-X-VERSION:3",
      `#EXT-X-TARGETDURATION:${this.#target}`,
      `#EXT-X-MEDIA-SEQUENCE:${this.#sequence}`,
    ];
    if (this.#dropped > 0)
      lines.push(`#EXT-X-DISCONTINUITY-SEQUENCE:${this.#dropped}`);
    for (const s of this.#listed) {
      if (s.discontinuity) lines.push("#EXT-X-DISCONTINUITY");
      lines.push(
        `#EXT-X-PROGRAM-DATE-TIME:${new Date(s.date).toISOString()}`,
        `#EXTINF:${(s.ms / 1000).toFixed(3)},`,
        s.name,
      );
    }
    return `${lines.join("\n")}\n`;
  }
}

/** Le début de l'image : la première image clé, et son heure. */
interface IOrigin {
  readonly pts: number;
  readonly dts: number;
  readonly date: number;
}

/** Un PES qui arrive : sa charge complète, ou rien s'il lui manque un paquet. */
interface IOpenPes {
  readonly pts: number;
  readonly dts: number;
  packets: Uint8Array[];
  damaged: boolean;
  /** Le début de son image se cherche encore. */
  seeking: boolean;
  /** Octets de charge parcourus, et les quatre derniers. */
  read: number;
  code: number;
}

/**
 * Cherche dans `p` l'AUD qui ouvre une image (ISO/IEC 14496-10 §7.4.1.2.3 ;
 * obligatoire dans un TS, ISO/IEC 13818-1 §2.14.1).
 *
 * @param from - où commence la charge à lire
 * @returns combien d'octets du PES le précèdent ; −1 : pas dans ce paquet
 */
function seekPicture(pes: IOpenPes, p: Uint8Array, from: number): number {
  for (let i = from; i < TS_PACKET; i++) {
    const before = pes.code >>> 24;
    pes.code = ((pes.code << 8) | (p[i] ?? 0)) >>> 0;
    pes.read++;
    if ((pes.code & 0xffffff1f) !== 0x109) continue;
    // Le `zero_byte` d'avant lui appartient (annexe B, §B.1.2).
    return pes.read - (before === 0 ? 5 : 4);
  }
  return -1;
}

/**
 * Une image où un décodeur peut entrer : le flux le signale
 * (`random_access_indicator`, §2.4.3.5), ou le PES s'ouvre par un SPS ou une
 * IDR (ISO/IEC 14496-10 §7.4.1).
 */
function isKey(p: Uint8Array): boolean {
  const at = payloadAt(p, 0);
  if (at > 5 && (u8(p, 5) & 0x40) !== 0) return true;
  for (let i = at + 9 + (p[at + 8] ?? 0); i + 3 < TS_PACKET; i++) {
    if (p[i] !== 0 || p[i + 1] !== 0 || p[i + 2] !== 1) continue;
    const type = (p[i + 3] ?? 0) & 0x1f;
    if (type === 5 || type === 7) return true;
  }
  return false;
}

/** Suit `continuity_counter` (§2.4.3.3). */
class Continuity {
  #last = -1;
  /** `skip` : un doublon ; `lost` : des paquets manquent avant lui. */
  check(p: Uint8Array): "ok" | "skip" | "lost" {
    const control = u8(p, 3);
    if ((control & 0x10) === 0) return "skip"; // sans charge utile
    const counter = control & 15;
    const last = this.#last;
    this.#last = counter;
    if (last === -1 || counter === ((last + 1) & 15)) return "ok";
    // Une coupure voulue par la source (`discontinuity_indicator`) n'est pas une perte.
    if ((control & 0x20) !== 0 && u8(p, 4) > 0 && (u8(p, 5) & 0x80) !== 0)
      return "ok";
    return counter === last ? "skip" : "lost";
  }
}

const joined = (parts: readonly Uint8Array[]): Uint8Array<ArrayBuffer> => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

/** Un mot de synchronisation ADTS (ISO/IEC 13818-7 §6.2). */
const isSync = (b: Uint8Array, i: number): boolean =>
  b[i] === 0xff && ((b[i + 1] ?? 0) & 0xf6) === 0xf0;

/** Une trame ADTS entière, datée. */
interface ISoundFrame {
  readonly pts: number;
  readonly ticks: number;
  readonly bytes: Uint8Array;
}

/** Une piste de son : ses trames, puis ses segments. */
class SoundTrack {
  readonly #continuity = new Continuity();
  readonly #psi: Uint8Array;
  /** Octets reçus, pas encore une trame entière. */
  #rest: Uint8Array = new Uint8Array(0);
  /** Date de la prochaine trame ; `null` : à lire dans le prochain PES. */
  #clock: number | null = null;
  /** La date du dernier PES, et où sa charge commence dans `#rest`. */
  #stamp: { pts: number; at: number } | null = null;
  /** Du son manque, ou rien reçu : on reprend à un début de PES. */
  #waiting = true;
  /** La dernière trame lue finissait là où la suivante commence. */
  #synced = false;
  #frames: ISoundFrame[] = [];
  #counter = 0;
  #known = false;

  constructor(
    readonly pid: number,
    readonly list: LiveList,
    readonly targetMs: (n: number) => number,
    readonly lead: number,
    readonly options: ITsLiveOptions,
  ) {
    this.#psi = singleStreamPsi(ADTS, pid);
  }

  /** L'horloge a sauté : rien de ce qui attend ne suit. */
  reset(): void {
    this.#frames = [];
    this.#lose();
    this.list.broken = this.list.count > 0 || this.list.broken;
  }

  #lose(): void {
    this.#rest = new Uint8Array(0);
    this.#clock = null;
    this.#stamp = null;
    this.#waiting = true;
    this.#synced = false;
  }

  /** @param origin - début de l'image (PTS), et son heure ; `null` : pas encore. */
  push(p: Uint8Array, origin: IOrigin | null): void {
    const state = this.#continuity.check(p);
    if (state === "skip") return;
    if (state === "lost") {
      this.#lose();
      this.options.onDamage?.();
    }
    let at = payloadAt(p, 0);
    if ((u8(p, 1) & 0x40) !== 0) {
      const pts = pesTimes(p, 0)?.pts;
      at += 9 + (p[at + 8] ?? 0);
      if (pts !== undefined) {
        this.#stamp = { pts, at: this.#rest.length };
        this.#waiting = false;
      }
    }
    if (this.#waiting || at >= TS_PACKET) return;
    this.#read(p.subarray(at));
    this.#cut(origin);
  }

  #read(data: Uint8Array): void {
    const b = this.#rest.length === 0 ? data : joined([this.#rest, data]);
    let at = 0;
    while (at + 7 <= b.length) {
      const size =
        (((b[at + 3] ?? 0) & 3) << 11) |
        ((b[at + 4] ?? 0) << 3) |
        ((b[at + 5] ?? 0) >> 5);
      const rate = RATES.at(((b[at + 2] ?? 0) >> 2) & 15);
      if (!isSync(b, at) || rate === undefined || size < 7) {
        this.#synced = false;
        at++; // pris au milieu d'une trame : jusqu'à la suivante
        continue;
      }
      // Un mot de synchronisation peut se trouver DANS une trame : la suivante le confirme.
      if (at + size + (this.#synced ? 0 : 2) > b.length) break;
      if (!this.#synced && !isSync(b, at + size)) {
        at++;
        continue;
      }
      this.#synced = true;
      // La date d'un PES est celle de la première trame qui y COMMENCE (§2.4.3.7).
      if (this.#stamp !== null && at >= this.#stamp.at) {
        this.#clock = this.#stamp.pts;
        this.#stamp = null;
      }
      this.#frame(b.slice(at, at + size), rate);
      at += size;
    }
    this.#rest = b.slice(at);
    if (this.#stamp !== null) this.#stamp.at = Math.max(0, this.#stamp.at - at);
  }

  #frame(bytes: Uint8Array, rate: number): void {
    if (!this.#known) {
      this.#known = true;
      this.options.onLayout?.(this.pid, {
        sampleRate: rate,
        channels: ((u8(bytes, 2) & 1) << 2) | (u8(bytes, 3) >> 6),
      });
    }
    const pts = this.#clock;
    if (pts === null) return;
    const ticks = (1024 * 90_000) / rate;
    const last = this.#frames.at(-1);
    if (last !== undefined && Math.abs(ptsGap(pts, last.pts)) > JUMP)
      this.#frames = [];
    this.#frames.push({ pts, ticks, bytes });
    this.#clock = pts + ticks;
  }

  #cut(origin: IOrigin | null): void {
    const frames = this.#frames;
    const last = frames.at(-1);
    if (last === undefined) return;
    if (origin === null) {
      while (ptsGap(last.pts, frames[0]?.pts ?? last.pts) > EARLY_SOUND)
        frames.shift();
      return;
    }
    // Un peu d'avance seulement : le lecteur jette ce qui précède l'image.
    if (this.list.count === 0 || this.list.broken) {
      const from = frames.findIndex(
        (f) => ptsGap(f.pts + f.ticks, origin.pts) > -this.lead,
      );
      frames.splice(0, from === -1 ? frames.length : from);
    }
    const first = frames.at(0);
    if (first === undefined) return;
    // L'horloge de l'image a sauté, celle du son pas encore.
    if (ptsGap(first.pts, origin.pts) > JUMP && this.list.broken) {
      this.#frames = [];
      return;
    }
    const ticks = ptsGap(last.pts + last.ticks, first.pts);
    if (ticks < this.targetMs(this.list.count) * PER_MS) return;
    this.list.add(
      this.#segment(frames),
      ticks / PER_MS,
      origin.date + ptsGap(first.pts, origin.pts) / PER_MS,
    );
    this.#frames = [];
  }

  /** Un PES par suite de trames sans trou : le lecteur date les trames d'après le premier. */
  #segment(frames: readonly ISoundFrame[]): Uint8Array {
    const parts: Uint8Array[] = [this.#psi];
    let run: ISoundFrame[] = [];
    let size = 0;
    const flush = (): void => {
      const first = run.at(0);
      if (first === undefined) return;
      const pes = audioPes(
        this.pid,
        Math.round(first.pts),
        joined(run.map((f) => f.bytes)),
        this.#counter,
      );
      this.#counter = (this.#counter + pes.length / TS_PACKET) & 15;
      parts.push(pes);
      run = [];
      size = 0;
    };
    for (const f of frames) {
      const prev = run.at(-1);
      if (
        prev !== undefined &&
        (size + f.bytes.length > PES_PAYLOAD_MAX ||
          Math.abs(ptsGap(f.pts, prev.pts + prev.ticks)) > f.ticks / 2)
      )
        flush();
      run.push(f);
      size += f.bytes.length;
    }
    flush();
    return joined(parts);
  }
}

/**
 * Découpe un direct HLS dans un flux TS à mesure qu'il arrive : une liste et
 * des segments pour la vidéo, autant pour chaque piste de son. Les dates du
 * flux ne sont pas touchées : image et son restent calés par construction.
 *
 * Une image dont il manque un paquet est écartée entière, comme une trame de
 * son coupée : un décodeur matériel refuse une image tronquée. Pour la même
 * raison, la fin d'une image que la source range au début du PES suivant lui
 * est rendue : un lecteur ne la recolle pas d'un segment à l'autre.
 */
export function createTsLive(options: ITsLiveOptions): ITsLive {
  const segmentMs = options.segmentMs ?? 1000;
  const startMs = Math.min(segmentMs, options.startSegmentMs ?? 400);
  const startSegments = options.startSegments ?? 4;
  const firstMs = Math.min(startMs, options.firstSegmentMs ?? 120);
  const lead = (options.soundLeadMs ?? 500) * PER_MS;
  const now = options.now ?? Date.now;
  const listOptions = {
    startNumber: options.startNumber ?? 0,
    segmentMs,
    listSize: options.listSize ?? 10,
    keep: options.keep ?? 3,
    onFile: options.onFile,
    onExpired: options.onExpired,
  };
  const targetMs = (n: number): number =>
    n === 0 ? firstMs : n < startSegments ? startMs : segmentMs;
  const list = new LiveList(options.video, listOptions);
  const continuity = new Continuity();
  const sounds = new Map<number, SoundTrack>();
  let pat: Uint8Array | null = null;
  let programs = "";
  let pmtPid = -1;
  let videoPid = -1;
  let psi: Uint8Array = new Uint8Array(0);
  let ended = false;
  let origin: IOrigin | null = null;
  /** Le segment vidéo en cours. */
  let packets: Uint8Array[] = [];
  let start: { dts: number } | null = null;
  let current: IOpenPes | null = null;
  /** L'image d'avant : complète, sauf sa fin, peut-être en tête de `current`. */
  let previous: IOpenPes | null = null;
  /** Le flux ouvre-t-il ses images par un AUD ? `null` : pas encore vu. */
  let delimited: boolean | null = null;
  /** `continuity_counter` du prochain paquet vidéo écrit. */
  let counter = 0;
  /** Date de la dernière image clé, et plus petit pas entre deux PES. */
  let keyDts = 0;
  let step = 0;
  let lastDts: number | null = null;

  const end = (reason: "unsupported" | "changed"): void => {
    ended = true;
    options.onEnd(reason);
  };

  const program = (p: Uint8Array): void => {
    if (pat === null) return;
    const tables = psiOf(joined([pat, p]));
    if (tables === null) return;
    const streams = streamsOf(tables);
    const found = JSON.stringify(streams);
    if (found === programs) return;
    if (programs !== "") {
      end("changed");
      return;
    }
    programs = found;
    const video = streams.find((s) => s.type === H264);
    const chosen = options.sounds(streams.filter((s) => s.type === ADTS));
    if (video === undefined || chosen.length === 0) {
      end("unsupported");
      return;
    }
    videoPid = video.pid;
    psi = singleStreamPsi(H264, videoPid);
    for (const s of chosen) {
      const track = new LiveList(s.names, listOptions);
      sounds.set(s.pid, new SoundTrack(s.pid, track, targetMs, lead, options));
    }
  };

  /** Ferme le segment vidéo : il va jusqu'à `dts`. */
  const close = (dts: number): void => {
    if (start === null || origin === null) return;
    const content = joined([psi, ...packets]);
    // Des images écartées, des paquets ajoutés : la suite se recompte.
    counter = renumber(content, psi.length, counter);
    list.add(
      content,
      ptsGap(dts, start.dts) / PER_MS,
      // Par le DTS : au milieu d'un groupe d'images, le PTS avance par à-coups.
      origin.date + ptsGap(start.dts, origin.dts) / PER_MS,
    );
    packets = [];
    start = null;
  };

  /** L'horloge de la source a sauté : on repart d'une image clé, après une discontinuité. */
  const restart = (): void => {
    if (lastDts !== null) close(lastDts + step);
    list.broken = list.count > 0 || list.broken;
    for (const s of sounds.values()) s.reset();
    origin = null;
    lastDts = null;
  };

  /**
   * Une image commence-t-elle ici ? En trames séparées, une image fait deux
   * PES : on ne coupe pas entre les deux. Compté en durée depuis l'image clé,
   * un flux qui mêle les deux codages reste juste.
   */
  const wholePicture = (dts: number): boolean =>
    step === 0 || Math.round(ptsGap(dts, keyDts) / step) % 2 === 0;

  /** L'image finie rejoint le segment ; le premier commence à une image clé. */
  const commit = (): void => {
    const done = previous;
    previous = null;
    if (done === null || done.damaged) return;
    if (start === null) {
      // Une suite peut commencer à toute image ; un début, à une image clé.
      if (origin === null) {
        if (!isKey(done.packets[0] ?? psi)) return;
        origin = { pts: done.pts, dts: done.dts, date: now() };
      }
      start = { dts: done.dts };
    }
    packets.push(...done.packets);
  };

  const cutBefore = (dts: number, key: boolean): boolean => {
    if (start === null) return false;
    const ms = ptsGap(dts, start.dts) / PER_MS;
    if (list.count < startSegments)
      return ms >= targetMs(list.count) && wholePicture(dts);
    if (key) return ms >= segmentMs / 2;
    return ms >= 2 * segmentMs && wholePicture(dts); // image clé absente ou perdue
  };

  /**
   * L'image de `current` commence après `tail` octets, la fin de celle
   * d'avant : celle-ci est complète, et l'on peut couper entre les deux.
   */
  const begin = (pes: IOpenPes, tail: number): void => {
    pes.seeking = false;
    if (tail > 0) {
      const split = splitPes(pes.packets, tail);
      pes.packets = split.packets;
      const first = previous?.packets[0];
      if (previous !== null && first !== undefined) {
        previous.packets[0] = unboundedPes(first);
        previous.packets.push(...split.tail);
      }
    }
    commit();
    const { dts } = pes;
    if (lastDts !== null) {
      const gap = ptsGap(dts, lastDts);
      if (Math.abs(gap) > JUMP) restart();
      else if (gap > 0) step = step === 0 ? gap : Math.min(step, gap);
    }
    lastDts = dts;
    const key = isKey(pes.packets[0] ?? psi);
    if (cutBefore(dts, key)) close(dts);
    if (key) keyDts = dts;
  };

  const seek = (pes: IOpenPes, p: Uint8Array, from: number): void => {
    const tail = seekPicture(pes, p, from);
    if (tail === -1) return;
    delimited = true;
    begin(pes, tail);
  };

  const picture = (p: Uint8Array): void => {
    const state = continuity.check(p);
    if (state === "skip") return;
    if (state === "lost") {
      if (current !== null) current.damaged = true;
      // La fin de l'image d'avant était peut-être dans ce qui manque.
      if (current?.seeking === true && delimited === true && previous !== null)
        previous.damaged = true;
      options.onDamage?.();
    }
    const times = (u8(p, 1) & 0x40) === 0 ? null : pesTimes(p, 0);
    if (times === null) {
      if (current === null) return;
      current.packets.push(p);
      if (current.seeking) seek(current, p, payloadAt(p, 0));
      return;
    }
    if (current?.seeking === true) {
      // Un PES entier sans AUD : ce flux n'en met pas, ses PES sont pris tels quels.
      if (delimited === null && !current.damaged) delimited = false;
      begin(current, 0);
    }
    previous = current;
    const pes: IOpenPes = {
      ...times,
      packets: [p],
      damaged: false,
      seeking: true,
      read: 0,
      code: 0xffffffff,
    };
    current = pes;
    const at = payloadAt(p, 0);
    if (delimited === false) begin(pes, 0);
    else seek(pes, p, at + 9 + (p[at + 8] ?? 0));
  };

  const packet = (p: Uint8Array): void => {
    const pid = pidOf(p, 0);
    if (pid === videoPid) {
      picture(p);
      return;
    }
    const sound = sounds.get(pid);
    if (sound !== undefined) {
      sound.push(p, origin);
      return;
    }
    if ((u8(p, 1) & 0x40) === 0) return;
    if (pid === 0) {
      pat = p;
      pmtPid = pmtPidOf(p);
    } else if (pid === pmtPid) program(p);
  };

  return {
    push(ts) {
      for (let i = 0; i + TS_PACKET <= ts.length; i += TS_PACKET) {
        if (ended) return;
        // Un paquet déclaré fautif par la source (`transport_error_indicator`) est perdu.
        if (ts[i] === 0x47 && ((ts[i + 1] ?? 0) & 0x80) === 0)
          packet(ts.subarray(i, i + TS_PACKET));
      }
    },
  };
}
