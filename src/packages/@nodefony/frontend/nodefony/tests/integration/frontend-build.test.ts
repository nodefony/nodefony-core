import { expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ViteBuilder from "../../src/builders/ViteBuilder.js";
import TemplateHelper from "../../src/template/TemplateHelper.js";
import type { IResolvedFrontendEntry } from "../../interfaces/IFrontBuilder.js";
import { Container } from "nodefony";
import FrontendService from "../../service/FrontendService.js";
import { BUILD_FINGERPRINT_FILE } from "../../src/buildFingerprint.js";
import { IMMUTABLE_ASSETS_FILE } from "nodefony";

/**
 * P14.5 — build production + `renderProdTags`.
 *
 * Couvre : (1) un VRAI `vite.build` écrit un manifest fingerprinté dans
 * `outDir/.vite/`, avec `base = publicPath` ; (2) `renderProdTags` lit ce
 * manifest et injecte `<script>`/`<link>` préfixés — fin de la PAGE BLANCHE en
 * prod ; (3) manifest absent → commentaire (pas de crash) ; (4) CSS + preload.
 */
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_ROOT = path.resolve(__dirname, "../fixtures/minimal-frontend");
const OUT_DIR = path.resolve(FIXTURE_ROOT, "build-test-dist");
const PUBLIC_PATH = "/_assets/fixture/";

function makeEntry(
  overrides: Partial<IResolvedFrontendEntry> = {},
): IResolvedFrontendEntry {
  return {
    moduleName: "fixture",
    entryName: "fixture",
    type: "vanilla",
    root: FIXTURE_ROOT,
    entryFile: "src/main.ts",
    outDir: OUT_DIR,
    publicPath: PUBLIC_PATH,
    ...overrides,
  };
}

/**
 * Service réel, module factice : `build()` est la seule porte qui porte la garde
 * d'environnement — appeler `vite.build` en direct, comme le font les cas
 * voisins, contournerait précisément ce qu'on veut éprouver.
 */
function fakeService(entries: IResolvedFrontendEntry[]): FrontendService {
  const noop = () => undefined;
  const container = new Container();
  container.set("kernel", { environment: "development", fire: noop });
  const svc = new FrontendService({
    kernel: container.get("kernel"),
    container,
    notificationsCenter: { on: noop, fire: noop, removeListener: noop },
    options: {},
    log: noop,
  } as unknown as ConstructorParameters<typeof FrontendService>[0]);
  (svc as unknown as { entries: IResolvedFrontendEntry[] }).entries.push(
    ...entries,
  );
  return svc;
}

describe("@nodefony/frontend — prod build + renderProdTags (P14.5)", () => {
  afterAll(() => {
    try {
      fs.rmSync(OUT_DIR, { recursive: true, force: true });
    } catch {
      /* déjà nettoyé */
    }
  });

  it("vite build écrit un manifest fingerprinté dans outDir/.vite/ (base = publicPath)", async () => {
    const entry = makeEntry();
    const cfg = await new ViteBuilder().buildViteConfig([entry], "production");
    expect((cfg as { base?: string }).base).to.equal(PUBLIC_PATH);

    const vite = (await import("vite")) as {
      build: (c: Record<string, unknown>) => Promise<unknown>;
    };
    await vite.build(cfg);

    const manifestPath = path.join(OUT_DIR, ".vite", "manifest.json");
    expect(fs.existsSync(manifestPath), "manifest généré").to.equal(true);
    const manifest = JSON.parse(
      fs.readFileSync(manifestPath, "utf8"),
    ) as Record<string, { file: string; isEntry?: boolean }>;
    const chunk = Object.values(manifest).find((c) => c.isEntry);
    expect(chunk, "chunk d'entrée présent").to.exist;
    expect(chunk!.file).to.match(/\.js$/);
  });

  it("🔴 le build réel liste les fichiers à empreinte, d'après le drapeau du bundler (#895)", async () => {
    const vite = (await import("vite")) as {
      build: (c: Record<string, unknown>) => Promise<unknown>;
    };
    await vite.build(
      await new ViteBuilder().buildViteConfig([makeEntry()], "production"),
    );
    const manifest = JSON.parse(
      fs.readFileSync(path.join(OUT_DIR, ".vite", "manifest.json"), "utf8"),
    ) as Record<string, { file: string; isEntry?: boolean }>;
    const entryFile = Object.values(manifest).find((c) => c.isEntry)!.file;

    const listPath = path.join(OUT_DIR, ...IMMUTABLE_ASSETS_FILE.split("/"));
    expect(fs.existsSync(listPath), "liste des empreintes écrite").to.equal(
      true,
    );
    const list = JSON.parse(fs.readFileSync(listPath, "utf8")) as {
      version: number;
      files: string[];
    };
    expect(list.version).to.equal(1);
    expect(list.files, "le chunk d'entrée porte une empreinte").to.include(
      entryFile,
    );
    for (const f of list.files) {
      expect(f, "jamais de fichier sans empreinte dans la liste").not.to.match(
        /^(index\.html|\.vite\/)/,
      );
    }
  });

  it("🔴 un Worker et le wasm qu'il charge entrent dans la liste des empreintes (#1295)", async () => {
    // Décor jetable : Vite bâtit le Worker dans une passe à part, puis ré-émet
    // ses sorties sous un nom FIXÉ, sans le drapeau `immutable`. Le wasm passe
    // 4 Kio : en deçà, Vite l'inline en `data:` et il n'y a plus de fichier.
    // Chemin FIXE sous OUT_DIR (nettoyé par afterAll) : rolldown range son
    // rapport de build par chemin de sortie, un nom aléatoire l'accumulerait.
    const root = path.join(OUT_DIR, "worker-front");
    fs.rmSync(root, { recursive: true, force: true });
    try {
      fs.mkdirSync(path.join(root, "src"), { recursive: true });
      fs.writeFileSync(
        path.join(root, "src", "main.ts"),
        'new Worker(new URL("./encode.worker.ts", import.meta.url), { type: "module" }).postMessage(1);\n',
      );
      fs.writeFileSync(
        path.join(root, "src", "encode.worker.ts"),
        'const wasm = new URL("./codec.wasm", import.meta.url);\nself.onmessage = () => void fetch(wasm);\n',
      );
      fs.writeFileSync(
        path.join(root, "src", "codec.wasm"),
        new Uint8Array(20_000).fill(7),
      );
      const outDir = path.join(root, "dist");
      const vite = (await import("vite")) as {
        build: (c: Record<string, unknown>) => Promise<unknown>;
      };
      await vite.build({
        ...(await new ViteBuilder().buildViteConfig(
          [makeEntry({ root, outDir })],
          "production",
        )),
        logLevel: "silent",
      });

      const assets = fs.readdirSync(path.join(outDir, "assets"));
      const worker = assets.find((f) => /^encode\.worker-.+\.js$/.test(f));
      const wasm = assets.find((f) => /^codec-.+\.wasm$/.test(f));
      expect(worker, "Worker bâti").to.be.a("string");
      expect(wasm, "wasm émis en fichier").to.be.a("string");
      const list = JSON.parse(
        fs.readFileSync(
          path.join(outDir, ...IMMUTABLE_ASSETS_FILE.split("/")),
          "utf8",
        ),
      ) as { files: string[] };
      expect(list.files).to.include(`assets/${worker!}`);
      expect(list.files).to.include(`assets/${wasm!}`);
      expect(
        assets.includes(`${wasm!}.br`),
        "variante du wasm écrite une fois",
      ).to.equal(true);
    } finally {
      fs.rmSync(root, { recursive: true, force: true });
    }
  });

  it("vite build écrit le rapport de build de rolldown, relatif au cwd (agents, budgets)", () => {
    // Écrit par le build du test précédent : rolldown range le rapport sous
    // `node_modules/.rolldown/report/<outDir relatif au cwd>/`, chaque `..`
    // devenant `__`.
    const rel = path
      .relative(process.cwd(), OUT_DIR)
      .split(path.sep)
      .map((p) => (p === ".." ? "__" : p));
    const reportDir = path.join(
      process.cwd(),
      "node_modules",
      ".rolldown",
      "report",
      ...rel,
    );
    expect(fs.existsSync(path.join(reportDir, "entry.md")), reportDir).to.equal(
      true,
    );
    const metrics = JSON.parse(
      fs.readFileSync(path.join(reportDir, "metrics.json"), "utf8"),
    ) as { metrics?: Record<string, number> };
    expect(metrics.metrics?.["output.total_bytes"] ?? 0).to.be.greaterThan(0);
  });

  it("le bundle RENDU est en mode production, même si NODE_ENV dit développement (#137)", async () => {
    // Le défaut ne se voyait NULLE PART dans la configuration : `mode:
    // "production"` était passé depuis le début. Vite dérive pourtant son
    // `isProduction` de `process.env.NODE_ENV`, qui PRIME — une commande CLI,
    // dont le kernel démarre en développement, publiait donc un bundle de
    // développement : `import.meta.env.DEV` vrai chez l'utilisateur final, et
    // les messages d'aide du framework de vue embarqués.
    const avant = process.env.NODE_ENV;
    process.env.NODE_ENV = "development";
    try {
      const svc = fakeService([makeEntry()]);
      const res = await svc.build({ force: true });
      expect(res.failures, "aucun échec de build").to.deep.equal([]);

      // La preuve porte sur le FICHIER, pas sur la config : le remplacement de
      // `import.meta.env.DEV` par une constante ne laisse qu'UNE des deux
      // branches du témoin de la fixture.
      const manifest = JSON.parse(
        fs.readFileSync(path.join(OUT_DIR, ".vite", "manifest.json"), "utf8"),
      ) as Record<string, { file: string; isEntry?: boolean }>;
      const chunk = Object.values(manifest).find((c) => c.isEntry)!;
      const rendu = fs.readFileSync(path.join(OUT_DIR, chunk.file), "utf8");
      expect(rendu, "branche production conservée").to.contain(
        "NODEFONY_BUILD_PROD",
      );
      expect(rendu, "branche développement éliminée").to.not.contain(
        "NODEFONY_BUILD_DEV",
      );

      // Et la variable est RENDUE : `build()` est aussi appelé par `setupProd()`
      // au boot, et la laisser posée marquerait un process de développement
      // comme production pour le reste de sa vie.
      expect(process.env.NODE_ENV, "NODE_ENV restauré").to.equal("development");
    } finally {
      if (avant === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = avant;
    }
  });

  it("le build écrit l'empreinte des versions, et le passage suivant s'y fie pour sauter (#872)", async () => {
    const svc = fakeService([makeEntry()]);
    const first = await svc.build({ force: true });
    expect(first.failures, "aucun échec de build").to.deep.equal([]);
    expect(first.reasons?.["fixture"]).to.equal("--force");
    expect(
      fs.existsSync(path.join(OUT_DIR, ".vite", BUILD_FINGERPRINT_FILE)),
      "empreinte écrite à côté du manifeste",
    ).to.equal(true);

    const second = await svc.build();
    expect(second.built).to.deep.equal([]);
    expect(second.skipped).to.deep.equal(["fixture"]);
    expect(second.reasons?.["fixture"]).to.match(
      /^sources et versions inchangées/,
    );
  });

  it("renderProdTags injecte le script fingerprinté préfixé par publicPath (≠ page blanche)", () => {
    const helper = new TemplateHelper(null, "production", [makeEntry()]);
    const tags = helper.renderTags("fixture");
    expect(tags).to.include(
      '<script type="module" crossorigin src="/_assets/fixture/',
    );
    expect(tags).to.match(/src="\/_assets\/fixture\/[^"]+\.js"/);
    expect(tags).to.not.include("not yet implemented");
    expect(tags).to.not.include("manifest missing");
  });

  it("renderProdTags retourne un commentaire si le manifest est absent (pas de crash)", () => {
    const helper = new TemplateHelper(null, "production", [
      makeEntry({ outDir: path.join(OUT_DIR, "no-build-here") }),
    ]);
    const tags = helper.renderTags("fixture");
    expect(tags).to.include("manifest missing");
  });

  it("renderProdTags émet les <link> CSS + modulepreload depuis le manifest", () => {
    // Manifest synthétique → assertions déterministes (indépendant du hash Vite).
    const dir = path.join(OUT_DIR, "synthetic");
    fs.mkdirSync(path.join(dir, ".vite"), { recursive: true });
    const manifest = {
      "src/main.ts": {
        file: "assets/main-abc.js",
        isEntry: true,
        css: ["assets/main-xyz.css"],
        imports: ["_vendor-123.js"],
      },
      "_vendor-123.js": { file: "assets/vendor-123.js" },
    };
    fs.writeFileSync(
      path.join(dir, ".vite", "manifest.json"),
      JSON.stringify(manifest),
    );
    const helper = new TemplateHelper(null, "production", [
      makeEntry({ outDir: dir }),
    ]);
    const tags = helper.renderTags("fixture");
    expect(tags).to.include(
      '<link rel="stylesheet" href="/_assets/fixture/assets/main-xyz.css">',
    );
    expect(tags).to.include(
      '<link rel="modulepreload" href="/_assets/fixture/assets/vendor-123.js">',
    );
    expect(tags).to.include(
      '<script type="module" crossorigin src="/_assets/fixture/assets/main-abc.js"></script>',
    );
  });

  it("un manifest relu de forme inattendue ne fabrique aucune balise fausse", () => {
    // La forme est relue sur disque, jamais crue : un `css` en chaîne était
    // parcouru caractère par caractère (une balise <link> par lettre), et un
    // morceau sans `file` rendait un `href=".../undefined"`.
    const dir = path.join(OUT_DIR, "malformed");
    fs.mkdirSync(path.join(dir, ".vite"), { recursive: true });
    fs.writeFileSync(
      path.join(dir, ".vite", "manifest.json"),
      JSON.stringify({
        "src/main.ts": {
          file: "assets/main-abc.js",
          isEntry: true,
          css: "assets/main.css",
          imports: ["_broken.js"],
        },
        "_broken.js": { nope: true },
      }),
    );
    const tags = new TemplateHelper(null, "production", [
      makeEntry({ outDir: dir }),
    ]).renderTags("fixture");
    expect(tags).to.include(
      '<script type="module" crossorigin src="/_assets/fixture/assets/main-abc.js"></script>',
    );
    expect(tags).to.not.include("stylesheet");
    expect(tags).to.not.include("undefined");

    // Un document qui n'est pas un objet vaut un manifest ABSENT.
    const notObject = path.join(OUT_DIR, "not-object");
    fs.mkdirSync(path.join(notObject, ".vite"), { recursive: true });
    fs.writeFileSync(path.join(notObject, ".vite", "manifest.json"), "[]");
    expect(
      new TemplateHelper(null, "production", [
        makeEntry({ outDir: notObject }),
      ]).renderTags("fixture"),
    ).to.include("manifest missing");
  });

  it("renderProdTags signale une entrée inconnue", () => {
    const helper = new TemplateHelper(null, "production", [makeEntry()]);
    expect(helper.renderTags("nope")).to.include('unknown entry "nope"');
  });

  it("renderDocument injecte dans l'index.html du module + retire le script source", () => {
    const root = path.join(OUT_DIR, "doc-root");
    fs.mkdirSync(path.join(root, ".vite"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "index.html"),
      `<!doctype html><html><head><title>Mon App</title><link rel="icon" href="/fav.ico"></head><body><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>`,
    );
    fs.writeFileSync(
      path.join(root, ".vite", "manifest.json"),
      JSON.stringify({
        "src/main.tsx": {
          file: "assets/app-h.js",
          isEntry: true,
          css: ["assets/app-h.css"],
        },
      }),
    );
    const entry = makeEntry({ root, outDir: root, entryFile: "src/main.tsx" });
    const doc = new TemplateHelper(null, "production", [entry]).renderDocument(
      "fixture",
    );
    expect(doc).to.include("<title>Mon App</title>"); // head du dev préservé
    expect(doc).to.include('href="/fav.ico"'); // externe du dev préservé
    expect(doc).to.include('src="/_assets/fixture/assets/app-h.js"'); // tags injectés
    expect(doc).to.include('href="/_assets/fixture/assets/app-h.css"');
    expect(doc).to.not.include('src="/src/main.tsx"'); // script source retiré
  });

  it("renderDocument respecte le marqueur <!--nodefony:frontend-->", () => {
    const root = path.join(OUT_DIR, "doc-marker");
    fs.mkdirSync(path.join(root, ".vite"), { recursive: true });
    fs.writeFileSync(
      path.join(root, "index.html"),
      `<!doctype html><html><head><!--nodefony:frontend--></head><body></body></html>`,
    );
    fs.writeFileSync(
      path.join(root, ".vite", "manifest.json"),
      JSON.stringify({
        "src/main.tsx": { file: "assets/m.js", isEntry: true },
      }),
    );
    const entry = makeEntry({ root, outDir: root, entryFile: "src/main.tsx" });
    const doc = new TemplateHelper(null, "production", [entry]).renderDocument(
      "fixture",
    );
    expect(doc).to.include('src="/_assets/fixture/assets/m.js"');
    expect(doc).to.not.include("nodefony:frontend"); // marqueur remplacé
  });

  it("renderDocument génère une coquille minimale sans index.html", () => {
    const root = path.join(OUT_DIR, "no-index");
    fs.mkdirSync(path.join(root, ".vite"), { recursive: true });
    fs.writeFileSync(
      path.join(root, ".vite", "manifest.json"),
      JSON.stringify({
        "src/main.tsx": { file: "assets/x.js", isEntry: true },
      }),
    );
    const entry = makeEntry({ root, outDir: root, entryFile: "src/main.tsx" });
    const doc = new TemplateHelper(null, "production", [entry]).renderDocument(
      "fixture",
    );
    expect(doc).to.include("<!DOCTYPE html>");
    expect(doc).to.include('<div id="root">');
    expect(doc).to.include('src="/_assets/fixture/assets/x.js"');
  });
});
