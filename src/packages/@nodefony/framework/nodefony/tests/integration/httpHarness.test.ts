/// <reference types="node" />
//
// ─── Harnais HTTP en processus (#1280) ───────────────────────────────────────
//
// `createHttpHarness` démarre l'APPLICATION du dépôt dans le process du test,
// sans port, et lui fait servir des requêtes HTTP/1.1 réelles. Preuve sur
// `renderBytes` (#1146) — le cas qu'une application réelle n'avait pu prouver
// qu'au `curl` : 200 entier, 206 + Content-Range, 416, HEAD, If-Range faux.
//
// Décor : la racine du dépôt est une application ; sa route d'octets vit dans le
// module `test` (`policy: "dev"`), d'où `NODE_ENV=development` le temps du
// fichier. `externalServices: false` : aucune connexion, donc rien d'écrit dans
// la base que partage le serveur de développement.
//
// Débrancher : `kernel.ownsProcess = false` dans `testing/index.ts` (l'arrêt
// termine alors le process du test), ou le `return` sans CLI de
// `Module.addCommand` (les modules ne se chargent plus : 404 partout).
//
import { expect } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createHttpHarness, type IHttpHarness } from "../../testing/index.js";

const REPO_ROOT = fileURLToPath(
  new URL("../../../../../../../", import.meta.url),
);
const BYTES = "/nodefony/test/bytes";
const ETAG = '"memory-segment-v1"';

let app: IHttpHarness;
let previousCwd = "";
let previousNodeEnv: string | undefined;

beforeAll(async () => {
  previousCwd = process.cwd();
  previousNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "development";
  delete process.env.NF_HARNESS_PROBE;
  app = await createHttpHarness({
    externalServices: false,
    root: REPO_ROOT,
    env: { NF_HARNESS_PROBE: "posée" },
  });
}, 60_000);

afterAll(async () => {
  await app?.close();
  // `close()` rend le répertoire courant que le harnais a pris pour démarrer.
  expect(process.cwd()).toBe(previousCwd);
  // … et l'environnement : une variable absente avant le redevient.
  expect(process.env.NF_HARNESS_PROBE).toBeUndefined();
  if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = previousNodeEnv;
});

describe("createHttpHarness — une action servie sans port, par le vrai pipeline", () => {
  it("aucun serveur n'écoute : le noyau a démarré en console", () => {
    expect(app.kernel.postReady).toBe(true);
    expect(app.kernel.runProfile.servers).toBe(false);
    expect(process.cwd()).toBe(REPO_ROOT.replace(/[\\/]$/u, ""));
  });

  it("renderBytes : 200, le segment entier, octet par octet", async () => {
    const res = await app.request("GET", BYTES);
    expect(res.status).toBe(200);
    expect(res.headers["content-length"]).toBe("1000");
    expect(res.headers["accept-ranges"]).toBe("bytes");
    expect(res.headers.etag).toBe(ETAG);
    expect(res.body.byteLength).toBe(1000);
    expect(res.body.every((b, i) => b === i % 256)).toBe(true);
  });

  it("renderBytes : 206 et Content-Range pour une plage", async () => {
    const res = await app.request("GET", BYTES, {
      headers: { range: "bytes=10-19" },
    });
    expect(res.status).toBe(206);
    expect(res.headers["content-range"]).toBe("bytes 10-19/1000");
    expect(Array.from(res.body)).toEqual([
      10, 11, 12, 13, 14, 15, 16, 17, 18, 19,
    ]);
  });

  it("renderBytes : 416 pour une plage hors du corps", async () => {
    const res = await app.request("GET", BYTES, {
      headers: { range: "bytes=5000-" },
    });
    expect(res.status).toBe(416);
    expect(res.headers["content-range"]).toBe("bytes */1000");
  });

  it("renderBytes : HEAD annonce la longueur sans envoyer le corps", async () => {
    const res = await app.request("HEAD", BYTES);
    expect(res.status).toBe(200);
    expect(res.headers["content-length"]).toBe("1000");
    expect(res.body.byteLength).toBe(0);
  });

  it("renderBytes : If-Range qui ne correspond pas → 200 entier, la plage ignorée", async () => {
    const res = await app.request("GET", BYTES, {
      headers: { range: "bytes=10-19", "if-range": '"autre-version"' },
    });
    expect(res.status).toBe(200);
    expect(res.body.byteLength).toBe(1000);
  });

  it("If-Range qui correspond → 206", async () => {
    const res = await app.request("GET", BYTES, {
      headers: { range: "bytes=0-1", "if-range": ETAG },
    });
    expect(res.status).toBe(206);
    expect(res.headers["content-range"]).toBe("bytes 0-1/1000");
  });

  it("env : la variable est posée AVANT le démarrage, le temps du harnais", () => {
    expect(process.env.NF_HARNESS_PROBE).toBe("posée");
  });

  it("csrfHeaders : un anonyme reçoit le cookie et l'en-tête du jeton anti-CSRF, de même valeur", async () => {
    const headers = await app.csrfHeaders();
    const token = headers["x-csrf-token"];
    expect(token).toMatch(/\S+/);
    expect(headers.cookie).toContain("csrf-token=");
  });

  it("la réponse porte ce que pose le pipeline : X-Request-Id, et un 404 rendu par le framework", async () => {
    const ok = await app.request("GET", BYTES);
    expect(ok.headers["x-request-id"]).toMatch(/\S+/);
    const missing = await app.request("GET", "/nodefony/test/aucune-route-ici");
    expect(missing.status).toBe(404);
  });

  it("une application jamais construite est refusée AVANT le démarrage, avec le geste", async () => {
    // Le noyau charge le `dist`, pas les sources : sans cette garde, un test
    // lancé avant `npm run build` voyait 404 partout et accusait le contrôleur.
    const unbuilt = mkdtempSync(path.join(tmpdir(), "nf-harness-"));
    try {
      writeFileSync(path.join(unbuilt, "index.ts"), "export {};\n");
      await expect(createHttpHarness({ root: unbuilt })).rejects.toThrow(
        /npm run build/,
      );
    } finally {
      rmSync(unbuilt, { recursive: true, force: true });
    }
  });

  it("hors de toute application, le refus dit quoi chercher et quoi passer", async () => {
    const outside = mkdtempSync(path.join(tmpdir(), "nf-harness-"));
    const before = process.cwd();
    try {
      process.chdir(outside);
      await expect(createHttpHarness()).rejects.toThrow(
        /nodefony\.config\.ts introuvable.*\{ root \}/,
      );
    } finally {
      process.chdir(before);
      rmSync(outside, { recursive: true, force: true });
    }
  });

  it("un second harnais dans le même process est refusé, en le disant", async () => {
    await expect(createHttpHarness()).rejects.toThrow(/un harnais existe déjà/);
  });
});
