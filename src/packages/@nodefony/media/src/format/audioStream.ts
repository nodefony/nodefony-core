/**
 * Un flux de son sans fin et sans conteneur, tel qu'une radio l'envoie : des
 * trames AAC en ADTS (ISO/IEC 14496-3 §1.A.3.2, repris d'ISO/IEC 13818-7
 * §6.2 ; textes non relus ici) ou MPEG couche III (« MP3 », ISO/IEC 11172-3
 * §2.4.1.3 et 13818-3 ; idem), chacune précédée de son en-tête. Les tables
 * sont jugées sur des flux d'encodeurs, trame à trame, contre `ffprobe`.
 *
 * Tiré, jamais poussé : {@link AudioStreamDemuxer} demande des octets quand
 * son lecteur demande une trame. Rien n'est gardé derrière la lecture ; on
 * n'y revient donc pas (`seek` refuse).
 *
 * Arrivé au milieu d'une trame (un direct), ou après des octets perdus : il
 * cherche un en-tête que SUIT un autre du même flux, deux octets de
 * synchronisation se trouvant aussi dans le son.
 *
 * Aucun accès au DOM : le même code tourne sous Node.
 */
import { FormatError } from "./core/error";
import type {
  FormatReason,
  IAudioConfig,
  IDemuxer,
  IMediaInfo,
  ISample,
} from "./core/types";

export interface IAudioFrame {
  readonly format: "adts" | "mp3";
  /** Octets de l'en-tête à retirer avant le décodeur (MP3 : 0, il le lit). */
  readonly head: number;
  /** Octets de la trame, en-tête compris. */
  readonly size: number;
  /** Échantillons par canal. */
  readonly samples: number;
  /** Ce qui ne change pas d'une trame à l'autre du même flux. */
  readonly key: number;
  readonly sampleRate: number;
  readonly channels: number;
  /** Type d'objet AAC (le `x` de `mp4a.40.x`) ; 0 en MP3. */
  readonly objectType: number;
}

/** Octets d'en-tête nécessaires pour lire une trame. */
export const FRAME_HEAD = 7;
const ADTS_RATES: readonly number[] = [
  96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025,
  8000, 7350,
];
const MP3_RATES: readonly number[] = [44100, 48000, 32000];
/** Débits de la couche III, en kbit/s : MPEG-1, puis MPEG-2 et 2.5. */
const MP3_KBPS: readonly [readonly number[], readonly number[]] = [
  [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320],
  [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160],
];

/** La trame dont l'en-tête est à `at` ; `null` : ce n'en est pas un, ou il n'est pas entier. */
export function audioFrame(bytes: Uint8Array, at: number): IAudioFrame | null {
  if (at < 0 || at + FRAME_HEAD > bytes.length) return null;
  const b = (i: number): number => bytes[at + i] ?? 0;
  if (b(0) !== 0xff) return null;
  if ((b(1) & 0xf6) === 0xf0) {
    const sampleRate = ADTS_RATES.at((b(2) >> 2) & 15);
    const layout = ((b(2) & 1) << 2) | (b(3) >> 6);
    const head = (b(1) & 1) === 1 ? 7 : 9;
    const size = ((b(3) & 3) << 11) | (b(4) << 3) | (b(5) >> 5);
    // Canaux décrits dans le flux, ou plusieurs blocs par trame : un décodeur
    // ne les prendrait pas en un morceau.
    if (sampleRate === undefined || layout === 0 || (b(6) & 3) !== 0)
      return null;
    if (size <= head) return null;
    return {
      format: "adts",
      head,
      size,
      samples: 1024,
      key: ((b(1) & 0xfe) << 16) | ((b(2) & 0xfd) << 8) | (b(3) & 0xc0),
      sampleRate,
      channels: layout === 7 ? 8 : layout,
      objectType: (b(2) >> 6) + 1,
    };
  }
  // Couche III (`01`), version connue (`01` est réservé).
  const version = (b(1) >> 3) & 3;
  if ((b(1) & 0xe6) !== 0xe2 || version === 1) return null;
  const base = MP3_RATES.at((b(2) >> 2) & 3);
  const kbps = MP3_KBPS[version === 3 ? 0 : 1].at(b(2) >> 4);
  // Débit libre (0) : la taille ne se lit pas dans l'en-tête.
  if (base === undefined || kbps === undefined || kbps === 0) return null;
  const sampleRate = version === 3 ? base : version === 2 ? base / 2 : base / 4;
  const samples = version === 3 ? 1152 : 576;
  const mono = b(3) >> 6 === 3;
  return {
    format: "mp3",
    head: 0,
    size:
      Math.floor(((samples / 8) * kbps * 1000) / sampleRate) +
      ((b(2) >> 1) & 1),
    samples,
    // Le débit et le mode stéréo changent d'une trame à l'autre.
    key: ((b(1) & 0xfe) << 16) | ((b(2) & 0x0c) << 8) | (mono ? 1 : 0),
    sampleRate,
    channels: mono ? 1 : 2,
    objectType: 0,
  };
}

/** Ce que le décodeur attend : les trames ADTS lui sont données nues, leur `AudioSpecificConfig` à part. */
const configOf = (f: IAudioFrame): IAudioConfig => {
  const { sampleRate, channels, objectType } = f;
  if (f.format === "mp3")
    return { codec: "mp3", sampleRate, numberOfChannels: channels };
  const rate = ADTS_RATES.findIndex((r) => r === sampleRate);
  const layout = channels === 8 ? 7 : channels;
  return {
    codec: `mp4a.40.${String(objectType)}`,
    sampleRate,
    numberOfChannels: channels,
    description: new Uint8Array([
      (objectType << 3) | (rate >> 1),
      ((rate & 1) << 7) | (layout << 3),
    ]),
  };
};

/** Sans une trame au bout de tant d'octets, ce n'est pas un tel flux. */
const LOST_BYTES = 64 * 1024;
const TRACK = 1;

/**
 * @param read - les octets suivants du flux ; `null` : il est fini. Une
 * lecture à la fois.
 */
export class AudioStreamDemuxer implements IDemuxer {
  readonly #read: () => Promise<Uint8Array | null>;
  #bytes: Uint8Array = new Uint8Array(0);
  #at = 0;
  /** Octets du flux avant `#bytes`, pour situer un refus. */
  #before = 0;
  #done = false;
  #closed = false;
  #first: IAudioFrame | null = null;
  #ticks = 0;

  constructor(read: () => Promise<Uint8Array | null>) {
    this.#read = read;
  }

  #fail(reason: FormatReason): FormatError {
    return new FormatError(
      reason,
      this.#first?.format ?? "adts",
      this.#before + this.#at,
    );
  }
  #isClosed(): boolean {
    return this.#closed;
  }

  /** Lit la suite ; faux : il n'y en a plus. */
  async #more(): Promise<boolean> {
    if (this.#done) return false;
    const next = await this.#read();
    if (next === null || this.#isClosed()) {
      this.#done = true;
      return false;
    }
    const rest = this.#bytes.subarray(this.#at);
    this.#before += this.#at;
    this.#at = 0;
    if (rest.length === 0) this.#bytes = next;
    else {
      this.#bytes = new Uint8Array(rest.length + next.length);
      this.#bytes.set(rest);
      this.#bytes.set(next, rest.length);
    }
    return true;
  }

  /**
   * Passe une étiquette ID3v2 en tête (id3.org, « ID3 tag version 2.4.0 »
   * §3.1, non relu ici) : une image peut y tenir des centaines de Kio.
   */
  async #tag(): Promise<void> {
    while (this.#bytes.length - this.#at < 10)
      if (!(await this.#more())) return;
    const b = this.#bytes.subarray(this.#at, this.#at + 10);
    if (b[0] !== 0x49 || b[1] !== 0x44 || b[2] !== 0x33) return;
    // Taille sur 4 × 7 bits, en-tête non compris ; pied facultatif de 10 octets.
    let left = ((b.at(5) ?? 0) & 0x10) === 0 ? 10 : 20;
    left += b.subarray(6).reduce((n, v) => n * 128 + (v & 127), 0);
    for (;;) {
      const here = Math.min(left, this.#bytes.length - this.#at);
      this.#at += here;
      left -= here;
      if (left === 0 || !(await this.#more())) return;
    }
  }

  /** La trame suivante, entière à `#at` ; `null` : le flux est fini. */
  async #frame(signal?: AbortSignal): Promise<IAudioFrame | null> {
    /** La trame précédente finissait ici : un en-tête du même flux suffit. */
    let sure = this.#first !== null;
    let skipped = 0;
    for (;;) {
      if (this.#closed) return null;
      if (signal?.aborted === true) throw this.#fail("aborted");
      const need = this.#bytes.length - this.#at;
      if (need < FRAME_HEAD) {
        if (await this.#more()) continue;
        return null;
      }
      const f = audioFrame(this.#bytes, this.#at);
      if (f !== null && (this.#first === null || f.key === this.#first.key)) {
        if (need < f.size + (sure ? 0 : FRAME_HEAD) && (await this.#more()))
          continue;
        if (this.#bytes.length - this.#at < f.size) return null;
        const next = sure ? f : audioFrame(this.#bytes, this.#at + f.size);
        // Le flux finit sur cette trame : rien ne la suit.
        const last = this.#done && this.#bytes.length - this.#at === f.size;
        if (last || next?.key === f.key) return f;
      } else if (sure && f !== null) {
        // Bien rangée, mais d'un autre réglage : le flux a changé de format.
        const next = audioFrame(this.#bytes, this.#at + f.size);
        if (next === null && need < f.size + FRAME_HEAD && (await this.#more()))
          continue;
        if (next?.key === f.key) throw this.#fail("unsupported");
      }
      sure = false;
      this.#at++;
      if (++skipped > LOST_BYTES)
        throw this.#fail(this.#first === null ? "signature" : "corrupt");
    }
  }

  async open(signal?: AbortSignal): Promise<IMediaInfo> {
    if (this.#first === null) await this.#tag();
    const first = this.#first ?? (await this.#frame(signal));
    if (this.#closed) throw this.#fail("state");
    if (first === null) throw this.#fail("truncated");
    this.#first = first;
    return {
      format: first.format,
      durationS: null,
      tracks: [
        {
          kind: "audio",
          id: TRACK,
          isDefault: true,
          timescale: first.sampleRate,
          durationTicks: null,
          webCodecs: true,
          config: configOf(first),
          channelOrder: null,
          delay: null,
        },
      ],
      tags: {},
      seekable: false,
      notes: [],
    };
  }

  /**
   * Les trames à venir, une seule fois.
   *
   * @yields une vue, valable jusqu'à la suivante
   */
  async *samples(options?: {
    readonly tracks?: readonly number[];
    readonly signal?: AbortSignal;
  }): AsyncIterableIterator<ISample> {
    await this.open(options?.signal);
    if (options?.tracks?.includes(TRACK) === false) return;
    for (;;) {
      const f = await this.#frame(options?.signal);
      if (f === null) return;
      const at = this.#at;
      this.#at += f.size;
      const pts = this.#ticks;
      this.#ticks += f.samples;
      yield {
        trackId: TRACK,
        dts: pts,
        pts,
        durationTicks: f.samples,
        key: true,
        data: this.#bytes.subarray(at + f.head, at + f.size),
      };
    }
  }

  seek(): Promise<number> {
    return Promise.reject(this.#fail("seek"));
  }

  close(): Promise<void> {
    this.#closed = true;
    this.#bytes = new Uint8Array(0);
    this.#at = 0;
    return Promise.resolve();
  }
}
