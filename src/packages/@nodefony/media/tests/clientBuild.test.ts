import {
  cpSync,
  existsSync,
  globSync,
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

const PACKAGE = path.join(import.meta.dirname, "..");
/** Même profondeur que `tests/fixtures/client` : ses imports relatifs tiennent. */
const PROBE = path.join("probe", "files", "client");

let root: string;
let out: string;
let probe: string;

const read = (file: string): string => readFileSync(file, "utf8");

async function buildClient(srcDir: string, outDir: string): Promise<void> {
  for (const { output, ...input } of clientBuildConfigs({ srcDir, outDir })) {
    const bundle = await rolldown(input);
    try {
      for (const target of [output ?? []].flat()) await bundle.write(target);
    } finally {
      await bundle.close();
    }
  }
}

beforeAll(async () => {
  root = mkdtempSync(path.join(tmpdir(), "nf-media-build-"));
  const src = path.join(root, "src-tree");
  out = path.join(root, "app", "node_modules", "media-fixture");
  probe = path.join(out, PROBE);
  cpSync(path.join(PACKAGE, "src"), path.join(src, "src"), { recursive: true });
  cpSync(
    path.join(PACKAGE, "tests", "fixtures", "client"),
    path.join(src, PROBE),
    { recursive: true },
  );
  await buildClient(src, out);
});

afterAll(() => {
  rmSync(root, { recursive: true, force: true });
});

describe("build navigateur — le paquet publié", () => {
  it("bâtit le Worker, et l'URL désigne le fichier bâti", () => {
    expect(read(path.join(probe, "index.js"))).toContain("./echo.worker.js");
    expect(existsSync(path.join(probe, "echo.worker.js"))).toBe(true);
  });

  it("la page et le Worker importent le MÊME module partagé", () => {
    for (const entry of ["index.js", "echo.worker.js"])
      expect(read(path.join(probe, entry))).toContain('from "./shared.js"');
  });

  it("garde l'import à la demande dans le Worker", () => {
    expect(read(path.join(probe, "echo.worker.js"))).toMatch(
      /import\("\.\/lazy\.js"\)/u,
    );
  });

  it("bâtit le processeur audio en UN fichier, dépendances comprises", () => {
    expect(read(path.join(probe, "index.js"))).toContain("./gain.processor.js");
    const code = read(path.join(probe, "gain.processor.js"));
    expect(code).toContain('registerProcessor("fixture-gain"');
    expect(code).toContain("kernel-incompatible");
    expect(code).not.toMatch(/\b(?:import|export)\b\s*[{("*]/u);
  });

  it("copie le .wasm octet pour octet, au même chemin", () => {
    const file = path.join("native", "gain.wasm");
    expect(
      readFileSync(path.join(probe, file)).equals(
        readFileSync(path.join(PACKAGE, "tests", "fixtures", "client", file)),
      ),
    ).toBe(true);
  });

  it("un chemin cité dans un commentaire n'est pas une cible", async () => {
    const dir = mkdtempSync(path.join(root, "comment-"));
    writeFileSync(
      path.join(dir, "index.ts"),
      '/**\n * new URL("./x.worker.ts", import.meta.url)\n */\nexport const here = import.meta.url;\n',
    );
    await buildClient(dir, path.join(dir, "out"));
    expect(existsSync(path.join(dir, "out", "index.js"))).toBe(true);
  });

  it("n'émet rien tant qu'il n'y a pas de source", () => {
    const empty = mkdtempSync(path.join(root, "empty-"));
    expect(clientBuildConfigs({ srcDir: empty })).toEqual([]);
  });
});

describe("build navigateur — une cible fausse arrête le build", () => {
  const cases: Array<[string, RegExp]> = [
    ["./absent.worker.ts", /n'existe pas/u],
    ["./absent.processor.ts", /n'existe pas/u],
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

  it("refuse un processeur audio qui garde un import", async () => {
    const dir = mkdtempSync(path.join(root, "bad-"));
    writeFileSync(
      path.join(dir, "leaky.processor.ts"),
      'import { readFile } from "node:fs";\nconsole.log(readFile);\n',
    );
    await expect(buildClient(dir, path.join(dir, "out"))).rejects.toThrow(
      /tient en UN fichier/u,
    );
  });
});

describe("build navigateur — l'application qui installe le paquet", () => {
  it("Vite émet le Worker, le processeur et le .wasm en production", async () => {
    const app = path.join(root, "app");
    writeFileSync(
      path.join(out, "package.json"),
      JSON.stringify({
        name: "media-fixture",
        version: "0.0.0",
        type: "module",
        exports: "./probe/files/client/index.js",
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
      build: { assetsInlineLimit: 0 },
    });
    const files = globSync("**/*", { cwd: path.join(app, "dist") });
    expect(files.some((f) => /echo\.worker-.*\.js$/u.test(f))).toBe(true);
    expect(files.some((f) => /gain\.processor-.*\.js$/u.test(f))).toBe(true);
    expect(files.some((f) => /gain-.*\.wasm$/u.test(f))).toBe(true);
  });
});
