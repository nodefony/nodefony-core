/// <reference types="node" />
import { expect } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  brotliCompressSync,
  brotliDecompressSync,
  gunzipSync,
  gzipSync,
} from "node:zlib";
import { IMMUTABLE_ASSETS_FILE, IMMUTABLE_CACHE_CONTROL } from "nodefony";
import {
  CODING_BR,
  CODING_GZIP,
  StaticAssetIndex,
  createStaticDirectoryHandler,
  negotiateContentCoding,
} from "../../src/assets/staticAssetIndex";

const BOTH = CODING_BR | CODING_GZIP;

describe("negotiateContentCoding — Accept-Encoding (RFC 9110 §12.5.3)", () => {
  const cases: Array<[string | undefined, number, string | null]> = [
    [undefined, BOTH, null],
    ["", BOTH, null],
    ["gzip, deflate, br, zstd", BOTH, "br"],
    ["gzip, deflate", BOTH, "gzip"],
    ["br", CODING_GZIP, null],
    ["br;q=0, gzip", BOTH, "gzip"],
    ["BR;Q=0.5, GZIP;q=0.8", BOTH, "gzip"],
    ["gzip;q=0.5, br;q=0.5", BOTH, "br"],
    ["x-gzip", CODING_GZIP, "gzip"],
    ["*", BOTH, "br"],
    ["*;q=0", BOTH, null],
    ["*, br;q=0", BOTH, "gzip"],
    ["identity", BOTH, null],
    ["gzip;q=abc", BOTH, null],
    ["gzip;q=2", BOTH, null],
    ["deflate", BOTH, null],
    ["gzip", 0, null],
  ];
  for (const [header, available, expected] of cases) {
    it(`« ${header} » sur le masque ${available} → ${expected}`, () => {
      expect(negotiateContentCoding(header, available)).to.equal(expected);
    });
  }
});

describe("createStaticDirectoryHandler — variantes précompressées et empreintes", () => {
  const body = "export const value = 42;\n".repeat(200);
  let dir = "";
  let server: http.Server;
  let base = "";
  let warnings: string[] = [];
  /** En-têtes à poser avant le service (simule CORS). */
  let preset: Record<string, string> = {};

  beforeAll(async () => {
    dir = mkdtempSync(join(tmpdir(), "nf-static-index-"));
    writeFileSync(join(dir, "app-abc123.js"), body);
    writeFileSync(join(dir, "app-abc123.js.br"), brotliCompressSync(body));
    writeFileSync(join(dir, "app-abc123.js.gz"), gzipSync(body));
    writeFileSync(join(dir, "plain.css"), "body{color:red}");
    writeFileSync(join(dir, "gone.js"), body);
    writeFileSync(join(dir, "gone.js.br"), brotliCompressSync(body));
    mkdirSync(join(dir, "sub"));
    writeFileSync(join(dir, "sub", "deep.js"), body);
    writeFileSync(join(dir, "sub", "deep.js.gz"), gzipSync(body));
    mkdirSync(join(dir, ".vite"));
    writeFileSync(
      join(dir, ...IMMUTABLE_ASSETS_FILE.split("/")),
      JSON.stringify({
        version: 1,
        files: ["app-abc123.js", "sub/deep.js", "ghost.js"],
      }),
    );
    const { handle, ready } = createStaticDirectoryHandler(
      dir,
      { maxAge: 345_600_000 },
      (m) => warnings.push(m),
    );
    await ready;
    server = http.createServer((req, res) => {
      for (const [k, v] of Object.entries(preset)) res.setHeader(k, v);
      handle(req, res, (err) => {
        res.statusCode = err ? 500 : 404;
        res.end("not served");
      });
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    rmSync(dir, { recursive: true, force: true });
  });

  beforeEach(() => {
    preset = {};
    warnings = [];
  });

  /** GET brut (fetch décompresserait de lui-même). */
  function get(
    path: string,
    headers: Record<string, string> = {},
  ): Promise<{
    status: number;
    headers: http.IncomingHttpHeaders;
    body: Buffer;
  }> {
    return new Promise((resolve, reject) => {
      http
        .get(`${base}${path}`, { headers }, (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks),
            }),
          );
        })
        .on("error", reject);
    });
  }

  it("🔴 Brotli accepté → la variante .br, type du fichier brut, Vary, immutable", async () => {
    const res = await get("/app-abc123.js", {
      "accept-encoding": "gzip, deflate, br",
    });
    expect(res.status).to.equal(200);
    expect(res.headers["content-encoding"]).to.equal("br");
    expect(res.headers["content-type"]).to.match(
      /^(application|text)\/javascript/,
    );
    expect(res.headers.vary).to.equal("Accept-Encoding");
    expect(res.headers["cache-control"]).to.equal(IMMUTABLE_CACHE_CONTROL);
    expect(Number(res.headers["content-length"])).to.equal(res.body.length);
    expect(brotliDecompressSync(res.body).toString()).to.equal(body);
  });

  it("🔴 gzip seul accepté → la variante .gz", async () => {
    const res = await get("/app-abc123.js", { "accept-encoding": "gzip" });
    expect(res.headers["content-encoding"]).to.equal("gzip");
    expect(gunzipSync(res.body).toString()).to.equal(body);
  });

  it("🔴 aucun codage accepté → le fichier brut, mais Vary quand même", async () => {
    const res = await get("/app-abc123.js");
    expect(res.headers["content-encoding"]).to.equal(undefined);
    expect(res.body.toString()).to.equal(body);
    expect(res.headers.vary).to.equal("Accept-Encoding");
    expect(res.headers["cache-control"]).to.equal(IMMUTABLE_CACHE_CONTROL);
  });

  it("deux représentations, deux ETag", async () => {
    const br = await get("/app-abc123.js", { "accept-encoding": "br" });
    const raw = await get("/app-abc123.js");
    expect(br.headers.etag).to.be.a("string");
    expect(br.headers.etag).not.to.equal(raw.headers.etag);
  });

  it("🔴 fichier sans empreinte ni variante → comportement inchangé", async () => {
    const res = await get("/plain.css", { "accept-encoding": "br, gzip" });
    expect(res.status).to.equal(200);
    expect(res.headers["content-encoding"]).to.equal(undefined);
    expect(res.headers.vary).to.equal(undefined);
    expect(res.headers["cache-control"]).to.equal("public, max-age=345600");
  });

  it("chemin en sous-dossier : variante et empreinte relevées", async () => {
    const res = await get("/sub/deep.js", { "accept-encoding": "br, gzip" });
    expect(res.headers["content-encoding"]).to.equal("gzip");
    expect(res.headers["cache-control"]).to.equal(IMMUTABLE_CACHE_CONTROL);
  });

  it("une chaîne de requête ne défait pas la négociation", async () => {
    const res = await get("/app-abc123.js?v=1", { "accept-encoding": "br" });
    expect(res.headers["content-encoding"]).to.equal("br");
  });

  it("🔴 Vary posé avant (CORS) → complété, jamais écrasé", async () => {
    preset = { Vary: "Origin" };
    const res = await get("/app-abc123.js", { "accept-encoding": "br" });
    expect(res.headers.vary).to.equal("Origin, Accept-Encoding");
  });

  it("🔴 fichier absent → rien de posé sur la réponse qui suit", async () => {
    preset = { Vary: "Origin" };
    const res = await get("/missing.js", { "accept-encoding": "br" });
    expect(res.status).to.equal(404);
    expect(res.headers["cache-control"]).to.equal(undefined);
    expect(res.headers["content-encoding"]).to.equal(undefined);
    expect(res.headers.vary).to.equal("Origin");
  });

  it("🔴 fichier listé à empreinte mais absent → la 404 ne repart pas immutable", async () => {
    preset = { Vary: "Origin" };
    const res = await get("/ghost.js", { "accept-encoding": "br" });
    expect(res.status).to.equal(404);
    expect(res.headers["cache-control"]).to.equal(undefined);
    expect(res.headers.vary).to.equal("Origin");
  });

  it("🔴 variante disparue depuis le relevé → le fichier brut, sans Content-Encoding", async () => {
    rmSync(join(dir, "gone.js.br"));
    const res = await get("/gone.js", { "accept-encoding": "br" });
    expect(res.status).to.equal(200);
    expect(res.headers["content-encoding"]).to.equal(undefined);
    expect(res.body.toString()).to.equal(body);
  });

  it("la liste des empreintes n'est pas servie (dossier caché)", async () => {
    const res = await get(`/${IMMUTABLE_ASSETS_FILE}`);
    expect(res.status).to.equal(404);
  });

  it("un accès direct au .br reste un fichier comme un autre (pas de Content-Encoding)", async () => {
    const res = await get("/app-abc123.js.br");
    expect(res.status).to.equal(200);
    expect(res.headers["content-encoding"]).to.equal(undefined);
  });
});

describe("StaticAssetIndex.load — relevé d'un dossier", () => {
  let dir = "";
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "nf-static-load-"));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it("dossier absent → index vide", async () => {
    const index = await StaticAssetIndex.load(join(dir, "absent"));
    expect(index.empty).to.equal(true);
  });

  it("une variante orpheline (sans son fichier) est ignorée", async () => {
    writeFileSync(join(dir, "orphan.js.br"), "x");
    const index = await StaticAssetIndex.load(dir);
    expect(index.empty).to.equal(true);
  });

  it("🔴 liste d'empreintes illisible → ignorée, et dite", async () => {
    mkdirSync(join(dir, ".vite"));
    writeFileSync(join(dir, ...IMMUTABLE_ASSETS_FILE.split("/")), "{nope");
    const warnings: string[] = [];
    const index = await StaticAssetIndex.load(dir, (m) => warnings.push(m));
    expect(index.immutable.size).to.equal(0);
    expect(warnings.join("\n")).to.include("JSON illisible");
  });

  it("liste d'une autre version → ignorée, et dite", async () => {
    mkdirSync(join(dir, ".vite"));
    writeFileSync(
      join(dir, ...IMMUTABLE_ASSETS_FILE.split("/")),
      JSON.stringify({ version: 2, files: ["a.js"] }),
    );
    const warnings: string[] = [];
    const index = await StaticAssetIndex.load(dir, (m) => warnings.push(m));
    expect(index.immutable.size).to.equal(0);
    expect(warnings.join("\n")).to.include("forme inattendue");
  });
});
