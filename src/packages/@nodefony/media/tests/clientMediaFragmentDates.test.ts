import { describe, expect, it } from "vitest";
import { repairFirstDate } from "../src/format/fragmentDates";
import { createHlsLiveRelay } from "../src/server";

const STEP = 3600; // 40 ms à 90 kHz

const box = (type: string, ...parts: readonly Uint8Array[]): Uint8Array => {
  const size = 8 + parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(size);
  new DataView(out.buffer).setUint32(0, size);
  out.set(new TextEncoder().encode(type), 4);
  let at = 8;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};
const words = (...values: readonly number[]): Uint8Array => {
  const out = new Uint8Array(values.length * 4);
  const dv = new DataView(out.buffer);
  values.forEach((v, i) => {
    dv.setInt32(i * 4, v | 0);
  });
  return out;
};

/** Un segment d'une piste : ses décalages de composition, en images. */
const segment = (
  ctos: readonly number[],
  o: { durations?: boolean; version?: number } = {},
): Uint8Array => {
  const own = o.durations === true;
  const flags = 0x1 | 0x200 | 0x800 | (own ? 0x100 : 0);
  const rows = ctos.flatMap((c) => [
    ...(own ? [STEP] : []),
    1,
    Math.round(c * STEP),
  ]);
  return box(
    "moof",
    box(
      "traf",
      // default-base-is-moof, durée par défaut.
      box("tfhd", words(0x20008, 1, STEP)),
      box(
        "trun",
        words(((o.version ?? 1) << 24) | flags, ctos.length, 0, ...rows),
      ),
    ),
  );
};
/** GOP ouvert, une image I puis des groupes « P B B » : `lead` images B montrées avant l'I. */
const gop = (lead: number, groups = 6): number[] => [
  1 + lead,
  ...Array.from({ length: lead }, () => 0),
  ...Array.from({ length: groups }, () => [3, 0, 0]).flat(),
];
const withFirst = (ctos: readonly number[], first: number): number[] => [
  first,
  ...ctos.slice(1),
];

describe("format — la date de l'image clé en tête d'un segment fMP4", () => {
  for (const durations of [false, true])
    for (const version of [0, 1])
      it(`toute image clé datée du décalage d'une autre revient à sa place (durées ${durations ? "par image" : "par défaut"}, trun v${String(version)})`, () => {
        const o = { durations, version };
        for (const lead of [0, 1, 2, 3])
          for (const wrong of [1, 2, 3, 4]) {
            const good = gop(lead);
            const fixed = repairFirstDate(segment(withFirst(good, wrong), o));
            if (wrong === 1 + lead) expect(fixed).toBeNull();
            else expect(fixed).toEqual(segment(good, o));
          }
      });

  it("le segment d'origine reste intact ; réparé, il n'y a plus rien à réparer", () => {
    const seg = segment(withFirst(gop(2), 2));
    const copy = seg.slice();
    const fixed = repairFirstDate(seg);
    expect(seg).toEqual(copy);
    expect(fixed).not.toBeNull();
    if (fixed !== null) expect(repairFirstDate(fixed)).toBeNull();
  });

  it("trace ambiguë : rien n'est touché", () => {
    // Un trou sans double date : une image perdue à la réception.
    const lost = gop(2).map((c, i) => (i < 6 ? c : c + 1));
    expect(repairFirstDate(segment(lost))).toBeNull();
    // Trop peu d'images pour dire de quel côté l'image clé se montre.
    expect(repairFirstDate(segment([1, 1, 1]))).toBeNull();
    expect(repairFirstDate(segment([2, 1, 1]))).toBeNull();
    // Sans image B, tout est juste.
    expect(repairFirstDate(segment(Array(25).fill(0)))).toBeNull();
  });

  it("un segment coupé n'importe où, ou au nombre d'images mensonger : jamais d'exception", () => {
    const seg = segment(withFirst(gop(2), 2));
    for (let n = 0; n < seg.length; n++)
      expect(repairFirstDate(seg.slice(0, n))).toBeNull();
    const lying = seg.slice();
    const trun = 8 + 8 + 20 + 8;
    new DataView(lying.buffer).setUint32(trun + 4, 0xffffffff);
    expect(repairFirstDate(lying)).toBeNull();
  });

  it("un segment lu au milieu d'un tampon plus grand (Buffer de Node)", () => {
    const seg = segment(withFirst(gop(2), 2));
    const big = new Uint8Array(seg.length + 13);
    big.set(seg, 7);
    expect(repairFirstDate(big.subarray(7, 7 + seg.length))).toEqual(
      segment(gop(2)),
    );
  });

  it("le relais du direct sert le segment réparé, et les autres tels quels", async () => {
    const files: Readonly<Record<string, Uint8Array>> = {
      "live.m3u8": new TextEncoder().encode(
        '#EXTM3U\n#EXT-X-MAP:URI="init.mp4"\n#EXTINF:1,\nseg_0.m4s\n#EXTINF:1,\nseg_1.m4s\n',
      ),
      "init.mp4": box("moov"),
      "seg_0.m4s": segment(gop(1)),
      "seg_1.m4s": segment(withFirst(gop(3), 2)),
    };
    const relay = createHlsLiveRelay({
      open: () =>
        Promise.resolve({
          playlist: "live.m3u8",
          read: (name: string) => Promise.resolve(files[name] ?? null),
        }),
    });
    expect((await relay.respond("a", "seg_0.m4s")).body).toEqual(
      segment(gop(1)),
    );
    expect((await relay.respond("a", "seg_1.m4s")).body).toEqual(
      segment(gop(3)),
    );
  });
});
