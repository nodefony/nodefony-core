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

const WORKER_SUFFIX = ".worker.ts";

const toPosix = (file: string): string => file.split(path.sep).join("/");

/**
 * Fait suivre au paquet bâti ce que le code désigne par URL, que le bundler ne
 * voit pas : ce n'est pas un `import`.
 *
 * - `*.worker.ts` : déjà bâti comme entrée, l'URL passe de `.ts` à `.js` ;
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
          (whole: string, _quote: string, target: string) => {
            const file = path.resolve(path.dirname(id), target);
            const inside = path.relative(root, file);
            if (inside.startsWith("..") || path.isAbsolute(inside))
              this.error(`${id} : « ${target} » sort de ${srcDir}`);
            if (!existsSync(file))
              this.error(`${id} : « ${target} » n'existe pas`);
            if (target.endsWith(WORKER_SUFFIX))
              return whole.replace(/\.ts(["'])/u, ".js$1");
            if (target.endsWith(".ts"))
              this.error(
                `${id} : « ${target} » — un Worker se nomme *.worker.ts`,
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
 * Build du code NAVIGATEUR et isomorphe : `src/` → `dist/client/`.
 *
 * Une seule passe, chaque fichier est une entrée, l'arborescence est conservée :
 * un module à état n'existe donc qu'en un exemplaire, partagé par la page, les
 * entrées et les Workers. Rien n'est minifié ici, c'est l'application qui le fait.
 *
 * @returns la config, ou un tableau vide tant que `src/` ne contient rien.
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
  return [
    {
      ...defineNodefonyRolldownConfig({
        externalDeps: true,
        platform: "browser",
        input: Object.fromEntries(
          files.map((file) => [
            file.replace(/\.ts$/u, ""),
            path.join(root, file),
          ]),
        ),
        outDir: options.outDir ?? "dist/client",
        preserveModulesRoot: root,
        plugins: [urlTargetsPlugin(srcDir)],
      }),
      tsconfig: "tsconfig.client.json",
    },
  ];
}
