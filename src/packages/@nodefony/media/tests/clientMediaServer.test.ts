/**
 * L'assistant serveur du lecteur (`media/server`, ADR `0035-media-lecteur-generique.md`,
 * § d, étape 5) — sous Node, sur des flux TS synthétiques : manifeste et
 * contrat (`paff`, `entry`, `at`), premier segment court, segment suivant lu
 * d'avance, variante ré-encodée d'une source PAFF, aux normes Fetch.
 */
import { describe, expect, expectTypeOf, it } from "vitest";
import { hasFieldPictures } from "../src/format/h264";
import { planSegments } from "../src/format/hls";
import { createHlsAssistant, openTsVod } from "../src/server";
import type {
  IByteSource,
  ITsVodSource,
  PaffCapability as ServerPaff,
} from "../src/server";
import type { PaffCapability as PlayerPaff } from "../src/web/player";
import {
  HIGH,
  SLICE_I,
  annexB,
  ppsNal,
  sliceNal,
  spsNal,
} from "./fixtures/bitstream";
import type { ISpsSpec } from "./fixtures/bitstream";

const TS = 188;
const VIDEO_PID = 0xdc;

/** Un paquet TS ; `pes` : une charge vidéo qui ouvre un PES (en-tête de 9 octets). */
function packet(
  pid: number,
  payload: readonly number[],
  start = true,
): Uint8Array {
  const p = new Uint8Array(TS).fill(0xff);
  p.set([0x47, (start ? 0x40 : 0) | (pid >> 8), pid & 0xff, 0x10]);
  p.set(payload, 4);
  return p;
}
const PAT = packet(
  0,
  [0, 0x00, 0xb0, 13, 0, 1, 0xc1, 0, 0, 0, 1, 0xe1, 0x00, 0, 0, 0, 0],
);
/** PMT : H.264 (0x1b) sur 0xdc. */
const PMT = packet(
  0x100,
  [
    0, 0x02, 0xb0, 18, 0, 1, 0xc1, 0, 0, 0xe0, 0xdc, 0xf0, 0, 0x1b, 0xe0, 0xdc,
    0xf0, 0, 0, 0, 0, 0,
  ],
);
const videoPacket = (es: Uint8Array): Uint8Array =>
  packet(VIDEO_PID, [0, 0, 1, 0xe0, 0, 0, 0x80, 0, 0, ...es]);

/** Une image clé : SPS, PPS, tranche IDR — en trames séparées, ou non. */
function keyframe(field: boolean): Uint8Array {
  const sps: ISpsSpec = { profile: HIGH, frameMbsOnly: !field };
  return videoPacket(
    annexB([
      spsNal(sps),
      ppsNal(),
      sliceNal(
        sps,
        {},
        {
          type: SLICE_I,
          frameNum: 0,
          idr: true,
          ...(field ? { field: "top" as const } : {}),
        },
      ),
    ]),
  );
}

/** Un fichier de `count` paquets : PAT, PMT, une image clé tous les 4 paquets. */
function tsFile(count: number, field: boolean, packetSize = TS): Uint8Array {
  const out = new Uint8Array(count * packetSize);
  for (let i = 0; i < count; i++) {
    const p =
      i === 0
        ? PAT
        : i === 1
          ? PMT
          : i % 4 === 2
            ? keyframe(field)
            : packet(0x1fff, [], false);
    out.set(p, i * packetSize + (packetSize - TS));
  }
  return out;
}

/** Une image clé par seconde, tous les 4 paquets (à partir du 3e). */
const keyframes = (count: number, packetSize = TS) =>
  Array.from({ length: Math.floor((count - 2) / 4) }, (_, i) => ({
    ms: i * 1000,
    offset: (2 + i * 4) * packetSize,
  })).filter((k) => k.ms > 0);

interface IMemory extends IByteSource {
  reads: [number, number][];
}
const memory = (bytes: Uint8Array): IMemory => {
  const reads: [number, number][] = [];
  return {
    size: bytes.length,
    reads,
    read(from, to) {
      reads.push([from, to]);
      return Promise.resolve(bytes.slice(from, to));
    },
  };
};

const source = (
  field = false,
  count = 40,
): ITsVodSource & { bytes: IMemory } => ({
  bytes: memory(tsFile(count, field)),
  keyframes: keyframes(count),
  packet: TS,
});

const text = (body: Uint8Array | string): string =>
  typeof body === "string" ? body : new TextDecoder().decode(body);
const flush = () => new Promise<void>((resolve) => setImmediate(resolve));

describe("format — démarrage rapide et trames séparées", () => {
  it("planSegments : un premier segment plus court, les suivants à la durée visée", () => {
    const idx = Array.from({ length: 20 }, (_, i) => ({
      ms: 500 + i * 1000,
      offset: 192 * 1000 * (i + 1),
    }));
    const segs = planSegments(idx, 192 * 1000 * 22, 6000, 2000);
    expect(segs.at(0)?.ms).toBe(2500);
    expect(segs.at(1)?.ms).toBe(6000);
  });

  it("hasFieldPictures : tranche de trame vue, images entières, flux progressif, rien de lisible", () => {
    const sps: ISpsSpec = { profile: HIGH, frameMbsOnly: false };
    const slice = (field: boolean) =>
      sliceNal(
        sps,
        {},
        {
          type: SLICE_I,
          frameNum: 0,
          idr: true,
          ...(field ? { field: "bottom" as const } : {}),
        },
      );
    expect(hasFieldPictures(annexB([spsNal(sps), ppsNal(), slice(true)]))).toBe(
      true,
    );
    expect(
      hasFieldPictures(annexB([spsNal(sps), ppsNal(), slice(false)])),
    ).toBe(false);
    expect(
      hasFieldPictures(annexB([spsNal({ profile: HIGH }), ppsNal()])),
    ).toBe(false);
    expect(hasFieldPictures(annexB([ppsNal()]))).toBeNull();
  });
});

describe("media/server — VOD tirée d'un fichier TS", () => {
  it("openTsVod : PAT/PMT, PID vidéo, PAFF, premier segment court", async () => {
    const vod = await openTsVod(source(true), {
      segmentMs: 3000,
      firstSegmentMs: 1000,
    });
    expect(vod.psi.length).toBe(2 * TS);
    expect(vod.videoPid).toBe(VIDEO_PID);
    expect(vod.fieldCoded).toBe(true);
    expect(vod.segments.map((s) => s.start / TS)).toEqual([0, 6, 18, 30]);
    expect((await openTsVod(source(false))).fieldCoded).toBe(false);
  });

  it("M2TS : paquets de 192 rendus en 188", async () => {
    const count = 40;
    const assistant = createHlsAssistant({
      open: () =>
        Promise.resolve({
          bytes: memory(tsFile(count, false, 192)),
          keyframes: keyframes(count, 192),
          packet: 192,
        }),
      segmentMs: 3000,
      firstSegmentMs: 1000,
    });
    const r = await assistant.respond("1", "0.ts");
    expect(r.status).toBe(200);
    // PAT/PMT, puis les 6 paquets du premier segment, ramenés à 188 octets.
    expect(typeof r.body === "string" ? -1 : r.body.length).toBe((2 + 6) * TS);
  });
});

describe("media/server — l'assistant HLS", () => {
  const OPTIONS = { segmentMs: 3000, firstSegmentMs: 1000 };

  it("manifeste VOD : segments, capacité PAFF recopiée sur chaque segment", async () => {
    const assistant = createHlsAssistant({
      open: () => Promise.resolve(source()),
      ...OPTIONS,
    });
    const plain = await assistant.respond("7", "index.m3u8");
    expect(plain.status).toBe(200);
    expect(plain.headers["content-type"]).toBe("application/vnd.apple.mpegurl");
    expect(text(plain.body)).toContain("#EXTINF:1.000,\n0.ts\n");
    expect(text(plain.body)).toContain("#EXT-X-ENDLIST");
    const declared = await assistant.respond("7", "index.m3u8", {
      paff: "native",
    });
    expect(text(declared.body)).toContain("0.ts?paff=native\n");
    // Une capacité inconnue est ignorée.
    const odd = await assistant.respond("7", "index.m3u8", { paff: "x" });
    expect(text(odd.body)).toContain("0.ts\n");
  });

  it("segment : PAT/PMT en tête, gardé en cache ; arrivée (`entry`) jamais gardée", async () => {
    const assistant = createHlsAssistant({
      open: () => Promise.resolve(source()),
      ...OPTIONS,
    });
    const r = await assistant.respond("7", "1.ts");
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toBe("video/mp2t");
    expect(r.headers["cache-control"]).toBe("private, max-age=3600");
    const body = typeof r.body === "string" ? new Uint8Array() : r.body;
    expect([...body.subarray(0, TS)]).toEqual([...PAT]);
    expect([...body.subarray(TS, 2 * TS)]).toEqual([...PMT]);
    expect(body.length).toBe((2 + 12) * TS);
    const entry = await assistant.respond("7", "2.ts", {
      entry: "1",
      at: "500",
    });
    expect(entry.status).toBe(200);
    expect(entry.headers["cache-control"]).toBe("no-store");
  });

  it("le segment suivant est lu d'avance, puis servi sans relecture", async () => {
    const s = source();
    const assistant = createHlsAssistant({
      open: () => Promise.resolve(s),
      ...OPTIONS,
    });
    await assistant.respond("7", "0.ts");
    await flush();
    const before = s.bytes.reads.length;
    // Lu d'avance : le segment 1 (paquets 6 à 18).
    expect(s.bytes.reads.at(-1)).toEqual([6 * TS, 18 * TS]);
    await assistant.respond("7", "1.ts");
    // Servi sans relire le 1, et le 2 lu d'avance à son tour.
    expect(s.bytes.reads.slice(before)).toEqual([[18 * TS, 30 * TS]]);
  });

  it("sans lecture d'avance (`prefetch: false`), chaque segment est lu à la demande", async () => {
    const s = source();
    const assistant = createHlsAssistant({
      open: () => Promise.resolve(s),
      prefetch: false,
      ...OPTIONS,
    });
    await assistant.respond("7", "0.ts");
    await flush();
    expect(s.bytes.reads.at(-1)).toEqual([0, 6 * TS]);
  });

  it("inconnus : fichier, segment, source (non gardée) ; source illisible : 502", async () => {
    let opens = 0;
    const assistant = createHlsAssistant({
      open: (id) => {
        opens++;
        return Promise.resolve(id === "7" ? source() : null);
      },
      ...OPTIONS,
    });
    expect((await assistant.respond("7", "x.mp4")).status).toBe(404);
    expect((await assistant.respond("7", "99.ts")).status).toBe(404);
    expect((await assistant.respond("8", "index.m3u8")).status).toBe(404);
    await flush();
    expect((await assistant.respond("8", "index.m3u8")).status).toBe(404);
    expect(opens).toBe(3);
    const broken = createHlsAssistant({
      open: () => Promise.reject(new Error("disque injoignable")),
    });
    const r = await broken.respond("1", "index.m3u8");
    expect(r.status).toBe(502);
    expect(text(r.body)).toContain("disque injoignable");
  });

  it("relectures gardées : les `keep` dernières ; `forget` oublie", async () => {
    const opened: string[] = [];
    const assistant = createHlsAssistant({
      open: (id) => {
        opened.push(id);
        return Promise.resolve(source());
      },
      keep: 1,
      ...OPTIONS,
    });
    await assistant.respond("a", "index.m3u8");
    await assistant.respond("a", "index.m3u8");
    await assistant.respond("b", "index.m3u8");
    await assistant.respond("a", "index.m3u8");
    assistant.forget("a");
    await assistant.respond("a", "index.m3u8");
    expect(opened).toEqual(["a", "b", "a", "a"]);
  });

  describe("variante PAFF", () => {
    const reencoded = (): ITsVodSource => source(false, 20);
    const segments = (body: Uint8Array | string) =>
      text(body)
        .split("\n")
        .filter((l) => l.endsWith(".ts") || l.includes(".ts?")).length;

    it("source PAFF : `none` ou rien déclaré → la variante ré-encodée ; une capacité qui lit les trames → la copie", async () => {
      const asked: string[] = [];
      const assistant = createHlsAssistant({
        open: () => Promise.resolve(source(true)),
        reencode: (id, original) => {
          asked.push(id);
          expect(original.fieldCoded).toBe(true);
          return Promise.resolve(reencoded());
        },
        ...OPTIONS,
      });
      // Original : 40 paquets → 4 segments ; ré-encodé : 20 → 2.
      expect(
        segments(
          (await assistant.respond("7", "index.m3u8", { paff: "none" })).body,
        ),
      ).toBe(2);
      expect(segments((await assistant.respond("7", "index.m3u8")).body)).toBe(
        2,
      );
      for (const paff of ["native", "merged", "software"])
        expect(
          segments((await assistant.respond("7", "index.m3u8", { paff })).body),
        ).toBe(4);
      // Ré-encodage demandé une fois, puis gardé.
      expect(asked).toEqual(["7"]);
    });

    it("variante pas prête (`null`) → la copie, redemandée la fois suivante", async () => {
      let ready = false;
      const assistant = createHlsAssistant({
        open: () => Promise.resolve(source(true)),
        reencode: () => Promise.resolve(ready ? reencoded() : null),
        ...OPTIONS,
      });
      expect(
        segments(
          (await assistant.respond("7", "index.m3u8", { paff: "none" })).body,
        ),
      ).toBe(4);
      await flush();
      ready = true;
      expect(
        segments(
          (await assistant.respond("7", "index.m3u8", { paff: "none" })).body,
        ),
      ).toBe(2);
    });

    it("source sans trames séparées : jamais de ré-encodage", async () => {
      let asked = 0;
      const assistant = createHlsAssistant({
        open: () => Promise.resolve(source(false)),
        reencode: () => {
          asked++;
          return Promise.resolve(reencoded());
        },
        ...OPTIONS,
      });
      await assistant.respond("7", "index.m3u8", { paff: "none" });
      expect(asked).toBe(0);
    });

    it("la capacité de l'assistant est celle du lecteur", () => {
      expectTypeOf<ServerPaff>().toEqualTypeOf<PlayerPaff>();
    });
  });

  it("aux normes Fetch : `Request` → `Response` ; une autre URL → `null`", async () => {
    const assistant = createHlsAssistant({
      open: () => Promise.resolve(source()),
      ...OPTIONS,
    });
    const r = await assistant.handle(
      new Request("http://pi.local/api/hls/7/index.m3u8?paff=software"),
    );
    expect(r?.status).toBe(200);
    expect(r?.headers.get("content-type")).toBe(
      "application/vnd.apple.mpegurl",
    );
    expect(await r?.text()).toContain("0.ts?paff=software");
    const seg = await assistant.handle(
      new Request("http://pi.local/api/hls/7/0.ts"),
    );
    expect((await seg?.arrayBuffer())?.byteLength).toBe((2 + 6) * TS);
    expect(
      await assistant.handle(new Request("http://pi.local/api/other")),
    ).toBeNull();
    // Identifiant mal codé : refusé, sans exception.
    const bad = await assistant.handle(
      new Request("http://pi.local/api/hls/%E0/index.m3u8"),
    );
    expect(bad?.status).toBe(400);
  });
});
