/// <reference types="node" />
import {
  mkdtempSync,
  readdirSync,
  rmSync,
  writeFileSync,
  mkdirSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import ViteBuilder from "../../src/builders/ViteBuilder.js";
import type { IResolvedFrontendEntry } from "../../interfaces/IFrontBuilder.js";

/**
 * #1201 — un Worker MODULE qui fait un `await` de premier niveau (le cas d'un
 * module WebAssembly chargé au démarrage du Worker) doit se construire par
 * `nodefony frontend:build`. Avec le format de Worker par défaut de Vite
 * (`iife`), rolldown refuse l'`await` de premier niveau et le build échoue.
 *
 * Le banc construit pour de vrai, par `vite.build` et la configuration que rend
 * `ViteBuilder` — celle-là même que la commande transmet à Vite.
 */
describe("@nodefony/frontend — Workers construits en module ES (#1201)", () => {
  const dir = mkdtempSync(path.join(os.tmpdir(), "nf-worker-build-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  const root = path.join(dir, "frontend");
  const outDir = path.join(dir, "public", "dist");
  mkdirSync(path.join(root, "src"), { recursive: true });
  writeFileSync(
    path.join(root, "index.html"),
    '<!doctype html><html><head><title>w</title></head><body><script type="module" src="/src/main.ts"></script></body></html>\n',
  );
  writeFileSync(
    path.join(root, "src", "main.ts"),
    'const worker = new Worker(new URL("./compute.worker.ts", import.meta.url), { type: "module" });\nworker.postMessage("go");\nconsole.log(new URL("./tiny.wasm", import.meta.url).href, new URL("./tiny.worklet.js", import.meta.url).href, new URL("./tiny.png", import.meta.url).href);\n',
  );
  // Trois fichiers sous le seuil d'incorporation de Vite (4 Ko).
  writeFileSync(
    path.join(root, "src", "tiny.wasm"),
    new Uint8Array([0, 0x61, 0x73, 0x6d, 1, 0, 0, 0]),
  );
  writeFileSync(
    path.join(root, "src", "tiny.worklet.js"),
    'registerProcessor("tiny", class extends AudioWorkletProcessor {});\n',
  );
  writeFileSync(path.join(root, "src", "tiny.png"), new Uint8Array([1, 2, 3]));
  // `await` de premier niveau : ce qu'un chargement WebAssembly impose.
  writeFileSync(
    path.join(root, "src", "compute.worker.ts"),
    "const ready = await Promise.resolve(42);\nself.onmessage = () => self.postMessage(ready);\nexport {};\n",
  );

  const entry: IResolvedFrontendEntry = {
    moduleName: "worker-mod",
    entryName: "worker-mod",
    type: "vanilla",
    root,
    entryFile: "src/main.ts",
    outDir,
    publicPath: "/_assets/worker-mod/",
  };

  it("un Worker module à `await` de premier niveau passe le build, et part en fichier à part", async () => {
    const cfg = await new ViteBuilder().buildViteConfig(
      [entry],
      "production",
      "",
      {
        precompress: false,
      },
    );
    const vite = (await import("vite")) as {
      build: (c: Record<string, unknown>) => Promise<unknown>;
    };
    await vite.build({ ...cfg, logLevel: "silent" });

    const assets = readdirSync(path.join(outDir, "assets"));
    expect(
      assets.some((file) => /^compute\.worker-.*\.js$/u.test(file)),
      `fichier du Worker parmi ${assets.join(", ")}`,
    ).to.equal(true);

    // Un `.wasm` ou un script recopié en `data:` est refusé par la CSP, en
    // production seulement ; une image reste incorporée (défaut de Vite).
    expect(assets.some((file) => /^tiny-.*\.wasm$/u.test(file))).to.equal(true);
    expect(
      assets.some((file) => /^tiny\.worklet-.*\.js$/u.test(file)),
    ).to.equal(true);
    expect(assets.some((file) => file.endsWith(".png"))).to.equal(false);
  });
});
