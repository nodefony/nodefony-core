/// <reference types="node" />
// #1146 — octets EN MÉMOIRE servis par plages (`Controller.renderBytes`),
// éprouvés contre le serveur réel par des clients qui ne sont pas les nôtres.
//
// - plages TIRÉES AU SORT (graine fixe, donc rejouables) : chaque réponse est
//   confrontée à un oracle écrit ici, indépendant du code servi, octet par octet ;
// - en-têtes `Range` hostiles : jamais un 5xx (RFC 9110 §14.2) ;
// - HTTP/2 : des centaines de flux concurrents sur UNE session ;
// - 16 Mio : des clients qui raccrochent au milieu, puis un serveur qui répond ;
// - `curl` (libcurl, nghttp2) : chaque tranche d'une playlist HLS, en HTTP/1.1
//   et HTTP/2, recollée = le fichier d'origine ;
// - `ffmpeg` : un VRAI lecteur HLS lit une playlist `EXT-X-BYTERANGE` servie
//   depuis la mémoire, saute au milieu, et décode les mêmes images, empreinte
//   par empreinte, que la lecture du fichier local. Capacité de la MACHINE,
//   constatée ; son absence s'énonce (`NF_GATES_ALLOW=ffmpeg`) —
//   `gates.ts#FFMPEG_EXPECTATION`.

import { expect } from "vitest";
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import http from "node:http";
import http2 from "node:http2";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = fileURLToPath(new URL("../../../../../../../", import.meta.url));
const HLS_DIR = path.join(
  ROOT,
  "src",
  "modules",
  "test",
  "nodefony",
  "fixtures",
  "hls",
);
const BASE = "/nodefony/test/bytes";

/** Un outil du système répond-il ? La capacité se CONSTATE, jamais ne se déduit de la plateforme. */
function answers(command: string, args: readonly string[]): string | null {
  const run = spawnSync(command, args, { encoding: "utf8", timeout: 15_000 });
  return run.status === 0 ? run.stdout : null;
}

const FFMPEG = answers("ffmpeg", ["-version"]) !== null;
const CURL = answers("curl", ["--version"]);
const CURL_HTTP2 = CURL !== null && /\bHTTP2\b/.test(CURL);

/** Générateur pseudo-aléatoire à graine (mulberry32) : un échec se rejoue à l'identique. */
function seeded(seed: number): (max: number) => number {
  let state = seed >>> 0;
  return (max) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * max);
  };
}

interface IReply {
  status: number;
  headers: Record<string, string | string[] | number | undefined>;
  body: Buffer;
}

/** Ce que la norme attend d'une plage à une seule tranche (RFC 9110 §14.1.2, §15.5.17). */
type Expected =
  | { readonly status: 206; readonly start: number; readonly end: number }
  | { readonly status: 416 };

/** Le corps de `/bytes` : l'octet de rang i vaut i mod 256. */
function memorySegment(start: number, end: number): Buffer {
  return Buffer.from(
    Uint8Array.from({ length: end - start + 1 }, (_, i) => (start + i) % 256),
  );
}

/** Vérifie une réponse contre l'attendu, octets compris. */
function assertRange(
  got: IReply,
  expected: Expected,
  length: number,
  bytesOf: (start: number, end: number) => Buffer,
  label: string,
): void {
  expect(got.status, label).toBe(expected.status);
  if (expected.status === 416) {
    expect(got.headers["content-range"], label).toBe(`bytes */${length}`);
    return;
  }
  const { start, end } = expected;
  expect(got.headers["content-range"], label).toBe(
    `bytes ${start}-${end}/${length}`,
  );
  expect(got.headers["content-length"], label).toBe(String(end - start + 1));
  expect(got.body.equals(bytesOf(start, end)), label).toBe(true);
}

/** Une requête HTTP/1.1 sur l'agent donné (connexion gardée). */
function overHttp1(
  agent: http.Agent,
  pathname: string,
  headers: Record<string, string>,
  method = "GET",
): Promise<IReply> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port: 5151, path: pathname, method, headers, agent },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (c: Buffer) => chunks.push(c));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks),
          }),
        );
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.end();
  });
}

/** Une requête HTTP/2 sur une session partagée. */
function overHttp2(
  session: http2.ClientHttp2Session,
  pathname: string,
  headers: Record<string, string>,
): Promise<IReply> {
  return new Promise((resolve, reject) => {
    const req = session.request({ ":path": pathname, ...headers });
    let head: http2.IncomingHttpHeaders & http2.IncomingHttpStatusHeader = {};
    const chunks: Buffer[] = [];
    req.on("response", (h) => (head = h));
    req.on("data", (c: Buffer) => chunks.push(c));
    req.on("end", () =>
      resolve({
        status: Number(head[":status"]),
        headers: head,
        body: Buffer.concat(chunks),
      }),
    );
    req.on("error", reject);
    req.end();
  });
}

/** Tire une plage au sort, sous l'une des trois formes de §14.1.2, avec son attendu. */
function drawRange(
  next: (max: number) => number,
  length: number,
): { header: string; expected: Expected } {
  const form = next(3);
  if (form === 0) {
    // `a-b`, b >= a ; a peut tomber au-delà de la fin.
    const start = next(length + 50);
    const last = start + next(length + 100);
    return {
      header: `bytes=${start}-${last}`,
      expected:
        start >= length
          ? { status: 416 }
          : { status: 206, start, end: Math.min(last, length - 1) },
    };
  }
  if (form === 1) {
    // `a-` : jusqu'à la fin.
    const start = next(length + 50);
    return {
      header: `bytes=${start}-`,
      expected:
        start >= length
          ? { status: 416 }
          : { status: 206, start, end: length - 1 },
    };
  }
  // `-n` : les n derniers octets ; `-0` ne désigne rien.
  const suffix = next(length + 100);
  return {
    header: `bytes=-${suffix}`,
    expected:
      suffix === 0
        ? { status: 416 }
        : { status: 206, start: Math.max(0, length - suffix), end: length - 1 },
  };
}

const LEN = 1000;

describe("renderBytes — plages tirées au sort contre le serveur réel", () => {
  it("HTTP/1.1 : 400 plages (graine 1146), chacune exacte octet par octet", async () => {
    const next = seeded(1146);
    const agent = new http.Agent({ keepAlive: true, maxSockets: 4 });
    try {
      for (let i = 0; i < 400; i++) {
        const { header, expected } = drawRange(next, LEN);
        const got = await overHttp1(agent, BASE, { range: header });
        assertRange(got, expected, LEN, memorySegment, `#${i} ${header}`);
      }
    } finally {
      agent.destroy();
    }
  });

  it("HTTP/2 : 300 plages sur une seule session, 50 flux en vol (graine 6146)", async () => {
    // 50 en vol, pas 300 d'un coup : la limite annoncée par le serveur est de
    // 100 flux (`http2.maxConcurrentStreams`), et un client qui la tient
    // PLEINE se fait refuser des flux par Node lui-même, en
    // `ENHANCE_YOUR_CALM`, sans un mot au journal. nghttp2 rend la place au
    // client dès `END_STREAM`, mais `Http2Session::CanAddStream`
    // (`src/node_http2.cc`) compte les flux que le JS n'a pas encore
    // détruits. Vécu sur le runner Windows, en production. Ce banc éprouve
    // les PLAGES sous concurrence, pas cette arête de Node.
    const next = seeded(6146);
    const session = http2.connect("https://localhost:5152", {
      rejectUnauthorized: false,
    });
    try {
      const draws = Array.from({ length: 300 }, () => drawRange(next, LEN));
      const replies: Awaited<ReturnType<typeof overHttp2>>[] = [];
      let cursor = 0;
      const worker = async (): Promise<void> => {
        while (cursor < draws.length) {
          const i = cursor++;
          const draw = draws[i];
          if (draw === undefined) throw new Error(`tirage #${i} absent`);
          replies[i] = await overHttp2(session, BASE, { range: draw.header });
        }
      };
      await Promise.all(Array.from({ length: 50 }, worker));
      replies.forEach((got, i) => {
        const draw = draws[i];
        if (draw === undefined) throw new Error(`tirage #${i} absent`);
        assertRange(
          got,
          draw.expected,
          LEN,
          memorySegment,
          `#${i} ${draw.header}`,
        );
      });
    } finally {
      session.close();
    }
  });
});

describe("renderBytes — HEAD sur la route GET", () => {
  // La route (`test-bytes-segment`) ne déclare que `GET` — une route SANS
  // méthode déclarée accepte tous les verbes et ne prouverait rien. `HEAD` est ajouté par le routeur
  // (`Route.ts`), et la réponse se tait sans perdre ses en-têtes. `Range` est
  // ignorée pour `HEAD` (RFC 9110 §14.2) : la réponse décrit le corps ENTIER.
  const cases: Record<string, string>[] = [{}, { range: "bytes=0-9" }];

  it("HTTP/1.1 : 200, Content-Length du corps entier, aucun octet, Range ignorée", async () => {
    const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
    try {
      for (const headers of cases) {
        const got = await overHttp1(agent, BASE, headers, "HEAD");
        expect(got.status, JSON.stringify(headers)).toBe(200);
        expect(got.headers["content-length"]).toBe(String(LEN));
        expect(got.headers["accept-ranges"]).toBe("bytes");
        expect(got.headers["content-range"]).toBeUndefined();
        expect(got.body.length).toBe(0);
      }
      // La connexion gardée reste saine : le GET suivant rend le corps entier.
      const after = await overHttp1(agent, BASE, {});
      expect(after.body.equals(memorySegment(0, LEN - 1))).toBe(true);
    } finally {
      agent.destroy();
    }
  });

  it("HTTP/2 : même réponse, sans corps", async () => {
    const session = http2.connect("https://localhost:5152", {
      rejectUnauthorized: false,
    });
    try {
      for (const headers of cases) {
        const got = await overHttp2(session, BASE, {
          ":method": "HEAD",
          ...headers,
        });
        expect(got.status, JSON.stringify(headers)).toBe(200);
        expect(got.headers["content-length"]).toBe(String(LEN));
        expect(got.headers["accept-ranges"]).toBe("bytes");
        expect(got.body.length).toBe(0);
      }
    } finally {
      session.close();
    }
  });
});

describe("renderBytes — en-têtes Range hostiles : jamais un 5xx", () => {
  const HOSTILE: readonly string[] = [
    "",
    "bytes",
    "bytes=",
    "bytes=-",
    "bytes=--1",
    "bytes=1--2",
    "bytes=a-b",
    "bytes=0x10-0x20",
    "bytes=1e3-2e3",
    "bytes=-1-2",
    "bytes=5-1",
    "bytes=0-1,2-3",
    "bytes=0-1, 2-3",
    "bytes==0-1",
    "BYTES=0-9",
    "bytes = 0 - 9",
    "items=0-9",
    "bytes=99999999999999999999-",
    "bytes=0-99999999999999999999",
    "bytes=-99999999999999999999",
    "bytes=9007199254740993-9007199254740999",
    "bytes=0-0",
    `bytes=${LEN - 1}-${LEN - 1}`,
    `bytes=${LEN}-${LEN}`,
    "bytes=-1",
    `bytes=${"0".repeat(4000)}-1`,
    `bytes=0-${"9".repeat(4000)}`,
    "bytes=0-1".repeat(500),
  ];

  it(`${HOSTILE.length} formes tordues + 200 chaînes au hasard : 200, 206 ou 416, et un 206 dit vrai`, async () => {
    const next = seeded(416);
    const alphabet = "bytes=-,0123456789 ;=xX*/";
    const random = Array.from({ length: 200 }, () =>
      Array.from(
        { length: 1 + next(24) },
        () => alphabet[next(alphabet.length)],
      ).join(""),
    );
    const agent = new http.Agent({ keepAlive: true, maxSockets: 4 });
    try {
      for (const header of [...HOSTILE, ...random]) {
        const got = await overHttp1(agent, BASE, { range: header });
        expect([200, 206, 416], JSON.stringify(header)).toContain(got.status);
        if (got.status === 200) {
          expect(got.body.length, JSON.stringify(header)).toBe(LEN);
        }
        if (got.status === 206) {
          // Un 206 n'est jamais « à peu près » : sa tranche se relit dans Content-Range.
          const match = /^bytes (\d+)-(\d+)\/(\d+)$/.exec(
            String(got.headers["content-range"]),
          );
          expect(match, JSON.stringify(header)).not.toBeNull();
          const start = Number(match?.[1]);
          const end = Number(match?.[2]);
          expect(got.body.equals(memorySegment(start, end))).toBe(true);
        }
      }
    } finally {
      agent.destroy();
    }
  });
});

describe("renderBytes — 16 Mio en mémoire", () => {
  const LARGE = 16 * 1024 * 1024;
  const largeBytes = (start: number, end: number): Buffer =>
    Buffer.from(
      Uint8Array.from({ length: end - start + 1 }, (_, i) => (start + i) % 251),
    );

  it("le dernier Mio, puis une tranche à cheval sur un Mio : exacts", async () => {
    const agent = new http.Agent({ keepAlive: true });
    try {
      const tail = await overHttp1(agent, `${BASE}/large`, {
        range: "bytes=-1048576",
      });
      assertRange(
        tail,
        { status: 206, start: LARGE - 1048576, end: LARGE - 1 },
        LARGE,
        largeBytes,
        "dernier Mio",
      );
      const straddle = await overHttp1(agent, `${BASE}/large`, {
        range: "bytes=1048000-1049999",
      });
      assertRange(
        straddle,
        { status: 206, start: 1048000, end: 1049999 },
        LARGE,
        largeBytes,
        "à cheval",
      );
    } finally {
      agent.destroy();
    }
  });

  it("20 clients raccrochent au milieu du corps entier : le serveur répond ensuite, et juste", async () => {
    const received: number[] = [];
    for (let i = 0; i < 20; i++) {
      await new Promise<void>((resolve) => {
        const req = http.get(
          {
            host: "127.0.0.1",
            port: 5151,
            path: `${BASE}/large`,
            agent: false,
          },
          (res) => {
            let seen = 0;
            res.on("data", (c: Buffer) => {
              seen += c.length;
              // Raccrocher après le premier Mio, quel que soit le découpage.
              if (seen >= 1048576) res.destroy();
            });
            res.on("close", () => {
              received.push(seen);
              resolve();
            });
          },
        );
        req.on("error", () => {
          received.push(-1);
          resolve();
        });
      });
    }
    // Chaque client était bien AU MILIEU du corps quand il a raccroché : ni
    // une erreur de connexion, ni un corps déjà fini.
    for (const seen of received) {
      expect(seen).toBeGreaterThanOrEqual(1048576);
      expect(seen).toBeLessThan(LARGE);
    }
    const agent = new http.Agent({ keepAlive: false });
    try {
      const after = await overHttp1(agent, BASE, {
        range: "bytes=0-99",
      });
      assertRange(
        after,
        { status: 206, start: 0, end: 99 },
        LEN,
        memorySegment,
        "après",
      );
    } finally {
      agent.destroy();
    }
  });
});

/** Les tranches `EXT-X-BYTERANGE` d'une playlist (RFC 8216 §4.3.2.2) : `<longueur>@<offset>`. */
function playlistRanges(playlist: string): { start: number; end: number }[] {
  const ranges: { start: number; end: number }[] = [];
  for (const match of playlist.matchAll(/^#EXT-X-BYTERANGE:(\d+)@(\d+)$/gm)) {
    const length = Number(match[1]);
    const start = Number(match[2]);
    ranges.push({ start, end: start + length - 1 });
  }
  return ranges;
}

describe.skipIf(CURL === null)(
  "renderBytes — curl (libcurl) relit une playlist HLS tranche par tranche",
  () => {
    const playlist = readFileSync(path.join(HLS_DIR, "stream.m3u8"), "utf8");
    const segment = readFileSync(path.join(HLS_DIR, "stream.mpegts"));
    const ranges = playlistRanges(playlist);

    /** Les octets reçus par curl pour une tranche — le statut doit être 206. */
    function curlRange(
      url: string,
      range: string,
      extra: readonly string[],
    ): Buffer {
      const run = spawnSync(
        "curl",
        [
          ...extra,
          "-s",
          "-k",
          "--max-time",
          "20",
          "-r",
          range,
          "-w",
          "%{http_code}",
          "-o",
          "-",
          url,
        ],
        { timeout: 30_000, killSignal: "SIGKILL", maxBuffer: 4 * 1024 * 1024 },
      );
      expect(run.status, String(run.stderr)).toBe(0);
      const out = Buffer.from(run.stdout);
      // `-w` écrit le statut APRÈS le corps : les trois derniers octets.
      expect(out.subarray(out.length - 3).toString()).toBe("206");
      return out.subarray(0, out.length - 3);
    }

    const transports: [string, string, readonly string[]][] = [
      [
        "HTTP/1.1",
        `http://127.0.0.1:5151${BASE}/hls/stream.mpegts`,
        ["--http1.1"],
      ],
    ];
    if (CURL_HTTP2) {
      transports.push([
        "HTTP/2",
        `https://localhost:5152${BASE}/hls/stream.mpegts`,
        ["--http2"],
      ]);
    }

    for (const [transport, url, extra] of transports) {
      it(`${transport} : chaque EXT-X-BYTERANGE rend 206, et les tranches recollées = le fichier`, () => {
        expect(ranges.length).toBeGreaterThan(2);
        const parts = ranges.map(({ start, end }) =>
          curlRange(url, `${start}-${end}`, extra),
        );
        expect(Buffer.concat(parts).equals(segment)).toBe(true);
      });
    }
  },
);

describe.skipIf(!FFMPEG)(
  "renderBytes — lecture HLS par ffmpeg d'une playlist servie depuis la mémoire",
  () => {
    const playlist = readFileSync(path.join(HLS_DIR, "stream.m3u8"), "utf8");
    const offsets = new Set(playlistRanges(playlist).map(({ start }) => start));

    /**
     * Empreinte de chaque image décodée (`framemd5`).
     *
     * Arrêt DUR au bout de 15 s : face à une plage fausse, ffmpeg réclame sans
     * fin l'octet qui manque et ignore SIGTERM — vécu en éprouvant ce banc sur
     * un serveur muté. `spawnSync` bloque le worker : sans `SIGKILL`, aucun
     * délai de vitest ne le délivrerait.
     */
    function decode(input: string, before: readonly string[]): string {
      const run = spawnSync(
        "ffmpeg",
        ["-v", "error", ...before, "-i", input, "-f", "framemd5", "-"],
        {
          encoding: "utf8",
          timeout: 15_000,
          killSignal: "SIGKILL",
          maxBuffer: 4 * 1024 * 1024,
        },
      );
      expect(
        run.signal,
        "ffmpeg n'a pas fini : plage refusée ou tronquée ?",
      ).toBeNull();
      expect(run.status, run.stderr).toBe(0);
      return run.stdout;
    }

    /** Les `Range` reçues par le segment depuis la dernière lecture (la sonde les vide). */
    async function rangesSeen(): Promise<string[]> {
      const agent = new http.Agent();
      try {
        const got = await overHttp1(agent, `${BASE}/hls/ranges`, {});
        const parsed: unknown = JSON.parse(got.body.toString());
        if (!Array.isArray(parsed))
          throw new Error("sonde de plages : pas une liste");
        return parsed.map(String);
      } finally {
        agent.destroy();
      }
    }

    const local = path.join(HLS_DIR, "stream.m3u8");

    it("lecture HLS par ffmpeg, entière : chaque image identique à la lecture locale", async () => {
      await rangesSeen();
      const remote = decode(`http://127.0.0.1:5151${BASE}/hls/stream.m3u8`, []);
      const expected = decode(local, []);
      expect(
        remote.split("\n").filter((l) => l && !l.startsWith("#")).length,
      ).toBe(60);
      expect(remote).toBe(expected);
      // Le lecteur a bien demandé par plage : la sonde a relevé au moins un `Range`.
      expect((await rangesSeen()).some((r) => r.startsWith("bytes="))).toBe(
        true,
      );
    });

    for (const [transport, origin, tls] of [
      ["HTTP/1.1", "http://127.0.0.1:5151", []],
      ["HTTPS", "https://localhost:5152", ["-tls_verify", "0"]],
    ] as const) {
      it(`lecture HLS par ffmpeg, ${transport}, saut à 3,2 s : des 206 au milieu du fichier, aux offsets de la playlist, et les mêmes images`, async () => {
        await rangesSeen();
        const seek = ["-http_persistent", "0", "-ss", "3.2"];
        const remote = decode(`${origin}${BASE}/hls/stream.m3u8`, [
          ...tls,
          ...seek,
        ]);
        expect(remote).toBe(decode(local, ["-ss", "3.2"]));
        const starts = (await rangesSeen())
          .map((r) => /^bytes=(\d+)-/.exec(r)?.[1])
          .filter((s): s is string => s !== undefined)
          .map(Number);
        const middle = starts.filter((s) => s > 0);
        // Le saut a fait demander des tranches au MILIEU du corps…
        expect(middle.length).toBeGreaterThanOrEqual(2);
        // …et chacune commence sur une frontière que la playlist annonce.
        for (const start of starts)
          expect(offsets.has(start), String(start)).toBe(true);
      });
    }
  },
);
