import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  alignAdts,
  elementaryStream,
  entrySegment,
  psiOf,
  stripM2ts,
  videoPidOf,
  mapElementaryStream,
} from "../src/format/mpegts";
import {
  DESCRIBES_VIDEO,
  countSegments,
  entryKeys,
  masterPlaylist,
  nextSequence,
  planSegments,
  vodPlaylist,
} from "../src/format/hls";
import {
  isCleanEntry,
  patchedBytes,
  planEntry,
  readSps,
  splitNals,
  ueBits,
} from "../src/format/h264";
import type { INal } from "../src/format/h264";
import { rewritten } from "./fixtures/bitstream";

const concat = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((a, p) => a + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

/** Un paquet TS de 188 octets, charge utile complétée par des 0xFF. */
function tsPacket(pid: number, payload: number[], start = true): Uint8Array {
  const p = new Uint8Array(188).fill(0xff);
  p.set([0x47, (start ? 0x40 : 0) | (pid >> 8), pid & 0xff, 0x10]);
  p.set(payload, 4);
  return p;
}
/** PAT : programme 1 → PMT sur le PID 0x100. */
const PAT = tsPacket(
  0,
  [0, 0x00, 0xb0, 13, 0, 1, 0xc1, 0, 0, 0, 1, 0xe1, 0x00, 0, 0, 0, 0],
);
/** PMT : AAC (0x0f) sur 0xe6, H.264 (0x1b) sur 0xdc. */
const PMT = tsPacket(
  0x100,
  [
    0, 0x02, 0xb0, 23, 0, 1, 0xc1, 0, 0, 0xe0, 0xdc, 0xf0, 0, 0x0f, 0xe0, 0xe6,
    0xf0, 0, 0x1b, 0xe0, 0xdc, 0xf0, 0, 0, 0, 0, 0,
  ],
);

describe("HLS — segments et manifestes", () => {
  it("segments sur les images clés, ~6 s, le premier au début du fichier", () => {
    const idx = Array.from({ length: 20 }, (_, i) => ({
      ms: 500 + i * 1000,
      offsetBytes: 192 * 1000 * (i + 1),
    }));
    const size = 192 * 1000 * 22;
    const segs = planSegments(idx, size, 6000);
    expect(segs.map((s) => s.startByte)).toEqual([
      0,
      192 * 7000,
      192 * 13000,
      192 * 19000,
    ]);
    expect(segs.at(0)?.ms).toBe(6500);
    expect(segs.at(-1)?.endByte).toBe(size);
    // Le dernier : 1 s jusqu'à la dernière image clé, puis le reste du fichier
    // (2 × 192 000 octets) au débit moyen (3 840 000 octets en 19,5 s).
    expect(segs.at(-1)?.ms).toBeCloseTo(
      1000 + 384_000 / (3_840_000 / 19_500),
      6,
    );
  });

  it("manifeste VOD : durée cible arrondie au-dessus, fin de liste", () => {
    const m3u8 = vodPlaylist(
      [
        { startByte: 0, endByte: 10, ms: 6063 },
        { startByte: 10, endByte: 20, ms: 6958 },
      ],
      (n) => `${n}.ts`,
    );
    expect(m3u8).toContain("#EXT-X-PLAYLIST-TYPE:VOD");
    expect(m3u8).toContain("#EXT-X-TARGETDURATION:7");
    expect(m3u8).toContain("#EXTINF:6.063,\n0.ts");
    expect(m3u8.trimEnd().endsWith("#EXT-X-ENDLIST")).toBe(true);
  });

  it("manifeste principal : un DEFAULT par groupe, audiodescription déclarée, attributs d'application", () => {
    const m3u8 = masterPlaylist(
      [
        {
          group: "aud",
          name: "Français",
          language: "fr",
          isDefault: true,
          autoselect: true,
          uri: "fra.m3u8",
        },
        {
          group: "aud",
          name: "Audiodescription",
          language: "fr",
          isDefault: false,
          autoselect: false,
          characteristics: DESCRIBES_VIDEO,
          extra: { "X-DEGRADED": "YES" },
          uri: "qad.m3u8",
        },
      ],
      [
        {
          bandwidth: 4_000_000,
          codecs: "avc1.640028,mp4a.40.2",
          audio: "aud",
          uri: "video.m3u8",
        },
      ],
    );
    expect(m3u8).toBe(
      [
        "#EXTM3U",
        "#EXT-X-VERSION:3",
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Français",LANGUAGE="fr",DEFAULT=YES,AUTOSELECT=YES,URI="fra.m3u8"',
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="Audiodescription",LANGUAGE="fr",DEFAULT=NO,AUTOSELECT=NO,CHARACTERISTICS="public.accessibility.describes-video",X-DEGRADED=YES,URI="qad.m3u8"',
        '#EXT-X-STREAM-INF:BANDWIDTH=4000000,CODECS="avc1.640028,mp4a.40.2",AUDIO="aud"',
        "video.m3u8",
        "",
      ].join("\n"),
    );
  });

  it("manifeste principal : le rendu par défaut est AUTOSELECT=YES (RFC 8216 §4.3.4.1)", () => {
    const m3u8 = masterPlaylist(
      [
        {
          group: "aud",
          name: "Français",
          isDefault: true,
          autoselect: false,
          uri: "fra.m3u8",
        },
      ],
      [],
    );
    expect(m3u8).toContain("DEFAULT=YES,AUTOSELECT=YES");
  });

  it("numéro du prochain segment d'un manifeste de direct (RFC 8216 §6.2.2)", () => {
    const live = (sequence: string, n: number, eol = "\n") =>
      [
        "#EXTM3U",
        "#EXT-X-VERSION:3",
        "#EXT-X-TARGETDURATION:4",
        ...(sequence === "" ? [] : [`#EXT-X-MEDIA-SEQUENCE:${sequence}`]),
        ...Array.from({ length: n }, (_, i) => [
          "#EXTINF:4.000,",
          `seg${i}.ts`,
        ]).flat(),
        "",
      ].join(eol);
    expect(countSegments(live("7", 3))).toBe(3);
    expect(nextSequence(live("7", 3))).toBe(10);
    // Fins de ligne CRLF (§4.1) : même lecture.
    expect(nextSequence(live("7", 3, "\r\n"))).toBe(10);
    // Sans EXT-X-MEDIA-SEQUENCE, le premier segment porte le numéro 0 (§4.3.3.2).
    expect(nextSequence(live("", 2))).toBe(2);
    // Aucun segment : rien à continuer.
    expect(nextSequence(live("7", 0))).toBeNull();
    expect(nextSequence("")).toBeNull();
  });
});

describe("MPEG-TS — paquets", () => {
  it("192 → 188 : retire l'horodatage de chaque paquet, ignore la fin incomplète", () => {
    const m2ts = new Uint8Array(192 * 2 + 50);
    m2ts.set([1, 2, 3, 4, 0x47, 9], 0);
    m2ts.set([5, 6, 7, 8, 0x47, 8], 192);
    const ts = stripM2ts(m2ts);
    expect(ts.length).toBe(376);
    expect([ts[0], ts[1], ts[188], ts[189]]).toEqual([0x47, 9, 0x47, 8]);
  });

  it("PAT/PMT retrouvées, PID de la vidéo lu dans la PMT", () => {
    const stream = concat([
      tsPacket(0xe6, [0, 0, 1]),
      PAT,
      PMT,
      tsPacket(0xdc, [0, 0, 1]),
    ]);
    const psi = psiOf(stream);
    expect(psi?.length).toBe(376);
    expect(psi === null ? null : videoPidOf(psi)).toBe(0xdc);
  });

  it("flux élémentaire : charges des PES recollées, en-têtes retirés", () => {
    // PES : 00 00 01 E0, longueur 0, drapeaux, en-tête de 0 octet, puis les données.
    const pes = [0, 0, 1, 0xe0, 0, 0, 0x80, 0, 0];
    const a = tsPacket(0xdc, [...pes, 0, 0, 1, 9, 0xf0]);
    const b = tsPacket(0xdc, [0, 0, 1, 0x67], false);
    const es = elementaryStream(concat([a, tsPacket(0xe6, [1]), b]), 0xdc, 1e6);
    expect([...es.subarray(0, 5)]).toEqual([0, 0, 1, 9, 0xf0]);
    expect(splitNals(es).map((n) => n.type)).toContain(9);
  });

  it("flux élémentaire : chaque octet retrouve sa place dans le TS", () => {
    const pes = [0, 0, 1, 0xe0, 0, 0, 0x80, 0, 0];
    const a = tsPacket(0xdc, [...pes, 0xaa]);
    const b = tsPacket(0xdc, [0xbb], false);
    const ts = concat([a, tsPacket(0xe6, [1]), b]);
    const v = mapElementaryStream(ts, 0xdc, 1e6);
    expect(ts[v.tsOffset(0)]).toBe(0xaa);
    const second = v.es.indexOf(0xbb);
    expect(v.tsOffset(second)).toBe(376 + 4);
  });
});

describe("MPEG-TS — segment d'arrivée", () => {
  const pidAt = (ts: Uint8Array, i: number) =>
    (((ts[i + 1] ?? 0) & 0x1f) << 8) | (ts[i + 2] ?? 0);
  it("vidéo avant l'entrée et PES commencés avant le segment : en bourrage, sans bouger un octet", () => {
    const ts = concat([
      tsPacket(0xe6, [1, 2, 3], false), // fin d'un PES audio d'avant
      tsPacket(0xdc, [0, 0, 1, 0xe0], true), // vidéo avant l'entrée
      tsPacket(0xdc, [0, 0, 1, 0xe0], true), // l'entrée
      tsPacket(0xe6, [0, 0, 1, 0xc0, 0, 0, 0x80, 0, 0, 0xff, 0xf1], true),
      tsPacket(0xe6, [9], false),
    ]);
    const size = ts.length;
    entrySegment(ts, 0xdc, 376);
    expect(ts.length).toBe(size);
    expect([0, 188, 376, 564, 752].map((i) => pidAt(ts, i))).toEqual([
      0x1fff, 0x1fff, 0xdc, 0xe6, 0xe6,
    ]);
  });

  it("1er PES audio aligné sur la trame ADTS : les octets orphelins passent en bourrage", () => {
    // PES audio (longueur 100) : 3 octets de la trame précédente, puis FFF1.
    const pkt = tsPacket(
      0xe6,
      [
        0, 0, 1, 0xc0, 0, 100, 0x80, 0x80, 5, 0x21, 0, 1, 0, 1, 7, 7, 7, 0xff,
        0xf1, 0x50,
      ],
    );
    alignAdts(pkt, 0);
    expect(pkt.length).toBe(188);
    expect(((pkt[3] ?? 0) >> 4) & 3).toBe(3); // champ d'adaptation + charge
    expect(pkt[4]).toBe(2); // 3 octets de champ d'adaptation
    const pes = 4 + 3;
    expect([...pkt.subarray(pes, pes + 4)]).toEqual([0, 0, 1, 0xc0]);
    expect(((pkt[pes + 4] ?? 0) << 8) | (pkt[pes + 5] ?? 0)).toBe(97);
    expect([...pkt.subarray(pes + 14, pes + 17)]).toEqual([0xff, 0xf1, 0x50]);
  });
});

describe("HLS — où entrer dans un segment", () => {
  const idx = [500, 1500, 2500, 3500, 4500, 5500, 6500, 7500].map((ms, i) => ({
    ms,
    offsetBytes: 192 * 1000 * (i + 1),
  }));
  it("la dernière image clé avant l'instant visé, puis les suivantes, puis les précédentes", () => {
    // Segment des images clés 2 à 5 : son début (ms 2500) est l'origine.
    const seg = { startByte: 192 * 3000, endByte: 192 * 7000, ms: 4000 };
    const at = (ms: number) => idx.find((e) => e.ms === ms)?.offsetBytes;
    expect(entryKeys(idx, seg, 1200)).toEqual([3500, 4500, 5500, 2500].map(at));
    expect(entryKeys(idx, seg, 0)).toEqual([2500, 3500, 4500, 5500].map(at));
  });
  it("segment 0 : l'origine est le début du fichier", () => {
    const seg = { startByte: 0, endByte: 192 * 3000, ms: 2500 };
    expect(entryKeys(idx, seg, 1600).at(0)).toBe(192 * 2000);
  });
});

describe("H.264 — point d'entrée d'un enregistrement HD réel", () => {
  const fixtures: unknown = JSON.parse(
    readFileSync(
      new URL("fixtures/h264-entries.json", import.meta.url),
      "utf8",
    ),
  );
  const nalsOf = (label: string): INal[] => {
    const list =
      typeof fixtures === "object" && fixtures !== null
        ? Reflect.get(fixtures, label)
        : null;
    return (Array.isArray(list) ? list : []).map((hex: unknown) => {
      const data = Uint8Array.from(Buffer.from(String(hex), "hex"));
      return { type: (data.at(0) ?? 0) & 0x1f, data };
    });
  };

  it("SPS lu : MBAFF, 4 images de référence, frame_num sur 4 bits", () => {
    const sps = nalsOf("clean").find((n) => n.type === 7);
    expect(sps === undefined ? null : readSps(sps.data)).toMatchObject({
      frameMbsOnly: false,
      maxRefFrames: 4,
      frameNumBits: 4,
      pocType: 0,
    });
  });

  it("MMCO qui visent les images comblées par le décodeur : entrée propre", () => {
    expect(isCleanEntry(nalsOf("clean"))).toBe(true);
  });

  it("MMCO qui visent une image d'avant l'entrée : refusée (Chrome ne décoderait pas)", () => {
    expect(isCleanEntry(nalsOf("mmco"))).toBe(false);
  });

  // Les deux refus de Chrome captés le 2026-12-23 sur un direct diffusé
  // (1080i, MBAFF, GOP ouvert), à partir de la 2e image clé du segment
  // d'arrivée : celle d'où Chrome est reparti, que rien n'avait réparée.
  it.each(["direct-1", "direct-2"])(
    "%s : une image clé en cours de segment se répare, comme une première",
    (label) => {
      const nals = nalsOf(label);
      expect(isCleanEntry(nals)).toBe(false);
      const plan = planEntry(nals);
      expect(plan.verdict).toBe(true);
      expect(plan.patches.length).toBeGreaterThan(0);
      const fixed = nals.map((n) => ({ ...n, data: Uint8Array.from(n.data) }));
      for (const patch of plan.patches) {
        const target = fixed.at(nals.findIndex((n) => n.data === patch.nal));
        if (target)
          target.data = Uint8Array.from(
            rewritten(patch.nal, patchedBytes(patch) ?? []),
          );
      }
      for (const drop of plan.drops) {
        const target = fixed.at(nals.findIndex((n) => n.data === drop));
        if (target) target.type = 30;
      }
      expect(isCleanEntry(fixed)).toBe(true);
    },
  );

  it("groupe coupé avant l'image clé suivante : indécis tant qu'une image d'avant peut être visée", () => {
    expect(isCleanEntry(nalsOf("clean").slice(0, 3))).toBeNull();
    // SPS, PPS, I, P, B, P : l'encodeur n'a plus rien d'avant l'entrée.
    expect(isCleanEntry(nalsOf("clean").slice(0, 6))).toBe(true);
  });

  it("ue(v) : codes de Golomb exponentiels", () => {
    expect(ueBits(0)).toEqual([1]);
    expect(ueBits(1)).toEqual([0, 1, 0]);
    expect(ueBits(4)).toEqual([0, 0, 1, 0, 1]);
  });

  it("entrée réparée : les MMCO vers des images absentes réécrites, les données à leur place", () => {
    const nals = nalsOf("mmco");
    const plan = planEntry(nals);
    expect(plan.verdict).toBe(true);
    expect(plan.patches.length).toBeGreaterThan(0);
    const fixed = nals.map((n) => ({ ...n, data: Uint8Array.from(n.data) }));
    for (const patch of plan.patches) {
      const k = nals.findIndex((n) => n.data === patch.nal);
      const target = fixed.at(k);
      const bytes = patchedBytes(patch);
      expect(bytes).not.toBeNull();
      if (target)
        target.data = Uint8Array.from(rewritten(patch.nal, bytes ?? []));
    }
    // Les données gardent leur place : seul l'en-tête avance dans le NAL.
    for (const [k, n] of fixed.entries())
      expect(n.data.slice(-20)).toEqual(nals.at(k)?.data.slice(-20));
    expect(isCleanEntry(fixed)).toBe(true);
  });

  it("entrée déjà propre : rien à réécrire", () => {
    expect(planEntry(nalsOf("clean"))).toMatchObject({
      verdict: true,
      patches: [],
      drops: [],
    });
  });
});
