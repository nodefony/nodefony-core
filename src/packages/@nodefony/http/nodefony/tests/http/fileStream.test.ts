/// <reference types="node" />
import { expect } from "vitest";
import https from "node:https";
import http2 from "node:http2";
import fs from "node:fs";
import path from "node:path";
import { asError } from "../helpers/wsText";

describe("HTTP STREAM", () => {
  it("GET /stream", () =>
    new Promise<void>((resolve, reject) => {
      const done = (err?: unknown): void => {
        if (err) reject(asError(err));
        else resolve();
      };
      const options = {
        hostname: "localhost",
        port: 5152,
        path: "/nodefony/test/html/stream",
        method: "GET",
        rejectUnauthorized: false,
      };

      const req = https.request(options, (res) => {
        let data = "";
        res.on("data", (chunk) => {
          data += chunk;
        });
        res.on("end", () => {
          try {
            expect(res.statusCode).to.equal(200);
            expect(res.headers["content-type"]).to.equal("application/json");
            done();
          } catch (e) {
            done(e);
          }
        });
      });

      req.on("error", (e) => {
        done(e);
      });
      req.end();
    }));

  it("GET /download", () =>
    new Promise<void>((resolve, reject) => {
      const done = (err?: unknown): void => {
        if (err) reject(asError(err));
        else resolve();
      };
      const options = {
        hostname: "localhost",
        port: 5152,
        path: "/nodefony/test/html/download",
        method: "GET",
        rejectUnauthorized: false,
      };

      const req = https.request(options, (res) => {
        let data = "";
        res.on("data", (chunk) => {
          data += chunk;
        });
        res.on("end", () => {
          try {
            expect(res.statusCode).to.equal(200);
            expect(res.headers["content-disposition"]).to.include(
              `attachment; filename="tsconfig.json"`,
            );
            expect(res.headers["content-length"]).to.be.a("string");
            expect(res.headers["content-type"]).to.equal("application/json");
            done();
          } catch (e) {
            done(e);
          }
        });
      });

      req.on("error", (e) => {
        done(e);
      });
      req.end();
    }));

  it("GET /media", () =>
    new Promise<void>((resolve, reject) => {
      const done = (err?: unknown): void => {
        if (err) reject(asError(err));
        else resolve();
      };
      const options = {
        hostname: "localhost",
        port: 5152,
        path: "/nodefony/test/html/media",
        method: "GET",
        rejectUnauthorized: false,
      };

      const req = https.request(options, (res) => {
        let data = "";
        res.on("data", (chunk) => {
          data += chunk;
        });
        res.on("end", () => {
          try {
            expect(res.statusCode).to.equal(200);
            expect(res.headers["content-type"]).to.equal("video/webm");
            done();
          } catch (e) {
            done(e);
          }
        });
      });
      req.on("error", (e) => {
        done(e);
      });
      req.end();
    }));
});

describe("HTTP STREAM  with Range", () => {
  it("GET /media with Range header", () =>
    new Promise<void>((resolve, reject) => {
      const done = (err?: unknown): void => {
        if (err) reject(asError(err));
        else resolve();
      };
      const size = 14625011;
      const start = 0;
      const end = 999;
      const range = `bytes=${start}-${end}`;
      const expectedChunkSize = end - start + 1;

      const options: https.RequestOptions = {
        hostname: "localhost",
        port: 5152,
        path: "/nodefony/test/html/media",
        method: "GET",
        rejectUnauthorized: false,
        headers: { Range: range },
      };

      const req = https.request(options, (res) => {
        res.resume();
        res.on("end", () => {
          try {
            expect(res.statusCode).to.equal(206);
            expect(res.headers["content-range"]).to.equal(
              `bytes ${start}-${end}/${size}`,
            );
            expect(res.headers["accept-ranges"]).to.equal("bytes");
            expect(res.headers["content-length"]).to.equal(
              expectedChunkSize.toString(),
            );
            done();
          } catch (e) {
            done(e);
          }
        });
      });

      req.on("error", (e) => done(e));
      req.end();
    }));
});

// R1 (vague 5) — robustesse Range RFC 9110 : un header client ne produit
// JAMAIS un 500. Hors représentation → 416 (§15.5.17) ; invalide → ignoré,
// 200 complet (§14.2) ; suffixe/clamp → 206 corrects (§14.1.2).
describe("HTTP STREAM Range — conformité RFC 9110 (416 / ignore / clamp)", () => {
  const SIZE = 14625011;

  function getMedia(range: string | null): Promise<{
    status: number;
    headers: Record<string, string | string[] | undefined>;
    bytes: number;
  }> {
    return new Promise((resolve, reject) => {
      const options: https.RequestOptions = {
        hostname: "localhost",
        port: 5152,
        path: "/nodefony/test/html/media",
        method: "GET",
        rejectUnauthorized: false,
        headers: range ? { Range: range } : {},
      };
      const req = https.request(options, (res) => {
        let bytes = 0;
        res.on("data", (c: Buffer) => (bytes += c.length));
        res.on("end", () =>
          resolve({ status: res.statusCode!, headers: res.headers, bytes }),
        );
      });
      req.on("error", reject);
      req.end();
    });
  }

  // RFC 9110 §15.5.5 — le 404 est l'absence de « représentation courante pour la
  // ressource cible » ; le 500 (§15.6.1) suppose une condition INATTENDUE. Un
  // chemin de média qui ne désigne aucun fichier n'a rien d'inattendu : il vient
  // d'une entrée. Ce cas passe par le pipeline COMPLET, seul endroit où se voit
  // ce que le client reçoit vraiment — le test unitaire ne prouve que le code
  // porté par l'erreur.
  it("média ABSENT → 404, et le chemin serveur ne fuit pas", async () => {
    const { status, bytes } = await new Promise<{
      status: number;
      bytes: string;
    }>((resolve, reject) => {
      const req = https.request(
        {
          hostname: "localhost",
          port: 5152,
          path: "/nodefony/test/html/media-missing",
          method: "GET",
          rejectUnauthorized: false,
        },
        (res) => {
          let corps = "";
          res.on("data", (c: Buffer) => (corps += c.toString()));
          res.on("end", () =>
            resolve({ status: res.statusCode!, bytes: corps }),
          );
        },
      );
      req.on("error", reject);
      req.end();
    });
    expect(status).to.equal(404);
    // La même section autorise à ne pas divulguer l'existence d'une ressource :
    // un chemin de système de fichiers dans le corps est une fuite.
    expect(bytes).to.not.include("aucun-media-ici");
  });

  it("Range hors représentation → 416 + Content-Range: bytes */<len>", async () => {
    const { status, headers, bytes } = await getMedia("bytes=999999999999-");
    expect(status).to.equal(416);
    expect(headers["content-range"]).to.equal(`bytes */${SIZE}`);
    // Un 4xx dit pourquoi (RFC 9110 §15.5), en texte — pas sous le type du média.
    expect(bytes).to.be.greaterThan(0);
    expect(headers["content-type"]).to.match(/^text\/plain/);
  });

  it("Range malformé (bytes=abc-def) → ignoré : 200 complet (avant : 500)", async () => {
    const { status, headers } = await getMedia("bytes=abc-def");
    expect(status).to.equal(200);
    expect(headers["content-length"]).to.equal(String(SIZE));
  });

  it("Range first>last (bytes=500-100, invalide) → ignoré : 200", async () => {
    const { status } = await getMedia("bytes=500-100");
    expect(status).to.equal(200);
  });

  it("suffixe bytes=-1000 → 206, les 1000 derniers octets", async () => {
    const { status, headers, bytes } = await getMedia("bytes=-1000");
    expect(status).to.equal(206);
    expect(headers["content-range"]).to.equal(
      `bytes ${SIZE - 1000}-${SIZE - 1}/${SIZE}`,
    );
    expect(bytes).to.equal(1000);
  });

  it("end ≥ taille → clampé : 206 avec end = len-1 (Content-Length exact)", async () => {
    const { status, headers } = await getMedia(
      `bytes=${SIZE - 10}-${SIZE * 2}`,
    );
    expect(status).to.equal(206);
    expect(headers["content-range"]).to.equal(
      `bytes ${SIZE - 10}-${SIZE - 1}/${SIZE}`,
    );
    expect(headers["content-length"]).to.equal("10");
  });
});

/**
 * Le chemin HTTP/2 compose ses en-têtes lui-même (`Http2Response.writeHead` →
 * `stream.respond`) : un en-tête posé par le filet (`content-type` en
 * minuscules) et le même passé par le contrôleur (`Content-Type`) arrivaient
 * sous deux clés, et `respond()` refusait la réponse — 500 sur TOUT média servi
 * en HTTP/2. Le banc de résilience ne le voyait pas : il n'éprouve que la survie
 * du serveur, pas le statut rendu.
 */
function getHttp2(
  headers: http2.OutgoingHttpHeaders,
): Promise<http2.IncomingHttpHeaders & http2.IncomingHttpStatusHeader> {
  return new Promise((resolve, reject) => {
    const session = http2.connect("https://localhost:5152", {
      rejectUnauthorized: false,
    });
    session.on("error", reject);
    const req = session.request({ ":method": "GET", ...headers });
    req.on("response", (h) => {
      // Les en-têtes suffisent : le corps (14 Mo) n'est pas lu.
      req.close();
      session.close();
      resolve(h);
    });
    req.on("error", reject);
    req.end();
  });
}

describe("HTTP/2 STREAM", () => {
  it("GET /media en HTTP/2 → 200, un seul Content-Type", async () => {
    const h = await getHttp2({ ":path": "/nodefony/test/html/media" });
    expect(h[":status"]).to.equal(200);
    expect(h["content-type"]).to.equal("video/webm");
  });

  it("GET /media en HTTP/2 avec Range → 206", async () => {
    const h = await getHttp2({
      ":path": "/nodefony/test/html/media",
      range: "bytes=0-1023",
    });
    expect(h[":status"]).to.equal(206);
    expect(h["content-type"]).to.equal("video/webm");
    expect(h["content-length"]).to.equal("1024");
  });
});

// #737 — requêtes conditionnelles (RFC 9110 §13) sur la VRAIE réponse : le
// harnais unitaire simule `Response`, ce bloc prouve ce que le client reçoit —
// un 304 sans corps, ses en-têtes, en HTTP/1.1 comme en HTTP/2.
describe("HTTP STREAM — requêtes conditionnelles (RFC 9110 §13)", () => {
  interface IAnswer {
    status: number;
    headers: Record<string, string | string[] | undefined>;
    bytes: number;
  }

  /** Requête HTTPS ; le corps d'un 200/206 n'est lu que si `read`. */
  function ask(
    path: string,
    headers: Record<string, string> = {},
    method = "GET",
    read = false,
  ): Promise<IAnswer> {
    return new Promise((resolve, reject) => {
      const req = https.request(
        {
          hostname: "localhost",
          port: 5152,
          path: `/nodefony/test/html${path}`,
          method,
          rejectUnauthorized: false,
          headers,
          agent: false,
        },
        (res) => {
          const answer: IAnswer = {
            status: res.statusCode ?? 0,
            headers: res.headers,
            bytes: 0,
          };
          if (!read && (answer.status === 200 || answer.status === 206)) {
            res.destroy();
            resolve(answer);
            return;
          }
          res.on("data", (c: Buffer) => (answer.bytes += c.length));
          res.on("end", () => resolve(answer));
        },
      );
      req.on("error", reject);
      req.end();
    });
  }

  it("un média part avec ETag forte, Last-Modified et `Cache-Control: private, no-cache`", async () => {
    const { status, headers } = await ask("/media");
    expect(status).to.equal(200);
    expect(headers.etag).to.match(/^"[0-9a-f]+-[0-9a-f]+"$/);
    expect(Number.isNaN(Date.parse(String(headers["last-modified"])))).to.equal(
      false,
    );
    expect(headers["cache-control"]).to.equal("private, no-cache");
  });

  it("If-None-Match égale → 304 sans corps, validateurs portés ; HEAD aussi", async () => {
    const { headers: first } = await ask("/media");
    const etag = String(first.etag);
    const got = await ask("/media", { "If-None-Match": etag });
    expect(got.status).to.equal(304);
    expect(got.bytes).to.equal(0);
    expect(got.headers.etag).to.equal(etag);
    expect(got.headers["cache-control"]).to.equal("private, no-cache");
    const head = await ask("/media", { "If-None-Match": etag }, "HEAD");
    expect(head.status).to.equal(304);
  });

  it("If-Modified-Since à la date servie → 304", async () => {
    const { headers: first } = await ask("/media");
    const got = await ask("/media", {
      "If-Modified-Since": String(first["last-modified"]),
    });
    expect(got.status).to.equal(304);
  });

  it("If-Range égale à l'ETag → 206 ; différente → 200 entier", async () => {
    const { headers: first } = await ask("/media");
    const etag = String(first.etag);
    const resumed = await ask("/media", {
      Range: "bytes=0-99",
      "If-Range": etag,
    });
    expect(resumed.status).to.equal(206);
    expect(resumed.headers["content-length"]).to.equal("100");
    const changed = await ask("/media", {
      Range: "bytes=0-99",
      "If-Range": '"une-autre-version"',
    });
    expect(changed.status).to.equal(200);
  });

  it("If-Match qui ne correspond pas → 412, texte court", async () => {
    const got = await ask("/stream", { "If-Match": '"autre"' }, "GET", true);
    expect(got.status).to.equal(412);
    expect(got.headers["content-type"]).to.match(/^text\/plain/);
  });

  it("téléchargement : le 304 garde `Expires`", async () => {
    const { headers: first } = await ask("/download", {}, "GET", true);
    const got = await ask("/download", {
      "If-None-Match": String(first.etag),
    });
    expect(got.status).to.equal(304);
    expect(got.headers.expires).to.equal("Thu, 01 Jan 1970 00:00:00 GMT");
  });

  it("HTTP/2 : If-None-Match égale → 304", async () => {
    const first = await getHttp2({ ":path": "/nodefony/test/html/media" });
    const h = await getHttp2({
      ":path": "/nodefony/test/html/media",
      "if-none-match": String(first.etag),
    });
    expect(h[":status"]).to.equal(304);
    expect(h.etag).to.equal(first.etag);
  });
});

// #1146 — octets EN MÉMOIRE servis par plages (`renderBytes`) : le cas d'un
// relais HLS qui réassemble ses segments sans les écrire sur disque. La pile
// média d'Apple exige des réponses 206 exactes. Prouvé sur la vraie réponse,
// en HTTP/1.1 comme en HTTP/2 : statut, en-têtes, et les octets reçus un à un.
describe("Octets en mémoire — renderBytes (RFC 9110 §14)", () => {
  const PATH = "/nodefony/test/bytes";
  const LEN = 1000;
  const ETAG = '"memory-segment-v1"';

  interface IReply {
    status: number;
    headers: Record<string, string | string[] | number | undefined>;
    body: Buffer;
  }

  /** Les octets attendus de `start` à `end` inclus : l'octet i vaut i mod 256. */
  function slice(start: number, end: number): Buffer {
    return Buffer.from(
      Uint8Array.from({ length: end - start + 1 }, (_, i) => (start + i) % 256),
    );
  }

  function overHttp1(
    method: string,
    headers: Record<string, string>,
  ): Promise<IReply> {
    return new Promise((resolve, reject) => {
      const req = https.request(
        {
          hostname: "localhost",
          port: 5152,
          path: PATH,
          method,
          headers,
          rejectUnauthorized: false,
          agent: false,
        },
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
        },
      );
      req.on("error", reject);
      req.end();
    });
  }

  function overHttp2(
    method: string,
    headers: Record<string, string>,
  ): Promise<IReply> {
    return new Promise((resolve, reject) => {
      const session = http2.connect("https://localhost:5152", {
        rejectUnauthorized: false,
      });
      session.on("error", reject);
      const req = session.request({
        ":method": method,
        ":path": PATH,
        ...headers,
      });
      let head: http2.IncomingHttpHeaders & http2.IncomingHttpStatusHeader = {};
      const chunks: Buffer[] = [];
      req.on("response", (h) => (head = h));
      req.on("data", (c: Buffer) => chunks.push(c));
      req.on("end", () => {
        session.close();
        resolve({
          status: Number(head[":status"]),
          headers: head,
          body: Buffer.concat(chunks),
        });
      });
      req.on("error", reject);
      req.end();
    });
  }

  for (const [transport, ask] of [
    ["HTTP/1.1", overHttp1],
    ["HTTP/2", overHttp2],
  ] as const) {
    it(`${transport} : sans Range → 200, le corps entier, \`Accept-Ranges: bytes\``, async () => {
      const got = await ask("GET", {});
      expect(got.status).to.equal(200);
      expect(got.headers["accept-ranges"]).to.equal("bytes");
      expect(got.headers["content-length"]).to.equal(String(LEN));
      expect(got.headers["content-type"]).to.equal("video/mp2t");
      expect(got.headers.etag).to.equal(ETAG);
      expect(got.body.equals(slice(0, LEN - 1))).to.equal(true);
    });

    it(`${transport} : bytes=0-99 → 206, \`Content-Range\` exact, les 100 premiers octets`, async () => {
      const got = await ask("GET", { range: "bytes=0-99" });
      expect(got.status).to.equal(206);
      expect(got.headers["content-range"]).to.equal(`bytes 0-99/${LEN}`);
      expect(got.headers["content-length"]).to.equal("100");
      expect(got.headers["content-type"]).to.equal("video/mp2t");
      expect(got.body.equals(slice(0, 99))).to.equal(true);
    });

    it(`${transport} : bytes=500-599 → 206, la tranche du MILIEU, octet par octet`, async () => {
      const got = await ask("GET", { range: "bytes=500-599" });
      expect(got.status).to.equal(206);
      expect(got.headers["content-range"]).to.equal(`bytes 500-599/${LEN}`);
      expect(got.body.equals(slice(500, 599))).to.equal(true);
    });

    it(`${transport} : suffixe bytes=-10 → 206, les 10 derniers octets`, async () => {
      const got = await ask("GET", { range: "bytes=-10" });
      expect(got.status).to.equal(206);
      expect(got.headers["content-range"]).to.equal(
        `bytes ${LEN - 10}-${LEN - 1}/${LEN}`,
      );
      expect(got.body.equals(slice(LEN - 10, LEN - 1))).to.equal(true);
    });

    it(`${transport} : hors du corps → 416, \`Content-Range: bytes */${LEN}\`, en texte`, async () => {
      const got = await ask("GET", { range: `bytes=${LEN}-` });
      expect(got.status).to.equal(416);
      expect(got.headers["content-range"]).to.equal(`bytes */${LEN}`);
      expect(String(got.headers["content-type"])).to.match(/^text\/plain/);
    });

    it(`${transport} : HEAD avec Range → 200, la longueur du GET complet, aucun corps`, async () => {
      const got = await ask("HEAD", { range: "bytes=0-99" });
      expect(got.status).to.equal(200);
      expect(got.headers["content-length"]).to.equal(String(LEN));
      expect(got.headers["content-range"]).to.equal(undefined);
      expect(got.body.length).to.equal(0);
    });

    it(`${transport} : If-Range égale → 206 ; différente → 200, le corps entier`, async () => {
      const resumed = await ask("GET", {
        range: "bytes=0-99",
        "if-range": ETAG,
      });
      expect(resumed.status).to.equal(206);
      expect(resumed.body.equals(slice(0, 99))).to.equal(true);
      const changed = await ask("GET", {
        range: "bytes=0-99",
        "if-range": '"une-autre-version"',
      });
      expect(changed.status).to.equal(200);
      expect(changed.body.equals(slice(0, LEN - 1))).to.equal(true);
    });

    it(`${transport} : If-None-Match égale → 304 sans corps, l'ETag portée`, async () => {
      const got = await ask("GET", { "if-none-match": ETAG });
      expect(got.status).to.equal(304);
      expect(got.body.length).to.equal(0);
      expect(got.headers.etag).to.equal(ETAG);
    });
  }
});
