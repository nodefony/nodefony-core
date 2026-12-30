import {
  cpSync,
  existsSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { rolldown } from "rolldown";
import { build as viteBuild } from "vite";
import { clientBuildConfigs } from "../build/clientBuild";

/**
 * `add(a, b)` en WebAssembly, suivi d'une section inerte : sous 4 Ko, Vite
 * recopie le fichier en `data:`, que `connect-src 'self'` refuse.
 */
function wasmBytes(): Uint8Array<ArrayBuffer> {
  const code = [
    0x00, 0x61, 0x73, 0x6d, 1, 0, 0, 0, 1, 7, 1, 0x60, 2, 0x7f, 0x7f, 1, 0x7f,
    3, 2, 1, 0, 7, 7, 1, 3, 0x61, 0x64, 0x64, 0, 0, 10, 9, 1, 7, 0, 0x20, 0,
    0x20, 1, 0x6a, 0x0b,
  ];
  // Section 0 (« custom ») de 5 000 octets : un nom d'un caractère, puis du vide.
  const padding = new Uint8Array(3 + 5000);
  padding.set([0, 0x88, 0x27, 1, 0x70]);
  return Uint8Array.from([...code, ...padding]);
}

let root: string;
let src: string;
let out: string;

const read = (file: string): string => readFileSync(file, "utf8");

async function buildClient(srcDir: string, outDir: string): Promise<void> {
  for (const { output, ...input } of clientBuildConfigs({ srcDir, outDir })) {
    const bundle = await rolldown({ ...input, logLevel: "silent" });
    try {
      for (const target of [output ?? []].flat()) await bundle.write(target);
    } finally {
      await bundle.close();
    }
  }
}

beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), "nf-media-build-"));
  src = path.join(root, "src");
  out = path.join(root, "app", "node_modules", "media-fixture");
  cpSync(path.join(import.meta.dirname, "fixtures", "client"), src, {
    recursive: true,
  });
  mkdirSync(path.join(src, "native"));
  writeFileSync(path.join(src, "native", "add.wasm"), wasmBytes());
  await buildClient(src, out);
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("build navigateur — le paquet publié", () => {
  it("le module WebAssembly du décor est valide", () => {
    expect(WebAssembly.validate(wasmBytes())).toBe(true);
  });

  it("bâtit le Worker, et l'URL désigne le fichier bâti", () => {
    expect(read(path.join(out, "index.js"))).toContain("./echo.worker.js");
    expect(existsSync(path.join(out, "echo.worker.js"))).toBe(true);
  });

  it("la page et le Worker importent le MÊME module partagé", () => {
    for (const entry of ["index.js", "echo.worker.js"])
      expect(read(path.join(out, entry))).toContain('from "./shared.js"');
  });

  it("garde l'import à la demande dans le Worker", () => {
    expect(read(path.join(out, "echo.worker.js"))).toMatch(
      /import\("\.\/lazy\.js"\)/u,
    );
  });

  it("copie le .wasm octet pour octet, au même chemin", () => {
    const copied = readFileSync(path.join(out, "native", "add.wasm"));
    expect(new Uint8Array(copied)).toEqual(wasmBytes());
  });

  it("n'émet rien tant qu'il n'y a pas de source", () => {
    const empty = mkdtempSync(path.join(root, "empty-"));
    expect(clientBuildConfigs({ srcDir: empty })).toEqual([]);
  });
});

describe("build navigateur — une cible fausse arrête le build", () => {
  const cases: Array<[string, RegExp]> = [
    ["./absent.worker.ts", /n'existe pas/u],
    ["./other.ts", /un Worker se nomme \*\.worker\.ts/u],
    ["../../outside.wasm", /sort de/u],
  ];
  for (const [target, message] of cases) {
    it(`refuse « ${target} »`, async () => {
      const dir = mkdtempSync(path.join(root, "bad-"));
      writeFileSync(path.join(dir, "other.ts"), "export const other = 1;\n");
      writeFileSync(
        path.join(dir, "index.ts"),
        `export const url = new URL("${target}", import.meta.url);\n`,
      );
      await expect(buildClient(dir, path.join(dir, "out"))).rejects.toThrow(
        message,
      );
    });
  }
});

describe("build navigateur — l'application qui installe le paquet", () => {
  it("Vite émet le Worker et le .wasm dans sa sortie de production", async () => {
    const app = path.join(root, "app");
    writeFileSync(
      path.join(out, "package.json"),
      JSON.stringify({
        name: "media-fixture",
        version: "0.0.0",
        type: "module",
        exports: "./index.js",
      }),
    );
    writeFileSync(
      path.join(app, "index.html"),
      '<script type="module" src="/main.js"></script>',
    );
    writeFileSync(
      path.join(app, "main.js"),
      'import * as media from "media-fixture";\nglobalThis.media = media;\n',
    );
    await viteBuild({
      root: app,
      configFile: false,
      logLevel: "silent",
      worker: { format: "es" },
    });
    const files = globSync("**/*", { cwd: path.join(app, "dist") });
    expect(files.some((f) => /echo\.worker-.*\.js$/u.test(f))).toBe(true);
    expect(files.some((f) => /add-.*\.wasm$/u.test(f))).toBe(true);
  });
});
