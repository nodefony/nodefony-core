import { assert } from "vitest";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { rolldown } from "rolldown";
import type { OutputOptions, RolldownOptions } from "rolldown";
import {
  defineNodefonyRolldownConfig,
  nodefonyExternalMatcher,
  nodefonyTreeshake,
  nodefonyInput,
} from "../bundler/index";

// Le cwd vitest = src/nodefony → le package.json lu est celui du core ("nodefony").
describe("nodefony/bundler — socle rolldown partagé (subpath publiable)", () => {
  describe("nodefonyExternalMatcher", () => {
    const matcher = nodefonyExternalMatcher(["nodefony", "@nodefony/http"]);

    it("exact-match", () => {
      assert.isTrue(matcher("nodefony"));
      assert.isTrue(matcher("@nodefony/http"));
    });

    it("préfixe <nom>/ pour les paquets scoped", () => {
      assert.isTrue(matcher("@nodefony/http/context"));
    });

    it("nodefony = exact-match SEULEMENT (chunks preserveModules internes)", () => {
      assert.isFalse(matcher("nodefony/service/service"));
    });

    // #1290 : un sous-chemin publié non externalisé embarquait une seconde copie du
    // cœur dans le paquet qui l'importe (Studio → `nodefony/cli` : 150 fichiers du
    // cœur recopiés, `semver` en CommonJS compris, et un module qui ne se chargeait plus).
    it("les sous-chemins PUBLIÉS de nodefony sont externes, chacun d'eux", () => {
      const manifest: unknown = JSON.parse(
        readFileSync(path.resolve("package.json"), "utf8"),
      );
      const exportsField =
        typeof manifest === "object" &&
        manifest !== null &&
        "exports" in manifest
          ? manifest.exports
          : null;
      const subpaths = Object.keys(
        typeof exportsField === "object" && exportsField !== null
          ? exportsField
          : {},
      )
        .filter((key) => key.startsWith("./"))
        .map((key) => `nodefony/${key.slice(2)}`);
      assert.include(subpaths, "nodefony/cli");
      for (const subpath of subpaths) {
        assert.isTrue(matcher(subpath), subpath);
      }
    });

    it("ni '.' ni les inconnus", () => {
      assert.isFalse(matcher("."));
      assert.isFalse(matcher("commander"));
    });
  });

  describe("nodefonyTreeshake", () => {
    it("side-effect reflect-metadata préservé même externe", () => {
      assert.isTrue(
        nodefonyTreeshake.moduleSideEffects("reflect-metadata", true),
      );
    });

    it("les autres externes sont side-effect-free", () => {
      assert.isFalse(nodefonyTreeshake.moduleSideEffects("commander", true));
    });

    it("les modules internes gardent leurs side-effects", () => {
      assert.isTrue(nodefonyTreeshake.moduleSideEffects("./src/x.ts", false));
    });
  });

  describe("nodefonyInput", () => {
    it("porte toujours l'entrée index", () => {
      const input = nodefonyInput(["src/bundler/**/*.ts"]);
      assert.equal(input["index"], "./index.ts");
      assert.equal(input["src/bundler/index"], "./src/bundler/index.ts");
    });

    it("exclut tests et .d.ts", () => {
      const input = nodefonyInput(["src/tests/bundler.test.ts"]);
      assert.deepEqual(Object.keys(input), ["index"]);
    });

    // Windows depuis n'importe quel poste : `globSync` y rend le séparateur natif.
    // La grammaire est INJECTÉE — un test qui lit `path.sep` n'éprouve qu'un système.
    const win = {
      sep: "\\",
      glob: (): string[] => [
        "nodefony\\src\\Kernel.ts",
        "nodefony\\tests\\Kernel.test.ts",
        "nodefony\\src\\types\\IKernel.d.ts",
      ],
    };

    it("Windows : les clés d'entrée restent en `/` (le dist ne dépend pas du poste)", () => {
      const input = nodefonyInput(["nodefony/**/*.ts"], win);
      assert.equal(input["nodefony/src/Kernel"], "./nodefony/src/Kernel.ts");
      assert.notProperty(input, "nodefony\\src\\Kernel");
    });

    it("Windows : `tests/` et `.d.ts` restent EXCLUS du paquet publié", () => {
      const input = nodefonyInput(["nodefony/**/*.ts"], win);
      assert.deepEqual(Object.keys(input), ["index", "nodefony/src/Kernel"]);
    });
  });

  describe("defineNodefonyRolldownConfig", () => {
    it("défauts : node ESM preserveModules, dist, sans sourcemap", () => {
      const config = defineNodefonyRolldownConfig({
        input: { index: "./index.ts" },
      }) as RolldownOptions & {
        output: {
          dir: string;
          format: string;
          preserveModules: boolean;
          sourcemap: boolean;
        };
      };
      assert.equal(config.platform, "node");
      assert.equal(config.output.dir, "dist");
      assert.equal(config.output.format, "esm");
      assert.isTrue(config.output.preserveModules);
      assert.isFalse(config.output.sourcemap);
    });

    it("le nom propre du paquet est TOUJOURS externe (anti self-import)", () => {
      const config = defineNodefonyRolldownConfig({
        input: { index: "./index.ts" },
      });
      const external = config.external as (id: string) => boolean;
      assert.isTrue(external("nodefony"));
    });

    it("externalDeps: true externalise dependencies + peerDependencies", () => {
      const config = defineNodefonyRolldownConfig({
        input: { index: "./index.ts" },
        externalDeps: true,
      });
      const external = config.external as (id: string) => boolean;
      assert.isTrue(external("commander"), "dependency du package.json");
      assert.isTrue(external("zod"), "peerDependency du package.json");
      assert.isFalse(external("left-pad"), "hors package.json → bundlé");
    });

    it("cleanDir : éteint par défaut, transmis à output quand demandé", () => {
      const off = defineNodefonyRolldownConfig({
        input: { index: "./index.ts" },
      });
      const on = defineNodefonyRolldownConfig({
        input: { index: "./index.ts" },
        cleanDir: true,
      });
      const out = (c: typeof off) =>
        c.output as { cleanDir?: boolean } | undefined;
      // Opt-in : un outDir qui héberge d'autres sorties serait vidé avec.
      assert.isFalse(out(off)?.cleanDir);
      assert.isTrue(out(on)?.cleanDir);
    });

    it("externalDeps : un @nodefony/* NON déclaré reste externe (singleton non dédoublé)", () => {
      const auto = defineNodefonyRolldownConfig({
        input: { index: "./index.ts" },
        externalDeps: true,
      }).external as (id: string) => boolean;
      const explicit = defineNodefonyRolldownConfig({
        input: { index: "./index.ts" },
      }).external as (id: string) => boolean;
      assert.isTrue(auto("@nodefony/orm-core"));
      assert.isTrue(auto("@nodefony/orm-core/sub"));
      assert.isFalse(
        auto("@nodefonyx/other"),
        "portée exacte, pas un préfixe nu",
      );
      // Liste explicite des paquets du dépôt : inchangée, auditée ailleurs.
      assert.isFalse(explicit("@nodefony/orm-core"));
    });

    it("build réel : le dist d'un module ne recopie pas un @nodefony/* oublié des peers", async () => {
      // Décor autonome : un faux paquet de la portée dans un node_modules jetable —
      // ne dépend du build d'aucun autre paquet du dépôt.
      const root = mkdtempSync(path.join(tmpdir(), "nf-bundler-"));
      try {
        const pkgDir = path.join(root, "node_modules", "@nodefony", "fake");
        mkdirSync(pkgDir, { recursive: true });
        writeFileSync(
          path.join(pkgDir, "package.json"),
          JSON.stringify({
            name: "@nodefony/fake",
            type: "module",
            main: "index.js",
          }),
        );
        writeFileSync(
          path.join(pkgDir, "index.js"),
          'export const registry = new Map([["marker", "fake-singleton"]]);\n',
        );
        const entry = path.join(root, "index.js");
        writeFileSync(entry, 'export { registry } from "@nodefony/fake";\n');

        const emit = async (externalDeps: boolean): Promise<string> => {
          const {
            input: _i,
            output,
            ...config
          } = defineNodefonyRolldownConfig({
            input: { index: entry },
            externalDeps,
          });
          const bundle = await rolldown({
            ...config,
            input: { index: entry },
            cwd: root,
          });
          const out = await bundle.generate({
            ...(output as OutputOptions),
            preserveModulesRoot: root,
          });
          await bundle.close();
          return out.output
            .map((c) => ("code" in c ? `// ${c.fileName}\n${c.code}` : ""))
            .join("\n");
        };

        // Témoin : sans la règle, le paquet est bien résolu ET recopié — le décor mord.
        assert.include(await emit(false), "fake-singleton");
        const code = await emit(true);
        assert.notInclude(code, "fake-singleton");
        assert.include(code, '"@nodefony/fake"');
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    it("build réel : un raccourci `imports` vers un paquet reste un import ; vers un fichier de l'application, il est bâti (#1456)", async () => {
      const root = mkdtempSync(path.join(tmpdir(), "nf-bundler-alias-"));
      const cwd = process.cwd();
      try {
        const pkgDir = path.join(root, "node_modules", "@nodefony", "fake");
        mkdirSync(pkgDir, { recursive: true });
        writeFileSync(
          path.join(pkgDir, "package.json"),
          JSON.stringify({
            name: "@nodefony/fake",
            type: "module",
            exports: { "./server": "./server.js", "./one": "./one.js" },
          }),
        );
        for (const name of ["server", "one"]) {
          writeFileSync(
            path.join(pkgDir, `${name}.js`),
            `export const ${name} = "copied-${name}";\n`,
          );
        }
        mkdirSync(path.join(root, "lib"));
        writeFileSync(
          path.join(root, "lib", "own.js"),
          'export const own = "own-file";\n',
        );
        writeFileSync(
          path.join(root, "package.json"),
          JSON.stringify({
            name: "alias-app",
            type: "module",
            imports: {
              "#fake/*": "@nodefony/fake/*",
              "#one": {
                types: "./lib/own.js",
                browser: "./lib/own.js",
                default: "@nodefony/fake/one",
              },
              "#lib/*": "./lib/*.js",
            },
          }),
        );
        const entry = path.join(root, "index.js");
        writeFileSync(
          entry,
          [
            'export { server } from "#fake/server";',
            'export { one } from "#one";',
            'export { own } from "#lib/own";',
            "",
          ].join("\n"),
        );
        // La config lit le package.json du répertoire courant : celui de l'application.
        process.chdir(root);
        const {
          input: _i,
          output,
          ...config
        } = defineNodefonyRolldownConfig({
          input: { index: entry },
          externalDeps: true,
        });
        process.chdir(cwd);
        const bundle = await rolldown({
          ...config,
          input: { index: entry },
          cwd: root,
        });
        const out = await bundle.generate({
          ...(output as OutputOptions),
          preserveModulesRoot: root,
        });
        await bundle.close();
        const code = out.output
          .map((c) => ("code" in c ? c.code : ""))
          .join("\n");
        assert.notInclude(code, "copied-");
        assert.include(code, '"#fake/server"');
        assert.include(code, '"#one"');
        assert.include(code, "own-file");
        assert.notInclude(code, '"#lib/own"');
      } finally {
        process.chdir(cwd);
        rmSync(root, { recursive: true, force: true });
      }
    });

    it("externalDeps par défaut OFF (liste explicite des packages du repo)", () => {
      const config = defineNodefonyRolldownConfig({
        input: { index: "./index.ts" },
      });
      const external = config.external as (id: string) => boolean;
      assert.isFalse(external("commander"));
    });

    it("rapport de build : allumé par défaut, coupé par buildReport: false", () => {
      const on = defineNodefonyRolldownConfig({
        input: { index: "./index.ts" },
      });
      assert.deepEqual(on.devtools, { mode: "report" });
      const off = defineNodefonyRolldownConfig({
        input: { index: "./index.ts" },
        buildReport: false,
      });
      assert.isUndefined(off.devtools);
    });

    it("build réel : le rapport s'écrit sous node_modules/.rolldown/report/<outDir>/, rien quand il est coupé", async () => {
      const root = mkdtempSync(path.join(tmpdir(), "nf-bundler-report-"));
      try {
        const entry = path.join(root, "index.js");
        writeFileSync(entry, "export const answer = 42;\n");
        const reportDir = path.join(
          root,
          "node_modules",
          ".rolldown",
          "report",
          "dist",
        );
        const write = async (buildReport: boolean): Promise<void> => {
          const {
            input: _i,
            output,
            ...config
          } = defineNodefonyRolldownConfig({
            input: { index: entry },
            buildReport,
          });
          const bundle = await rolldown({
            ...config,
            input: { index: entry },
            cwd: root,
          });
          await bundle.write({
            ...(output as OutputOptions),
            dir: path.join(root, "dist"),
            preserveModulesRoot: root,
          });
          await bundle.close(); // c'est la fermeture qui écrit le rapport
        };

        await write(false);
        assert.isFalse(existsSync(reportDir), "coupé : aucun rapport");

        await write(true);
        assert.isTrue(existsSync(path.join(reportDir, "entry.md")), "entry.md");
        const metrics = JSON.parse(
          readFileSync(path.join(reportDir, "metrics.json"), "utf8"),
        ) as { metrics?: Record<string, number> };
        assert.isAbove(metrics.metrics?.["output.total_bytes"] ?? 0, 0);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });
  });
});
