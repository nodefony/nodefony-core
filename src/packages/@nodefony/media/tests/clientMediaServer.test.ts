/**
 * L'assistant serveur du lecteur (`media/server`, ADR `0035-media-lecteur-generique.md`,
 * § d, étape 5) — sous Node, sur des flux TS synthétiques : manifeste et
 * contrat (`paff`, `entry`, `at`), premier segment court, segment suivant lu
 * d'avance, variante ré-encodée d'une source PAFF, aux normes Fetch.
 */
import { describe, expect, expectTypeOf, it, vi } from "vitest";
import { hasFieldPictures } from "../src/format/h264";
import { planSegments } from "../src/format/hls";
import { readFileSync } from "node:fs";
import {
  createHlsAssistant,
  createHlsLiveRelay,
  liveEntrySegment,
  liveFieldCoded,
  openTsVod,
  relayPlaylist,
} from "../src/server";
import type {
  IByteSource,
  ILiveSource,
  ITsVodSource,
  PaffCapability as ServerPaff,
} from "../src/server";
import type { PaffCapability as PlayerPaff } from "../src/web/player";
import {
  HIGH,
  SLICE_I,
  SLICE_P,
  annexB,
  concat,
  pesHeader,
  ppsNal,
  sliceNal,
  spsNal,
  tsPacket,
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
    offsetBytes: (2 + i * 4) * packetSize,
  })).filter((k) => k.ms > 0);

interface IMemory extends IByteSource {
  readonly size: number;
  reads: [number, number][];
}
const memory = (bytes: Uint8Array): IMemory => {
  const reads: [number, number][] = [];
  return {
    size: bytes.length,
    reads,
    read(offset, length) {
      reads.push([offset, offset + length]);
      return Promise.resolve(bytes.slice(offset, offset + length));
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
      offsetBytes: 192 * 1000 * (i + 1),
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
    expect(vod.segments.map((s) => s.startByte / TS)).toEqual([0, 6, 18, 30]);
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

  it("manifeste VOD : segments, capacité PAFF et source (`v=`) recopiées sur chaque segment", async () => {
    const assistant = createHlsAssistant({
      open: () => Promise.resolve(source()),
      ...OPTIONS,
    });
    const plain = await assistant.respond("7", "index.m3u8");
    expect(plain.status).toBe(200);
    expect(plain.headers["content-type"]).toBe("application/vnd.apple.mpegurl");
    expect(text(plain.body)).toContain("#EXTINF:1.000,\n0.ts?v=o\n");
    expect(text(plain.body)).toContain("#EXT-X-ENDLIST");
    const declared = await assistant.respond("7", "index.m3u8", {
      paff: "native",
    });
    expect(text(declared.body)).toContain("0.ts?paff=native&v=o\n");
    // Une capacité inconnue est ignorée.
    const odd = await assistant.respond("7", "index.m3u8", { paff: "x" });
    expect(text(odd.body)).toContain("0.ts?v=o\n");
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
    const told: unknown[] = [];
    const broken = createHlsAssistant({
      open: () => Promise.reject(new Error("disque injoignable")),
      onError: (id, error) => {
        told.push(id, error);
        throw new Error("journal en panne");
      },
    });
    const r = await broken.respond("1", "index.m3u8");
    expect(r.status).toBe(502);
    // Un message d'erreur peut nommer un chemin : jamais dans la réponse.
    expect(text(r.body)).toBe('{"error":"source illisible"}');
    // L'application, elle, reçoit l'erreur entière ; son journal en panne n'y change rien.
    expect(told).toEqual(["1", new Error("disque injoignable")]);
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

  describe("`close` d'une source", () => {
    /** Une source dont la lecture attend `gate`, et qui compte ses fermetures. */
    const closing = (id: string, log: string[], gate?: Promise<void>) => {
      const s = source();
      return {
        ...s,
        bytes: {
          size: s.bytes.size,
          read: async (offset: number, length: number) => {
            if (offset > 0) await gate;
            if (log.includes(id)) throw new Error("lue après sa fermeture");
            return s.bytes.read(offset, length);
          },
        },
        close: () => {
          log.push(id);
        },
      };
    };

    it("une fois, quand la relecture n'est plus gardée ; jamais tant qu'elle l'est", async () => {
      const closed: string[] = [];
      const assistant = createHlsAssistant({
        open: (id) => Promise.resolve(closing(id, closed)),
        keep: 1,
        ...OPTIONS,
      });
      await assistant.respond("a", "index.m3u8");
      await assistant.respond("a", "0.ts");
      expect(closed).toEqual([]);
      await assistant.respond("b", "index.m3u8");
      await vi.waitFor(() => expect(closed).toEqual(["a"]));
      assistant.forget();
      assistant.forget();
      expect(closed).toEqual(["a", "b"]);
    });

    it("pas sous une lecture en cours : elle finit, puis la source se ferme", async () => {
      const closed: string[] = [];
      const gate = Promise.withResolvers<void>();
      const assistant = createHlsAssistant({
        open: (id) => Promise.resolve(closing(id, closed, gate.promise)),
        ...OPTIONS,
      });
      await assistant.respond("a", "index.m3u8");
      const reading = assistant.respond("a", "1.ts");
      await new Promise((r) => setTimeout(r, 5));
      assistant.forget("a");
      expect(closed).toEqual([]);
      gate.resolve();
      expect((await reading).status).toBe(200);
      await vi.waitFor(() => expect(closed).toEqual(["a"]));
    });

    it("une source ouverte mais illisible est fermée ; un `close` qui échoue va au journal", async () => {
      const told: unknown[] = [];
      const assistant = createHlsAssistant({
        open: () =>
          Promise.resolve({
            ...source(),
            bytes: {
              size: 1000,
              read: () => Promise.reject(new Error("disque")),
            },
            close: () => Promise.reject(new Error("fermeture")),
          }),
        onError: (id, error) => {
          told.push(`${id} ${String(error)}`);
        },
        ...OPTIONS,
      });
      expect((await assistant.respond("a", "index.m3u8")).status).toBe(502);
      await vi.waitFor(() =>
        expect(told.toSorted()).toEqual([
          "a Error: disque",
          "a Error: fermeture",
        ]),
      );
    });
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

    it("la source nommée tient pour les segments : variante prête en cours de lecture, segments de la copie inchangés ; variante disparue → 404", async () => {
      let ready = false;
      const assistant = createHlsAssistant({
        open: () => Promise.resolve(source(true)),
        reencode: () => Promise.resolve(ready ? reencoded() : null),
        ...OPTIONS,
      });
      const before = text(
        (await assistant.respond("7", "index.m3u8", { paff: "none" })).body,
      );
      expect(before).toContain("0.ts?paff=none&v=o");
      const copy = await assistant.respond("7", "3.ts", {
        paff: "none",
        v: "o",
      });
      await flush();
      ready = true;
      const after = text(
        (await assistant.respond("7", "index.m3u8", { paff: "none" })).body,
      );
      expect(after).toContain("0.ts?paff=none&v=r");
      // Lecture commencée sur la copie : son segment 3 reste celui de la copie
      // (la variante n'a que 2 segments).
      const still = await assistant.respond("7", "3.ts", {
        paff: "none",
        v: "o",
      });
      expect(still.status).toBe(200);
      expect(still.body).toEqual(copy.body);
      expect(
        (await assistant.respond("7", "3.ts", { paff: "none", v: "r" })).status,
      ).toBe(404);
      // Variante nommée mais absente (autre assistant, pas prête) : rien à sa place.
      const fresh = createHlsAssistant({
        open: () => Promise.resolve(source(true)),
        reencode: () => Promise.resolve(null),
        ...OPTIONS,
      });
      expect(
        (await fresh.respond("7", "0.ts", { paff: "none", v: "r" })).status,
      ).toBe(404);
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

// ── Le direct (ADR lecteur, § d, « Le direct ») ──

describe("media/server — relais du direct", () => {
  /** Un dossier d'encodeur en mémoire : on y écrit pendant que le relais lit. */
  const folder = (playlist = "master.m3u8") => {
    const files = new Map<string, Uint8Array>();
    const reads: string[] = [];
    const src: ILiveSource & {
      files: Map<string, Uint8Array>;
      reads: string[];
      write(name: string, body: string | Uint8Array): void;
    } = {
      playlist,
      files,
      reads,
      read(name) {
        reads.push(name);
        return Promise.resolve(files.get(name) ?? null);
      },
      write(name, body) {
        files.set(
          name,
          typeof body === "string" ? new TextEncoder().encode(body) : body,
        );
      },
    };
    return src;
  };
  const MASTER = [
    "#EXTM3U",
    '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="aud",NAME="fr",LANGUAGE="fr",DEFAULT=YES,URI="a0.m3u8"',
    '#EXT-X-STREAM-INF:BANDWIDTH=4000000,AUDIO="aud"',
    "v.m3u8",
    "",
  ].join("\n");
  const media = (prefix: string, n: number) =>
    [
      "#EXTM3U",
      "#EXT-X-TARGETDURATION:2",
      "#EXT-X-MEDIA-SEQUENCE:0",
      ...Array.from({ length: n }, (_, i) => [
        "#EXTINF:2.0,",
        `${prefix}${i}.ts`,
      ]).flat(),
      "",
    ].join("\n");
  /** Un direct prêt : manifeste principal, vidéo à `n` segments, une langue. */
  const running = (segment: Uint8Array, n = 2) => {
    const f = folder();
    f.write("master.m3u8", MASTER);
    f.write("v.m3u8", media("v", n));
    f.write("a0.m3u8", media("a", 1));
    for (let i = 0; i < n; i++) f.write(`v${i}.ts`, segment);
    f.write("a0.ts", new Uint8Array(TS));
    return f;
  };
  const FAST = { pollMs: 10, readyMs: 400 };

  /** Un segment conforme (régie) : PAT, PMT, une IDR en tête. */
  const conform = () => tsFile(12, false);
  /** Un segment de diffusion : une image P en tête, l'image clé signalée ensuite. */
  const broadcast = () => {
    const sps = { profile: HIGH, frameMbsOnly: true };
    const p = tsPacket(VIDEO_PID, [
      ...pesHeader(0xe0),
      ...annexB([sliceNal(sps, {}, { type: SLICE_P, frameNum: 3 })]),
    ]);
    const key = tsPacket(
      VIDEO_PID,
      [
        ...pesHeader(0xe0),
        ...annexB([
          spsNal(sps),
          ppsNal(),
          sliceNal(sps, {}, { type: SLICE_I, frameNum: 4 }),
        ]),
      ],
      { adaptation: [0x40] }, // random_access_indicator
    );
    return concat([PAT, PMT, p, key]);
  };
  const pidAt = (b: Uint8Array, n: number) =>
    (((b[n * TS + 1] ?? 0) & 0x1f) << 8) | (b[n * TS + 2] ?? 0);

  it("relayPlaylist : une clé (`#EXT-X-KEY`, `skd://`, `data:`, URL absolue) n'est pas un fichier du direct — intacte", () => {
    const key = '#EXT-X-KEY:METHOD=AES-128,URI="https://keys.example/k1"';
    const fair = '#EXT-X-SESSION-KEY:METHOD=SAMPLE-AES,URI="skd://abc"';
    const map = '#EXT-X-MAP:URI="data:application/octet-stream;base64,AAAA"';
    const out = relayPlaylist(
      [key, fair, map, "seg_1.ts"].join("\n"),
      "?paff=none",
    );
    expect(out.split("\n")).toEqual([key, fair, map, "seg_1.ts?paff=none"]);
  });

  it("relayPlaylist : chaque URI réduite à son nom, capacité recopiée — segments, listes, URI= des attributs", () => {
    const out = relayPlaylist(
      [
        "#EXTM3U",
        '#EXT-X-MAP:URI="sub/init.mp4?x=1"',
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="en",URI="/live/7/a1.m3u8"',
        "#EXTINF:2.0,",
        "seg_00012.ts?v=abc",
        "",
      ].join("\n"),
      "?paff=none",
    );
    expect(out).toBe(
      [
        "#EXTM3U",
        '#EXT-X-MAP:URI="init.mp4?paff=none"',
        '#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="a",NAME="en",URI="a1.m3u8?paff=none"',
        "#EXTINF:2.0,",
        "seg_00012.ts?paff=none",
        "",
      ].join("\n"),
    );
  });

  it("démarrage : la première réponse attend `readySegments` segments vidéo et un par langue", async () => {
    const f = folder();
    f.write("master.m3u8", MASTER);
    f.write("v.m3u8", media("v", 1));
    f.write("a0.m3u8", media("a", 0));
    const relay = createHlsLiveRelay({
      open: () => Promise.resolve(f),
      readySegments: 2,
      ...FAST,
    });
    let answered = false;
    const reply = relay.respond("7", "index.m3u8", { paff: "software" });
    void reply.then(() => (answered = true));
    await new Promise((r) => setTimeout(r, 50));
    expect(answered).toBe(false);
    f.write("v.m3u8", media("v", 2));
    await new Promise((r) => setTimeout(r, 50));
    expect(answered).toBe(false); // la langue n'a encore rien
    f.write("a0.m3u8", media("a", 1));
    const r = await reply;
    expect(r.status).toBe(200);
    expect(r.headers["content-type"]).toBe("application/vnd.apple.mpegurl");
    expect(r.headers["cache-control"]).toBe("no-cache");
    expect(text(r.body)).toContain('URI="a0.m3u8?paff=software"');
    expect(text(r.body)).toContain("v.m3u8?paff=software");
    // Les listes suivantes répondent sans attendre.
    const v = await relay.respond("7", "v.m3u8", { paff: "software" });
    expect(text(v.body)).toContain("v1.ts?paff=software");
  });

  describe("arrivée à un instant (`entry=1&at=<ms>`)", () => {
    const sps: ISpsSpec = { profile: HIGH, frameMbsOnly: true };
    /** En-tête PES daté (PTS seul, 90 kHz sur 33 bits). */
    const dated = (pts: number): number[] => {
      const t = pts % 2 ** 33;
      const at = (shift: number, bits: number): number =>
        Math.floor(t / 2 ** shift) % 2 ** bits;
      return [
        0,
        0,
        1,
        0xe0,
        0,
        0,
        0x80,
        0x80,
        5,
        0x21 | (at(30, 3) << 1),
        at(22, 8),
        (at(15, 7) << 1) | 1,
        at(7, 8),
        (at(0, 7) << 1) | 1,
      ];
    };
    const picture = (ms: number, base: number, key: boolean, idr = false) =>
      tsPacket(
        VIDEO_PID,
        [
          ...dated(base + ms * 90),
          ...annexB(
            key
              ? [
                  spsNal(sps),
                  ppsNal(),
                  sliceNal(sps, {}, { type: SLICE_I, frameNum: 0, idr }),
                ]
              : [sliceNal(sps, {}, { type: SLICE_P, frameNum: 1 })],
          ),
        ],
        key ? { adaptation: [0x40] } : {},
      );
    /** P (ou IDR) à 0 ms, clés à 200, 600 et 900 ms : paquets 2, 3, 5 et 7. */
    const segment = (base: number, idr = false) =>
      concat([
        PAT,
        PMT,
        picture(0, base, idr, idr),
        picture(200, base, true),
        picture(400, base, false),
        picture(600, base, true),
        picture(800, base, false),
        picture(900, base, true),
      ]);
    /** Le premier paquet vidéo servi. */
    const starts = (b: Uint8Array): number => {
      for (let n = 0; n * TS < b.length; n++)
        if (pidAt(b, n) === VIDEO_PID) return n;
      return -1;
    };

    // Le compteur de 33 bits repasse par 0 au milieu du segment dans le 2e cas.
    it.each([
      ["PTS quelconque", 900_000],
      ["retour à zéro du PTS", 2 ** 33 - 45_000],
    ])("%s : la dernière image clé avant `at`", (_label, base) => {
      const seg = segment(base);
      const before = Uint8Array.from(seg);
      const at = (ms: number | null) => starts(liveEntrySegment(seg, ms));
      expect(at(null)).toBe(3);
      expect(at(0)).toBe(3); // aucune clé avant : la première
      expect(at(200)).toBe(3);
      expect(at(599)).toBe(3);
      expect(at(600)).toBe(5);
      expect(at(899)).toBe(5);
      expect(at(5000)).toBe(7); // au-delà du segment : la dernière
      expect(seg).toEqual(before); // la source n'est jamais réécrite
    });

    it("une IDR en tête, visée : les octets mêmes de la source, sans copie", () => {
      const seg = segment(900_000, true);
      for (const ms of [null, 0, 199]) {
        const out = liveEntrySegment(seg, ms);
        expect(out.buffer).toBe(seg.buffer);
        expect(out).toHaveLength(seg.length);
      }
    });

    it("le relais lit `at` dans la requête ; une valeur illisible compte pour absente", async () => {
      const relay = createHlsLiveRelay({
        open: () => Promise.resolve(running(segment(900_000))),
        ...FAST,
      });
      const served = async (at?: string) => {
        const r = await relay.respond("7", "v0.ts", { entry: "1", at });
        return starts(r.body as Uint8Array);
      };
      expect(await served("650")).toBe(5);
      for (const bad of [undefined, "", "-5", "1e3", "abc", "6.5"])
        expect(await served(bad)).toBe(3);
    });
  });

  it("prêt une fois, prêt : une liste rechargée ne fait pas relire les autres", async () => {
    const f = running(conform());
    const relay = createHlsLiveRelay({
      open: () => Promise.resolve(f),
      ...FAST,
    });
    await relay.respond("7", "index.m3u8");
    f.reads.length = 0;
    await relay.respond("7", "index.m3u8");
    expect(f.reads).toEqual(["master.m3u8"]);
    // Source relancée (`forget`) : elle prouve de nouveau qu'elle est prête.
    relay.forget("7");
    f.reads.length = 0;
    await relay.respond("7", "index.m3u8");
    expect(f.reads.length).toBeGreaterThan(1);
  });

  it("jamais prêt : 504 au bout de `readyMs`", async () => {
    const f = folder();
    f.write("master.m3u8", MASTER);
    const relay = createHlsLiveRelay({
      open: () => Promise.resolve(f),
      pollMs: 10,
      readyMs: 60,
    });
    expect((await relay.respond("7", "index.m3u8")).status).toBe(504);
  });

  it("une seule liste (pas de manifeste principal) : prête à `readySegments` segments", async () => {
    const f = folder("live.m3u8");
    f.write("live.m3u8", media("v", 1));
    const relay = createHlsLiveRelay({
      open: () => Promise.resolve(f),
      readySegments: 1,
      ...FAST,
    });
    const r = await relay.respond("7", "index.m3u8");
    expect(r.status).toBe(200);
    expect(text(r.body)).toContain("v0.ts");
  });

  it("flux conforme (IDR en tête) : servi octet pour octet, arrivée (`entry=1`) comprise, jamais gardé", async () => {
    const seg = conform();
    const relay = createHlsLiveRelay({
      open: () => Promise.resolve(running(seg)),
      ...FAST,
    });
    for (const query of [{}, { entry: "1" }]) {
      const r = await relay.respond("7", "v1.ts", query);
      expect(r.status).toBe(200);
      expect(r.headers["content-type"]).toBe("video/mp2t");
      expect(r.headers["cache-control"]).toBe("no-store");
      expect(r.body).toEqual(seg);
    }
  });

  it("arrivée sur un segment de diffusion (image P en tête) : la vidéo commence à l'image clé signalée ; sans `entry`, intact", async () => {
    const seg = broadcast();
    expect(pidAt(liveEntrySegment(seg), 2)).toBe(0x1fff);
    expect(pidAt(liveEntrySegment(seg), 3)).toBe(VIDEO_PID);
    const relay = createHlsLiveRelay({
      open: () => Promise.resolve(running(seg)),
      ...FAST,
    });
    const repaired = await relay.respond("7", "v0.ts", { entry: "1" });
    expect(pidAt(repaired.body as Uint8Array, 2)).toBe(0x1fff);
    const plain = await relay.respond("7", "v0.ts");
    expect(plain.body).toEqual(seg);
    // La source n'est jamais réécrite en place.
    expect(pidAt(seg, 2)).toBe(VIDEO_PID);
  });

  describe("variante PAFF", () => {
    const variant = () => {
      const f = running(conform());
      f.write("v.m3u8", media("r", 2));
      return f;
    };

    it("direct PAFF : `none` ou rien déclaré → la variante ; une capacité qui lit les trames → la copie ; demandée une fois", async () => {
      const asked: string[] = [];
      const relay = createHlsLiveRelay({
        open: () => Promise.resolve(running(tsFile(12, true))),
        reencode: (id) => {
          asked.push(id);
          return Promise.resolve(variant());
        },
        ...FAST,
      });
      const list = async (paff?: string) =>
        text(
          (
            await relay.respond(
              "7",
              "v.m3u8",
              paff === undefined ? {} : { paff },
            )
          ).body,
        );
      expect(await list("none")).toContain("r0.ts?paff=none");
      expect(await list()).toContain("r0.ts");
      for (const paff of ["native", "merged", "software"])
        expect(await list(paff)).toContain(`v0.ts?paff=${paff}`);
      expect(asked).toEqual(["7"]);
    });

    it("variante pas prête (`null`) → la copie, redemandée la fois suivante ; direct sans trames séparées → jamais demandée", async () => {
      let calls = 0;
      const relay = createHlsLiveRelay({
        open: (id) => Promise.resolve(running(tsFile(12, id === "paff"))),
        reencode: () => {
          calls++;
          return Promise.resolve(calls === 1 ? null : variant());
        },
        ...FAST,
      });
      const v = async (id: string) =>
        text((await relay.respond(id, "v.m3u8", { paff: "none" })).body);
      expect(await v("paff")).toContain("v0.ts");
      expect(await v("paff")).toContain("r0.ts");
      expect(calls).toBe(2);
      expect(await v("progressive")).toContain("v0.ts");
      expect(calls).toBe(2);
    });
  });

  it("refusés : nom avec chemin ou type inconnu ; direct inconnu (non gardé) ; fichier absent ; source illisible : 502", async () => {
    let opens = 0;
    const told: unknown[] = [];
    const relay = createHlsLiveRelay({
      onError: (id, error) => told.push(id, error),
      open: (id) => {
        opens++;
        if (id === "panne") return Promise.reject(new Error("disque"));
        return Promise.resolve(id === "7" ? running(conform()) : null);
      },
      ...FAST,
    });
    for (const file of ["../secret.ts", ".hidden.ts", "a/b.ts", "x.exe"])
      expect((await relay.respond("7", file)).status).toBe(404);
    expect((await relay.respond("9", "index.m3u8")).status).toBe(404);
    expect((await relay.respond("9", "index.m3u8")).status).toBe(404);
    expect(opens).toBe(2);
    expect((await relay.respond("7", "v99.ts")).status).toBe(404);
    const failed = await relay.respond("panne", "v0.ts");
    expect(failed.status).toBe(502);
    expect(text(failed.body)).toBe('{"error":"source illisible"}');
    expect(told).toEqual(["panne", new Error("disque")]);
  });

  it("liste absente d'un direct connu (encodeur relancé) : 503 et `Retry-After`, que hls.js réessaie", async () => {
    const f = folder();
    f.write("master.m3u8", MASTER);
    const relay = createHlsLiveRelay({
      open: () => Promise.resolve(f),
      ...FAST,
    });
    const r = await relay.respond("7", "a0.m3u8");
    expect(r.status).toBe(503);
    expect(r.headers["retry-after"]).toBe("1");
  });

  it("le spectateur (`viewer`) suit sur chaque adresse, avec la capacité ; hors de son alphabet, ignoré", async () => {
    const relay = createHlsLiveRelay({
      open: () => Promise.resolve(running(conform())),
      ...FAST,
    });
    const list = async (query: Record<string, string>) =>
      text((await relay.respond("7", "index.m3u8", query)).body);
    const both = await list({ paff: "native", viewer: "ab-1_c" });
    expect(both).toContain('URI="a0.m3u8?paff=native&viewer=ab-1_c"');
    expect(both).toContain("v.m3u8?paff=native&viewer=ab-1_c");
    expect(await list({ viewer: "ab" })).toContain("v.m3u8?viewer=ab\n");
    for (const viewer of ["", 'a"b', "a&b=1", "a\nb", "x".repeat(65)])
      expect(await list({ viewer })).toContain("v.m3u8\n");
  });

  it("premier segment son d'un lancement, pris en cours de trame AAC : aligné ; déjà aligné, ou autre codec que l'AAC : octet pour octet", async () => {
    const pmt = (type: number) =>
      packet(0x100, [
        0,
        0x02,
        0xb0,
        18,
        0,
        1,
        0xc1,
        0,
        0,
        0xe0,
        0xe6,
        0xf0,
        0,
        type,
        0xe0,
        0xe6,
        0xf0,
        0,
        0,
        0,
        0,
        0,
      ]);
    const sound = (type: number, orphans: number[]) =>
      concat([
        PAT,
        pmt(type),
        tsPacket(0xe6, [9, 9, 9], { start: false }),
        tsPacket(0xe6, [
          ...pesHeader(0xc0),
          ...orphans,
          0xff,
          0xf1,
          0x50,
          0x80,
        ]),
      ]);
    const served = async (segment: Uint8Array) => {
      const f = running(conform());
      f.write("a0.ts", segment);
      const relay = createHlsLiveRelay({
        open: () => Promise.resolve(f),
        ...FAST,
      });
      return (await relay.respond("7", "a0.ts")).body as Uint8Array;
    };
    const cut = sound(0x0f, [7, 7, 7]);
    const kept = new Uint8Array(cut);
    const out = await served(cut);
    expect(out.length).toBe(cut.length);
    // La fin du PES d'avant : en bourrage ; les 3 octets orphelins : retirés.
    expect(pidAt(out, 2)).toBe(0x1fff);
    expect(out[3 * TS + 4]).toBe(2);
    expect(cut).toEqual(kept);
    // Des octets d'un codec inconnu (HEVC) ne sont jamais pris pour du son.
    expect(await served(sound(0x24, [7, 7, 7]))).toEqual(
      sound(0x24, [7, 7, 7]),
    );
    const clean = concat([
      PAT,
      pmt(0x0f),
      tsPacket(0xe6, [...pesHeader(0xc0), 0xff, 0xf1, 0x50, 0x80]),
    ]);
    expect(await served(clean)).toEqual(clean);
  });

  it("aux normes Fetch ; `forget` rouvre la source (encodeur relancé)", async () => {
    let opens = 0;
    const relay = createHlsLiveRelay({
      open: () => {
        opens++;
        return Promise.resolve(running(conform()));
      },
      ...FAST,
    });
    const r = await relay.handle(
      new Request("http://pi.local/api/live/7/index.m3u8?paff=native"),
    );
    expect(r?.status).toBe(200);
    expect(await r?.text()).toContain("v.m3u8?paff=native");
    expect(await relay.handle(new Request("http://pi.local/"))).toBeNull();
    await relay.respond("7", "v0.ts");
    expect(opens).toBe(1);
    relay.forget("7");
    await relay.respond("7", "v0.ts");
    expect(opens).toBe(2);
  });
});

describe("media/server — relais du direct en fMP4 (trames réelles)", () => {
  const fixture = (name: string): Uint8Array =>
    new Uint8Array(
      readFileSync(new URL(`./fixtures/paff/${name}`, import.meta.url)),
    );
  const fieldInit = fixture("field-pictures-init.mp4");
  const field0 = fixture("field-pictures-seg0.m4s");
  const field1 = fixture("field-pictures-seg1.m4s");
  const frameInit = fixture("frame-pictures-init.mp4");
  const frameSeg = fixture("frame-pictures-seg.m4s");
  const LIST = [
    "#EXTM3U",
    "#EXT-X-TARGETDURATION:2",
    '#EXT-X-MAP:URI="init.mp4"',
    "#EXTINF:2.0,",
    "seg_00000.m4s",
    "#EXTINF:2.0,",
    "seg_00001.m4s",
    "",
  ].join("\n");
  /** Un direct fMP4 en une seule liste, `live.m3u8`. */
  const live = (init: Uint8Array, segs: readonly Uint8Array[]) => {
    const files = new Map<string, Uint8Array>([
      ["live.m3u8", new TextEncoder().encode(LIST)],
      ["init.mp4", init],
    ]);
    segs.forEach((b, i) => files.set(`seg_0000${i}.m4s`, b));
    let reads = 0;
    const src: ILiveSource & {
      reads: () => number;
      swap: (name: string, bytes: Uint8Array) => void;
    } = {
      playlist: "live.m3u8",
      read: (name) => {
        reads++;
        return Promise.resolve(files.get(name) ?? null);
      },
      reads: () => reads,
      swap: (name, bytes) => void files.set(name, bytes),
    };
    return src;
  };
  const FAST = { pollMs: 10, readyMs: 400 };

  it("liveFieldCoded : un segment fMP4 se juge avec son init — trames séparées oui, images entières non", () => {
    expect(liveFieldCoded(field0, fieldInit)).toBe(true);
    expect(liveFieldCoded(frameSeg, frameInit)).toBe(false);
  });

  it("PAFF en fMP4 : `none` → la variante ; `merged` → la copie réassemblée, gardée ; `native` → la copie telle quelle", async () => {
    const copy = live(fieldInit, [field0, field1]);
    const relay = createHlsLiveRelay({
      open: () => Promise.resolve(copy),
      reencode: () => {
        const v = live(frameInit, [frameSeg, frameSeg]);
        return Promise.resolve({ ...v, playlist: "live.m3u8" });
      },
      ...FAST,
    });
    const none = await relay.respond("7", "index.m3u8", { paff: "none" });
    expect(text(none.body)).toContain("seg_00000.m4s?paff=none");
    const viaVariant = await relay.respond("7", "seg_00000.m4s", {
      paff: "none",
    });
    expect(viaVariant.body).toEqual(frameSeg);

    const m = await relay.respond("7", "seg_00001.m4s", { paff: "merged" });
    expect(m.headers["content-type"]).toBe("video/iso.segment");
    expect(m.body).not.toEqual(field1);
    expect((m.body as Uint8Array).length).toBeGreaterThan(0);
    const before = copy.reads();
    const again = await relay.respond("7", "seg_00001.m4s", { paff: "merged" });
    expect(again.body).toEqual(m.body);
    // Gardé : relu sur la source, pas réassemblé une seconde fois.
    expect(copy.reads()).toBe(before + 1);
    // Le segment d'initialisation n'a rien à réassembler : tel quel.
    const init = await relay.respond("7", "init.mp4", { paff: "merged" });
    expect(init.body).toEqual(fieldInit);

    const n = await relay.respond("7", "seg_00001.m4s", { paff: "native" });
    expect(n.body).toEqual(field1);
  });

  it("flux adaptatif : 1er segment en images entières → les suivants en trames séparées sont quand même réassemblés ; le « non » est rejugé", async () => {
    // Le segment en images entières, vu avec l'init du flux PAFF : rien à fusionner.
    expect(liveFieldCoded(frameSeg, fieldInit)).not.toBe(true);
    const copy = live(fieldInit, [frameSeg, field1]);
    let asked = 0;
    const relay = createHlsLiveRelay({
      open: () => Promise.resolve(copy),
      reencode: () => {
        asked++;
        return Promise.resolve(live(frameInit, [frameSeg, frameSeg]));
      },
      ...FAST,
    });
    // Jugé sur le 1er segment : pas de trames séparées, la copie.
    await relay.respond("7", "index.m3u8", { paff: "none" });
    expect(asked).toBe(0);
    // La piste est gardée : le segment suivant, en trames séparées, est réassemblé.
    const m = await relay.respond("7", "seg_00001.m4s", { paff: "merged" });
    expect(m.body).not.toEqual(field1);
    // Images entières : servies telles quelles.
    const f = await relay.respond("7", "seg_00000.m4s", { paff: "merged" });
    expect(f.body).toEqual(frameSeg);
    // Plus tard, le premier segment listé est en trames séparées : rejugé.
    const now = Date.now();
    const clock = vi.spyOn(Date, "now").mockReturnValue(now + 5000);
    try {
      copy.swap("seg_00000.m4s", field0);
      await relay.respond("7", "index.m3u8", { paff: "none" });
      expect(asked).toBe(1);
    } finally {
      clock.mockRestore();
    }
  });

  it("fMP4 progressif : `merged` comme `none` reçoivent la copie intacte, aucune variante demandée", async () => {
    let asked = 0;
    const relay = createHlsLiveRelay({
      open: () => Promise.resolve(live(frameInit, [frameSeg, frameSeg])),
      reencode: () => {
        asked++;
        return Promise.resolve(null);
      },
      ...FAST,
    });
    for (const paff of ["merged", "none"]) {
      await relay.respond("7", "index.m3u8", { paff });
      const r = await relay.respond("7", "seg_00000.m4s", { paff });
      expect(r.body).toEqual(frameSeg);
    }
    expect(asked).toBe(0);
  });
});

describe("media/server — plages d'octets (`Range`, la pile média d'Apple)", () => {
  const seg = tsFile(12, false);
  const relay = () => {
    const files = new Map<string, Uint8Array>([
      ["live.m3u8", new TextEncoder().encode("#EXTM3U\n#EXTINF:2.0,\nv0.ts\n")],
      ["v0.ts", seg],
    ]);
    return createHlsLiveRelay({
      open: () =>
        Promise.resolve({
          playlist: "live.m3u8",
          read: (name: string) => Promise.resolve(files.get(name) ?? null),
        }),
      readySegments: 1,
      pollMs: 10,
      readyMs: 200,
    });
  };

  it("relais : sans `Range`, 200 et `Accept-Ranges` ; `bytes=0-1`, 206 et 2 octets ; suffixe ; ouverte", async () => {
    const r = relay();
    const whole = await r.respond("7", "v0.ts");
    expect(whole.status).toBe(200);
    expect(whole.headers["accept-ranges"]).toBe("bytes");
    const two = await r.respond("7", "v0.ts", {}, "bytes=0-1");
    expect(two.status).toBe(206);
    expect(two.headers["content-range"]).toBe(`bytes 0-1/${seg.length}`);
    expect(two.headers["content-type"]).toBe("video/mp2t");
    expect(two.body).toEqual(seg.subarray(0, 2));
    const tail = await r.respond("7", "v0.ts", {}, "bytes=-188");
    expect(tail.headers["content-range"]).toBe(
      `bytes ${seg.length - 188}-${seg.length - 1}/${seg.length}`,
    );
    const open = await r.respond("7", "v0.ts", {}, "bytes=188-");
    expect((open.body as Uint8Array).length).toBe(seg.length - 188);
    const past = await r.respond("7", "v0.ts", {}, "bytes=0-999999999");
    expect(past.headers["content-range"]).toBe(
      `bytes 0-${seg.length - 1}/${seg.length}`,
    );
  });

  it("relais : hors du corps → 416 ; plusieurs plages, autre unité, syntaxe invalide → 200 entier ; une liste n'est jamais découpée", async () => {
    const r = relay();
    const out = await r.respond("7", "v0.ts", {}, `bytes=${seg.length}-`);
    expect(out.status).toBe(416);
    expect(out.headers["content-range"]).toBe(`bytes */${seg.length}`);
    for (const h of ["bytes=0-1,4-5", "items=0-1", "bytes=5-2", "n'importe"]) {
      const x = await r.respond("7", "v0.ts", {}, h);
      expect(x.status).toBe(200);
      expect(x.body).toEqual(seg);
    }
    const list = await r.respond("7", "index.m3u8", {}, "bytes=0-1");
    expect(list.status).toBe(200);
    expect(text(list.body)).toContain("v0.ts");
  });

  it("VOD : un segment demandé par plages n'est lu qu'une fois sur la source ; l'arrivée (`entry`) toujours relue", async () => {
    const src = source();
    const assistant = createHlsAssistant({
      open: () => Promise.resolve(src),
      segmentMs: 3000,
      firstSegmentMs: 1000,
      prefetch: false,
    });
    await assistant.respond("7", "index.m3u8");
    const before = src.bytes.reads.length;
    const a = await assistant.respond("7", "2.ts", {}, "bytes=0-187");
    const b = await assistant.respond("7", "2.ts", {}, "bytes=188-");
    const whole = await assistant.respond("7", "2.ts");
    expect([a.status, b.status, whole.status]).toEqual([206, 206, 200]);
    const all = whole.body as Uint8Array;
    expect(a.body).toEqual(all.subarray(0, 188));
    expect(b.body).toEqual(all.subarray(188));
    expect(src.bytes.reads.length - before).toBe(1);
    await assistant.respond("7", "2.ts", { entry: "1", at: "0" });
    expect(src.bytes.reads.length - before).toBe(2);
  });

  it("relais : les sources gardées sont bornées (`keep`), la moins demandée oubliée", async () => {
    const opens: string[] = [];
    const r = createHlsLiveRelay({
      open: (id) => {
        opens.push(id);
        return Promise.resolve({
          playlist: "live.m3u8",
          read: (name: string) =>
            Promise.resolve(
              name === "live.m3u8"
                ? new TextEncoder().encode("#EXTM3U\n#EXTINF:2.0,\nv0.ts\n")
                : seg,
            ),
        });
      },
      readySegments: 1,
      pollMs: 10,
      readyMs: 200,
      keep: 2,
    });
    await r.respond("a", "v0.ts");
    await r.respond("b", "v0.ts");
    await r.respond("a", "v0.ts"); // « a » redemandée : « b » est la plus ancienne
    await r.respond("c", "v0.ts");
    await r.respond("a", "v0.ts");
    expect(opens).toEqual(["a", "b", "c"]);
    await r.respond("b", "v0.ts");
    expect(opens).toEqual(["a", "b", "c", "b"]);
  });

  it("aux normes Fetch : l'en-tête `Range` de la requête est honoré (relais et assistant VOD)", async () => {
    const live = await relay().handle(
      new Request("http://pi.local/live/7/v0.ts", {
        headers: { range: "bytes=0-187" },
      }),
    );
    expect(live?.status).toBe(206);
    expect((await live?.arrayBuffer())?.byteLength).toBe(188);
    const vod = createHlsAssistant({ open: () => Promise.resolve(source()) });
    const r = await vod.handle(
      new Request("http://pi.local/api/hls/7/0.ts", {
        headers: { range: "bytes=0-1" },
      }),
    );
    expect(r?.status).toBe(206);
    expect(r?.headers.get("content-range")).toMatch(/^bytes 0-1\/\d+$/);
  });
});
