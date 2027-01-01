import { existsSync, globSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";
import type { Plugin, RolldownOptions } from "rolldown";
import { defineNodefonyRolldownConfig } from "nodefony/bundler";

/** Où lire les sources du navigateur, et où écrire leur version bâtie. */
export interface IClientBuildOptions {
  /** Dossier des sources (défaut `src`). */
  readonly srcDir?: string;
  /** Dossier de sortie (défaut `dist/client`). */
  readonly outDir?: string;
}

/** Ni déclarations, ni tests : rien de cela ne part au navigateur. */
const NOT_SHIPPED = /\.(?:d|test|spec)\.ts$|(?:^|\/)tests\//u;

/** `new URL("./x", import.meta.url)` — la forme que Vite sait suivre. */
const RELATIVE_URL =
  /new URL\(\s*(["'])(\.{1,2}\/[^"'\n]+)\1\s*,\s*import\.meta\.url\s*,?\s*\)/gu;

/** Fichiers TypeScript qu'une URL peut désigner : bâtis à part, en `.js`. */
const BUILT_BY_URL = /\.(?:worker|processor)\.ts$/u;
const PROCESSOR = ".processor.ts";

const toPosix = (file: string): string => file.split(path.sep).join("/");

/**
 * Fait suivre au paquet bâti ce que le code désigne par URL, que le bundler ne
 * voit pas : ce n'est pas un `import`.
 *
 * - `*.worker.ts` et `*.processor.ts` : bâtis à part, l'URL passe de `.ts` à
 *   `.js` ;
 * - tout autre fichier (`.wasm`…) : copié tel quel, au même chemin relatif.
 *
 * Une cible absente ARRÊTE le build : à l'exécution, un Worker introuvable se
 * tait et le code retombe sur son repli dans la page, sans que rien ne le dise.
 */
export function urlTargetsPlugin(srcDir: string): Plugin {
  // Chemin RÉEL : rolldown rend celui des modules, liens symboliques suivis.
  const root = realpathSync(srcDir);
  return {
    name: "nodefony-media:url-targets",
    transform: {
      filter: { code: /import\.meta\.url/u },
      handler(code, id) {
        const rewritten = code.replace(
          RELATIVE_URL,
          (whole: string, _quote: string, target: string, offset: number) => {
            // Un exemple dans un commentaire ne désigne aucun fichier.
            const line = code.slice(code.lastIndexOf("\n", offset) + 1, offset);
            if (/^\s*(?:\/\/|\/?\*)/u.test(line)) return whole;
            const file = path.resolve(path.dirname(id), target);
            const inside = path.relative(root, file);
            if (inside.startsWith("..") || path.isAbsolute(inside))
              this.error(`${id} : « ${target} » sort de ${srcDir}`);
            if (!existsSync(file))
              this.error(`${id} : « ${target} » n'existe pas`);
            if (BUILT_BY_URL.test(target))
              return whole.replace(/\.ts(["'])/u, ".js$1");
            if (target.endsWith(".ts"))
              this.error(
                `${id} : « ${target} » — un Worker se nomme *.worker.ts, un processeur audio *.processor.ts`,
              );
            this.emitFile({
              type: "asset",
              fileName: toPosix(inside),
              source: readFileSync(file),
            });
            return whole;
          },
        );
        // `.ts` → `.js` garde la longueur : aucune position ne bouge.
        return rewritten === code ? null : { code: rewritten, map: null };
      },
    },
  };
}

/**
 * Refuse un processeur audio qui garde un import.
 *
 * Le bundler de l'application recopie ce fichier sans le lire : un import
 * restant pointerait dans le vide, et `addModule` échouerait chez l'utilisateur.
 */
const standalonePlugin: Plugin = {
  name: "nodefony-media:standalone",
  generateBundle(_options, bundle) {
    for (const output of Object.values(bundle)) {
      if (output.type !== "chunk") continue;
      const left = [...output.imports, ...output.dynamicImports].at(0);
      if (left !== undefined)
        this.error(
          `${output.fileName} : « ${left} » reste importé, or un processeur audio tient en UN fichier`,
        );
    }
  },
};

/** Un `*.processor.ts` → un fichier autonome, dépendances comprises. */
function processorConfig(
  root: string,
  file: string,
  outDir: string,
): RolldownOptions {
  return {
    input: path.join(root, file),
    platform: "browser",
    tsconfig: "tsconfig.client.json",
    plugins: [standalonePlugin],
    output: {
      file: path.join(outDir, file.replace(/\.ts$/u, ".js")),
      format: "esm",
      codeSplitting: false,
    },
  };
}

/**
 * Build du code NAVIGATEUR et isomorphe : `src/` → `dist/client/`.
 *
 * Une passe pour tout, chaque fichier est une entrée, l'arborescence est
 * conservée : le paquet ne contient qu'un exemplaire de chaque module. (À
 * l'exécution, un Worker a toujours SA copie : c'est un autre contexte.) Puis une
 * passe par `*.processor.ts`, empaqueté en un fichier autonome. Rien n'est
 * minifié ici, c'est l'application qui le fait.
 *
 * @returns les configs, ou un tableau vide tant que `src/` ne contient rien.
 */
export function clientBuildConfigs(
  options: IClientBuildOptions = {},
): RolldownOptions[] {
  const srcDir = options.srcDir ?? "src";
  const files = globSync("**/*.ts", { cwd: srcDir })
    .map(toPosix)
    .filter((file) => !NOT_SHIPPED.test(file))
    .sort();
  if (files.length === 0) return [];
  const root = realpathSync(srcDir);
  const outDir = options.outDir ?? "dist/client";
  const processors = files.filter((file) => file.endsWith(PROCESSOR));
  const modules = files.filter((file) => !file.endsWith(PROCESSOR));
  const configs = processors.map((file) => processorConfig(root, file, outDir));
  if (modules.length > 0)
    configs.unshift({
      ...defineNodefonyRolldownConfig({
        externalDeps: true,
        platform: "browser",
        input: Object.fromEntries(
          modules.map((file) => [
            file.replace(/\.ts$/u, ""),
            path.join(root, file),
          ]),
        ),
        outDir,
        preserveModulesRoot: root,
        plugins: [urlTargetsPlugin(srcDir)],
      }),
      tsconfig: "tsconfig.client.json",
    });
  return configs;
}
