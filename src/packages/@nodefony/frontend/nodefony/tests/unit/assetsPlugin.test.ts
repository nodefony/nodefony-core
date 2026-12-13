import { expect } from "vitest";
import { randomBytes } from "node:crypto";
import { brotliDecompressSync, gunzipSync } from "node:zlib";
import { IMMUTABLE_ASSETS_FILE } from "nodefony";
import { nodefonyAssetsPlugin } from "../../src/builders/assetsPlugin.js";

type Emitted = { type: "asset"; fileName: string; source: string | Uint8Array };

/** Joue `generateBundle` sur un bundle factice et rend ce que le plugin a émis. */
async function run(
  precompress: boolean,
  bundle: Record<
    string,
    Parameters<
      ReturnType<typeof nodefonyAssetsPlugin>["generateBundle"]["handler"]
    >[1][string]
  >,
): Promise<Map<string, string | Uint8Array>> {
  const emitted = new Map<string, string | Uint8Array>();
  const ctx = {
    emitFile(file: Emitted): string {
      emitted.set(file.fileName, file.source);
      return file.fileName;
    },
  };
  await nodefonyAssetsPlugin({ precompress }).generateBundle.handler.call(
    ctx,
    {},
    bundle,
  );
  return emitted;
}

const big = "export const answer = 42;\n".repeat(400);

describe("nodefonyAssetsPlugin — empreintes et variantes du build (#895)", () => {
  const bundle = {
    "assets/app-abc123.js": {
      type: "chunk" as const,
      fileName: "assets/app-abc123.js",
      immutable: true,
      code: big,
    },
    "assets/style-def456.css": {
      type: "asset" as const,
      fileName: "assets/style-def456.css",
      immutable: true,
      source: "body{color:red}",
    },
    "index.html": {
      type: "asset" as const,
      fileName: "index.html",
      immutable: false,
      source: `<html>${big}</html>`,
    },
    "assets/logo-0a1b2c.png": {
      type: "asset" as const,
      fileName: "assets/logo-0a1b2c.png",
      immutable: true,
      source: new Uint8Array(4096),
    },
  };

  it("🔴 la liste ne porte QUE les sorties marquées immutable par le bundler", async () => {
    const emitted = await run(false, bundle);
    const list = JSON.parse(String(emitted.get(IMMUTABLE_ASSETS_FILE))) as {
      version: number;
      files: string[];
    };
    expect(list).to.deep.equal({
      version: 1,
      files: [
        "assets/app-abc123.js",
        "assets/logo-0a1b2c.png",
        "assets/style-def456.css",
      ],
    });
  });

  it("🔴 precompress → .br et .gz des fichiers compressibles, qui rendent le contenu tel quel", async () => {
    const emitted = await run(true, bundle);
    const br = emitted.get("assets/app-abc123.js.br");
    const gz = emitted.get("assets/app-abc123.js.gz");
    expect(br, "variante Brotli").to.be.instanceOf(Uint8Array);
    expect(gz, "variante gzip").to.be.instanceOf(Uint8Array);
    expect(brotliDecompressSync(br as Uint8Array).toString()).to.equal(big);
    expect(gunzipSync(gz as Uint8Array).toString()).to.equal(big);
    // Le HTML aussi, empreinte ou pas : la variante sert la même URL.
    expect(emitted.has("index.html.br")).to.equal(true);
  });

  it("sous 1 Kio, ou format déjà compressé → aucune variante", async () => {
    const emitted = await run(true, bundle);
    expect(emitted.has("assets/style-def456.css.br")).to.equal(false);
    expect(emitted.has("assets/logo-0a1b2c.png.br")).to.equal(false);
    expect(emitted.has("assets/logo-0a1b2c.png.gz")).to.equal(false);
  });

  it("variante qui ne gagne pas 10 % → non écrite", async () => {
    // Octets aléatoires : incompressibles.
    const noise = randomBytes(4096);
    const emitted = await run(true, {
      "assets/noise-123.js": {
        type: "asset",
        fileName: "assets/noise-123.js",
        immutable: true,
        source: noise,
      },
    });
    expect(emitted.has("assets/noise-123.js.br")).to.equal(false);
    expect(emitted.has("assets/noise-123.js.gz")).to.equal(false);
  });

  it("🔴 precompress: false → la liste seule, aucune variante", async () => {
    const emitted = await run(false, bundle);
    expect([...emitted.keys()]).to.deep.equal([IMMUTABLE_ASSETS_FILE]);
  });
});

/** Joue UNE passe sur une instance de plugin partagée entre les passes. */
async function pass(
  plugin: ReturnType<typeof nodefonyAssetsPlugin>,
  bundle: Parameters<typeof run>[1],
): Promise<Map<string, string | Uint8Array>> {
  const emitted = new Map<string, string | Uint8Array>();
  const ctx = {
    emitFile(file: Emitted): string {
      emitted.set(file.fileName, file.source);
      return file.fileName;
    },
  };
  await plugin.generateBundle.handler.call(ctx, {}, bundle);
  return emitted;
}

function listOf(emitted: Map<string, string | Uint8Array>): string[] {
  return (
    JSON.parse(String(emitted.get(IMMUTABLE_ASSETS_FILE))) as {
      files: string[];
    }
  ).files;
}

describe("nodefonyAssetsPlugin — passes Worker de Vite (#1295)", () => {
  // Ce que Vite fait d'un Worker : une passe à part, qui reprend le plugin,
  // puis ses sorties ré-émises dans le bundle principal sous un nom FIXÉ —
  // rolldown n'y pose plus `immutable`, et les variantes y reviennent.
  const workerPass = () => ({
    "assets/encode.worker-a1b2.js": {
      type: "chunk" as const,
      fileName: "assets/encode.worker-a1b2.js",
      immutable: true,
      code: big,
    },
  });
  const mainPass = (variants: Map<string, string | Uint8Array>) => ({
    "assets/index-c3d4.js": {
      type: "chunk" as const,
      fileName: "assets/index-c3d4.js",
      immutable: true,
      code: big,
    },
    "assets/encode.worker-a1b2.js": {
      type: "asset" as const,
      fileName: "assets/encode.worker-a1b2.js",
      immutable: false,
      source: big,
    },
    ...Object.fromEntries(
      [...variants].map(([fileName, source]) => [
        fileName,
        { type: "asset" as const, fileName, immutable: false, source },
      ]),
    ),
  });

  it("🔴 la liste de la passe principale porte les empreintes vues dans la passe Worker", async () => {
    const plugin = nodefonyAssetsPlugin({ precompress: false });
    const fromWorker = await pass(plugin, workerPass());
    const main = await pass(plugin, mainPass(fromWorker));
    expect(listOf(main)).to.deep.equal([
      "assets/encode.worker-a1b2.js",
      "assets/index-c3d4.js",
    ]);
  });

  it("🔴 un fichier compressé dans la passe Worker n'est pas recompressé dans la principale", async () => {
    const plugin = nodefonyAssetsPlugin({ precompress: true });
    const fromWorker = await pass(plugin, workerPass());
    expect(fromWorker.has("assets/encode.worker-a1b2.js.br")).to.equal(true);
    const main = await pass(plugin, mainPass(fromWorker));
    expect(main.has("assets/encode.worker-a1b2.js.br")).to.equal(false);
    expect(main.has("assets/encode.worker-a1b2.js.gz")).to.equal(false);
    expect(main.has("assets/index-c3d4.js.br"), "le reste l'est").to.equal(
      true,
    );
  });

  it("writeBundle remet l'état à zéro : un build suivant ne reprend rien", async () => {
    const plugin = nodefonyAssetsPlugin({ precompress: true });
    await pass(plugin, workerPass());
    plugin.writeBundle();
    const next = await pass(plugin, {
      "assets/other-e5f6.js": {
        type: "chunk",
        fileName: "assets/other-e5f6.js",
        immutable: true,
        code: big,
      },
      "assets/encode.worker-a1b2.js": {
        type: "asset",
        fileName: "assets/encode.worker-a1b2.js",
        immutable: false,
        source: big,
      },
    });
    expect(listOf(next)).to.deep.equal(["assets/other-e5f6.js"]);
    expect(
      next.has("assets/encode.worker-a1b2.js.br"),
      "réexaminé après remise à zéro",
    ).to.equal(true);
  });
});
