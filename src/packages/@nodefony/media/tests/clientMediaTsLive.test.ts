import { describe, expect, it } from "vitest";
import { createRtpOrder, createTsLive } from "../src/server/index";
import type { ITsLiveOptions, ITsStream } from "../src/server/index";
import { singleStreamPsi } from "../src/format/tsWrite";
import {
  FRENCH,
  GERMAN,
  PROGRAM,
  TsSource,
  VIDEO,
  pat,
  pmt,
} from "./fixtures/tsSource";
import {
  TS_PACKET,
  payloadAt,
  pesTimes,
  pidOf,
  psiOf,
  streamsOf,
} from "../src/format/mpegts";

const names = (track: string, list: string) => ({
  list,
  segment: (n: number) => `${track}_${n}.ts`,
});
const LANGS: Record<string, string> = { fra: "f", deu: "d" };

function open(options: Partial<ITsLiveOptions> = {}) {
  const files = new Map<string, Uint8Array | string>();
  const order: string[] = [];
  const expired: string[] = [];
  const ends: string[] = [];
  let damaged = 0;
  let seen: readonly ITsStream[] = [];
  const live = createTsLive({
    video: names("v", "v.m3u8"),
    sounds: (streams) => {
      seen = streams;
      return streams.map((s) => {
        const track = LANGS[s.lang ?? ""] ?? "u";
        return { pid: s.pid, names: names(track, `${track}.m3u8`) };
      });
    },
    onFile: (name, content) => {
      files.set(name, content);
      order.push(name);
    },
    onExpired: (name) => expired.push(name),
    onEnd: (reason) => ends.push(reason),
    onDamage: () => damaged++,
    now: () => 1_000_000,
    ...options,
  });
  const push = (packets: readonly Uint8Array[]) => {
    for (const p of packets) live.push(p);
  };
  push([pat, PROGRAM]);
  return {
    push,
    files,
    order,
    expired,
    ends,
    damaged: () => damaged,
    streams: () => seen,
    text: (name: string) => String(files.get(name) ?? ""),
    bytes: (name: string) => {
      const b = files.get(name);
      if (b === undefined || typeof b === "string") throw new Error(name);
      return b;
    },
  };
}

/** Les dates (DTS, ms) des images d'un segment. */
const pictures = (ts: Uint8Array): number[] => {
  const out: number[] = [];
  for (let i = 0; i < ts.length; i += TS_PACKET) {
    if (pidOf(ts, i) !== VIDEO || ((ts[i + 1] ?? 0) & 0x40) === 0) continue;
    out.push((pesTimes(ts, i)?.dts ?? Number.NaN) / 90);
  }
  return out;
};
const durations = (list: string): number[] =>
  [...list.matchAll(/#EXTINF:([\d.]+)/g)].map((m) => Number(m[1]));

/** De `from` à `to` ms, une image toutes les 40 ms, une clé toutes les 1000. */
const film = (s: TsSource, from: number, to: number): Uint8Array[] => {
  const out: Uint8Array[] = [];
  for (let ms = from; ms < to; ms += 40)
    out.push(...s.picture(ms, ms % 1000 === 0));
  return out;
};

describe("direct HLS découpé dans un flux TS (createTsLive)", () => {
  it("part de la première image clé, par un segment minuscule, puis de courts, puis d'un groupe d'images", () => {
    const s = new TsSource();
    const o = open();
    // Pris au milieu d'un groupe : ses images ne se décodent pas seules.
    o.push(film(s, 600, 6_000));
    expect(pictures(o.bytes("v_0.ts"))).toEqual([1000, 1040, 1080, 1120]);
    expect(durations(o.text("v.m3u8")).slice(0, 5)).toEqual([
      // Toujours un nombre pair d'images : deux PES peuvent n'en faire qu'une.
      0.16, 0.4, 0.4, 0.44, 0.6,
    ]);
    expect(pictures(o.bytes("v_5.ts"))[0]).toBe(3000);
    expect(o.text("v.m3u8")).toContain("#EXT-X-TARGETDURATION:1\n");
  });

  it("chaque segment se lit seul : sa PAT et une PMT qui ne déclare que sa piste", () => {
    const s = new TsSource();
    const o = open();
    o.push(s.sound(GERMAN, 900, 10));
    o.push(film(s, 1000, 2_000));
    o.push(s.sound(GERMAN, 1113, 10));
    const video = psiOf(o.bytes("v_0.ts"));
    const sound = psiOf(o.bytes("d_0.ts"));
    if (video === null || sound === null) throw new Error("PSI");
    expect(streamsOf(video).map((x) => [x.type, x.pid])).toEqual([
      [0x1b, VIDEO],
    ]);
    expect(streamsOf(sound).map((x) => [x.type, x.pid])).toEqual([
      [0x0f, GERMAN],
    ]);
  });

  it("annonce les pistes de son et leur langue", () => {
    expect(open().streams()).toEqual([
      { type: 0x0f, pid: FRENCH, lang: "fra" },
      { type: 0x0f, pid: GERMAN, lang: "deu" },
    ]);
  });

  it("le son reçu juste avant l'image part avec elle, à sa vraie heure ; le plus ancien est jeté", () => {
    const s = new TsSource();
    const o = open();
    o.push(s.sound(FRENCH, 200, 10)); // trop ancien
    o.push(s.sound(FRENCH, 700, 10));
    o.push(film(s, 1000, 1_200));
    o.push(s.sound(FRENCH, 913, 10));
    const list = o.text("f.m3u8");
    // L'image commence à PTS 1080 ms, l'heure 1 000 000 : le son, 380 ms avant.
    expect(list).toContain(`TIME:${new Date(1_000_000 - 380).toISOString()}`);
    expect(o.order.indexOf("f_0.ts")).toBeGreaterThan(-1);
  });

  it("des trames de son à cheval sur deux PES ne perdent pas un octet", () => {
    const s = new TsSource();
    const o = open({ startSegmentMs: 200, firstSegmentMs: 200 });
    o.push(film(s, 1000, 1_400));
    // 40 octets orphelins (la fin d'une trame d'avant la prise), puis 10 trames.
    o.push(s.sound(FRENCH, 1080, 10, 40));
    const ts = o.bytes("f_0.ts");
    const at = 2 * TS_PACKET;
    // Le PES commence par un mot de synchronisation, et porte 10 trames.
    expect([ts[at + 18], ts[at + 19]]).toEqual([0xff, 0xf1]);
    expect(((ts[at + 8] ?? 0) << 8) | (ts[at + 9] ?? 0)).toBe(1000 + 8);
    expect(pesTimes(ts, at)?.pts).toBe(1080 * 90);
  });

  it("une image dont il manque un paquet est écartée entière, et dite", () => {
    const s = new TsSource();
    const o = open();
    const packets = film(s, 1000, 1_400);
    // La 2e image perd son 2e paquet.
    o.push(packets.filter((_, n) => n !== 3));
    expect(o.damaged()).toBe(1);
    expect(pictures(o.bytes("v_0.ts"))).toEqual([1000, 1080, 1120]);
    expect(durations(o.text("v.m3u8"))[0]).toBe(0.16);
  });

  it("un paquet répété n'est ni une perte ni une copie de plus", () => {
    const s = new TsSource();
    const o = open();
    o.push(film(s, 1000, 1_400).flatMap((p) => [p, p]));
    expect(o.damaged()).toBe(0);
    expect(o.bytes("v_0.ts").length).toBe((2 + 8) * TS_PACKET);
  });

  it("trames séparées (deux PES par image) : jamais coupé entre les deux", () => {
    const s = new TsSource();
    const o = open({ startSegmentMs: 100, firstSegmentMs: 100 });
    for (let ms = 1000; ms < 1_800; ms += 20)
      o.push(s.picture(ms, ms === 1000));
    for (const n of [0, 1, 2]) {
      const first = pictures(o.bytes(`v_${n}.ts`))[0] ?? 0;
      expect((first - 1000) % 40).toBe(0);
    }
  });

  it("l'horloge de la source saute : discontinuité sur chaque piste, reprise à une image clé", () => {
    const s = new TsSource();
    const o = open({ soundLeadMs: 0 });
    o.push(film(s, 1000, 2_000));
    o.push(s.sound(FRENCH, 1080, 30));
    o.push(film(s, 600_600, 602_200));
    o.push(s.sound(FRENCH, 601_080, 30));
    const video = o.text("v.m3u8").split("\n");
    const mark = video.indexOf("#EXT-X-DISCONTINUITY");
    expect(mark).toBeGreaterThan(0);
    const after = video.slice(mark).find((l) => l.endsWith(".ts")) ?? "";
    expect(pictures(o.bytes(after))[0]).toBe(601_000);
    expect(o.text("f.m3u8")).toContain("#EXT-X-DISCONTINUITY\n");
    // Aucune durée ne porte le saut.
    expect(Math.max(...durations(o.text("v.m3u8")))).toBeLessThan(2);
  });

  it("le tour de l'horloge de 33 bits n'est pas un saut", () => {
    const s = new TsSource();
    const o = open();
    const turn = 2 ** 33 / 90;
    const start = Math.floor(turn / 40) * 40 - 200;
    for (let n = 0; n < 12; n++) {
      const ms = start + n * 40;
      o.push(s.picture(ms >= turn - 80 ? ms - turn : ms, n === 0));
    }
    expect(o.text("v.m3u8")).not.toContain("DISCONTINUITY");
    expect(durations(o.text("v.m3u8"))).toHaveLength(1);
  });

  it("une relance continue la numérotation, après une discontinuité", () => {
    const s = new TsSource();
    const o = open({ startNumber: 40 });
    o.push(film(s, 1000, 1_400));
    expect(o.text("v.m3u8")).toMatch(
      /MEDIA-SEQUENCE:40\n#EXT-X-DISCONTINUITY\n[^\n]*\n#EXTINF:0\.160,\nv_40\.ts/,
    );
  });

  it("la liste glisse ; un segment ne s'efface qu'après en être sorti depuis un moment", () => {
    const s = new TsSource();
    const o = open({ listSize: 3, keep: 2 });
    o.push(film(s, 1000, 12_000));
    const list = o.text("v.m3u8");
    expect(durations(list)).toHaveLength(3);
    const first = Number(/MEDIA-SEQUENCE:(\d+)/.exec(list)?.[1]);
    expect(o.expired.at(-1)).toBe(`v_${first - 3}.ts`);
    // Un segment est écrit AVANT la liste qui le nomme.
    expect(o.order.indexOf("v_1.ts")).toBeLessThan(
      o.order.indexOf("v.m3u8", o.order.indexOf("v_1.ts")),
    );
  });

  it("d'autres pistes en cours de route, ou un codec qu'elle ne découpe pas : elle le dit et s'arrête", () => {
    const s = new TsSource();
    const o = open();
    o.push(film(s, 1000, 1_400));
    const count = o.order.length;
    o.push([pmt([[0x1b, VIDEO], [0x0f, FRENCH, "fra"]])]); // prettier-ignore
    o.push(film(s, 1400, 4_000));
    expect(o.ends).toEqual(["changed"]);
    expect(o.order).toHaveLength(count);

    const ends: string[] = [];
    const hevc = createTsLive({
      video: names("v", "v.m3u8"),
      sounds: () => [],
      onFile: () => undefined,
      onExpired: () => undefined,
      onEnd: (r) => ends.push(r),
    });
    hevc.push(pat);
    hevc.push(pmt([[0x24, VIDEO]]));
    expect(ends).toEqual(["unsupported"]);
  });

  it("la PSI écrite a un CRC juste (ISO/IEC 13818-1, annexe A : reste nul)", () => {
    const psi = singleStreamPsi(0x1b, VIDEO);
    for (const at of [0, TS_PACKET]) {
      const length = 3 + (((psi[at + 6] ?? 0) & 15) << 8 | (psi[at + 7] ?? 0)); // prettier-ignore
      let crc = 0xffffffff;
      for (const b of psi.subarray(at + 5, at + 5 + length)) {
        crc ^= b << 24;
        for (let k = 0; k < 8; k++)
          crc = crc < 0 ? (crc << 1) ^ 0x04c11db7 : crc << 1;
      }
      expect(crc).toBe(0);
    }
  });
});

/**
 * Une source qui n'aligne pas ses PES : la fin de chaque image (`tails`, en
 * octets) est rangée au début du PES suivant.
 */
function unaligned(tails: readonly number[], declared = false) {
  const images = tails.map((_, n) => {
    const body = Array.from({ length: 700 + n }, (_x, k) => 2 + ((k * 7 + n) % 200)); // prettier-ignore
    // AUD, puis une tranche : clé à la première.
    return [0, 0, 0, 1, 9, 0x10, 0, 0, 1, n === 0 ? 0x65 : 0x41, ...body];
  });
  let counter = 0;
  const packets = images.map((image, n) => {
    const before = n === 0 ? [] : (images[n - 1] ?? []).slice(-(tails[n - 1] ?? 0) || Infinity); // prettier-ignore
    const own = image.slice(0, image.length - (tails[n] ?? 0));
    const stamps = new TsSource().picture(1000 + n * 40)[0]?.subarray(6, 25);
    if (stamps === undefined) throw new Error("PES");
    const pes = [...stamps, ...before, ...own];
    if (declared) {
      pes[4] = (pes.length - 6) >> 8;
      pes[5] = (pes.length - 6) & 0xff;
    }
    const out: Uint8Array[] = [];
    for (let at = 0; at < pes.length;) {
      const flags = at === 0 ? [n === 0 ? 0x40 : 0] : [];
      const size = Math.min(pes.length - at, 184 - (at === 0 ? 2 : 0));
      const field = 184 - size;
      const p = new Uint8Array(TS_PACKET).fill(0xff);
      p.set([0x47, (at === 0 ? 0x40 : 0) | (VIDEO >> 8), VIDEO & 0xff]);
      p[3] = (field > 0 ? 0x30 : 0x10) | (counter++ & 15);
      if (field > 0) p[4] = field - 1;
      if (field > 1) p[5] = flags[0] ?? 0;
      p.set(pes.slice(at, at + size), 4 + field);
      out.push(p);
      at += size;
    }
    return out;
  });
  return { images, packets };
}

/** Les octets d'image d'un segment, un tableau par PES ; vérifie ses compteurs. */
function elementary(ts: Uint8Array, last: { counter: number }): number[][] {
  const out: number[][] = [];
  for (let i = 2 * TS_PACKET; i < ts.length; i += TS_PACKET) {
    const counter = (ts[i + 3] ?? 0) & 15;
    if (last.counter !== -1) expect(counter).toBe((last.counter + 1) & 15);
    last.counter = counter;
    let at = payloadAt(ts, i);
    if (((ts[i + 1] ?? 0) & 0x40) !== 0) {
      expect([ts[at + 4], ts[at + 5]]).toEqual([0, 0]);
      at += 9 + (ts[at + 8] ?? 0);
      out.push([]);
    }
    out.at(-1)?.push(...ts.subarray(at, i + TS_PACKET));
  }
  return out;
}

describe("PES non alignés sur les images (ISO/IEC 13818-1 §2.4.3.7)", () => {
  const every = { firstSegmentMs: 40, startSegmentMs: 40, startSegments: 99 };
  const segments = (o: ReturnType<typeof open>) =>
    o.order.filter((n) => n.startsWith("v_")).map((n) => o.bytes(n));

  // Une fin d'un octet, d'un paquet, de plusieurs ; un AUD à cheval sur deux
  // paquets (163 à 169 : la charge du premier en fait 163).
  for (const tail of [
    0, 1, 2, 130, 160, 161, 162, 163, 164, 169, 182, 183, 184, 185, 400,
  ])
    // prettier-ignore
    it(`fin de ${tail} octet(s) : chaque segment finit et commence par une image entière`, () => {
      const { images, packets } = unaligned(
        Array.from({ length: 12 }, () => tail),
        tail % 2 === 1,
      );
      const sent = packets.flat();
      const copy = sent.map((p) => p.slice());
      const o = open(every);
      o.push(sent);
      const last = { counter: -1 };
      const got = segments(o).flatMap((ts) => elementary(ts, last));
      expect(got.length).toBeGreaterThanOrEqual(8);
      expect(got).toEqual(images.slice(0, got.length));
      expect(o.damaged()).toBe(0);
      // Les octets reçus appartiennent à l'appelant.
      expect(sent).toEqual(copy);
    });

  it("la fin perdue d'une image l'écarte ; celle d'une image écartée ne colle à aucune autre", () => {
    const { images, packets } = unaligned(Array.from({ length: 12 }, () => 90));
    for (const [gone, missing] of [
      [0, [3, 4]], // le premier paquet du PES 4 : la fin de 3, le début de 4
      [2, [4]], // au milieu de 4 : sa fin, en tête du PES 5, est jetée
    ] as const) {
      const o = open(every);
      o.push(packets.flatMap((p, n) => (n === 4 ? p.filter((_, k) => k !== gone) : p))); // prettier-ignore
      const last = { counter: -1 };
      const got = segments(o).flatMap((ts) => elementary(ts, last));
      const kept = images.filter((_, n) => !missing.some((m) => m === n));
      expect(got).toEqual(kept.slice(0, got.length));
      expect(got.length).toBeGreaterThan(5);
    }
  });
});

describe("paquets RTP remis dans l'ordre (createRtpOrder)", () => {
  const rtp = (seq: number, body: number, first = 0x80, tail: number[] = []) =>
    new Uint8Array([first, 33, (seq >> 8) & 0xff, seq & 0xff, 0, 0, 0, 0, 0, 0, 0, 0, body, ...tail]); // prettier-ignore
  const run = () => {
    const got: number[] = [];
    const lost: number[] = [];
    const push = createRtpOrder({
      onPayload: (p) => got.push(p[0] ?? -1),
      onLoss: (n) => lost.push(n),
    });
    return { got, lost, push };
  };

  it("remet en ordre, ignore les doublons, passe le tour du compteur", () => {
    const { got, lost, push } = run();
    for (const [seq, body] of [[65534, 1], [0, 3], [65535, 2], [65535, 2], [1, 4]] as const) push(rtp(seq, body)); // prettier-ignore
    expect(got).toEqual([1, 2, 3, 4]);
    expect(lost).toEqual([]);
  });

  it("un paquet qui ne vient pas : dit perdu, la suite repart", () => {
    const { got, lost, push } = run();
    push(rtp(10, 0));
    for (let n = 1; n <= 32; n++) push(rtp(12 + n, n));
    expect(lost).toEqual([2]);
    expect(got).toHaveLength(33);
  });

  it("retire sources contributives, extension et bourrage", () => {
    const { got, push } = run();
    push(new Uint8Array([0xb1, 33, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0, 9, 9, 9, 9, 0, 0, 0, 1, 8, 8, 8, 8, 77, 0, 0, 3])); // prettier-ignore
    expect(got).toEqual([77]);
  });
});
