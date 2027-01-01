/** Un flux de diffusion simulé, en paquets TS : tables, images datées, son ADTS. */
import { audioPes } from "../../src/format/tsWrite";
import { TS_PACKET } from "../../src/format/mpegts";

export const VIDEO = 0x100;
export const FRENCH = 0x101;
export const GERMAN = 0x102;
const PMT = 0x42;

/** Une section dans un paquet ; le CRC n'est pas vérifié à la lecture. */
const section = (pid: number, body: readonly number[]): Uint8Array => {
  const p = new Uint8Array(TS_PACKET).fill(0xff);
  p.set([0x47, 0x40 | (pid >> 8), pid & 0xff, 0x10, 0, ...body, 0, 0, 0, 0]);
  return p;
};
export const pat = section(0, [0, 0xb0, 13, 0, 1, 0xc1, 0, 0, 0, 1, 0xe0, PMT]);
export const pmt = (
  streams: readonly (readonly [number, number, string?])[],
) => {
  const es = streams.flatMap(([type, pid, lang]) => {
    const d =
      lang === undefined
        ? []
        : [0x0a, 4, ...Array.from(lang, (c) => c.charCodeAt(0)), 0];
    return [type, 0xe0 | (pid >> 8), pid & 0xff, 0xf0, d.length, ...d];
  });
  const len = 9 + es.length + 4;
  return section(PMT, [
    2,
    0xb0,
    len,
    0,
    1,
    0xc1,
    0,
    0,
    0xe1,
    0,
    0xf0,
    0,
    ...es,
  ]);
};
export const PROGRAM = pmt([
  [0x1b, VIDEO],
  [0x0f, FRENCH, "fra"],
  [0x0f, GERMAN, "deu"],
]);

/** Une source simulée : tient les compteurs de continuité. */
export class TsSource {
  readonly #counters = new Map<number, number>();
  #next(pid: number): number {
    const n = this.#counters.get(pid) ?? 0;
    this.#counters.set(pid, (n + 1) & 15);
    return n;
  }
  /** Une image de `packets` paquets, datée en ms. */
  picture(ms: number, key = false, packets = 2): Uint8Array[] {
    const t = ms * 90;
    const stamp = (mark: number, v: number) => [
      mark | ((Math.floor(v / 2 ** 30) & 7) << 1) | 1,
      (v >>> 22) & 0xff,
      ((v >>> 14) & 0xfe) | 1,
      (v >>> 7) & 0xff,
      ((v << 1) & 0xfe) | 1,
    ];
    return Array.from({ length: packets }, (_, n) => {
      const p = new Uint8Array(TS_PACKET).fill(0xaa);
      const start = n === 0;
      p.set([0x47, (start ? 0x40 : 0) | (VIDEO >> 8), VIDEO & 0xff]);
      p[3] = (start ? 0x30 : 0x10) | this.#next(VIDEO);
      if (start)
        p.set([
          1, key ? 0x40 : 0, 0, 0, 1, 0xe0, 0, 0, 0x80, 0xc0, 10,
          ...stamp(0x30, t + 7200), ...stamp(0x10, t),
        ], 4); // prettier-ignore
      return p;
    });
  }
  /** `count` trames ADTS (48 kHz, stéréo) de 100 octets ; `cut` octets orphelins devant. */
  sound(
    pid: number,
    ms: number,
    count: number,
    cut = 0,
    parametric = false,
  ): Uint8Array[] {
    const frame = new Uint8Array(100).fill(0x11);
    frame.set([
      0xff,
      0xf1,
      0x4c,
      0x80,
      100 >> 3,
      ((100 & 7) << 5) | 0x1f,
      0xfc,
    ]);
    // HE-AAC v2 : cœur mono à 24 kHz (indice 6).
    if (parametric) frame.set([0x58, 0x40], 2);
    const payload = new Uint8Array(cut + 100 * count).fill(0x22);
    for (let n = 0; n < count; n++) payload.set(frame, cut + n * 100);
    const packets = (cut + 100 * count + 14) / 184;
    const first = this.#next(pid);
    for (let n = 1; n < Math.ceil(packets); n++) this.#next(pid);
    const ts = audioPes(pid, ms * 90, payload, first);
    return Array.from({ length: ts.length / TS_PACKET }, (_, n) =>
      ts.subarray(n * TS_PACKET, (n + 1) * TS_PACKET),
    );
  }
}
